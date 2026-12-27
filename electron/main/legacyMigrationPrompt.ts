import {
  archiveAndClearIncompleteStaging,
  executeLegacyMigrationToPortable,
  finalizePromotedDatabaseReceipt,
  inspectPortableMigrationState,
  recordFreshPortableStart,
  resolveLegacyAppDataRoot,
  type ExecuteMigrationHooks,
} from '../../backend/storage/legacyDataMigration';

export interface MigrationDialogLike {
  showMessageBoxSync(options: {
    type?: 'none' | 'info' | 'error' | 'question' | 'warning';
    title: string;
    message: string;
    detail?: string;
    buttons: string[];
    defaultId?: number;
    cancelId?: number;
    noLink?: boolean;
  }): number;
  showErrorBox(title: string, content: string): void;
}

export interface PortableMigrationGateOptions {
  targetDataRoot: string;
  appDataDir: string;
  platform?: NodeJS.Platform;
  dialog: MigrationDialogLike;
  hooks?: ExecuteMigrationHooks;
  logger?: (message: string) => void;
}

export type PortableMigrationGateResult =
  | {
      proceed: true;
      outcome:
        | 'already_initialized'
        | 'fresh_no_legacy'
        | 'fresh_user_choice'
        | 'migrated_from_legacy'
        | 'recovered_and_migrated'
        | 'recovered_and_fresh'
        | 'recovered_receipt_finalized';
    }
  | {
      proceed: false;
      outcome: 'user_cancelled' | 'migration_failed' | 'portable_db_corrupt' | 'receipt_recovery_failed';
      message: string;
    };

function formatMegabytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Interactive native Electron dialog coordinator for W-04C Portable first-launch migration
 * and incomplete-staging recovery.
 *
 * Guarantees:
 * - Never auto-merges or auto-deletes legacy AppData.
 * - Never overwrites an existing Portable database.
 * - Blocks launching against a corrupt Portable DB or incomplete migration staging state.
 */
export function runPortableLegacyMigrationGate(
  options: PortableMigrationGateOptions,
): PortableMigrationGateResult {
  const platform = options.platform ?? process.platform;
  const legacyAppDataRoot = resolveLegacyAppDataRoot(options.appDataDir, platform);
  const logger = options.logger ?? ((msg: string) => console.info(`[PortableMigration] ${msg}`));

  const inspection = inspectPortableMigrationState({
    targetDataRoot: options.targetDataRoot,
    legacyAppDataRoot,
    platform,
  });

  if (inspection.action === 'none') {
    return { proceed: true, outcome: 'already_initialized' };
  }

  if (inspection.action === 'fresh_no_legacy') {
    recordFreshPortableStart({
      targetDataRoot: options.targetDataRoot,
      legacySourcePresent: false,
    });
    return { proceed: true, outcome: 'fresh_no_legacy' };
  }

  if (inspection.action === 'existing_portable_invalid') {
    logger(`Existing Portable database failed validation: ${inspection.validation.message}`);
    options.dialog.showErrorBox(
      'Portable Workspace Database Cannot Be Opened',
      'An existing database was found in this Portable data directory, but it failed SQLite integrity validation.\n\n' +
        'Startup was stopped safely. GameDev AI Workspace will NOT overwrite or replace your Portable database with AppData.\n\n' +
        'Action: Restore from your latest backup checkpoint or inspect the database file before relaunching.',
    );
    return {
      proceed: false,
      outcome: 'portable_db_corrupt',
      message: inspection.validation.message,
    };
  }

  if (inspection.action === 'recover_database_promoted_receipt_pending') {
    const staging = inspection.incompleteStaging;
    const choice = options.dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Portable Migration Receipt Pending',
      message: 'The migrated Portable database was promoted, but its completion receipt did not finish writing.',
      detail:
        'Both your promoted Portable database and the migration staging metadata have been preserved untouched.\n\n' +
        'GameDev AI Workspace can verify that the promoted database matches the exact SHA-256 hash recorded before promotion, finalize the completion receipt, and archive the staging metadata.\n\n' +
        'If verification does not match, startup will fail closed and preserve all files for manual recovery.',
      buttons: [
        'Verify Database & Finalize Receipt',
        'Exit Safely (Preserve All Files)',
      ],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });

    if (choice === 1) {
      return {
        proceed: false,
        outcome: 'user_cancelled',
        message: 'User exited safely while DATABASE_PROMOTED_RECEIPT_PENDING remains preserved.',
      };
    }

    const finalizeRes = finalizePromotedDatabaseReceipt({
      targetDataRoot: options.targetDataRoot,
      incompleteStaging: staging,
      hooks: options.hooks?.writeReceipt ? { writeReceipt: options.hooks.writeReceipt } : undefined,
    });

    if (!finalizeRes.ok) {
      logger(`Receipt finalization failed (${finalizeRes.code}): ${finalizeRes.message}`);
      options.dialog.showErrorBox(
        'Migration Receipt Recovery Failed',
        `Receipt finalization stopped safely (${finalizeRes.code}).\n\n` +
          `${finalizeRes.message}\n\n` +
          'Both your promoted Portable database and staging files have been preserved untouched for manual recovery.',
      );
      return {
        proceed: false,
        outcome: 'receipt_recovery_failed',
        message: finalizeRes.message,
      };
    }

    logger(`Verified promoted database and finalized migration receipt (${finalizeRes.receipt.migrationId}).`);
    return { proceed: true, outcome: 'recovered_receipt_finalized' };
  }

  if (inspection.action === 'recover_incomplete_staging') {
    const staging = inspection.incompleteStaging;
    const choice = options.dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Incomplete Portable Migration Detected',
      message: 'A previous migration into this Portable workspace did not complete.',
      detail:
        `Stopped at stage: ${staging.stage}.\n\n` +
        'Your original AppData installation has NOT been modified or deleted.\n\n' +
        'Choose how to proceed:\n' +
        '• Retry Copy from Legacy AppData — creates a SHA-256 verified recovery archive of incomplete staging files and runs a fresh verified copy.\n' +
        '• Start Fresh Portable Workspace — creates a SHA-256 verified recovery archive of incomplete staging files and opens an empty Portable workspace (AppData remains untouched).\n' +
        '• Exit Safely — closes without making changes.',
      buttons: [
        'Retry Copy from Legacy AppData',
        'Start Fresh Portable Workspace',
        'Exit Safely',
      ],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    if (choice === 2) {
      return {
        proceed: false,
        outcome: 'user_cancelled',
        message: 'User exited safely to preserve incomplete migration staging state.',
      };
    }

    const archiveRes = archiveAndClearIncompleteStaging({
      targetDataRoot: options.targetDataRoot,
      incompleteStaging: staging,
    });

    if (!archiveRes.ok) {
      logger(`Failed to safely archive incomplete staging (${archiveRes.code}): ${archiveRes.message}`);
      options.dialog.showErrorBox(
        'Unable to Archive Incomplete Staging Safely',
        `Incomplete staging could not be archived and verified safely (${archiveRes.code}).\n\n` +
          `${archiveRes.message}\n\n` +
          'Your incomplete staging files and original AppData have been preserved untouched. Startup was stopped safely.',
      );
      return {
        proceed: false,
        outcome: 'migration_failed',
        message: archiveRes.message,
      };
    }

    if (choice === 1) {
      recordFreshPortableStart({
        targetDataRoot: options.targetDataRoot,
        legacySourcePresent: true,
      });
      return { proceed: true, outcome: 'recovered_and_fresh' };
    }

    const retryRes = executeLegacyMigrationToPortable({
      legacyAppDataRoot,
      targetDataRoot: options.targetDataRoot,
      platform,
      hooks: options.hooks,
    });
    if (!retryRes.ok) {
      options.dialog.showErrorBox(
        'Portable Migration Retry Failed',
        `Migration could not be completed (${retryRes.code}).\n\n` +
          `${retryRes.message}\n\n` +
          'Your original AppData data was preserved untouched. Startup was stopped safely.',
      );
      return {
        proceed: false,
        outcome: 'migration_failed',
        message: retryRes.message,
      };
    }
    return { proceed: true, outcome: 'recovered_and_migrated' };
  }

  // action === 'prompt_user_choice'
  const summary = inspection.legacySummary;
  const choice = options.dialog.showMessageBoxSync({
    type: 'question',
    title: 'Initialize Portable Workspace Storage',
    message: 'Existing GameDev AI Workspace data was found in your user AppData folder.',
    detail:
      'Portable builds now store all persistent data independently inside their local "data" folder.\n\n' +
      `Detected legacy data: SQLite database (${formatMegabytes(summary.databaseSizeBytes)}) and ` +
      `${summary.artifactFileCount} workspace artifact file(s) (${formatMegabytes(summary.totalArtifactBytes)}).\n\n` +
      'Choose how to initialize this Portable workspace:\n\n' +
      'Option A — Start a Fresh Portable Workspace:\n' +
      'Creates a new, empty Portable database. Your existing AppData installation remains completely untouched.\n\n' +
      'Option B — Copy Existing Data into Portable:\n' +
      'Creates a verified, non-destructive copy of the database, Animation Studio artifacts, Unity rollback backups, and virtual Unity projects into this Portable folder.\n' +
      '• Your original AppData data is preserved and remains usable by installed versions.\n' +
      '• No Gemini credentials or Chromium caches are copied.\n' +
      '• After copying, Portable and installed workspaces operate independently.\n' +
      '• External Unity/Unreal project paths are not moved and may need to be relinked if opened on another computer or drive.',
    buttons: [
      'Start a Fresh Portable Workspace',
      'Copy Existing Data into Portable',
      'Exit Safely',
    ],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });

  if (choice === 2) {
    return {
      proceed: false,
      outcome: 'user_cancelled',
      message: 'User cancelled initial Portable workspace setup.',
    };
  }

  if (choice === 0) {
    recordFreshPortableStart({
      targetDataRoot: options.targetDataRoot,
      legacySourcePresent: true,
    });
    logger('Initialized fresh Portable workspace; legacy AppData preserved untouched.');
    return { proceed: true, outcome: 'fresh_user_choice' };
  }

  const migration = executeLegacyMigrationToPortable({
    legacyAppDataRoot,
    targetDataRoot: options.targetDataRoot,
    platform,
    hooks: options.hooks,
  });

  if (!migration.ok) {
    logger(`Portable migration failed at stage=${migration.stage} (${migration.code}).`);
    options.dialog.showErrorBox(
      'Portable Data Copy Failed',
      `Copying legacy data into the Portable workspace failed at stage "${migration.stage}" (${migration.code}).\n\n` +
        `${migration.message}\n\n` +
        'Your original AppData data was NOT modified or deleted, and incomplete staging data was preserved for safe retry on next launch.',
    );
    return {
      proceed: false,
      outcome: 'migration_failed',
      message: migration.message,
    };
  }

  logger(
    `Copied legacy workspace into Portable in ${migration.durationMs}ms (${migration.receipt.migratedArtifactCount} artifact file(s)). Legacy AppData preserved.`,
  );
  return { proceed: true, outcome: 'migrated_from_legacy' };
}
