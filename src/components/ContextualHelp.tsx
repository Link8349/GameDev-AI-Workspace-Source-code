import { useEffect, useRef, useState } from 'react';
import { BookOpen, HelpCircle, X } from 'lucide-react';

interface ContextualHelpProps {
  title: string;
  explanation: string;
  warning?: string;
  helpTopicId?: string;
  helpLinkLabel?: string;
  onOpenHelpTopic?: (topicId: string) => void;
  align?: 'left' | 'right';
}

/**
 * Reusable contextual help trigger + accessible dark-slate popover.
 * Explains actual operational behavior, security/approval implications,
 * and links directly into the corresponding Help & Documentation chapter.
 */
export function ContextualHelp({
  title,
  explanation,
  warning,
  helpTopicId,
  helpLinkLabel = 'Open in User Guide',
  onOpenHelpTopic,
  align = 'left',
}: ContextualHelpProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Help: ${title}`}
        title={title}
        className="inline-flex items-center justify-center w-4 h-4 rounded text-slate-400 hover:text-blue-300 hover:bg-[#1f293d] transition-colors"
      >
        <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={title}
          className={`absolute top-6 z-50 w-72 p-3 bg-[#141821] border border-[#2f3b52] rounded-md shadow-xl text-left space-y-2 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-xs font-semibold text-slate-100 leading-snug">{title}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close help popover"
              className="text-slate-400 hover:text-slate-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <p className="text-[11px] text-slate-300 leading-relaxed">{explanation}</p>

          {warning && (
            <p className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-800/60 rounded px-2 py-1.5 leading-relaxed">
              {warning}
            </p>
          )}

          {helpTopicId && onOpenHelpTopic && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenHelpTopic(helpTopicId);
              }}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-blue-400 hover:text-blue-300 pt-0.5"
            >
              <BookOpen className="w-3 h-3" aria-hidden="true" />
              {helpLinkLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
