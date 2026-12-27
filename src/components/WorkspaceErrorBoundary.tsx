import {
  Component,
  lazy,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { AlertTriangle, ArrowLeft, Loader2, RefreshCw, RotateCcw } from 'lucide-react';

export interface SanitizedWorkspaceErrorLog {
  workspaceId: string;
  errorName: string;
  message: string;
  stackSummary: string;
  attempt: number;
  timestamp: string;
}

export interface WorkspaceErrorLogger {
  (record: SanitizedWorkspaceErrorLog): void;
}

const MAX_MESSAGE_LENGTH = 240;
const MAX_STACK_LINES = 5;
const MAX_STACK_LINE_LENGTH = 160;
const MAX_WORKSPACE_ID_LENGTH = 64;
const DEFAULT_MAX_MANUAL_RETRIES_WARNING = 3;

const SECRET_PATTERNS: RegExp[] = [
  // Common API keys & tokens
  /\bAIza[0-9A-Za-z\-_]{12,}\b/g,
  /\bsk-[0-9A-Za-z\-_]{12,}\b/g,
  /\bgh[pousr]_[0-9A-Za-z]{12,}\b/g,
  /\bgithub_pat_[0-9A-Za-z_]{12,}\b/g,
  /\bBearer\s+[0-9A-Za-z\-._~+/]+=*/gi,
  /\b(api[_-]?key|access[_-]?key|private[_-]?key|key|token|secret|password|passwd|authorization|cookie)\s*[:=]\s*["']?[^\s"',;}{]+["']?/gi,
  // Query string parameters that may hold secrets/paths
  /([?&](?:key|token|secret|auth|signature|sig)=)[^&\s]+/gi,
];

const PATH_PATTERNS: RegExp[] = [
  // file:// URLs (Windows or POSIX) -> keep basename only
  /file:\/\/\/[^\s):'"`]*[\\/]([^\\/:\s)'"`?]+)[^\s)'"`]*/gi,
  // Windows absolute paths (e.g. C:\Users\alice\secret\file.ts) -> keep basename only
  /[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n\s]+\\)*([^\\/:*?"<>|\r\n\s]+)/g,
  // Windows forward-slash absolute paths (e.g. C:/Users/alice/project/file.ts)
  /[A-Za-z]:\/(?:[^/:*?"<>|\r\n\s]+\/)*([^/:*?"<>|\r\n\s]+)/g,
  // POSIX absolute paths with >= 2 segments (e.g. /home/alice/project/secret.cs)
  /(?:^|[\s(['"])(\/(?:[A-Za-z0-9._-]+\/)+([A-Za-z0-9._-]+))/g,
];

const CONTENT_BLOCK_PATTERNS: RegExp[] = [
  // Strip quoted multiline snippets or long quoted payloads (> 48 chars)
  /"[^"\r\n]{48,}"/g,
  /'[^'\r\n]{48,}'/g,
  /`[^`]{48,}`/g,
];

function sanitizeWorkspaceId(workspaceId: string): string {
  const cleaned = String(workspaceId || 'unknown')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, MAX_WORKSPACE_ID_LENGTH);
  return cleaned || 'unknown';
}

function redactPathsAndSecrets(raw: string): string {
  let out = raw;

  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, group1?: string) => {
      if (match.toLowerCase().startsWith('bearer ')) return 'Bearer [REDACTED]';
      if (match.startsWith('?') || match.startsWith('&')) return `${group1 ?? ''}[REDACTED]`;
      if (group1 && /^[a-z_-]+$/i.test(group1)) return `${group1}=[REDACTED]`;
      return '[REDACTED]';
    });
  }

  for (const pattern of CONTENT_BLOCK_PATTERNS) {
    out = out.replace(pattern, '"[REDACTED_CONTENT]"');
  }

  // Replace file:// URLs with [path]/<basename>
  out = out.replace(PATH_PATTERNS[0], (_match, base: string) => `[path]/${base}`);
  // Replace Windows backslash paths
  out = out.replace(PATH_PATTERNS[1], (_match, base: string) => `[path]/${base}`);
  // Replace Windows forward-slash paths
  out = out.replace(PATH_PATTERNS[2], (_match, base: string) => `[path]/${base}`);
  // Replace POSIX absolute paths (preserve leading delimiter)
  out = out.replace(PATH_PATTERNS[3], (match, fullPath: string, base: string) => {
    const prefix = match.slice(0, match.length - fullPath.length);
    return `${prefix}[path]/${base}`;
  });

  // Strip control characters and collapse whitespace
  out = out.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return out;
}

export function sanitizeErrorMessage(error: unknown): string {
  let raw = 'Unexpected workspace error.';
  if (error instanceof Error && typeof error.message === 'string' && error.message.trim()) {
    raw = error.message;
  } else if (typeof error === 'string' && error.trim()) {
    raw = error;
  }
  const redacted = redactPathsAndSecrets(raw);
  if (!redacted) return 'Unexpected workspace error.';
  return redacted.length > MAX_MESSAGE_LENGTH
    ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
    : redacted;
}

export function sanitizeErrorName(error: unknown): string {
  if (error instanceof Error && typeof error.name === 'string' && error.name.trim()) {
    return error.name.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64) || 'Error';
  }
  return 'UnknownError';
}

export function sanitizeErrorStack(error: unknown, componentStack?: string | null): string {
  const sourceStack =
    error instanceof Error && typeof error.stack === 'string' && error.stack.trim()
      ? error.stack
      : typeof componentStack === 'string' && componentStack.trim()
        ? componentStack
        : '';

  if (!sourceStack) return '';

  const lines = sourceStack
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_STACK_LINES)
    .map((line) => {
      const cleaned = redactPathsAndSecrets(line);
      return cleaned.length > MAX_STACK_LINE_LENGTH
        ? `${cleaned.slice(0, MAX_STACK_LINE_LENGTH - 3)}...`
        : cleaned;
    });

  return lines.join('\n');
}

export function buildSanitizedWorkspaceErrorLog(
  workspaceId: string,
  error: unknown,
  attempt: number,
  componentStack?: string | null,
): SanitizedWorkspaceErrorLog {
  return {
    workspaceId: sanitizeWorkspaceId(workspaceId),
    errorName: sanitizeErrorName(error),
    message: sanitizeErrorMessage(error),
    stackSummary: sanitizeErrorStack(error, componentStack),
    attempt: Math.max(1, Math.trunc(attempt) || 1),
    timestamp: new Date().toISOString(),
  };
}

export function defaultWorkspaceErrorLogger(record: SanitizedWorkspaceErrorLog): void {
  const header = `[workspace-error] workspace=${record.workspaceId} attempt=${record.attempt} ${record.errorName}: ${record.message}`;
  if (record.stackSummary) {
    console.error(`${header}\n${record.stackSummary}`);
  } else {
    console.error(header);
  }
}

export function isChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|ChunkLoadError|Importing a module script failed|Loading chunk .* failed/i.test(
    msg,
  );
}

/**
 * Extracts a module URL from a browser dynamic-import failure ONLY when it is strictly
 * same-origin http/https. Rejects external hosts, file://, data:, and javascript: URLs.
 */
export function extractSameOriginModuleUrl(error: unknown, currentHref?: string): string | null {
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = rawMessage.match(
    /(?:Failed to fetch dynamically imported module|error loading dynamically imported module):\s*(https?:\/\/[^\s)'"`]+)/i,
  );
  if (!match) return null;

  const baseHref =
    currentHref ?? (typeof window !== 'undefined' && window.location ? window.location.href : '');
  if (!baseHref) return null;

  try {
    const base = new URL(baseHref);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
    const candidate = new URL(match[1], base);
    if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return null;
    if (candidate.origin !== base.origin) return null;
    return candidate.href;
  } catch {
    return null;
  }
}

export function buildCacheBustedRetryUrl(moduleUrl: string, retryNumber: number): string {
  const url = new URL(moduleUrl);
  url.searchParams.set('__ws_retry', String(Math.max(1, Math.trunc(retryNumber))));
  return url.href;
}

export interface RetryableLazyState {
  workspaceId: string;
  generation: number;
  attempts: number;
  isRejected: boolean;
  lastError: SanitizedWorkspaceErrorLog | null;
}

export interface RetryableLazyController<TProps extends object> {
  readonly workspaceId: string;
  getComponent(): LazyExoticComponent<ComponentType<TProps>>;
  retry(): number;
  getState(): RetryableLazyState;
  getGeneration(): number;
}

export interface RetryableLazyOptions {
  logger?: WorkspaceErrorLogger;
  onError?: (record: SanitizedWorkspaceErrorLog) => void;
  exportName?: string;
}

/**
 * Wraps React.lazy so a rejected dynamic import is NEVER permanently poisoned.
 *
 * React.lazy caches the Promise returned by its factory internally. Calling `retry()`
 * clears the rejected reference, advances the generation number, and creates a brand-new
 * React.lazy wrapper that invokes `loader()` freshly on the next render.
 *
 * Automatic retries are intentionally NOT performed to avoid infinite failure loops.
 */
export function createRetryableLazyComponent<TProps extends object>(
  workspaceId: string,
  loader: () => Promise<{ default: ComponentType<TProps> }>,
  options: RetryableLazyOptions = {},
): RetryableLazyController<TProps> {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const logger = options.logger ?? defaultWorkspaceErrorLogger;
  let generation = 0;
  let attempts = 0;
  let isRejected = false;
  let lastError: SanitizedWorkspaceErrorLog | null = null;
  let lastFailedSameOriginUrl: string | null = null;
  let currentComponent: LazyExoticComponent<ComponentType<TProps>> | null = null;

  const createWrappedComponent = (
    expectedGeneration: number,
    retryUrl: string | null,
  ): LazyExoticComponent<ComponentType<TProps>> =>
    lazy(() => {
      attempts += 1;
      const currentAttempt = attempts;
      const invokeImport = retryUrl
        ? () =>
            import(/* @vite-ignore */ buildCacheBustedRetryUrl(retryUrl, currentAttempt)).then(
              (rawMod) => {
                const rec = (rawMod ?? {}) as Record<string, unknown>;
                if (options.exportName && typeof rec[options.exportName] === 'function') {
                  return { default: rec[options.exportName] as ComponentType<TProps> };
                }
                if (typeof rec.default === 'function') {
                  return { default: rec.default as ComponentType<TProps> };
                }
                const namedFn = Object.values(rec).find(
                  (v): v is ComponentType<TProps> => typeof v === 'function' && /Workspace$/.test(v.name),
                );
                if (namedFn) return { default: namedFn };
                return rawMod as { default: ComponentType<TProps> };
              },
            )
        : loader;
      return Promise.resolve()
        .then(() => invokeImport())
        .then((mod) => {
          if (!mod || !mod.default) {
            throw new TypeError(`Module for workspace "${safeId}" did not provide a default export.`);
          }
          if (generation === expectedGeneration) {
            isRejected = false;
            lastError = null;
            lastFailedSameOriginUrl = null;
          }
          return mod;
        })
        .catch((err: unknown) => {
          const record = buildSanitizedWorkspaceErrorLog(safeId, err, currentAttempt);
          const sameOriginUrl = extractSameOriginModuleUrl(err);
          if (generation === expectedGeneration) {
            isRejected = true;
            lastError = record;
            if (sameOriginUrl) {
              lastFailedSameOriginUrl = sameOriginUrl;
            }
          }
          logger(record);
          options.onError?.(record);
          throw err;
        });
    });

  return {
    workspaceId: safeId,
    getComponent() {
      if (!currentComponent) {
        currentComponent = createWrappedComponent(generation, null);
      }
      return currentComponent;
    },
    retry() {
      generation += 1;
      isRejected = false;
      currentComponent = createWrappedComponent(generation, lastFailedSameOriginUrl);
      return generation;
    },
    getState() {
      return {
        workspaceId: safeId,
        generation,
        attempts,
        isRejected,
        lastError,
      };
    },
    getGeneration() {
      return generation;
    },
  };
}

export interface WorkspaceLoadingFallbackProps {
  workspaceLabel: string;
}

export function WorkspaceLoadingFallback({ workspaceLabel }: WorkspaceLoadingFallbackProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="workspace-loading-fallback"
      className="flex-1 flex flex-col items-center justify-center p-8 bg-[#0e1116] text-slate-300"
    >
      <div className="flex items-center gap-3 px-4 py-3 bg-[#141821] border border-[#252d3d] rounded-md">
        <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" aria-hidden="true" />
        <div className="text-left">
          <p className="text-xs font-medium text-slate-100">Loading {workspaceLabel}...</p>
          <p className="text-[11px] font-mono text-slate-400 mt-0.5">
            Initializing workspace module on demand
          </p>
        </div>
      </div>
    </div>
  );
}

export interface WorkspaceErrorBoundaryProps {
  workspaceId: string;
  workspaceLabel: string;
  children: ReactNode;
  resetKey?: string | number | null;
  onRetry?: () => void;
  onReturnToSafeWorkspace?: () => void;
  onReloadApp?: () => void;
  safeWorkspaceLabel?: string;
  onError?: (record: SanitizedWorkspaceErrorLog) => void;
  logger?: WorkspaceErrorLogger;
  maxRetryWarningThreshold?: number;
}

interface WorkspaceErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  errorRecord: SanitizedWorkspaceErrorLog | null;
  attemptCount: number;
  retryEpoch: number;
  lastLoggedKey: string | null;
}

export class WorkspaceErrorBoundary extends Component<
  WorkspaceErrorBoundaryProps,
  WorkspaceErrorBoundaryState
> {
  constructor(props: WorkspaceErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
      errorRecord: null,
      attemptCount: 0,
      retryEpoch: 0,
      lastLoggedKey: null,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<WorkspaceErrorBoundaryState> {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
      errorRecord: buildSanitizedWorkspaceErrorLog('workspace', error, 1),
    };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const nextAttempt = this.state.attemptCount + 1;
    const record = buildSanitizedWorkspaceErrorLog(
      this.props.workspaceId,
      error,
      nextAttempt,
      info?.componentStack,
    );
    const dedupeKey = `${record.workspaceId}:${nextAttempt}:${record.errorName}:${record.message}`;
    const shouldLog = this.state.lastLoggedKey !== dedupeKey;

    this.setState({
      hasError: true,
      isChunkError: isChunkLoadError(error),
      errorRecord: record,
      attemptCount: nextAttempt,
      lastLoggedKey: dedupeKey,
    });

    if (shouldLog) {
      const logger = this.props.logger ?? defaultWorkspaceErrorLogger;
      logger(record);
      this.props.onError?.(record);
    }
  }

  override componentDidUpdate(prevProps: WorkspaceErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      (prevProps.workspaceId !== this.props.workspaceId || prevProps.resetKey !== this.props.resetKey)
    ) {
      this.setState({
        hasError: false,
        errorRecord: null,
        lastLoggedKey: null,
      });
    }
  }

  handleRetry = (): void => {
    this.props.onRetry?.();
    this.setState((prev) => ({
      hasError: false,
      errorRecord: null,
      retryEpoch: prev.retryEpoch + 1,
      lastLoggedKey: null,
    }));
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const record = this.state.errorRecord;
    const warningThreshold = this.props.maxRetryWarningThreshold ?? DEFAULT_MAX_MANUAL_RETRIES_WARNING;
    const repeatedFailure = this.state.attemptCount >= warningThreshold;

    return (
      <div
        role="alert"
        data-testid={`workspace-error-boundary-${sanitizeWorkspaceId(this.props.workspaceId)}`}
        className="flex-1 flex flex-col items-center justify-center p-8 bg-[#0e1116] text-slate-200"
      >
        <div className="w-full max-w-lg p-5 bg-[#141821] border border-red-900/60 rounded-md space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-sm font-semibold text-slate-100">
                {this.props.workspaceLabel} Failed to Load
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                This error is isolated to {this.props.workspaceLabel}. The rest of the workspace,
                open files, approvals, and navigation remain available.
              </p>
            </div>
          </div>

          {record && (
            <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-1 text-[11px] font-mono">
              <div className="flex items-center justify-between gap-2 text-slate-400">
                <span className="truncate">{record.errorName}</span>
                <span className="tabular-nums shrink-0">Attempt #{this.state.attemptCount || record.attempt}</span>
              </div>
              <p className="text-red-300 break-words leading-relaxed">{record.message}</p>
            </div>
          )}

          {repeatedFailure && (
            <p className="text-[11px] text-amber-300/90 leading-relaxed">
              Repeated failures detected. Automatic retries are disabled to prevent loops; you can
              switch to another workspace or retry manually.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry Loading
            </button>
            {(this.state.isChunkError || repeatedFailure) && (
              <button
                type="button"
                onClick={() => {
                  if (this.props.onReloadApp) {
                    this.props.onReloadApp();
                  } else if (typeof window !== 'undefined') {
                    window.location.reload();
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 border border-[#252d3d] hover:bg-[#1f293d] rounded transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Reload App
              </button>
            )}
            {this.props.onReturnToSafeWorkspace && (
              <button
                type="button"
                onClick={this.props.onReturnToSafeWorkspace}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 border border-[#252d3d] hover:bg-[#1f293d] rounded transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Return to {this.props.safeWorkspaceLabel ?? 'Editor'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
