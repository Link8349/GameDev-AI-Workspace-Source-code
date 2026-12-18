import { useEffect } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import {
  AlertTriangle,
  Box,
  Check,
  FileCode2,
  RotateCcw,
  Save,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ApprovalBatch, ApprovalOperation, FileDocument } from '../../shared/types';
import { ensureMonacoConfigured } from './monacoSetup';

export interface OpenEditorTab {
  doc: FileDocument;
  draftContent: string;
  isDirty: boolean;
}

interface CodeEditorPaneProps {
  mode: 'editor' | 'approvals';
  tabs: OpenEditorTab[];
  activeTabPath: string | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeDraft: (path: string, value: string) => void;
  onSaveFile: (path: string) => Promise<void>;
  onDiscardFile: (path: string) => void;
  // Approvals / Diff review
  approvalBatches: ApprovalBatch[];
  selectedOperationId: string | null;
  onSelectOperation: (operationId: string) => void;
  onDecideOperation: (operationId: string, decision: 'approve' | 'reject') => Promise<void>;
  onDecideBatch: (batchId: string, decision: 'approve' | 'reject') => Promise<void>;
}

export function CodeEditorPane({
  mode,
  tabs,
  activeTabPath,
  onSelectTab,
  onCloseTab,
  onChangeDraft,
  onSaveFile,
  onDiscardFile,
  approvalBatches,
  selectedOperationId,
  onSelectOperation,
  onDecideOperation,
  onDecideBatch,
}: CodeEditorPaneProps) {
  useEffect(() => {
    ensureMonacoConfigured();
  }, []);

  if (mode === 'approvals') {
    const allOps: Array<{ batch: ApprovalBatch; op: ApprovalOperation }> = [];
    for (const batch of approvalBatches) {
      for (const op of batch.operations) {
        allOps.push({ batch, op });
      }
    }

    const activePair =
      allOps.find((p) => p.op.id === selectedOperationId) ??
      allOps.find((p) => p.op.status === 'pending') ??
      allOps[0] ??
      null;

    if (!activePair) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#0e1116]">
          <ShieldAlert className="w-8 h-8 text-slate-600 mb-3" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-200">No Proposed Changes Pending Review</h2>
          <p className="mt-1.5 text-xs text-slate-400 max-w-md">
            When the Gemini CLI agent proposes file creations, edits, renames, or project config updates, they appear here with side-by-side diffs before touching your project.
          </p>
        </div>
      );
    }

    const { batch, op } = activePair;
    const pendingInBatch = batch.operations.filter((o) => o.status === 'pending').length;

    return (
      <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116]">
        {/* Batch & Operation Selector Strip */}
        <div className="px-4 py-3 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-100">{batch.title}</span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="font-mono text-[11px] text-slate-400">{op.operationType}</span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span
                className={`text-[11px] font-medium capitalize ${
                  op.status === 'pending'
                    ? 'text-amber-400'
                    : op.status === 'applied' || op.status === 'approved'
                      ? 'text-emerald-400'
                      : 'text-red-400'
                }`}
              >
                {op.status}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">{op.description}</p>
            <p className="mt-0.5 text-[11px] text-amber-300/90">
              Impact: {op.consequences}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {op.status === 'pending' && (
              <>
                <button
                  type="button"
                  onClick={() => onDecideOperation(op.id, 'reject')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 border border-red-900/70 hover:bg-red-950/50 rounded transition-colors whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Reject File
                </button>
                <button
                  type="button"
                  onClick={() => onDecideOperation(op.id, 'approve')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Approve &amp; Apply
                </button>
              </>
            )}
            {pendingInBatch > 1 && (
              <button
                type="button"
                onClick={() => onDecideBatch(batch.id, 'approve')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors whitespace-nowrap"
              >
                Approve Batch ({pendingInBatch})
              </button>
            )}
          </div>
        </div>

        {/* File operation tabs within batch */}
        <div className="flex items-center gap-1 px-3 py-1.5 bg-[#10141c] border-b border-[#252d3d] overflow-x-auto shrink-0">
          {batch.operations.map((item) => {
            const active = item.id === op.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectOperation(item.id)}
                className={`inline-flex items-center gap-2 px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'bg-[#1d2638] text-slate-100' : 'text-slate-400 hover:text-slate-200 hover:bg-[#171c26]'
                }`}
              >
                <span className="font-mono">{item.targetPath}</span>
                <span
                  className={`text-[10px] capitalize ${
                    item.status === 'pending'
                      ? 'text-amber-400'
                      : item.status === 'applied'
                        ? 'text-emerald-400'
                        : 'text-red-400'
                  }`}
                >
                  {item.status}
                </span>
              </button>
            );
          })}
        </div>

        {/* Side-by-Side Monaco DiffEditor */}
        <div className="flex-1 min-h-0" data-testid="monaco-diff-container">
          <DiffEditor
            original={op.beforeContent ?? ''}
            modified={op.afterContent ?? ''}
            language={op.targetPath.endsWith('.cs') ? 'csharp' : op.targetPath.endsWith('.json') ? 'json' : 'plaintext'}
            theme="gamedev-dark"
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            options={{
              readOnly: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: "'JetBrains Mono', monospace",
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        </div>
      </div>
    );
  }

  // Code Editor mode
  const activeTab = tabs.find((t) => t.doc.relativePath === activeTabPath) ?? null;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116]">
      {/* Editor Tab Bar */}
      <div className="h-9 flex items-center justify-between bg-[#141821] border-b border-[#252d3d] shrink-0">
        <div className="flex items-center overflow-x-auto h-full">
          {tabs.map((tab) => {
            const isActive = tab.doc.relativePath === activeTabPath;
            const fileName = tab.doc.relativePath.split('/').pop() ?? tab.doc.relativePath;
            return (
              <div
                key={tab.doc.relativePath}
                className={`h-full flex items-center gap-1.5 pl-3 pr-1.5 border-r border-[#252d3d] text-xs transition-colors shrink-0 ${
                  isActive ? 'bg-[#0e1116] text-slate-100' : 'bg-[#141821] text-slate-400 hover:text-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTab(tab.doc.relativePath)}
                  className="inline-flex items-center gap-1.5 h-full"
                >
                  <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                  <span className="whitespace-nowrap">{fileName}</span>
                  {tab.isDirty && (
                    <span className="text-[10px] font-mono text-amber-400" title="Unsaved changes">
                      Modified
                    </span>
                  )}
                  {tab.doc.modifiedByAgent && !tab.isDirty && (
                    <span className="text-[10px] font-mono text-blue-400" title="Modified by Gemini">
                      Gemini
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onCloseTab(tab.doc.relativePath)}
                  aria-label={`Close ${fileName}`}
                  className="p-0.5 text-slate-500 hover:text-slate-200 rounded"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Active File Controls */}
        {activeTab && !activeTab.doc.isBinary && (
          <div className="flex items-center gap-2 px-3 shrink-0">
            <span className="hidden xl:inline font-mono text-[11px] text-slate-500">
              {activeTab.doc.relativePath}
            </span>
            {activeTab.isDirty && (
              <>
                <button
                  type="button"
                  onClick={() => onDiscardFile(activeTab.doc.relativePath)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-300 hover:text-white border border-[#252d3d] rounded transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Discard
                </button>
                <button
                  type="button"
                  onClick={() => onSaveFile(activeTab.doc.relativePath)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors whitespace-nowrap"
                >
                  <Save className="w-3 h-3" aria-hidden="true" />
                  Save
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Editor Surface */}
      {!activeTab ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <FileCode2 className="w-8 h-8 text-slate-600 mb-3" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-200">No File Open</h2>
          <p className="mt-1 text-xs text-slate-400 max-w-sm">
            Select a C# script, Unity manifest, or configuration file from the Project Explorer on the left to inspect or edit it in Monaco Editor.
          </p>
        </div>
      ) : activeTab.doc.isBinary ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <Box className="w-9 h-9 text-slate-500 mb-3" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-100">Binary Game Asset Protected</h2>
          <p className="mt-1.5 text-xs text-slate-400 max-w-md">
            <span className="font-mono text-slate-200">{activeTab.doc.relativePath}</span> is a binary asset (
            {(activeTab.doc.sizeBytes / 1024).toFixed(1)} KB). GameDev AI Workspace does not open binary meshes, textures, or compiled assets as editable text files.
          </p>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0" data-testid="monaco-editor-container">
          {activeTab.doc.externalChangeDetected && (
            <div className="px-4 py-2 bg-amber-950/40 border-b border-amber-800/60 flex items-center gap-2 text-xs text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>External modification detected on disk. Unsaved changes will never be overwritten silently.</span>
            </div>
          )}
          <div className="flex-1 min-h-0">
            <Editor
              path={activeTab.doc.relativePath}
              value={activeTab.draftContent}
              language={activeTab.doc.language}
              theme="gamedev-dark"
              onChange={(val) => onChangeDraft(activeTab.doc.relativePath, val ?? '')}
              options={{
                minimap: { enabled: true },
                fontSize: 13,
                lineHeight: 20,
                fontFamily: "'JetBrains Mono', monospace",
                tabSize: 4,
                scrollBeyondLastLine: false,
                automaticLayout: true,
                renderWhitespace: 'selection',
                smoothScrolling: true,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
