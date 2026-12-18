import { useEffect, useState } from 'react';
import { AlertTriangle, Download, FolderOpen, X } from 'lucide-react';
import type { EngineType, RuntimeEnvironment } from '../../shared/types';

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

  useEscapeToClose(open, onClose);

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
        if (e.target === e.currentTarget) onClose();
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
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-100 rounded"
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
              onClick={onClose}
              className="px-3.5 py-2 text-xs text-slate-300 hover:text-white border border-[#252d3d] rounded"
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

  useEscapeToClose(open, onClose);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!value.trim()) {
      setError('Value cannot be empty.');
      return;
    }
    try {
      await onConfirm(value.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
    >
      <div className="w-full max-w-md bg-[#141821] border border-[#252d3d] rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252d3d] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close modal" className="p-1 text-slate-400 hover:text-slate-100">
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
              autoFocus
              className="w-full px-3 py-2 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100"
            />
          </div>
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 text-xs text-slate-300 border border-[#252d3d] rounded">
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded">
              {confirmLabel}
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
  useEscapeToClose(Boolean(targetPath), onClose);

  if (!targetPath) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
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
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 text-xs text-slate-300 border border-[#252d3d] rounded">
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                await onConfirm();
                onClose();
              }}
              className="px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-500 rounded"
            >
              Delete File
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
            <div>#  - GameDev-AI-Workspace-Portable-1.2.0.exe</div>
            <div>#  - GameDev-AI-Workspace-Setup-1.2.0.exe (upgrades earlier versions in-place)</div>
          </div>
          <p className="text-slate-400">
            Installing over earlier versions automatically migrates your local SQLite database (Migrations 001–010) while preserving all existing projects, chats, snapshots, and Git history. Full setup notes are in <span className="font-mono">docs/WINDOWS_SETUP.md</span>.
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
