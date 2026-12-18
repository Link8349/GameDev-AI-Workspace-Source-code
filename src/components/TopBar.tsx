import { BookOpen, Cpu, Download, Film, FolderPlus, Gauge, GitBranch, Layers, MessageSquare, Palette, ShieldCheck, Code2, Monitor, Users } from 'lucide-react';
import type { Project, RuntimeEnvironment } from '../../shared/types';

export type CenterMode =
  | 'editor'
  | 'agent'
  | 'execution'
  | 'art_direction'
  | 'animation_studio'
  | 'approvals'
  | 'team'
  | 'token_benchmark'
  | 'help';

interface TopBarProps {
  activeProject: Project | null;
  centerMode: CenterMode;
  onChangeCenterMode: (mode: CenterMode) => void;
  pendingApprovalCount: number;
  activeExecutionCount?: number;
  teamConflictCount?: number;
  runtime: RuntimeEnvironment;
  downloadingPackage: boolean;
  onDownloadWindowsPackage: () => void;
  onOpenRegisterProject: () => void;
  onOpenRuntimeGuide: () => void;
}

export function TopBar({
  activeProject,
  centerMode,
  onChangeCenterMode,
  pendingApprovalCount,
  activeExecutionCount = 0,
  teamConflictCount = 0,
  runtime,
  downloadingPackage,
  onDownloadWindowsPackage,
  onOpenRegisterProject,
  onOpenRuntimeGuide,
}: TopBarProps) {
  return (
    <header className="h-12 shrink-0 flex items-center justify-between gap-3 px-4 bg-[#141821] border-b border-[#252d3d] select-none">
      {/* Zone 1: Brand + Contextual Project Breadcrumb */}
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span className="text-sm font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          GameDev AI Workspace
        </span>
        {activeProject && (
          <div className="hidden xl:flex items-center gap-2 text-xs text-slate-400 min-w-0 overflow-hidden">
            <span aria-hidden="true" className="text-slate-600 shrink-0">
              /
            </span>
            <span className="font-medium text-slate-200 truncate">{activeProject.name}</span>
            <span aria-hidden="true" className="hidden 2xl:inline text-slate-600 shrink-0">
              ·
            </span>
            <span className="hidden 2xl:inline font-mono text-[11px] text-slate-400 whitespace-nowrap shrink-0">
              {activeProject.engineType === 'unity'
                ? `Unity ${activeProject.engineVersion}`
                : activeProject.engineType === 'unreal'
                  ? `Unreal ${activeProject.engineVersion}`
                  : activeProject.engineVersion}
            </span>
            {activeProject.gitBranch && (
              <>
                <span aria-hidden="true" className="hidden 2xl:inline text-slate-600 shrink-0">
                  ·
                </span>
                <span className="hidden 2xl:inline-flex items-center gap-1 font-mono text-[11px] text-slate-300 whitespace-nowrap shrink-0">
                  <GitBranch className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  {activeProject.gitBranch}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Zone 2: Central Workspace Mode Switcher */}
      <nav aria-label="Workspace views" className="flex items-center gap-1 p-1 bg-[#0e1116] border border-[#252d3d] rounded-md shrink-0 overflow-x-auto">
        <button
          type="button"
          onClick={() => onChangeCenterMode('editor')}
          aria-pressed={centerMode === 'editor'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'editor'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
          Editor
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('agent')}
          aria-pressed={centerMode === 'agent'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'agent'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
          Gemini Agent
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('execution')}
          aria-pressed={centerMode === 'execution'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'execution'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
          Execution
          {activeExecutionCount > 0 && (
            <span className="font-mono text-[11px] text-blue-400 tabular-nums">({activeExecutionCount})</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('art_direction')}
          aria-pressed={centerMode === 'art_direction'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'art_direction'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Palette className="w-3.5 h-3.5" aria-hidden="true" />
          Art Direction
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('animation_studio')}
          aria-pressed={centerMode === 'animation_studio'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'animation_studio'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Film className="w-3.5 h-3.5" aria-hidden="true" />
          Animation Studio
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('approvals')}
          aria-pressed={centerMode === 'approvals'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'approvals'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          Approvals
          {pendingApprovalCount > 0 && (
            <span className="font-mono text-[11px] text-amber-400 tabular-nums">({pendingApprovalCount})</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('team')}
          aria-pressed={centerMode === 'team'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'team'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="w-3.5 h-3.5" aria-hidden="true" />
          Team
          {teamConflictCount > 0 && (
            <span className="font-mono text-[11px] text-amber-400 tabular-nums">({teamConflictCount})</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('token_benchmark')}
          aria-pressed={centerMode === 'token_benchmark'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'token_benchmark'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Gauge className="w-3.5 h-3.5" aria-hidden="true" />
          Token Benchmark
        </button>
        <button
          type="button"
          onClick={() => onChangeCenterMode('help')}
          aria-pressed={centerMode === 'help'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
            centerMode === 'help'
              ? 'bg-[#1f293d] text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
          Help
        </button>
      </nav>

      {/* Zone 3: Runtime Context + Windows Download + Primary Action */}
      <div className="flex items-center gap-2 shrink-0">
        {runtime !== 'electron-desktop' && (
          <button
            type="button"
            disabled={downloadingPackage}
            onClick={onDownloadWindowsPackage}
            title="Download Windows 11 Desktop Package (.zip)"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-emerald-300 bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-800/70 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{downloadingPackage ? 'Downloading...' : 'Download PC (.zip)'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenRuntimeGuide}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white border border-[#252d3d] hover:border-slate-600 rounded transition-colors whitespace-nowrap shrink-0"
        >
          {runtime === 'electron-desktop' ? (
            <Layers className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
          ) : (
            <Monitor className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
          )}
          <span>{runtime === 'electron-desktop' ? 'Electron Desktop' : 'Browser Preview'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenRegisterProject}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors whitespace-nowrap shrink-0"
        >
          <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
          Register Project
        </button>
      </div>
    </header>
  );
}
