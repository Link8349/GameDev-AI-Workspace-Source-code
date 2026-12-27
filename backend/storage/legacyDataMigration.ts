import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ANIMATION_ARTIFACTS_SUBDIR,
  BACKUPS_SUBDIR,
  NSIS_PRODUCT_DIR_NAME,
  SQLITE_DB_FILENAME,
  VIRTUAL_UNITY_PROJECTS_SUBDIR,
} from '../utils/appDataPaths';

export const MIGRATION_STAGING_SUBDIR = 'migration-staging';
export const MIGRATION_RECEIPT_FILENAME = 'migration-receipt.json';
export const MIGRATION_MANIFEST_FILENAME = 'migration-manifest.json';
export const RECOVERY_ARCHIVE_MANIFEST_FILENAME = 'archive-manifest.json';
export const RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR = 'staging-snapshot';

/**
 * Explicit allowlist of application-owned persistent artifact directories eligible
 * for non-destructive legacy migration.
 *
 * Intentionally excludes Chromium session/cache folders (`session-data`, `Cache`,
 * `Code Cache`, `GPUCache`, `Network`, `Local Storage`, `IndexedDB`, `Cookies`,
 * `Crashpad`), temporary files, external user project folders, and Gemini CLI
 * authentication credentials.
 */
export const MIGRATION_ALLOWED_ARTIFACT_DIRS = [
  ANIMATION_ARTIFACTS_SUBDIR,
  VIRTUAL_UNITY_PROJECTS_SUBDIR,
  BACKUPS_SUBDIR,
] as const;

const EXCLUDED_SENSITIVE_FILE_PATTERN =
  /(^|[\\/])(\.env(\..*)?|\.gemini|.*(credential|secret|oauth|api[_-]?key|private[_-]?key|token\.json).*)$/i;

const REQUIRED_CORE_TABLES = [
  'schema_migrations',
  'projects',
  'conversations',
  'messages',
  'tasks',
  'approval_requests',
  'operations',
  'app_settings',
] as const;

export type MigrationStage =
  | 'initialized'
  | 'backing_up_sqlite'
  | 'copying_artifacts'
  | 'verifying'
  | 'promoting'
  | 'receipt_pending'
  | 'completed'
  | 'failed';

export type MigrationErrorCode =
  | 'LEGACY_SOURCE_MISSING'
  | 'LEGACY_SOURCE_SAME_AS_TARGET'
  | 'PORTABLE_DB_ALREADY_EXISTS'
  | 'PORTABLE_DB_CORRUPT'
  | 'SOURCE_DB_CORRUPT'
  | 'SOURCE_UNREADABLE'
  | 'INSUFFICIENT_DISK_SPACE'
  | 'STAGING_WRITE_FAILED'
  | 'HASH_MISMATCH'
  | 'VERIFICATION_FAILED'
  | 'PROMOTION_FAILED'
  | 'DATABASE_PROMOTED_RECEIPT_PENDING'
  | 'PROMOTED_DB_MISMATCH'
  | 'INCOMPLETE_STAGING_DETECTED'
  | 'ARCHIVE_CREATION_FAILED'
  | 'ARCHIVE_VERIFICATION_FAILED'
  | 'ARCHIVE_COLLISION'
  | 'ARCHIVE_SECURITY_VIOLATION'
  | 'STAGING_CLEANUP_FAILED';

export interface MigrationArtifactEntry {
  relativePath: string;
  size: number;
  sha256: string;
}

export interface LegacyMigrationInventory {
  legacyRootDir: string;
  legacyDbPath: string;
  legacyDbSize: number;
  hasWalFile: boolean;
  hasShmFile: boolean;
  walSize: number;
  artifactFiles: MigrationArtifactEntry[];
  totalArtifactBytes: number;
  totalEstimatedBytes: number;
  excludedSensitiveSkipped: number;
}

export interface SqliteValidationReport {
  ok: boolean;
  errorCode?: MigrationErrorCode;
  message: string;
  integrityOk: boolean;
  foreignKeyViolations: number;
  migrationVersions: string[];
  tablesFound: string[];
  missingCoreTables: string[];
  rowCounts: Record<string, number>;
  sampleProjectCount: number;
}

export interface MigrationManifest {
  version: 1;
  migrationId: string;
  createdAt: string;
  updatedAt: string;
  stage: MigrationStage;
  sourceRootDir: string;
  targetDataRoot: string;
  sourceDbSize: number;
  sourceHadWal: boolean;
  artifactFiles: MigrationArtifactEntry[];
  stagedDbSha256?: string;
  databasePromoted?: boolean;
  pendingReceipt?: MigrationReceipt;
  promotedPaths: string[];
  errorCode?: MigrationErrorCode;
  errorMessage?: string;
}

export interface MigrationReceipt {
  version: 1;
  mode: 'fresh-start' | 'copied-from-legacy';
  status: 'completed';
  migrationId: string;
  completedAt: string;
  targetDataRoot: string;
  legacySourcePresent: boolean;
  legacyPreserved: true;
  databaseSha256?: string;
  migratedArtifactCount: number;
  verifiedMigrationVersions?: string[];
  verifiedRowCounts?: Record<string, number>;
  externalProjectsMayRequireRelinking: boolean;
}

export interface IncompleteStagingInfo {
  migrationId: string;
  stagingDir: string;
  manifestPath: string;
  stage: MigrationStage;
  createdAt: string;
  updatedAt: string;
  databasePromoted?: boolean;
  expectedDbSha256?: string;
  pendingReceipt?: MigrationReceipt;
  errorCode?: MigrationErrorCode;
  errorMessage?: string;
}

export type PortableMigrationInspection =
  | {
      action: 'none';
      reason: 'already_completed' | 'portable_db_exists';
      receipt?: MigrationReceipt;
    }
  | {
      action: 'fresh_no_legacy';
      reason: 'no_legacy_database_found';
    }
  | {
      action: 'prompt_user_choice';
      legacyRootDir: string;
      legacyDbPath: string;
      legacySummary: {
        databaseSizeBytes: number;
        hasWalFile: boolean;
        artifactFileCount: number;
        totalArtifactBytes: number;
        totalEstimatedBytes: number;
      };
    }
  | {
      action: 'recover_incomplete_staging';
      incompleteStaging: IncompleteStagingInfo;
    }
  | {
      action: 'recover_database_promoted_receipt_pending';
      code: 'DATABASE_PROMOTED_RECEIPT_PENDING';
      portableDbPath: string;
      incompleteStaging: IncompleteStagingInfo;
    }
  | {
      action: 'existing_portable_invalid';
      portableDbPath: string;
      validation: SqliteValidationReport;
    };

export interface ExecuteMigrationHooks {
  /** Fault-injection or observability callback invoked at each major stage. */
  onStage?: (stage: MigrationStage, context: { migrationId: string; stagingDir: string }) => void;
  /** Optional disk-space check override (returns available bytes at targetDataRoot). */
  getAvailableBytes?: (targetDir: string) => number | null;
  /** Optional file-copy override for testing staging write errors or hash corruption. */
  copyFile?: (src: string, dest: string) => void;
  /** Optional receipt-write override for testing DATABASE_PROMOTED_RECEIPT_PENDING failure recovery. */
  writeReceipt?: (receiptPath: string, receipt: MigrationReceipt) => void;
}

export type ExecuteMigrationResult =
  | {
      ok: true;
      migrationId: string;
      receipt: MigrationReceipt;
      validation: SqliteValidationReport;
      durationMs: number;
    }
  | {
      ok: false;
      migrationId: string;
      stage: MigrationStage;
      code: MigrationErrorCode;
      message: string;
      stagingDir: string;
      legacyPreserved: true;
      databasePromoted?: boolean;
    };

export interface RecoveryArchiveFileEntry {
  relativePath: string;
  size: number;
  sha256: string;
}

export interface RecoveryArchiveManifest {
  version: 1;
  migrationId: string;
  createdAt: string;
  verifiedAt?: string;
  verified: boolean;
  sourceStagingDir: string;
  inventorySha256: string;
  fileCount: number;
  totalBytes: number;
  files: RecoveryArchiveFileEntry[];
}

export interface ArchiveIncompleteStagingHooks {
  /** Optional file-copy override for testing archive creation or corruption failures. */
  copyArchiveFile?: (src: string, dest: string) => void;
  /** Optional callback invoked after archive files are copied and before independent verification runs. */
  beforeVerifyArchive?: (tempArchiveDir: string, manifestPath: string) => void;
  /** Optional cleanup override for testing staging cleanup failures after verified archiving. */
  removeStagingDir?: (stagingDir: string) => void;
}

export type ArchiveIncompleteStagingResult =
  | {
      ok: true;
      archiveDir: string;
      manifestPath: string;
      fileCount: number;
      totalBytes: number;
      inventorySha256: string;
      alreadyArchived: boolean;
      cleanupCompleted: true;
    }
  | {
      ok: false;
      code:
        | 'DATABASE_PROMOTED_RECEIPT_PENDING'
        | 'ARCHIVE_CREATION_FAILED'
        | 'ARCHIVE_VERIFICATION_FAILED'
        | 'ARCHIVE_COLLISION'
        | 'ARCHIVE_SECURITY_VIOLATION'
        | 'STAGING_CLEANUP_FAILED';
      message: string;
      archiveDir?: string;
      stagingPreserved: true;
      verifiedArchivePreserved: boolean;
    };

export type FinalizePromotedReceiptResult =
  | {
      ok: true;
      receipt: MigrationReceipt;
      archiveDir: string;
      cleanupCompleted: boolean;
      cleanupWarning?: string;
    }
  | {
      ok: false;
      code:
        | 'PROMOTED_DB_MISMATCH'
        | 'PORTABLE_DB_CORRUPT'
        | 'DATABASE_PROMOTED_RECEIPT_PENDING'
        | 'VERIFICATION_FAILED'
        | 'ARCHIVE_CREATION_FAILED'
        | 'ARCHIVE_VERIFICATION_FAILED'
        | 'ARCHIVE_COLLISION'
        | 'ARCHIVE_SECURITY_VIOLATION';
      message: string;
      preservedStaging: true;
      preservedPromotedDb: true;
    };

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    do {
      bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead > 0) {
        hash.update(buf.subarray(0, bytesRead));
      }
    } while (bytesRead > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function canonicalComparePath(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const resolved = path.win32.resolve(p);
    return (resolved.length > 3 ? resolved.replace(/[\\]+$/, '') : resolved).toLowerCase();
  }
  return path.posix.resolve(p);
}

/**
 * Resolves the legacy shared NSIS/AppData directory where older Portable builds
 * previously stored their SQLite database and artifacts.
 */
export function resolveLegacyAppDataRoot(
  appDataDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  return pathApi.join(appDataDir, NSIS_PRODUCT_DIR_NAME);
}

/**
 * Validates a SQLite database file read-only without mutating it.
 * Checks PRAGMA integrity_check, PRAGMA foreign_key_check, schema_migrations,
 * required core tables, key row counts, and a sample project query.
 */
export function validateSqliteDatabaseFile(dbPath: string): SqliteValidationReport {
  if (!fs.existsSync(dbPath)) {
    return {
      ok: false,
      errorCode: 'SOURCE_UNREADABLE',
      message: `SQLite database file does not exist: ${path.basename(dbPath)}`,
      integrityOk: false,
      foreignKeyViolations: 0,
      migrationVersions: [],
      tablesFound: [],
      missingCoreTables: [...REQUIRED_CORE_TABLES],
      rowCounts: {},
      sampleProjectCount: 0,
    };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });

    const integrityRows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
    const integrityOk =
      integrityRows.length === 1 && String(integrityRows[0]?.integrity_check ?? '').toLowerCase() === 'ok';
    if (!integrityOk) {
      return {
        ok: false,
        errorCode: 'SOURCE_DB_CORRUPT',
        message: `SQLite integrity check failed: ${integrityRows.map((r) => r.integrity_check).join('; ') || 'unknown error'}`,
        integrityOk: false,
        foreignKeyViolations: 0,
        migrationVersions: [],
        tablesFound: [],
        missingCoreTables: [],
        rowCounts: {},
        sampleProjectCount: 0,
      };
    }

    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    const foreignKeyViolations = fkRows.length;

    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all() as Array<{ name: string }>;
    const tablesFound = tableRows.map((r) => String(r.name));
    const tableSet = new Set(tablesFound);
    const missingCoreTables = REQUIRED_CORE_TABLES.filter((t) => !tableSet.has(t));

    if (missingCoreTables.length > 0) {
      return {
        ok: false,
        errorCode: 'VERIFICATION_FAILED',
        message: `Database is missing required workspace tables: ${missingCoreTables.join(', ')}`,
        integrityOk: true,
        foreignKeyViolations,
        migrationVersions: [],
        tablesFound,
        missingCoreTables,
        rowCounts: {},
        sampleProjectCount: 0,
      };
    }

    const migrationRows = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: string }>;
    const migrationVersions = migrationRows.map((r) => String(r.version));

    if (migrationVersions.length === 0) {
      return {
        ok: false,
        errorCode: 'VERIFICATION_FAILED',
        message: 'Database schema_migrations table has no applied migration versions.',
        integrityOk: true,
        foreignKeyViolations,
        migrationVersions,
        tablesFound,
        missingCoreTables: [],
        rowCounts: {},
        sampleProjectCount: 0,
      };
    }

    if (foreignKeyViolations > 0) {
      return {
        ok: false,
        errorCode: 'VERIFICATION_FAILED',
        message: `Database failed foreign_key_check with ${foreignKeyViolations} violation(s).`,
        integrityOk: true,
        foreignKeyViolations,
        migrationVersions,
        tablesFound,
        missingCoreTables: [],
        rowCounts: {},
        sampleProjectCount: 0,
      };
    }

    const countTargets = ['projects', 'conversations', 'messages', 'tasks', 'approval_requests', 'app_settings'];
    if (tableSet.has('execution_tasks')) {
      countTargets.push('execution_tasks');
    }
    const rowCounts: Record<string, number> = {};
    for (const tbl of countTargets) {
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${tbl}`).get() as { cnt?: number } | undefined;
      rowCounts[tbl] = Number(row?.cnt ?? 0);
    }

    // Application-level repository read check on projects table
    const sampleProjects = db
      .prepare('SELECT id, name, root_path FROM projects ORDER BY last_accessed_at DESC LIMIT 10')
      .all();

    return {
      ok: true,
      message: `Validated SQLite database (${migrationVersions.length} migrations, ${tablesFound.length} tables, integrity=ok, fk_violations=0).`,
      integrityOk: true,
      foreignKeyViolations: 0,
      migrationVersions,
      tablesFound,
      missingCoreTables: [],
      rowCounts,
      sampleProjectCount: sampleProjects.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: 'SOURCE_DB_CORRUPT',
      message: `Failed to validate SQLite database: ${msg}`,
      integrityOk: false,
      foreignKeyViolations: 0,
      migrationVersions: [],
      tablesFound: [],
      missingCoreTables: [...REQUIRED_CORE_TABLES],
      rowCounts: {},
      sampleProjectCount: 0,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors during validation
    }
  }
}

/**
 * Inventories eligible legacy application-owned data under `legacyRootDir`.
 * Strictly limited to the SQLite database (+ WAL/SHM metadata) and explicitly
 * allowlisted artifact directories (`animation-artifacts`, `virtual-unity-projects`, `backups`).
 * Never includes Chromium caches, external projects, or credential files.
 */
export function buildLegacyMigrationInventory(legacyRootDir: string): LegacyMigrationInventory {
  const legacyDbPath = path.join(legacyRootDir, SQLITE_DB_FILENAME);
  const dbStat = fs.statSync(legacyDbPath);
  const walPath = `${legacyDbPath}-wal`;
  const shmPath = `${legacyDbPath}-shm`;
  const hasWalFile = fs.existsSync(walPath);
  const hasShmFile = fs.existsSync(shmPath);
  const walSize = hasWalFile ? fs.statSync(walPath).size : 0;

  const artifactFiles: MigrationArtifactEntry[] = [];
  let totalArtifactBytes = 0;
  let excludedSensitiveSkipped = 0;

  const walkAllowedDir = (absDir: string, relPrefix: string) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const relPosix = `${relPrefix}/${entry.name}`;
      if (EXCLUDED_SENSITIVE_FILE_PATTERN.test(relPosix)) {
        excludedSensitiveSkipped++;
        continue;
      }
      if (entry.isSymbolicLink()) {
        // Never follow symlinks outside legacy storage (prevents pulling in external user projects or secrets)
        continue;
      }
      if (entry.isDirectory()) {
        walkAllowedDir(absPath, relPosix);
      } else if (entry.isFile()) {
        const st = fs.statSync(absPath);
        artifactFiles.push({
          relativePath: relPosix,
          size: st.size,
          sha256: sha256File(absPath),
        });
        totalArtifactBytes += st.size;
      }
    }
  };

  for (const subdir of MIGRATION_ALLOWED_ARTIFACT_DIRS) {
    const absSubdir = path.join(legacyRootDir, subdir);
    if (fs.existsSync(absSubdir) && fs.statSync(absSubdir).isDirectory()) {
      walkAllowedDir(absSubdir, subdir);
    }
  }

  return {
    legacyRootDir,
    legacyDbPath,
    legacyDbSize: dbStat.size,
    hasWalFile,
    hasShmFile,
    walSize,
    artifactFiles,
    totalArtifactBytes,
    totalEstimatedBytes: dbStat.size + walSize + totalArtifactBytes,
    excludedSensitiveSkipped,
  };
}

/**
 * Finds any incomplete staging directories under `<targetDataRoot>/migration-staging/`.
 */
export function findIncompleteStaging(targetDataRoot: string): IncompleteStagingInfo | null {
  const stagingRoot = path.join(targetDataRoot, MIGRATION_STAGING_SUBDIR);
  if (!fs.existsSync(stagingRoot)) {
    return null;
  }

  const dirs = fs
    .readdirSync(stagingRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => b.name.localeCompare(a.name));

  for (const dir of dirs) {
    const stagingDir = path.join(stagingRoot, dir.name);
    const manifestPath = path.join(stagingDir, MIGRATION_MANIFEST_FILENAME);
    if (fs.existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<MigrationManifest>;
        if (parsed.stage === 'completed') {
          continue;
        }
        const databasePromoted =
          Boolean(parsed.databasePromoted) ||
          parsed.stage === 'receipt_pending' ||
          parsed.errorCode === 'DATABASE_PROMOTED_RECEIPT_PENDING' ||
          (Array.isArray(parsed.promotedPaths) && parsed.promotedPaths.includes(SQLITE_DB_FILENAME));
        return {
          migrationId: parsed.migrationId ?? dir.name,
          stagingDir,
          manifestPath,
          stage: parsed.stage ?? 'failed',
          createdAt: parsed.createdAt ?? '',
          updatedAt: parsed.updatedAt ?? '',
          databasePromoted,
          expectedDbSha256: parsed.stagedDbSha256,
          pendingReceipt: parsed.pendingReceipt,
          errorCode: parsed.errorCode,
          errorMessage: parsed.errorMessage,
        };
      } catch {
        return {
          migrationId: dir.name,
          stagingDir,
          manifestPath,
          stage: 'failed',
          createdAt: '',
          updatedAt: '',
          databasePromoted: false,
          errorCode: 'INCOMPLETE_STAGING_DETECTED',
          errorMessage: 'Incomplete migration staging manifest is unreadable or truncated.',
        };
      }
    } else {
      return {
        migrationId: dir.name,
        stagingDir,
        manifestPath,
        stage: 'initialized',
        createdAt: '',
        updatedAt: '',
        databasePromoted: false,
        errorCode: 'INCOMPLETE_STAGING_DETECTED',
        errorMessage: 'Incomplete migration staging directory found without a completed manifest.',
      };
    }
  }

  return null;
}

/**
 * Fast startup inspection for Portable mode.
 * Avoids scanning legacy artifacts on normal launches after initialization/migration is complete.
 */
export function inspectPortableMigrationState(params: {
  targetDataRoot: string;
  legacyAppDataRoot: string;
  platform?: NodeJS.Platform;
}): PortableMigrationInspection {
  const platform = params.platform ?? process.platform;
  const portableDbPath = path.join(params.targetDataRoot, SQLITE_DB_FILENAME);
  const receiptPath = path.join(params.targetDataRoot, MIGRATION_RECEIPT_FILENAME);

  // 1. Always detect incomplete staging first — never launch against a partially migrated workspace
  const incomplete = findIncompleteStaging(params.targetDataRoot);
  if (incomplete) {
    // Critical safeguard: if the Portable DB was already promoted (or exists alongside incomplete staging),
    // expose explicit DATABASE_PROMOTED_RECEIPT_PENDING recovery state rather than treating it as ordinary staging.
    const portableDbExists = fs.existsSync(portableDbPath);
    if (
      incomplete.databasePromoted ||
      incomplete.stage === 'receipt_pending' ||
      incomplete.errorCode === 'DATABASE_PROMOTED_RECEIPT_PENDING' ||
      portableDbExists
    ) {
      return {
        action: 'recover_database_promoted_receipt_pending',
        code: 'DATABASE_PROMOTED_RECEIPT_PENDING',
        portableDbPath,
        incompleteStaging: {
          ...incomplete,
          databasePromoted: true,
        },
      };
    }
    return {
      action: 'recover_incomplete_staging',
      incompleteStaging: incomplete,
    };
  }

  // 2. Fast path: completed receipt exists
  if (fs.existsSync(receiptPath)) {
    try {
      const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as MigrationReceipt;
      if (receipt.status === 'completed') {
        if (fs.existsSync(portableDbPath)) {
          const validation = validateSqliteDatabaseFile(portableDbPath);
          if (!validation.ok) {
            return {
              action: 'existing_portable_invalid',
              portableDbPath,
              validation,
            };
          }
        }
        return {
          action: 'none',
          reason: 'already_completed',
          receipt,
        };
      }
    } catch {
      // Fall through to DB check if receipt is unreadable
    }
  }

  // 3. Existing Portable DB without receipt — never overwrite or show legacy migration dialog
  if (fs.existsSync(portableDbPath)) {
    const validation = validateSqliteDatabaseFile(portableDbPath);
    if (!validation.ok) {
      return {
        action: 'existing_portable_invalid',
        portableDbPath,
        validation,
      };
    }
    return {
      action: 'none',
      reason: 'portable_db_exists',
    };
  }

  // 4. First launch of fresh Portable root: check for legacy AppData DB
  if (
    canonicalComparePath(params.targetDataRoot, platform) ===
    canonicalComparePath(params.legacyAppDataRoot, platform)
  ) {
    return {
      action: 'fresh_no_legacy',
      reason: 'no_legacy_database_found',
    };
  }

  const legacyDbPath = path.join(params.legacyAppDataRoot, SQLITE_DB_FILENAME);
  if (!fs.existsSync(legacyDbPath)) {
    return {
      action: 'fresh_no_legacy',
      reason: 'no_legacy_database_found',
    };
  }

  // Summarize legacy data quickly (sizes + counts without copying)
  let databaseSizeBytes = 0;
  let hasWalFile = false;
  let walSize = 0;
  try {
    databaseSizeBytes = fs.statSync(legacyDbPath).size;
    const walPath = `${legacyDbPath}-wal`;
    if (fs.existsSync(walPath)) {
      hasWalFile = true;
      walSize = fs.statSync(walPath).size;
    }
  } catch {
    // Still prompt user; detailed validation happens when Option B runs
  }

  let artifactFileCount = 0;
  let totalArtifactBytes = 0;
  const countArtifacts = (dir: string, relPrefix: string) => {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = `${relPrefix}/${entry.name}`;
        if (EXCLUDED_SENSITIVE_FILE_PATTERN.test(rel) || entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) countArtifacts(full, rel);
        else if (entry.isFile()) {
          artifactFileCount++;
          totalArtifactBytes += fs.statSync(full).size;
        }
      }
    } catch {
      // Non-fatal during summary scan
    }
  };
  for (const subdir of MIGRATION_ALLOWED_ARTIFACT_DIRS) {
    const abs = path.join(params.legacyAppDataRoot, subdir);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      countArtifacts(abs, subdir);
    }
  }

  return {
    action: 'prompt_user_choice',
    legacyRootDir: params.legacyAppDataRoot,
    legacyDbPath,
    legacySummary: {
      databaseSizeBytes,
      hasWalFile,
      artifactFileCount,
      totalArtifactBytes,
      totalEstimatedBytes: databaseSizeBytes + walSize + totalArtifactBytes,
    },
  };
}

/**
 * Records Option A ("Start a Fresh Portable Workspace") without modifying legacy AppData.
 */
export function recordFreshPortableStart(params: {
  targetDataRoot: string;
  legacySourcePresent: boolean;
}): MigrationReceipt {
  fs.mkdirSync(params.targetDataRoot, { recursive: true });
  const receipt: MigrationReceipt = {
    version: 1,
    mode: 'fresh-start',
    status: 'completed',
    migrationId: `fresh-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    completedAt: new Date().toISOString(),
    targetDataRoot: params.targetDataRoot,
    legacySourcePresent: params.legacySourcePresent,
    legacyPreserved: true,
    migratedArtifactCount: 0,
    externalProjectsMayRequireRelinking: false,
  };
  writeJsonAtomic(path.join(params.targetDataRoot, MIGRATION_RECEIPT_FILENAME), receipt);
  return receipt;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  const expectedSha = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    // Verify temporary file contents before atomic rename
    const actualTmpSha = sha256File(tmpPath);
    if (actualTmpSha !== expectedSha) {
      throw new Error(`Atomic JSON verification failed for "${path.basename(filePath)}" before rename.`);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err;
  }
}

function writeAndVerifyReceipt(
  receiptPath: string,
  receipt: MigrationReceipt,
  customWriter?: (receiptPath: string, receipt: MigrationReceipt) => void,
): void {
  if (customWriter) {
    customWriter(receiptPath, receipt);
  } else {
    writeJsonAtomic(receiptPath, receipt);
  }
  if (!fs.existsSync(receiptPath)) {
    throw new Error('Migration receipt file was not present after write.');
  }
  const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Partial<MigrationReceipt>;
  if (
    parsed.status !== 'completed' ||
    parsed.migrationId !== receipt.migrationId ||
    parsed.databaseSha256 !== receipt.databaseSha256
  ) {
    throw new Error('Written migration receipt failed post-write verification.');
  }
}

function getFreeDiskSpaceBytes(targetDir: string): number | null {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetDir);
      return Number(stat.bavail) * Number(stat.bsize);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Executes Option B ("Copy Existing Data into Portable") using a staging-based,
 * non-destructive, hash-verified, SQLite-consistent transaction.
 *
 * Guarantees:
 * - Never modifies, moves, or deletes the legacy AppData source (including WAL/SHM).
 * - Never overwrites an existing Portable database.
 * - Uses SQLite `VACUUM INTO ?` from a read-only connection to capture committed WAL transactions consistently.
 * - Verifies SHA-256 hashes of all copied artifact files and validates SQLite integrity/migrations/FKs/row counts.
 * - Preserves incomplete staging state on any failure for explicit user recovery/retry.
 */
export function executeLegacyMigrationToPortable(params: {
  legacyAppDataRoot: string;
  targetDataRoot: string;
  platform?: NodeJS.Platform;
  migrationId?: string;
  hooks?: ExecuteMigrationHooks;
}): ExecuteMigrationResult {
  const startedAt = Date.now();
  const platform = params.platform ?? process.platform;
  const migrationId =
    params.migrationId ?? `mig-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const stagingRoot = path.join(params.targetDataRoot, MIGRATION_STAGING_SUBDIR);
  const stagingDir = path.join(stagingRoot, migrationId);
  const manifestPath = path.join(stagingDir, MIGRATION_MANIFEST_FILENAME);
  const portableDbPath = path.join(params.targetDataRoot, SQLITE_DB_FILENAME);
  const legacyDbPath = path.join(params.legacyAppDataRoot, SQLITE_DB_FILENAME);

  const fail = (
    stage: MigrationStage,
    code: MigrationErrorCode,
    message: string,
    manifest?: MigrationManifest,
  ): ExecuteMigrationResult => {
    if (manifest) {
      manifest.stage = stage;
      manifest.updatedAt = new Date().toISOString();
      manifest.errorCode = code;
      manifest.errorMessage = message;
      try {
        if (fs.existsSync(stagingDir)) {
          writeJsonAtomic(manifestPath, manifest);
        }
      } catch {
        // Best-effort manifest persistence on failure
      }
    }
    return {
      ok: false,
      migrationId,
      stage,
      code,
      message,
      stagingDir,
      legacyPreserved: true,
    };
  };

  if (
    canonicalComparePath(params.legacyAppDataRoot, platform) ===
    canonicalComparePath(params.targetDataRoot, platform)
  ) {
    return fail(
      'failed',
      'LEGACY_SOURCE_SAME_AS_TARGET',
      'Legacy source directory and Portable target directory resolve to the same location.',
    );
  }

  if (fs.existsSync(portableDbPath)) {
    return fail(
      'failed',
      'PORTABLE_DB_ALREADY_EXISTS',
      'A Portable database already exists in the target data directory. Refusing to overwrite existing Portable data.',
    );
  }

  if (!fs.existsSync(legacyDbPath)) {
    return fail(
      'failed',
      'LEGACY_SOURCE_MISSING',
      'Legacy AppData database was not found. Nothing to copy.',
    );
  }

  // Validate source DB read-only BEFORE creating staging or copying anything
  const sourceValidation = validateSqliteDatabaseFile(legacyDbPath);
  if (!sourceValidation.ok) {
    return fail(
      'failed',
      sourceValidation.errorCode ?? 'SOURCE_DB_CORRUPT',
      `Legacy AppData database failed pre-migration validation: ${sourceValidation.message}`,
    );
  }

  let inventory: LegacyMigrationInventory;
  try {
    inventory = buildLegacyMigrationInventory(params.legacyAppDataRoot);
  } catch (err) {
    return fail(
      'failed',
      'SOURCE_UNREADABLE',
      `Unable to inventory legacy AppData directory: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Check available disk space (require 2x estimated bytes + 8 MB safety margin for staging + promotion)
  const requiredBytes = inventory.totalEstimatedBytes * 2 + 8 * 1024 * 1024;
  const availableBytes = params.hooks?.getAvailableBytes
    ? params.hooks.getAvailableBytes(params.targetDataRoot)
    : getFreeDiskSpaceBytes(params.targetDataRoot);
  if (availableBytes !== null && availableBytes < requiredBytes) {
    return fail(
      'failed',
      'INSUFFICIENT_DISK_SPACE',
      `Insufficient disk space for safe staged migration (need ~${Math.ceil(requiredBytes / (1024 * 1024))} MB, available ~${Math.floor(availableBytes / (1024 * 1024))} MB).`,
    );
  }

  const now = new Date().toISOString();
  const manifest: MigrationManifest = {
    version: 1,
    migrationId,
    createdAt: now,
    updatedAt: now,
    stage: 'initialized',
    sourceRootDir: params.legacyAppDataRoot,
    targetDataRoot: params.targetDataRoot,
    sourceDbSize: inventory.legacyDbSize,
    sourceHadWal: inventory.hasWalFile,
    artifactFiles: inventory.artifactFiles,
    promotedPaths: [],
  };

  // Step 1: Create staging directory & manifest
  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    writeJsonAtomic(manifestPath, manifest);
    params.hooks?.onStage?.('initialized', { migrationId, stagingDir });
  } catch (err) {
    return fail(
      'initialized',
      'STAGING_WRITE_FAILED',
      `Failed to initialize migration staging directory: ${err instanceof Error ? err.message : String(err)}`,
      manifest,
    );
  }

  // Step 2: Consistent SQLite backup into staging via read-only VACUUM INTO
  const stagedDbPath = path.join(stagingDir, SQLITE_DB_FILENAME);
  manifest.stage = 'backing_up_sqlite';
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(manifestPath, manifest);

  let sourceDb: DatabaseSync | null = null;
  try {
    sourceDb = new DatabaseSync(legacyDbPath, { readOnly: true });
    sourceDb.prepare('VACUUM INTO ?').run(stagedDbPath);
    sourceDb.close();
    sourceDb = null;
    manifest.stagedDbSha256 = sha256File(stagedDbPath);
    writeJsonAtomic(manifestPath, manifest);
    params.hooks?.onStage?.('backing_up_sqlite', { migrationId, stagingDir });
  } catch (err) {
    try {
      sourceDb?.close();
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    const code: MigrationErrorCode = /ENOSPC|full/i.test(msg)
      ? 'INSUFFICIENT_DISK_SPACE'
      : 'STAGING_WRITE_FAILED';
    return fail('backing_up_sqlite', code, `SQLite consistent backup into staging failed: ${msg}`, manifest);
  }

  // Step 3: Copy allowlisted artifacts into staging
  manifest.stage = 'copying_artifacts';
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(manifestPath, manifest);

  const copyFileFn = params.hooks?.copyFile ?? ((src: string, dest: string) => fs.copyFileSync(src, dest));
  try {
    for (const file of inventory.artifactFiles) {
      const srcAbs = path.join(params.legacyAppDataRoot, ...file.relativePath.split('/'));
      const dstAbs = path.join(stagingDir, ...file.relativePath.split('/'));
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
      copyFileFn(srcAbs, dstAbs);
    }
    params.hooks?.onStage?.('copying_artifacts', { migrationId, stagingDir });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code: MigrationErrorCode = /ENOSPC/i.test(msg)
      ? 'INSUFFICIENT_DISK_SPACE'
      : 'STAGING_WRITE_FAILED';
    return fail('copying_artifacts', code, `Failed while copying artifacts into staging: ${msg}`, manifest);
  }

  // Step 4: Verify SHA-256 hashes of all staged artifacts & validate staged SQLite DB
  manifest.stage = 'verifying';
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(manifestPath, manifest);

  try {
    for (const file of inventory.artifactFiles) {
      const stagedAbs = path.join(stagingDir, ...file.relativePath.split('/'));
      if (!fs.existsSync(stagedAbs)) {
        return fail(
          'verifying',
          'HASH_MISMATCH',
          `Expected staged artifact missing before promotion: ${file.relativePath}`,
          manifest,
        );
      }
      const actualHash = sha256File(stagedAbs);
      if (actualHash !== file.sha256) {
        return fail(
          'verifying',
          'HASH_MISMATCH',
          `SHA-256 verification failed for staged artifact "${file.relativePath}".`,
          manifest,
        );
      }
    }
  } catch (err) {
    return fail(
      'verifying',
      'VERIFICATION_FAILED',
      `Error verifying staged artifact hashes: ${err instanceof Error ? err.message : String(err)}`,
      manifest,
    );
  }

  const stagedValidation = validateSqliteDatabaseFile(stagedDbPath);
  if (!stagedValidation.ok) {
    return fail(
      'verifying',
      'VERIFICATION_FAILED',
      `Staged SQLite backup failed verification: ${stagedValidation.message}`,
      manifest,
    );
  }

  // Verify copied DB row counts are >= source snapshot (never lost committed rows)
  for (const [table, srcCount] of Object.entries(sourceValidation.rowCounts)) {
    const dstCount = stagedValidation.rowCounts[table] ?? 0;
    if (dstCount < srcCount) {
      return fail(
        'verifying',
        'VERIFICATION_FAILED',
        `Row count mismatch on table "${table}" (expected >= ${srcCount}, got ${dstCount}).`,
        manifest,
      );
    }
  }

  try {
    params.hooks?.onStage?.('verifying', { migrationId, stagingDir });
  } catch (err) {
    return fail(
      'verifying',
      'VERIFICATION_FAILED',
      `Verification interrupted: ${err instanceof Error ? err.message : String(err)}`,
      manifest,
    );
  }

  // Step 5: Promote verified staging data into Portable data root (artifacts first, DB last as commit point)
  manifest.stage = 'promoting';
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(manifestPath, manifest);

  try {
    if (fs.existsSync(portableDbPath)) {
      return fail(
        'promoting',
        'PORTABLE_DB_ALREADY_EXISTS',
        'A Portable database appeared before promotion. Aborting promotion without overwriting.',
        manifest,
      );
    }

    // Promote allowlisted artifact directories
    for (const subdir of MIGRATION_ALLOWED_ARTIFACT_DIRS) {
      const stagedSubdir = path.join(stagingDir, subdir);
      if (!fs.existsSync(stagedSubdir)) continue;
      const targetSubdir = path.join(params.targetDataRoot, subdir);
      promoteDirectoryTree(stagedSubdir, targetSubdir);
      manifest.promotedPaths.push(subdir);
      writeJsonAtomic(manifestPath, manifest);
    }

    params.hooks?.onStage?.('promoting', { migrationId, stagingDir });

    // Atomically promote verified SQLite database file last
    fs.renameSync(stagedDbPath, portableDbPath);
    manifest.promotedPaths.push(SQLITE_DB_FILENAME);
    manifest.databasePromoted = true;
    manifest.stage = 'receipt_pending';
    manifest.updatedAt = new Date().toISOString();
    writeJsonAtomic(manifestPath, manifest);
  } catch (err) {
    return fail(
      'promoting',
      'PROMOTION_FAILED',
      `Failed while promoting staged migration data: ${err instanceof Error ? err.message : String(err)}`,
      manifest,
    );
  }

  // Step 6: Write completion receipt & finalize manifest
  const receipt: MigrationReceipt = {
    version: 1,
    mode: 'copied-from-legacy',
    status: 'completed',
    migrationId,
    completedAt: new Date().toISOString(),
    targetDataRoot: params.targetDataRoot,
    legacySourcePresent: true,
    legacyPreserved: true,
    databaseSha256: manifest.stagedDbSha256,
    migratedArtifactCount: inventory.artifactFiles.length,
    verifiedMigrationVersions: stagedValidation.migrationVersions,
    verifiedRowCounts: stagedValidation.rowCounts,
    externalProjectsMayRequireRelinking: true,
  };

  // Persist pending receipt into manifest BEFORE writing final receipt so recovery is deterministic
  manifest.pendingReceipt = receipt;
  manifest.stage = 'receipt_pending';
  manifest.updatedAt = new Date().toISOString();
  try {
    writeJsonAtomic(manifestPath, manifest);
  } catch {
    // Non-fatal: stagedDbSha256 & databasePromoted are already persisted
  }

  const receiptPath = path.join(params.targetDataRoot, MIGRATION_RECEIPT_FILENAME);
  try {
    writeAndVerifyReceipt(receiptPath, receipt, params.hooks?.writeReceipt);
    params.hooks?.onStage?.('receipt_pending', { migrationId, stagingDir });
  } catch (err) {
    // CRITICAL SAFEGUARD: DB is already promoted. Do NOT delete stagingDir, do NOT roll back or overwrite DB.
    manifest.stage = 'receipt_pending';
    manifest.databasePromoted = true;
    manifest.errorCode = 'DATABASE_PROMOTED_RECEIPT_PENDING';
    manifest.errorMessage = `Database was promoted, but writing completion receipt failed: ${err instanceof Error ? err.message : String(err)}`;
    manifest.updatedAt = new Date().toISOString();
    try {
      if (fs.existsSync(stagingDir)) {
        writeJsonAtomic(manifestPath, manifest);
      }
    } catch {
      // Preserve staging as-is
    }
    return {
      ok: false,
      migrationId,
      stage: 'receipt_pending',
      code: 'DATABASE_PROMOTED_RECEIPT_PENDING',
      message: manifest.errorMessage,
      stagingDir,
      legacyPreserved: true,
      databasePromoted: true,
    };
  }

  // Finalize manifest & clean up staging ONLY after receipt is verified on disk
  try {
    manifest.stage = 'completed';
    manifest.updatedAt = new Date().toISOString();
    writeJsonAtomic(manifestPath, manifest);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    if (fs.existsSync(stagingRoot) && fs.readdirSync(stagingRoot).length === 0) {
      fs.rmdirSync(stagingRoot);
    }
  } catch {
    // Receipt is already verified on disk; leave staging intact for manual inspection without failing completed migration
  }

  return {
    ok: true,
    migrationId,
    receipt,
    validation: stagedValidation,
    durationMs: Date.now() - startedAt,
  };
}

function promoteDirectoryTree(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(dstDir)) {
    fs.renameSync(srcDir, dstDir);
    return;
  }
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      promoteDirectoryTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      if (!fs.existsSync(dstPath)) {
        fs.renameSync(srcPath, dstPath);
      }
    }
  }
}

function isStrictlyInsideDir(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedParent, resolvedCandidate);
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function computeInventoryFingerprint(files: RecoveryArchiveFileEntry[]): string {
  const hash = crypto.createHash('sha256');
  const sorted = [...files].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  for (const f of sorted) {
    hash.update(`${f.relativePath}\0${f.size}\0${f.sha256}\n`, 'utf8');
  }
  return hash.digest('hex');
}

function collectSafeDirectoryInventory(rootDir: string): {
  ok: true;
  files: RecoveryArchiveFileEntry[];
  totalBytes: number;
  inventorySha256: string;
} | {
  ok: false;
  code: 'ARCHIVE_SECURITY_VIOLATION' | 'ARCHIVE_CREATION_FAILED';
  message: string;
} {
  const resolvedRoot = path.resolve(rootDir);
  let rootLstat: fs.Stats;
  try {
    rootLstat = fs.lstatSync(resolvedRoot);
  } catch (err) {
    return {
      ok: false,
      code: 'ARCHIVE_CREATION_FAILED',
      message: `Unable to inspect staging directory: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    return {
      ok: false,
      code: 'ARCHIVE_SECURITY_VIOLATION',
      message: 'Staging path must be a real directory and not a symbolic link.',
    };
  }

  const files: RecoveryArchiveFileEntry[] = [];
  let totalBytes = 0;

  const walk = (absDir: string, relPrefix: string): { ok: true } | { ok: false; code: 'ARCHIVE_SECURITY_VIOLATION' | 'ARCHIVE_CREATION_FAILED'; message: string } => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      return {
        ok: false,
        code: 'ARCHIVE_CREATION_FAILED',
        message: `Failed reading staging directory "${relPrefix || '.'}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    for (const entry of entries) {
      if (entry.name === '..' || entry.name === '.' || entry.name.includes('/') || entry.name.includes('\\')) {
        return {
          ok: false,
          code: 'ARCHIVE_SECURITY_VIOLATION',
          message: `Invalid path segment detected inside staging directory: "${entry.name}".`,
        };
      }
      const absPath = path.join(absDir, entry.name);
      if (!isStrictlyInsideDir(resolvedRoot, absPath)) {
        return {
          ok: false,
          code: 'ARCHIVE_SECURITY_VIOLATION',
          message: `Path traversal escape detected in staging directory: "${entry.name}".`,
        };
      }

      let st: fs.Stats;
      try {
        st = fs.lstatSync(absPath);
      } catch (err) {
        return {
          ok: false,
          code: 'ARCHIVE_CREATION_FAILED',
          message: `Failed stating staging entry "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      if (st.isSymbolicLink()) {
        return {
          ok: false,
          code: 'ARCHIVE_SECURITY_VIOLATION',
          message: `Symbolic link detected inside incomplete staging directory ("${relPrefix ? `${relPrefix}/${entry.name}` : entry.name}"). Refusing to follow or discard.`,
        };
      }

      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (st.isDirectory()) {
        const sub = walk(absPath, relPosix);
        if (!sub.ok) return sub;
      } else if (st.isFile()) {
        try {
          const fileHash = sha256File(absPath);
          files.push({
            relativePath: relPosix,
            size: st.size,
            sha256: fileHash,
          });
          totalBytes += st.size;
        } catch (err) {
          return {
            ok: false,
            code: 'ARCHIVE_CREATION_FAILED',
            message: `Failed hashing staging file "${relPosix}": ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
    }
    return { ok: true };
  };

  const walked = walk(resolvedRoot, '');
  if (!walked.ok) return walked;

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return {
    ok: true,
    files,
    totalBytes,
    inventorySha256: computeInventoryFingerprint(files),
  };
}

/**
 * Independently verifies an archive directory's `archive-manifest.json` against
 * every file present inside `<archiveDir>/staging-snapshot`.
 */
export function verifyRecoveryArchive(
  archiveDir: string,
  expectedInventory?: { files: RecoveryArchiveFileEntry[]; inventorySha256: string },
): { ok: true; manifest: RecoveryArchiveManifest } | { ok: false; message: string } {
  const resolvedArchive = path.resolve(archiveDir);
  const manifestPath = path.join(resolvedArchive, RECOVERY_ARCHIVE_MANIFEST_FILENAME);
  const snapshotRoot = path.join(resolvedArchive, RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR);

  if (!fs.existsSync(manifestPath)) {
    return { ok: false, message: 'Recovery archive manifest is missing.' };
  }

  let manifest: RecoveryArchiveManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RecoveryArchiveManifest;
  } catch (err) {
    return {
      ok: false,
      message: `Recovery archive manifest is unreadable or invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (manifest.version !== 1 || !Array.isArray(manifest.files) || typeof manifest.inventorySha256 !== 'string') {
    return { ok: false, message: 'Recovery archive manifest schema is invalid.' };
  }

  const actualSnapshot = collectSafeDirectoryInventory(snapshotRoot);
  if (!actualSnapshot.ok) {
    return { ok: false, message: `Archived snapshot inspection failed: ${actualSnapshot.message}` };
  }

  if (actualSnapshot.files.length !== manifest.files.length || manifest.fileCount !== manifest.files.length) {
    return {
      ok: false,
      message: `Archived file count mismatch (manifest=${manifest.files.length}, actual=${actualSnapshot.files.length}).`,
    };
  }

  const actualByRel = new Map(actualSnapshot.files.map((f) => [f.relativePath, f]));
  for (const expected of manifest.files) {
    const actual = actualByRel.get(expected.relativePath);
    if (!actual) {
      return { ok: false, message: `Archived file missing: "${expected.relativePath}".` };
    }
    if (actual.size !== expected.size) {
      return {
        ok: false,
        message: `Archived file size mismatch for "${expected.relativePath}" (expected ${expected.size} B, got ${actual.size} B).`,
      };
    }
    if (actual.sha256 !== expected.sha256) {
      return {
        ok: false,
        message: `Archived file SHA-256 mismatch for "${expected.relativePath}".`,
      };
    }
  }

  if (actualSnapshot.inventorySha256 !== manifest.inventorySha256) {
    return { ok: false, message: 'Recovery archive inventory fingerprint mismatch.' };
  }

  if (expectedInventory) {
    if (
      actualSnapshot.files.length !== expectedInventory.files.length ||
      actualSnapshot.inventorySha256 !== expectedInventory.inventorySha256
    ) {
      return {
        ok: false,
        message: 'Verified archive contents do not match source incomplete staging contents.',
      };
    }
  }

  return { ok: true, manifest };
}

/**
 * Safely resolves an incomplete migration staging directory by:
 * 1. Validating strict path boundaries (rejecting traversal, symlinks, and self-inclusion).
 * 2. Refusing to delete staging if a promoted DB still has a pending receipt (`DATABASE_PROMOTED_RECEIPT_PENDING`).
 * 3. Creating a complete recovery archive of ALL staged files (DB, artifacts, manifest) outside staging.
 * 4. Writing a deterministic `archive-manifest.json` (relative path, size, SHA-256) and independently verifying every file.
 * 5. Preserving any previously verified archive on retry without overwriting or corrupting it.
 * 6. Removing the incomplete staging directory ONLY after the archive is completely written and independently verified.
 */
export function archiveAndClearIncompleteStaging(params: {
  targetDataRoot: string;
  incompleteStaging: IncompleteStagingInfo;
  archiveName?: string;
  allowPromotedDbReceiptPending?: boolean;
  hooks?: ArchiveIncompleteStagingHooks;
}): ArchiveIncompleteStagingResult {
  const { targetDataRoot, incompleteStaging } = params;

  // Guard against deleting staging when DB was already promoted and receipt is still pending
  if (
    !params.allowPromotedDbReceiptPending &&
    (incompleteStaging.databasePromoted ||
      incompleteStaging.stage === 'receipt_pending' ||
      incompleteStaging.errorCode === 'DATABASE_PROMOTED_RECEIPT_PENDING')
  ) {
    return {
      ok: false,
      code: 'DATABASE_PROMOTED_RECEIPT_PENDING',
      message:
        'Database was already promoted while migration receipt remained pending. Use finalizePromotedDatabaseReceipt() to verify the promoted database and finalize the receipt instead of clearing staging.',
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  const resolvedDataRoot = path.resolve(targetDataRoot);
  const stagingRoot = path.resolve(path.join(resolvedDataRoot, MIGRATION_STAGING_SUBDIR));
  const backupsRoot = path.resolve(path.join(resolvedDataRoot, BACKUPS_SUBDIR));
  const stagingDir = path.resolve(incompleteStaging.stagingDir);

  // Strict security checks: migrationId, staging containment, archive containment, no self-inclusion
  if (!/^[A-Za-z0-9._-]+$/.test(incompleteStaging.migrationId) || incompleteStaging.migrationId.includes('..')) {
    return {
      ok: false,
      code: 'ARCHIVE_SECURITY_VIOLATION',
      message: `Unsafe migrationId rejected: "${incompleteStaging.migrationId}".`,
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  if (!isStrictlyInsideDir(stagingRoot, stagingDir)) {
    return {
      ok: false,
      code: 'ARCHIVE_SECURITY_VIOLATION',
      message: 'Staging directory path escapes the Portable migration-staging boundary.',
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  const finalArchiveName = params.archiveName ?? `incomplete-migration-${incompleteStaging.migrationId}`;
  if (!/^[A-Za-z0-9._-]+$/.test(finalArchiveName) || finalArchiveName.includes('..')) {
    return {
      ok: false,
      code: 'ARCHIVE_SECURITY_VIOLATION',
      message: `Unsafe recovery archive directory name rejected: "${finalArchiveName}".`,
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  const archiveDir = path.resolve(path.join(backupsRoot, finalArchiveName));
  if (!isStrictlyInsideDir(backupsRoot, archiveDir) || isStrictlyInsideDir(stagingDir, archiveDir) || archiveDir === stagingDir) {
    return {
      ok: false,
      code: 'ARCHIVE_SECURITY_VIOLATION',
      message: 'Recovery archive destination violates path boundary or self-inclusion rules.',
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  // Step 1: Collect full inventory of source incomplete staging directory (blocking symlinks & traversal)
  const sourceInventory = collectSafeDirectoryInventory(stagingDir);
  if (!sourceInventory.ok) {
    return {
      ok: false,
      code: sourceInventory.code,
      message: sourceInventory.message,
      stagingPreserved: true,
      verifiedArchivePreserved: false,
    };
  }

  // Step 2: Check for existing archive directory (retry-safe idempotency vs collision fail-closed)
  let alreadyVerified = false;
  if (fs.existsSync(archiveDir)) {
    const existingCheck = verifyRecoveryArchive(archiveDir, {
      files: sourceInventory.files,
      inventorySha256: sourceInventory.inventorySha256,
    });
    if (existingCheck.ok && existingCheck.manifest.verified) {
      // Previously verified archive already exists and matches source staging byte-for-byte.
      // Never overwrite or mutate it; safely proceed to retry staging cleanup only.
      alreadyVerified = true;
    } else {
      return {
        ok: false,
        code: 'ARCHIVE_COLLISION',
        message: `Recovery archive destination "${finalArchiveName}" already exists and does not match a verified archive for this staging directory. Refusing to overwrite existing recovery archive.`,
        archiveDir,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }
  }

  // Step 3: Build & independently verify complete archive in a temporary sibling dir before promoting
  if (!alreadyVerified) {
    try {
      fs.mkdirSync(backupsRoot, { recursive: true });
    } catch (err) {
      return {
        ok: false,
        code: 'ARCHIVE_CREATION_FAILED',
        message: `Failed creating recovery backups directory: ${err instanceof Error ? err.message : String(err)}`,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }

    const tempArchiveDir = path.join(
      backupsRoot,
      `.archive-tmp-${incompleteStaging.migrationId}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
    );
    const snapshotRoot = path.join(tempArchiveDir, RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR);
    const tempManifestPath = path.join(tempArchiveDir, RECOVERY_ARCHIVE_MANIFEST_FILENAME);
    const copyArchiveFile = params.hooks?.copyArchiveFile ?? ((s: string, d: string) => fs.copyFileSync(s, d));

    try {
      fs.mkdirSync(snapshotRoot, { recursive: true });
      for (const entry of sourceInventory.files) {
        const srcAbs = path.join(stagingDir, ...entry.relativePath.split('/'));
        const dstAbs = path.join(snapshotRoot, ...entry.relativePath.split('/'));
        if (!isStrictlyInsideDir(snapshotRoot, dstAbs)) {
          throw new Error(`Archive destination escaped snapshot boundary for "${entry.relativePath}".`);
        }
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
        copyArchiveFile(srcAbs, dstAbs);
      }

      const archiveManifest: RecoveryArchiveManifest = {
        version: 1,
        migrationId: incompleteStaging.migrationId,
        createdAt: new Date().toISOString(),
        verified: false,
        sourceStagingDir: stagingDir,
        inventorySha256: sourceInventory.inventorySha256,
        fileCount: sourceInventory.files.length,
        totalBytes: sourceInventory.totalBytes,
        files: sourceInventory.files,
      };
      writeJsonAtomic(tempManifestPath, archiveManifest);
    } catch (err) {
      // Remove only incomplete temp archive; original staging remains 100% preserved
      try {
        if (fs.existsSync(tempArchiveDir)) fs.rmSync(tempArchiveDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return {
        ok: false,
        code: 'ARCHIVE_CREATION_FAILED',
        message: `Failed writing recovery archive: ${err instanceof Error ? err.message : String(err)}`,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }

    // Optional test hook before independent verification
    try {
      params.hooks?.beforeVerifyArchive?.(tempArchiveDir, tempManifestPath);
    } catch (err) {
      try {
        if (fs.existsSync(tempArchiveDir)) fs.rmSync(tempArchiveDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return {
        ok: false,
        code: 'ARCHIVE_VERIFICATION_FAILED',
        message: `Archive verification interrupted: ${err instanceof Error ? err.message : String(err)}`,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }

    // Step 4: Independently verify every archived file's existence, size, and SHA-256 against source staging
    const verification = verifyRecoveryArchive(tempArchiveDir, {
      files: sourceInventory.files,
      inventorySha256: sourceInventory.inventorySha256,
    });
    if (!verification.ok) {
      try {
        if (fs.existsSync(tempArchiveDir)) fs.rmSync(tempArchiveDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return {
        ok: false,
        code: 'ARCHIVE_VERIFICATION_FAILED',
        message: `Recovery archive failed independent verification (staging preserved untouched): ${verification.message}`,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }

    // Mark archive manifest verified and promote temp archive atomically into final archiveDir
    try {
      const verifiedManifest: RecoveryArchiveManifest = {
        ...verification.manifest,
        verified: true,
        verifiedAt: new Date().toISOString(),
      };
      writeJsonAtomic(tempManifestPath, verifiedManifest);
      if (fs.existsSync(archiveDir)) {
        throw new Error(`Archive destination "${finalArchiveName}" appeared before promotion.`);
      }
      fs.renameSync(tempArchiveDir, archiveDir);
    } catch (err) {
      try {
        if (fs.existsSync(tempArchiveDir)) fs.rmSync(tempArchiveDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      const isCollision = fs.existsSync(archiveDir);
      return {
        ok: false,
        code: isCollision ? 'ARCHIVE_COLLISION' : 'ARCHIVE_CREATION_FAILED',
        message: `Failed finalizing verified recovery archive: ${err instanceof Error ? err.message : String(err)}`,
        archiveDir: isCollision ? archiveDir : undefined,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }

    // Final post-rename sanity verification on the promoted archive
    const postPromoteVerify = verifyRecoveryArchive(archiveDir, {
      files: sourceInventory.files,
      inventorySha256: sourceInventory.inventorySha256,
    });
    if (!postPromoteVerify.ok || !postPromoteVerify.manifest.verified) {
      return {
        ok: false,
        code: 'ARCHIVE_VERIFICATION_FAILED',
        message: `Post-promotion archive check failed: ${postPromoteVerify.ok ? 'manifest not marked verified' : postPromoteVerify.message}`,
        archiveDir,
        stagingPreserved: true,
        verifiedArchivePreserved: false,
      };
    }
  }

  // Step 5: Remove incomplete staging ONLY after archive is completely written and independently verified
  const removeStagingDir = params.hooks?.removeStagingDir ?? ((d: string) => fs.rmSync(d, { recursive: true, force: true }));
  try {
    removeStagingDir(stagingDir);
    if (fs.existsSync(stagingRoot) && fs.readdirSync(stagingRoot).length === 0) {
      fs.rmdirSync(stagingRoot);
    }
  } catch (err) {
    return {
      ok: false,
      code: 'STAGING_CLEANUP_FAILED',
      message: `Recovery archive was verified at "${archiveDir}", but removing incomplete staging directory failed: ${err instanceof Error ? err.message : String(err)}`,
      archiveDir,
      stagingPreserved: true,
      verifiedArchivePreserved: true,
    };
  }

  return {
    ok: true,
    archiveDir,
    manifestPath: path.join(archiveDir, RECOVERY_ARCHIVE_MANIFEST_FILENAME),
    fileCount: sourceInventory.files.length,
    totalBytes: sourceInventory.totalBytes,
    inventorySha256: sourceInventory.inventorySha256,
    alreadyArchived: alreadyVerified,
    cleanupCompleted: true,
  };
}

/**
 * Safely finalizes a `DATABASE_PROMOTED_RECEIPT_PENDING` recovery state.
 *
 * Guarantees:
 * - Verifies that the promoted Portable SQLite database exists, passes SQLite integrity/FK/schema checks,
 *   AND matches the exact expected `stagedDbSha256` recorded in the migration manifest.
 * - If expected hash is missing or does not match the promoted database, FAILS CLOSED and preserves
 *   both the promoted database and all staging files untouched for manual recovery.
 * - Writes `migration-receipt.json` atomically and verifies it on disk before archiving & clearing staging.
 * - Safe to retry if receipt writing or staging cleanup fails.
 */
export function finalizePromotedDatabaseReceipt(params: {
  targetDataRoot: string;
  incompleteStaging: IncompleteStagingInfo;
  hooks?: {
    writeReceipt?: (receiptPath: string, receipt: MigrationReceipt) => void;
    archiveHooks?: ArchiveIncompleteStagingHooks;
  };
}): FinalizePromotedReceiptResult {
  const { targetDataRoot, incompleteStaging } = params;
  const portableDbPath = path.join(targetDataRoot, SQLITE_DB_FILENAME);
  const receiptPath = path.join(targetDataRoot, MIGRATION_RECEIPT_FILENAME);

  // 1. Read expected DB hash from staging manifest (fail closed if missing/ambiguous)
  let expectedDbSha256 = incompleteStaging.expectedDbSha256;
  let pendingReceipt = incompleteStaging.pendingReceipt;
  let artifactCount = pendingReceipt?.migratedArtifactCount ?? 0;

  if (fs.existsSync(incompleteStaging.manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(incompleteStaging.manifestPath, 'utf8')) as Partial<MigrationManifest>;
      expectedDbSha256 = parsed.stagedDbSha256 ?? expectedDbSha256;
      pendingReceipt = parsed.pendingReceipt ?? pendingReceipt;
      if (Array.isArray(parsed.artifactFiles)) {
        artifactCount = parsed.artifactFiles.length;
      }
    } catch {
      return {
        ok: false,
        code: 'PROMOTED_DB_MISMATCH',
        message: 'Cannot verify promoted database identity because the staging manifest is unreadable. Preserving all files for manual recovery.',
        preservedStaging: true,
        preservedPromotedDb: true,
      };
    }
  }

  if (!expectedDbSha256 || !/^[0-9a-f]{64}$/i.test(expectedDbSha256)) {
    return {
      ok: false,
      code: 'PROMOTED_DB_MISMATCH',
      message: 'Expected staged database SHA-256 hash is missing or ambiguous. Failing closed and preserving promoted database and staging files for manual recovery.',
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  if (!fs.existsSync(portableDbPath)) {
    return {
      ok: false,
      code: 'PROMOTED_DB_MISMATCH',
      message: 'Promoted Portable database file is missing while staging reports receipt pending. Failing closed and preserving all files.',
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  // 2. Verify promoted DB SHA-256 matches expected staged DB hash
  let actualDbSha256: string;
  try {
    actualDbSha256 = sha256File(portableDbPath);
  } catch (err) {
    return {
      ok: false,
      code: 'PROMOTED_DB_MISMATCH',
      message: `Unable to hash promoted Portable database: ${err instanceof Error ? err.message : String(err)}`,
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  if (actualDbSha256.toLowerCase() !== expectedDbSha256.toLowerCase()) {
    return {
      ok: false,
      code: 'PROMOTED_DB_MISMATCH',
      message: `Promoted Portable database SHA-256 mismatch (expected ${expectedDbSha256.slice(0, 12)}..., got ${actualDbSha256.slice(0, 12)}...). Failing closed and preserving all files for manual recovery.`,
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  // 3. Validate promoted SQLite DB integrity, FKs, and schema_migrations
  const dbValidation = validateSqliteDatabaseFile(portableDbPath);
  if (!dbValidation.ok) {
    return {
      ok: false,
      code: 'PORTABLE_DB_CORRUPT',
      message: `Promoted Portable database failed SQLite integrity validation: ${dbValidation.message}`,
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  // 4. Write & verify atomic completion receipt
  const receipt: MigrationReceipt = {
    version: 1,
    mode: 'copied-from-legacy',
    status: 'completed',
    migrationId: incompleteStaging.migrationId,
    completedAt: new Date().toISOString(),
    targetDataRoot,
    legacySourcePresent: true,
    legacyPreserved: true,
    databaseSha256: actualDbSha256,
    migratedArtifactCount: artifactCount,
    verifiedMigrationVersions: dbValidation.migrationVersions,
    verifiedRowCounts: dbValidation.rowCounts,
    externalProjectsMayRequireRelinking: true,
  };

  try {
    writeAndVerifyReceipt(receiptPath, receipt, params.hooks?.writeReceipt);
  } catch (err) {
    return {
      ok: false,
      code: 'DATABASE_PROMOTED_RECEIPT_PENDING',
      message: `Receipt finalization failed (promoted database and staging remain preserved for retry): ${err instanceof Error ? err.message : String(err)}`,
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  // 5. Archive & clear remaining staging directory (verified before removal)
  const archiveRes = archiveAndClearIncompleteStaging({
    targetDataRoot,
    incompleteStaging,
    allowPromotedDbReceiptPending: true,
    hooks: params.hooks?.archiveHooks,
  });

  if (!archiveRes.ok) {
    if (archiveRes.code === 'STAGING_CLEANUP_FAILED' && archiveRes.verifiedArchivePreserved && archiveRes.archiveDir) {
      return {
        ok: true,
        receipt,
        archiveDir: archiveRes.archiveDir,
        cleanupCompleted: false,
        cleanupWarning: archiveRes.message,
      };
    }
    return {
      ok: false,
      code: archiveRes.code === 'STAGING_CLEANUP_FAILED' ? 'VERIFICATION_FAILED' : archiveRes.code,
      message: `Receipt was verified on disk, but archiving remaining staging metadata failed: ${archiveRes.message}`,
      preservedStaging: true,
      preservedPromotedDb: true,
    };
  }

  return {
    ok: true,
    receipt,
    archiveDir: archiveRes.archiveDir,
    cleanupCompleted: true,
  };
}
