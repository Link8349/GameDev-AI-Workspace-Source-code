import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Code2,
  Cpu,
  Download,
  Film,
  FolderPlus,
  Gauge,
  GitBranch,
  Layers,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  Palette,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { AppUpdateState, Project, RuntimeEnvironment } from '../../shared/types';
import { getTopBarUpdateBadge } from '../utils/appUpdateSafety';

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
  updateState?: AppUpdateState | null;
  onOpenUpdateModal?: () => void;
}

interface NavItemConfig {
  id: CenterMode;
  label: string;
  compactLabel: string;
  icon: typeof Code2;
  badgeCount?: number;
  badgeColorClass?: string;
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
  updateState = null,
  onOpenUpdateModal,
}: TopBarProps) {
  const navRef = useRef<HTMLElement | null>(null);
  const viewsMenuRef = useRef<HTMLDivElement | null>(null);
  const [navOverflow, setNavOverflow] = useState({ canScrollLeft: false, canScrollRight: false, isOverflowing: false });
  const [viewsMenuOpen, setViewsMenuOpen] = useState(false);

  const navItems: NavItemConfig[] = [
    { id: 'editor', label: 'Editor', compactLabel: 'Editor', icon: Code2 },
    { id: 'agent', label: 'Gemini Agent', compactLabel: 'Agent', icon: MessageSquare },
    {
      id: 'execution',
      label: 'Execution',
      compactLabel: 'Execution',
      icon: Cpu,
      badgeCount: activeExecutionCount,
      badgeColorClass: 'text-blue-400',
    },
    { id: 'art_direction', label: 'Art Direction', compactLabel: 'Art', icon: Palette },
    { id: 'animation_studio', label: 'Animation Studio', compactLabel: 'Animation', icon: Film },
    {
      id: 'approvals',
      label: 'Approvals',
      compactLabel: 'Approvals',
      icon: ShieldCheck,
      badgeCount: pendingApprovalCount,
      badgeColorClass: 'text-amber-400',
    },
    {
      id: 'team',
      label: 'Team',
      compactLabel: 'Team',
      icon: Users,
      badgeCount: teamConflictCount,
      badgeColorClass: 'text-amber-400',
    },
    { id: 'token_benchmark', label: 'Token Benchmark', compactLabel: 'Tokens', icon: Gauge },
    { id: 'help', label: 'Help', compactLabel: 'Help', icon: BookOpen },
  ];

  const updateOverflowState = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const isOverflowing = el.scrollWidth - el.clientWidth > 2;
    const canScrollLeft = el.scrollLeft > 2;
    const canScrollRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setNavOverflow((prev) =>
      prev.isOverflowing === isOverflowing &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { isOverflowing, canScrollLeft, canScrollRight },
    );
  }, []);

  useEffect(() => {
    updateOverflowState();
    const el = navRef.current;
    if (!el) return;

    const handleScroll = () => updateOverflowState();
    el.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', updateOverflowState);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => updateOverflowState());
      observer.observe(el);
    }

    return () => {
      el.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', updateOverflowState);
      observer?.disconnect();
    };
  }, [updateOverflowState, pendingApprovalCount, activeExecutionCount, teamConflictCount, runtime, updateState?.status]);

  useEffect(() => {
    if (!viewsMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (viewsMenuRef.current && !viewsMenuRef.current.contains(e.target as Node)) {
        setViewsMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setViewsMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [viewsMenuOpen]);

  const scrollNavBy = (delta: number) => {
    navRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <header className="h-12 shrink-0 w-full min-w-0 flex items-center justify-between gap-2 px-3 bg-[#141821] border-b border-[#252d3d] select-none">
      {/* Zone 1: Brand + Contextual Project Breadcrumb (never collapses to a single letter) */}
      <div className="flex items-center gap-2 shrink-0 min-w-0">
        <span
          title="GameDev AI Workspace"
          data-testid="topbar-brand"
          className="text-sm font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          <span className="hidden min-[1280px]:inline">GameDev AI Workspace</span>
          <span className="min-[1280px]:hidden">GameDev AI</span>
        </span>
        {activeProject && (
          <div className="hidden 2xl:flex items-center gap-1.5 text-xs text-slate-400 min-w-0 max-w-[220px] overflow-hidden">
            <span aria-hidden="true" className="text-slate-600 shrink-0">
              /
            </span>
            <span className="font-medium text-slate-200 truncate" title={activeProject.name}>
              {activeProject.name}
            </span>
            {activeProject.gitBranch && (
              <>
                <span aria-hidden="true" className="hidden min-[1750px]:inline text-slate-600 shrink-0">
                  ·
                </span>
                <span className="hidden min-[1750px]:inline-flex items-center gap-1 font-mono text-[11px] text-slate-300 whitespace-nowrap shrink-0">
                  <GitBranch className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  {activeProject.gitBranch}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Zone 2: Central Workspace Mode Switcher (shrink-safe + overflow scroll & Views menu) */}
      <div className="flex-1 min-w-0 flex items-center justify-center gap-1">
        {navOverflow.isOverflowing && (
          <button
            type="button"
            onClick={() => scrollNavBy(-180)}
            disabled={!navOverflow.canScrollLeft}
            aria-label="Scroll workspace views left"
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-30 rounded border border-[#252d3d] bg-[#0e1116] shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}

        <nav
          ref={navRef}
          aria-label="Workspace views"
          className="flex items-center gap-0.5 p-1 bg-[#0e1116] border border-[#252d3d] rounded-md min-w-0 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = centerMode === item.id;
            const badge = item.badgeCount && item.badgeCount > 0 ? item.badgeCount : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeCenterMode(item.id)}
                aria-pressed={active}
                title={item.label}
                aria-label={badge > 0 ? `${item.label} (${badge})` : item.label}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden min-[1420px]:inline">{item.label}</span>
                <span className="min-[1420px]:hidden">{item.compactLabel}</span>
                {badge > 0 && (
                  <span className={`font-mono text-[11px] tabular-nums ${item.badgeColorClass ?? 'text-slate-300'}`}>
                    ({badge})
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {navOverflow.isOverflowing && (
          <>
            <button
              type="button"
              onClick={() => scrollNavBy(180)}
              disabled={!navOverflow.canScrollRight}
              aria-label="Scroll workspace views right"
              className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-30 rounded border border-[#252d3d] bg-[#0e1116] shrink-0"
            >
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <div ref={viewsMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setViewsMenuOpen((o) => !o)}
                aria-haspopup="menu"
                aria-expanded={viewsMenuOpen}
                aria-label="All workspace views"
                title="All workspace views"
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-300 hover:text-white border border-[#252d3d] bg-[#0e1116] rounded shrink-0"
              >
                <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="sr-only">Views</span>
              </button>
              {viewsMenuOpen && (
                <div
                  role="menu"
                  aria-label="All workspace views menu"
                  className="absolute right-0 mt-1.5 w-52 py-1 bg-[#141821] border border-[#2d3748] rounded-md shadow-xl z-50"
                >
                  {navItems.map((item) => {
                    const Icon = item.icon;
                    const active = centerMode === item.id;
                    const badge = item.badgeCount && item.badgeCount > 0 ? item.badgeCount : 0;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onChangeCenterMode(item.id);
                          setViewsMenuOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-left transition-colors ${
                          active
                            ? 'bg-[#1f293d] text-slate-100 font-medium'
                            : 'text-slate-300 hover:bg-[#1a2233] hover:text-white'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{item.label}</span>
                        </span>
                        {badge > 0 && (
                          <span className={`font-mono text-[11px] tabular-nums ${item.badgeColorClass ?? 'text-slate-300'}`}>
                            ({badge})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Zone 3: Runtime Context + Windows Download + Primary Action (always reachable) */}
      <div className="flex items-center gap-1.5 shrink-0">
        {runtime !== 'electron-desktop' && (
          <button
            type="button"
            disabled={downloadingPackage}
            onClick={onDownloadWindowsPackage}
            title="Download Windows 11 Desktop Package (.zip)"
            aria-label={downloadingPackage ? 'Downloading Windows 11 Desktop Package' : 'Download PC (.zip)'}
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-emerald-300 bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-800/70 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden 2xl:inline">
              {downloadingPackage ? 'Downloading...' : 'Download PC (.zip)'}
            </span>
            <span className="2xl:hidden">
              {downloadingPackage ? 'Saving...' : 'PC .zip'}
            </span>
          </button>
        )}

        {onOpenUpdateModal && (() => {
          const badge = getTopBarUpdateBadge(updateState);
          const toneClass =
            badge.tone === 'ready'
              ? 'text-emerald-200 bg-emerald-950/60 hover:bg-emerald-900/70 border-emerald-700/80'
              : badge.tone === 'attention'
                ? 'text-blue-200 bg-blue-950/60 hover:bg-blue-900/70 border-blue-700/80'
                : badge.tone === 'info'
                  ? 'text-sky-200 bg-sky-950/50 hover:bg-sky-900/60 border-sky-800/70'
                  : badge.tone === 'error'
                    ? 'text-amber-200 bg-amber-950/50 hover:bg-amber-900/60 border-amber-800/70'
                    : 'text-slate-300 hover:text-white border-[#252d3d] hover:border-slate-600';
          return (
            <button
              type="button"
              onClick={onOpenUpdateModal}
              data-testid="topbar-update-button"
              title={badge.tooltip}
              aria-label={`Desktop Updates: ${badge.label}`}
              className={`relative inline-flex items-center gap-1 px-2 py-1.5 text-xs border rounded transition-colors whitespace-nowrap shrink-0 ${toneClass}`}
            >
              {badge.spinning ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
              ) : (
                <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="hidden 2xl:inline tabular-nums">{badge.label}</span>
              <span className="2xl:hidden tabular-nums">{badge.compactLabel}</span>
              {badge.highlightDot && (
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    badge.tone === 'ready' ? 'bg-emerald-400' : 'bg-blue-400'
                  }`}
                />
              )}
            </button>
          );
        })()}

        <button
          type="button"
          onClick={onOpenRuntimeGuide}
          title={runtime === 'electron-desktop' ? 'Electron Desktop Runtime Guide' : 'Browser Preview Runtime Guide'}
          aria-label={runtime === 'electron-desktop' ? 'Electron Desktop' : 'Browser Preview'}
          className="inline-flex items-center gap-1 px-2 py-1.5 text-xs text-slate-300 hover:text-white border border-[#252d3d] hover:border-slate-600 rounded transition-colors whitespace-nowrap shrink-0"
        >
          {runtime === 'electron-desktop' ? (
            <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <Monitor className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
          )}
          <span className="hidden 2xl:inline">
            {runtime === 'electron-desktop' ? 'Electron Desktop' : 'Browser Preview'}
          </span>
          <span className="2xl:hidden">
            {runtime === 'electron-desktop' ? 'Desktop' : 'Preview'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenRegisterProject}
          data-testid="topbar-register-project"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors whitespace-nowrap shrink-0"
        >
          <FolderPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Register Project</span>
        </button>
      </div>
    </header>
  );
}
