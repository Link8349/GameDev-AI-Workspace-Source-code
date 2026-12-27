import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnimationStudioWorkspaceSnapshot,
  ArtDirectionWorkspaceSnapshot,
  OrcaDiagnosticsReport,
} from '../../shared/types';
import type { TokenEfficiencyWorkspaceSnapshot } from '../../shared/tokenTypes';
import type { CenterMode } from '../components/TopBar';

export type DeferredCacheStatus = 'idle' | 'loading' | 'loaded' | 'stale' | 'error';

export type ProjectDeferredSlice = 'art_direction' | 'animation_studio' | 'token_benchmark';
export type AppDeferredSlice = 'orca_diagnostics';

export interface DeferredSliceDataMap {
  art_direction: ArtDirectionWorkspaceSnapshot;
  animation_studio: AnimationStudioWorkspaceSnapshot;
  token_benchmark: TokenEfficiencyWorkspaceSnapshot;
}

export interface DeferredCacheEntry<T> {
  projectId: string;
  slice: string;
  cacheKey: string;
  status: DeferredCacheStatus;
  data: T | null;
  error: string | null;
  fetchedAt: number | null;
  generation: number;
  requestId: number;
}

export interface DeferredCacheMetrics {
  hits: number;
  misses: number;
  deduped: number;
  evictions: number;
  staleInvalidations: number;
  supersededResponses: number;
}

export interface EnsureSliceOptions {
  force?: boolean;
  /** Optional query/variant discriminator when an endpoint depends on extra parameters. */
  variantKey?: string;
}

export interface DeferredWorkspaceCacheOptions {
  /** Maximum number of distinct projects retained in memory (default: 8). */
  maxProjects?: number;
  now?: () => number;
}

interface InFlightRecord<T> {
  promise: Promise<T | null>;
  requestId: number;
  generation: number;
}

const APP_SCOPE_PROJECT_ID = '__app__';
const ALL_PROJECT_SLICES: readonly ProjectDeferredSlice[] = [
  'art_direction',
  'animation_studio',
  'token_benchmark',
];

function makeCacheKey(projectId: string, slice: string, variantKey?: string): string {
  return variantKey ? `${projectId}:${slice}:${variantKey}` : `${projectId}:${slice}`;
}

function createEmptyEntry<T>(projectId: string, slice: string, variantKey?: string): DeferredCacheEntry<T> {
  return {
    projectId,
    slice,
    cacheKey: makeCacheKey(projectId, slice, variantKey),
    status: 'idle',
    data: null,
    error: null,
    fetchedAt: null,
    generation: 0,
    requestId: 0,
  };
}

/**
 * Pure, deterministic, independently testable controller for Strategy C
 * demand-driven workspace fetching.
 *
 * Manages:
 * - Per-project isolated cache entries for Category C slices
 * - App-scoped lazy cache entry for Orca diagnostics
 * - Shared in-flight request deduplication keyed by `${projectId}:${slice}`
 * - Per-slice invalidation generations to reject superseded responses
 * - Bounded LRU project eviction that never disrupts active/in-flight projects
 * - Cache hit/miss/dedupe/eviction metrics for benchmarking
 */
export class DeferredWorkspaceCacheController {
  private readonly maxProjects: number;
  private readonly now: () => number;

  private readonly entries = new Map<string, DeferredCacheEntry<unknown>>();
  private readonly inFlight = new Map<string, InFlightRecord<unknown>>();
  private readonly projectLru: string[] = [];
  private activeProjectId: string | null = null;
  private nextRequestId = 1;
  private listeners = new Set<() => void>();
  private version = 0;

  private readonly metrics: DeferredCacheMetrics = {
    hits: 0,
    misses: 0,
    deduped: 0,
    evictions: 0,
    staleInvalidations: 0,
    supersededResponses: 0,
  };

  constructor(options: DeferredWorkspaceCacheOptions = {}) {
    this.maxProjects = Math.max(1, options.maxProjects ?? 8);
    this.now = options.now ?? (() => Date.now());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getVersion(): number {
    return this.version;
  }

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener();
    }
  }

  setActiveProject(projectId: string | null): void {
    this.activeProjectId = projectId;
    if (projectId) {
      this.touchProjectLru(projectId);
    }
  }

  getActiveProject(): string | null {
    return this.activeProjectId;
  }

  getMetrics(): DeferredCacheMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics.hits = 0;
    this.metrics.misses = 0;
    this.metrics.deduped = 0;
    this.metrics.evictions = 0;
    this.metrics.staleInvalidations = 0;
    this.metrics.supersededResponses = 0;
  }

  getCachedProjectIds(): string[] {
    return [...this.projectLru];
  }

  hasInFlightForProject(projectId: string): boolean {
    const prefix = `${projectId}:`;
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }

  isInFlight(projectId: string, slice: ProjectDeferredSlice, variantKey?: string): boolean {
    return this.inFlight.has(makeCacheKey(projectId, slice, variantKey));
  }

  getEntry<S extends ProjectDeferredSlice>(
    projectId: string | null | undefined,
    slice: S,
    variantKey?: string,
  ): DeferredCacheEntry<DeferredSliceDataMap[S]> {
    if (!projectId) {
      return createEmptyEntry<DeferredSliceDataMap[S]>('', slice, variantKey);
    }
    const key = makeCacheKey(projectId, slice, variantKey);
    const existing = this.entries.get(key) as DeferredCacheEntry<DeferredSliceDataMap[S]> | undefined;
    if (existing) return existing;
    return createEmptyEntry<DeferredSliceDataMap[S]>(projectId, slice, variantKey);
  }

  getOrcaEntry(): DeferredCacheEntry<OrcaDiagnosticsReport> {
    const key = makeCacheKey(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
    const existing = this.entries.get(key) as DeferredCacheEntry<OrcaDiagnosticsReport> | undefined;
    return existing ?? createEmptyEntry<OrcaDiagnosticsReport>(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
  }

  private getOrCreateEntry<T>(projectId: string, slice: string, variantKey?: string): DeferredCacheEntry<T> {
    const key = makeCacheKey(projectId, slice, variantKey);
    const existing = this.entries.get(key) as DeferredCacheEntry<T> | undefined;
    if (existing) return existing;
    const created = createEmptyEntry<T>(projectId, slice, variantKey);
    this.entries.set(key, created);
    return created;
  }

  private touchProjectLru(projectId: string): void {
    if (!projectId || projectId === APP_SCOPE_PROJECT_ID) return;
    const idx = this.projectLru.indexOf(projectId);
    if (idx !== -1) {
      this.projectLru.splice(idx, 1);
    }
    this.projectLru.push(projectId);
    this.enforceBounds();
  }

  private enforceBounds(): void {
    if (this.projectLru.length <= this.maxProjects) return;
    let i = 0;
    while (this.projectLru.length > this.maxProjects && i < this.projectLru.length) {
      const candidate = this.projectLru[i];
      // Never evict the currently active project or any project with active in-flight work.
      if (candidate === this.activeProjectId || this.hasInFlightForProject(candidate)) {
        i += 1;
        continue;
      }
      this.projectLru.splice(i, 1);
      this.deleteProjectEntries(candidate);
      this.metrics.evictions += 1;
    }
  }

  private deleteProjectEntries(projectId: string): void {
    const prefix = `${projectId}:`;
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        // Bump generation before removal so any late-resolving promise cannot repopulate stale data.
        entry.generation += 1;
        this.entries.delete(key);
      }
    }
  }

  /**
   * Ensure a per-project deferred slice is loaded.
   * - Returns cached data immediately on hit (status === 'loaded' && !force).
   * - Deduplicates concurrent in-flight requests for the same valid generation.
   * - Rejects superseded responses when generation changed mid-flight.
   */
  async ensureSlice<S extends ProjectDeferredSlice>(
    projectId: string,
    slice: S,
    fetcher: (projectId: string) => Promise<DeferredSliceDataMap[S]>,
    options: EnsureSliceOptions = {},
  ): Promise<DeferredSliceDataMap[S] | null> {
    if (!projectId) return null;
    this.touchProjectLru(projectId);

    const force = Boolean(options.force);
    const key = makeCacheKey(projectId, slice, options.variantKey);
    const entry = this.getOrCreateEntry<DeferredSliceDataMap[S]>(projectId, slice, options.variantKey);

    if (!force && entry.status === 'loaded' && entry.data !== null) {
      this.metrics.hits += 1;
      return entry.data;
    }

    const activeInFlight = this.inFlight.get(key) as InFlightRecord<DeferredSliceDataMap[S]> | undefined;
    if (activeInFlight && activeInFlight.generation === entry.generation) {
      this.metrics.deduped += 1;
      return activeInFlight.promise;
    }

    this.metrics.misses += 1;
    const requestId = this.nextRequestId++;
    const targetGeneration = entry.generation;

    const loadingEntry: DeferredCacheEntry<DeferredSliceDataMap[S]> = {
      ...entry,
      status: 'loading',
      error: null,
      requestId,
    };
    this.entries.set(key, loadingEntry);
    this.emit();

    const promise = (async (): Promise<DeferredSliceDataMap[S] | null> => {
      try {
        const result = await fetcher(projectId);
        const latest = this.entries.get(key) as DeferredCacheEntry<DeferredSliceDataMap[S]> | undefined;

        // If the project was evicted or the slice was invalidated/superseded while in-flight,
        // do NOT overwrite newer state or resurrect an evicted project.
        if (!latest || latest.generation !== targetGeneration || latest.requestId !== requestId) {
          this.metrics.supersededResponses += 1;
          return latest?.data ?? null;
        }

        const loadedEntry: DeferredCacheEntry<DeferredSliceDataMap[S]> = {
          ...latest,
          status: 'loaded',
          data: result,
          error: null,
          fetchedAt: this.now(),
          requestId,
        };
        this.entries.set(key, loadedEntry);
        this.emit();
        return result;
      } catch (err) {
        const latest = this.entries.get(key) as DeferredCacheEntry<DeferredSliceDataMap[S]> | undefined;
        if (!latest || latest.generation !== targetGeneration || latest.requestId !== requestId) {
          this.metrics.supersededResponses += 1;
          return latest?.data ?? null;
        }

        const message = err instanceof Error ? err.message : String(err);
        const errorEntry: DeferredCacheEntry<DeferredSliceDataMap[S]> = {
          ...latest,
          status: 'error',
          error: message,
          requestId,
        };
        this.entries.set(key, errorEntry);
        this.emit();
        return null;
      } finally {
        const currentInFlight = this.inFlight.get(key);
        if (currentInFlight && currentInFlight.requestId === requestId) {
          this.inFlight.delete(key);
        }
        // Re-check bounds now that this project may no longer be in-flight.
        this.enforceBounds();
      }
    })();

    this.inFlight.set(key, { promise, requestId, generation: targetGeneration });
    return promise;
  }

  /**
   * Ensure app-scoped Orca diagnostics are loaded on demand (never on initial boot).
   */
  async ensureOrcaDiagnostics(
    fetcher: () => Promise<OrcaDiagnosticsReport>,
    options: { force?: boolean } = {},
  ): Promise<OrcaDiagnosticsReport | null> {
    const force = Boolean(options.force);
    const key = makeCacheKey(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
    const entry = this.getOrCreateEntry<OrcaDiagnosticsReport>(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');

    if (!force && entry.status === 'loaded' && entry.data !== null) {
      this.metrics.hits += 1;
      return entry.data;
    }

    const activeInFlight = this.inFlight.get(key) as InFlightRecord<OrcaDiagnosticsReport> | undefined;
    if (activeInFlight && activeInFlight.generation === entry.generation) {
      this.metrics.deduped += 1;
      return activeInFlight.promise;
    }

    this.metrics.misses += 1;
    const requestId = this.nextRequestId++;
    const targetGeneration = entry.generation;

    this.entries.set(key, {
      ...entry,
      status: 'loading',
      error: null,
      requestId,
    });
    this.emit();

    const promise = (async (): Promise<OrcaDiagnosticsReport | null> => {
      try {
        const result = await fetcher();
        const latest = this.entries.get(key) as DeferredCacheEntry<OrcaDiagnosticsReport> | undefined;
        if (!latest || latest.generation !== targetGeneration || latest.requestId !== requestId) {
          this.metrics.supersededResponses += 1;
          return latest?.data ?? null;
        }
        this.entries.set(key, {
          ...latest,
          status: 'loaded',
          data: result,
          error: null,
          fetchedAt: this.now(),
          requestId,
        });
        this.emit();
        return result;
      } catch (err) {
        const latest = this.entries.get(key) as DeferredCacheEntry<OrcaDiagnosticsReport> | undefined;
        if (!latest || latest.generation !== targetGeneration || latest.requestId !== requestId) {
          this.metrics.supersededResponses += 1;
          return latest?.data ?? null;
        }
        this.entries.set(key, {
          ...latest,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          requestId,
        });
        this.emit();
        return null;
      } finally {
        const currentInFlight = this.inFlight.get(key);
        if (currentInFlight && currentInFlight.requestId === requestId) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, { promise, requestId, generation: targetGeneration });
    return promise;
  }

  /**
   * Apply a complete, authoritative mutation response directly into cache.
   * Increments the slice generation so any older in-flight GET cannot overwrite it.
   */
  setAuthoritativeData<S extends ProjectDeferredSlice>(
    projectId: string,
    slice: S,
    data: DeferredSliceDataMap[S],
    variantKey?: string,
  ): void {
    if (!projectId) return;
    this.touchProjectLru(projectId);
    const key = makeCacheKey(projectId, slice, variantKey);
    const prev = this.getOrCreateEntry<DeferredSliceDataMap[S]>(projectId, slice, variantKey);
    const nextGen = prev.generation + 1;

    this.entries.set(key, {
      ...prev,
      status: 'loaded',
      data,
      error: null,
      fetchedAt: this.now(),
      generation: nextGen,
      requestId: this.nextRequestId++,
    });
    this.inFlight.delete(key);
    this.emit();
  }

  setAuthoritativeOrcaDiagnostics(data: OrcaDiagnosticsReport): void {
    const key = makeCacheKey(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
    const prev = this.getOrCreateEntry<OrcaDiagnosticsReport>(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
    this.entries.set(key, {
      ...prev,
      status: 'loaded',
      data,
      error: null,
      fetchedAt: this.now(),
      generation: prev.generation + 1,
      requestId: this.nextRequestId++,
    });
    this.inFlight.delete(key);
    this.emit();
  }

  /**
   * Mark a slice stale without clearing its last-known data or fetching in the background.
   * Bumps generation so any older in-flight response will not mask the staleness.
   */
  markStale(projectId: string, slice: ProjectDeferredSlice, variantKey?: string): void {
    if (!projectId) return;
    const key = makeCacheKey(projectId, slice, variantKey);
    const existing = this.entries.get(key);
    if (!existing) return;

    this.metrics.staleInvalidations += 1;
    this.entries.set(key, {
      ...existing,
      status: 'stale',
      generation: existing.generation + 1,
    });
    this.inFlight.delete(key);
    this.emit();
  }

  /**
   * Mark all cached deferred slices stale across all projects (e.g., on SSE reconnect)
   * without triggering background fetches for unopened workspaces.
   */
  markAllProjectSlicesStale(): void {
    let changed = false;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.projectId === APP_SCOPE_PROJECT_ID) continue;
      if (entry.status === 'idle') continue;
      this.entries.set(key, {
        ...entry,
        status: 'stale',
        generation: entry.generation + 1,
      });
      this.inFlight.delete(key);
      this.metrics.staleInvalidations += 1;
      changed = true;
    }
    if (changed) {
      this.emit();
    }
  }

  /**
   * Explicit invalidation after a mutation whose response was incomplete or impacted
   * a dependent slice (e.g., Art Direction contract change affecting Animation Studio).
   */
  invalidate(projectId: string, slice: ProjectDeferredSlice, options: { clearData?: boolean; variantKey?: string } = {}): void {
    if (!projectId) return;
    const key = makeCacheKey(projectId, slice, options.variantKey);
    const existing = this.entries.get(key);
    if (!existing) return;

    this.metrics.staleInvalidations += 1;
    this.entries.set(key, {
      ...existing,
      status: 'stale',
      data: options.clearData ? null : existing.data,
      error: null,
      generation: existing.generation + 1,
    });
    this.inFlight.delete(key);
    this.emit();
  }

  invalidateOrcaDiagnostics(): void {
    const key = makeCacheKey(APP_SCOPE_PROJECT_ID, 'orca_diagnostics');
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.set(key, {
      ...existing,
      status: 'stale',
      generation: existing.generation + 1,
    });
    this.inFlight.delete(key);
    this.emit();
  }

  /**
   * Evict all cache entries for a removed project.
   * Bumps generations and removes in-flight references so straggler responses are ignored.
   */
  evictProject(projectId: string): void {
    if (!projectId) return;
    const idx = this.projectLru.indexOf(projectId);
    if (idx !== -1) {
      this.projectLru.splice(idx, 1);
    }
    const prefix = `${projectId}:`;
    let removed = false;
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        entry.generation += 1;
        this.entries.delete(key);
        removed = true;
      }
    }
    for (const key of Array.from(this.inFlight.keys())) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key);
      }
    }
    if (this.activeProjectId === projectId) {
      this.activeProjectId = null;
    }
    if (removed) {
      this.metrics.evictions += 1;
      this.emit();
    }
  }

  /**
   * Return the exact Category C slices required by a given workspace view.
   * Animation Studio requires BOTH animation_studio and art_direction (for approved contracts).
   */
  static requiredSlicesForCenterMode(centerMode: CenterMode): ProjectDeferredSlice[] {
    if (centerMode === 'art_direction') return ['art_direction'];
    if (centerMode === 'animation_studio') return ['animation_studio', 'art_direction'];
    if (centerMode === 'token_benchmark') return ['token_benchmark'];
    return [];
  }

  /**
   * Ensure all slices needed by a workspace view are fetched concurrently.
   * Deduplicates shared dependencies (such as art_direction when entering animation_studio).
   */
  async ensureSlicesForWorkspace(
    projectId: string,
    centerMode: CenterMode,
    fetchers: {
      art_direction: (pid: string) => Promise<ArtDirectionWorkspaceSnapshot>;
      animation_studio: (pid: string) => Promise<AnimationStudioWorkspaceSnapshot>;
      token_benchmark: (pid: string) => Promise<TokenEfficiencyWorkspaceSnapshot>;
    },
    options: { force?: boolean } = {},
  ): Promise<void> {
    const slices = DeferredWorkspaceCacheController.requiredSlicesForCenterMode(centerMode);
    if (slices.length === 0 || !projectId) return;
    await Promise.all(
      slices.map((slice) => {
        if (slice === 'art_direction') {
          return this.ensureSlice(projectId, 'art_direction', fetchers.art_direction, options);
        }
        if (slice === 'animation_studio') {
          return this.ensureSlice(projectId, 'animation_studio', fetchers.animation_studio, options);
        }
        return this.ensureSlice(projectId, 'token_benchmark', fetchers.token_benchmark, options);
      }),
    );
  }

  /**
   * Derive combined UI readiness for Animation Studio, which depends on both
   * animation_studio AND art_direction (approved contracts).
   */
  getAnimationStudioUiState(projectId: string | null | undefined): {
    status: DeferredCacheStatus;
    error: string | null;
  } {
    const anim = this.getEntry(projectId, 'animation_studio');
    const art = this.getEntry(projectId, 'art_direction');

    if (anim.status === 'error' && !anim.data) {
      return { status: 'error', error: anim.error ?? 'Failed to load Animation Studio workspace.' };
    }
    if (art.status === 'error' && !art.data) {
      return {
        status: 'error',
        error: art.error
          ? `Failed to load required Art Direction contracts: ${art.error}`
          : 'Failed to load required Art Direction contracts.',
      };
    }
    // Do not display Animation Studio as fully loaded while either animation data or required contracts are unavailable.
    if (!anim.data || !art.data) {
      if (anim.status === 'loading' || art.status === 'loading') {
        return { status: 'loading', error: null };
      }
      if (anim.status === 'stale' || art.status === 'stale') {
        return { status: 'loading', error: null };
      }
      return { status: 'idle', error: null };
    }
    if (anim.status === 'error') {
      return { status: 'error', error: anim.error };
    }
    return { status: 'loaded', error: null };
  }

  /** Utility for inspecting all known slices of a project (e.g., diagnostics/tests). */
  getProjectSliceStatuses(projectId: string): Record<ProjectDeferredSlice, DeferredCacheStatus> {
    return {
      art_direction: this.getEntry(projectId, 'art_direction').status,
      animation_studio: this.getEntry(projectId, 'animation_studio').status,
      token_benchmark: this.getEntry(projectId, 'token_benchmark').status,
    };
  }
}

/**
 * Narrow-scope generation guard for full active-project loads and switches.
 * Prevents slow Project A responses from overwriting Project B React state,
 * without invalidating unrelated independent slice refreshes.
 */
export class ProjectTransitionGuard {
  private activeProjectId: string | null = null;
  private generation = 0;

  begin(projectId: string): { projectId: string; generation: number } {
    this.activeProjectId = projectId;
    this.generation += 1;
    return { projectId, generation: this.generation };
  }

  setActiveProject(projectId: string | null): void {
    if (this.activeProjectId !== projectId) {
      this.activeProjectId = projectId;
      this.generation += 1;
    }
  }

  isCurrent(token: { projectId: string; generation: number }): boolean {
    return this.activeProjectId === token.projectId && this.generation === token.generation;
  }

  isActiveProject(projectId: string): boolean {
    return this.activeProjectId === projectId;
  }

  getGeneration(): number {
    return this.generation;
  }

  getActiveProjectId(): string | null {
    return this.activeProjectId;
  }
}

export type SseUpdateScope =
  | 'team'
  | 'execution'
  | 'art-direction'
  | 'animation-studio'
  | 'token-benchmark';

export function normalizeSseUpdateScope(teamId: string | undefined): SseUpdateScope {
  if (teamId === 'execution') return 'execution';
  if (teamId === 'art-direction') return 'art-direction';
  if (teamId === 'animation-studio') return 'animation-studio';
  if (teamId === 'token-benchmark') return 'token-benchmark';
  return 'team';
}

/**
 * Tracks short-lived, single-use tokens for local mutations that ALREADY
 * received and applied complete authoritative data from their HTTP/IPC response.
 *
 * When the server immediately echoes that same mutation via SSE, the single token
 * is consumed to avoid a redundant follow-up GET. A second event, an event for
 * another scope/project, or an event after ttlMs is ALWAYS processed normally so
 * external / teammate updates are never suppressed.
 */
export class SelfMutationEchoTracker {
  private readonly tokens = new Map<string, Array<{ expiresAt: number }>>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? 2000;
    this.now = options.now ?? (() => Date.now());
  }

  recordAuthoritativeMutation(projectId: string, scope: SseUpdateScope): void {
    if (!projectId) return;
    const key = `${projectId}:${scope}`;
    const currentTime = this.now();
    const list = (this.tokens.get(key) ?? []).filter((t) => t.expiresAt > currentTime);
    list.push({ expiresAt: currentTime + this.ttlMs });
    // Cap per-key queue so rapid local bursts never accumulate unbounded entries.
    if (list.length > 8) {
      list.splice(0, list.length - 8);
    }
    this.tokens.set(key, list);
  }

  consumeIfEcho(projectId: string, scope: SseUpdateScope): boolean {
    if (!projectId) return false;
    const key = `${projectId}:${scope}`;
    const currentTime = this.now();
    const list = (this.tokens.get(key) ?? []).filter((t) => t.expiresAt > currentTime);
    if (list.length === 0) {
      this.tokens.delete(key);
      return false;
    }
    list.shift();
    if (list.length === 0) {
      this.tokens.delete(key);
    } else {
      this.tokens.set(key, list);
    }
    return true;
  }

  clear(): void {
    this.tokens.clear();
  }
}

export interface PlannedSseAction {
  scope: SseUpdateScope;
  targetProjectId: string | null;
  suppressedEcho: boolean;
  refreshTeam: boolean;
  refreshExecution: boolean;
  refreshDeferredSlices: ProjectDeferredSlice[];
  markStaleDeferredSlices: ProjectDeferredSlice[];
}

/**
 * Pure deterministic SSE router for `/api/team/stream` `team-update` events.
 *
 * Guarantees:
 * - No fall-through between `execution` and `team` scopes.
 * - Deferred slices refresh immediately ONLY when their workspace is active for that project;
 *   otherwise they are marked `stale` with 0 background fetches.
 * - Updates for a non-active cached project mark that project's deferred slices `stale`.
 * - Authoritative self-mutation echoes are suppressed once without hiding teammate updates.
 */
export function planTeamUpdateAction(input: {
  eventProjectId?: string;
  eventTeamId?: string;
  activeProjectId: string | null;
  activeCenterMode: CenterMode;
  echoTracker?: SelfMutationEchoTracker;
}): PlannedSseAction {
  const scope = normalizeSseUpdateScope(input.eventTeamId);
  const targetProjectId = input.eventProjectId || input.activeProjectId;

  const base: PlannedSseAction = {
    scope,
    targetProjectId,
    suppressedEcho: false,
    refreshTeam: false,
    refreshExecution: false,
    refreshDeferredSlices: [],
    markStaleDeferredSlices: [],
  };

  if (!targetProjectId) return base;

  if (input.echoTracker && input.echoTracker.consumeIfEcho(targetProjectId, scope)) {
    return { ...base, suppressedEcho: true };
  }

  const isForActiveProject = targetProjectId === input.activeProjectId;

  if (scope === 'execution') {
    return { ...base, refreshExecution: isForActiveProject };
  }

  if (scope === 'team') {
    return { ...base, refreshTeam: isForActiveProject };
  }

  if (scope === 'art-direction') {
    const activeNeedsArt =
      isForActiveProject &&
      (input.activeCenterMode === 'art_direction' || input.activeCenterMode === 'animation_studio');
    if (activeNeedsArt) {
      return { ...base, refreshDeferredSlices: ['art_direction'] };
    }
    return { ...base, markStaleDeferredSlices: ['art_direction'] };
  }

  if (scope === 'animation-studio') {
    const activeNeedsAnim = isForActiveProject && input.activeCenterMode === 'animation_studio';
    if (activeNeedsAnim) {
      return { ...base, refreshDeferredSlices: ['animation_studio'] };
    }
    return { ...base, markStaleDeferredSlices: ['animation_studio'] };
  }

  // token-benchmark
  const activeNeedsTokens = isForActiveProject && input.activeCenterMode === 'token_benchmark';
  if (activeNeedsTokens) {
    return { ...base, refreshDeferredSlices: ['token_benchmark'] };
  }
  return { ...base, markStaleDeferredSlices: ['token_benchmark'] };
}

export interface PlannedReconnectAction {
  markAllDeferredStale: boolean;
  refreshTeam: boolean;
  refreshExecution: boolean;
  refreshActiveDeferredSlices: ProjectDeferredSlice[];
}

/**
 * Pure planner for SSE disconnect -> reconnect reconciliation.
 * Marks all deferred slices stale, refreshes active global Category B state
 * (team + execution), and refreshes ONLY the currently active deferred workspace.
 */
export function planReconnectReconciliation(
  activeProjectId: string | null,
  activeCenterMode: CenterMode,
): PlannedReconnectAction {
  if (!activeProjectId) {
    return {
      markAllDeferredStale: true,
      refreshTeam: false,
      refreshExecution: false,
      refreshActiveDeferredSlices: [],
    };
  }
  return {
    markAllDeferredStale: true,
    refreshTeam: true,
    refreshExecution: true,
    refreshActiveDeferredSlices: DeferredWorkspaceCacheController.requiredSlicesForCenterMode(activeCenterMode),
  };
}

/**
 * Thin React hook wrapper around DeferredWorkspaceCacheController.
 * Keeps controller identity stable across renders and triggers React re-renders
 * only when cache state changes.
 */
export function useDeferredWorkspaceCache(options?: DeferredWorkspaceCacheOptions) {
  const controllerRef = useRef<DeferredWorkspaceCacheController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new DeferredWorkspaceCacheController(options);
  }
  const controller = controllerRef.current;

  const [, setVersion] = useState(0);

  useEffect(() => {
    return controller.subscribe(() => {
      setVersion((v) => v + 1);
    });
  }, [controller]);

  const getSliceEntry = useCallback(
    <S extends ProjectDeferredSlice>(projectId: string | null | undefined, slice: S) =>
      controller.getEntry(projectId, slice),
    [controller],
  );

  return useMemo(
    () => ({
      controller,
      getSliceEntry,
    }),
    [controller, getSliceEntry],
  );
}

export type MutationRefreshKind =
  | 'full_project_load'
  | 'manual_refresh'
  | 'file_save'
  | 'structural_file_mutation'
  | 'chat_mutation'
  | 'approval_applied'
  | 'approval_rejected'
  | 'execution_metadata_mutation'
  | 'execution_mutating_run'
  | 'rollback_mutation'
  | 'git_commit_or_branch'
  | 'git_checkout_or_revert'
  | 'unity_import_mutation';

export interface ScopedRefreshPlan {
  listProjects: boolean;
  fileTree: boolean;
  conversations: boolean;
  openTabs: boolean;
  approvalBatches: boolean;
  gitState: boolean;
  activityLogs: boolean;
  snapshots: boolean;
  gitCheckpoints: boolean;
  teamWorkspace: boolean;
  executionWorkspace: boolean;
}

/**
 * Authoritative mutation-to-data dependency table for Strategy C.
 * Preserves Category B freshness while preventing non-structural mutations
 * from triggering synchronous file-tree scans, duplicate listProjects(),
 * redundant readFile() calls, or unrelated heavy workspace fetches.
 */
export function planScopedRefresh(
  kind: MutationRefreshKind,
  options: { includeProjects?: boolean } = {},
): ScopedRefreshPlan {
  switch (kind) {
    case 'full_project_load':
      return {
        listProjects: Boolean(options.includeProjects),
        fileTree: true,
        conversations: true,
        openTabs: true,
        approvalBatches: true,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: true,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'manual_refresh':
      return {
        listProjects: options.includeProjects ?? true,
        fileTree: true,
        conversations: true,
        openTabs: true,
        approvalBatches: true,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: true,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'file_save':
      // Non-structural file save: saveFile() already returned authoritative content.
      // Never scan the full file tree or reread the saved file or fetch heavy workspaces.
      return {
        listProjects: false,
        fileTree: false,
        conversations: false,
        openTabs: false,
        approvalBatches: false,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: false,
        teamWorkspace: false,
        executionWorkspace: false,
      };
    case 'structural_file_mutation':
      // Create, rename, or delete: must refresh fileTree, git, snapshots, activity, and team claims.
      return {
        listProjects: false,
        fileTree: true,
        conversations: false,
        openTabs: true,
        approvalBatches: false,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: false,
        teamWorkspace: true,
        executionWorkspace: false,
      };
    case 'chat_mutation':
      return {
        listProjects: false,
        fileTree: false,
        conversations: true,
        openTabs: false,
        approvalBatches: true,
        gitState: false,
        activityLogs: true,
        snapshots: false,
        gitCheckpoints: false,
        teamWorkspace: false,
        executionWorkspace: true,
      };
    case 'approval_applied':
      return {
        listProjects: false,
        fileTree: true,
        conversations: true,
        openTabs: true,
        approvalBatches: true,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: true,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'approval_rejected':
      // Rejecting an operation does not mutate the project filesystem.
      return {
        listProjects: false,
        fileTree: false,
        conversations: true,
        openTabs: false,
        approvalBatches: true,
        gitState: false,
        activityLogs: true,
        snapshots: false,
        gitCheckpoints: false,
        teamWorkspace: false,
        executionWorkspace: true,
      };
    case 'execution_metadata_mutation':
      // Creating a task, approving a plan, cancelling, revalidating, or switching provider:
      // keep execution, approvals, team file locks, and activity logs fresh without rescanning disk.
      return {
        listProjects: false,
        fileTree: false,
        conversations: false,
        openTabs: false,
        approvalBatches: true,
        gitState: false,
        activityLogs: true,
        snapshots: false,
        gitCheckpoints: false,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'execution_mutating_run':
      // Executing or replaying a task can modify project files, git, snapshots, and checkpoints.
      return {
        listProjects: false,
        fileTree: true,
        conversations: false,
        openTabs: true,
        approvalBatches: true,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: true,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'rollback_mutation':
      return {
        listProjects: false,
        fileTree: true,
        conversations: false,
        openTabs: true,
        approvalBatches: true,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: true,
        teamWorkspace: true,
        executionWorkspace: true,
      };
    case 'git_commit_or_branch':
      return {
        listProjects: Boolean(options.includeProjects),
        fileTree: false,
        conversations: false,
        openTabs: false,
        approvalBatches: false,
        gitState: true,
        activityLogs: true,
        snapshots: false,
        gitCheckpoints: true,
        teamWorkspace: false,
        executionWorkspace: false,
      };
    case 'git_checkout_or_revert':
      return {
        listProjects: Boolean(options.includeProjects),
        fileTree: true,
        conversations: false,
        openTabs: true,
        approvalBatches: false,
        gitState: true,
        activityLogs: true,
        snapshots: false,
        gitCheckpoints: true,
        teamWorkspace: false,
        executionWorkspace: false,
      };
    case 'unity_import_mutation':
      // Unity import/rollback writes or removes project files & .meta files; animationWorkspace
      // is already updated authoritatively from the mutation response.
      return {
        listProjects: false,
        fileTree: true,
        conversations: false,
        openTabs: false,
        approvalBatches: false,
        gitState: true,
        activityLogs: true,
        snapshots: true,
        gitCheckpoints: false,
        teamWorkspace: false,
        executionWorkspace: false,
      };
  }
}

export { ALL_PROJECT_SLICES };
