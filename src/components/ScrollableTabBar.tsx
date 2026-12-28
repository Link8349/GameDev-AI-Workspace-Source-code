import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface ScrollableTabItem<T extends string = string> {
  id: T;
  label: string;
  compactLabel?: string;
  icon?: LucideIcon;
  count?: number;
}

interface ScrollableTabBarProps<T extends string> {
  ariaLabel: string;
  tabs: ReadonlyArray<ScrollableTabItem<T>>;
  activeTab: T;
  onSelectTab: (id: T) => void;
  className?: string;
  tabClassName?: string;
  activeTabClassName?: string;
  inactiveTabClassName?: string;
  /** Optional right-side slot (e.g. filters or collapse toggle) */
  rightSlot?: React.ReactNode;
}

/**
 * Responsive, keyboard-accessible secondary tab bar that prevents silent clipping
 * at 1100px-1440px+ viewports by providing visible left/right scroll buttons,
 * edge fade affordances, active-tab scroll-into-view, and ArrowLeft/ArrowRight navigation.
 */
export function ScrollableTabBar<T extends string>({
  ariaLabel,
  tabs,
  activeTab,
  onSelectTab,
  className = 'px-3 py-1.5 bg-[#11151e] border-b border-[#252d3d]',
  tabClassName = 'px-2.5 py-1 text-xs font-medium rounded',
  activeTabClassName = 'bg-[#1f293d] text-slate-100 border border-[#324361]',
  inactiveTabClassName = 'text-slate-400 hover:text-slate-200 border border-transparent',
  rightSlot,
}: ScrollableTabBarProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Map<T, HTMLButtonElement | null>>(new Map());
  const [overflow, setOverflow] = useState({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  const measureOverflow = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const isOverflowing = el.scrollWidth - el.clientWidth > 2;
    const canScrollLeft = el.scrollLeft > 2;
    const canScrollRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setOverflow((prev) =>
      prev.isOverflowing === isOverflowing &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { isOverflowing, canScrollLeft, canScrollRight },
    );
  }, []);

  useEffect(() => {
    measureOverflow();
    const el = listRef.current;
    if (!el) return;

    const onScroll = () => measureOverflow();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measureOverflow);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measureOverflow());
      observer.observe(el);
    }

    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measureOverflow);
      observer?.disconnect();
    };
  }, [measureOverflow, tabs]);

  useEffect(() => {
    const activeBtn = tabButtonRefs.current.get(activeTab);
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    measureOverflow();
  }, [activeTab, measureOverflow]);

  const scrollByDelta = (delta: number) => {
    listRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (tabs.length === 0) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const target = tabs[nextIdx];
      onSelectTab(target.id);
      tabButtonRefs.current.get(target.id)?.focus();
    }
  };

  return (
    <div className={`flex items-center justify-between gap-1.5 min-w-0 shrink-0 ${className}`}>
      <div className="relative flex-1 min-w-0 flex items-center gap-1">
        {overflow.isOverflowing && (
          <button
            type="button"
            onClick={() => scrollByDelta(-160)}
            disabled={!overflow.canScrollLeft}
            aria-label={`Scroll ${ariaLabel} left`}
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-30 rounded border border-[#252d3d] bg-[#0e1116] shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}

        <div className="relative flex-1 min-w-0">
          {overflow.canScrollLeft && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-[#11151e] to-transparent z-10"
            />
          )}
          <div
            ref={listRef}
            role="tablist"
            aria-label={ariaLabel}
            className="flex items-center gap-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tab, idx) => {
              const Icon = tab.icon;
              const isActive = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  ref={(node) => {
                    tabButtonRefs.current.set(tab.id, node);
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  title={tab.label}
                  onClick={() => onSelectTab(tab.id)}
                  onKeyDown={(e) => handleKeyDown(e, idx)}
                  className={`inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${tabClassName} ${
                    isActive ? activeTabClassName : inactiveTabClassName
                  }`}
                >
                  {Icon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      ({tab.count})
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {overflow.canScrollRight && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-[#11151e] to-transparent z-10"
            />
          )}
        </div>

        {overflow.isOverflowing && (
          <button
            type="button"
            onClick={() => scrollByDelta(160)}
            disabled={!overflow.canScrollRight}
            aria-label={`Scroll ${ariaLabel} right`}
            className="p-1 text-slate-400 hover:text-slate-100 disabled:opacity-30 rounded border border-[#252d3d] bg-[#0e1116] shrink-0"
          >
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {rightSlot && <div className="flex items-center gap-1.5 shrink-0">{rightSlot}</div>}
    </div>
  );
}
