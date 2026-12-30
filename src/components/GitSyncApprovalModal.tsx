import { useEffect } from 'react';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, GitCommitHorizontal, RotateCcw, ShieldCheck, X } from 'lucide-react';

export type GitApprovalAction =
  | {
      kind: 'commit';
      branchName: string;
      message: string;
      files: string[];
      totalChangedCount: number;
    }
  | {
      kind: 'pull';
      branchName: string;
      remoteName: string;
      upstreamBranch: string | null;
      behind: number;
      uncommittedCount: number;
    }
  | {
      kind: 'push';
      branchName: string;
      remoteName: string;
      upstreamBranch: string | null;
      ahead: number;
      hasUpstream: boolean;
    }
  | {
      kind: 'abort_merge';
      branchName: string;
      conflictFiles: string[];
    };

interface GitSyncApprovalModalProps {
  action: GitApprovalAction | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onApprove: () => Promise<void>;
}

export function GitSyncApprovalModal({
  action,
  busy,
  error,
  onCancel,
  onApprove,
}: GitSyncApprovalModalProps) {
  useEffect(() => {
    if (!action) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [action, busy, onCancel]);

  if (!action) return null;

  const meta = (() => {
    switch (action.kind) {
      case 'commit':
        return {
          title: 'Approve Git Commit',
          icon: GitCommitHorizontal,
          confirmLabel: 'Approve & Commit',
          confirmClass: 'bg-blue-600 hover:bg-blue-500 text-white',
        };
      case 'pull':
        return {
          title: 'Approve Git Pull',
          icon: ArrowDownToLine,
          confirmLabel: 'Approve & Pull',
          confirmClass: 'bg-blue-600 hover:bg-blue-500 text-white',
        };
      case 'push':
        return {
          title: 'Approve Git Push',
          icon: ArrowUpFromLine,
          confirmLabel: action.hasUpstream ? 'Approve & Push' : 'Approve & Publish Branch',
          confirmClass: 'bg-blue-600 hover:bg-blue-500 text-white',
        };
      case 'abort_merge':
        return {
          title: 'Approve Merge Abort',
          icon: RotateCcw,
          confirmLabel: 'Approve & Abort Merge',
          confirmClass: 'bg-red-600 hover:bg-red-500 text-white',
        };
    }
  })();

  const Icon = meta.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-sync-approval-title"
        className="w-full max-w-lg bg-[#141821] border border-[#252d3d] rounded-md shadow-2xl overflow-hidden text-slate-200"
      >
        <div className="px-4 py-3 border-b border-[#252d3d] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Icon className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h2 id="git-sync-approval-title" className="text-sm font-semibold text-slate-100 truncate">
              {meta.title}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close Git approval dialog"
            className="p-1 text-slate-400 hover:text-white disabled:opacity-40 rounded"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <div className="flex items-start gap-2 text-slate-300 bg-[#0e1116] border border-[#252d3d] rounded p-3">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              Explicit human approval is required for Git mutations. This action will be recorded in the project Activity Log.
            </p>
          </div>

          {action.kind === 'commit' && (
            <dl className="grid grid-cols-2 gap-y-2 text-xs">
              <dt className="text-slate-500">Branch</dt>
              <dd className="text-right font-mono text-slate-100">{action.branchName}</dd>
              <dt className="text-slate-500">Files to Commit</dt>
              <dd className="text-right font-mono text-slate-100 tabular-nums">
                {action.files.length} of {action.totalChangedCount}
              </dd>
              <dt className="text-slate-500 col-span-2 pt-1">Commit Message</dt>
              <dd className="col-span-2 font-mono text-[11px] bg-[#0e1116] border border-[#252d3d] rounded p-2 text-slate-100 break-words">
                {action.message}
              </dd>
              {action.files.length > 0 && (
                <>
                  <dt className="text-slate-500 col-span-2 pt-1">Included Paths</dt>
                  <dd className="col-span-2 max-h-28 overflow-y-auto bg-[#0e1116] border border-[#252d3d] rounded p-2 space-y-0.5 font-mono text-[11px] text-slate-300">
                    {action.files.map((fp) => (
                      <div key={fp} className="truncate">
                        {fp}
                      </div>
                    ))}
                  </dd>
                </>
              )}
            </dl>
          )}

          {action.kind === 'pull' && (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-y-2 text-xs">
                <dt className="text-slate-500">Local Branch</dt>
                <dd className="text-right font-mono text-slate-100">{action.branchName}</dd>
                <dt className="text-slate-500">Remote Source</dt>
                <dd className="text-right font-mono text-slate-100">
                  {action.upstreamBranch ?? `${action.remoteName}/${action.branchName}`}
                </dd>
                <dt className="text-slate-500">Incoming Commits</dt>
                <dd className="text-right font-mono text-slate-100 tabular-nums">{action.behind}</dd>
                <dt className="text-slate-500">Safety Checkpoint</dt>
                <dd className="text-right text-emerald-400">Automatic pre-pull checkpoint</dd>
              </dl>
              {action.uncommittedCount > 0 && (
                <div className="flex items-start gap-2 p-2.5 bg-amber-950/35 border border-amber-800/60 rounded text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    You have {action.uncommittedCount} uncommitted file(s). If incoming commits touch the same files, Git will stop cleanly without discarding your local edits.
                  </span>
                </div>
              )}
            </div>
          )}

          {action.kind === 'push' && (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-y-2 text-xs">
                <dt className="text-slate-500">Local Branch</dt>
                <dd className="text-right font-mono text-slate-100">{action.branchName}</dd>
                <dt className="text-slate-500">Remote Destination</dt>
                <dd className="text-right font-mono text-slate-100">
                  {action.upstreamBranch ?? `${action.remoteName}/${action.branchName}`}
                </dd>
                <dt className="text-slate-500">Commits to Push</dt>
                <dd className="text-right font-mono text-slate-100 tabular-nums">{action.ahead}</dd>
                <dt className="text-slate-500">History Protection</dt>
                <dd className="text-right text-emerald-400">Standard push (no force-push)</dd>
              </dl>
              {!action.hasUpstream && (
                <p className="text-[11px] text-slate-400">
                  Upstream tracking (<code className="font-mono text-slate-200">-u</code>) will be configured automatically for this branch.
                </p>
              )}
            </div>
          )}

          {action.kind === 'abort_merge' && (
            <div className="space-y-2">
              <p className="text-slate-300 leading-relaxed">
                Aborting the active merge on <span className="font-mono text-slate-100">{action.branchName}</span> will cancel merge resolution and restore the working tree to its pre-merge state.
              </p>
              {action.conflictFiles.length > 0 && (
                <div className="bg-[#0e1116] border border-[#252d3d] rounded p-2 space-y-0.5 font-mono text-[11px] text-red-300">
                  {action.conflictFiles.map((cf) => (
                    <div key={cf} className="truncate">
                      {cf}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="p-2.5 bg-red-950/50 border border-red-800/70 rounded text-red-200">
              {error}
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-[#252d3d] bg-[#10141c] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-[#252d3d] hover:bg-[#191f2b] disabled:opacity-40 rounded transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onApprove()}
            className={`px-3.5 py-1.5 text-xs font-medium disabled:opacity-40 rounded transition-colors ${meta.confirmClass}`}
          >
            {busy ? 'Executing...' : meta.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
