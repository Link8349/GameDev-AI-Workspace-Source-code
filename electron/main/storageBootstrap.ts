import {
  computeDataRootLockId,
  resolveAppDataPaths,
  validatePortableDataRoot,
  type AppDataPathErrorCode,
  type PortableDataRootFsOps,
  type ResolvedAppDataPaths,
} from '../../backend/utils/appDataPaths';
import type { WalCheckpointResult } from '../../backend/database/sqliteDatabase';

export interface ElectronAppLike {
  readonly isPackaged: boolean;
  getPath(name: 'appData' | 'temp' | 'userData' | 'sessionData'): string;
  setPath(name: 'userData' | 'sessionData', value: string): void;
  requestSingleInstanceLock(additionalData?: Record<string, unknown>): boolean;
  exit(exitCode?: number): void;
  quit(): void;
}

export interface ElectronDialogLike {
  showErrorBox(title: string, content: string): void;
}

export interface StorageBootstrapOptions {
  app: ElectronAppLike;
  dialog: ElectronDialogLike;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  execPath?: string;
  fsOps?: PortableDataRootFsOps;
  randomId?: () => string;
  pid?: number;
  logger?: (message: string) => void;
}

export type StorageBootstrapResult =
  | {
      ok: true;
      paths: ResolvedAppDataPaths;
      lockId: string;
      createdDataRoot: boolean;
    }
  | {
      ok: false;
      reason: 'resolution_failed' | 'validation_failed' | 'single_instance_exists';
      errorCode?: AppDataPathErrorCode;
      message: string;
      lockId?: string;
    };

function formatStartupErrorDialog(code: AppDataPathErrorCode, rawMessage: string): {
  title: string;
  body: string;
} {
  switch (code) {
    case 'PORTABLE_NETWORK_SHARE_UNSUPPORTED':
      return {
        title: 'Portable Storage Unsupported on Network Share',
        body:
          'GameDev AI Workspace Portable cannot run directly from a UNC network share because local SQLite WAL storage requires a local or removable drive.\n\n' +
          'Action: Copy the Portable executable to a local folder (for example D:\\Tools\\GameDev) or a writable USB drive and launch it again.\n\n' +
          'Startup was stopped safely without modifying AppData.',
      };
    case 'AMBIGUOUS_TEMP_EXTRACTION':
      return {
        title: 'Unable to Confirm Portable Storage Location',
        body:
          'GameDev AI Workspace detected that it was launched from a temporary extraction directory without valid Portable environment variables.\n\n' +
          'Action: Launch the original Portable executable directly from its folder rather than from a temporary extraction path.\n\n' +
          'Startup was stopped safely to prevent writing data into a temporary folder or AppData.',
      };
    case 'PORTABLE_DATA_ROOT_UNWRITABLE':
    case 'PORTABLE_DATA_ROOT_INVALID':
      return {
        title: 'Application Data Directory Is Not Writable',
        body:
          `${rawMessage}\n\n` +
          'Action: Verify folder permissions, check that the drive is writable and has free space, or move the Portable executable to a user-writable folder.\n\n' +
          'Startup was stopped safely without falling back to another storage directory.',
      };
    default:
      return {
        title: 'Unable to Initialize Application Storage',
        body:
          `${rawMessage}\n\n` +
          'Startup was stopped safely without modifying or falling back to another storage directory.',
      };
  }
}

/**
 * Synchronously executes the mandatory W-04B early initialization sequence:
 * 1. Read packaging state & Portable environment signals.
 * 2. Resolve distribution and storage paths via W-04A.
 * 3. Validate the selected data root with an exclusive write/fsync/close/unlink probe.
 * 4. Configure Electron `userData` and `sessionData` paths BEFORE `requestSingleInstanceLock()`
 *    and BEFORE `app.whenReady()`.
 * 5. Acquire a data-root-scoped single-instance lock.
 *
 * Fails closed on any resolution or writability error via native error dialog + `app.exit(1)`.
 * Never silently falls back to AppData or logs sensitive environment values.
 */
export function bootstrapElectronStorageAndLock(
  options: StorageBootstrapOptions,
): StorageBootstrapResult {
  const { app, dialog } = options;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const logger = options.logger ?? ((msg: string) => console.error(`[StorageBootstrap] ${msg}`));

  let appDataDir: string | undefined;
  try {
    appDataDir = app.getPath('appData');
  } catch {
    appDataDir = undefined;
  }

  let tempDir: string | undefined;
  try {
    tempDir = app.getPath('temp');
  } catch {
    tempDir = undefined;
  }

  const resolved = resolveAppDataPaths({
    isPackaged: app.isPackaged,
    platform,
    env,
    execPath,
    tempDir,
    appDataDir,
  });

  if (!resolved.ok) {
    const formatted = formatStartupErrorDialog(resolved.code, resolved.message);
    logger(`Storage resolution failed (${resolved.code}). Exiting safely without fallback.`);
    dialog.showErrorBox(formatted.title, formatted.body);
    app.exit(1);
    return {
      ok: false,
      reason: 'resolution_failed',
      errorCode: resolved.code,
      message: resolved.message,
    };
  }

  const validation = validatePortableDataRoot({
    dataRoot: resolved.dataRoot,
    platform,
    createIfMissing: true,
    fsOps: options.fsOps,
    randomId: options.randomId,
    pid: options.pid,
  });

  if (!validation.ok) {
    const formatted = formatStartupErrorDialog(validation.code, validation.message);
    logger(
      `Data root validation failed for mode=${resolved.mode} (${validation.code}${validation.osCode ? `/${validation.osCode}` : ''}). Exiting safely without fallback.`,
    );
    dialog.showErrorBox(formatted.title, formatted.body);
    app.exit(1);
    return {
      ok: false,
      reason: 'validation_failed',
      errorCode: validation.code,
      message: validation.message,
    };
  }

  // Configure Electron userData and sessionData BEFORE single-instance lock and app.whenReady()
  app.setPath('userData', resolved.dataRoot);
  app.setPath('sessionData', resolved.sessionDataDir);

  const lockId = computeDataRootLockId(resolved.dataRoot, platform);
  const lockAcquired = app.requestSingleInstanceLock({
    lockId,
    mode: resolved.mode,
  });

  if (!lockAcquired) {
    logger(`Single-instance lock already held for mode=${resolved.mode} lockId=${lockId}. Quitting duplicate instance.`);
    app.quit();
    return {
      ok: false,
      reason: 'single_instance_exists',
      lockId,
      message: `Another GameDev AI Workspace instance is already using this ${resolved.mode} data directory.`,
    };
  }

  return {
    ok: true,
    paths: resolved,
    lockId,
    createdDataRoot: validation.createdDirectory,
  };
}

export interface ShutdownDatabaseLike {
  close(options?: { checkpointMode?: 'PASSIVE' | 'TRUNCATE' | 'NONE' }): WalCheckpointResult | null;
}

export interface ShutdownAgentsLike {
  cancelAll(): number;
}

export interface SafeShutdownControllerOptions {
  getDatabase: () => ShutdownDatabaseLike | null;
  getGeminiAdapter?: () => ShutdownAgentsLike | null;
  onStopConsumers?: () => void | Promise<void>;
  logger?: (message: string) => void;
}

export interface SafeShutdownReport {
  alreadyCompleted: boolean;
  reason: string;
  cancelledAgents: number;
  checkpointResult: WalCheckpointResult | null;
  databaseClosed: boolean;
  errorMessage: string | null;
}

export interface SafeShutdownController {
  isShuttingDown(): boolean;
  isCompleted(): boolean;
  assertOperationsAllowed(): void;
  shutdown(reason: string): Promise<SafeShutdownReport>;
}

/**
 * Coordinates safe Electron shutdown:
 * 1. Prevents new operations from starting once shutdown begins.
 * 2. Cancels active agent child processes cleanly while preserving interrupted-task DB records for startup recovery.
 * 3. Runs any active consumer cleanup hooks.
 * 4. Executes a safe PASSIVE WAL checkpoint (never forces TRUNCATE while active readers/writers remain) and closes SQLite.
 * 5. Handles re-entrant quit signals idempotently so Electron exits only after shutdown work finishes.
 */
export function createSafeShutdownController(
  options: SafeShutdownControllerOptions,
): SafeShutdownController {
  const logger = options.logger ?? ((msg: string) => console.warn(`[SafeShutdown] ${msg}`));
  let shuttingDown = false;
  let completed = false;
  let inFlightPromise: Promise<SafeShutdownReport> | null = null;
  let lastReport: SafeShutdownReport | null = null;

  return {
    isShuttingDown(): boolean {
      return shuttingDown;
    },

    isCompleted(): boolean {
      return completed;
    },

    assertOperationsAllowed(): void {
      if (shuttingDown || completed) {
        throw new Error('Application shutdown is in progress; new operations cannot be started.');
      }
    },

    shutdown(reason: string): Promise<SafeShutdownReport> {
      if (completed && lastReport) {
        return Promise.resolve({ ...lastReport, alreadyCompleted: true });
      }
      if (inFlightPromise) {
        return inFlightPromise;
      }

      shuttingDown = true;
      inFlightPromise = (async (): Promise<SafeShutdownReport> => {
        let cancelledAgents = 0;
        let checkpointResult: WalCheckpointResult | null = null;
        let databaseClosed = false;
        let errorMessage: string | null = null;

        try {
          const adapter = options.getGeminiAdapter?.() ?? null;
          if (adapter) {
            cancelledAgents = adapter.cancelAll();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger(`Error cancelling active agent processes during shutdown (${reason}): ${msg}`);
          errorMessage = msg;
        }

        try {
          if (options.onStopConsumers) {
            await options.onStopConsumers();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger(`Error stopping database consumers during shutdown (${reason}): ${msg}`);
          errorMessage = errorMessage ? `${errorMessage}; ${msg}` : msg;
        }

        try {
          const db = options.getDatabase();
          if (db) {
            checkpointResult = db.close({ checkpointMode: 'PASSIVE' });
            databaseClosed = true;
            if (checkpointResult && !checkpointResult.completed && !checkpointResult.skipped) {
              logger(`Shutdown WAL checkpoint did not fully flush (${checkpointResult.reason ?? 'partial'}): ${checkpointResult.message}`);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger(`Unexpected SQLite shutdown error (${reason}); existing recovery rules preserved: ${msg}`);
          errorMessage = errorMessage ? `${errorMessage}; ${msg}` : msg;
        } finally {
          completed = true;
        }

        lastReport = {
          alreadyCompleted: false,
          reason,
          cancelledAgents,
          checkpointResult,
          databaseClosed,
          errorMessage,
        };
        return lastReport;
      })();

      return inFlightPromise;
    },
  };
}
