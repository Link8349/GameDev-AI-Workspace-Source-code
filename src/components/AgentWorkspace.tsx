import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  Paperclip,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
  X,
  Info,
} from 'lucide-react';
import type { ChatMessage, Conversation, ExecutionMode, GeminiCliStatus } from '../../shared/types';

interface AgentWorkspaceProps {
  geminiStatus: GeminiCliStatus | null;
  activeConversation: Conversation | null;
  messages: ChatMessage[];
  availableFilePaths: string[];
  attachedFiles: string[];
  executionMode?: ExecutionMode;
  onChangeExecutionMode?: (mode: ExecutionMode) => Promise<void>;
  onOpenExecutionWorkspace?: () => void;
  onToggleAttachedFile: (path: string) => void;
  onChangeModel: (model: string) => Promise<void>;
  onSendMessage: (prompt: string) => Promise<void>;
  onCancelTask: () => Promise<void>;
  onInspectApprovalBatch: (batchId: string) => void;
  onOpenFile: (relativePath: string) => void;
  onOpenRuntimeGuide: () => void;
}

function renderMessageContent(content: string, onCopyCode: (text: string, idx: number) => void, copiedIdx: number | null) {
  const parts = content.split(/(```[\s\S]*?```)/g);
  return parts.map((segment, index) => {
    if (segment.startsWith('```') && segment.endsWith('```')) {
      const inner = segment.slice(3, -3);
      const firstNewline = inner.indexOf('\n');
      const lang = firstNewline > -1 ? inner.slice(0, firstNewline).trim() : 'code';
      const code = firstNewline > -1 ? inner.slice(firstNewline + 1) : inner;
      return (
        <div key={index} className="my-2.5 border border-[#252d3d] rounded bg-[#0b0e13] overflow-hidden">
          <div className="px-3 py-1.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-mono">{lang || 'text'}</span>
            <button
              type="button"
              onClick={() => onCopyCode(code, index)}
              className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
            >
              {copiedIdx === index ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedIdx === index ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="p-3 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
            <code>{code}</code>
          </pre>
        </div>
      );
    }

    const inlineParts = segment.split(/(`[^`]+`)/g);
    return (
      <div key={index} className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-200">
        {inlineParts.map((token, tIdx) => {
          if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
            return (
              <code
                key={tIdx}
                className="px-1.5 py-0.5 mx-0.5 text-[12px] font-mono bg-[#0b0e13] border border-[#252d3d] text-blue-300 rounded"
              >
                {token.slice(1, -1)}
              </code>
            );
          }
          return <span key={tIdx}>{token}</span>;
        })}
      </div>
    );
  });
}

export function AgentWorkspace({
  geminiStatus,
  activeConversation,
  messages,
  availableFilePaths,
  attachedFiles,
  executionMode = 'controlled',
  onChangeExecutionMode,
  onOpenExecutionWorkspace,
  onToggleAttachedFile,
  onChangeModel,
  onSendMessage,
  onCancelTask,
  onInspectApprovalBatch,
  onOpenFile,
  onOpenRuntimeGuide,
}: AgentWorkspaceProps) {
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const handleCopy = (text: string, idx: number) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || sending) return;
    const text = prompt.trim();
    setPrompt('');
    setSending(true);
    try {
      await onSendMessage(text);
    } finally {
      setSending(false);
    }
  };

  const categoryLabel = (category: ChatMessage['category']) => {
    switch (category) {
      case 'analysis':
        return { text: 'Analysis', tone: 'text-blue-400' };
      case 'proposal':
        return { text: 'Proposed Changes', tone: 'text-amber-400' };
      case 'completed':
        return { text: 'Completed Operation', tone: 'text-emerald-400' };
      case 'system_notice':
        return { text: 'Runtime Notice', tone: 'text-amber-300' };
      default:
        return { text: 'Discussion', tone: 'text-slate-400' };
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116]">
      {/* Agent Session Header */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <h2 className="text-xs font-semibold text-slate-100 truncate">
            {activeConversation?.title ?? 'Gemini CLI Agent Session'}
          </h2>
          <p className="text-[11px] text-slate-400 truncate mt-0.5">
            <span>Permission Mode: READ / PROPOSE</span>
            <span aria-hidden="true" className="mx-1.5">
              ·
            </span>
            <span className="font-mono">
              {geminiStatus?.installed
                ? `CLI ${geminiStatus.version ?? 'detected'} (${geminiStatus.transportMode})`
                : 'Local CLI Offline in Browser Preview'}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onChangeExecutionMode && (
            <>
              <label htmlFor="agent-execution-mode-select" className="sr-only">
                Execution mode
              </label>
              <select
                id="agent-execution-mode-select"
                value={executionMode}
                onChange={(e) => onChangeExecutionMode(e.target.value as ExecutionMode)}
                className="px-2 py-1 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-blue-300 focus:border-blue-500 focus:outline-none"
                title="Active Deterministic Execution Mode"
              >
                <option value="flexible">Mode: Flexible</option>
                <option value="controlled">Mode: Controlled</option>
                <option value="strict_deterministic">Mode: Strict Deterministic</option>
              </select>
            </>
          )}

          {onOpenExecutionWorkspace && (
            <button
              type="button"
              onClick={onOpenExecutionWorkspace}
              className="px-2 py-1 text-[11px] text-slate-300 hover:text-white border border-[#252d3d] rounded"
            >
              Execution Plan
            </button>
          )}

          <label htmlFor="gemini-model-select" className="sr-only">
            Active Gemini model
          </label>
          <select
            id="gemini-model-select"
            value={geminiStatus?.activeModel ?? 'gemini-3.8-flash'}
            onChange={(e) => onChangeModel(e.target.value)}
            className="px-2.5 py-1 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            {(
              geminiStatus?.availableModels ?? [
                'gemini-3.8-flash',
                'auto',
                'gemini-helium',
                'gemini-4-neon',
                'gemini-3.5-flash-lite',
              ]
            ).map((m) => (
              <option key={m} value={m}>
                {m === 'auto' ? 'auto (CLI default)' : m}
              </option>
            ))}
          </select>

          {(sending || geminiStatus?.isRunning) && (
            <button
              type="button"
              onClick={onCancelTask}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-300 border border-red-900/70 hover:bg-red-950/50 rounded"
            >
              <Square className="w-3 h-3" aria-hidden="true" />
              Stop Task
            </button>
          )}
        </div>
      </div>

      {/* Honest Browser Preview Runtime Banner */}
      {geminiStatus?.runtime === 'browser-preview' && (
        <div className="px-4 py-2.5 bg-[#171c26] border-b border-[#252d3d] flex items-center justify-between gap-4 text-xs text-slate-300 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Info className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Browser Preview Mode: Local Gemini CLI execution requires the Windows Electron desktop app. Messages below will not fabricate fake AI replies.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenRuntimeGuide}
            className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0"
          >
            Windows Setup Guide
          </button>
        </div>
      )}

      {/* Conversation Timeline */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {messages.length === 0 ? (
          <div className="max-w-xl mx-auto py-12 text-center space-y-2">
            <Terminal className="w-8 h-8 text-slate-600 mx-auto" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-200">Start Collaborating on This Project</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Discuss gameplay mechanics, request architecture reviews, or ask Gemini CLI to prototype Unity C# scripts. All file mutations are staged for explicit diff review before applying.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const cat = categoryLabel(msg.category);
            return (
              <article
                key={msg.id}
                className={`max-w-4xl border rounded-md p-4 ${
                  msg.role === 'user'
                    ? 'bg-[#141925] border-[#253149] ml-8'
                    : msg.role === 'system'
                      ? 'bg-[#171a21] border-amber-900/50'
                      : 'bg-[#12161f] border-[#252d3d] mr-4'
                }`}
              >
                <div className="flex items-center justify-between gap-3 mb-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-200">
                      {msg.role === 'user' ? 'Developer' : msg.role === 'system' ? 'Workspace Runtime' : 'Gemini CLI Agent'}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className={`font-medium ${cat.tone}`}>{cat.text}</span>
                  </div>
                  <time className="font-mono text-slate-500 tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </div>

                {renderMessageContent(msg.content, handleCopy, copiedIdx)}

                {/* Referenced Files */}
                {msg.referencedFiles.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    <span className="text-slate-500">Referenced:</span>
                    {msg.referencedFiles.map((filePath) => (
                      <button
                        key={filePath}
                        type="button"
                        onClick={() => onOpenFile(filePath)}
                        className="inline-flex items-center gap-1 font-mono text-blue-400 hover:text-blue-300"
                      >
                        <FileCode2 className="w-3 h-3" aria-hidden="true" />
                        {filePath}
                      </button>
                    ))}
                  </div>
                )}

                {/* Tool Execution Events */}
                {msg.toolEvents.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533] space-y-1.5">
                    {msg.toolEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-center justify-between gap-3 text-[11px] px-2.5 py-1.5 bg-[#0e1116] border border-[#222938] rounded"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                          <span className="font-mono text-slate-200 shrink-0">{ev.toolName}</span>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="text-slate-400 truncate">{ev.summary}</span>
                        </div>
                        <span
                          className={`font-mono text-[10px] shrink-0 ${
                            ev.status === 'completed'
                              ? 'text-emerald-400'
                              : ev.status === 'awaiting_approval'
                                ? 'text-amber-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {ev.permissionTier} · {ev.status.replace('_', ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Link directly to Approval Diff Viewer */}
                {msg.approvalBatchId && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533]">
                    <button
                      type="button"
                      onClick={() => onInspectApprovalBatch(msg.approvalBatchId!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      Inspect Proposed Diff &amp; Approve
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}
        <div ref={timelineEndRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="p-3 bg-[#141821] border-t border-[#252d3d] shrink-0 space-y-2">
        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-500">Context files:</span>
            {attachedFiles.map((path) => (
              <span key={path} className="inline-flex items-center gap-1 font-mono text-slate-200 bg-[#0e1116] border border-[#252d3d] px-2 py-0.5 rounded">
                {path}
                <button
                  type="button"
                  onClick={() => onToggleAttachedFile(path)}
                  aria-label={`Remove ${path} from context`}
                  className="text-slate-500 hover:text-slate-200"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {showFilePicker && (
          <div className="max-h-36 overflow-y-auto p-2 bg-[#0e1116] border border-[#252d3d] rounded space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-400 px-1 pb-1 border-b border-[#1f2633]">
              <span>Attach project files to prompt context</span>
              <button type="button" onClick={() => setShowFilePicker(false)} className="hover:text-slate-200">
                Done
              </button>
            </div>
            {availableFilePaths.map((fp) => {
              const selected = attachedFiles.includes(fp);
              return (
                <button
                  key={fp}
                  type="button"
                  onClick={() => onToggleAttachedFile(fp)}
                  className={`w-full flex items-center justify-between px-2 py-1 text-left text-xs font-mono rounded ${
                    selected ? 'bg-[#1d2638] text-blue-300' : 'text-slate-300 hover:bg-[#161b24]'
                  }`}
                >
                  <span className="truncate">{fp}</span>
                  <span>{selected ? 'Attached' : 'Add'}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={() => setShowFilePicker((v) => !v)}
            aria-label="Reference project files"
            title="Attach project files"
            className="h-9 px-2.5 flex items-center justify-center text-slate-400 hover:text-slate-100 bg-[#0e1116] border border-[#252d3d] rounded shrink-0"
          >
            <Paperclip className="w-4 h-4" aria-hidden="true" />
          </button>

          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder="Describe a gameplay system, ask for project analysis, or request a prototype patch..."
            aria-label="Message to Gemini CLI agent"
            className="flex-1 resize-none px-3 py-2 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
          />

          <button
            type="submit"
            disabled={!prompt.trim() || sending}
            className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed rounded transition-colors shrink-0"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
