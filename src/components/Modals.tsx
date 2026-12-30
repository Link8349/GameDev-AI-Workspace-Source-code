import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, FolderOpen, X } from 'lucide-react';
import type { EngineType, RuntimeEnvironment } from '../../shared/types';
import { DestructiveExecutionLock, type DestructiveActionRequest } from './destructiveActionConfirm';
import { APP_VERSION } from '../../shared/workspaceCapabilities';
import { SQLITE_MIGRATION_COUNT, SQLITE_MIGRATION_RANGE_LABEL } from '../../shared/migrationRegistry';

function useEscapeToClose(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);
}

interface RegisterProjectModalProps {
  open: boolean;
  canPickLocalDir: boolean;
  onPickDirectory?: () => Promise<string | null>;
  onClose: () => void;
  onSubmit: (input: { name: string; rootPath: string; engineType: EngineType }) => Promise<void>;
}

export function RegisterProjectModal({
  open,
  canPickLocalDir,
  onPickDirectory,
  onClose,
  onSubmit,
}: RegisterProjectModalProps) {
  const [name, setName] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [engineType, setEngineType] = useState<EngineType>('unity');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setRootPath('');
      setEngineType('unity');
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  useEscapeToClose(open && !submitting, onClose);

  if (!open) return null;

  const handleBrowse = async () => {
    if (!onPickDirectory) return;
    const picked = await onPickDirectory();
    if (picked) {
      setRootPath(picked);
      if (!name.trim()) {
        const parts = picked.split(/[\\/]/).filter(Boolean);
        if (parts.length > 0) setName(parts[parts.length - 1]);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Project name is required.');
      return;
    }
    if (!rootPath.trim() || rootPath.trim().length < 3) {
      setError('Enter a valid local project directory path (e.g. C:\\Dev\\UnityProjects\\MyGame).');
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({ name: name.trim(), rootPath: rootPath.trim(), engineType });
      setName('');
      setRootPath('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register project.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="register-project-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
    >
      <div className="w-full max-w-md bg-[#141821] border border-[#252d3d] rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center justify-between">
          <h2 id="register-project-title" className="text-sm font-semibold text-slate-100">
            Register Local Game Project
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-40 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label htmlFor="project-name-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              Project Name
            </label>
            <input
              id="project-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Starfall Tactics"
              className="w-full px-3 py-2 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <div>
            <label htmlFor="project-path-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              Local Filesystem Path
            </label>
            <div className="flex gap-2">
              <input
                id="project-path-input"
                type="text"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="C:\Dev\UnityProjects\StarfallTactics"
                className="flex-1 px-3 py-2 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
              />
              {canPickLocalDir && (
                <button
                  type="button"
                  onClick={handleBrowse}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-slate-200 bg-[#1f293d] hover:bg-[#2a3854] rounded shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  Browse
                </button>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="project-engine-select" className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Engine
            </label>
            <select
              id="project-engine-select"
              value={engineType}
              onChange={(e) => setEngineType(e.target.value as EngineType)}
              className="w-full px-3 py-2 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100"
            >
              <option value="unity">Unity (First Priority)</option>
              <option value="unreal">Unreal Engine (Preview Architecture)</option>
              <option value="custom">Custom / Other Engine</option>
            </select>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-3.5 py-2 text-xs text-slate-300 hover:text-white border border-[#252d3d] disabled:opacity-40 rounded"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
            >
              {submitting ? 'Registering...' : 'Register Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface TextPromptModalProps {
  open: boolean;
  title: string;
  label: string;
  placeholder: string;
  initialValue?: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (value: string) => Promise<void>;
}

export function TextPromptModal({
  open,
  title,
  label,
  placeholder,
  initialValue = '',
  confirmLabel,
  onClose,
  onConfirm,
}: TextPromptModalProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError(null);
      setSubmitting(false);
    }
  }, [open, initialValue]);

  useEscapeToClose(open && !submitting, onClose);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    if (!value.trim()) {
      setError('Value cannot be empty.');
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm(value.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
    >
      <div className="w-full max-w-md bg-[#141821] border border-[#252d3d] rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label htmlFor="prompt-modal-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              {label}
            </label>
            <input
              id="prompt-modal-input"
              type="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={placeholder}
              disabled={submitting}
              autoFocus
              className="w-full px-3 py-2 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 disabled:opacity-60"
            />
          </div>
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-3.5 py-2 text-xs text-slate-300 border border-[#252d3d] disabled:opacity-40 rounded"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
            >
              {submitting ? 'Working...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ConfirmDeleteModalProps {
  targetPath: string | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function ConfirmDeleteModal({ targetPath, onClose, onConfirm }: ConfirmDeleteModalProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockRef = useRef(new DestructiveExecutionLock());

  useEffect(() => {
    setError(null);
    setDeleting(false);
  }, [targetPath]);

  useEscapeToClose(Boolean(targetPath) && !deleting, onClose);

  if (!targetPath) return null;

  const handleConfirmDelete = async () => {
    setError(null);
    await lockRef.current.runOnce(async () => {
      setDeleting(true);
      try {
        await onConfirm();
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to delete file.');
      } finally {
        setDeleting(false);
      }
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
    >
      <div className="w-full max-w-md bg-[#141821] border border-[#252d3d] rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center gap-2 text-amber-400">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-100">Confirm File Deletion</h2>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-300 leading-relaxed">
            Are you sure you want to delete <span className="font-mono text-slate-100">{targetPath}</span>? This action will be recorded in the project Activity Log.
          </p>
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={onClose}
              className="px-3.5 py-2 text-xs text-slate-300 border border-[#252d3d] disabled:opacity-40 rounded"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
              className="px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-500 disabled:opacity-50 rounded"
            >
              {deleting ? 'Deleting...' : 'Delete File'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ConfirmDestructiveActionModalProps {
  request: DestructiveActionRequest | null;
  onCancel: () => void;
  onConfirm: (request: DestructiveActionRequest) => Promise<void>;
}

export function ConfirmDestructiveActionModal({
  request,
  onCancel,
  onConfirm,
}: ConfirmDestructiveActionModalProps) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const lockRef = useRef(new DestructiveExecutionLock());

  useEffect(() => {
    setError(null);
    setConfirming(false);
    if (request) {
      // Cancel is always the safe default focus target.
      cancelButtonRef.current?.focus();
    }
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lockRef.current.isRunning()) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [request, onCancel]);

  if (!request) return null;

  const handleConfirmClick = async () => {
    setError(null);
    const result = await lockRef.current.runOnce(async () => {
      setConfirming(true);
      try {
        await onConfirm(request);
      } finally {
        setConfirming(false);
      }
    });
    if (!result.executed) return;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="destructive-confirm-title"
      data-testid="destructive-confirm-modal"
      onClick={(e) => {
        // Clicking outside cancels safely (never confirms) when not already executing.
        if (e.target === e.currentTarget && !lockRef.current.isRunning()) {
          onCancel();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
    >
      <div className="w-full max-w-lg bg-[#141821] border border-amber-800/70 rounded-lg shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center justify-between gap-2 bg-amber-950/25">
          <div className="flex items-center gap-2 text-amber-400 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <h2 id="destructive-confirm-title" className="text-sm font-semibold text-slate-100 truncate">
              {request.title}
            </h2>
          </div>
          <button
            type="button"
            disabled={confirming}
            onClick={onCancel}
            aria-label="Cancel and close confirmation dialog"
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-40 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <p className="text-slate-200 leading-relaxed">{request.summary}</p>

          <dl className="divide-y divide-[#1f2737] border border-[#252d3d] rounded bg-[#0e1116]">
            {request.details.map((item) => (
              <div key={item.label} className="px-3 py-2 flex items-start justify-between gap-3">
                <dt className="text-[11px] font-medium text-slate-400 shrink-0">{item.label}</dt>
                <dd
                  className={`text-right text-slate-200 break-all ${
                    item.mono ? 'font-mono text-[11px]' : ''
                  }`}
                >
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>

          {request.affectedFiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-300">
                Affected Files ({request.affectedFiles.length})
              </div>
              <ul className="max-h-28 overflow-y-auto px-3 py-2 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[11px] text-slate-300 space-y-1">
                {request.affectedFiles.map((filePath) => (
                  <li key={filePath} className="break-all">
                    {filePath}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {request.warnings.length > 0 && (
            <div className="p-3 bg-amber-950/30 border border-amber-800/60 rounded space-y-1 text-[11px] text-amber-200 leading-relaxed">
              {request.warnings.map((warning, idx) => (
                <p key={idx}>{warning}</p>
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              ref={cancelButtonRef}
              type="button"
              disabled={confirming}
              onClick={onCancel}
              data-testid="destructive-confirm-cancel"
              className="px-3.5 py-2 text-xs font-medium text-slate-200 hover:text-white bg-[#1a2232] hover:bg-[#232e44] border border-[#324058] disabled:opacity-40 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={confirming}
              onClick={() => {
                handleConfirmClick().catch((err) => {
                  setError(err instanceof Error ? err.message : 'Operation failed.');
                });
              }}
              data-testid="destructive-confirm-proceed"
              className="px-4 py-2 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded focus:outline-none focus:ring-2 focus:ring-amber-400"
            >
              {confirming ? 'Executing...' : request.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface RuntimeGuideModalProps {
  open: boolean;
  runtime: RuntimeEnvironment;
  downloadingPackage: boolean;
  onDownloadWindowsPackage: () => void;
  onClose: () => void;
}

export function RuntimeGuideModal({
  open,
  runtime,
  downloadingPackage,
  onDownloadWindowsPackage,
  onClose,
}: RuntimeGuideModalProps) {
  useEscapeToClose(open, onClose);

  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
    >
      <div className="w-full max-w-lg bg-[#141821] border border-[#252d3d] rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Desktop Runtime &amp; Windows 11 Download
          </h2>
          <button type="button" onClick={onClose} aria-label="Close modal" className="p-1 text-slate-400 hover:text-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-3.5 text-xs text-slate-300 leading-relaxed">
          <p>
            Current runtime:{' '}
            <strong className="font-mono text-slate-100">
              {runtime === 'electron-desktop' ? 'Electron Desktop (Local IPC Active)' : 'Browser Preview (Development Fixtures)'}
            </strong>
          </p>
          <p>
            In the cloud browser preview, local Windows filesystem access, SQLite file persistence, native Git CLI execution, and your authenticated Gemini CLI binary are not reachable. Download the Windows 11 package below to run the real Electron desktop app locally.
          </p>

          {runtime !== 'electron-desktop' && (
            <div className="p-3 bg-[#101622] border border-[#253654] rounded flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-100">Windows 11 Desktop Package (.zip)</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Includes full source, Electron config, and one-click <span className="font-mono text-slate-200">build-windows-exe.bat</span>.
                </p>
              </div>
              <button
                type="button"
                disabled={downloadingPackage}
                onClick={onDownloadWindowsPackage}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {downloadingPackage ? 'Downloading...' : 'Download (.zip)'}
              </button>
            </div>
          )}

          <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[11px] text-slate-200 space-y-1">
            <div># 1. Unzip GameDev-AI-Workspace-Windows11.zip on Windows 11</div>
            <div># 2. Double-click build-windows-exe.bat (auto-checks Git &amp; builds .exe)</div>
            <div># Outputs in release\:</div>
            <div>#  - GameDev-AI-Workspace-Portable-{APP_VERSION}.exe</div>
            <div>#  - GameDev-AI-Workspace-Setup-{APP_VERSION}.exe (upgrades earlier versions in-place)</div>
          </div>
          <p className="text-slate-400">
            Installing over earlier versions automatically migrates your local SQLite database ({SQLITE_MIGRATION_RANGE_LABEL}, {SQLITE_MIGRATION_COUNT} migrations) while preserving all existing projects, chats, snapshots, and Git history. Full setup notes are in <span className="font-mono">docs/WINDOWS_SETUP.md</span>.
          </p>
          <div className="pt-1 flex justify-end">
            <button type="button" onClick={onClose} className="px-4 py-1.5 text-xs font-medium text-slate-200 border border-[#252d3d] hover:bg-[#1f293d] rounded">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
