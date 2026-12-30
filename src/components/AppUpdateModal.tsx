import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Info,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AppUpdateInstallInput, AppUpdateState } from '../../shared/types';
import {
  GITHUB_UPDATE_REPO,
  formatUpdateTransferBytes,
  isAllowedUpdateReleaseUrl,
} from '../../shared/updateConfig';
import {
  formatDistributionLabel,
  formatSigningStatusLabel,
  type UpdateInstallSafetyResult,
} from '../utils/appUpdateSafety';

interface AppUpdateModalProps {
  open: boolean;
  updateState: AppUpdateState | null;
  safety: UpdateInstallSafetyResult;
  busy: boolean;
  actionError: string | null;
  canOpenReleaseViaBridge: boolean;
  onCheckForUpdates: () => Promise<void>;
  onDownloadUpdate: () => Promise<void>;
  onInstallUpdate: (input: AppUpdateInstallInput) => Promise<void>;
  onOpenReleasePage: (url: string) => Promise<void>;
  onClose: () => void;
}

export function AppUpdateModal({
  open,
  updateState,
  safety,
  busy,
  actionError,
  canOpenReleaseViaBridge,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenReleasePage,
  onClose,
}: AppUpdateModalProps) {
  const [createDbBackup, setCreateDbBackup] = useState(true);

  const isInstalling = updateState?.status === 'installing';

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !isInstalling) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, isInstalling, onClose]);

  if (!open) return null;

  const state: AppUpdateState = updateState ?? {
    status: 'unsupported',
    distribution: 'browser_preview',
    autoUpdateSupported: false,
    currentVersion: '1.2.0',
    availableVersion: null,
    releaseName: null,
    releaseDate: null,
    releaseNotes: null,
    releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
    codeSigningStatus: 'unsigned_qa',
    downloadProgress: null,
    backupPathBeforeInstall: null,
    lastCheckedAt: null,
    statusMessage: 'Automatic desktop updates apply only to the installed Windows 11 Electron app.',
    errorMessage: null,
  };

  const safeReleaseUrl = isAllowedUpdateReleaseUrl(state.releaseUrl)
    ? state.releaseUrl
    : GITHUB_UPDATE_REPO.releasesUrl;

  const isChecking = state.status === 'checking';
  const isDownloading = state.status === 'downloading';
  const isDownloaded = state.status === 'downloaded';
  const isAvailable = state.status === 'available';
  const progressPct = Math.max(0, Math.min(100, Math.round(state.downloadProgress?.percent ?? 0)));

  const canCheck =
    !busy &&
    !isChecking &&
    !isDownloading &&
    !isInstalling &&
    (state.autoUpdateSupported || state.distribution === 'windows_portable' || state.distribution === 'browser_preview');

  const canDownload = !busy && isAvailable && state.autoUpdateSupported;
  const canInstallNow = !busy && isDownloaded && state.autoUpdateSupported && safety.canRestartSafely;
  const canInstallOnQuit = !busy && isDownloaded && state.autoUpdateSupported;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy && !isInstalling) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-update-modal-title"
        data-testid="app-update-modal"
        className="w-full max-w-xl bg-[#141821] border border-[#2a3347] rounded-lg shadow-2xl text-slate-200 overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#252d3d] bg-[#10141c]">
          <div className="flex items-center gap-2 min-w-0">
            <ArrowUpCircle className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h2 id="app-update-modal-title" className="text-sm font-semibold text-slate-100 truncate">
              Desktop Updates (Windows 11)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy || isInstalling}
            aria-label="Close Desktop Updates dialog"
            className="p-1 text-slate-400 hover:text-white disabled:opacity-40 rounded"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3.5 max-h-[75vh] overflow-y-auto">
          {/* Version & Runtime Summary Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="p-2.5 rounded bg-[#0e1116] border border-[#252d3d]">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Current Version</div>
              <div className="mt-0.5 text-sm font-mono font-semibold text-slate-100">
                v{state.currentVersion}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#0e1116] border border-[#252d3d]">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Distribution</div>
              <div className="mt-0.5 text-xs font-medium text-slate-200">
                {formatDistributionLabel(state.distribution)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#0e1116] border border-[#252d3d]">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Package Signing</div>
              <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium">
                {state.codeSigningStatus === 'signed' ? (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                    <span className="text-emerald-300">{formatSigningStatusLabel(state.codeSigningStatus)}</span>
                  </>
                ) : (
                  <>
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                    <span className="text-amber-300">{formatSigningStatusLabel(state.codeSigningStatus)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Primary Status Banner */}
          <div
            role={state.status === 'error' ? 'alert' : 'status'}
            className={`p-3 rounded border text-xs space-y-1 ${
              state.status === 'error'
                ? 'bg-red-950/40 border-red-900/70 text-red-200'
                : isDownloaded
                  ? 'bg-emerald-950/40 border-emerald-800/70 text-emerald-200'
                  : isAvailable
                    ? 'bg-blue-950/40 border-blue-800/70 text-blue-100'
                    : 'bg-[#0e1116] border-[#252d3d] text-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {state.status === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                ) : isDownloaded ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-100">{state.statusMessage}</div>
                  {state.availableVersion && (
                    <div className="text-[11px] text-slate-300">
                      Available release:{' '}
                      <span className="font-mono text-slate-100">v{state.availableVersion}</span>
                      {state.releaseDate ? ` · Published ${new Date(state.releaseDate).toLocaleDateString()}` : ''}
                    </div>
                  )}
                  {state.lastCheckedAt && (
                    <div className="text-[11px] text-slate-400">
                      Last checked: {new Date(state.lastCheckedAt).toLocaleString()}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {state.errorMessage && (
              <div className="pt-1.5 text-[11px] text-red-300 border-t border-red-900/50">
                {state.errorMessage}
              </div>
            )}
          </div>

          {/* Inline Action Error */}
          {actionError && (
            <div
              role="alert"
              className="p-2.5 rounded bg-red-950/50 border border-red-900/70 text-xs text-red-200 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Unsigned QA Signing Disclosure */}
          {state.codeSigningStatus !== 'signed' && (
            <div className="p-2.5 rounded bg-amber-950/30 border border-amber-800/50 text-[11px] text-amber-200/90 leading-relaxed">
              <strong className="font-semibold text-amber-200">Code-Signing Notice:</strong> Releases are currently
              configured without a Windows Authenticode certificate (Unsigned QA mode). Windows SmartScreen may show a
              publisher warning until an official certificate is configured in the GitHub release workflow.
            </div>
          )}

          {/* Live Download Progress */}
          {isDownloading && (
            <div className="p-3 rounded bg-[#0e1116] border border-blue-900/60 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-blue-200">Downloading update package...</span>
                <span className="font-mono tabular-nums text-blue-300">{progressPct}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Update download progress"
                className="w-full h-2 rounded bg-[#1b2232] overflow-hidden"
              >
                <div
                  className="h-full bg-blue-500 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {state.downloadProgress && (
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                  <span>
                    {formatUpdateTransferBytes(state.downloadProgress.transferredBytes)} /{' '}
                    {formatUpdateTransferBytes(state.downloadProgress.totalBytes)}
                  </span>
                  <span>{formatUpdateTransferBytes(state.downloadProgress.bytesPerSecond)}/s</span>
                </div>
              )}
            </div>
          )}

          {/* Sanitized Release Notes */}
          {state.releaseNotes && (
            <div className="rounded bg-[#0e1116] border border-[#252d3d] overflow-hidden">
              <div className="px-3 py-1.5 bg-[#121722] border-b border-[#252d3d] text-[11px] font-medium text-slate-300">
                Release Notes {state.releaseName ? `— ${state.releaseName}` : ''}
              </div>
              <pre className="p-3 text-xs text-slate-300 whitespace-pre-wrap font-sans max-h-40 overflow-y-auto leading-relaxed">
                {state.releaseNotes}
              </pre>
            </div>
          )}

          {/* Pre-Install Safety Guards & SQLite Backup Option (when downloaded) */}
          {isDownloaded && state.autoUpdateSupported && (
            <div className="space-y-2.5">
              {safety.blockers.length > 0 ? (
                <div
                  role="alert"
                  className="p-3 rounded bg-amber-950/40 border border-amber-700/70 space-y-2"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                    <span>Restart &amp; Install Paused for Safety ({safety.blockers.length})</span>
                  </div>
                  <ul className="space-y-1.5 text-[11px] text-amber-100/90">
                    {safety.blockers.map((blocker) => (
                      <li key={blocker.kind} className="leading-snug">
                        <span className="font-semibold text-amber-200">{blocker.title}:</span> {blocker.detail}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-amber-300/90">
                    Resolve the items above to enable <strong>Restart &amp; Install Now</strong>, or choose{' '}
                    <strong>Install on Quit</strong> so the update applies safely when you close the app later.
                  </p>
                </div>
              ) : (
                <div className="p-2.5 rounded bg-emerald-950/30 border border-emerald-800/60 text-[11px] text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  <span>
                    Pre-install safety checks passed: no unsaved editor tabs, active agent/Unity tasks, or unfinished
                    Git merges detected.
                  </span>
                </div>
              )}

              <label className="flex items-start gap-2 p-2.5 rounded bg-[#0e1116] border border-[#252d3d] cursor-pointer">
                <input
                  type="checkbox"
                  checked={createDbBackup}
                  onChange={(e) => setCreateDbBackup(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-[#141821] text-blue-500"
                />
                <span className="text-xs text-slate-300 leading-snug">
                  <span className="font-medium text-slate-100 inline-flex items-center gap-1">
                    <Database className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                    Create pre-update SQLite database backup (recommended)
                  </span>
                  <span className="block text-[11px] text-slate-400 mt-0.5">
                    Saves a timestamped copy of your workspace database before installing so you can roll back cleanly
                    if needed.
                  </span>
                </span>
              </label>
            </div>
          )}

          {state.backupPathBeforeInstall && (
            <div className="p-2.5 rounded bg-[#0e1116] border border-emerald-900/60 text-[11px] text-emerald-300 break-all">
              Pre-update SQLite backup saved at: <span className="font-mono">{state.backupPathBeforeInstall}</span>
            </div>
          )}

          {/* Release Source Metadata */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400 border-t border-[#252d3d]">
            <span>
              Update Source:{' '}
              <span className="font-mono text-slate-300">
                {GITHUB_UPDATE_REPO.owner}/{GITHUB_UPDATE_REPO.repo}
              </span>
            </span>
            {canOpenReleaseViaBridge ? (
              <button
                type="button"
                onClick={() => void onOpenReleasePage(safeReleaseUrl)}
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium"
              >
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                Open GitHub Releases
              </button>
            ) : (
              <a
                href={safeReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium"
              >
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                Open GitHub Releases
              </a>
            )}
          </div>
        </div>

        {/* Footer Actions (Explicit Human Approval for Download & Install) */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-[#252d3d] bg-[#10141c]">
          <button
            type="button"
            disabled={!canCheck}
            onClick={() => void onCheckForUpdates()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1a2233] hover:bg-[#232e45] border border-[#2f3b54] disabled:opacity-40 rounded transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{isChecking ? 'Checking...' : 'Check for Updates'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {isAvailable && state.autoUpdateSupported && (
              <button
                type="button"
                disabled={!canDownload}
                onClick={() => void onDownloadUpdate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded transition-colors"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Approve &amp; Download Update</span>
              </button>
            )}

            {isDownloaded && state.autoUpdateSupported && (
              <>
                <button
                  type="button"
                  disabled={!canInstallOnQuit}
                  onClick={() =>
                    void onInstallUpdate({
                      approved: true,
                      mode: 'install_on_quit',
                      createDbBackup,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1a2233] hover:bg-[#232e45] border border-[#2f3b54] disabled:opacity-40 rounded transition-colors"
                >
                  <span>Install on Quit</span>
                </button>
                <button
                  type="button"
                  disabled={!canInstallNow}
                  onClick={() =>
                    void onInstallUpdate({
                      approved: true,
                      mode: 'restart_now',
                      createDbBackup,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded transition-colors"
                >
                  <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Approve, Restart &amp; Install</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={busy || isInstalling}
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-[#252d3d] hover:border-slate-600 disabled:opacity-40 rounded transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
