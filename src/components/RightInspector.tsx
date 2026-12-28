import { BookOpen, Check, Eye, FileCode2, FolderTree, Lock, ShieldCheck, Terminal, Unlock, X } from 'lucide-react';
import type { ApprovalBatch, FileDocument, GeminiCliStatus, Project, TeamWorkspaceSnapshot } from '../../shared/types';
import { isValidSha256Hex } from '../utils/webCryptoSha256';

export type RightInspectorTab = 'approvals' | 'project' | 'file';

interface RightInspectorProps {
  width: number;
  activeTab: RightInspectorTab;
  onChangeTab: (tab: RightInspectorTab) => void;
  geminiStatus: GeminiCliStatus | null;
  activeProject: Project | null;
  activeFile: FileDocument | null;
  approvalBatches: ApprovalBatch[];
  teamSnapshot?: TeamWorkspaceSnapshot | null;
  activeMemberId?: string | null;
  onToggleClaimFile?: (relativePath: string, currentlyClaimedByMe: boolean) => Promise<void>;
  onOpenTeamKnowledge?: () => void;
  onInspectOperation: (operationId: string) => void;
  onDecideOperation: (operationId: string, decision: 'approve' | 'reject') => Promise<void>;
  onDecideBatch: (batchId: string, decision: 'approve' | 'reject') => Promise<void>;
  onAttachActiveFileToChat: (relativePath: string) => void;
}

export function RightInspector({
  width,
  activeTab,
  onChangeTab,
  geminiStatus,
  activeProject,
  activeFile,
  approvalBatches,
  teamSnapshot,
  activeMemberId,
  onToggleClaimFile,
  onOpenTeamKnowledge,
  onInspectOperation,
  onDecideOperation,
  onDecideBatch,
  onAttachActiveFileToChat,
}: RightInspectorProps) {
  const pendingCount = approvalBatches.reduce(
    (sum, b) => sum + b.operations.filter((o) => o.status === 'pending').length,
    0,
  );

  return (
    <aside
      aria-label="Workspace inspector"
      style={{ width }}
      className="shrink-0 flex flex-col bg-[#141821] border-l border-[#252d3d] overflow-hidden"
    >
      {/* Inspector Tabs */}
      <div className="h-9 flex items-center border-b border-[#252d3d] px-2 gap-1 shrink-0">
        {(
          [
            { id: 'approvals', label: 'Approvals', count: pendingCount },
            { id: 'project', label: 'Project', count: 0 },
            { id: 'file', label: 'File Info', count: 0 },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                active ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
              {tab.count > 0 && (
                <>
                  {' '}
                  <span className="font-mono text-amber-400 tabular-nums">({tab.count})</span>
                </>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {activeTab === 'approvals' && (
          <>
            {/* Agent & Permission Boundary Summary */}
            <section className="space-y-2 pb-3 border-b border-[#252d3d]">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Terminal className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span>Gemini CLI Status</span>
              </div>
              <dl className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                <dt className="text-slate-500">Runtime</dt>
                <dd className="text-right font-mono text-slate-200">
                  {geminiStatus?.runtime === 'electron-desktop' ? 'Electron Local' : 'Browser Preview'}
                </dd>
                <dt className="text-slate-500">CLI Binary</dt>
                <dd className={`text-right font-mono ${geminiStatus?.installed ? 'text-emerald-400' : 'text-amber-400'}`}>
                  {geminiStatus?.installed ? geminiStatus.version ?? 'Detected' : 'Not Connected'}
                </dd>
                <dt className="text-slate-500">Auth State</dt>
                <dd className="text-right text-slate-300">{geminiStatus?.authenticated ? 'Authenticated' : 'Desktop Required'}</dd>
                <dt className="text-slate-500">Permission Gate</dt>
                <dd className="text-right font-mono text-blue-400">READ / PROPOSE</dd>
              </dl>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                All file edits, creations, deletes, and Git mutations require explicit approval before executing.
              </p>
            </section>

            {/* Approval Batches */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <ShieldCheck className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  Approval Queue
                </h3>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">{pendingCount} pending</span>
              </div>

              {approvalBatches.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No proposed operations for this project.</p>
              ) : (
                approvalBatches.map((batch) => {
                  const batchPending = batch.operations.filter((o) => o.status === 'pending').length;
                  return (
                    <div key={batch.id} className="space-y-2 pb-3 border-b border-[#252d3d] last:border-0">
                      <div>
                        <p className="text-xs font-semibold text-slate-100">{batch.title}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400 leading-snug">{batch.summary}</p>
                      </div>

                      {batchPending > 1 && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onDecideBatch(batch.id, 'approve')}
                            className="flex-1 py-1.5 px-2.5 text-[11px] font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors"
                          >
                            Approve Batch ({batchPending})
                          </button>
                          <button
                            type="button"
                            onClick={() => onDecideBatch(batch.id, 'reject')}
                            className="py-1.5 px-2.5 text-[11px] font-medium text-red-300 border border-red-900/60 hover:bg-red-950/40 rounded transition-colors"
                          >
                            Reject All
                          </button>
                        </div>
                      )}

                      <div className="space-y-2">
                        {batch.operations.map((op) => (
                          <div key={op.id} className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-mono text-slate-200 truncate">{op.targetPath.split('/').pop()}</span>
                              <span
                                title={
                                  op.status === 'restored'
                                    ? `Restored from pre-change snapshot${op.restoredAt ? ` at ${new Date(op.restoredAt).toLocaleTimeString()}` : ''}`
                                    : op.status === 'reverted'
                                      ? `Reverted via task rollback${op.restoredAt ? ` at ${new Date(op.restoredAt).toLocaleTimeString()}` : ''}`
                                      : undefined
                                }
                                className={`font-mono text-[10px] capitalize shrink-0 ${
                                  op.status === 'pending'
                                    ? 'text-amber-400'
                                    : op.status === 'applied' || op.status === 'approved'
                                      ? 'text-emerald-400'
                                      : op.status === 'restored' || op.status === 'reverted'
                                        ? 'text-sky-400'
                                        : 'text-red-400'
                                }`}
                              >
                                {op.status}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 leading-snug">{op.description}</p>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onInspectOperation(op.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-200 bg-[#191f2b] hover:bg-[#232c3d] rounded"
                              >
                                <Eye className="w-3 h-3" aria-hidden="true" />
                                Diff
                              </button>
                              {op.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onDecideOperation(op.id, 'approve')}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-emerald-300 border border-emerald-800/60 hover:bg-emerald-950/40 rounded"
                                  >
                                    <Check className="w-3 h-3" aria-hidden="true" />
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onDecideOperation(op.id, 'reject')}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-red-300 border border-red-900/60 hover:bg-red-950/40 rounded"
                                  >
                                    <X className="w-3 h-3" aria-hidden="true" />
                                    Reject
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          </>
        )}

        {activeTab === 'project' && activeProject && (
          <section className="space-y-4">
            <div className="space-y-1.5 pb-3 border-b border-[#252d3d]">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <FolderTree className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                {activeProject.name}
              </h3>
              <p className="font-mono text-[11px] text-slate-400 break-all">{activeProject.rootPath}</p>
            </div>

            {activeProject.unitySummary ? (
              <>
                <div className="space-y-2 pb-3 border-b border-[#252d3d]">
                  <h4 className="text-[11px] font-semibold text-slate-300">Unity Project Inspection</h4>
                  <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
                    <dt className="text-slate-500">Unity Version</dt>
                    <dd className="text-right font-mono text-slate-200">{activeProject.unitySummary.engineVersion}</dd>
                    <dt className="text-slate-500">Render Pipeline</dt>
                    <dd className="text-right font-mono text-slate-200">{activeProject.unitySummary.renderPipeline}</dd>
                    <dt className="text-slate-500">C# Scripts</dt>
                    <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unitySummary.scriptCount}</dd>
                    <dt className="text-slate-500">Scenes</dt>
                    <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unitySummary.sceneCount}</dd>
                    <dt className="text-slate-500">Prefabs</dt>
                    <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unitySummary.prefabCount}</dd>
                    <dt className="text-slate-500">Materials</dt>
                    <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unitySummary.materialCount}</dd>
                    <dt className="text-slate-500">ScriptableObjects</dt>
                    <dd className="text-right font-mono text-slate-200 tabular-nums">
                      {activeProject.unitySummary.scriptableObjectCount}
                    </dd>
                  </dl>
                </div>

                {activeProject.unitySummary.asmdefFiles.length > 0 && (
                  <div className="space-y-1.5 pb-3 border-b border-[#252d3d]">
                    <h4 className="text-[11px] font-semibold text-slate-300">Assembly Definitions (.asmdef)</h4>
                    {activeProject.unitySummary.asmdefFiles.map((f) => (
                      <p key={f} title={f} className="font-mono text-[11px] text-slate-400 truncate">
                        {f}
                      </p>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <h4 className="text-[11px] font-semibold text-slate-300">
                    Packages ({activeProject.unitySummary.packages.length})
                  </h4>
                  <div className="space-y-1">
                    {activeProject.unitySummary.packages.map((pkg) => (
                      <div key={pkg.name} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono text-slate-300 truncate">{pkg.name}</span>
                        <span className="font-mono text-slate-500 shrink-0">{pkg.version}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : activeProject.unrealSummary ? (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold text-slate-300">Unreal Engine Adapter (Preview Architecture)</h4>
                <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
                  <dt className="text-slate-500">.uproject</dt>
                  <dd className="text-right font-mono text-slate-200">{activeProject.unrealSummary.uprojectFile}</dd>
                  <dt className="text-slate-500">Engine Version</dt>
                  <dd className="text-right font-mono text-slate-200">{activeProject.unrealSummary.engineAssociation}</dd>
                  <dt className="text-slate-500">C++ Source Files</dt>
                  <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unrealSummary.cppSourceCount}</dd>
                  <dt className="text-slate-500">Content Assets</dt>
                  <dd className="text-right font-mono text-slate-200 tabular-nums">{activeProject.unrealSummary.contentAssetCount}</dd>
                </dl>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No engine-specific metadata detected for this directory.</p>
            )}
          </section>
        )}

        {activeTab === 'file' && (
          <section className="space-y-3">
            {!activeFile ? (
              <p className="text-xs text-slate-500 py-6 text-center">Open a file to view metadata and security details.</p>
            ) : (
              <>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <FileCode2 className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                  <span className="truncate">{activeFile.relativePath.split('/').pop()}</span>
                </div>
                <dl className="space-y-2 text-xs">
                  <div>
                    <dt className="text-[11px] text-slate-500">Relative Path</dt>
                    <dd className="font-mono text-[11px] text-slate-200 break-all mt-0.5">{activeFile.relativePath}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Language</dt>
                    <dd className="font-mono text-slate-200">{activeFile.language}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Size</dt>
                    <dd className="font-mono text-slate-200 tabular-nums">{activeFile.sizeBytes.toLocaleString()} B</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Binary Protected</dt>
                    <dd className="font-mono text-slate-200">{activeFile.isBinary ? 'Yes (Read-only)' : 'No (Text)'}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Last Modified By</dt>
                    <dd className={activeFile.modifiedByAgent ? 'text-blue-400 font-medium' : 'text-slate-200'}>
                      {activeFile.modifiedByAgent ? 'Gemini CLI Agent' : 'Developer'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500">SHA-256 Digest</dt>
                    {isValidSha256Hex(activeFile.sha256) ? (
                      <dd
                        data-testid="file-sha256-digest"
                        className="font-mono text-[10px] text-slate-300 break-all mt-0.5 select-all"
                      >
                        {activeFile.sha256}
                      </dd>
                    ) : (
                      <dd
                        data-testid="file-sha256-digest"
                        className="text-[11px] italic text-amber-300/90 mt-0.5 leading-snug"
                      >
                        {activeFile.sha256 || 'Unavailable in this browser context'}
                      </dd>
                    )}
                  </div>
                </dl>

                {!activeFile.isBinary && (
                  <button
                    type="button"
                    onClick={() => onAttachActiveFileToChat(activeFile.relativePath)}
                    className="w-full py-1.5 px-3 text-xs font-medium text-slate-100 bg-[#1f293d] hover:bg-[#2a3854] rounded transition-colors"
                  >
                    Attach File to Agent Context
                  </button>
                )}

                {teamSnapshot && (
                  <div className="pt-3 border-t border-[#252d3d] space-y-2.5">
                    <h4 className="text-[11px] font-semibold text-slate-300">Team Coordination</h4>
                    {(() => {
                      const claimants = teamSnapshot.members.filter((m) =>
                        m.claimedFiles.includes(activeFile.relativePath),
                      );
                      const claimedByMe = claimants.some((m) => m.id === activeMemberId);
                      const relatedKnowledge = teamSnapshot.knowledge.filter((k) =>
                        k.relatedFiles.includes(activeFile.relativePath),
                      );
                      return (
                        <>
                          <div className="text-[11px] space-y-1">
                            <span className="text-slate-500 block">Active File Claims</span>
                            {claimants.length === 0 ? (
                              <span className="text-slate-400">Unclaimed (available)</span>
                            ) : (
                              claimants.map((c) => (
                                <p key={c.id} className="font-mono text-amber-300">
                                  {c.displayName} ({c.agentName})
                                </p>
                              ))
                            )}
                          </div>

                          {onToggleClaimFile && (
                            <button
                              type="button"
                              onClick={() => onToggleClaimFile(activeFile.relativePath, claimedByMe)}
                              className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium text-slate-200 border border-[#252d3d] hover:bg-[#191f2b] rounded transition-colors"
                            >
                              {claimedByMe ? (
                                <>
                                  <Unlock className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                                  Release File Claim
                                </>
                              ) : (
                                <>
                                  <Lock className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                                  Claim File for Active Agent
                                </>
                              )}
                            </button>
                          )}

                          {relatedKnowledge.length > 0 && (
                            <div className="space-y-1 pt-1">
                              <span className="text-[11px] text-slate-500 block">
                                Linked Shared Knowledge ({relatedKnowledge.length})
                              </span>
                              {relatedKnowledge.map((k) => (
                                <button
                                  key={k.id}
                                  type="button"
                                  onClick={onOpenTeamKnowledge}
                                  className="w-full text-left p-2 bg-[#0e1116] border border-[#252d3d] hover:border-blue-500 rounded text-[11px] text-slate-200 flex items-start gap-1.5"
                                >
                                  <BookOpen className="w-3 h-3 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
                                  <span className="leading-snug">{k.title}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
