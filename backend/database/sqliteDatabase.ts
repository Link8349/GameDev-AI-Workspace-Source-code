import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computeApprovalBatchStatus,
  deriveApprovalBatchesWithRecoveryState,
  type RecoveryAuditEvent,
} from '../../shared/approvalStateSync';
import type {
  ActivityLogEntry,
  ApprovalBatch,
  ApprovalOperation,
  ApprovalStatus,
  ChatMessage,
  Conversation,
  FileSnapshotRecord,
  GitCheckpointRecord,
  Project,
  SharedKnowledgeEntry,
  SyncEventRecord,
  Team,
  TeamActivityEvent,
  TeamMember,
  ExecutionFileLockRecord,
  ExecutionFileSnapshotRecord,
  ExecutionProviderId,
  ExecutionState,
  ExecutionTaskRecord,
  ExecutionToolCallRecord,
  ExecutionTransitionRecord,
  ManagedWorktreeRecord,
  NormalizedExecutionEvent,
  ProviderHealthReport,
  ProviderSessionRecord,
  ProviderSwitchAuditRecord,
  ProjectArtBibleRecord,
  ArtBibleVersionRecord,
  ArtBibleSections,
  ArtDirectionRule,
  ReferenceAssetRecord,
  ReferenceAssetKind,
  ReferenceRole,
  CharacterProfileRecord,
  ArtDirectionProfileRecord,
  ArtProductionCategory,
  ProfileOverrideRule,
  AssetProductionRecipeRecord,
  AssetProductionContractRecord,
  CompiledArtDirectionPackage,
  ArtDirectionImpactReportRecord,
  AnimationProjectRecord,
  AnimationTaskRecord,
  AnimationType,
  AnimationPresetName,
  AnimationJobStatus,
  AnimationGenerationJobRecord,
  ProvenanceSourceKind,
  AnimationAssetVersionRecord,
  AnimationFrameRecord,
  AssetProcessingOperationRecord,
  VisualConsistencyRunRecord,
  VisualConsistencyResultRecord,
  VisualConsistencyCheckStatus,
  UnityAssetImportRecord,
  UnityImportConfig,
  AnimationCostBudgetRecord,
  Skeletal2DRigRecord,
  Skeletal2DClipRecord,
  SkeletalVisualAssetSource,
  SkeletalCharacterLayer,
  SkeletalBone,
  SkeletalJointConstraint,
  SkeletalRigMetadata,
  SkeletalMotionParams,
  SkeletalKeyframe,
  Character3DSkeletonRecord,
  Character3DMotionClipRecord,
  Character3DMotionSource,
  Character3DRigType,
  Character3DExportFormat,
  Character3DBone,
  Character3DHumanoidBoneMap,
  Character3DSkeletonMetadata,
  Character3DRootMotionMode,
  Character3DMotionParams,
  Character3DKeyframe,
  Character3DRetargetingReport,
} from '../../shared/types';

export interface StoredApprovalRow extends ApprovalOperation {
  batchTitle: string;
  batchSummary: string;
  payloadHash: string;
}

export interface WalCheckpointResult {
  mode: 'PASSIVE' | 'TRUNCATE';
  busy: number;
  log: number;
  checkpointed: number;
  /** True only when busy === 0 and all logged frames were checkpointed. */
  completed: boolean;
  /** True only for TRUNCATE mode when busy === 0 and WAL frames reached 0. */
  truncated: boolean;
  /** True when checkpointing was intentionally skipped (e.g., :memory:, closed, busy, readonly). */
  skipped: boolean;
  reason?: 'memory_db' | 'closed' | 'busy' | 'readonly' | 'partial';
  message: string;
}

export interface WorkspaceDatabaseOptions {
  /** Busy timeout in milliseconds for file-backed DB connections. Defaults to 5000. */
  busyTimeoutMs?: number;
  /** Open connection read-only (skips migrations and write pragmas). Defaults to false. */
  readOnly?: boolean;
  /** Optional diagnostic logger for truthful checkpoint diagnostics. */
  logger?: (message: string) => void;
}

export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000;

function isExpectedSqliteBusyError(err: unknown): boolean {
  const e = err as { errcode?: number; code?: string; message?: string } | null;
  if (!e) return false;
  if (e.errcode === 5 || e.errcode === 6) return true; // SQLITE_BUSY / SQLITE_LOCKED
  const msg = String(e.message ?? '').toLowerCase();
  return msg.includes('database is locked') || msg.includes('sqlite_busy') || msg.includes('database table is locked');
}

const SYNC_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(delayMs: number): void {
  if (delayMs <= 0) return;
  Atomics.wait(SYNC_SLEEP_ARRAY, 0, 0, delayMs);
}

function isExpectedSqliteReadOnlyError(err: unknown): boolean {
  const e = err as { errcode?: number; code?: string; message?: string } | null;
  if (!e) return false;
  if (e.errcode === 8) return true; // SQLITE_READONLY
  const msg = String(e.message ?? '').toLowerCase();
  return msg.includes('readonly database') || msg.includes('read-only') || msg.includes('sqlite_readonly');
}

export const CANONICAL_MIGRATION_FILENAME_REGEX = /^(\d{3,})_([a-z0-9][a-z0-9_]*)\.sql$/;

/**
 * Validates that every `.sql` migration filename follows the canonical
 * `NNN_lowercase_snake_case.sql` format and that no two migrations share the
 * same numeric prefix (e.g. `004_a.sql` and `004_b.sql` or `0004_b.sql`).
 * Fails fast before any migration executes so ambiguous schemas are never applied.
 */
export function validateAndSortMigrationFiles(migrationsDir: string, sqlFilenames: string[]): string[] {
  const sortedRaw = [...sqlFilenames].sort();
  const invalidFiles: string[] = [];
  const parsed: Array<{ file: string; prefixStr: string; prefixNum: number }> = [];

  for (const file of sortedRaw) {
    const match = CANONICAL_MIGRATION_FILENAME_REGEX.exec(file);
    if (!match) {
      invalidFiles.push(file);
      continue;
    }
    parsed.push({
      file,
      prefixStr: match[1],
      prefixNum: Number.parseInt(match[1], 10),
    });
  }

  if (invalidFiles.length > 0) {
    throw new Error(
      `Invalid SQLite migration filename(s) in "${migrationsDir}": [${invalidFiles.join(', ')}]. ` +
        `Expected canonical format NNN_lowercase_snake_case.sql (e.g. 001_initial_schema.sql).`,
    );
  }

  const byPrefix = new Map<number, string[]>();
  for (const entry of parsed) {
    const list = byPrefix.get(entry.prefixNum) ?? [];
    list.push(entry.file);
    byPrefix.set(entry.prefixNum, list);
  }

  const duplicates: string[] = [];
  for (const [prefixNum, group] of [...byPrefix.entries()].sort((a, b) => a[0] - b[0])) {
    if (group.length > 1) {
      const padded = String(prefixNum).padStart(3, '0');
      duplicates.push(`prefix ${padded} -> [${group.sort().join(', ')}]`);
    }
  }

  if (duplicates.length > 0) {
    throw new Error(
      `Duplicate SQLite migration numeric prefix detected in "${migrationsDir}": ${duplicates.join('; ')}. ` +
        `Refusing to execute ambiguous migrations.`,
    );
  }

  parsed.sort((a, b) => a.prefixNum - b.prefixNum || a.file.localeCompare(b.file));
  return parsed.map((entry) => entry.file);
}

export class WorkspaceDatabase {
  private readonly db: DatabaseSync;
  private readonly isFileBacked: boolean;
  private readonly isReadOnly: boolean;
  private readonly busyTimeoutMs: number;
  private readonly logger: (message: string) => void;
  private closed = false;

  constructor(dbPath: string, migrationsDir?: string, options?: WorkspaceDatabaseOptions) {
    this.isFileBacked = dbPath !== ':memory:';
    this.isReadOnly = Boolean(options?.readOnly);
    this.busyTimeoutMs = this.isFileBacked
      ? typeof options?.busyTimeoutMs === 'number' && Number.isFinite(options.busyTimeoutMs) && options.busyTimeoutMs >= 0
        ? Math.floor(options.busyTimeoutMs)
        : DEFAULT_SQLITE_BUSY_TIMEOUT_MS
      : 0;
    this.logger = options?.logger ?? ((msg: string) => console.warn(`[WorkspaceDatabase] ${msg}`));

    if (this.isFileBacked && !this.isReadOnly) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = this.isReadOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
    try {
      this.db.exec('PRAGMA foreign_keys = ON;');
      if (this.isFileBacked) {
        this.db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
        if (!this.isReadOnly) {
          this.execWithBusyRetry('PRAGMA journal_mode = WAL;', this.busyTimeoutMs);
          // Explicitly preserve durability default (FULL = 2) and default cache_size (-2000).
          this.execWithBusyRetry('PRAGMA synchronous = FULL;', this.busyTimeoutMs);
        }
      }
      if (!this.isReadOnly) {
        this.runMigrations(migrationsDir ?? path.resolve(__dirname, 'migrations'));
      }
    } catch (initErr) {
      this.closed = true;
      try {
        this.db.close();
      } catch {
        // Never replace or conceal the original initialization error if cleanup fails.
      }
      throw initErr;
    }
  }

  /**
   * Executes a SQLite initialization or lock-acquisition statement with bounded
   * retries on transient SQLITE_BUSY / SQLITE_LOCKED errors.
   * On Windows, concurrent processes opening a fresh DB can receive immediate
   * SQLITE_BUSY (errcode 5) during `PRAGMA journal_mode = WAL` before SQLite's
   * busy_timeout takes effect. Non-busy errors fail immediately.
   */
  private execWithBusyRetry(sql: string, maxWaitMs: number): void {
    const deadline = Date.now() + Math.max(0, maxWaitMs);
    for (;;) {
      try {
        this.db.exec(sql);
        return;
      } catch (err) {
        if (!isExpectedSqliteBusyError(err)) {
          throw err;
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw err;
        }
        const backoffMs = Math.min(remainingMs, 15 + Math.floor(Math.random() * 35));
        sleepSyncMs(backoffMs);
      }
    }
  }

  /**
   * Executes a WAL checkpoint and returns the exact SQLite status tuple plus truthful completion flags.
   * - Never assumes TRUNCATE succeeded merely because the SQL executed.
   * - Handles expected busy/locked and read-only conditions safely with diagnostic logging.
   * - Re-throws unexpected database errors instead of silently swallowing them.
   */
  public checkpointWal(mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE'): WalCheckpointResult {
    if (this.closed) {
      return {
        mode,
        busy: 0,
        log: 0,
        checkpointed: 0,
        completed: false,
        truncated: false,
        skipped: true,
        reason: 'closed',
        message: `Skipped ${mode} WAL checkpoint because database connection is already closed.`,
      };
    }
    if (!this.isFileBacked) {
      return {
        mode,
        busy: 0,
        log: 0,
        checkpointed: 0,
        completed: false,
        truncated: false,
        skipped: true,
        reason: 'memory_db',
        message: `Skipped ${mode} WAL checkpoint for in-memory database.`,
      };
    }
    if (this.isReadOnly) {
      const msg = `Skipped ${mode} WAL checkpoint on read-only database connection.`;
      this.logger(msg);
      return {
        mode,
        busy: 0,
        log: 0,
        checkpointed: 0,
        completed: false,
        truncated: false,
        skipped: true,
        reason: 'readonly',
        message: msg,
      };
    }

    let previousBusyTimeout: number | null = null;
    try {
      if (mode === 'TRUNCATE') {
        // Avoid stalling the caller or shutdown sequence for the full busy_timeout (e.g., 5000ms)
        // when another reader holds an open WAL snapshot. Restore immediately after probing.
        const btRow = this.db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined;
        previousBusyTimeout = Number(btRow?.timeout ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS);
        this.db.exec('PRAGMA busy_timeout = 0;');
      }
      const rows = this.db.prepare(`PRAGMA wal_checkpoint(${mode})`).all() as Array<{
        busy?: number;
        log?: number;
        checkpointed?: number;
      }>;
      const row = rows[0] ?? {};
      const busy = Number(row.busy ?? 0);
      const log = Number(row.log ?? 0);
      const checkpointed = Number(row.checkpointed ?? 0);
      const completed = busy === 0 && checkpointed >= log;
      const truncated = mode === 'TRUNCATE' && busy === 0 && log === 0 && checkpointed === 0;

      if (busy !== 0) {
        const msg = `WAL checkpoint (${mode}) blocked by active reader/connection (busy=${busy}, log=${log}, checkpointed=${checkpointed}).`;
        this.logger(msg);
        return { mode, busy, log, checkpointed, completed: false, truncated: false, skipped: false, reason: 'busy', message: msg };
      }
      if (!completed) {
        const msg = `WAL checkpoint (${mode}) partially completed (log=${log}, checkpointed=${checkpointed}).`;
        this.logger(msg);
        return { mode, busy, log, checkpointed, completed: false, truncated: false, skipped: false, reason: 'partial', message: msg };
      }
      return {
        mode,
        busy,
        log,
        checkpointed,
        completed: true,
        truncated,
        skipped: false,
        message: truncated
          ? `WAL checkpoint (TRUNCATE) completed and truncated WAL.`
          : `WAL checkpoint (${mode}) completed (log=${log}, checkpointed=${checkpointed}).`,
      };
    } catch (err) {
      if (isExpectedSqliteReadOnlyError(err)) {
        const msg = `WAL checkpoint (${mode}) skipped: database is read-only.`;
        this.logger(msg);
        return { mode, busy: 0, log: 0, checkpointed: 0, completed: false, truncated: false, skipped: true, reason: 'readonly', message: msg };
      }
      if (isExpectedSqliteBusyError(err)) {
        const msg = `WAL checkpoint (${mode}) deferred: database is busy/locked.`;
        this.logger(msg);
        return { mode, busy: 1, log: 0, checkpointed: 0, completed: false, truncated: false, skipped: true, reason: 'busy', message: msg };
      }
      // Preserve unexpected database errors — never silently swallow them.
      throw err;
    } finally {
      if (previousBusyTimeout !== null && !this.closed) {
        this.db.exec(`PRAGMA busy_timeout = ${previousBusyTimeout};`);
      }
    }
  }

  public close(options?: { checkpointMode?: 'PASSIVE' | 'TRUNCATE' | 'NONE' }): WalCheckpointResult | null {
    if (this.closed) {
      return null;
    }
    const mode = options?.checkpointMode ?? 'PASSIVE';
    let checkpointResult: WalCheckpointResult | null = null;
    let unexpectedError: unknown = null;
    try {
      if (mode !== 'NONE' && this.isFileBacked && !this.isReadOnly) {
        checkpointResult = this.checkpointWal(mode);
      }
    } catch (err) {
      unexpectedError = err;
      this.logger(`Unexpected error during ${mode} WAL checkpoint on close: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.closed = true;
      this.db.close();
    }
    if (unexpectedError !== null) {
      throw unexpectedError;
    }
    return checkpointResult;
  }

  public getConnection(): DatabaseSync {
    return this.db;
  }

  private runMigrations(migrationsDir: string): void {
    const hasMigrationsDir = fs.existsSync(migrationsDir);
    const files = hasMigrationsDir
      ? validateAndSortMigrationFiles(
          migrationsDir,
          fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')),
        )
      : [];

    this.execWithBusyRetry('BEGIN IMMEDIATE;', this.busyTimeoutMs);
    let schemaTableCommitted = false;
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      this.db.exec('COMMIT;');
      schemaTableCommitted = true;
    } catch (err) {
      if (!schemaTableCommitted) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // Preserve original error if rollback also fails
        }
      }
      throw err;
    }

    if (files.length === 0) {
      return;
    }

    const checkStmt = this.db.prepare('SELECT version FROM schema_migrations WHERE version = ?');
    const insertStmt = this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');

    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.execWithBusyRetry('BEGIN IMMEDIATE;', this.busyTimeoutMs);
      let committed = false;
      try {
        const existing = checkStmt.get(file);
        if (existing) {
          this.db.exec('COMMIT;');
          committed = true;
          continue;
        }
        this.db.exec(sql);
        insertStmt.run(file, new Date().toISOString());
        this.db.exec('COMMIT;');
        committed = true;
      } catch (err) {
        if (!committed) {
          try {
            this.db.exec('ROLLBACK;');
          } catch {
            // Preserve original migration error even if rollback fails
          }
        }
        throw err;
      }
    }
  }

  // --- Projects ---

  public upsertProject(project: Project): void {
    const summaryJson = JSON.stringify({
      unitySummary: project.unitySummary ?? null,
      unrealSummary: project.unrealSummary ?? null,
    });
    const stmt = this.db.prepare(`
      INSERT INTO projects (
        id, name, root_path, engine_type, engine_version,
        git_initialized, git_branch, summary_json, last_accessed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        engine_type = excluded.engine_type,
        engine_version = excluded.engine_version,
        git_initialized = excluded.git_initialized,
        git_branch = excluded.git_branch,
        summary_json = excluded.summary_json,
        last_accessed_at = excluded.last_accessed_at
    `);
    stmt.run(
      project.id,
      project.name,
      project.rootPath,
      project.engineType,
      project.engineVersion,
      project.gitInitialized ? 1 : 0,
      project.gitBranch,
      summaryJson,
      project.lastAccessedAt,
      project.createdAt,
    );
  }

  public listProjects(): Project[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY last_accessed_at DESC').all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapProjectRow(row));
  }

  public getProject(projectId: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Record<string, unknown> | undefined;
    return row ? this.mapProjectRow(row) : null;
  }

  public removeProject(projectId: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  }

  private mapProjectRow(row: Record<string, unknown>): Project {
    let unitySummary: Project['unitySummary'];
    let unrealSummary: Project['unrealSummary'];
    if (typeof row.summary_json === 'string') {
      try {
        const parsed = JSON.parse(row.summary_json) as {
          unitySummary?: Project['unitySummary'];
          unrealSummary?: Project['unrealSummary'];
        };
        unitySummary = parsed.unitySummary ?? undefined;
        unrealSummary = parsed.unrealSummary ?? undefined;
      } catch {
        // Ignore malformed summary JSON
      }
    }
    return {
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      engineType: String(row.engine_type) as Project['engineType'],
      engineVersion: String(row.engine_version),
      gitInitialized: Number(row.git_initialized) === 1,
      gitBranch: row.git_branch ? String(row.git_branch) : null,
      lastAccessedAt: String(row.last_accessed_at),
      createdAt: String(row.created_at),
      unitySummary,
      unrealSummary,
    };
  }

  // --- Conversations & Messages ---

  public createConversation(conv: Conversation): void {
    this.db
      .prepare(
        'INSERT INTO conversations (id, project_id, title, cli_session_id, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(conv.id, conv.projectId, conv.title, conv.cliSessionId, conv.model, conv.createdAt, conv.updatedAt);
  }

  public listConversations(projectId: string): Conversation[] {
    const rows = this.db
      .prepare('SELECT * FROM conversations WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      title: String(row.title),
      cliSessionId: row.cli_session_id ? String(row.cli_session_id) : null,
      model: String(row.model),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  public updateConversationSession(conversationId: string, cliSessionId: string | null): void {
    this.db
      .prepare('UPDATE conversations SET cli_session_id = ?, updated_at = ? WHERE id = ?')
      .run(cliSessionId, new Date().toISOString(), conversationId);
  }

  public insertMessage(msg: ChatMessage): void {
    this.db
      .prepare(
        `INSERT INTO messages (
          id, conversation_id, role, category, content,
          referenced_files_json, tool_events_json, approval_batch_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        msg.id,
        msg.conversationId,
        msg.role,
        msg.category,
        msg.content,
        JSON.stringify(msg.referencedFiles),
        JSON.stringify(msg.toolEvents),
        msg.approvalBatchId ?? null,
        msg.createdAt,
      );
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(msg.createdAt, msg.conversationId);
  }

  public listMessages(conversationId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
      .all(conversationId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      role: String(row.role) as ChatMessage['role'],
      category: String(row.category) as ChatMessage['category'],
      content: String(row.content),
      referencedFiles: JSON.parse(String(row.referenced_files_json || '[]')) as string[],
      toolEvents: JSON.parse(String(row.tool_events_json || '[]')) as ChatMessage['toolEvents'],
      approvalBatchId: row.approval_batch_id ? String(row.approval_batch_id) : undefined,
      createdAt: String(row.created_at),
    }));
  }

  // --- Tasks ---

  public createTask(task: {
    id: string;
    projectId: string;
    conversationId?: string | null;
    title: string;
    status: string;
    createdAt: string;
  }): void {
    this.db
      .prepare('INSERT INTO tasks (id, project_id, conversation_id, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(task.id, task.projectId, task.conversationId ?? null, task.title, task.status, task.createdAt);
  }

  public updateTaskStatus(taskId: string, status: string, completedAt?: string): void {
    this.db
      .prepare('UPDATE tasks SET status = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?')
      .run(status, completedAt ?? null, taskId);
  }

  public listInProgressTasks(): Array<{ id: string; projectId: string; title: string; createdAt: string }> {
    const rows = this.db.prepare("SELECT id, project_id, title, created_at FROM tasks WHERE status = 'in_progress'").all() as Array<
      Record<string, unknown>
    >;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      title: String(row.title),
      createdAt: String(row.created_at),
    }));
  }

  // --- Approval Requests ---

  public insertApprovalOperation(row: StoredApprovalRow): void {
    this.db
      .prepare(
        `INSERT INTO approval_requests (
          id, batch_id, task_id, project_id, batch_title, batch_summary,
          operation_type, target_path, secondary_path, description, consequences,
          before_content, after_content, unified_diff, payload_hash, status, created_at, decided_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.batchId,
        row.taskId,
        row.projectId,
        row.batchTitle,
        row.batchSummary,
        row.operationType,
        row.targetPath,
        row.secondaryPath ?? null,
        row.description,
        row.consequences,
        row.beforeContent,
        row.afterContent,
        row.unifiedDiff,
        row.payloadHash,
        row.status,
        row.createdAt,
        row.decidedAt ?? null,
      );
  }

  public getApprovalOperation(operationId: string): StoredApprovalRow | null {
    const row = this.db.prepare('SELECT * FROM approval_requests WHERE id = ?').get(operationId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapApprovalRow(row) : null;
  }

  public listApprovalBatches(projectId: string): ApprovalBatch[] {
    const rows = this.db
      .prepare('SELECT * FROM approval_requests WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;

    const batches = new Map<string, ApprovalBatch>();
    for (const raw of rows) {
      const mapped = this.mapApprovalRow(raw);
      let batch = batches.get(mapped.batchId);
      if (!batch) {
        batch = {
          id: mapped.batchId,
          taskId: mapped.taskId,
          projectId: mapped.projectId,
          title: mapped.batchTitle,
          summary: mapped.batchSummary,
          status: mapped.status,
          operations: [],
          createdAt: mapped.createdAt,
        };
        batches.set(mapped.batchId, batch);
      }
      batch.operations.push({
        id: mapped.id,
        batchId: mapped.batchId,
        taskId: mapped.taskId,
        projectId: mapped.projectId,
        operationType: mapped.operationType,
        targetPath: mapped.targetPath,
        secondaryPath: mapped.secondaryPath,
        description: mapped.description,
        consequences: mapped.consequences,
        beforeContent: mapped.beforeContent,
        afterContent: mapped.afterContent,
        unifiedDiff: mapped.unifiedDiff,
        status: mapped.status,
        createdAt: mapped.createdAt,
        decidedAt: mapped.decidedAt,
      });
    }

    const restoreRows = this.db
      .prepare(
        `SELECT id, task_id, target_path, details, result, timestamp
         FROM operations
         WHERE project_id = ? AND event_type = 'restore_executed' AND result = 'success'
         ORDER BY timestamp DESC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;

    const restoreEvents: RecoveryAuditEvent[] = restoreRows.map((r) => ({
      id: String(r.id),
      taskId: r.task_id ? String(r.task_id) : null,
      targetPath: r.target_path ? String(r.target_path) : null,
      details: r.details ? String(r.details) : null,
      result: String(r.result) as RecoveryAuditEvent['result'],
      timestamp: String(r.timestamp),
    }));

    const rolledBackRows = this.db
      .prepare(`SELECT id FROM tasks WHERE project_id = ? AND status = 'rolled_back'`)
      .all(projectId) as Array<Record<string, unknown>>;
    const rolledBackTaskIds = new Set(rolledBackRows.map((r) => String(r.id)));

    return deriveApprovalBatchesWithRecoveryState(
      Array.from(batches.values()),
      restoreEvents,
      rolledBackTaskIds,
    );
  }

  public updateApprovalStatus(operationId: string, status: ApprovalStatus, decidedAt: string): void {
    this.db.prepare('UPDATE approval_requests SET status = ?, decided_at = ? WHERE id = ?').run(status, decidedAt, operationId);
  }

  /**
   * Atomically transitions a persisted approved operation to `applied` (consumed)
   * ONLY if its current status is `approved` and its `payload_hash` matches.
   * Returns true iff exactly 1 row was updated, preventing replay and concurrent double-use.
   */
  public consumeApprovedOperationAtomically(
    operationId: string,
    expectedPayloadHash: string,
    consumedAt: string,
  ): boolean {
    const info = this.db
      .prepare(
        `UPDATE approval_requests
         SET status = 'applied', decided_at = ?
         WHERE id = ? AND status = 'approved' AND payload_hash = ?`,
      )
      .run(consumedAt, operationId, expectedPayloadHash);
    return Number(info.changes) === 1;
  }

  public updateApprovalAfterContent(operationId: string, afterContent: string): void {
    this.db.prepare('UPDATE approval_requests SET after_content = ? WHERE id = ?').run(afterContent, operationId);
  }

  private computeBatchStatus(ops: ApprovalOperation[]): ApprovalStatus {
    return computeApprovalBatchStatus(ops);
  }

  private mapApprovalRow(row: Record<string, unknown>): StoredApprovalRow {
    return {
      id: String(row.id),
      batchId: String(row.batch_id),
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      batchTitle: String(row.batch_title),
      batchSummary: String(row.batch_summary),
      operationType: String(row.operation_type) as ApprovalOperation['operationType'],
      targetPath: String(row.target_path),
      secondaryPath: row.secondary_path ? String(row.secondary_path) : undefined,
      description: String(row.description),
      consequences: String(row.consequences),
      beforeContent: row.before_content !== null && row.before_content !== undefined ? String(row.before_content) : null,
      afterContent: row.after_content !== null && row.after_content !== undefined ? String(row.after_content) : null,
      unifiedDiff: String(row.unified_diff),
      payloadHash: String(row.payload_hash),
      status: String(row.status) as ApprovalStatus,
      createdAt: String(row.created_at),
      decidedAt: row.decided_at ? String(row.decided_at) : undefined,
    };
  }

  // --- Activity Operations Log ---

  public insertActivityLog(entry: ActivityLogEntry): void {
    this.db
      .prepare(
        `INSERT INTO operations (
          id, task_id, project_id, event_type, actor, summary, target_path, result, details, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.taskId,
        entry.projectId,
        entry.eventType,
        entry.actor,
        entry.summary,
        entry.targetPath ?? null,
        entry.result,
        entry.details ?? null,
        entry.timestamp,
      );
  }

  public listActivityLogs(projectId: string, limit = 200): ActivityLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM operations WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?')
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: row.task_id ? String(row.task_id) : null,
      projectId: String(row.project_id),
      eventType: String(row.event_type) as ActivityLogEntry['eventType'],
      actor: String(row.actor) as ActivityLogEntry['actor'],
      summary: String(row.summary),
      targetPath: row.target_path ? String(row.target_path) : undefined,
      result: String(row.result) as ActivityLogEntry['result'],
      details: row.details ? String(row.details) : undefined,
      timestamp: String(row.timestamp),
    }));
  }

  // --- File Snapshots ---

  public insertFileSnapshot(snapshot: FileSnapshotRecord): void {
    this.db
      .prepare(
        `INSERT INTO file_snapshots (
          id, task_id, project_id, relative_path, existed_before,
          before_content, before_sha256, after_sha256, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.id,
        snapshot.taskId,
        snapshot.projectId,
        snapshot.relativePath,
        snapshot.existedBefore ? 1 : 0,
        snapshot.beforeContent,
        snapshot.beforeSha256,
        snapshot.afterSha256,
        snapshot.createdAt,
      );
  }

  public getFileSnapshot(snapshotId: string): FileSnapshotRecord | null {
    const row = this.db.prepare('SELECT * FROM file_snapshots WHERE id = ?').get(snapshotId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapSnapshotRow(row) : null;
  }

  public listFileSnapshots(projectId: string): FileSnapshotRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM file_snapshots WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapSnapshotRow(row));
  }

  public listSnapshotsForTask(taskId: string): FileSnapshotRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM file_snapshots WHERE task_id = ? ORDER BY created_at DESC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapSnapshotRow(row));
  }

  private mapSnapshotRow(row: Record<string, unknown>): FileSnapshotRecord {
    return {
      id: String(row.id),
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      relativePath: String(row.relative_path),
      existedBefore: Number(row.existed_before) === 1,
      beforeContent: row.before_content !== null && row.before_content !== undefined ? String(row.before_content) : null,
      beforeSha256: row.before_sha256 ? String(row.before_sha256) : null,
      afterSha256: row.after_sha256 ? String(row.after_sha256) : null,
      createdAt: String(row.created_at),
    };
  }

  // --- Git Checkpoints ---

  public insertGitCheckpoint(checkpoint: GitCheckpointRecord): void {
    this.db
      .prepare(
        `INSERT INTO git_checkpoints (
          id, task_id, project_id, branch_name, head_commit, checkpoint_ref,
          had_uncommitted_user_changes, affected_files_json, summary, created_at, restored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        checkpoint.id,
        checkpoint.taskId,
        checkpoint.projectId,
        checkpoint.branchName,
        checkpoint.headCommit,
        checkpoint.checkpointRef,
        checkpoint.hadUncommittedUserChanges ? 1 : 0,
        JSON.stringify(checkpoint.affectedFiles),
        checkpoint.summary,
        checkpoint.createdAt,
        checkpoint.restoredAt ?? null,
      );
  }

  public listGitCheckpoints(projectId: string): GitCheckpointRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM git_checkpoints WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      branchName: String(row.branch_name),
      headCommit: String(row.head_commit),
      checkpointRef: String(row.checkpoint_ref),
      hadUncommittedUserChanges: Number(row.had_uncommitted_user_changes) === 1,
      affectedFiles: JSON.parse(String(row.affected_files_json || '[]')) as string[],
      summary: String(row.summary),
      createdAt: String(row.created_at),
      restoredAt: row.restored_at ? String(row.restored_at) : null,
    }));
  }

  public markGitCheckpointRestored(taskId: string, restoredAt: string): void {
    this.db.prepare('UPDATE git_checkpoints SET restored_at = ? WHERE task_id = ?').run(restoredAt, taskId);
  }

  // --- Application Settings (never stores Gemini credentials) ---

  public getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  public setSetting(key: string, value: string): void {
    if (/api[_-]?key|token|secret|password|credential/i.test(key)) {
      throw new Error('Security policy violation: credentials must never be stored in the workspace database.');
    }
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  // --- Multi-Agent Team Collaboration (Migration 002) ---

  public upsertTeam(team: Team): void {
    this.db
      .prepare(
        `INSERT INTO teams (
          id, name, description, project_id, hosted_repo_url, default_branch,
          sync_hub_url, auto_sync_enabled, require_lock_for_scene_assets, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          hosted_repo_url = excluded.hosted_repo_url,
          default_branch = excluded.default_branch,
          sync_hub_url = excluded.sync_hub_url,
          auto_sync_enabled = excluded.auto_sync_enabled,
          require_lock_for_scene_assets = excluded.require_lock_for_scene_assets,
          updated_at = excluded.updated_at`,
      )
      .run(
        team.id,
        team.name,
        team.description,
        team.projectId,
        team.hostedRepoUrl,
        team.defaultBranch,
        team.syncHubUrl,
        team.autoSyncEnabled ? 1 : 0,
        team.requireLockForSceneAssets ? 1 : 0,
        team.createdAt,
        team.updatedAt,
      );
  }

  public getTeam(teamId: string): Team | null {
    const row = this.db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId) as Record<string, unknown> | undefined;
    return row ? this.mapTeamRow(row) : null;
  }

  public listTeamsForProject(projectId: string): Team[] {
    const rows = this.db
      .prepare('SELECT * FROM teams WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapTeamRow(row));
  }

  private mapTeamRow(row: Record<string, unknown>): Team {
    return {
      id: String(row.id),
      name: String(row.name),
      description: String(row.description ?? ''),
      projectId: String(row.project_id),
      hostedRepoUrl: String(row.hosted_repo_url ?? ''),
      defaultBranch: String(row.default_branch ?? 'main'),
      syncHubUrl: String(row.sync_hub_url ?? ''),
      autoSyncEnabled: Number(row.auto_sync_enabled) === 1,
      requireLockForSceneAssets: Number(row.require_lock_for_scene_assets) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertTeamMember(member: TeamMember): void {
    this.db
      .prepare(
        `INSERT INTO team_members (
          id, team_id, display_name, email, role, specialty, agent_name, agent_model,
          agent_status, active_branch, active_task, claimed_files_json, last_seen_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          display_name = excluded.display_name,
          email = excluded.email,
          role = excluded.role,
          specialty = excluded.specialty,
          agent_name = excluded.agent_name,
          agent_model = excluded.agent_model,
          agent_status = excluded.agent_status,
          active_branch = excluded.active_branch,
          active_task = excluded.active_task,
          claimed_files_json = excluded.claimed_files_json,
          last_seen_at = excluded.last_seen_at`,
      )
      .run(
        member.id,
        member.teamId,
        member.displayName,
        member.email,
        member.role,
        member.specialty,
        member.agentName,
        member.agentModel,
        member.agentStatus,
        member.activeBranch,
        member.activeTask,
        JSON.stringify(member.claimedFiles),
        member.lastSeenAt,
        member.createdAt,
      );
  }

  public listTeamMembers(teamId: string): TeamMember[] {
    const rows = this.db
      .prepare('SELECT * FROM team_members WHERE team_id = ? ORDER BY created_at ASC')
      .all(teamId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      teamId: String(row.team_id),
      displayName: String(row.display_name),
      email: String(row.email),
      role: String(row.role) as TeamMember['role'],
      specialty: String(row.specialty ?? ''),
      agentName: String(row.agent_name),
      agentModel: String(row.agent_model),
      agentStatus: String(row.agent_status) as TeamMember['agentStatus'],
      activeBranch: String(row.active_branch ?? 'main'),
      activeTask: String(row.active_task ?? ''),
      claimedFiles: JSON.parse(String(row.claimed_files_json || '[]')) as string[],
      lastSeenAt: String(row.last_seen_at),
      createdAt: String(row.created_at),
    }));
  }

  public deleteTeamMember(teamId: string, memberId: string): void {
    this.db.prepare('DELETE FROM team_members WHERE team_id = ? AND id = ?').run(teamId, memberId);
  }

  public upsertSharedKnowledge(entry: SharedKnowledgeEntry): void {
    this.db
      .prepare(
        `INSERT INTO shared_knowledge (
          id, team_id, project_id, category, title, content, tags_json, related_files_json,
          author_member_id, author_name, source_origin, pinned, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          category = excluded.category,
          title = excluded.title,
          content = excluded.content,
          tags_json = excluded.tags_json,
          related_files_json = excluded.related_files_json,
          pinned = excluded.pinned,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.id,
        entry.teamId,
        entry.projectId,
        entry.category,
        entry.title,
        entry.content,
        JSON.stringify(entry.tags),
        JSON.stringify(entry.relatedFiles),
        entry.authorMemberId,
        entry.authorName,
        entry.sourceOrigin,
        entry.pinned ? 1 : 0,
        entry.createdAt,
        entry.updatedAt,
      );
  }

  public listSharedKnowledge(teamId: string): SharedKnowledgeEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM shared_knowledge WHERE team_id = ? ORDER BY pinned DESC, updated_at DESC')
      .all(teamId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      teamId: String(row.team_id),
      projectId: String(row.project_id),
      category: String(row.category) as SharedKnowledgeEntry['category'],
      title: String(row.title),
      content: String(row.content),
      tags: JSON.parse(String(row.tags_json || '[]')) as string[],
      relatedFiles: JSON.parse(String(row.related_files_json || '[]')) as string[],
      authorMemberId: row.author_member_id ? String(row.author_member_id) : null,
      authorName: String(row.author_name),
      sourceOrigin: String(row.source_origin) as SharedKnowledgeEntry['sourceOrigin'],
      pinned: Number(row.pinned) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  public deleteSharedKnowledge(teamId: string, entryId: string): void {
    this.db.prepare('DELETE FROM shared_knowledge WHERE team_id = ? AND id = ?').run(teamId, entryId);
  }

  public insertSyncEvent(event: SyncEventRecord): void {
    this.db
      .prepare(
        `INSERT INTO sync_events (
          id, team_id, project_id, member_id, member_name, direction, status,
          branch_name, commits_ahead, commits_behind, conflict_files_json, summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.teamId,
        event.projectId,
        event.memberId,
        event.memberName,
        event.direction,
        event.status,
        event.branchName,
        event.commitsAhead,
        event.commitsBehind,
        JSON.stringify(event.conflictFiles),
        event.summary,
        event.createdAt,
      );
  }

  public listSyncEvents(teamId: string, limit = 50): SyncEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM sync_events WHERE team_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(teamId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      teamId: String(row.team_id),
      projectId: String(row.project_id),
      memberId: row.member_id ? String(row.member_id) : null,
      memberName: String(row.member_name),
      direction: String(row.direction) as SyncEventRecord['direction'],
      status: String(row.status) as SyncEventRecord['status'],
      branchName: String(row.branch_name),
      commitsAhead: Number(row.commits_ahead ?? 0),
      commitsBehind: Number(row.commits_behind ?? 0),
      conflictFiles: JSON.parse(String(row.conflict_files_json || '[]')) as string[],
      summary: String(row.summary),
      createdAt: String(row.created_at),
    }));
  }

  public insertTeamActivity(event: TeamActivityEvent): void {
    this.db
      .prepare(
        `INSERT INTO team_activity_events (
          id, team_id, project_id, member_id, member_name, agent_name,
          event_type, summary, target_path, severity, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.teamId,
        event.projectId,
        event.memberId,
        event.memberName,
        event.agentName,
        event.eventType,
        event.summary,
        event.targetPath ?? null,
        event.severity,
        event.createdAt,
      );
  }

  public listTeamActivity(teamId: string, limit = 100): TeamActivityEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM team_activity_events WHERE team_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(teamId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      teamId: String(row.team_id),
      projectId: String(row.project_id),
      memberId: row.member_id ? String(row.member_id) : null,
      memberName: String(row.member_name),
      agentName: row.agent_name ? String(row.agent_name) : null,
      eventType: String(row.event_type),
      summary: String(row.summary),
      targetPath: row.target_path ? String(row.target_path) : undefined,
      severity: String(row.severity) as TeamActivityEvent['severity'],
      createdAt: String(row.created_at),
    }));
  }

  // --- Deterministic Agent Execution Framework (Migration 003) ---

  public upsertExecutionTask(task: ExecutionTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO execution_tasks (
          id, project_id, agent_id, user_id, member_id, objective, execution_mode, state,
          base_git_commit, project_state_fingerprint, seed, prompt_version,
          allowed_operations_json, restricted_operations_json, target_files_json,
          planned_steps_json, required_approvals_json, approved_step_ids_json,
          sensitive_approvals_json, approved_plan_hash, validation_criteria_json, expected_outcomes_json,
          environment_snapshot_json, verification_report_json, current_step_index,
          replayed_from_task_id, block_reason, error_message,
          execution_provider, provider_version, provider_capabilities_json, provider_session_id,
          provider_worktree_id, launch_operation_id, provider_config_version,
          approval_enforcement_level, execution_trust_level, attempt_number,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          objective = excluded.objective,
          execution_mode = excluded.execution_mode,
          state = excluded.state,
          base_git_commit = excluded.base_git_commit,
          project_state_fingerprint = excluded.project_state_fingerprint,
          allowed_operations_json = excluded.allowed_operations_json,
          restricted_operations_json = excluded.restricted_operations_json,
          target_files_json = excluded.target_files_json,
          planned_steps_json = excluded.planned_steps_json,
          required_approvals_json = excluded.required_approvals_json,
          approved_step_ids_json = excluded.approved_step_ids_json,
          sensitive_approvals_json = excluded.sensitive_approvals_json,
          approved_plan_hash = excluded.approved_plan_hash,
          validation_criteria_json = excluded.validation_criteria_json,
          expected_outcomes_json = excluded.expected_outcomes_json,
          environment_snapshot_json = excluded.environment_snapshot_json,
          verification_report_json = excluded.verification_report_json,
          current_step_index = excluded.current_step_index,
          replayed_from_task_id = excluded.replayed_from_task_id,
          block_reason = excluded.block_reason,
          error_message = excluded.error_message,
          execution_provider = excluded.execution_provider,
          provider_version = excluded.provider_version,
          provider_capabilities_json = excluded.provider_capabilities_json,
          provider_session_id = excluded.provider_session_id,
          provider_worktree_id = excluded.provider_worktree_id,
          launch_operation_id = excluded.launch_operation_id,
          provider_config_version = excluded.provider_config_version,
          approval_enforcement_level = excluded.approval_enforcement_level,
          execution_trust_level = excluded.execution_trust_level,
          attempt_number = excluded.attempt_number,
          updated_at = excluded.updated_at,
          completed_at = excluded.completed_at`,
      )
      .run(
        task.id,
        task.projectId,
        task.agentId,
        task.userId,
        task.memberId,
        task.objective,
        task.executionMode,
        task.state,
        task.baseGitCommit,
        JSON.stringify(task.projectStateFingerprint),
        task.seed,
        task.promptVersion,
        JSON.stringify(task.allowedOperations),
        JSON.stringify(task.restrictedOperations),
        JSON.stringify(task.targetFiles),
        JSON.stringify(task.plannedSteps),
        JSON.stringify(task.requiredApprovals),
        JSON.stringify(task.approvedStepIds),
        JSON.stringify(task.sensitiveApprovals),
        task.approvedPlanHash ?? null,
        JSON.stringify(task.validationCriteria),
        JSON.stringify(task.expectedOutcomes),
        JSON.stringify(task.environmentSnapshot),
        task.verificationReport ? JSON.stringify(task.verificationReport) : null,
        task.currentStepIndex,
        task.replayedFromTaskId,
        task.blockReason,
        task.errorMessage,
        task.executionProvider ?? 'native_gemini',
        task.providerVersion ?? null,
        JSON.stringify(task.providerCapabilities ?? {}),
        task.providerSessionId ?? null,
        task.providerWorktreeId ?? null,
        task.launchOperationId ?? null,
        task.providerConfigurationVersion ?? null,
        task.approvalEnforcementLevel ?? 'FULL',
        task.executionTrustLevel ?? 'VERIFIED',
        task.attemptNumber ?? 1,
        task.createdAt,
        task.updatedAt,
        task.completedAt,
      );
  }

  public getExecutionTask(taskId: string): ExecutionTaskRecord | null {
    const row = this.db.prepare('SELECT * FROM execution_tasks WHERE id = ?').get(taskId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapExecutionTaskRow(row) : null;
  }

  public listExecutionTasks(projectId: string, limit = 100): ExecutionTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapExecutionTaskRow(row));
  }

  public listExecutionTasksByStates(states: ExecutionState[]): ExecutionTaskRecord[] {
    if (states.length === 0) return [];
    const placeholders = states.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM execution_tasks WHERE state IN (${placeholders}) ORDER BY updated_at ASC`)
      .all(...states) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapExecutionTaskRow(row));
  }

  private mapExecutionTaskRow(row: Record<string, unknown>): ExecutionTaskRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      agentId: String(row.agent_id),
      userId: String(row.user_id),
      memberId: row.member_id ? String(row.member_id) : null,
      objective: String(row.objective),
      executionMode: String(row.execution_mode) as ExecutionTaskRecord['executionMode'],
      state: String(row.state) as ExecutionState,
      baseGitCommit: String(row.base_git_commit),
      projectStateFingerprint: JSON.parse(String(row.project_state_fingerprint)) as ExecutionTaskRecord['projectStateFingerprint'],
      seed: Number(row.seed ?? 1337),
      promptVersion: String(row.prompt_version ?? 'v1.2.0-det'),
      allowedOperations: JSON.parse(String(row.allowed_operations_json || '[]')) as ExecutionTaskRecord['allowedOperations'],
      restrictedOperations: JSON.parse(String(row.restricted_operations_json || '[]')) as ExecutionTaskRecord['restrictedOperations'],
      targetFiles: JSON.parse(String(row.target_files_json || '[]')) as string[],
      plannedSteps: JSON.parse(String(row.planned_steps_json || '[]')) as ExecutionTaskRecord['plannedSteps'],
      requiredApprovals: JSON.parse(String(row.required_approvals_json || '[]')) as string[],
      approvedStepIds: JSON.parse(String(row.approved_step_ids_json || '[]')) as string[],
      sensitiveApprovals: JSON.parse(String(row.sensitive_approvals_json || '[]')) as string[],
      approvedPlanHash: row.approved_plan_hash ? String(row.approved_plan_hash) : null,
      validationCriteria: JSON.parse(String(row.validation_criteria_json || '[]')) as ExecutionTaskRecord['validationCriteria'],
      expectedOutcomes: JSON.parse(String(row.expected_outcomes_json || '[]')) as ExecutionTaskRecord['expectedOutcomes'],
      environmentSnapshot: JSON.parse(String(row.environment_snapshot_json || '{}')) as ExecutionTaskRecord['environmentSnapshot'],
      verificationReport: row.verification_report_json
        ? (JSON.parse(String(row.verification_report_json)) as ExecutionTaskRecord['verificationReport'])
        : null,
      currentStepIndex: Number(row.current_step_index ?? 0),
      replayedFromTaskId: row.replayed_from_task_id ? String(row.replayed_from_task_id) : null,
      blockReason: row.block_reason ? String(row.block_reason) : null,
      errorMessage: row.error_message ? String(row.error_message) : null,
      executionProvider: (row.execution_provider ? String(row.execution_provider) : 'native_gemini') as ExecutionProviderId,
      providerVersion: row.provider_version ? String(row.provider_version) : null,
      providerCapabilities: row.provider_capabilities_json
        ? (JSON.parse(String(row.provider_capabilities_json)) as ExecutionTaskRecord['providerCapabilities'])
        : {},
      providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
      providerWorktreeId: row.provider_worktree_id ? String(row.provider_worktree_id) : null,
      launchOperationId: row.launch_operation_id ? String(row.launch_operation_id) : null,
      providerConfigurationVersion: row.provider_config_version ? String(row.provider_config_version) : null,
      approvalEnforcementLevel: (row.approval_enforcement_level
        ? String(row.approval_enforcement_level)
        : 'FULL') as NonNullable<ExecutionTaskRecord['approvalEnforcementLevel']>,
      executionTrustLevel: (row.execution_trust_level
        ? String(row.execution_trust_level)
        : 'VERIFIED') as NonNullable<ExecutionTaskRecord['executionTrustLevel']>,
      attemptNumber: Number(row.attempt_number ?? 1),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      completedAt: row.completed_at ? String(row.completed_at) : null,
    };
  }

  public insertExecutionTransition(record: ExecutionTransitionRecord): void {
    this.db
      .prepare(
        `INSERT INTO execution_state_transitions (
          id, task_id, from_state, to_state, actor, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(record.id, record.taskId, record.fromState, record.toState, record.actor, record.reason, record.createdAt);
  }

  public listExecutionTransitions(taskId: string): ExecutionTransitionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_state_transitions WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      fromState: String(row.from_state) as ExecutionState,
      toState: String(row.to_state) as ExecutionState,
      actor: String(row.actor),
      reason: String(row.reason),
      createdAt: String(row.created_at),
    }));
  }

  public insertExecutionToolCall(record: ExecutionToolCallRecord): void {
    this.db
      .prepare(
        `INSERT INTO execution_tool_calls (
          id, task_id, step_id, idempotency_key, operation_type, tool_name, target_path,
          input_json, output_json, status, requires_extra_approval, approved_by,
          error_message, duration_ms, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.taskId,
        record.stepId,
        record.idempotencyKey,
        record.operationType,
        record.toolName,
        record.targetPath,
        record.inputJson,
        record.outputJson,
        record.status,
        record.requiresExtraApproval ? 1 : 0,
        record.approvedBy,
        record.errorMessage,
        record.durationMs,
        record.createdAt,
        record.completedAt,
      );
  }

  public getExecutionToolCallByIdempotencyKey(taskId: string, idempotencyKey: string): ExecutionToolCallRecord | null {
    const row = this.db
      .prepare('SELECT * FROM execution_tool_calls WHERE task_id = ? AND idempotency_key = ?')
      .get(taskId, idempotencyKey) as Record<string, unknown> | undefined;
    return row ? this.mapExecutionToolCallRow(row) : null;
  }

  public listExecutionToolCalls(taskId: string): ExecutionToolCallRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_tool_calls WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapExecutionToolCallRow(row));
  }

  private mapExecutionToolCallRow(row: Record<string, unknown>): ExecutionToolCallRecord {
    return {
      id: String(row.id),
      taskId: String(row.task_id),
      stepId: String(row.step_id),
      idempotencyKey: String(row.idempotency_key),
      operationType: String(row.operation_type) as ExecutionToolCallRecord['operationType'],
      toolName: String(row.tool_name),
      targetPath: String(row.target_path),
      inputJson: String(row.input_json),
      outputJson: row.output_json !== null && row.output_json !== undefined ? String(row.output_json) : null,
      status: String(row.status) as ExecutionToolCallRecord['status'],
      requiresExtraApproval: Number(row.requires_extra_approval) === 1,
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      errorMessage: row.error_message ? String(row.error_message) : null,
      durationMs: Number(row.duration_ms ?? 0),
      createdAt: String(row.created_at),
      completedAt: row.completed_at ? String(row.completed_at) : null,
    };
  }

  public insertExecutionSnapshot(record: ExecutionFileSnapshotRecord): void {
    this.db
      .prepare(
        `INSERT INTO execution_file_snapshots (
          id, task_id, project_id, relative_path, existed_before,
          before_content, before_sha256, after_content, after_sha256, unified_diff, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.taskId,
        record.projectId,
        record.relativePath,
        record.existedBefore ? 1 : 0,
        record.beforeContent,
        record.beforeSha256,
        record.afterContent,
        record.afterSha256,
        record.unifiedDiff,
        record.createdAt,
      );
  }

  public listExecutionSnapshots(taskId: string): ExecutionFileSnapshotRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_file_snapshots WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      relativePath: String(row.relative_path),
      existedBefore: Number(row.existed_before) === 1,
      beforeContent: row.before_content !== null && row.before_content !== undefined ? String(row.before_content) : null,
      beforeSha256: row.before_sha256 ? String(row.before_sha256) : null,
      afterContent: row.after_content !== null && row.after_content !== undefined ? String(row.after_content) : null,
      afterSha256: row.after_sha256 ? String(row.after_sha256) : null,
      unifiedDiff: String(row.unified_diff),
      createdAt: String(row.created_at),
    }));
  }

  public acquireExecutionLocks(locks: ExecutionFileLockRecord[]): void {
    if (locks.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO execution_file_locks (
        project_id, relative_path, task_id, agent_id, member_id, acquired_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, relative_path) DO UPDATE SET
        task_id = excluded.task_id,
        agent_id = excluded.agent_id,
        member_id = excluded.member_id,
        acquired_at = excluded.acquired_at
      WHERE execution_file_locks.task_id = excluded.task_id`,
    );
    for (const lock of locks) {
      stmt.run(lock.projectId, lock.relativePath, lock.taskId, lock.agentId, lock.memberId, lock.acquiredAt);
    }
  }

  public releaseExecutionLocks(taskId: string): void {
    this.db.prepare('DELETE FROM execution_file_locks WHERE task_id = ?').run(taskId);
  }

  public listExecutionLocks(projectId: string): ExecutionFileLockRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_file_locks WHERE project_id = ? ORDER BY acquired_at ASC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      projectId: String(row.project_id),
      relativePath: String(row.relative_path),
      taskId: String(row.task_id),
      agentId: String(row.agent_id),
      memberId: row.member_id ? String(row.member_id) : null,
      acquiredAt: String(row.acquired_at),
    }));
  }

  // --- Hybrid Execution Providers & Git Worktrees (Migration 005) ---

  public getDefaultExecutionProvider(projectId: string): ExecutionProviderId {
    const row = this.db
      .prepare('SELECT provider_id FROM provider_configurations WHERE project_id = ? AND is_default = 1 LIMIT 1')
      .get(projectId) as Record<string, unknown> | undefined;
    if (row && (row.provider_id === 'native_gemini' || row.provider_id === 'orca_gemini')) {
      return row.provider_id;
    }
    return 'native_gemini';
  }

  public setDefaultExecutionProvider(projectId: string, providerId: ExecutionProviderId): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE provider_configurations SET is_default = 0 WHERE project_id = ?').run(projectId);
    this.db
      .prepare(
        `INSERT INTO provider_configurations (project_id, provider_id, is_default, config_version, settings_json, updated_at)
         VALUES (?, ?, 1, 'v1', '{}', ?)
         ON CONFLICT(project_id, provider_id) DO UPDATE SET
           is_default = 1,
           updated_at = excluded.updated_at`,
      )
      .run(projectId, providerId, now);
  }

  public insertProviderHealthCheck(id: string, report: ProviderHealthReport): void {
    this.db
      .prepare(
        `INSERT INTO provider_health_checks (
          id, provider_id, available, connected, version, approval_enforcement_level,
          execution_trust_level, capabilities_json, warnings_json, unavailable_reason, checked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        report.id,
        report.available ? 1 : 0,
        report.connected ? 1 : 0,
        report.version,
        report.approvalEnforcementLevel,
        report.executionTrustLevel,
        JSON.stringify(report.capabilities),
        JSON.stringify(report.warnings),
        report.unavailableReason,
        report.checkedAt,
      );
  }

  public insertProviderOperationEvent(event: NormalizedExecutionEvent): void {
    this.db
      .prepare(
        `INSERT INTO provider_operation_events (
          id, task_id, team_id, project_id, user_id, agent_id, execution_provider,
          provider_session_id, worktree_id, event_type, operation_id, result,
          approval_reference, file_refs_json, git_ref, confirmed, raw_payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.taskId,
        event.teamId,
        event.projectId,
        event.userId,
        event.agentId,
        event.executionProvider,
        event.providerSessionId,
        event.worktreeId,
        event.eventType,
        event.operationId,
        event.result,
        event.approvalReference,
        JSON.stringify(event.fileRefs),
        event.gitRef,
        event.confirmed ? 1 : 0,
        event.rawPayload ? JSON.stringify(event.rawPayload) : null,
        event.createdAt,
      );
  }

  public listProviderOperationEvents(taskId: string, limit = 100): NormalizedExecutionEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM provider_operation_events WHERE task_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?')
      .all(taskId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      teamId: row.team_id ? String(row.team_id) : null,
      projectId: String(row.project_id),
      userId: String(row.user_id),
      agentId: String(row.agent_id),
      executionProvider: String(row.execution_provider) as ExecutionProviderId,
      providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
      worktreeId: row.worktree_id ? String(row.worktree_id) : null,
      eventType: String(row.event_type) as NormalizedExecutionEvent['eventType'],
      operationId: row.operation_id ? String(row.operation_id) : null,
      result: String(row.result) as NormalizedExecutionEvent['result'],
      approvalReference: row.approval_reference ? String(row.approval_reference) : null,
      fileRefs: JSON.parse(String(row.file_refs_json || '[]')) as string[],
      gitRef: row.git_ref ? String(row.git_ref) : null,
      confirmed: Number(row.confirmed ?? 1) === 1,
      rawPayload: row.raw_payload_json ? (JSON.parse(String(row.raw_payload_json)) as Record<string, unknown>) : null,
      createdAt: String(row.created_at),
    }));
  }

  public upsertManagedWorktree(record: ManagedWorktreeRecord): void {
    this.db
      .prepare(
        `INSERT INTO provider_worktrees (
          id, team_id, project_id, user_id, task_id, agent_id, execution_provider,
          external_worktree_id, worktree_path, git_repository_id, branch_name,
          base_commit, lifecycle_state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          team_id = excluded.team_id,
          task_id = excluded.task_id,
          agent_id = excluded.agent_id,
          external_worktree_id = excluded.external_worktree_id,
          branch_name = excluded.branch_name,
          base_commit = excluded.base_commit,
          lifecycle_state = excluded.lifecycle_state,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.teamId,
        record.projectId,
        record.userId,
        record.taskId,
        record.agentId,
        record.executionProvider,
        record.externalWorktreeId,
        record.worktreePath,
        record.gitRepositoryId,
        record.branchName,
        record.baseCommit,
        record.lifecycleState,
        record.createdAt,
        record.updatedAt,
      );
  }

  public getManagedWorktree(worktreeId: string): ManagedWorktreeRecord | null {
    const row = this.db.prepare('SELECT * FROM provider_worktrees WHERE id = ?').get(worktreeId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapManagedWorktreeRow(row) : null;
  }

  public listManagedWorktrees(projectId: string): ManagedWorktreeRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM provider_worktrees WHERE project_id = ? AND lifecycle_state != 'removed' ORDER BY created_at DESC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapManagedWorktreeRow(row));
  }

  private mapManagedWorktreeRow(row: Record<string, unknown>): ManagedWorktreeRecord {
    return {
      id: String(row.id),
      teamId: row.team_id ? String(row.team_id) : null,
      projectId: String(row.project_id),
      userId: String(row.user_id),
      taskId: row.task_id ? String(row.task_id) : null,
      agentId: row.agent_id ? String(row.agent_id) : null,
      executionProvider: String(row.execution_provider) as ExecutionProviderId,
      externalWorktreeId: row.external_worktree_id ? String(row.external_worktree_id) : null,
      worktreePath: String(row.worktree_path),
      gitRepositoryId: row.git_repository_id ? String(row.git_repository_id) : null,
      branchName: String(row.branch_name),
      baseCommit: String(row.base_commit),
      lifecycleState: String(row.lifecycle_state) as ManagedWorktreeRecord['lifecycleState'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- Provider Sessions & Safe Provider Switching (Migration 006) ---

  public upsertProviderSession(session: ProviderSessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO provider_sessions (
          id, launch_operation_id, provider_session_id, task_id, project_id, team_id,
          user_id, agent_id, execution_provider, worktree_id, status, confirmed,
          attempt_number, last_message, raw_state_json, launched_at, updated_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(launch_operation_id) DO UPDATE SET
          provider_session_id = excluded.provider_session_id,
          worktree_id = excluded.worktree_id,
          status = excluded.status,
          confirmed = excluded.confirmed,
          last_message = excluded.last_message,
          raw_state_json = excluded.raw_state_json,
          updated_at = excluded.updated_at,
          ended_at = excluded.ended_at`,
      )
      .run(
        session.id,
        session.launchOperationId,
        session.providerSessionId,
        session.taskId,
        session.projectId,
        session.teamId,
        session.userId,
        session.agentId,
        session.executionProvider,
        session.worktreeId,
        session.status,
        session.confirmed ? 1 : 0,
        session.attemptNumber,
        session.lastMessage,
        session.rawState ? JSON.stringify(session.rawState) : null,
        session.launchedAt,
        session.updatedAt,
        session.endedAt,
      );
  }

  public getProviderSessionByLaunchOpId(launchOperationId: string): ProviderSessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM provider_sessions WHERE launch_operation_id = ?')
      .get(launchOperationId) as Record<string, unknown> | undefined;
    return row ? this.mapProviderSessionRow(row) : null;
  }

  public getProviderSessionByProviderSessionId(
    providerId: ExecutionProviderId,
    providerSessionId: string,
  ): ProviderSessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM provider_sessions WHERE execution_provider = ? AND provider_session_id = ? LIMIT 1')
      .get(providerId, providerSessionId) as Record<string, unknown> | undefined;
    return row ? this.mapProviderSessionRow(row) : null;
  }

  public listProviderSessionsForTask(taskId: string): ProviderSessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM provider_sessions WHERE task_id = ? ORDER BY launched_at DESC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapProviderSessionRow(row));
  }

  public listActiveProviderSessionsForTask(taskId: string): ProviderSessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM provider_sessions
         WHERE task_id = ?
           AND ended_at IS NULL
           AND status IN ('waiting', 'working', 'blocked', 'unknown')
         ORDER BY launched_at DESC`,
      )
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapProviderSessionRow(row));
  }

  private mapProviderSessionRow(row: Record<string, unknown>): ProviderSessionRecord {
    return {
      id: String(row.id),
      launchOperationId: String(row.launch_operation_id),
      providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      userId: String(row.user_id),
      agentId: String(row.agent_id),
      executionProvider: String(row.execution_provider) as ExecutionProviderId,
      worktreeId: row.worktree_id ? String(row.worktree_id) : null,
      status: String(row.status) as ProviderSessionRecord['status'],
      confirmed: Number(row.confirmed ?? 0) === 1,
      attemptNumber: Number(row.attempt_number ?? 1),
      lastMessage: row.last_message ? String(row.last_message) : null,
      rawState: row.raw_state_json ? (JSON.parse(String(row.raw_state_json)) as Record<string, unknown>) : null,
      launchedAt: String(row.launched_at),
      updatedAt: String(row.updated_at),
      endedAt: row.ended_at ? String(row.ended_at) : null,
    };
  }

  public insertProviderSwitchAudit(record: ProviderSwitchAuditRecord): void {
    this.db
      .prepare(
        `INSERT INTO provider_switch_audit (
          id, task_id, project_id, actor_member_id, from_provider, to_provider,
          previous_session_id, previous_attempt_number, new_attempt_number,
          reconciled_fingerprint_hash, external_changes_detected_json, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.taskId,
        record.projectId,
        record.actorMemberId,
        record.fromProvider,
        record.toProvider,
        record.previousSessionId,
        record.previousAttemptNumber,
        record.newAttemptNumber,
        record.reconciledFingerprintHash,
        JSON.stringify(record.externalChangesDetected),
        record.reason,
        record.createdAt,
      );
  }

  public listProviderSwitchAudits(taskId: string): ProviderSwitchAuditRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM provider_switch_audit WHERE task_id = ? ORDER BY created_at DESC')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      projectId: String(row.project_id),
      actorMemberId: String(row.actor_member_id),
      fromProvider: String(row.from_provider) as ExecutionProviderId,
      toProvider: String(row.to_provider) as ExecutionProviderId,
      previousSessionId: row.previous_session_id ? String(row.previous_session_id) : null,
      previousAttemptNumber: Number(row.previous_attempt_number),
      newAttemptNumber: Number(row.new_attempt_number),
      reconciledFingerprintHash: String(row.reconciled_fingerprint_hash),
      externalChangesDetected: JSON.parse(String(row.external_changes_detected_json || '[]')) as string[],
      reason: row.reason ? String(row.reason) : null,
      createdAt: String(row.created_at),
    }));
  }

  // --- Project Art Direction System & Recipes (Migration 007) ---

  public getProjectArtBible(projectId: string): ProjectArtBibleRecord | null {
    const row = this.db.prepare('SELECT * FROM art_bibles WHERE project_id = ?').get(projectId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      title: String(row.title),
      activeApprovedVersion:
        row.active_approved_version !== null && row.active_approved_version !== undefined
          ? Number(row.active_approved_version)
          : null,
      latestVersion: Number(row.latest_version ?? 1),
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertProjectArtBible(record: ProjectArtBibleRecord): void {
    this.db
      .prepare(
        `INSERT INTO art_bibles (
          id, project_id, team_id, title, active_approved_version, latest_version,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          team_id = excluded.team_id,
          title = excluded.title,
          active_approved_version = excluded.active_approved_version,
          latest_version = excluded.latest_version,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.projectId,
        record.teamId,
        record.title,
        record.activeApprovedVersion,
        record.latestVersion,
        record.createdBy,
        record.createdAt,
        record.updatedAt,
      );
  }

  public upsertArtBibleVersion(version: ArtBibleVersionRecord): void {
    this.db
      .prepare(
        `INSERT INTO art_bible_versions (
          id, art_bible_id, project_id, version_number, status, summary,
          sections_json, rules_json, content_hash, created_by, approved_by,
          approval_note, created_at, approved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          summary = excluded.summary,
          sections_json = excluded.sections_json,
          rules_json = excluded.rules_json,
          content_hash = excluded.content_hash,
          approved_by = excluded.approved_by,
          approval_note = excluded.approval_note,
          approved_at = excluded.approved_at`,
      )
      .run(
        version.id,
        version.artBibleId,
        version.projectId,
        version.versionNumber,
        version.status,
        version.summary,
        JSON.stringify(version.sections),
        JSON.stringify(version.rules),
        version.contentHash,
        version.createdBy,
        version.approvedBy,
        version.approvalNote,
        version.createdAt,
        version.approvedAt,
      );
  }

  public listArtBibleVersions(projectId: string): ArtBibleVersionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM art_bible_versions WHERE project_id = ? ORDER BY version_number DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      artBibleId: String(row.art_bible_id),
      projectId: String(row.project_id),
      versionNumber: Number(row.version_number),
      status: String(row.status) as ArtBibleVersionRecord['status'],
      summary: String(row.summary),
      sections: JSON.parse(String(row.sections_json)) as ArtBibleSections,
      rules: JSON.parse(String(row.rules_json || '[]')) as ArtDirectionRule[],
      contentHash: String(row.content_hash),
      createdBy: String(row.created_by),
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      approvalNote: row.approval_note ? String(row.approval_note) : null,
      createdAt: String(row.created_at),
      approvedAt: row.approved_at ? String(row.approved_at) : null,
    }));
  }

  public upsertReferenceAsset(ref: ReferenceAssetRecord): void {
    this.db
      .prepare(
        `INSERT INTO reference_assets (
          id, project_id, team_id, name, asset_kind, role, character_id, version,
          relative_path, source_origin, file_hash, mime_type, byte_size, preview_data_url,
          notes, owner_id, approval_status, approved_by, promoted_from_asset_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          role = excluded.role,
          character_id = excluded.character_id,
          version = excluded.version,
          file_hash = excluded.file_hash,
          notes = excluded.notes,
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          updated_at = excluded.updated_at`,
      )
      .run(
        ref.id,
        ref.projectId,
        ref.teamId,
        ref.name,
        ref.assetKind,
        ref.role,
        ref.characterId,
        ref.version,
        ref.relativePath,
        ref.sourceOrigin,
        ref.fileHash,
        ref.mimeType,
        ref.byteSize,
        ref.previewDataUrl,
        ref.notes,
        ref.ownerId,
        ref.approvalStatus,
        ref.approvedBy,
        ref.promotedFromAssetId,
        ref.createdAt,
        ref.updatedAt,
      );
  }

  public getReferenceAsset(referenceId: string): ReferenceAssetRecord | null {
    const row = this.db.prepare('SELECT * FROM reference_assets WHERE id = ?').get(referenceId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapReferenceAssetRow(row) : null;
  }

  public listReferenceAssets(projectId: string): ReferenceAssetRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM reference_assets WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapReferenceAssetRow(row));
  }

  private mapReferenceAssetRow(row: Record<string, unknown>): ReferenceAssetRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      name: String(row.name),
      assetKind: String(row.asset_kind) as ReferenceAssetKind,
      role: String(row.role) as ReferenceRole,
      characterId: row.character_id ? String(row.character_id) : null,
      version: Number(row.version ?? 1),
      relativePath: row.relative_path ? String(row.relative_path) : null,
      sourceOrigin: String(row.source_origin) as ReferenceAssetRecord['sourceOrigin'],
      fileHash: String(row.file_hash),
      mimeType: row.mime_type ? String(row.mime_type) : null,
      byteSize: Number(row.byte_size ?? 0),
      previewDataUrl: row.preview_data_url ? String(row.preview_data_url) : null,
      notes: String(row.notes ?? ''),
      ownerId: String(row.owner_id),
      approvalStatus: String(row.approval_status) as ReferenceAssetRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      promotedFromAssetId: row.promoted_from_asset_id ? String(row.promoted_from_asset_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertCharacterProfile(char: CharacterProfileRecord): void {
    this.db
      .prepare(
        `INSERT INTO character_profiles (
          id, project_id, team_id, name, description, version, front_ref_id, side_ref_id, back_ref_id,
          reference_ids_json, style_reference_ids_json, approved_ref_versions_json, color_palette_json,
          appearance_attributes_json, clothing_equipment, proportions, distinctive_features,
          owner_id, approval_status, approved_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          version = excluded.version,
          front_ref_id = excluded.front_ref_id,
          side_ref_id = excluded.side_ref_id,
          back_ref_id = excluded.back_ref_id,
          reference_ids_json = excluded.reference_ids_json,
          style_reference_ids_json = excluded.style_reference_ids_json,
          approved_ref_versions_json = excluded.approved_ref_versions_json,
          color_palette_json = excluded.color_palette_json,
          appearance_attributes_json = excluded.appearance_attributes_json,
          clothing_equipment = excluded.clothing_equipment,
          proportions = excluded.proportions,
          distinctive_features = excluded.distinctive_features,
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          updated_at = excluded.updated_at`,
      )
      .run(
        char.id,
        char.projectId,
        char.teamId,
        char.name,
        char.description,
        char.version,
        char.frontRefId,
        char.sideRefId,
        char.backRefId,
        JSON.stringify(char.referenceIds),
        JSON.stringify(char.styleReferenceIds),
        JSON.stringify(char.approvedRefVersions),
        JSON.stringify(char.colorPalette),
        JSON.stringify(char.appearanceAttributes),
        char.clothingEquipment,
        char.proportions,
        char.distinctiveFeatures,
        char.ownerId,
        char.approvalStatus,
        char.approvedBy,
        char.createdAt,
        char.updatedAt,
      );
  }

  public getCharacterProfile(characterId: string): CharacterProfileRecord | null {
    const row = this.db.prepare('SELECT * FROM character_profiles WHERE id = ?').get(characterId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapCharacterProfileRow(row) : null;
  }

  public listCharacterProfiles(projectId: string): CharacterProfileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM character_profiles WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapCharacterProfileRow(row));
  }

  private mapCharacterProfileRow(row: Record<string, unknown>): CharacterProfileRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      name: String(row.name),
      description: String(row.description),
      version: Number(row.version ?? 1),
      frontRefId: row.front_ref_id ? String(row.front_ref_id) : null,
      sideRefId: row.side_ref_id ? String(row.side_ref_id) : null,
      backRefId: row.back_ref_id ? String(row.back_ref_id) : null,
      referenceIds: JSON.parse(String(row.reference_ids_json || '[]')) as string[],
      styleReferenceIds: JSON.parse(String(row.style_reference_ids_json || '[]')) as string[],
      approvedRefVersions: JSON.parse(String(row.approved_ref_versions_json || '{}')) as Record<string, number>,
      colorPalette: JSON.parse(String(row.color_palette_json || '[]')) as string[],
      appearanceAttributes: JSON.parse(String(row.appearance_attributes_json || '{}')) as Record<string, string>,
      clothingEquipment: String(row.clothing_equipment ?? ''),
      proportions: String(row.proportions ?? ''),
      distinctiveFeatures: String(row.distinctive_features ?? ''),
      ownerId: String(row.owner_id),
      approvalStatus: String(row.approval_status) as CharacterProfileRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertArtDirectionProfile(profile: ArtDirectionProfileRecord): void {
    this.db
      .prepare(
        `INSERT INTO art_direction_profiles (
          id, project_id, team_id, category, name, version, art_bible_version, reference_ids_json,
          technical_requirements_json, generation_requirements_json, processing_rules_json,
          validation_criteria_json, export_requirements_json, category_overrides_json,
          owner_id, approval_status, approved_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          version = excluded.version,
          art_bible_version = excluded.art_bible_version,
          reference_ids_json = excluded.reference_ids_json,
          technical_requirements_json = excluded.technical_requirements_json,
          generation_requirements_json = excluded.generation_requirements_json,
          processing_rules_json = excluded.processing_rules_json,
          validation_criteria_json = excluded.validation_criteria_json,
          export_requirements_json = excluded.export_requirements_json,
          category_overrides_json = excluded.category_overrides_json,
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          updated_at = excluded.updated_at`,
      )
      .run(
        profile.id,
        profile.projectId,
        profile.teamId,
        profile.category,
        profile.name,
        profile.version,
        profile.artBibleVersion,
        JSON.stringify(profile.referenceIds),
        JSON.stringify(profile.technicalRequirements),
        JSON.stringify(profile.generationRequirements),
        JSON.stringify(profile.processingRules),
        JSON.stringify(profile.validationCriteria),
        JSON.stringify(profile.exportRequirements),
        JSON.stringify(profile.categoryOverrides),
        profile.ownerId,
        profile.approvalStatus,
        profile.approvedBy,
        profile.createdAt,
        profile.updatedAt,
      );
  }

  public getArtDirectionProfile(profileId: string): ArtDirectionProfileRecord | null {
    const row = this.db.prepare('SELECT * FROM art_direction_profiles WHERE id = ?').get(profileId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapArtDirectionProfileRow(row) : null;
  }

  public listArtDirectionProfiles(projectId: string): ArtDirectionProfileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM art_direction_profiles WHERE project_id = ? ORDER BY category ASC, updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapArtDirectionProfileRow(row));
  }

  private mapArtDirectionProfileRow(row: Record<string, unknown>): ArtDirectionProfileRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      category: String(row.category) as ArtProductionCategory,
      name: String(row.name),
      version: Number(row.version ?? 1),
      artBibleVersion: Number(row.art_bible_version ?? 1),
      referenceIds: JSON.parse(String(row.reference_ids_json || '[]')) as string[],
      technicalRequirements: JSON.parse(String(row.technical_requirements_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      generationRequirements: JSON.parse(String(row.generation_requirements_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      processingRules: JSON.parse(String(row.processing_rules_json || '[]')) as string[],
      validationCriteria: JSON.parse(String(row.validation_criteria_json || '[]')) as string[],
      exportRequirements: JSON.parse(String(row.export_requirements_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      categoryOverrides: JSON.parse(String(row.category_overrides_json || '[]')) as ProfileOverrideRule[],
      ownerId: String(row.owner_id),
      approvalStatus: String(row.approval_status) as ArtDirectionProfileRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertAssetProductionRecipe(recipe: AssetProductionRecipeRecord): void {
    this.db
      .prepare(
        `INSERT INTO asset_production_recipes (
          id, project_id, team_id, name, asset_category, asset_type, version, art_bible_version,
          profile_id, supported_providers_json, required_capabilities_json, required_reference_roles_json,
          generation_settings_json, prompt_template, negative_prompt_template, processing_pipeline_json,
          validation_criteria_json, export_config_json, unity_import_settings_json,
          owner_id, approval_state, approved_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          asset_category = excluded.asset_category,
          asset_type = excluded.asset_type,
          version = excluded.version,
          art_bible_version = excluded.art_bible_version,
          profile_id = excluded.profile_id,
          supported_providers_json = excluded.supported_providers_json,
          required_capabilities_json = excluded.required_capabilities_json,
          required_reference_roles_json = excluded.required_reference_roles_json,
          generation_settings_json = excluded.generation_settings_json,
          prompt_template = excluded.prompt_template,
          negative_prompt_template = excluded.negative_prompt_template,
          processing_pipeline_json = excluded.processing_pipeline_json,
          validation_criteria_json = excluded.validation_criteria_json,
          export_config_json = excluded.export_config_json,
          unity_import_settings_json = excluded.unity_import_settings_json,
          approval_state = excluded.approval_state,
          approved_by = excluded.approved_by,
          updated_at = excluded.updated_at`,
      )
      .run(
        recipe.id,
        recipe.projectId,
        recipe.teamId,
        recipe.name,
        recipe.assetCategory,
        recipe.assetType,
        recipe.version,
        recipe.artBibleVersion,
        recipe.profileId,
        JSON.stringify(recipe.supportedProviders),
        JSON.stringify(recipe.requiredCapabilities),
        JSON.stringify(recipe.requiredReferenceRoles),
        JSON.stringify(recipe.generationSettings),
        recipe.promptTemplate,
        recipe.negativePromptTemplate,
        JSON.stringify(recipe.processingPipeline),
        JSON.stringify(recipe.validationCriteria),
        JSON.stringify(recipe.exportConfig),
        JSON.stringify(recipe.unityImportSettings),
        recipe.ownerId,
        recipe.approvalState,
        recipe.approvedBy,
        recipe.createdAt,
        recipe.updatedAt,
      );
  }

  public getAssetProductionRecipe(recipeId: string): AssetProductionRecipeRecord | null {
    const row = this.db.prepare('SELECT * FROM asset_production_recipes WHERE id = ?').get(recipeId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAssetProductionRecipeRow(row) : null;
  }

  public listAssetProductionRecipes(projectId: string): AssetProductionRecipeRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM asset_production_recipes WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapAssetProductionRecipeRow(row));
  }

  private mapAssetProductionRecipeRow(row: Record<string, unknown>): AssetProductionRecipeRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      name: String(row.name),
      assetCategory: String(row.asset_category) as ArtProductionCategory,
      assetType: String(row.asset_type),
      version: Number(row.version ?? 1),
      artBibleVersion: Number(row.art_bible_version ?? 1),
      profileId: row.profile_id ? String(row.profile_id) : null,
      supportedProviders: JSON.parse(String(row.supported_providers_json || '[]')) as string[],
      requiredCapabilities: JSON.parse(String(row.required_capabilities_json || '[]')) as string[],
      requiredReferenceRoles: JSON.parse(String(row.required_reference_roles_json || '[]')) as ReferenceRole[],
      generationSettings: JSON.parse(String(row.generation_settings_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      promptTemplate: String(row.prompt_template),
      negativePromptTemplate: row.negative_prompt_template ? String(row.negative_prompt_template) : null,
      processingPipeline: JSON.parse(String(row.processing_pipeline_json || '[]')) as string[],
      validationCriteria: JSON.parse(String(row.validation_criteria_json || '[]')) as string[],
      exportConfig: JSON.parse(String(row.export_config_json || '{}')) as Record<string, string | number | boolean>,
      unityImportSettings: JSON.parse(String(row.unity_import_settings_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      ownerId: String(row.owner_id),
      approvalState: String(row.approval_state) as AssetProductionRecipeRecord['approvalState'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertAssetProductionContract(contract: AssetProductionContractRecord): void {
    this.db
      .prepare(
        `INSERT INTO asset_production_contracts (
          id, project_id, team_id, user_id, agent_id, asset_id, asset_category, asset_type,
          art_bible_version, profile_id, profile_version, recipe_id, recipe_version, character_id,
          reference_ids_json, reference_hashes_json, target_provider_id, prompt, negative_prompt,
          compiled_package_json, technical_requirements_json, expected_outputs_json,
          processing_pipeline_json, validation_criteria_json, target_directories_json,
          estimated_cost_usd, cost_limit_usd, cost_estimate_status, approval_status,
          approved_by, approved_at, invalidation_reason, recovery_strategy, contract_hash,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          approved_at = excluded.approved_at,
          invalidation_reason = excluded.invalidation_reason,
          updated_at = excluded.updated_at`,
      )
      .run(
        contract.id,
        contract.projectId,
        contract.teamId,
        contract.userId,
        contract.agentId,
        contract.assetId,
        contract.assetCategory,
        contract.assetType,
        contract.artBibleVersion,
        contract.profileId,
        contract.profileVersion,
        contract.recipeId,
        contract.recipeVersion,
        contract.characterId,
        JSON.stringify(contract.referenceIds),
        JSON.stringify(contract.referenceHashes),
        contract.targetProviderId,
        contract.prompt,
        contract.negativePrompt,
        JSON.stringify(contract.compiledPackage),
        JSON.stringify(contract.technicalRequirements),
        JSON.stringify(contract.expectedOutputs),
        JSON.stringify(contract.processingPipeline),
        JSON.stringify(contract.validationCriteria),
        JSON.stringify(contract.targetDirectories),
        contract.estimatedCostUsd,
        contract.costLimitUsd,
        contract.costEstimateStatus,
        contract.approvalStatus,
        contract.approvedBy,
        contract.approvedAt,
        contract.invalidationReason,
        contract.recoveryStrategy,
        contract.contractHash,
        contract.createdAt,
        contract.updatedAt,
      );
  }

  public getAssetProductionContract(contractId: string): AssetProductionContractRecord | null {
    const row = this.db.prepare('SELECT * FROM asset_production_contracts WHERE id = ?').get(contractId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAssetProductionContractRow(row) : null;
  }

  public listAssetProductionContracts(projectId: string): AssetProductionContractRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM asset_production_contracts WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapAssetProductionContractRow(row));
  }

  private mapAssetProductionContractRow(row: Record<string, unknown>): AssetProductionContractRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      userId: String(row.user_id),
      agentId: row.agent_id ? String(row.agent_id) : null,
      assetId: String(row.asset_id),
      assetCategory: String(row.asset_category) as ArtProductionCategory,
      assetType: String(row.asset_type),
      artBibleVersion: Number(row.art_bible_version),
      profileId: String(row.profile_id),
      profileVersion: Number(row.profile_version),
      recipeId: row.recipe_id ? String(row.recipe_id) : null,
      recipeVersion: row.recipe_version !== null && row.recipe_version !== undefined ? Number(row.recipe_version) : null,
      characterId: row.character_id ? String(row.character_id) : null,
      referenceIds: JSON.parse(String(row.reference_ids_json || '[]')) as string[],
      referenceHashes: JSON.parse(String(row.reference_hashes_json || '{}')) as Record<string, string>,
      targetProviderId: String(row.target_provider_id),
      prompt: String(row.prompt),
      negativePrompt: row.negative_prompt ? String(row.negative_prompt) : null,
      compiledPackage: JSON.parse(String(row.compiled_package_json)) as CompiledArtDirectionPackage,
      technicalRequirements: JSON.parse(String(row.technical_requirements_json || '{}')) as Record<
        string,
        string | number | boolean
      >,
      expectedOutputs: JSON.parse(String(row.expected_outputs_json || '[]')) as string[],
      processingPipeline: JSON.parse(String(row.processing_pipeline_json || '[]')) as string[],
      validationCriteria: JSON.parse(String(row.validation_criteria_json || '[]')) as string[],
      targetDirectories: JSON.parse(String(row.target_directories_json || '[]')) as string[],
      estimatedCostUsd:
        row.estimated_cost_usd !== null && row.estimated_cost_usd !== undefined ? Number(row.estimated_cost_usd) : null,
      costLimitUsd:
        row.cost_limit_usd !== null && row.cost_limit_usd !== undefined ? Number(row.cost_limit_usd) : null,
      costEstimateStatus: String(row.cost_estimate_status) as AssetProductionContractRecord['costEstimateStatus'],
      approvalStatus: String(row.approval_status) as AssetProductionContractRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      invalidationReason: row.invalidation_reason ? String(row.invalidation_reason) : null,
      recoveryStrategy: String(row.recovery_strategy ?? 'preserve_previous_revisions'),
      contractHash: String(row.contract_hash),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public insertArtDirectionImpactReport(report: ArtDirectionImpactReportRecord): void {
    this.db
      .prepare(
        `INSERT INTO art_direction_impact_reports (
          id, project_id, from_art_bible_version, to_art_bible_version,
          affected_profile_ids_json, affected_recipe_ids_json, affected_contract_ids_json,
          invalidated_contract_ids_json, summary, migration_plan_json, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        report.id,
        report.projectId,
        report.fromArtBibleVersion,
        report.toArtBibleVersion,
        JSON.stringify(report.affectedProfileIds),
        JSON.stringify(report.affectedRecipeIds),
        JSON.stringify(report.affectedContractIds),
        JSON.stringify(report.invalidatedContractIds),
        report.summary,
        JSON.stringify(report.migrationPlan),
        report.createdBy,
        report.createdAt,
      );
  }

  public listArtDirectionImpactReports(projectId: string): ArtDirectionImpactReportRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM art_direction_impact_reports WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      fromArtBibleVersion:
        row.from_art_bible_version !== null && row.from_art_bible_version !== undefined
          ? Number(row.from_art_bible_version)
          : null,
      toArtBibleVersion: Number(row.to_art_bible_version),
      affectedProfileIds: JSON.parse(String(row.affected_profile_ids_json || '[]')) as string[],
      affectedRecipeIds: JSON.parse(String(row.affected_recipe_ids_json || '[]')) as string[],
      affectedContractIds: JSON.parse(String(row.affected_contract_ids_json || '[]')) as string[],
      invalidatedContractIds: JSON.parse(String(row.invalidated_contract_ids_json || '[]')) as string[],
      summary: String(row.summary),
      migrationPlan: JSON.parse(String(row.migration_plan_json || '[]')) as string[],
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    }));
  }

  // --- Global Phase 4: Animation Art Studio, Validator, Lineage & Unity 2D Import CRUD ---

  public upsertAnimationProject(record: AnimationProjectRecord): void {
    this.db
      .prepare(
        `INSERT INTO animation_projects (
          id, project_id, team_id, name, description, unity_target_dir,
          default_art_bible_version, default_profile_id, owner_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          unity_target_dir = excluded.unity_target_dir,
          default_art_bible_version = excluded.default_art_bible_version,
          default_profile_id = excluded.default_profile_id,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.projectId,
        record.teamId,
        record.name,
        record.description,
        record.unityTargetDir,
        record.defaultArtBibleVersion,
        record.defaultProfileId,
        record.ownerId,
        record.createdAt,
        record.updatedAt,
      );
  }

  public getAnimationProject(id: string): AnimationProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM animation_projects WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAnimationProjectRow(row) : null;
  }

  public listAnimationProjects(projectId: string): AnimationProjectRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM animation_projects WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAnimationProjectRow(r));
  }

  private mapAnimationProjectRow(row: Record<string, unknown>): AnimationProjectRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      name: String(row.name),
      description: String(row.description ?? ''),
      unityTargetDir: String(row.unity_target_dir ?? 'Assets/Art/Animations'),
      defaultArtBibleVersion:
        row.default_art_bible_version !== null && row.default_art_bible_version !== undefined
          ? Number(row.default_art_bible_version)
          : null,
      defaultProfileId: row.default_profile_id ? String(row.default_profile_id) : null,
      ownerId: String(row.owner_id),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertAnimationTask(task: AnimationTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO animation_tasks (
          id, project_id, animation_project_id, team_id, user_id, agent_id, asset_id, title,
          animation_type, preset_name, contract_id, art_bible_version, profile_id, profile_version,
          recipe_id, recipe_version, character_id, reference_ids_json, reference_hashes_json,
          target_provider_id, model_id, frame_count, fps, width_px, height_px, loop_enabled,
          seed, status, block_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          block_reason = excluded.block_reason,
          updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.projectId,
        task.animationProjectId,
        task.teamId,
        task.userId,
        task.agentId,
        task.assetId,
        task.title,
        task.animationType,
        task.presetName,
        task.contractId,
        task.artBibleVersion,
        task.profileId,
        task.profileVersion,
        task.recipeId,
        task.recipeVersion,
        task.characterId,
        JSON.stringify(task.referenceIds),
        JSON.stringify(task.referenceHashes),
        task.targetProviderId,
        task.modelId,
        task.frameCount,
        task.fps,
        task.widthPx,
        task.heightPx,
        task.loopEnabled ? 1 : 0,
        task.seed,
        task.status,
        task.blockReason,
        task.createdAt,
        task.updatedAt,
      );
  }

  public getAnimationTask(id: string): AnimationTaskRecord | null {
    const row = this.db.prepare('SELECT * FROM animation_tasks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAnimationTaskRow(row) : null;
  }

  public listAnimationTasks(projectId: string): AnimationTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM animation_tasks WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAnimationTaskRow(r));
  }

  private mapAnimationTaskRow(row: Record<string, unknown>): AnimationTaskRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationProjectId: String(row.animation_project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      userId: String(row.user_id),
      agentId: row.agent_id ? String(row.agent_id) : null,
      assetId: String(row.asset_id),
      title: String(row.title),
      animationType: String(row.animation_type) as AnimationType,
      presetName: String(row.preset_name) as AnimationPresetName,
      contractId: String(row.contract_id),
      artBibleVersion: Number(row.art_bible_version),
      profileId: String(row.profile_id),
      profileVersion: Number(row.profile_version),
      recipeId: row.recipe_id ? String(row.recipe_id) : null,
      recipeVersion:
        row.recipe_version !== null && row.recipe_version !== undefined ? Number(row.recipe_version) : null,
      characterId: row.character_id ? String(row.character_id) : null,
      referenceIds: JSON.parse(String(row.reference_ids_json || '[]')) as string[],
      referenceHashes: JSON.parse(String(row.reference_hashes_json || '{}')) as Record<string, string>,
      targetProviderId: String(row.target_provider_id),
      modelId: String(row.model_id),
      frameCount: Number(row.frame_count),
      fps: Number(row.fps),
      widthPx: Number(row.width_px),
      heightPx: Number(row.height_px),
      loopEnabled: Number(row.loop_enabled) === 1,
      seed: row.seed !== null && row.seed !== undefined ? Number(row.seed) : null,
      status: String(row.status) as AnimationJobStatus,
      blockReason: row.block_reason ? String(row.block_reason) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertAnimationGenerationJob(job: AnimationGenerationJobRecord): void {
    this.db
      .prepare(
        `INSERT INTO animation_generation_jobs (
          id, animation_task_id, project_id, team_id, user_id, agent_id, provider_id, model_id,
          model_version, idempotency_key, request_params_json, input_reference_hashes_json,
          estimated_cost_usd, actual_cost_usd, cost_limit_usd, cost_estimate_status, status,
          approval_status, approved_by, approved_at, provider_request_id, result_references_json,
          output_hashes_json, error_details, retry_history_json, cancellation_state,
          is_test_fixture, provenance_source, submitted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          actual_cost_usd = excluded.actual_cost_usd,
          status = excluded.status,
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          approved_at = excluded.approved_at,
          provider_request_id = excluded.provider_request_id,
          result_references_json = excluded.result_references_json,
          output_hashes_json = excluded.output_hashes_json,
          error_details = excluded.error_details,
          retry_history_json = excluded.retry_history_json,
          cancellation_state = excluded.cancellation_state,
          provenance_source = excluded.provenance_source,
          submitted_at = excluded.submitted_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        job.id,
        job.animationTaskId,
        job.projectId,
        job.teamId,
        job.userId,
        job.agentId,
        job.providerId,
        job.modelId,
        job.modelVersion,
        job.idempotencyKey,
        JSON.stringify(job.requestParams),
        JSON.stringify(job.inputReferenceHashes),
        job.estimatedCostUsd,
        job.actualCostUsd,
        job.costLimitUsd,
        job.costEstimateStatus,
        job.status,
        job.approvalStatus,
        job.approvedBy,
        job.approvedAt,
        job.providerRequestId,
        JSON.stringify(job.resultReferences),
        JSON.stringify(job.outputHashes),
        job.errorDetails,
        JSON.stringify(job.retryHistory),
        job.cancellationState,
        job.isTestFixture ? 1 : 0,
        job.provenanceSource,
        job.submittedAt,
        job.createdAt,
        job.updatedAt,
      );
  }

  public getAnimationGenerationJob(id: string): AnimationGenerationJobRecord | null {
    const row = this.db.prepare('SELECT * FROM animation_generation_jobs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAnimationJobRow(row) : null;
  }

  public getAnimationJobByIdempotencyKey(key: string): AnimationGenerationJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM animation_generation_jobs WHERE idempotency_key = ?')
      .get(key) as Record<string, unknown> | undefined;
    return row ? this.mapAnimationJobRow(row) : null;
  }

  public listAnimationGenerationJobs(projectId: string): AnimationGenerationJobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM animation_generation_jobs WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAnimationJobRow(r));
  }

  private mapAnimationJobRow(row: Record<string, unknown>): AnimationGenerationJobRecord {
    return {
      id: String(row.id),
      animationTaskId: String(row.animation_task_id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      userId: String(row.user_id),
      agentId: row.agent_id ? String(row.agent_id) : null,
      providerId: String(row.provider_id),
      modelId: String(row.model_id),
      modelVersion: String(row.model_version),
      idempotencyKey: String(row.idempotency_key),
      requestParams: JSON.parse(String(row.request_params_json || '{}')) as Record<string, unknown>,
      inputReferenceHashes: JSON.parse(String(row.input_reference_hashes_json || '{}')) as Record<string, string>,
      estimatedCostUsd:
        row.estimated_cost_usd !== null && row.estimated_cost_usd !== undefined
          ? Number(row.estimated_cost_usd)
          : null,
      actualCostUsd:
        row.actual_cost_usd !== null && row.actual_cost_usd !== undefined ? Number(row.actual_cost_usd) : null,
      costLimitUsd:
        row.cost_limit_usd !== null && row.cost_limit_usd !== undefined ? Number(row.cost_limit_usd) : null,
      costEstimateStatus: String(row.cost_estimate_status) as AnimationGenerationJobRecord['costEstimateStatus'],
      status: String(row.status) as AnimationJobStatus,
      approvalStatus: String(row.approval_status) as AnimationGenerationJobRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      providerRequestId: row.provider_request_id ? String(row.provider_request_id) : null,
      resultReferences: JSON.parse(String(row.result_references_json || '[]')) as string[],
      outputHashes: JSON.parse(String(row.output_hashes_json || '{}')) as Record<string, string>,
      errorDetails: row.error_details ? String(row.error_details) : null,
      retryHistory: JSON.parse(String(row.retry_history_json || '[]')) as Array<{
        attempt: number;
        timestamp: string;
        reason: string;
      }>,
      cancellationState: String(row.cancellation_state) as AnimationGenerationJobRecord['cancellationState'],
      isTestFixture: Number(row.is_test_fixture) === 1,
      provenanceSource: String(row.provenance_source) as ProvenanceSourceKind,
      submittedAt: row.submitted_at ? String(row.submitted_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertAnimationAssetVersion(version: AnimationAssetVersionRecord): void {
    this.db
      .prepare(
        `INSERT INTO animation_asset_versions (
          id, animation_task_id, generation_job_id, project_id, team_id, asset_id, revision_number,
          parent_version_id, art_bible_version, profile_id, profile_version, recipe_id, recipe_version,
          contract_id, provider_id, model_id, raw_output_dir, processed_output_dir, raw_files_json,
          frames_json, spritesheet_path, spritesheet_sha256, metadata_path, metadata_sha256,
          width_px, height_px, frame_count, fps, loop_enabled, pivot_x, pivot_y,
          review_status, reviewed_by, review_note, reviewed_at, is_test_fixture, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          review_status = excluded.review_status,
          reviewed_by = excluded.reviewed_by,
          review_note = excluded.review_note,
          reviewed_at = excluded.reviewed_at`,
      )
      .run(
        version.id,
        version.animationTaskId,
        version.generationJobId,
        version.projectId,
        version.teamId,
        version.assetId,
        version.revisionNumber,
        version.parentVersionId,
        version.artBibleVersion,
        version.profileId,
        version.profileVersion,
        version.recipeId,
        version.recipeVersion,
        version.contractId,
        version.providerId,
        version.modelId,
        version.rawOutputDir,
        version.processedOutputDir,
        JSON.stringify(version.rawFiles),
        JSON.stringify(version.frames),
        version.spritesheetPath,
        version.spritesheetSha256,
        version.metadataPath,
        version.metadataSha256,
        version.widthPx,
        version.heightPx,
        version.frameCount,
        version.fps,
        version.loopEnabled ? 1 : 0,
        version.pivotX,
        version.pivotY,
        version.reviewStatus,
        version.reviewedBy,
        version.reviewNote,
        version.reviewedAt,
        version.isTestFixture ? 1 : 0,
        version.createdBy,
        version.createdAt,
      );
  }

  public getAnimationAssetVersion(id: string): AnimationAssetVersionRecord | null {
    const row = this.db.prepare('SELECT * FROM animation_asset_versions WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAnimationAssetVersionRow(row) : null;
  }

  public listAnimationAssetVersions(projectId: string): AnimationAssetVersionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM animation_asset_versions WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAnimationAssetVersionRow(r));
  }

  public listVersionsForAnimationTask(animationTaskId: string): AnimationAssetVersionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM animation_asset_versions WHERE animation_task_id = ? ORDER BY revision_number ASC')
      .all(animationTaskId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAnimationAssetVersionRow(r));
  }

  private mapAnimationAssetVersionRow(row: Record<string, unknown>): AnimationAssetVersionRecord {
    return {
      id: String(row.id),
      animationTaskId: String(row.animation_task_id),
      generationJobId: String(row.generation_job_id),
      projectId: String(row.project_id),
      teamId: row.team_id ? String(row.team_id) : null,
      assetId: String(row.asset_id),
      revisionNumber: Number(row.revision_number),
      parentVersionId: row.parent_version_id ? String(row.parent_version_id) : null,
      artBibleVersion: Number(row.art_bible_version),
      profileId: String(row.profile_id),
      profileVersion: Number(row.profile_version),
      recipeId: row.recipe_id ? String(row.recipe_id) : null,
      recipeVersion:
        row.recipe_version !== null && row.recipe_version !== undefined ? Number(row.recipe_version) : null,
      contractId: String(row.contract_id),
      providerId: String(row.provider_id),
      modelId: String(row.model_id),
      rawOutputDir: String(row.raw_output_dir),
      processedOutputDir: String(row.processed_output_dir),
      rawFiles: JSON.parse(String(row.raw_files_json || '[]')) as AnimationAssetVersionRecord['rawFiles'],
      frames: JSON.parse(String(row.frames_json || '[]')) as AnimationFrameRecord[],
      spritesheetPath: row.spritesheet_path ? String(row.spritesheet_path) : null,
      spritesheetSha256: row.spritesheet_sha256 ? String(row.spritesheet_sha256) : null,
      metadataPath: row.metadata_path ? String(row.metadata_path) : null,
      metadataSha256: row.metadata_sha256 ? String(row.metadata_sha256) : null,
      widthPx: Number(row.width_px),
      heightPx: Number(row.height_px),
      frameCount: Number(row.frame_count),
      fps: Number(row.fps),
      loopEnabled: Number(row.loop_enabled) === 1,
      pivotX: Number(row.pivot_x),
      pivotY: Number(row.pivot_y),
      reviewStatus: String(row.review_status) as AnimationAssetVersionRecord['reviewStatus'],
      reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
      reviewNote: row.review_note ? String(row.review_note) : null,
      reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
      isTestFixture: Number(row.is_test_fixture) === 1,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    };
  }

  public insertAssetProcessingOperation(op: AssetProcessingOperationRecord): void {
    this.db
      .prepare(
        `INSERT INTO asset_processing_operations (
          id, project_id, animation_task_id, asset_version_id, operation_type, tool_name,
          tool_version, input_hashes_json, parameters_json, output_hashes_json, output_files_json,
          status, error_message, replayed_from_operation_id, executed_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        op.id,
        op.projectId,
        op.animationTaskId,
        op.assetVersionId,
        op.operationType,
        op.toolName,
        op.toolVersion,
        JSON.stringify(op.inputHashes),
        JSON.stringify(op.parameters),
        JSON.stringify(op.outputHashes),
        JSON.stringify(op.outputFiles),
        op.status,
        op.errorMessage,
        op.replayedFromOperationId,
        op.executedBy,
        op.createdAt,
      );
  }

  public listAssetProcessingOperations(projectId: string, assetVersionId?: string): AssetProcessingOperationRecord[] {
    const rows = (
      assetVersionId
        ? this.db
            .prepare(
              'SELECT * FROM asset_processing_operations WHERE project_id = ? AND asset_version_id = ? ORDER BY created_at ASC',
            )
            .all(projectId, assetVersionId)
        : this.db
            .prepare('SELECT * FROM asset_processing_operations WHERE project_id = ? ORDER BY created_at DESC')
            .all(projectId)
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      operationType: String(row.operation_type),
      toolName: String(row.tool_name),
      toolVersion: String(row.tool_version),
      inputHashes: JSON.parse(String(row.input_hashes_json || '{}')) as Record<string, string>,
      parameters: JSON.parse(String(row.parameters_json || '{}')) as Record<string, unknown>,
      outputHashes: JSON.parse(String(row.output_hashes_json || '{}')) as Record<string, string>,
      outputFiles: JSON.parse(String(row.output_files_json || '[]')) as string[],
      status: String(row.status) as 'completed' | 'failed',
      errorMessage: row.error_message ? String(row.error_message) : null,
      replayedFromOperationId: row.replayed_from_operation_id ? String(row.replayed_from_operation_id) : null,
      executedBy: String(row.executed_by),
      createdAt: String(row.created_at),
    }));
  }

  public insertVisualConsistencyRun(run: VisualConsistencyRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO visual_consistency_runs (
          id, project_id, animation_task_id, asset_version_id, art_bible_version, profile_id,
          validator_version, overall_status, can_approve, requires_human_review,
          blocking_reasons_json, summary, executed_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.projectId,
        run.animationTaskId,
        run.assetVersionId,
        run.artBibleVersion,
        run.profileId,
        run.validatorVersion,
        run.overallStatus,
        run.canApprove ? 1 : 0,
        run.requiresHumanReview ? 1 : 0,
        JSON.stringify(run.blockingReasons),
        run.summary,
        run.executedBy,
        run.createdAt,
      );

    const insertResult = this.db.prepare(
      `INSERT INTO visual_consistency_results (
        id, run_id, criterion_id, category, expected_rule_or_ref, actual_measurement,
        status, severity, confidence, supporting_evidence, validator_version, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const r of run.results) {
      insertResult.run(
        r.id,
        run.id,
        r.criterionId,
        r.category,
        r.expectedRuleOrRef,
        r.actualMeasurement,
        r.status,
        r.severity,
        r.confidence,
        r.supportingEvidence,
        r.validatorVersion,
        r.createdAt,
      );
    }
  }

  public listVisualConsistencyRuns(projectId: string, assetVersionId?: string): VisualConsistencyRunRecord[] {
    const runRows = (
      assetVersionId
        ? this.db
            .prepare(
              'SELECT * FROM visual_consistency_runs WHERE project_id = ? AND asset_version_id = ? ORDER BY created_at DESC',
            )
            .all(projectId, assetVersionId)
        : this.db
            .prepare('SELECT * FROM visual_consistency_runs WHERE project_id = ? ORDER BY created_at DESC')
            .all(projectId)
    ) as Array<Record<string, unknown>>;

    const resultStmt = this.db.prepare(
      'SELECT * FROM visual_consistency_results WHERE run_id = ? ORDER BY category ASC, criterion_id ASC',
    );

    return runRows.map((row) => {
      const runId = String(row.id);
      const resRows = resultStmt.all(runId) as Array<Record<string, unknown>>;
      const results: VisualConsistencyResultRecord[] = resRows.map((rr) => ({
        id: String(rr.id),
        runId: String(rr.run_id),
        criterionId: String(rr.criterion_id),
        category: String(rr.category) as 'technical' | 'visual' | 'animation',
        expectedRuleOrRef: String(rr.expected_rule_or_ref),
        actualMeasurement: String(rr.actual_measurement),
        status: String(rr.status) as VisualConsistencyCheckStatus,
        severity: String(rr.severity) as 'critical' | 'major' | 'minor' | 'info',
        confidence: rr.confidence !== null && rr.confidence !== undefined ? Number(rr.confidence) : null,
        supportingEvidence: String(rr.supporting_evidence),
        validatorVersion: String(rr.validator_version),
        createdAt: String(rr.created_at),
      }));

      return {
        id: runId,
        projectId: String(row.project_id),
        animationTaskId: row.animation_task_id ? String(row.animation_task_id) : null,
        assetVersionId: String(row.asset_version_id),
        artBibleVersion: Number(row.art_bible_version),
        profileId: String(row.profile_id),
        validatorVersion: String(row.validator_version),
        overallStatus: String(row.overall_status) as VisualConsistencyRunRecord['overallStatus'],
        canApprove: Number(row.can_approve) === 1,
        requiresHumanReview: Number(row.requires_human_review) === 1,
        blockingReasons: JSON.parse(String(row.blocking_reasons_json || '[]')) as string[],
        summary: String(row.summary),
        results,
        executedBy: String(row.executed_by),
        createdAt: String(row.created_at),
      };
    });
  }

  public upsertUnityAssetImport(record: UnityAssetImportRecord): void {
    this.db
      .prepare(
        `INSERT INTO unity_asset_imports (
          id, project_id, animation_task_id, asset_version_id, target_engine, destination_dir,
          proposed_files_json, overwritten_files_json, unity_import_config_json, approval_status,
          approved_by, approved_at, recovery_task_id, git_checkpoint_ref, git_commit_hash,
          post_import_validation_json, imported_files_json, error_message, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          overwritten_files_json = excluded.overwritten_files_json,
          approval_status = excluded.approval_status,
          approved_by = excluded.approved_by,
          approved_at = excluded.approved_at,
          recovery_task_id = excluded.recovery_task_id,
          git_checkpoint_ref = excluded.git_checkpoint_ref,
          git_commit_hash = excluded.git_commit_hash,
          post_import_validation_json = excluded.post_import_validation_json,
          imported_files_json = excluded.imported_files_json,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.projectId,
        record.animationTaskId,
        record.assetVersionId,
        record.targetEngine,
        record.destinationDir,
        JSON.stringify(record.proposedFiles),
        JSON.stringify(record.overwrittenFiles),
        JSON.stringify(record.unityImportConfig),
        record.approvalStatus,
        record.approvedBy,
        record.approvedAt,
        record.recoveryTaskId,
        record.gitCheckpointRef,
        record.gitCommitHash,
        record.postImportValidation ? JSON.stringify(record.postImportValidation) : null,
        JSON.stringify(record.importedFiles),
        record.errorMessage,
        record.createdBy,
        record.createdAt,
        record.updatedAt,
      );
  }

  public getUnityAssetImport(id: string): UnityAssetImportRecord | null {
    const row = this.db.prepare('SELECT * FROM unity_asset_imports WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUnityAssetImportRow(row) : null;
  }

  public listUnityAssetImports(projectId: string, assetVersionId?: string): UnityAssetImportRecord[] {
    const rows = (
      assetVersionId
        ? this.db
            .prepare(
              'SELECT * FROM unity_asset_imports WHERE project_id = ? AND asset_version_id = ? ORDER BY created_at DESC',
            )
            .all(projectId, assetVersionId)
        : this.db
            .prepare('SELECT * FROM unity_asset_imports WHERE project_id = ? ORDER BY created_at DESC')
            .all(projectId)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapUnityAssetImportRow(r));
  }

  private mapUnityAssetImportRow(row: Record<string, unknown>): UnityAssetImportRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      targetEngine: 'unity',
      destinationDir: String(row.destination_dir),
      proposedFiles: JSON.parse(String(row.proposed_files_json || '[]')) as UnityAssetImportRecord['proposedFiles'],
      overwrittenFiles: JSON.parse(String(row.overwritten_files_json || '[]')) as string[],
      unityImportConfig: JSON.parse(String(row.unity_import_config_json || '{}')) as UnityImportConfig,
      approvalStatus: String(row.approval_status) as UnityAssetImportRecord['approvalStatus'],
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      recoveryTaskId: row.recovery_task_id ? String(row.recovery_task_id) : null,
      gitCheckpointRef: row.git_checkpoint_ref ? String(row.git_checkpoint_ref) : null,
      gitCommitHash: row.git_commit_hash ? String(row.git_commit_hash) : null,
      postImportValidation: row.post_import_validation_json
        ? (JSON.parse(String(row.post_import_validation_json)) as UnityAssetImportRecord['postImportValidation'])
        : null,
      importedFiles: JSON.parse(String(row.imported_files_json || '[]')) as UnityAssetImportRecord['importedFiles'],
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public getOrCreateAnimationCostBudget(projectId: string): AnimationCostBudgetRecord {
    const row = this.db.prepare('SELECT * FROM animation_cost_budgets WHERE project_id = ?').get(projectId) as
      | Record<string, unknown>
      | undefined;
    if (row) {
      return {
        projectId: String(row.project_id),
        perJobLimitUsd: Number(row.per_job_limit_usd),
        projectBudgetLimitUsd: Number(row.project_budget_limit_usd),
        userQuotaLimitUsd:
          row.user_quota_limit_usd !== null && row.user_quota_limit_usd !== undefined
            ? Number(row.user_quota_limit_usd)
            : null,
        warningThresholdPct: Number(row.warning_threshold_pct),
        totalEstimatedUsd: Number(row.total_estimated_usd),
        totalActualUsd: Number(row.total_actual_usd),
        updatedBy: String(row.updated_by),
        updatedAt: String(row.updated_at),
      };
    }

    const now = new Date().toISOString();
    const defaults: AnimationCostBudgetRecord = {
      projectId,
      perJobLimitUsd: 1.0,
      projectBudgetLimitUsd: 25.0,
      userQuotaLimitUsd: null,
      warningThresholdPct: 80,
      totalEstimatedUsd: 0,
      totalActualUsd: 0,
      updatedBy: 'system',
      updatedAt: now,
    };
    this.upsertAnimationCostBudget(defaults);
    return defaults;
  }

  public upsertAnimationCostBudget(budget: AnimationCostBudgetRecord): void {
    this.db
      .prepare(
        `INSERT INTO animation_cost_budgets (
          project_id, per_job_limit_usd, project_budget_limit_usd, user_quota_limit_usd,
          warning_threshold_pct, total_estimated_usd, total_actual_usd, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          per_job_limit_usd = excluded.per_job_limit_usd,
          project_budget_limit_usd = excluded.project_budget_limit_usd,
          user_quota_limit_usd = excluded.user_quota_limit_usd,
          warning_threshold_pct = excluded.warning_threshold_pct,
          total_estimated_usd = excluded.total_estimated_usd,
          total_actual_usd = excluded.total_actual_usd,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at`,
      )
      .run(
        budget.projectId,
        budget.perJobLimitUsd,
        budget.projectBudgetLimitUsd,
        budget.userQuotaLimitUsd,
        budget.warningThresholdPct,
        budget.totalEstimatedUsd,
        budget.totalActualUsd,
        budget.updatedBy,
        budget.updatedAt,
      );
  }

  // --- Global Phase 5: 2D Skeletal Animation Persistence ---

  public upsertSkeletal2DRig(rig: Skeletal2DRigRecord): void {
    this.db
      .prepare(
        `INSERT INTO skeletal_2d_rigs (
          id, project_id, animation_task_id, asset_version_id, asset_id, rig_version,
          data_classification, visual_asset_source, coordinate_space, pixels_per_unit,
          target_unity_package, layers_json, bones_json, joints_json, rig_metadata_json,
          created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          rig_version = excluded.rig_version,
          layers_json = excluded.layers_json,
          bones_json = excluded.bones_json,
          joints_json = excluded.joints_json,
          rig_metadata_json = excluded.rig_metadata_json`,
      )
      .run(
        rig.id,
        rig.projectId,
        rig.animationTaskId,
        rig.assetVersionId,
        rig.assetId,
        rig.rigVersion,
        rig.dataClassification,
        rig.visualAssetSource,
        rig.coordinateSpace,
        rig.pixelsPerUnit,
        rig.targetUnityPackage,
        JSON.stringify(rig.layers),
        JSON.stringify(rig.bones),
        JSON.stringify(rig.joints),
        JSON.stringify(rig.rigMetadata),
        rig.createdBy,
        rig.createdAt,
      );
  }

  public getSkeletal2DRigByVersion(assetVersionId: string): Skeletal2DRigRecord | null {
    const row = this.db
      .prepare('SELECT * FROM skeletal_2d_rigs WHERE asset_version_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(assetVersionId) as Record<string, unknown> | undefined;
    return row ? this.mapSkeletal2DRigRow(row) : null;
  }

  public listSkeletal2DRigs(projectId: string): Skeletal2DRigRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skeletal_2d_rigs WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSkeletal2DRigRow(r));
  }

  private mapSkeletal2DRigRow(row: Record<string, unknown>): Skeletal2DRigRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      assetId: String(row.asset_id),
      rigVersion: Number(row.rig_version),
      dataClassification: String(row.data_classification) as 'structured_skeletal_rig',
      visualAssetSource: String(row.visual_asset_source) as SkeletalVisualAssetSource,
      coordinateSpace: String(row.coordinate_space) as 'unity_2d_xy_ccw_deg',
      pixelsPerUnit: Number(row.pixels_per_unit),
      targetUnityPackage: String(row.target_unity_package),
      layers: JSON.parse(String(row.layers_json || '[]')) as SkeletalCharacterLayer[],
      bones: JSON.parse(String(row.bones_json || '[]')) as SkeletalBone[],
      joints: JSON.parse(String(row.joints_json || '[]')) as SkeletalJointConstraint[],
      rigMetadata: JSON.parse(String(row.rig_metadata_json || '{}')) as SkeletalRigMetadata,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    };
  }

  public upsertSkeletal2DClip(clip: Skeletal2DClipRecord): void {
    this.db
      .prepare(
        `INSERT INTO skeletal_2d_clips (
          id, project_id, animation_task_id, asset_version_id, rig_id, clip_name, preset_name,
          fps, duration_sec, loop_enabled, motion_params_json, keyframes_json,
          pose_references_json, revision_note, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          fps = excluded.fps,
          duration_sec = excluded.duration_sec,
          loop_enabled = excluded.loop_enabled,
          motion_params_json = excluded.motion_params_json,
          keyframes_json = excluded.keyframes_json,
          pose_references_json = excluded.pose_references_json,
          revision_note = excluded.revision_note`,
      )
      .run(
        clip.id,
        clip.projectId,
        clip.animationTaskId,
        clip.assetVersionId,
        clip.rigId,
        clip.clipName,
        clip.presetName,
        clip.fps,
        clip.durationSec,
        clip.loopEnabled ? 1 : 0,
        JSON.stringify(clip.motionParams),
        JSON.stringify(clip.keyframes),
        JSON.stringify(clip.poseReferences),
        clip.revisionNote,
        clip.createdBy,
        clip.createdAt,
      );
  }

  public getSkeletal2DClipByVersion(assetVersionId: string): Skeletal2DClipRecord | null {
    const row = this.db
      .prepare('SELECT * FROM skeletal_2d_clips WHERE asset_version_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(assetVersionId) as Record<string, unknown> | undefined;
    return row ? this.mapSkeletal2DClipRow(row) : null;
  }

  public listSkeletal2DClips(projectId: string): Skeletal2DClipRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skeletal_2d_clips WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSkeletal2DClipRow(r));
  }

  private mapSkeletal2DClipRow(row: Record<string, unknown>): Skeletal2DClipRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      rigId: String(row.rig_id),
      clipName: String(row.clip_name),
      presetName: String(row.preset_name) as AnimationPresetName,
      fps: Number(row.fps),
      durationSec: Number(row.duration_sec),
      loopEnabled: Number(row.loop_enabled) === 1,
      motionParams: JSON.parse(String(row.motion_params_json || '{}')) as SkeletalMotionParams,
      keyframes: JSON.parse(String(row.keyframes_json || '[]')) as SkeletalKeyframe[],
      poseReferences: JSON.parse(String(row.pose_references_json || '[]')) as string[],
      revisionNote: row.revision_note ? String(row.revision_note) : null,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    };
  }

  // --- Global Phase 6: 3D Character Animation Persistence ---

  public upsertCharacter3DSkeleton(skeleton: Character3DSkeletonRecord): void {
    this.db
      .prepare(
        `INSERT INTO character_3d_skeletons (
          id, project_id, animation_task_id, asset_version_id, asset_id, skeleton_version,
          data_classification, motion_source, rig_type, coordinate_space, export_format,
          native_fbx_fabricated, bones_json, humanoid_bone_map_json, skeleton_metadata_json,
          created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          skeleton_version = excluded.skeleton_version,
          rig_type = excluded.rig_type,
          bones_json = excluded.bones_json,
          humanoid_bone_map_json = excluded.humanoid_bone_map_json,
          skeleton_metadata_json = excluded.skeleton_metadata_json`,
      )
      .run(
        skeleton.id,
        skeleton.projectId,
        skeleton.animationTaskId,
        skeleton.assetVersionId,
        skeleton.assetId,
        skeleton.skeletonVersion,
        skeleton.dataClassification,
        skeleton.motionSource,
        skeleton.rigType,
        skeleton.coordinateSpace,
        skeleton.exportFormat,
        skeleton.nativeFbxFabricated ? 1 : 0,
        JSON.stringify(skeleton.bones),
        JSON.stringify(skeleton.humanoidBoneMap),
        JSON.stringify(skeleton.skeletonMetadata),
        skeleton.createdBy,
        skeleton.createdAt,
      );
  }

  public getCharacter3DSkeletonByVersion(assetVersionId: string): Character3DSkeletonRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM character_3d_skeletons WHERE asset_version_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(assetVersionId) as Record<string, unknown> | undefined;
    return row ? this.mapCharacter3DSkeletonRow(row) : null;
  }

  public listCharacter3DSkeletons(projectId: string): Character3DSkeletonRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM character_3d_skeletons WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCharacter3DSkeletonRow(r));
  }

  private mapCharacter3DSkeletonRow(row: Record<string, unknown>): Character3DSkeletonRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      assetId: String(row.asset_id),
      skeletonVersion: Number(row.skeleton_version),
      dataClassification: String(row.data_classification) as 'structured_3d_skeleton',
      motionSource: String(row.motion_source) as Character3DMotionSource,
      rigType: String(row.rig_type) as Character3DRigType,
      coordinateSpace: String(row.coordinate_space) as 'unity_3d_left_handed_y_up_meters',
      exportFormat: String(row.export_format) as Character3DExportFormat,
      nativeFbxFabricated: Number(row.native_fbx_fabricated) === 1,
      bones: JSON.parse(String(row.bones_json || '[]')) as Character3DBone[],
      humanoidBoneMap: JSON.parse(
        String(row.humanoid_bone_map_json || '{}'),
      ) as Character3DHumanoidBoneMap,
      skeletonMetadata: JSON.parse(
        String(row.skeleton_metadata_json || '{}'),
      ) as Character3DSkeletonMetadata,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    };
  }

  public upsertCharacter3DMotionClip(clip: Character3DMotionClipRecord): void {
    this.db
      .prepare(
        `INSERT INTO character_3d_motion_clips (
          id, project_id, animation_task_id, asset_version_id, skeleton_id, clip_name, preset_name,
          rig_type, fps, duration_sec, loop_enabled, root_motion_mode, motion_params_json,
          keyframes_json, retargeting_report_json, character_references_json, revision_note,
          created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          rig_type = excluded.rig_type,
          fps = excluded.fps,
          duration_sec = excluded.duration_sec,
          loop_enabled = excluded.loop_enabled,
          root_motion_mode = excluded.root_motion_mode,
          motion_params_json = excluded.motion_params_json,
          keyframes_json = excluded.keyframes_json,
          retargeting_report_json = excluded.retargeting_report_json,
          character_references_json = excluded.character_references_json,
          revision_note = excluded.revision_note`,
      )
      .run(
        clip.id,
        clip.projectId,
        clip.animationTaskId,
        clip.assetVersionId,
        clip.skeletonId,
        clip.clipName,
        clip.presetName,
        clip.rigType,
        clip.fps,
        clip.durationSec,
        clip.loopEnabled ? 1 : 0,
        clip.rootMotionMode,
        JSON.stringify(clip.motionParams),
        JSON.stringify(clip.keyframes),
        JSON.stringify(clip.retargetingReport),
        JSON.stringify(clip.characterReferences),
        clip.revisionNote,
        clip.createdBy,
        clip.createdAt,
      );
  }

  public getCharacter3DMotionClipByVersion(
    assetVersionId: string,
  ): Character3DMotionClipRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM character_3d_motion_clips WHERE asset_version_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(assetVersionId) as Record<string, unknown> | undefined;
    return row ? this.mapCharacter3DMotionClipRow(row) : null;
  }

  public listCharacter3DMotionClips(projectId: string): Character3DMotionClipRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM character_3d_motion_clips WHERE project_id = ? ORDER BY created_at DESC',
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCharacter3DMotionClipRow(r));
  }

  private mapCharacter3DMotionClipRow(row: Record<string, unknown>): Character3DMotionClipRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      animationTaskId: String(row.animation_task_id),
      assetVersionId: String(row.asset_version_id),
      skeletonId: String(row.skeleton_id),
      clipName: String(row.clip_name),
      presetName: String(row.preset_name) as AnimationPresetName,
      rigType: String(row.rig_type) as Character3DRigType,
      fps: Number(row.fps),
      durationSec: Number(row.duration_sec),
      loopEnabled: Number(row.loop_enabled) === 1,
      rootMotionMode: String(row.root_motion_mode) as Character3DRootMotionMode,
      motionParams: JSON.parse(String(row.motion_params_json || '{}')) as Character3DMotionParams,
      keyframes: JSON.parse(String(row.keyframes_json || '[]')) as Character3DKeyframe[],
      retargetingReport: JSON.parse(
        String(row.retargeting_report_json || '{}'),
      ) as Character3DRetargetingReport,
      characterReferences: JSON.parse(String(row.character_references_json || '[]')) as string[],
      revisionNote: row.revision_note ? String(row.revision_note) : null,
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
    };
  }
}
