import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import type {
  ApproveExecutionPlanInput,
  CancelExecutionTaskInput,
  CreateExecutionTaskInput,
  CreateWorktreeInput,
  EngineType,
  ExecuteExecutionTaskInput,
  ExecutionEnvironmentSnapshot,
  ExecutionExpectedOutcome,
  ExecutionFileLockRecord,
  ExecutionFileSnapshotRecord,
  ExecutionMode,
  ExecutionOperationKind,
  ExecutionProviderId,
  ExecutionReplayResult,
  ExecutionRollbackResult,
  ExecutionState,
  ExecutionTaskDetail,
  ExecutionTaskRecord,
  ExecutionToolCallRecord,
  ExecutionValidationCriterion,
  ExecutionVerificationCheckResult,
  ExecutionVerificationReport,
  ExecutionWorkspaceSnapshot,
  ExternalChangeDetectionResult,
  ManagedWorktreeRecord,
  NormalizedExecutionEvent,
  NormalizedExecutionEventType,
  OrcaDiagnosticsReport,
  PlannedExecutionStep,
  ProjectStateFingerprint,
  ProviderHealthReport,
  ProviderSessionRecord,
  ProviderSwitchAuditRecord,
  RemoveWorktreeInput,
  ReplayExecutionTaskInput,
  RevalidateExecutionTaskInput,
  ReviseExecutionPlanInput,
  RollbackExecutionTaskInput,
  SwitchTaskProviderInput,
  SwitchTaskProviderResult,
  TeamRole,
  WorktreeConflictWarning,
} from '../../shared/types';
import { normalizeGeminiCliModel } from '../agent/geminiAdapter';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import { PathBoundaryError, resolveWithinProject } from '../filesystem/pathBoundary';
import type { GitService } from '../git/gitService';
import type { RecoveryService } from '../history/recoveryService';
import type { TeamCollaborationService } from '../team/teamService';
import { NativeGeminiExecutionProvider } from './nativeGeminiProvider';
import {
  MINIMUM_SUPPORTED_ORCA_VERSION,
  OrcaGeminiExecutionProvider,
} from './orcaCliProvider';
import { ExecutionProviderRegistry, ProviderSelectionError } from './providerInterface';
import {
  compareProjectFingerprints,
  computeExecutionPlanHash,
  computeProjectStateFingerprint,
  createSeededRng,
  sha256Text,
} from './stateFingerprint';
import {
  InvalidExecutionStateTransitionError,
  assertValidExecutionTransition,
} from './stateMachine';

const execFileAsync = promisify(execFile);

export const DETERMINISM_HONESTY_NOTICE =
  'Strict Deterministic Mode enforces explicit plans, pinned project fingerprints, fixed seeds, locked file scopes, and verified tool execution. It significantly improves reproducibility and auditability at the execution layer, but cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.';

export const SENSITIVE_EXECUTION_OPERATIONS: ReadonlySet<ExecutionOperationKind> = new Set([
  'file_delete',
  'shell_command',
  'dependency_install',
  'git_commit',
  'git_branch',
  'git_revert',
  'config_change',
]);

export const NON_IDEMPOTENT_SIDE_EFFECT_OPERATIONS: ReadonlySet<ExecutionOperationKind> = new Set([
  'file_delete',
  'shell_command',
  'dependency_install',
  'git_commit',
  'git_branch',
  'git_revert',
]);

export const DEFAULT_ALLOWED_OPERATIONS: ExecutionOperationKind[] = [
  'file_read',
  'file_create',
  'file_modify',
  'file_rename',
  'config_change',
];

export const DEFAULT_RESTRICTED_OPERATIONS: ExecutionOperationKind[] = [
  'file_delete',
  'shell_command',
  'dependency_install',
  'git_commit',
  'git_branch',
  'git_revert',
];

const BLOCKED_SHELL_EXECUTABLES = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'wscript',
  'wscript.exe',
  'cscript',
  'cscript.exe',
  'mshta',
  'mshta.exe',
  'rundll32',
  'rundll32.exe',
]);

const FORBIDDEN_EXECUTION_FLAGS = [
  '--yolo',
  '--skip-approval',
  '--dangerously-skip-permissions',
  '--bypass-permissions',
  '--enable-lan',
  '--allow-remote',
  '--bind-all',
  '--expose-network',
  '--enable-player-pipeline',
];

export function isUnityCSharpScriptPath(relativePath: string): boolean {
  return relativePath.trim().toLowerCase().endsWith('.cs');
}

export function isUnityEditorScriptPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  return normalized.endsWith('.cs') && /(?:^|\/)editor\//.test(normalized);
}

/**
 * Validates executables and arguments for generic `shell_command` steps and `command_test`
 * verification criteria so neither path can bypass Unity CLI approval, invoke `unity command script eval`,
 * launch interactive shell wrappers, or bind Unity Pipeline to non-localhost addresses.
 */
export function validateExecutionCommandSafety(
  command: string,
  args: readonly string[],
): { ok: true } | { ok: false; reason: string } {
  const trimmedCmd = command.trim();
  if (!trimmedCmd) {
    return { ok: false, reason: 'Command executable must not be empty.' };
  }
  if (/[\0\r\n]/.test(trimmedCmd)) {
    return { ok: false, reason: 'Command executable contains invalid control characters.' };
  }
  const baseName = path.basename(trimmedCmd).toLowerCase();
  if (BLOCKED_SHELL_EXECUTABLES.has(baseName)) {
    return {
      ok: false,
      reason: `Raw shell interpreter "${baseName}" is blocked in execution and verification commands to prevent command injection and approval bypass.`,
    };
  }

  const normalizedArgs = args.map((a) => String(a));
  for (let i = 0; i < normalizedArgs.length; i += 1) {
    const arg = normalizedArgs[i];
    if (/[\0\r\n]/.test(arg)) {
      return { ok: false, reason: 'Command argument contains NUL or newline characters.' };
    }
    const lower = arg.trim().toLowerCase();
    for (const flag of FORBIDDEN_EXECUTION_FLAGS) {
      if (lower === flag || lower.startsWith(`${flag}=`)) {
        return { ok: false, reason: `Forbidden security-bypass flag "${arg}" is blocked.` };
      }
    }
    if (
      (lower === '--bind' || lower === '-b' || lower === '--host') &&
      normalizedArgs[i + 1] &&
      /^(0\.0\.0\.0|::|\*)$/i.test(normalizedArgs[i + 1].trim())
    ) {
      return { ok: false, reason: 'Non-loopback network binding flags are blocked.' };
    }
    if (/^--(?:bind|host)=(0\.0\.0\.0|::|\*)$/i.test(lower)) {
      return { ok: false, reason: 'Non-loopback network binding flags are blocked.' };
    }
  }

  // Block `unity command script eval` and unauthorized direct `unity` mutations in generic execution paths
  const isUnityBinary = baseName === 'unity' || baseName === 'unity.exe' || baseName === 'unity.cmd';
  const joinedLower = [baseName, ...normalizedArgs.map((a) => a.trim().toLowerCase())].join(' ');
  if (/\bcommand\s+script\s+eval\b/.test(joinedLower)) {
    return {
      ok: false,
      reason:
        'Arbitrary C# execution via `unity command script eval` is permanently disabled across all execution paths.',
    };
  }
  if (isUnityBinary) {
    const sub = normalizedArgs[0]?.trim().toLowerCase() ?? '';
    const readOnlyUnitySub = new Set(['--version', '--help', 'editors', 'modules', 'auth', 'license', 'status']);
    if (!readOnlyUnitySub.has(sub)) {
      return {
        ok: false,
        reason:
          `Consequential Unity CLI command "unity ${sub}" cannot run through generic command execution; it must use the dedicated main-process Unity approval workflow.`,
      };
    }
  }

  return { ok: true };
}

export class ExecutionAuthorizationError extends Error {
  public readonly code:
    | 'ROLE_DENIED'
    | 'OPERATION_RESTRICTED'
    | 'UNPLANNED_MODIFICATION'
    | 'SENSITIVE_APPROVAL_REQUIRED'
    | 'PATH_BOUNDARY'
    | 'CONFLICT_LOCKED'
    | 'STATE_DRIFT'
    | 'PLAN_TAMPERED'
    | 'COMMAND_DENIED'
    | 'INVALID_STATE';

  constructor(code: ExecutionAuthorizationError['code'], message: string) {
    super(message);
    this.name = 'ExecutionAuthorizationError';
    this.code = code;
  }
}

export interface ExecutionFileAccessor {
  mode: 'disk' | 'virtual';
  projectRoot: string;
  listAllRelativePaths(): string[];
  exists(relativePath: string): boolean;
  read(relativePath: string): string;
  write(relativePath: string, content: string): void;
  delete(relativePath: string): void;
  rename(fromRelativePath: string, toRelativePath: string): void;
  exportVirtualFiles?(): Record<string, string>;
}

/**
 * Real local filesystem accessor bounded strictly by resolveWithinProject.
 */
export class DiskExecutionFileAccessor implements ExecutionFileAccessor {
  public readonly mode = 'disk' as const;
  public readonly projectRoot: string;

  constructor(projectRoot: string) {
    this.projectRoot = path.resolve(projectRoot);
  }

  public listAllRelativePaths(): string[] {
    const results: string[] = [];
    const ignored = new Set([
      '.git',
      'Library',
      'Temp',
      'Obj',
      'Logs',
      'UserSettings',
      'Intermediate',
      'Saved',
      'Binaries',
      'DerivedDataCache',
      'node_modules',
    ]);

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (ignored.has(entry.name)) continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          results.push(path.relative(this.projectRoot, abs).split(path.sep).join('/'));
        }
      }
    };
    walk(this.projectRoot);
    return results.sort();
  }

  public exists(relativePath: string): boolean {
    const { absolutePath } = resolveWithinProject(this.projectRoot, relativePath);
    return fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
  }

  public read(relativePath: string): string {
    const { absolutePath } = resolveWithinProject(this.projectRoot, relativePath);
    return fs.readFileSync(absolutePath, 'utf8');
  }

  public write(relativePath: string, content: string): void {
    const { absolutePath } = resolveWithinProject(this.projectRoot, relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content, 'utf8');
  }

  public delete(relativePath: string): void {
    const { absolutePath } = resolveWithinProject(this.projectRoot, relativePath);
    if (fs.existsSync(absolutePath)) {
      fs.unlinkSync(absolutePath);
    }
  }

  public rename(fromRelativePath: string, toRelativePath: string): void {
    const src = resolveWithinProject(this.projectRoot, fromRelativePath);
    const dst = resolveWithinProject(this.projectRoot, toRelativePath);
    fs.mkdirSync(path.dirname(dst.absolutePath), { recursive: true });
    fs.renameSync(src.absolutePath, dst.absolutePath);
  }
}

/**
 * In-memory virtual file accessor for Browser Preview execution via the Express Hub.
 * Enforces the exact same path boundary rules as DiskExecutionFileAccessor.
 */
export class VirtualExecutionFileAccessor implements ExecutionFileAccessor {
  public readonly mode = 'virtual' as const;
  public readonly projectRoot = '/virtual-workspace-root';
  private readonly files: Map<string, string>;

  constructor(initialFiles: Record<string, string>) {
    this.files = new Map();
    for (const [k, v] of Object.entries(initialFiles)) {
      const normalized = this.validatePath(k);
      this.files.set(normalized, v);
    }
  }

  private validatePath(relativePath: string): string {
    const { normalizedRelative } = resolveWithinProject(this.projectRoot, relativePath, {
      checkSymlinks: false,
    });
    return normalizedRelative;
  }

  public listAllRelativePaths(): string[] {
    return Array.from(this.files.keys()).sort();
  }

  public exists(relativePath: string): boolean {
    const norm = this.validatePath(relativePath);
    return this.files.has(norm);
  }

  public read(relativePath: string): string {
    const norm = this.validatePath(relativePath);
    const val = this.files.get(norm);
    if (val === undefined) throw new Error(`File not found: ${norm}`);
    return val;
  }

  public write(relativePath: string, content: string): void {
    const norm = this.validatePath(relativePath);
    this.files.set(norm, content);
  }

  public delete(relativePath: string): void {
    const norm = this.validatePath(relativePath);
    this.files.delete(norm);
  }

  public rename(fromRelativePath: string, toRelativePath: string): void {
    const src = this.validatePath(fromRelativePath);
    const dst = this.validatePath(toRelativePath);
    const content = this.files.get(src);
    if (content === undefined) throw new Error(`Source file not found: ${src}`);
    this.files.delete(src);
    this.files.set(dst, content);
  }

  public exportVirtualFiles(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.files.entries()) {
      out[k] = v;
    }
    return out;
  }
}

export interface DirectToolCallInput {
  taskId: string;
  stepId: string;
  actorMemberId: string;
  idempotencyKey: string;
  operationType: ExecutionOperationKind;
  toolName: string;
  targetPath: string;
  secondaryPath?: string;
  proposedContent?: string;
  commandArgs?: string[];
  accessor: ExecutionFileAccessor;
}

export interface ExecutionContextResolver {
  resolveAccessor(projectId: string, virtualFiles?: Record<string, string>): ExecutionFileAccessor;
  resolveProjectMeta(projectId: string): {
    engineType: EngineType;
    engineVersion: string;
    rootPath: string | null;
    gitBranch: string | null;
  };
}

/**
 * Centralized backend controller for the Deterministic Agent Execution Framework.
 * Enforces execution modes, strict state machine transitions, RBAC, path boundaries,
 * idempotency keys, project state fingerprinting, multi-agent lock consistency,
 * post-task verification, safe rollback, crash recovery, and audited replay.
 */
export class DeterministicExecutionController {
  private readonly db: WorkspaceDatabase;
  private readonly teamService?: TeamCollaborationService;
  private readonly gitService?: GitService;
  private readonly recoveryService?: RecoveryService;
  private readonly resolver: ExecutionContextResolver;
  private readonly providerRegistry: ExecutionProviderRegistry;

  constructor(deps: {
    db: WorkspaceDatabase;
    teamService?: TeamCollaborationService;
    gitService?: GitService;
    recoveryService?: RecoveryService;
    resolver: ExecutionContextResolver;
    providerRegistry?: ExecutionProviderRegistry;
  }) {
    this.db = deps.db;
    this.teamService = deps.teamService;
    this.gitService = deps.gitService;
    this.recoveryService = deps.recoveryService;
    this.resolver = deps.resolver;

    if (deps.providerRegistry) {
      this.providerRegistry = deps.providerRegistry;
    } else {
      const registry = new ExecutionProviderRegistry();
      registry.register(new NativeGeminiExecutionProvider());
      registry.register(new OrcaGeminiExecutionProvider({ db: deps.db }));
      this.providerRegistry = registry;
    }
  }

  public getProviderRegistry(): ExecutionProviderRegistry {
    return this.providerRegistry;
  }

  public async getOrcaDiagnostics(): Promise<OrcaDiagnosticsReport> {
    const provider = this.providerRegistry.get('orca_gemini');
    if (provider instanceof OrcaGeminiExecutionProvider) {
      const report = await provider.getDiagnostics();
      // Refresh registry health cache alongside diagnostics
      await this.providerRegistry.checkProviderHealth('orca_gemini');
      return report;
    }
    const health = provider ? await this.providerRegistry.checkProviderHealth('orca_gemini') : null;
    return {
      installed: Boolean(health?.executablePath),
      executablePath: health?.executablePath ?? null,
      version: health?.version ?? null,
      minimumSupportedVersion: MINIMUM_SUPPORTED_ORCA_VERSION,
      versionSupported: Boolean(health?.available),
      runtimeConnected: Boolean(health?.connected),
      geminiAgentInstalled: Boolean(health?.available),
      permissionMode: 'unknown',
      yoloFlagBlocked: true,
      approvalEnforcementLevel: health?.approvalEnforcementLevel ?? 'INSUFFICIENT',
      executionTrustLevel: health?.executionTrustLevel ?? 'UNVERIFIED',
      capabilities: health?.capabilities ?? {
        agentLaunch: 'UNVERIFIED',
        structuredOutput: 'UNVERIFIED',
        sessionInspection: 'UNVERIFIED',
        sessionMessaging: 'UNVERIFIED',
        sessionTermination: 'UNVERIFIED',
        terminalControl: 'UNVERIFIED',
        worktreeManagement: 'UNVERIFIED',
        filesystemOperationControl: 'UNVERIFIED',
        approvalEnforcement: 'UNVERIFIED',
        operationLogging: 'UNVERIFIED',
        verificationIntegration: 'UNVERIFIED',
        replaySupport: 'UNVERIFIED',
        recoverySupport: 'UNVERIFIED',
      },
      supportedCommands: [],
      permissionWarnings: health?.warnings ?? ['Orca CLI provider is not configured.'],
      diagnostics: ['Custom or unavailable Orca provider descriptor is active.'],
      unavailableReason: health?.unavailableReason ?? 'Orca CLI provider is not configured.',
      checkedAt: new Date().toISOString(),
    };
  }

  public async testOrcaConnection(): Promise<OrcaDiagnosticsReport> {
    const diag = await this.getOrcaDiagnostics();
    const health = await this.providerRegistry.checkProviderHealth('orca_gemini');
    try {
      this.db.insertProviderHealthCheck(`phc_${crypto.randomUUID()}`, health);
    } catch {
      // Non-fatal health audit failure
    }
    return diag;
  }

  public async openOrcaApp(): Promise<{
    opened: boolean;
    message: string;
    diagnostics: OrcaDiagnosticsReport;
  }> {
    const provider = this.providerRegistry.get('orca_gemini');
    if (provider instanceof OrcaGeminiExecutionProvider) {
      const result = await provider.openExternalApp();
      await this.providerRegistry.checkProviderHealth('orca_gemini');
      return result;
    }
    const diagnostics = await this.getOrcaDiagnostics();
    return {
      opened: false,
      message: 'Orca CLI adapter is not active; cannot invoke `orca open`.',
      diagnostics,
    };
  }

  /**
   * Detects external file or Git modifications made outside the approved execution path
   * (e.g., direct edits inside an Orca terminal/session or manual disk edits).
   * External changes NEVER automatically inherit prior approvals.
   */
  public async detectExternalChanges(
    taskId: string,
    virtualFiles?: Record<string, string>,
  ): Promise<ExternalChangeDetectionResult> {
    const task = this.requireTask(taskId);
    const accessor = this.resolver.resolveAccessor(task.projectId, virtualFiles);
    const projectMeta = this.resolver.resolveProjectMeta(task.projectId);
    const snapshots = this.db.listExecutionSnapshots(task.id);
    const latestSnapshotByPath = new Map<string, ExecutionFileSnapshotRecord>();
    for (const snap of snapshots) {
      latestSnapshotByPath.set(snap.relativePath, snap);
    }

    const currentFingerprint = await this.captureFingerprint(
      task.projectId,
      accessor,
      task.targetFiles,
      projectMeta,
    );

    const drift = compareProjectFingerprints(task.projectStateFingerprint, currentFingerprint, {
      ignorePaths: new Set(latestSnapshotByPath.keys()),
    });

    const modifiedFiles = new Set<string>(drift.changedFiles);

    // Also inspect files already mutated by this task: if their current disk hash differs from
    // the approved post-operation snapshot hash, an external actor edited them out-of-band!
    for (const [relPath, snap] of latestSnapshotByPath.entries()) {
      const existsNow = accessor.exists(relPath);
      if (snap.afterSha256 === null) {
        if (existsNow) {
          modifiedFiles.add(relPath);
        }
      } else {
        if (!existsNow) {
          modifiedFiles.add(relPath);
        } else {
          const liveHash = sha256Text(accessor.read(relPath));
          if (liveHash !== snap.afterSha256) {
            modifiedFiles.add(relPath);
          }
        }
      }
    }

    // Check untracked / unexpected new files outside approved targetFiles
    const baselinePaths = new Set(task.projectStateFingerprint.fileHashes.map((f) => f.relativePath));
    const targetSet = new Set(task.targetFiles);
    const untrackedFiles = currentFingerprint.uncommittedFiles.filter(
      (f) => !targetSet.has(f) && !baselinePaths.has(f),
    );

    const gitDriftDetected =
      currentFingerprint.gitCommit !== task.projectStateFingerprint.gitCommit ||
      currentFingerprint.gitBranch !== task.projectStateFingerprint.gitBranch;

    const modifiedList = Array.from(modifiedFiles).sort();
    const hasExternalChanges = modifiedList.length > 0 || untrackedFiles.length > 0 || gitDriftDetected;
    const checkedAt = new Date().toISOString();

    const summary = hasExternalChanges
      ? `External changes detected outside approved execution path (${modifiedList.length} modified file(s), ${untrackedFiles.length} untracked file(s), gitDrift=${gitDriftDetected}). External changes do not inherit existing approvals.`
      : 'No external changes detected; workspace state matches pinned task baseline and approved snapshots.';

    if (hasExternalChanges) {
      this.recordProviderEvent(task, 'FILE_CHANGED', 'blocked', {
        fileRefs: [...modifiedList, ...untrackedFiles].slice(0, 20),
        gitRef: currentFingerprint.gitCommit,
        confirmed: true,
        rawPayload: {
          externalModification: true,
          modifiedFiles: modifiedList,
          untrackedFiles,
          gitDriftDetected,
        },
      });
    }

    return {
      taskId: task.id,
      hasExternalChanges,
      modifiedFiles: modifiedList,
      untrackedFiles,
      baselineFingerprintHash: task.projectStateFingerprint.fingerprintHash,
      currentFingerprintHash: currentFingerprint.fingerprintHash,
      gitDriftDetected,
      summary,
      checkedAt,
    };
  }

  /**
   * Safe reconciled provider switching (Master Spec Section 7A):
   * 1. Inspects active sessions & blocks if previous provider state is unknown/unconfirmed.
   * 2. Stops/detaches previous active session cleanly.
   * 3. Captures live filesystem/Git state & external changes.
   * 4. Validates target provider (fail-closed, zero silent fallback).
   * 5. Increments attemptNumber, invalidates prior approvals & locks, and transitions
   *    safely to AWAITING_APPROVAL so the new provider requires explicit user approval.
   */
  public async switchTaskProvider(input: SwitchTaskProviderInput): Promise<SwitchTaskProviderResult> {
    const task = this.requireTask(input.taskId);
    const role = this.resolveMemberRole(task.projectId, input.actorMemberId);
    if (role === 'reviewer') {
      throw new ExecutionAuthorizationError(
        'ROLE_DENIED',
        'Reviewer role is read-only and cannot switch task execution providers.',
      );
    }

    if (task.state === 'COMPLETED' || task.state === 'CANCELLED' || task.state === 'REJECTED') {
      throw new ProviderSelectionError(
        'PROVIDER_SWITCH_BLOCKED',
        `Cannot switch provider on terminal task ${task.id} (${task.state}). Create a new task or Task Re-execution instead.`,
      );
    }

    const fromProvider: ExecutionProviderId = task.executionProvider ?? 'native_gemini';
    const toProvider: ExecutionProviderId = input.targetProvider;
    if (fromProvider === toProvider) {
      throw new ProviderSelectionError(
        'PROVIDER_SWITCH_BLOCKED',
        `Task ${task.id} is already assigned to provider "${toProvider}".`,
      );
    }

    // Step 1-2: Inspect active sessions on previous provider; block switch if previous state is UNKNOWN/unconfirmed
    const prevProvider = this.providerRegistry.get(fromProvider);
    const activeSessions = this.db.listActiveProviderSessionsForTask(task.id);
    let previousSessionId: string | null = task.providerSessionId ?? activeSessions[0]?.providerSessionId ?? null;

    for (const sess of activeSessions) {
      if (sess.providerSessionId && prevProvider) {
        const liveState = await prevProvider.inspect(sess.providerSessionId);
        if (liveState.status === 'unknown' || !liveState.confirmed) {
          throw new ProviderSelectionError(
            'PROVIDER_SWITCH_BLOCKED',
            `Provider switch blocked: active session "${sess.providerSessionId}" on "${fromProvider}" returned state=${liveState.status} (confirmed=${liveState.confirmed}). Reconcile previous provider state before switching.`,
          );
        }
        if (liveState.status === 'working' || liveState.status === 'waiting' || liveState.status === 'blocked') {
          await prevProvider.stop(sess.providerSessionId);
        }
      } else if (!sess.confirmed || sess.status === 'unknown') {
        throw new ProviderSelectionError(
          'PROVIDER_SWITCH_BLOCKED',
          `Provider switch blocked: launch operation "${sess.launchOperationId}" on "${fromProvider}" has unconfirmed/unknown state. Reconcile before switching.`,
        );
      }

      const endedAt = new Date().toISOString();
      this.db.upsertProviderSession({
        ...sess,
        status: 'interrupted',
        confirmed: true,
        lastMessage: `Safely detached during provider switch to ${toProvider}.`,
        updatedAt: endedAt,
        endedAt,
      });
    }

    // Step 3-4: Validate target provider (fail-closed)
    const targetHealth = await this.providerRegistry.assertProviderSelectable(toProvider, task.executionMode);

    // Step 5-6: Capture current filesystem/Git state & detect any external changes
    const accessor = this.resolver.resolveAccessor(task.projectId, input.virtualFiles);
    const projectMeta = this.resolver.resolveProjectMeta(task.projectId);
    const externalCheck = await this.detectExternalChanges(task.id, input.virtualFiles);
    const reconciledFingerprint = await this.captureFingerprint(
      task.projectId,
      accessor,
      task.targetFiles,
      projectMeta,
    );

    // Step 7-10: Create new execution attempt with invalidated approval lifecycle
    const previousAttempt = task.attemptNumber ?? 1;
    const newAttempt = previousAttempt + 1;
    const now = new Date().toISOString();

    task.executionProvider = toProvider;
    task.providerVersion = targetHealth.version;
    task.providerCapabilities = { ...targetHealth.capabilities };
    task.providerSessionId = null;
    task.launchOperationId = null;
    task.providerConfigurationVersion = targetHealth.configVersion;
    task.approvalEnforcementLevel = targetHealth.approvalEnforcementLevel;
    task.executionTrustLevel = targetHealth.executionTrustLevel;
    task.attemptNumber = newAttempt;
    task.projectStateFingerprint = reconciledFingerprint;
    task.baseGitCommit = reconciledFingerprint.gitCommit;
    task.approvedPlanHash = null;
    task.approvedStepIds = [];
    task.sensitiveApprovals = [];
    task.blockReason = null;
    for (const step of task.plannedSteps) {
      if (step.status === 'approved') {
        step.status = 'pending';
      }
    }
    this.db.releaseExecutionLocks(task.id);

    const switchReason =
      input.reason?.trim() ||
      `Switched execution provider from ${fromProvider} to ${toProvider} (attempt #${newAttempt}); prior approval invalidated and fresh approval required.`;

    if (task.state !== 'AWAITING_APPROVAL') {
      this.transitionTask(task, 'AWAITING_APPROVAL', input.actorMemberId, switchReason);
    } else {
      task.updatedAt = now;
      this.db.upsertExecutionTask(task);
      this.db.insertExecutionTransition({
        id: `tr_${crypto.randomUUID()}`,
        taskId: task.id,
        fromState: 'AWAITING_APPROVAL',
        toState: 'AWAITING_APPROVAL',
        actor: input.actorMemberId,
        reason: switchReason,
        createdAt: now,
      });
    }

    const switchAudit: ProviderSwitchAuditRecord = {
      id: `pswitch_${crypto.randomUUID().slice(0, 12)}`,
      taskId: task.id,
      projectId: task.projectId,
      actorMemberId: input.actorMemberId,
      fromProvider,
      toProvider,
      previousSessionId,
      previousAttemptNumber: previousAttempt,
      newAttemptNumber: newAttempt,
      reconciledFingerprintHash: reconciledFingerprint.fingerprintHash,
      externalChangesDetected: [
        ...externalCheck.modifiedFiles,
        ...externalCheck.untrackedFiles,
      ],
      reason: input.reason?.trim() || null,
      createdAt: now,
    };
    this.db.insertProviderSwitchAudit(switchAudit);

    this.recordProviderEvent(task, 'PROVIDER_SWITCHED', 'info', {
      gitRef: reconciledFingerprint.gitCommit,
      fileRefs: switchAudit.externalChangesDetected,
      confirmed: true,
      rawPayload: {
        fromProvider,
        toProvider,
        previousSessionId,
        previousAttempt,
        newAttempt,
        externalChangesCount: switchAudit.externalChangesDetected.length,
      },
    });

    this.emitTeamActivity(
      task.projectId,
      input.actorMemberId,
      input.actorMemberId,
      task.agentId,
      'execution_provider_switched',
      `Switched task provider ${fromProvider} -> ${toProvider} (attempt #${newAttempt}); new approval required`,
      task.targetFiles[0],
      externalCheck.hasExternalChanges ? 'warning' : 'info',
    );

    const warning = externalCheck.hasExternalChanges
      ? `Provider switched to ${toProvider} (attempt #${newAttempt}). External changes were detected (${switchAudit.externalChangesDetected.join(', ') || 'Git drift'}) and prior approval was invalidated. Review state and approve again before execution.`
      : `Provider switched to ${toProvider} (attempt #${newAttempt}). Prior approval was invalidated; explicit new approval is required before execution.`;

    return {
      taskDetail: this.buildTaskDetail(this.requireTask(task.id), accessor),
      switchAudit,
      externalChangesDetected: switchAudit.externalChangesDetected,
      requiresNewApproval: true,
      warning,
    };
  }

  public async listExecutionProviders(): Promise<ProviderHealthReport[]> {
    const reports = await this.providerRegistry.discoverAllHealth();
    for (const report of reports) {
      try {
        this.db.insertProviderHealthCheck(`phc_${crypto.randomUUID()}`, report);
      } catch {
        // Non-fatal health-check audit write failure
      }
    }
    return reports;
  }

  public getDefaultExecutionProvider(projectId: string): ExecutionProviderId {
    return this.db.getDefaultExecutionProvider(projectId);
  }

  public async setDefaultExecutionProvider(
    projectId: string,
    providerId: ExecutionProviderId,
  ): Promise<ExecutionWorkspaceSnapshot> {
    const activeMode = this.getProjectExecutionMode(projectId);
    // Fail closed: reject unavailable providers or insufficient enforcement; never silently fall back.
    await this.providerRegistry.assertProviderSelectable(providerId, activeMode);
    this.db.setDefaultExecutionProvider(projectId, providerId);
    this.emitTeamActivity(
      projectId,
      null,
      'Local Operator',
      null,
      'execution_provider_changed',
      `Set default execution provider to ${providerId}`,
      undefined,
      'info',
    );
    return this.getExecutionWorkspace(projectId);
  }

  public async listManagedWorktrees(projectId: string): Promise<{
    worktrees: ManagedWorktreeRecord[];
    conflicts: WorktreeConflictWarning[];
  }> {
    const persisted = this.db.listManagedWorktrees(projectId);
    const projectMeta = this.resolver.resolveProjectMeta(projectId);
    const now = new Date().toISOString();

    if (!this.gitService || !projectMeta.rootPath) {
      return {
        worktrees: persisted,
        conflicts: this.detectWorktreeConflicts(persisted, projectId),
      };
    }

    const canonicalizePathKey = (targetPath: string): string => {
      const resolved = path.resolve(targetPath);
      let canonical = resolved;
      try {
        canonical = fs.realpathSync.native(resolved);
      } catch {
        // Directory may not exist on disk; fall back to path.resolve
      }
      return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    };

    const diskWorktrees = await this.gitService.listWorktrees(projectMeta.rootPath);
    const byResolvedPath = new Map(diskWorktrees.map((w) => [canonicalizePathKey(w.worktreePath), w]));
    const matchedPaths = new Set<string>();
    const merged: ManagedWorktreeRecord[] = [];

    for (const rec of persisted) {
      const resolvedKey = canonicalizePathKey(rec.worktreePath);
      const live = byResolvedPath.get(resolvedKey);
      if (live) {
        matchedPaths.add(resolvedKey);
        const nextState: ManagedWorktreeRecord['lifecycleState'] = live.isPrunable
          ? 'stale'
          : live.isDirty
            ? 'dirty'
            : 'active';
        const updated: ManagedWorktreeRecord = {
          ...rec,
          branchName: live.branchName ?? rec.branchName,
          baseCommit: live.headCommit || rec.baseCommit,
          lifecycleState: nextState,
          isDirty: live.isDirty,
          uncommittedFiles: live.uncommittedFiles,
          isMain: live.isMain,
          updatedAt: now,
        };
        if (updated.lifecycleState !== rec.lifecycleState || updated.baseCommit !== rec.baseCommit) {
          this.db.upsertManagedWorktree(updated);
        }
        merged.push(updated);
      } else {
        const staleRec: ManagedWorktreeRecord = {
          ...rec,
          lifecycleState: 'stale',
          isDirty: false,
          uncommittedFiles: [],
          isMain: false,
          updatedAt: now,
        };
        if (rec.lifecycleState !== 'stale') {
          this.db.upsertManagedWorktree(staleRec);
        }
        merged.push(staleRec);
      }
    }

    // Surface unmanaged Git worktrees (including the main working tree) honestly without mutating them
    for (const live of diskWorktrees) {
      const resolved = path.resolve(live.worktreePath);
      const resolvedKey = canonicalizePathKey(resolved);
      if (matchedPaths.has(resolvedKey)) continue;
      const hashId = crypto.createHash('sha256').update(`${projectId}:${resolved}`).digest('hex').slice(0, 10);
      merged.push({
        id: live.isMain ? `wt_main_${hashId}` : `wt_unmanaged_${hashId}`,
        teamId: null,
        projectId,
        userId: 'local-git',
        taskId: null,
        agentId: null,
        executionProvider: 'native_gemini',
        externalWorktreeId: null,
        worktreePath: resolved,
        gitRepositoryId: path.resolve(projectMeta.rootPath),
        branchName: live.branchName ?? '(detached)',
        baseCommit: live.headCommit || 'HEAD',
        lifecycleState: live.isMain ? (live.isDirty ? 'dirty' : 'active') : 'unmanaged',
        isDirty: live.isDirty,
        uncommittedFiles: live.uncommittedFiles,
        isMain: live.isMain,
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      worktrees: merged,
      conflicts: this.detectWorktreeConflicts(merged, projectId),
    };
  }

  public async createManagedWorktree(input: CreateWorktreeInput): Promise<ManagedWorktreeRecord> {
    const role = this.resolveMemberRole(input.projectId, input.userId);
    if (role === 'reviewer') {
      throw new ExecutionAuthorizationError(
        'ROLE_DENIED',
        'Reviewer role is read-only and cannot create Git worktrees.',
      );
    }

    const projectMeta = this.resolver.resolveProjectMeta(input.projectId);
    if (!this.gitService || !projectMeta.rootPath) {
      throw new Error(
        'Git worktree creation requires an Electron Desktop local Git repository (unavailable in browser virtual preview).',
      );
    }

    const providerId: ExecutionProviderId =
      input.executionProvider ?? this.getDefaultExecutionProvider(input.projectId);
    await this.providerRegistry.assertProviderSelectable(providerId, 'flexible');

    const safeProjectSlug = path
      .basename(projectMeta.rootPath)
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 48);
    const rawSlug = (input.worktreeName?.trim() || input.branchName)
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    const uniqueSuffix = crypto.randomBytes(3).toString('hex');
    const worktreeDirName = `${rawSlug || 'task'}-${uniqueSuffix}`;
    const targetPath = path.join(
      path.dirname(path.resolve(projectMeta.rootPath)),
      '.gamedev-worktrees',
      safeProjectSlug,
      worktreeDirName,
    );

    const createdInfo = await this.gitService.createWorktree(projectMeta.rootPath, {
      worktreePath: targetPath,
      branchName: input.branchName,
      baseCommit: input.baseCommit,
      createBranch: true,
    });

    const now = new Date().toISOString();
    const record: ManagedWorktreeRecord = {
      id: `wt_${crypto.randomUUID().slice(0, 12)}`,
      teamId: input.teamId ?? this.resolvePrimaryTeamId(input.projectId),
      projectId: input.projectId,
      userId: input.userId,
      taskId: input.taskId ?? null,
      agentId: input.agentId ?? null,
      executionProvider: providerId,
      externalWorktreeId: null,
      worktreePath: createdInfo.worktreePath,
      gitRepositoryId: path.resolve(projectMeta.rootPath),
      branchName: createdInfo.branchName ?? input.branchName,
      baseCommit: createdInfo.headCommit || input.baseCommit || 'HEAD',
      lifecycleState: createdInfo.isDirty ? 'dirty' : 'active',
      isDirty: createdInfo.isDirty,
      uncommittedFiles: createdInfo.uncommittedFiles,
      isMain: false,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertManagedWorktree(record);

    if (input.taskId) {
      const task = this.db.getExecutionTask(input.taskId);
      if (task) {
        this.recordProviderEvent(task, 'WORKTREE_CREATED', 'success', {
          worktreeId: record.id,
          gitRef: record.branchName,
          rawPayload: { worktreePath: record.worktreePath, baseCommit: record.baseCommit },
        });
      }
    }

    this.emitTeamActivity(
      input.projectId,
      input.userId,
      input.userId,
      input.agentId ?? null,
      'worktree_created',
      `Created isolated Git worktree on branch "${record.branchName}"`,
      undefined,
      'info',
    );

    return record;
  }

  public async removeManagedWorktree(input: RemoveWorktreeInput): Promise<{
    removedWorktreeId: string;
    worktrees: ManagedWorktreeRecord[];
    conflicts: WorktreeConflictWarning[];
  }> {
    const role = this.resolveMemberRole(input.projectId, input.actorMemberId);
    if (role === 'reviewer') {
      throw new ExecutionAuthorizationError(
        'ROLE_DENIED',
        'Reviewer role is read-only and cannot remove Git worktrees.',
      );
    }

    const record = this.db.getManagedWorktree(input.worktreeId);
    if (!record || record.projectId !== input.projectId) {
      throw new Error(`Managed Git worktree not found: ${input.worktreeId}`);
    }

    const projectMeta = this.resolver.resolveProjectMeta(input.projectId);
    if (!this.gitService || !projectMeta.rootPath) {
      throw new Error('Git worktree removal requires an Electron Desktop local Git repository.');
    }

    // Safe removal: GitService blocks removing main working tree or any dirty/uncommitted worktree (never --force)
    await this.gitService.removeWorktreeSafely(projectMeta.rootPath, record.worktreePath);

    const updated: ManagedWorktreeRecord = {
      ...record,
      lifecycleState: 'removed',
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertManagedWorktree(updated);

    if (record.taskId) {
      const task = this.db.getExecutionTask(record.taskId);
      if (task) {
        this.recordProviderEvent(task, 'WORKTREE_REMOVED', 'success', {
          worktreeId: record.id,
          gitRef: record.branchName,
          rawPayload: { worktreePath: record.worktreePath },
        });
      }
    }

    this.emitTeamActivity(
      input.projectId,
      input.actorMemberId,
      input.actorMemberId,
      record.agentId,
      'worktree_removed',
      `Safely removed clean Git worktree for branch "${record.branchName}"`,
      undefined,
      'info',
    );

    const refreshed = await this.listManagedWorktrees(input.projectId);
    return {
      removedWorktreeId: record.id,
      worktrees: refreshed.worktrees,
      conflicts: refreshed.conflicts,
    };
  }

  public detectWorktreeConflicts(
    worktrees: ManagedWorktreeRecord[],
    projectId: string,
  ): WorktreeConflictWarning[] {
    const warnings: WorktreeConflictWarning[] = [];
    const activeWorktrees = worktrees.filter((w) => w.lifecycleState !== 'removed');

    // 1. Multiple active/unmanaged worktrees sharing the same branch name
    const byBranch = new Map<string, ManagedWorktreeRecord[]>();
    for (const wt of activeWorktrees) {
      if (!wt.branchName || wt.branchName === '(detached)') continue;
      const list = byBranch.get(wt.branchName) ?? [];
      list.push(wt);
      byBranch.set(wt.branchName, list);
    }
    for (const [branchName, list] of byBranch.entries()) {
      if (list.length > 1) {
        warnings.push({
          branchName,
          worktreeIds: list.map((w) => w.id),
          reason: `Branch "${branchName}" is checked out or tracked by ${list.length} worktrees (${list.map((w) => w.userId).join(', ')}). Coordinate before merging.`,
          severity: 'high',
        });
      }
    }

    // 2. Team members working on the same branch as an active dirty or task-linked worktree
    const teams = this.db.listTeamsForProject(projectId);
    const activeTasks = this.db
      .listExecutionTasks(projectId, 40)
      .filter((t) => t.state === 'EXECUTING' || t.state === 'AWAITING_APPROVAL' || t.state === 'VERIFYING');

    for (const team of teams) {
      const members = this.db.listTeamMembers(team.id);
      for (const wt of activeWorktrees) {
        const conflictingMembers = members.filter(
          (m) =>
            m.activeBranch === wt.branchName &&
            m.id !== wt.userId &&
            m.displayName !== wt.userId &&
            m.claimedFiles.length > 0,
        );
        if (conflictingMembers.length > 0 && !wt.isMain) {
          warnings.push({
            branchName: wt.branchName,
            worktreeIds: [wt.id],
            reason: `Worktree "${wt.branchName}" overlaps teammate branch activity from ${conflictingMembers.map((m) => m.displayName).join(', ')}. Do not auto-merge; resolve conflicts explicitly.`,
            severity: 'warning',
          });
        }
      }
    }

    // 3. Multiple active execution tasks referencing the same worktree ID
    const tasksByWt = new Map<string, ExecutionTaskRecord[]>();
    for (const task of activeTasks) {
      if (!task.providerWorktreeId) continue;
      const list = tasksByWt.get(task.providerWorktreeId) ?? [];
      list.push(task);
      tasksByWt.set(task.providerWorktreeId, list);
    }
    for (const [wtId, list] of tasksByWt.entries()) {
      if (list.length > 1) {
        const wt = activeWorktrees.find((w) => w.id === wtId);
        warnings.push({
          branchName: wt?.branchName ?? wtId,
          worktreeIds: [wtId],
          reason: `${list.length} concurrent tasks (${list.map((t) => t.id).join(', ')}) are attached to the same worktree. Assign separate worktrees for concurrent tasks.`,
          severity: 'high',
        });
      }
    }

    return warnings;
  }

  public getProjectExecutionMode(projectId: string): ExecutionMode {
    const saved = this.db.getSetting(`execution_mode:${projectId}`);
    if (saved === 'flexible' || saved === 'controlled' || saved === 'strict_deterministic') {
      return saved;
    }
    return 'controlled';
  }

  public setProjectExecutionMode(projectId: string, mode: ExecutionMode): ExecutionWorkspaceSnapshot {
    this.db.setSetting(`execution_mode:${projectId}`, mode);
    this.emitTeamActivity(
      projectId,
      null,
      'Local Operator',
      null,
      'execution_mode_changed',
      `Set project execution mode to ${mode.replace('_', ' ')}`,
      undefined,
      'info',
    );
    return this.getExecutionWorkspace(projectId);
  }

  public getExecutionWorkspace(projectId: string): ExecutionWorkspaceSnapshot {
    const activeMode = this.getProjectExecutionMode(projectId);
    const defaultProvider = this.getDefaultExecutionProvider(projectId);
    const providers = this.providerRegistry.getCachedHealthReports();
    const worktrees = this.db.listManagedWorktrees(projectId);
    const worktreeConflicts = this.detectWorktreeConflicts(worktrees, projectId);
    const tasks = this.db.listExecutionTasks(projectId, 60).map((task) => this.buildTaskDetail(task));
    const activeLocks = this.db.listExecutionLocks(projectId);
    return {
      projectId,
      activeMode,
      defaultProvider,
      providers,
      worktrees,
      worktreeConflicts,
      tasks,
      activeLocks,
      determinismNotice: DETERMINISM_HONESTY_NOTICE,
    };
  }

  public getTaskDetail(taskId: string): ExecutionTaskDetail {
    const task = this.db.getExecutionTask(taskId);
    if (!task) {
      throw new Error(`Execution task not found: ${taskId}`);
    }
    return this.buildTaskDetail(task);
  }

  /**
   * Creates a structured deterministic task specification, transitions IDLE -> PLANNING -> VALIDATION,
   * captures project state fingerprint + environment snapshot, checks RBAC & multi-agent locks,
   * and moves to AWAITING_APPROVAL (or BLOCKED on conflict / EXECUTING in Flexible mode for routine ops).
   */
  public async createAndPlanTask(input: CreateExecutionTaskInput): Promise<ExecutionTaskDetail> {
    const now = new Date().toISOString();
    const executionMode: ExecutionMode = input.executionMode ?? this.getProjectExecutionMode(input.projectId);
    const executionProvider: ExecutionProviderId =
      input.executionProvider ?? this.getDefaultExecutionProvider(input.projectId);

    // Fail-closed provider selection gate: never silently fall back to another provider.
    const providerReport = await this.providerRegistry.assertProviderSelectable(executionProvider, executionMode);

    const seed = input.seed ?? 1337;
    const rng = createSeededRng(seed);
    const taskSuffix = Math.floor(rng() * 1_000_000)
      .toString(36)
      .padStart(4, '0');
    const taskId = `exec_${Date.now().toString(36)}_${taskSuffix}_${crypto.randomBytes(3).toString('hex')}`;

    const accessor = this.resolver.resolveAccessor(input.projectId, input.virtualFiles);
    const projectMeta = this.resolver.resolveProjectMeta(input.projectId);

    // 1. Validate & normalize all target paths and step paths against path boundary
    const normalizedTargets = input.targetFiles.map((p) => this.assertSafeRelativePath(accessor, p));
    const targetSet = new Set(normalizedTargets);

    const allowedOperations: ExecutionOperationKind[] =
      input.allowedOperations && input.allowedOperations.length > 0
        ? Array.from(new Set(input.allowedOperations))
        : [...DEFAULT_ALLOWED_OPERATIONS];
    const restrictedOperations: ExecutionOperationKind[] =
      input.restrictedOperations && input.restrictedOperations.length > 0
        ? Array.from(new Set(input.restrictedOperations))
        : DEFAULT_RESTRICTED_OPERATIONS.filter((op) => !allowedOperations.includes(op));

    const plannedSteps: PlannedExecutionStep[] = input.steps.map((step, index) => {
      const normTarget = this.assertSafeRelativePath(accessor, step.targetPath);
      const normSecondary = step.secondaryPath ? this.assertSafeRelativePath(accessor, step.secondaryPath) : undefined;
      const isMutatingCSharp =
        (step.operationType === 'file_create' || step.operationType === 'file_modify') &&
        isUnityCSharpScriptPath(normTarget);
      const isEditorCSharp = isMutatingCSharp && isUnityEditorScriptPath(normTarget);
      const requiresSensitive = SENSITIVE_EXECUTION_OPERATIONS.has(step.operationType) || isEditorCSharp;
      const isNonIdempotent = NON_IDEMPOTENT_SIDE_EFFECT_OPERATIONS.has(step.operationType);
      const stepId = `step_${index + 1}_${crypto.createHash('sha256').update(`${taskId}:${index}:${normTarget}`).digest('hex').slice(0, 8)}`;
      const idempotencyKey =
        step.idempotencyKey?.trim() ||
        `${taskId}:step_${index + 1}:${step.operationType}:${normTarget}`;
      const csharpDisclosure = isMutatingCSharp
        ? ' [SECURITY NOTICE: Modifying Unity C# scripts triggers code compilation/execution in Unity Editor on domain reload; file snapshots restore source code only and cannot reverse Editor runtime side effects.]'
        : '';

      return {
        id: stepId,
        index,
        title: step.title,
        description: `${step.description}${csharpDisclosure}`,
        operationType: step.operationType,
        toolName: step.toolName?.trim() || this.defaultToolNameForOperation(step.operationType),
        targetPath: normTarget,
        secondaryPath: normSecondary,
        proposedContent: step.proposedContent,
        commandArgs: step.commandArgs,
        idempotencyKey,
        requiresSensitiveApproval: requiresSensitive,
        isNonIdempotentSideEffect: isNonIdempotent,
        expectedSha256: step.proposedContent !== undefined ? sha256Text(step.proposedContent) : undefined,
        status: 'pending',
      };
    });

    // 2. Capture base Git commit + Project State Fingerprint + Environment Snapshot
    const fingerprint = await this.captureFingerprint(input.projectId, accessor, normalizedTargets, projectMeta);
    const environmentSnapshot = this.captureEnvironmentSnapshot({
      model: input.model || normalizeGeminiCliModel(this.db.getSetting('active_gemini_model')),
      promptVersion: input.promptVersion || 'v1.2.0-det',
      executionMode,
      seed,
      allowedOperations,
      projectMeta,
      accessor,
      objective: input.objective,
    });

    // 3. Build default expected outcomes & validation criteria
    const expectedOutcomes: ExecutionExpectedOutcome[] = plannedSteps.map((s) => ({
      relativePath: s.targetPath,
      action:
        s.operationType === 'file_create'
          ? 'create'
          : s.operationType === 'file_delete'
            ? 'delete'
            : s.operationType === 'file_rename'
              ? 'rename'
              : s.operationType === 'file_read'
                ? 'verify'
                : 'modify',
      summary: s.title,
      expectedSha256: s.expectedSha256,
    }));

    const validationCriteria: ExecutionValidationCriterion[] =
      input.validationCriteria && input.validationCriteria.length > 0
        ? input.validationCriteria
        : this.buildDefaultValidationCriteria(plannedSteps, executionMode);

    const requiredApprovals: string[] = [];
    if (executionMode === 'controlled' || executionMode === 'strict_deterministic') {
      requiredApprovals.push('execution_plan_approval');
    }
    const hasCommandTestCriteria = validationCriteria.some((c) => c.kind === 'command_test');
    if (hasCommandTestCriteria) {
      requiredApprovals.push('command_test_verification');
    }
    if (plannedSteps.some((s) => (s.operationType === 'file_create' || s.operationType === 'file_modify') && isUnityCSharpScriptPath(s.targetPath))) {
      requiredApprovals.push('unity_csharp_execution_disclosure');
    }
    for (const s of plannedSteps) {
      if (s.requiresSensitiveApproval) {
        requiredApprovals.push(`sensitive_step:${s.id}:${s.operationType}`);
      }
    }

    const task: ExecutionTaskRecord = {
      id: taskId,
      projectId: input.projectId,
      agentId: input.agentId,
      userId: input.userId,
      memberId: input.memberId ?? null,
      objective: input.objective,
      executionMode,
      state: 'IDLE',
      baseGitCommit: fingerprint.gitCommit,
      projectStateFingerprint: fingerprint,
      seed,
      promptVersion: input.promptVersion || 'v1.2.0-det',
      allowedOperations,
      restrictedOperations,
      targetFiles: normalizedTargets,
      plannedSteps,
      requiredApprovals,
      approvedStepIds: [],
      sensitiveApprovals: [],
      approvedPlanHash: null,
      validationCriteria,
      expectedOutcomes,
      environmentSnapshot,
      verificationReport: null,
      currentStepIndex: 0,
      replayedFromTaskId: null,
      blockReason: null,
      errorMessage: null,
      executionProvider,
      providerVersion: providerReport.version,
      providerCapabilities: providerReport.capabilities,
      providerSessionId: null,
      providerWorktreeId: input.providerWorktreeId ?? null,
      launchOperationId: null,
      providerConfigurationVersion: providerReport.configVersion,
      approvalEnforcementLevel: providerReport.approvalEnforcementLevel,
      executionTrustLevel: providerReport.executionTrustLevel,
      attemptNumber: 1,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    this.db.upsertExecutionTask(task);
    this.recordProviderEvent(task, 'TASK_CREATED', 'info', {
      fileRefs: normalizedTargets,
      gitRef: fingerprint.gitCommit,
      rawPayload: { executionMode, seed },
    });
    this.recordProviderEvent(task, 'PROVIDER_SELECTED', 'success', {
      rawPayload: {
        providerId: executionProvider,
        providerVersion: providerReport.version,
        approvalEnforcementLevel: providerReport.approvalEnforcementLevel,
        executionTrustLevel: providerReport.executionTrustLevel,
      },
    });
    this.transitionTask(task, 'PLANNING', input.userId, 'Initialized structured execution specification');
    this.recordProviderEvent(task, 'PLAN_GENERATED', 'info', {
      fileRefs: normalizedTargets,
      rawPayload: { stepCount: plannedSteps.length },
    });
    this.transitionTask(task, 'VALIDATION', 'execution-controller', 'Validating spec permissions, path scope, and locks');

    // 4. Backend specification validation
    const validationIssues: string[] = [];

    // 4a. Check user RBAC permissions
    const role = this.resolveMemberRole(input.projectId, input.memberId ?? input.userId);
    for (const step of plannedSteps) {
      const roleCheck = this.checkRoleForOperation(role, step.operationType);
      if (!roleCheck.allowed) {
        validationIssues.push(roleCheck.reason);
      }
      if (restrictedOperations.includes(step.operationType)) {
        validationIssues.push(`Operation "${step.operationType}" on ${step.targetPath} is in restrictedOperations.`);
      }
      if (!allowedOperations.includes(step.operationType) && !step.requiresSensitiveApproval) {
        validationIssues.push(`Operation "${step.operationType}" on ${step.targetPath} is not in allowedOperations.`);
      }
      if (!targetSet.has(step.targetPath)) {
        validationIssues.push(
          `Planned step "${step.title}" targets "${step.targetPath}", which is outside declared targetFiles.`,
        );
      }
      if (step.operationType === 'shell_command' && step.commandArgs && step.commandArgs.length > 0) {
        const cmdSafety = validateExecutionCommandSafety(step.commandArgs[0], step.commandArgs.slice(1));
        if (!cmdSafety.ok) {
          validationIssues.push(`Unsafe shell_command step "${step.title}": ${cmdSafety.reason}`);
        }
      }
    }

    for (const criterion of validationCriteria) {
      if (criterion.kind === 'command_test' && criterion.command?.trim()) {
        const cmdSafety = validateExecutionCommandSafety(criterion.command, criterion.args ?? []);
        if (!cmdSafety.ok) {
          validationIssues.push(`Unsafe command_test criterion "${criterion.label}": ${cmdSafety.reason}`);
        }
      }
    }

    if (validationIssues.length > 0) {
      task.errorMessage = validationIssues.join(' | ');
      this.transitionTask(task, 'REJECTED', 'execution-controller', task.errorMessage);
      return this.buildTaskDetail(task);
    }

    // 4b. Multi-Agent consistency check: active task locks + teammate file claims
    const lockConflicts = this.detectConcurrentConflicts(input.projectId, task.id, input.agentId, input.memberId ?? null, normalizedTargets);
    if (lockConflicts.length > 0) {
      task.blockReason = lockConflicts.join(' | ');
      this.transitionTask(task, 'BLOCKED', 'execution-controller', task.blockReason);
      this.emitTeamActivity(
        input.projectId,
        input.memberId ?? null,
        input.userId,
        input.agentId,
        'execution_blocked_conflict',
        `Execution task blocked due to concurrent agent/file lock: ${task.blockReason}`,
        normalizedTargets[0],
        'warning',
      );
      return this.buildTaskDetail(task);
    }

    // 4c. Route based on Execution Mode
    const hasSensitiveSteps = plannedSteps.some((s) => s.requiresSensitiveApproval) || hasCommandTestCriteria;
    if (executionMode === 'flexible' && !hasSensitiveSteps) {
      // Flexible mode permits routine non-destructive steps within granted permissions
      task.approvedStepIds = plannedSteps.map((s) => s.id);
      for (const s of task.plannedSteps) {
        s.status = 'approved';
      }
      task.approvedPlanHash = computeExecutionPlanHash(task);
      this.acquireLocksForTask(task);
      this.transitionTask(
        task,
        'EXECUTING',
        'execution-controller',
        'Flexible Mode: routine non-destructive steps auto-authorized within granted permissions',
      );
    } else {
      this.transitionTask(
        task,
        'AWAITING_APPROVAL',
        'execution-controller',
        executionMode === 'strict_deterministic'
          ? 'Strict Deterministic Mode: explicit plan approval and pinned state verification required'
          : executionMode === 'controlled'
            ? 'Controlled Mode: awaiting explicit user approval of execution plan'
            : 'Flexible Mode: sensitive/destructive operation requires explicit user approval',
      );
      this.recordProviderEvent(task, 'APPROVAL_REQUESTED', 'info', {
        fileRefs: normalizedTargets,
        rawPayload: { requiredApprovals },
      });
    }

    this.emitTeamActivity(
      input.projectId,
      input.memberId ?? null,
      input.userId,
      input.agentId,
      'execution_planned',
      `Planned [${executionMode}] task: ${input.objective}`,
      normalizedTargets[0],
      'info',
    );

    return this.buildTaskDetail(task);
  }

  /**
   * Approves or rejects a task awaiting approval, locking target files when approved.
   */
  public approveOrRejectPlan(input: ApproveExecutionPlanInput): ExecutionTaskDetail {
    const task = this.requireTask(input.taskId);
    if (task.state !== 'AWAITING_APPROVAL') {
      throw new ExecutionAuthorizationError(
        'INVALID_STATE',
        `Task ${task.id} is in state ${task.state} and cannot be approved/rejected.`,
      );
    }

    const role = this.resolveMemberRole(task.projectId, input.actorMemberId);
    if (role === 'reviewer') {
      throw new ExecutionAuthorizationError(
        'ROLE_DENIED',
        'Reviewer role cannot approve or trigger mutating execution plans.',
      );
    }

    if (input.decision === 'reject') {
      task.errorMessage = input.reason?.trim() || 'Execution plan rejected by user.';
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'REJECTED', input.actorMemberId, task.errorMessage);
      this.emitTeamActivity(
        task.projectId,
        input.actorMemberId,
        input.actorMemberId,
        task.agentId,
        'execution_rejected',
        `Rejected execution plan: ${task.objective}`,
        task.targetFiles[0],
        'warning',
      );
      return this.buildTaskDetail(task);
    }

    // Re-check concurrent locks right before acquiring them
    const lockConflicts = this.detectConcurrentConflicts(
      task.projectId,
      task.id,
      task.agentId,
      task.memberId,
      task.targetFiles,
    );
    if (lockConflicts.length > 0) {
      task.blockReason = lockConflicts.join(' | ');
      this.transitionTask(task, 'BLOCKED', 'execution-controller', task.blockReason);
      return this.buildTaskDetail(task);
    }

    const requestedApprovedIds =
      input.approvedStepIds && input.approvedStepIds.length > 0
        ? input.approvedStepIds
        : task.plannedSteps.map((s) => s.id);
    const mergedApproved = Array.from(new Set([...task.approvedStepIds, ...requestedApprovedIds]));
    task.approvedStepIds = mergedApproved;

    const requestedSensitiveIds = input.sensitiveApprovalStepIds ?? [];
    task.sensitiveApprovals = Array.from(new Set([...task.sensitiveApprovals, ...requestedSensitiveIds]));

    for (const step of task.plannedSteps) {
      if (step.status === 'pending' && mergedApproved.includes(step.id)) {
        step.status = 'approved';
      }
    }

    task.approvedPlanHash = computeExecutionPlanHash(task);
    this.acquireLocksForTask(task);
    this.transitionTask(
      task,
      'EXECUTING',
      input.actorMemberId,
      input.reason?.trim() || `Approved ${mergedApproved.length} step(s) for execution`,
    );
    this.recordProviderEvent(task, 'APPROVAL_GRANTED', 'success', {
      approvalReference: task.approvedPlanHash,
      fileRefs: task.targetFiles,
      rawPayload: { approvedStepCount: mergedApproved.length, sensitiveCount: task.sensitiveApprovals.length },
    });

    this.emitTeamActivity(
      task.projectId,
      input.actorMemberId,
      input.actorMemberId,
      task.agentId,
      'execution_approved',
      `Approved execution plan (${task.executionMode}): ${task.objective}`,
      task.targetFiles[0],
      'info',
    );

    return this.buildTaskDetail(task);
  }

  /**
   * Modifies an existing Execution Plan. Any modification to a previously approved plan
   * IMMEDIATELY invalidates prior approval (clears approvedPlanHash, approvedStepIds,
   * sensitiveApprovals, and locks) and forces a new user approval before execution.
   */
  public reviseExecutionPlan(input: ReviseExecutionPlanInput): ExecutionTaskDetail {
    const task = this.requireTask(input.taskId);
    if (task.state === 'COMPLETED' || task.state === 'CANCELLED' || task.state === 'REJECTED') {
      throw new ExecutionAuthorizationError(
        'INVALID_STATE',
        `Cannot revise plan for terminal task ${task.id} (${task.state}).`,
      );
    }

    const accessor = this.resolver.resolveAccessor(task.projectId);
    const hadPriorApproval = Boolean(task.approvedPlanHash || task.approvedStepIds.length > 0);

    if (input.objective !== undefined) {
      task.objective = input.objective.trim();
    }
    if (input.targetFiles !== undefined) {
      task.targetFiles = input.targetFiles.map((p) => this.assertSafeRelativePath(accessor, p));
    }
    if (input.steps !== undefined) {
      task.plannedSteps = input.steps.map((step, index) => {
        const normTarget = this.assertSafeRelativePath(accessor, step.targetPath);
        const normSecondary = step.secondaryPath ? this.assertSafeRelativePath(accessor, step.secondaryPath) : undefined;
        const requiresSensitive = SENSITIVE_EXECUTION_OPERATIONS.has(step.operationType);
        const isNonIdempotent = NON_IDEMPOTENT_SIDE_EFFECT_OPERATIONS.has(step.operationType);
        const stepId = `step_${index + 1}_${crypto.createHash('sha256').update(`${task.id}:rev:${index}:${normTarget}`).digest('hex').slice(0, 8)}`;
        const idempotencyKey =
          step.idempotencyKey?.trim() ||
          `${task.id}:step_${index + 1}:${step.operationType}:${normTarget}`;
        return {
          id: stepId,
          index,
          title: step.title,
          description: step.description,
          operationType: step.operationType,
          toolName: step.toolName?.trim() || this.defaultToolNameForOperation(step.operationType),
          targetPath: normTarget,
          secondaryPath: normSecondary,
          proposedContent: step.proposedContent,
          commandArgs: step.commandArgs,
          idempotencyKey,
          requiresSensitiveApproval: requiresSensitive,
          isNonIdempotentSideEffect: isNonIdempotent,
          expectedSha256: step.proposedContent !== undefined ? sha256Text(step.proposedContent) : undefined,
          status: 'pending',
        };
      });
      task.expectedOutcomes = task.plannedSteps.map((s) => ({
        relativePath: s.targetPath,
        action:
          s.operationType === 'file_create'
            ? 'create'
            : s.operationType === 'file_delete'
              ? 'delete'
              : s.operationType === 'file_rename'
                ? 'rename'
                : s.operationType === 'file_read'
                  ? 'verify'
                  : 'modify',
        summary: s.title,
        expectedSha256: s.expectedSha256,
      }));
    }
    if (input.validationCriteria !== undefined) {
      task.validationCriteria = input.validationCriteria;
    }

    // Invalidate all prior approvals and locks unconditionally
    task.approvedPlanHash = null;
    task.approvedStepIds = [];
    task.sensitiveApprovals = [];
    for (const step of task.plannedSteps) {
      if (step.status === 'approved') {
        step.status = 'pending';
      }
    }
    this.db.releaseExecutionLocks(task.id);

    const reason =
      input.reason?.trim() ||
      (hadPriorApproval
        ? 'Execution Plan modified after approval — previous approval invalidated; new user approval required'
        : 'Execution Plan updated — awaiting user approval');

    if (task.state !== 'AWAITING_APPROVAL') {
      this.transitionTask(task, 'AWAITING_APPROVAL', input.actorMemberId, reason);
    } else {
      task.updatedAt = new Date().toISOString();
      this.db.upsertExecutionTask(task);
      this.db.insertExecutionTransition({
        id: `tr_${crypto.randomUUID()}`,
        taskId: task.id,
        fromState: 'AWAITING_APPROVAL',
        toState: 'AWAITING_APPROVAL',
        actor: input.actorMemberId,
        reason,
        createdAt: task.updatedAt,
      });
    }

    this.recoveryService?.logActivity({
      projectId: task.projectId,
      taskId: null,
      eventType: 'agent_task',
      actor: 'agent',
      summary: reason,
      targetPath: task.targetFiles[0],
      details: `executionTaskId=${task.id}`,
      result: 'info',
    });

    return this.buildTaskDetail(task);
  }

  /**
   * Centralized backend tool & file operation gate.
   * Enforces permissions, approved step scope, path boundary, sensitive double-approval,
   * idempotency deduplication, and pre-write project fingerprint drift checks.
   */
  public async executeToolCall(input: DirectToolCallInput): Promise<{
    record: ExecutionToolCallRecord;
    task: ExecutionTaskRecord;
    deduplicated: boolean;
  }> {
    const startMs = Date.now();
    const task = this.requireTask(input.taskId);

    // 1. Idempotency check BEFORE any state mutation (prevents duplicate tool execution on retries)
    const existingCall = this.db.getExecutionToolCallByIdempotencyKey(task.id, input.idempotencyKey);
    if (existingCall && existingCall.status === 'succeeded') {
      const cached: ExecutionToolCallRecord = {
        ...existingCall,
        status: 'replayed_cached',
      };
      return { record: cached, task, deduplicated: true };
    }

    if (task.state !== 'EXECUTING') {
      const msg = `Cannot execute tool "${input.toolName}" (${input.operationType}) while task is in state ${task.state}; explicit user approval required.`;
      this.recordDeniedToolCall(task, input, input.targetPath, 'rejected', msg, startMs);
      throw new ExecutionAuthorizationError('INVALID_STATE', msg);
    }

    // 1b. Cryptographic Plan-Integrity Verification (detects any post-approval plan tampering)
    const currentPlanHash = computeExecutionPlanHash(task);
    if (!task.approvedPlanHash || task.approvedPlanHash !== currentPlanHash) {
      const msg =
        'Approved Execution Plan was modified after approval; previous approval is invalid and new user approval is required.';
      this.recordDeniedToolCall(task, input, input.targetPath, 'rejected', msg, startMs);
      task.approvedPlanHash = null;
      task.approvedStepIds = [];
      task.sensitiveApprovals = [];
      for (const s of task.plannedSteps) {
        if (s.status === 'approved') s.status = 'pending';
      }
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'AWAITING_APPROVAL', 'execution-controller', msg);
      throw new ExecutionAuthorizationError('PLAN_TAMPERED', msg);
    }

    // 2. Path boundary confinement check
    const normalizedPath = this.assertSafeRelativePath(input.accessor, input.targetPath);
    const normalizedSecondary = input.secondaryPath
      ? this.assertSafeRelativePath(input.accessor, input.secondaryPath)
      : undefined;

    // 3. RBAC role check
    const role = this.resolveMemberRole(task.projectId, input.actorMemberId);
    const roleCheck = this.checkRoleForOperation(role, input.operationType);
    if (!roleCheck.allowed) {
      this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', roleCheck.reason, startMs);
      throw new ExecutionAuthorizationError('ROLE_DENIED', roleCheck.reason);
    }

    // 4. Operation allow/restrict enforcement
    if (task.restrictedOperations.includes(input.operationType)) {
      const msg = `Operation "${input.operationType}" is explicitly restricted for task ${task.id}.`;
      this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', msg, startMs);
      throw new ExecutionAuthorizationError('OPERATION_RESTRICTED', msg);
    }

    // 5. Planned step & target file enforcement (blocks unplanned file edits & unauthorized tool calls)
    const plannedStep = task.plannedSteps.find((s) => s.id === input.stepId);
    const isTargetDeclared = task.targetFiles.includes(normalizedPath);
    if (!isTargetDeclared && input.operationType !== 'file_read') {
      const msg = `Unplanned file modification blocked: "${normalizedPath}" is not in approved targetFiles.`;
      this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', msg, startMs);
      throw new ExecutionAuthorizationError('UNPLANNED_MODIFICATION', msg);
    }

    if (task.executionMode === 'strict_deterministic' || task.executionMode === 'controlled') {
      if (!plannedStep || !task.approvedStepIds.includes(plannedStep.id)) {
        const msg = `Operation on "${normalizedPath}" (${input.operationType}) is not in the approved step list.`;
        this.recordDeniedToolCall(task, input, normalizedPath, 'awaiting_approval', msg, startMs);
        this.transitionTask(task, 'AWAITING_APPROVAL', 'execution-controller', msg);
        throw new ExecutionAuthorizationError('SENSITIVE_APPROVAL_REQUIRED', msg);
      }
      if (plannedStep.operationType !== input.operationType || plannedStep.targetPath !== normalizedPath) {
        const msg = `Tool call mismatch in ${task.executionMode}: expected ${plannedStep.operationType} on ${plannedStep.targetPath}, got ${input.operationType} on ${normalizedPath}.`;
        this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', msg, startMs);
        throw new ExecutionAuthorizationError('UNPLANNED_MODIFICATION', msg);
      }
      if (
        input.operationType === 'shell_command' &&
        JSON.stringify(input.commandArgs ?? []) !== JSON.stringify(plannedStep.commandArgs ?? [])
      ) {
        const msg = `Unapproved shell command arguments blocked: commandArgs did not match approved Execution Plan.`;
        this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', msg, startMs);
        throw new ExecutionAuthorizationError('COMMAND_DENIED', msg);
      }
    }

    // 6. Sensitive operation explicit additional approval check
    const requiresSensitive = SENSITIVE_EXECUTION_OPERATIONS.has(input.operationType);
    if (requiresSensitive && !task.sensitiveApprovals.includes(input.stepId)) {
      const msg = `Sensitive operation "${input.operationType}" on "${normalizedPath}" requires explicit additional approval.`;
      this.recordDeniedToolCall(task, input, normalizedPath, 'awaiting_approval', msg, startMs);
      this.transitionTask(task, 'AWAITING_APPROVAL', 'execution-controller', msg);
      throw new ExecutionAuthorizationError('SENSITIVE_APPROVAL_REQUIRED', msg);
    }

    // 7. Live project state fingerprint drift check BEFORE mutating files
    const projectMeta = this.resolver.resolveProjectMeta(task.projectId);
    const alreadyModifiedByThisTask = new Set(
      this.db.listExecutionSnapshots(task.id).map((s) => s.relativePath),
    );
    const currentFingerprint = await this.captureFingerprint(
      task.projectId,
      input.accessor,
      task.targetFiles,
      projectMeta,
    );
    const drift = compareProjectFingerprints(task.projectStateFingerprint, currentFingerprint, {
      ignorePaths: alreadyModifiedByThisTask,
    });
    if (!drift.matches) {
      const msg = `Unexpected external project state change detected: ${drift.reasons.join('; ')}`;
      this.recordDeniedToolCall(task, input, normalizedPath, 'blocked', msg, startMs);
      task.blockReason = msg;
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'BLOCKED', 'execution-controller', msg);
      this.emitTeamActivity(
        task.projectId,
        task.memberId,
        task.userId,
        task.agentId,
        'execution_state_drift',
        `Blocked task due to external project drift: ${drift.reasons[0]}`,
        drift.changedFiles[0] ?? normalizedPath,
        'warning',
      );
      throw new ExecutionAuthorizationError('STATE_DRIFT', msg);
    }

    // 8. Execute tool operation with pre-change snapshot capture
    const now = new Date().toISOString();
    let outputPayload: Record<string, unknown> = {};

    const existedBefore = input.accessor.exists(normalizedPath);
    const beforeContent = existedBefore ? input.accessor.read(normalizedPath) : null;
    const beforeSha256 = beforeContent !== null ? sha256Text(beforeContent) : null;

    if (input.operationType === 'file_read') {
      outputPayload = { exists: existedBefore, sha256: beforeSha256, bytes: beforeContent?.length ?? 0 };
    } else if (
      input.operationType === 'file_create' ||
      input.operationType === 'file_modify' ||
      input.operationType === 'config_change'
    ) {
      const afterContent = input.proposedContent ?? '';
      input.accessor.write(normalizedPath, afterContent);
      const afterSha256 = sha256Text(afterContent);
      const unifiedDiff = createTwoFilesPatch(
        `a/${normalizedPath}`,
        `b/${normalizedPath}`,
        beforeContent ?? '',
        afterContent,
        existedBefore ? 'before' : 'new-file',
        'after',
      );
      this.recordSnapshot(task, normalizedPath, existedBefore, beforeContent, beforeSha256, afterContent, afterSha256, unifiedDiff);
      outputPayload = { written: true, relativePath: normalizedPath, afterSha256 };
    } else if (input.operationType === 'file_delete') {
      input.accessor.delete(normalizedPath);
      const unifiedDiff = createTwoFilesPatch(
        `a/${normalizedPath}`,
        '/dev/null',
        beforeContent ?? '',
        '',
        'before',
        'deleted',
      );
      this.recordSnapshot(task, normalizedPath, existedBefore, beforeContent, beforeSha256, null, null, unifiedDiff);
      outputPayload = { deleted: true, relativePath: normalizedPath };
    } else if (input.operationType === 'file_rename') {
      if (!normalizedSecondary) {
        throw new Error('file_rename requires secondaryPath');
      }
      input.accessor.rename(normalizedPath, normalizedSecondary);
      const unifiedDiff = `--- a/${normalizedPath}\n+++ b/${normalizedSecondary}\n@@ -1 +1 @@\n-Renamed from ${normalizedPath}\n+Renamed to ${normalizedSecondary}\n`;
      this.recordSnapshot(task, normalizedPath, existedBefore, beforeContent, beforeSha256, null, null, unifiedDiff);
      this.recordSnapshot(
        task,
        normalizedSecondary,
        false,
        null,
        null,
        beforeContent,
        beforeSha256,
        unifiedDiff,
      );
      outputPayload = { renamedFrom: normalizedPath, renamedTo: normalizedSecondary };
    } else if (input.operationType === 'shell_command') {
      const argv = input.commandArgs ?? [];
      if (argv.length === 0 || !argv[0].trim()) {
        const msg = 'Approved shell_command step is missing an executable in commandArgs[0].';
        this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', msg, startMs);
        throw new ExecutionAuthorizationError('COMMAND_DENIED', msg);
      }
      const cmdSafety = validateExecutionCommandSafety(argv[0], argv.slice(1));
      if (!cmdSafety.ok) {
        this.recordDeniedToolCall(task, input, normalizedPath, 'rejected', cmdSafety.reason, startMs);
        throw new ExecutionAuthorizationError('COMMAND_DENIED', cmdSafety.reason);
      }
      if (input.accessor.mode === 'disk') {
        const [bin, ...args] = argv;
        const { stdout, stderr } = await execFileAsync(bin, args, {
          cwd: input.accessor.projectRoot,
          shell: false,
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
        });
        outputPayload = {
          operationType: input.operationType,
          command: bin,
          args,
          stdout: String(stdout).slice(0, 4000),
          stderr: String(stderr).slice(0, 4000),
          exitCode: 0,
          runtimeMode: 'disk',
        };
      } else {
        outputPayload = {
          operationType: input.operationType,
          targetPath: normalizedPath,
          commandArgs: argv,
          audited: true,
          runtimeMode: input.accessor.mode,
        };
      }
    } else {
      // Audited sensitive non-file operations (dependency_install, git_*)
      // Executed strictly without shell:true; in virtual/preview mode recorded cleanly with explicit status.
      outputPayload = {
        operationType: input.operationType,
        targetPath: normalizedPath,
        commandArgs: input.commandArgs ?? [],
        audited: true,
        runtimeMode: input.accessor.mode,
      };
    }

    const completedAt = new Date().toISOString();
    const record: ExecutionToolCallRecord = {
      id: `tc_${crypto.randomUUID()}`,
      taskId: task.id,
      stepId: input.stepId,
      idempotencyKey: input.idempotencyKey,
      operationType: input.operationType,
      toolName: input.toolName,
      targetPath: normalizedPath,
      inputJson: JSON.stringify({
        operationType: input.operationType,
        targetPath: normalizedPath,
        secondaryPath: normalizedSecondary,
        contentSha256: input.proposedContent !== undefined ? sha256Text(input.proposedContent) : undefined,
        commandArgs: input.commandArgs,
      }),
      outputJson: JSON.stringify(outputPayload),
      status: 'succeeded',
      requiresExtraApproval: requiresSensitive,
      approvedBy: input.actorMemberId,
      errorMessage: null,
      durationMs: Math.max(1, Date.now() - startMs),
      createdAt: now,
      completedAt,
    };

    this.db.insertExecutionToolCall(record);

    if (plannedStep) {
      plannedStep.status = 'executed';
      task.currentStepIndex = Math.max(task.currentStepIndex, plannedStep.index + 1);
      task.updatedAt = completedAt;
      this.db.upsertExecutionTask(task);
    }

    this.recoveryService?.logActivity({
      projectId: task.projectId,
      taskId: null,
      eventType: input.operationType === 'file_delete' ? 'file_deleted' : input.operationType === 'file_create' ? 'file_created' : 'file_modified',
      actor: 'agent',
      summary: `[${task.executionMode}] Executed ${input.operationType} on ${normalizedPath}`,
      targetPath: normalizedPath,
      details: `executionTaskId=${task.id}`,
      result: 'success',
    });

    return { record, task, deduplicated: false };
  }

  /**
   * Executes all approved steps of a task sequentially through executeToolCall,
   * then transitions into VERIFYING and validates expected outcomes + unexpected changes.
   */
  public async executeApprovedTask(input: ExecuteExecutionTaskInput): Promise<ExecutionTaskDetail> {
    const task = this.requireTask(input.taskId);
    if (task.state !== 'EXECUTING') {
      throw new ExecutionAuthorizationError(
        'INVALID_STATE',
        `Task ${task.id} is in state ${task.state}; approve the plan before executing.`,
      );
    }

    // One Task, One Active Execution Owner:
    // 1. Re-verify pinned provider is available & satisfies executionMode enforcement.
    const pinnedProvider: ExecutionProviderId = task.executionProvider ?? 'native_gemini';
    const liveProviderHealth = await this.providerRegistry.assertProviderSelectable(
      pinnedProvider,
      task.executionMode,
    );

    // 2. Prevent running the same task simultaneously through two providers or duplicate active sessions.
    const activeSessions = this.db.listActiveProviderSessionsForTask(task.id);
    const foreignSession = activeSessions.find((s) => s.executionProvider !== pinnedProvider);
    if (foreignSession) {
      throw new ProviderSelectionError(
        'PROVIDER_SWITCH_BLOCKED',
        `Task ${task.id} already has an active session owned by "${foreignSession.executionProvider}" (${foreignSession.providerSessionId ?? foreignSession.launchOperationId}). One task cannot run through two providers simultaneously; pause and switch providers cleanly first.`,
      );
    }

    // 3. Mandatory Fail-Closed Security Gate (Section 8C):
    // Unverified providers (approvalEnforcementLevel !== FULL or executionTrustLevel !== VERIFIED)
    // MUST NOT have mutating operations classified as approval-compliant or deterministically COMPLETED.
    const enforcement = task.approvalEnforcementLevel ?? liveProviderHealth.approvalEnforcementLevel;
    const trust = task.executionTrustLevel ?? liveProviderHealth.executionTrustLevel;
    if (enforcement !== 'FULL' || trust !== 'VERIFIED') {
      const msg = `Fail-closed execution gate: provider "${pinnedProvider}" has approvalEnforcementLevel=${enforcement} and executionTrustLevel=${trust}. Unverified provider operations cannot be classified as approval-compliant or marked deterministically COMPLETED. Switch to Native Agent Bridge for controlled mutations.`;
      task.blockReason = msg;
      task.errorMessage = msg;
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'BLOCKED', 'execution-controller', msg);
      this.recordProviderEvent(task, 'AGENT_BLOCKED', 'blocked', {
        fileRefs: task.targetFiles,
        confirmed: true,
        rawPayload: { approvalEnforcementLevel: enforcement, executionTrustLevel: trust },
      });
      this.emitTeamActivity(
        task.projectId,
        task.memberId,
        task.userId,
        task.agentId,
        'execution_unverified_provider_blocked',
        `Blocked unverified provider (${pinnedProvider}) from claiming controlled completion`,
        task.targetFiles[0],
        'warning',
      );
      return this.buildTaskDetail(this.requireTask(task.id));
    }

    // Verify approved Execution Plan integrity before touching any files
    const livePlanHash = computeExecutionPlanHash(task);
    if (!task.approvedPlanHash || task.approvedPlanHash !== livePlanHash) {
      const msg =
        'Approved Execution Plan was modified after approval; previous approval is invalid and new user approval is required.';
      task.approvedPlanHash = null;
      task.approvedStepIds = [];
      task.sensitiveApprovals = [];
      for (const s of task.plannedSteps) {
        if (s.status === 'approved') s.status = 'pending';
      }
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'AWAITING_APPROVAL', 'execution-controller', msg);
      this.recoveryService?.logActivity({
        projectId: task.projectId,
        taskId: null,
        eventType: 'error',
        actor: 'system',
        summary: msg,
        targetPath: task.targetFiles[0],
        details: `executionTaskId=${task.id}`,
        result: 'rejected',
      });
      return this.buildTaskDetail(this.requireTask(task.id));
    }

    const accessor = this.resolver.resolveAccessor(task.projectId, input.virtualFiles);
    const baselineFiles = new Set(accessor.listAllRelativePaths());

    // Pre-execution project state drift gate (catches external changes after approval before step loop starts)
    const preMeta = this.resolver.resolveProjectMeta(task.projectId);
    const alreadyMutated = new Set(this.db.listExecutionSnapshots(task.id).map((s) => s.relativePath));
    const preFingerprint = await this.captureFingerprint(task.projectId, accessor, task.targetFiles, preMeta);
    const preDrift = compareProjectFingerprints(task.projectStateFingerprint, preFingerprint, {
      ignorePaths: alreadyMutated,
    });
    if (!preDrift.matches) {
      const msg = `Unexpected external project state change detected after approval: ${preDrift.reasons.join('; ')}`;
      task.blockReason = msg;
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'BLOCKED', 'execution-controller', msg);
      this.emitTeamActivity(
        task.projectId,
        task.memberId,
        task.userId,
        task.agentId,
        'execution_state_drift',
        `Paused task due to project change after approval: ${preDrift.reasons[0]}`,
        preDrift.changedFiles[0] ?? task.targetFiles[0],
        'warning',
      );
      return this.buildTaskDetail(this.requireTask(task.id), accessor);
    }

    for (let i = task.currentStepIndex; i < task.plannedSteps.length; i++) {
      const step = task.plannedSteps[i];
      if (step.status === 'executed' || step.status === 'skipped') continue;

      try {
        await this.executeToolCall({
          taskId: task.id,
          stepId: step.id,
          actorMemberId: input.actorMemberId,
          idempotencyKey: step.idempotencyKey,
          operationType: step.operationType,
          toolName: step.toolName,
          targetPath: step.targetPath,
          secondaryPath: step.secondaryPath,
          proposedContent: step.proposedContent,
          commandArgs: step.commandArgs,
          accessor,
        });
      } catch (err) {
        if (err instanceof ExecutionAuthorizationError) {
          if (
            err.code === 'SENSITIVE_APPROVAL_REQUIRED' ||
            err.code === 'STATE_DRIFT' ||
            err.code === 'PLAN_TAMPERED'
          ) {
            return this.buildTaskDetail(this.requireTask(task.id), accessor);
          }
        }
        const latest = this.requireTask(task.id);
        step.status = 'failed';
        latest.plannedSteps[i].status = 'failed';
        latest.errorMessage = err instanceof Error ? err.message : String(err);
        this.db.releaseExecutionLocks(latest.id);
        if (latest.state === 'EXECUTING') {
          this.transitionTask(latest, 'ROLLBACK_REQUIRED', 'execution-controller', latest.errorMessage);
        }
        return this.buildTaskDetail(latest, accessor);
      }

      if (input.stopAfterOneStep) {
        return this.buildTaskDetail(this.requireTask(task.id), accessor);
      }
    }

    // All steps executed -> Post-Task Verification
    const readyTask = this.requireTask(task.id);
    this.transitionTask(readyTask, 'VERIFYING', 'execution-controller', 'Running post-execution verification checks');
    this.recordProviderEvent(readyTask, 'VERIFICATION_STARTED', 'info', {
      fileRefs: readyTask.targetFiles,
      gitRef: readyTask.baseGitCommit,
    });

    const report = await this.runPostTaskVerification(readyTask, accessor, baselineFiles);
    readyTask.verificationReport = report;
    this.db.releaseExecutionLocks(readyTask.id);

    if (report.toolUnavailable) {
      readyTask.blockReason = report.summary;
      readyTask.errorMessage = report.summary;
      this.transitionTask(readyTask, 'BLOCKED', 'execution-controller', report.summary);
      this.recordProviderEvent(readyTask, 'VERIFICATION_FAILED', 'blocked', {
        fileRefs: readyTask.targetFiles,
        rawPayload: { toolUnavailable: true, summary: report.summary },
      });
      this.emitTeamActivity(
        readyTask.projectId,
        readyTask.memberId,
        readyTask.userId,
        readyTask.agentId,
        'execution_verification_blocked',
        `Verification tool unavailable for "${readyTask.objective}" — task remains BLOCKED`,
        readyTask.targetFiles[0],
        'warning',
      );
    } else if (report.passed) {
      readyTask.completedAt = new Date().toISOString();
      this.transitionTask(readyTask, 'COMPLETED', 'execution-controller', report.summary);
      this.recordProviderEvent(readyTask, 'VERIFICATION_PASSED', 'success', {
        fileRefs: report.expectedFilesVerified,
        gitRef: report.checkpointId,
        rawPayload: { checksCount: report.checks.length },
      });
      this.emitTeamActivity(
        readyTask.projectId,
        readyTask.memberId,
        readyTask.userId,
        readyTask.agentId,
        'execution_completed',
        `Completed [${readyTask.executionMode}] task: ${readyTask.objective}`,
        readyTask.targetFiles[0],
        'success',
      );
    } else {
      readyTask.errorMessage = report.summary;
      const failedCommandTest = report.checks.some((c) => {
        if (c.passed) return false;
        const crit = readyTask.validationCriteria.find((vc) => vc.id === c.criterionId);
        return crit?.kind === 'command_test';
      });
      const failureState: ExecutionState = failedCommandTest ? 'VERIFICATION_FAILED' : 'ROLLBACK_REQUIRED';
      this.transitionTask(readyTask, failureState, 'execution-controller', report.summary);
      this.recordProviderEvent(readyTask, 'VERIFICATION_FAILED', 'failed', {
        fileRefs: readyTask.targetFiles,
        rawPayload: { failureState, summary: report.summary },
      });
      this.emitTeamActivity(
        readyTask.projectId,
        readyTask.memberId,
        readyTask.userId,
        readyTask.agentId,
        'execution_verification_failed',
        `Verification failed for task "${readyTask.objective}" (${failureState})`,
        readyTask.targetFiles[0],
        'error',
      );
    }

    return this.buildTaskDetail(readyTask, accessor);
  }

  /**
   * Resolves a BLOCKED task (due to external state drift or concurrent lock)
   * either by rebaselining the fingerprint & returning to AWAITING_APPROVAL, or cancelling cleanly.
   */
  public async revalidateBlockedTask(input: RevalidateExecutionTaskInput): Promise<ExecutionTaskDetail> {
    const task = this.requireTask(input.taskId);
    if (task.state !== 'BLOCKED') {
      throw new ExecutionAuthorizationError(
        'INVALID_STATE',
        `Task ${task.id} is in state ${task.state} and does not require revalidation.`,
      );
    }

    if (input.resolution === 'cancel') {
      this.db.releaseExecutionLocks(task.id);
      this.transitionTask(task, 'CANCELLED', input.actorMemberId, 'Cancelled blocked task instead of rebaselining');
      return this.buildTaskDetail(task);
    }

    const accessor = this.resolver.resolveAccessor(task.projectId, input.virtualFiles);
    const projectMeta = this.resolver.resolveProjectMeta(task.projectId);

    this.transitionTask(task, 'VALIDATION', input.actorMemberId, 'Revalidating project state fingerprint and locks');

    const lockConflicts = this.detectConcurrentConflicts(
      task.projectId,
      task.id,
      task.agentId,
      task.memberId,
      task.targetFiles,
    );
    if (lockConflicts.length > 0) {
      task.blockReason = lockConflicts.join(' | ');
      this.transitionTask(task, 'BLOCKED', 'execution-controller', task.blockReason);
      return this.buildTaskDetail(task, accessor);
    }

    const freshFingerprint = await this.captureFingerprint(task.projectId, accessor, task.targetFiles, projectMeta);
    task.projectStateFingerprint = freshFingerprint;
    task.baseGitCommit = freshFingerprint.gitCommit;
    task.blockReason = null;
    this.transitionTask(
      task,
      'AWAITING_APPROVAL',
      input.actorMemberId,
      `Rebaselined project fingerprint (${freshFingerprint.fingerprintHash.slice(0, 12)}) — awaiting renewed approval`,
    );

    return this.buildTaskDetail(task, accessor);
  }

  /**
   * Safe task-level rollback: restores ONLY files modified by this task, and explicitly
   * preserves any file that an unrelated user or teammate modified AFTER this task ran.
   */
  public rollbackExecutionTask(input: RollbackExecutionTaskInput): ExecutionRollbackResult {
    const task = this.requireTask(input.taskId);
    this.recordProviderEvent(task, 'RECOVERY_STARTED', 'info', {
      fileRefs: task.targetFiles,
      rawPayload: { actorMemberId: input.actorMemberId },
    });
    const accessor = this.resolver.resolveAccessor(task.projectId, input.virtualFiles);
    const snapshots = this.db.listExecutionSnapshots(task.id);

    const restoredFiles: string[] = [];
    const preservedExternalFiles: Array<{ relativePath: string; reason: string }> = [];

    // Process snapshots in reverse chronological order so multi-step edits unwind cleanly
    const seenPaths = new Set<string>();
    const orderedEarliestPerPath = new Map<string, ExecutionFileSnapshotRecord>();
    const orderedLatestPerPath = new Map<string, ExecutionFileSnapshotRecord>();

    for (const snap of snapshots) {
      if (!orderedEarliestPerPath.has(snap.relativePath)) {
        orderedEarliestPerPath.set(snap.relativePath, snap);
      }
      orderedLatestPerPath.set(snap.relativePath, snap);
    }

    for (const [relativePath, earliest] of orderedEarliestPerPath.entries()) {
      if (seenPaths.has(relativePath)) continue;
      seenPaths.add(relativePath);

      const latest = orderedLatestPerPath.get(relativePath)!;
      const currentlyExists = accessor.exists(relativePath);
      const currentContent = currentlyExists ? accessor.read(relativePath) : null;
      const currentSha = currentContent !== null ? sha256Text(currentContent) : null;

      // Safety check: did a user or teammate modify this file AFTER our task wrote it?
      const matchesOurAfterState =
        (latest.afterSha256 === null && !currentlyExists) ||
        (latest.afterSha256 !== null && currentSha === latest.afterSha256);

      if (!matchesOurAfterState) {
        preservedExternalFiles.push({
          relativePath,
          reason:
            'File was modified externally after this task executed; preserved to protect unrelated user/teammate edits.',
        });
        continue;
      }

      if (!earliest.existedBefore) {
        if (currentlyExists) {
          accessor.delete(relativePath);
        }
        restoredFiles.push(relativePath);
      } else {
        accessor.write(relativePath, earliest.beforeContent ?? '');
        restoredFiles.push(relativePath);
      }
    }

    this.db.releaseExecutionLocks(task.id);

    if (
      task.state === 'EXECUTING' ||
      task.state === 'VERIFYING' ||
      task.state === 'VERIFICATION_FAILED' ||
      task.state === 'BLOCKED' ||
      task.state === 'FAILED'
    ) {
      this.transitionTask(task, 'ROLLBACK_REQUIRED', input.actorMemberId, 'Initiated task rollback');
    }
    if (task.state === 'ROLLBACK_REQUIRED') {
      this.transitionTask(
        task,
        'CANCELLED',
        input.actorMemberId,
        `Rolled back ${restoredFiles.length} file(s); preserved ${preservedExternalFiles.length} externally edited file(s).`,
      );
    } else {
      // Completed task rolled back post-hoc -> record audit transition entry without violating terminal state
      this.db.insertExecutionTransition({
        id: `tr_${crypto.randomUUID()}`,
        taskId: task.id,
        fromState: task.state,
        toState: task.state,
        actor: input.actorMemberId,
        reason: `Post-completion rollback restored ${restoredFiles.length} file(s); preserved ${preservedExternalFiles.length} externally modified file(s).`,
        createdAt: new Date().toISOString(),
      });
    }

    const summary = `Rolled back ${restoredFiles.length} file(s) from task ${task.id}${
      preservedExternalFiles.length > 0
        ? ` (${preservedExternalFiles.length} externally modified file(s) preserved safely)`
        : ''
    }.`;

    this.recoveryService?.logActivity({
      projectId: task.projectId,
      taskId: null,
      eventType: 'restore_executed',
      actor: 'user',
      summary,
      details: `executionTaskId=${task.id}`,
      result: 'success',
    });

    this.emitTeamActivity(
      task.projectId,
      input.actorMemberId,
      input.actorMemberId,
      task.agentId,
      'execution_rolled_back',
      summary,
      restoredFiles[0],
      'warning',
    );

    return {
      task: this.requireTask(task.id),
      restoredFiles,
      preservedExternalFiles,
      updatedVirtualFiles: accessor.exportVirtualFiles?.(),
      summary,
    };
  }

  /**
   * Startup crash recovery: detects any tasks left in EXECUTING or VERIFYING across restarts,
   * releases stale locks, preserves all snapshots, and moves them safely to ROLLBACK_REQUIRED.
   */
  public recoverInterruptedExecutionTasks(): ExecutionTaskRecord[] {
    const interrupted = this.db.listExecutionTasksByStates(['EXECUTING', 'VERIFYING']);
    const recovered: ExecutionTaskRecord[] = [];
    for (const task of interrupted) {
      this.db.releaseExecutionLocks(task.id);
      task.errorMessage = 'Task was interrupted unexpectedly before completion. Pre-change snapshots were preserved for safe rollback.';
      this.transitionTask(task, 'ROLLBACK_REQUIRED', 'system-recovery', task.errorMessage);
      this.recoveryService?.logActivity({
        projectId: task.projectId,
        taskId: null,
        eventType: 'error',
        actor: 'system',
        summary: `Recovered interrupted deterministic task "${task.objective}" -> ROLLBACK_REQUIRED`,
        details: `executionTaskId=${task.id}`,
        result: 'error',
      });
      recovered.push(this.requireTask(task.id));
    }
    return recovered;
  }

  /**
   * Safe deterministic execution replay.
   * Reproduces recorded file operations deterministically with the original seed and prompt version.
   * Blocks blind repetition of non-idempotent / external side-effect steps unless explicitly listed in reauthorizedStepIds.
   */
  public async replayExecutionTask(input: ReplayExecutionTaskInput): Promise<ExecutionReplayResult> {
    const sourceTask = this.requireTask(input.sourceTaskId);
    const replayMode = input.replayMode ?? 'deterministic_replay';
    const reauthorized = new Set(input.reauthorizedStepIds ?? []);

    const blockedNonIdempotentStepIds = sourceTask.plannedSteps
      .filter((s) => s.isNonIdempotentSideEffect && !reauthorized.has(s.id))
      .map((s) => s.id);

    const stepsToPlan =
      input.proposedSteps && input.proposedSteps.length > 0
        ? input.proposedSteps
        : sourceTask.plannedSteps.map((s) => ({
            title: s.title,
            description: s.description,
            operationType: s.operationType,
            toolName: s.toolName,
            targetPath: s.targetPath,
            secondaryPath: s.secondaryPath,
            proposedContent: s.proposedContent,
            commandArgs: s.commandArgs,
          }));

    // Gemini re-execution ALWAYS requires a fresh Execution Plan and explicit new user approval
    // (never inherits previous approvals or auto-executes in flexible mode).
    const effectiveMode: ExecutionMode =
      replayMode === 'gemini_reexecute' && sourceTask.executionMode === 'flexible'
        ? 'controlled'
        : sourceTask.executionMode;

    const created = await this.createAndPlanTask({
      projectId: sourceTask.projectId,
      agentId: sourceTask.agentId,
      userId: sourceTask.userId,
      memberId: sourceTask.memberId ?? input.actorMemberId,
      objective:
        replayMode === 'gemini_reexecute'
          ? `[Gemini Re-Execution] ${sourceTask.objective}`
          : `[Replay] ${sourceTask.objective}`,
      executionMode: effectiveMode,
      executionProvider: sourceTask.executionProvider ?? 'native_gemini',
      providerWorktreeId: sourceTask.providerWorktreeId ?? undefined,
      model: sourceTask.environmentSnapshot.model,
      seed: sourceTask.seed,
      promptVersion: sourceTask.promptVersion,
      allowedOperations: sourceTask.allowedOperations,
      restrictedOperations: sourceTask.restrictedOperations,
      targetFiles: sourceTask.targetFiles,
      steps: stepsToPlan,
      validationCriteria:
        replayMode === 'gemini_reexecute' && input.proposedSteps && input.proposedSteps.length > 0
          ? undefined
          : sourceTask.validationCriteria,
      virtualFiles: input.virtualFiles,
    });

    // Link replayedFromTaskId
    created.task.replayedFromTaskId = sourceTask.id;
    created.task.attemptNumber = (sourceTask.attemptNumber ?? 1) + 1;
    this.db.upsertExecutionTask(created.task);
    this.recordProviderEvent(created.task, 'REPLAY_STARTED', 'info', {
      fileRefs: created.task.targetFiles,
      rawPayload: { sourceTaskId: sourceTask.id, replayMode },
    });

    // If blocked due to locks/validation, return immediately
    if (created.task.state === 'BLOCKED' || created.task.state === 'REJECTED') {
      return {
        replayedTask: this.buildTaskDetail(created.task),
        blockedNonIdempotentStepIds,
        reproducedStepIds: [],
        stateDriftDetected: false,
        requiresNewPlanAndApproval: replayMode === 'gemini_reexecute',
        summary: `Replay created (${created.task.id}) but stopped in state ${created.task.state}: ${created.task.blockReason ?? created.task.errorMessage}`,
      };
    }

    // Security Gate (Test 8): Re-executing via Gemini ALWAYS stops in AWAITING_APPROVAL
    // requiring a newly reviewed Execution Plan and fresh user approval.
    if (replayMode === 'gemini_reexecute') {
      created.task.approvedPlanHash = null;
      created.task.approvedStepIds = [];
      created.task.sensitiveApprovals = [];
      this.db.releaseExecutionLocks(created.task.id);
      if (created.task.state !== 'AWAITING_APPROVAL') {
        this.transitionTask(
          created.task,
          'AWAITING_APPROVAL',
          'execution-controller',
          'Gemini re-execution requires a newly reviewed Execution Plan and explicit new user approval',
        );
      } else {
        this.db.upsertExecutionTask(created.task);
      }
      return {
        replayedTask: this.buildTaskDetail(this.requireTask(created.task.id)),
        blockedNonIdempotentStepIds,
        reproducedStepIds: [],
        stateDriftDetected: false,
        requiresNewPlanAndApproval: true,
        summary: `Gemini re-execution created a new Execution Plan (${created.task.id}) in AWAITING_APPROVAL; new user approval is required before execution.`,
      };
    }

    // Security Gate (Test 7): Deterministic replay compares live workspace state against
    // sourceTask's original baseline fingerprint and blocks unsafe execution on drift.
    const replayDrift = compareProjectFingerprints(
      sourceTask.projectStateFingerprint,
      created.task.projectStateFingerprint,
    );
    if (!replayDrift.matches) {
      const driftMsg = `Replay blocked: current project state differs from source task baseline (${replayDrift.reasons.join('; ')})`;
      created.task.approvedPlanHash = null;
      created.task.approvedStepIds = [];
      created.task.sensitiveApprovals = [];
      created.task.blockReason = driftMsg;
      this.db.releaseExecutionLocks(created.task.id);
      this.transitionTask(created.task, 'BLOCKED', 'execution-controller', driftMsg);
      this.recoveryService?.logActivity({
        projectId: sourceTask.projectId,
        taskId: null,
        eventType: 'error',
        actor: 'system',
        summary: driftMsg,
        targetPath: replayDrift.changedFiles[0] ?? sourceTask.targetFiles[0],
        details: `executionTaskId=${created.task.id};sourceTaskId=${sourceTask.id}`,
        result: 'rejected',
      });
      return {
        replayedTask: this.buildTaskDetail(this.requireTask(created.task.id)),
        blockedNonIdempotentStepIds,
        reproducedStepIds: [],
        stateDriftDetected: true,
        stateDriftReasons: replayDrift.reasons,
        requiresNewPlanAndApproval: true,
        summary: driftMsg,
      };
    }

    // If any non-idempotent side-effect steps lack renewed authorization, do NOT blindly execute them!
    if (blockedNonIdempotentStepIds.length > 0) {
      return {
        replayedTask: this.buildTaskDetail(created.task),
        blockedNonIdempotentStepIds,
        reproducedStepIds: [],
        stateDriftDetected: false,
        requiresNewPlanAndApproval: true,
        summary: `Replay paused in ${created.task.state}: ${blockedNonIdempotentStepIds.length} non-idempotent step(s) require explicit renewed authorization before replay.`,
      };
    }

    // Map source reauthorized step indices to the newly created step IDs
    const reauthorizedIndices = new Set(
      sourceTask.plannedSteps
        .filter((s) => reauthorized.has(s.id))
        .map((s) => s.index),
    );
    const newSensitiveApprovals = created.task.plannedSteps
      .filter((s) => s.requiresSensitiveApproval && (reauthorizedIndices.has(s.index) || !s.isNonIdempotentSideEffect))
      .map((s) => s.id);

    if (created.task.state === 'AWAITING_APPROVAL') {
      this.approveOrRejectPlan({
        taskId: created.task.id,
        actorMemberId: input.actorMemberId,
        decision: 'approve',
        approvedStepIds: created.task.plannedSteps.map((s) => s.id),
        sensitiveApprovalStepIds: newSensitiveApprovals,
        reason: `Replay authorized from source task ${sourceTask.id}`,
      });
    }

    const executed = await this.executeApprovedTask({
      taskId: created.task.id,
      actorMemberId: input.actorMemberId,
      virtualFiles: input.virtualFiles,
    });

    const reproducedStepIds = executed.task.plannedSteps
      .filter((s) => s.status === 'executed')
      .map((s) => s.id);

    return {
      replayedTask: executed,
      blockedNonIdempotentStepIds: [],
      reproducedStepIds,
      stateDriftDetected: false,
      requiresNewPlanAndApproval: false,
      updatedVirtualFiles: executed.updatedVirtualFiles,
      summary: `Replayed ${reproducedStepIds.length} step(s) from ${sourceTask.id} -> ${executed.task.state}.`,
    };
  }

  public cancelTask(input: CancelExecutionTaskInput): ExecutionTaskDetail {
    const task = this.requireTask(input.taskId);
    this.db.releaseExecutionLocks(task.id);
    this.transitionTask(task, 'CANCELLED', input.actorMemberId, input.reason?.trim() || 'Cancelled by user');
    return this.buildTaskDetail(task);
  }

  // --- Internal Helpers ---

  private requireTask(taskId: string): ExecutionTaskRecord {
    const task = this.db.getExecutionTask(taskId);
    if (!task) {
      throw new Error(`Execution task not found: ${taskId}`);
    }
    return task;
  }

  private assertSafeRelativePath(accessor: ExecutionFileAccessor, rawPath: string): string {
    try {
      const { normalizedRelative } = resolveWithinProject(accessor.projectRoot, rawPath, {
        checkSymlinks: accessor.mode === 'disk',
      });
      return normalizedRelative;
    } catch (err) {
      if (err instanceof PathBoundaryError) {
        throw new ExecutionAuthorizationError('PATH_BOUNDARY', err.message);
      }
      throw err;
    }
  }

  private transitionTask(task: ExecutionTaskRecord, nextState: ExecutionState, actor: string, reason: string): void {
    const prevState = task.state;
    assertValidExecutionTransition(prevState, nextState, reason);
    if (nextState === 'COMPLETED') {
      if (!task.verificationReport || !task.verificationReport.passed || task.verificationReport.toolUnavailable) {
        throw new InvalidExecutionStateTransitionError(
          prevState,
          nextState,
          'Task cannot enter COMPLETED without a passing verification report and available verification tools',
        );
      }
    }
    const now = new Date().toISOString();
    task.state = nextState;
    task.updatedAt = now;
    this.db.upsertExecutionTask(task);
    this.db.insertExecutionTransition({
      id: `tr_${crypto.randomUUID()}`,
      taskId: task.id,
      fromState: prevState,
      toState: nextState,
      actor,
      reason,
      createdAt: now,
    });
  }

  private recordDeniedToolCall(
    task: ExecutionTaskRecord,
    input: DirectToolCallInput,
    normalizedPath: string,
    status: ExecutionToolCallRecord['status'],
    errorMessage: string,
    startMs: number,
  ): void {
    const now = new Date().toISOString();
    this.db.insertExecutionToolCall({
      id: `tc_${crypto.randomUUID()}`,
      taskId: task.id,
      stepId: input.stepId,
      idempotencyKey: `${input.idempotencyKey}:denied:${crypto.randomBytes(3).toString('hex')}`,
      operationType: input.operationType,
      toolName: input.toolName,
      targetPath: normalizedPath,
      inputJson: JSON.stringify({
        operationType: input.operationType,
        targetPath: normalizedPath,
        commandArgs: input.commandArgs,
      }),
      outputJson: null,
      status,
      requiresExtraApproval: SENSITIVE_EXECUTION_OPERATIONS.has(input.operationType),
      approvedBy: null,
      errorMessage,
      durationMs: Math.max(1, Date.now() - startMs),
      createdAt: now,
      completedAt: now,
    });

    this.recoveryService?.logActivity({
      projectId: task.projectId,
      taskId: null,
      eventType: 'error',
      actor: 'agent',
      summary: `[BLOCKED] ${input.operationType} (${input.toolName}) on ${normalizedPath}: ${errorMessage}`,
      targetPath: normalizedPath,
      details: `executionTaskId=${task.id}`,
      result: 'rejected',
    });
  }

  private recordSnapshot(
    task: ExecutionTaskRecord,
    relativePath: string,
    existedBefore: boolean,
    beforeContent: string | null,
    beforeSha256: string | null,
    afterContent: string | null,
    afterSha256: string | null,
    unifiedDiff: string,
  ): void {
    const now = new Date().toISOString();
    this.db.insertExecutionSnapshot({
      id: `esnap_${crypto.randomUUID()}`,
      taskId: task.id,
      projectId: task.projectId,
      relativePath,
      existedBefore,
      beforeContent,
      beforeSha256,
      afterContent,
      afterSha256,
      unifiedDiff,
      createdAt: now,
    });
  }

  private async captureFingerprint(
    projectId: string,
    accessor: ExecutionFileAccessor,
    targetFiles: string[],
    projectMeta: { engineType: EngineType; engineVersion: string; rootPath: string | null; gitBranch: string | null },
  ): Promise<ProjectStateFingerprint> {
    let gitCommit = 'uncommitted-workspace';
    let gitBranch = projectMeta.gitBranch;
    let uncommittedFiles: string[] = [];

    if (this.gitService && projectMeta.rootPath && accessor.mode === 'disk') {
      try {
        const repoState = await this.gitService.getRepoState(projectMeta.rootPath);
        if (repoState.isRepository) {
          gitBranch = repoState.currentBranch;
          gitCommit = repoState.commits[0]?.hash ?? 'git-no-commits';
          uncommittedFiles = repoState.changedFiles.map((f) => f.relativePath);
        }
      } catch {
        // Keep workspace fallback commit marker when Git is unavailable
      }
    }

    const trackedPaths = new Set<string>(targetFiles);
    for (const manifest of ['Packages/manifest.json', 'package.json', 'ProjectSettings/ProjectVersion.txt']) {
      if (accessor.exists(manifest)) {
        trackedPaths.add(manifest);
      }
    }

    const files: Array<{ relativePath: string; content: string }> = [];
    for (const relPath of trackedPaths) {
      if (accessor.exists(relPath)) {
        files.push({ relativePath: relPath, content: accessor.read(relPath) });
      }
    }

    let dependencyManifestContent: string | null = null;
    if (accessor.exists('Packages/manifest.json')) {
      dependencyManifestContent = accessor.read('Packages/manifest.json');
    } else if (accessor.exists('package.json')) {
      dependencyManifestContent = accessor.read('package.json');
    }

    return computeProjectStateFingerprint({
      gitCommit,
      gitBranch,
      uncommittedFiles,
      engineType: projectMeta.engineType,
      engineVersion: projectMeta.engineVersion,
      dependencyManifestContent,
      files,
    });
  }

  private captureEnvironmentSnapshot(params: {
    model: string;
    promptVersion: string;
    executionMode: ExecutionMode;
    seed: number;
    allowedOperations: ExecutionOperationKind[];
    projectMeta: { engineType: EngineType; engineVersion: string };
    accessor: ExecutionFileAccessor;
    objective: string;
  }): ExecutionEnvironmentSnapshot {
    const dependencies: Record<string, string> = {};
    for (const manifestPath of ['Packages/manifest.json', 'package.json']) {
      if (params.accessor.exists(manifestPath)) {
        try {
          const parsed = JSON.parse(params.accessor.read(manifestPath)) as {
            dependencies?: Record<string, string>;
          };
          if (parsed.dependencies && typeof parsed.dependencies === 'object') {
            for (const [k, v] of Object.entries(parsed.dependencies)) {
              if (typeof v === 'string') {
                dependencies[k] = v;
              }
            }
          }
        } catch {
          // Ignore invalid JSON manifests
        }
      }
    }

    return {
      model: params.model,
      promptVersion: params.promptVersion,
      executionMode: params.executionMode,
      seed: params.seed,
      availableTools: params.allowedOperations,
      engineType: params.projectMeta.engineType,
      engineVersion: params.projectMeta.engineVersion,
      nodeVersion: process.version,
      platform: process.platform,
      dependencies,
      contextSummary: `Objective: ${params.objective.slice(0, 160)}`,
      capturedAt: new Date().toISOString(),
    };
  }

  private buildDefaultValidationCriteria(
    steps: PlannedExecutionStep[],
    mode: ExecutionMode,
  ): ExecutionValidationCriterion[] {
    const criteria: ExecutionValidationCriterion[] = [];
    for (const step of steps) {
      if (step.operationType === 'file_create' || step.operationType === 'file_modify' || step.operationType === 'config_change') {
        criteria.push({
          id: `crit_exists_${step.id}`,
          label: `Verify ${step.targetPath} exists after ${step.operationType}`,
          kind: 'file_exists',
          targetPath: step.targetPath,
        });
        if (step.expectedSha256) {
          criteria.push({
            id: `crit_sha_${step.id}`,
            label: `Verify deterministic SHA-256 hash of ${step.targetPath}`,
            kind: 'sha256_matches',
            targetPath: step.targetPath,
            expectedValue: step.expectedSha256,
          });
        }
      } else if (step.operationType === 'file_delete') {
        criteria.push({
          id: `crit_deleted_${step.id}`,
          label: `Verify ${step.targetPath} was removed`,
          kind: 'file_not_exists',
          targetPath: step.targetPath,
        });
      }
    }

    if (mode === 'strict_deterministic' || mode === 'controlled') {
      criteria.push({
        id: 'crit_no_unexpected_changes',
        label: 'Verify zero unexpected file modifications outside planned target scope',
        kind: 'no_unexpected_changes',
      });
    }
    return criteria;
  }

  private async runPostTaskVerification(
    task: ExecutionTaskRecord,
    accessor: ExecutionFileAccessor,
    baselineFiles: Set<string>,
  ): Promise<ExecutionVerificationReport> {
    const checks: ExecutionVerificationCheckResult[] = [];
    const expectedFilesVerified: string[] = [];
    const currentFiles = new Set(accessor.listAllRelativePaths());
    const allowedTargetSet = new Set<string>(task.targetFiles);
    for (const step of task.plannedSteps) {
      if (step.secondaryPath) allowedTargetSet.add(step.secondaryPath);
    }

    const unexpectedChanges: string[] = [];
    for (const f of currentFiles) {
      if (!baselineFiles.has(f) && !allowedTargetSet.has(f)) {
        unexpectedChanges.push(`Unexpected new file: ${f}`);
      }
    }
    for (const f of baselineFiles) {
      if (!currentFiles.has(f) && !allowedTargetSet.has(f)) {
        unexpectedChanges.push(`Unexpected deleted file: ${f}`);
      }
    }

    for (const criterion of task.validationCriteria) {
      if (criterion.kind === 'file_exists' && criterion.targetPath) {
        const passed = accessor.exists(criterion.targetPath);
        if (passed) expectedFilesVerified.push(criterion.targetPath);
        checks.push({
          criterionId: criterion.id,
          label: criterion.label,
          passed,
          details: passed ? `${criterion.targetPath} exists` : `Expected file missing: ${criterion.targetPath}`,
        });
      } else if (criterion.kind === 'file_not_exists' && criterion.targetPath) {
        const passed = !accessor.exists(criterion.targetPath);
        checks.push({
          criterionId: criterion.id,
          label: criterion.label,
          passed,
          details: passed ? `${criterion.targetPath} confirmed removed` : `File still exists: ${criterion.targetPath}`,
        });
      } else if (criterion.kind === 'file_contains' && criterion.targetPath) {
        const exists = accessor.exists(criterion.targetPath);
        const content = exists ? accessor.read(criterion.targetPath) : '';
        const passed = exists && criterion.expectedValue !== undefined && content.includes(criterion.expectedValue);
        if (passed) expectedFilesVerified.push(criterion.targetPath);
        checks.push({
          criterionId: criterion.id,
          label: criterion.label,
          passed,
          details: passed
            ? `Found expected snippet in ${criterion.targetPath}`
            : `Expected content "${criterion.expectedValue ?? ''}" not found in ${criterion.targetPath}`,
        });
      } else if (criterion.kind === 'sha256_matches' && criterion.targetPath) {
        const exists = accessor.exists(criterion.targetPath);
        const actualSha = exists ? sha256Text(accessor.read(criterion.targetPath)) : null;
        const passed = Boolean(actualSha && criterion.expectedValue && actualSha === criterion.expectedValue);
        if (passed) expectedFilesVerified.push(criterion.targetPath);
        checks.push({
          criterionId: criterion.id,
          label: criterion.label,
          passed,
          details: passed
            ? `SHA-256 matched (${actualSha!.slice(0, 12)})`
            : `SHA-256 mismatch (expected ${criterion.expectedValue?.slice(0, 12)}, got ${actualSha?.slice(0, 12) ?? 'missing'})`,
        });
      } else if (criterion.kind === 'no_unexpected_changes') {
        const passed = unexpectedChanges.length === 0;
        checks.push({
          criterionId: criterion.id,
          label: criterion.label,
          passed,
          details: passed ? 'Zero unexpected file changes detected' : unexpectedChanges.join('; '),
        });
      } else if (criterion.kind === 'command_test') {
        const cmd = criterion.command?.trim();
        const args = criterion.args ?? [];
        if (!cmd) {
          checks.push({
            criterionId: criterion.id,
            label: criterion.label,
            passed: false,
            toolUnavailable: true,
            details: 'Verification tool command is missing or unconfigured.',
          });
        } else if (!task.approvedPlanHash) {
          checks.push({
            criterionId: criterion.id,
            label: criterion.label,
            passed: false,
            toolUnavailable: false,
            details: `Blocked command_test "${cmd}": task plan has no verified approval hash.`,
          });
        } else {
          const cmdSafety = validateExecutionCommandSafety(cmd, args);
          if (!cmdSafety.ok) {
            this.db.insertActivityLog({
              id: `act_${crypto.randomUUID().slice(0, 12)}`,
              projectId: task.projectId,
              taskId: task.id,
              actor: 'system',
              eventType: 'approval_rejected',
              summary: `Blocked unsafe command_test "${cmd}": ${cmdSafety.reason}`,
              targetPath: accessor.projectRoot,
              result: 'rejected',
              details: JSON.stringify({ criterionId: criterion.id, command: cmd, args }),
              timestamp: new Date().toISOString(),
            });
            checks.push({
              criterionId: criterion.id,
              label: criterion.label,
              passed: false,
              toolUnavailable: false,
              details: `Security policy blocked verification command "${cmd}": ${cmdSafety.reason}`,
            });
          } else if (accessor.mode !== 'disk') {
            checks.push({
              criterionId: criterion.id,
              label: criterion.label,
              passed: false,
              toolUnavailable: true,
              details: `Verification tool "${cmd}" is unavailable in virtual preview mode.`,
            });
          } else {
            try {
              const { stdout } = await execFileAsync(cmd, args, {
                cwd: accessor.projectRoot,
                shell: false,
                timeout: 15_000,
                maxBuffer: 1024 * 1024,
              });
              this.db.insertActivityLog({
                id: `act_${crypto.randomUUID().slice(0, 12)}`,
                projectId: task.projectId,
                taskId: task.id,
                actor: 'system',
                eventType: 'tool_call',
                summary: `Verification command_test "${cmd}" exited 0`,
                targetPath: accessor.projectRoot,
                result: 'success',
                details: JSON.stringify({ criterionId: criterion.id, command: cmd, args }),
                timestamp: new Date().toISOString(),
              });
              checks.push({
                criterionId: criterion.id,
                label: criterion.label,
                passed: true,
                toolUnavailable: false,
                details: `Verification tool "${cmd}" exited 0${stdout ? `: ${String(stdout).trim().slice(0, 160)}` : ''}`,
              });
            } catch (err) {
              const e = err as NodeJS.ErrnoException & { code?: string | number; stderr?: string; stdout?: string };
              const isUnavailable = e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'ENOTDIR';
              if (isUnavailable) {
                checks.push({
                  criterionId: criterion.id,
                  label: criterion.label,
                  passed: false,
                  toolUnavailable: true,
                  details: `Verification tool unavailable: "${cmd}" (${String(e.code)})`,
                });
              } else {
                const outputSnippet = String(e.stderr || e.stdout || e.message || 'non-zero exit').trim().slice(0, 240);
                checks.push({
                  criterionId: criterion.id,
                  label: criterion.label,
                  passed: false,
                  toolUnavailable: false,
                  details: `Mandatory verification test "${cmd}" failed (code ${String(e.code ?? 'error')}): ${outputSnippet}`,
                });
              }
            }
          }
        }
      }
    }

    const snapshots = this.db.listExecutionSnapshots(task.id);
    const unifiedDiff = snapshots.map((s) => s.unifiedDiff).join('\n');

    let checkpointId: string | null = null;
    const projectMeta = this.resolver.resolveProjectMeta(task.projectId);
    if (this.gitService && projectMeta.rootPath && accessor.mode === 'disk') {
      try {
        const checkpoint = await this.gitService.createNonDestructiveCheckpoint(
          task.projectId,
          projectMeta.rootPath,
          task.id,
          task.targetFiles,
          `Deterministic execution checkpoint: ${task.objective}`,
        );
        if (checkpoint) {
          this.db.insertGitCheckpoint(checkpoint);
          checkpointId = checkpoint.id;
        }
      } catch {
        // Non-fatal if Git is not initialized
      }
    }

    const toolUnavailable = checks.some((c) => c.toolUnavailable === true);
    const passed = !toolUnavailable && checks.every((c) => c.passed) && unexpectedChanges.length === 0;
    const passedCount = checks.filter((c) => c.passed).length;
    const summary = toolUnavailable
      ? `Verification blocked: required verification tool is unavailable (${passedCount}/${checks.length} checks passed).`
      : passed
        ? `Verification passed (${passedCount}/${checks.length} checks). All expected outcomes confirmed.`
        : `Verification failed (${passedCount}/${checks.length} checks passed; ${unexpectedChanges.length} unexpected change(s)). Task cannot enter COMPLETED.`;

    return {
      passed,
      toolUnavailable,
      verifiedAt: new Date().toISOString(),
      checks,
      expectedFilesVerified: Array.from(new Set(expectedFilesVerified)),
      unexpectedChanges,
      unifiedDiff,
      checkpointId,
      summary,
    };
  }

  private detectConcurrentConflicts(
    projectId: string,
    taskId: string,
    agentId: string,
    memberId: string | null,
    targetFiles: string[],
  ): string[] {
    const conflicts: string[] = [];
    const targetSet = new Set(targetFiles);

    // 1. Check active execution_file_locks held by other tasks/agents
    const activeLocks = this.db.listExecutionLocks(projectId);
    for (const lock of activeLocks) {
      if (lock.taskId === taskId) continue;
      if (targetSet.has(lock.relativePath)) {
        conflicts.push(
          `File "${lock.relativePath}" is actively locked by task ${lock.taskId} (agent ${lock.agentId}).`,
        );
      }
    }

    // 2. Check TeamCollaborationService claimedFiles held by another teammate/agent
    if (this.teamService) {
      const teams = this.db.listTeamsForProject(projectId);
      for (const team of teams) {
        const members = this.db.listTeamMembers(team.id);
        for (const member of members) {
          const isSameMember = memberId && member.id === memberId;
          const isSameAgent = member.agentName === agentId;
          if (isSameMember || isSameAgent) continue;
          for (const claimed of member.claimedFiles) {
            const norm = claimed.replace(/\\/g, '/');
            if (targetSet.has(norm)) {
              conflicts.push(
                `File "${norm}" is claimed by teammate ${member.displayName} (${member.agentName}). Resolve conflict explicitly before modifying.`,
              );
            }
          }
        }
      }
    }

    return conflicts;
  }

  private acquireLocksForTask(task: ExecutionTaskRecord): void {
    const now = new Date().toISOString();
    const locks: ExecutionFileLockRecord[] = task.targetFiles.map((relativePath) => ({
      projectId: task.projectId,
      relativePath,
      taskId: task.id,
      agentId: task.agentId,
      memberId: task.memberId,
      acquiredAt: now,
    }));
    this.db.acquireExecutionLocks(locks);
  }

  private resolveMemberRole(projectId: string, memberIdOrUserId: string): TeamRole {
    const teams = this.db.listTeamsForProject(projectId);
    for (const team of teams) {
      const members = this.db.listTeamMembers(team.id);
      const found = members.find((m) => m.id === memberIdOrUserId || m.displayName === memberIdOrUserId);
      if (found) return found.role;
    }
    return 'owner';
  }

  private checkRoleForOperation(
    role: TeamRole,
    op: ExecutionOperationKind,
  ): { allowed: boolean; reason: string } {
    if (role === 'reviewer' && op !== 'file_read') {
      return {
        allowed: false,
        reason: `Role "reviewer" is read-only and cannot perform "${op}".`,
      };
    }
    if (role === 'developer' && (op === 'dependency_install' || op === 'git_revert')) {
      return {
        allowed: false,
        reason: `Role "developer" requires Lead or Owner privileges to perform "${op}".`,
      };
    }
    return { allowed: true, reason: '' };
  }

  private defaultToolNameForOperation(op: ExecutionOperationKind): string {
    switch (op) {
      case 'file_read':
        return 'workspace.read_file';
      case 'file_create':
        return 'workspace.create_file';
      case 'file_modify':
        return 'workspace.write_file';
      case 'file_delete':
        return 'workspace.delete_file';
      case 'file_rename':
        return 'workspace.rename_file';
      case 'config_change':
        return 'workspace.update_config';
      case 'shell_command':
        return 'workspace.run_command';
      case 'dependency_install':
        return 'workspace.install_dependency';
      case 'git_commit':
        return 'git.commit';
      case 'git_branch':
        return 'git.branch';
      case 'git_revert':
        return 'git.revert';
    }
  }

  private emitTeamActivity(
    projectId: string,
    memberId: string | null,
    memberName: string,
    agentName: string | null,
    eventType: string,
    summary: string,
    targetPath: string | undefined,
    severity: 'info' | 'success' | 'warning' | 'error',
  ): void {
    try {
      this.teamService?.recordExternalWorkspaceEvent({
        projectId,
        memberName: memberId || memberName,
        agentName,
        eventType,
        summary,
        targetPath,
        severity,
      });
    } catch {
      // Never fail execution due to optional team activity broadcast
    }
  }

  private resolvePrimaryTeamId(projectId: string): string | null {
    const teams = this.db.listTeamsForProject(projectId);
    return teams[0]?.id ?? null;
  }

  private recordProviderEvent(
    task: ExecutionTaskRecord,
    eventType: NormalizedExecutionEventType,
    result: NormalizedExecutionEvent['result'],
    extras?: {
      operationId?: string | null;
      approvalReference?: string | null;
      worktreeId?: string | null;
      fileRefs?: string[];
      gitRef?: string | null;
      confirmed?: boolean;
      rawPayload?: Record<string, unknown> | null;
    },
  ): void {
    try {
      this.db.insertProviderOperationEvent({
        id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
        taskId: task.id,
        teamId: this.resolvePrimaryTeamId(task.projectId),
        projectId: task.projectId,
        userId: task.userId,
        agentId: task.agentId,
        executionProvider: task.executionProvider ?? 'native_gemini',
        providerSessionId: task.providerSessionId ?? null,
        worktreeId: extras?.worktreeId ?? task.providerWorktreeId ?? null,
        eventType,
        operationId: extras?.operationId ?? null,
        result,
        approvalReference: extras?.approvalReference ?? task.approvedPlanHash ?? null,
        fileRefs: extras?.fileRefs ?? [],
        gitRef: extras?.gitRef ?? task.baseGitCommit ?? null,
        confirmed: extras?.confirmed ?? true,
        rawPayload: extras?.rawPayload ?? null,
        createdAt: new Date().toISOString(),
      });
    } catch {
      // Never fail primary execution flow on secondary audit event insert
    }
  }

  private buildTaskDetail(task: ExecutionTaskRecord, accessor?: ExecutionFileAccessor): ExecutionTaskDetail {
    return {
      task,
      toolCalls: this.db.listExecutionToolCalls(task.id),
      transitions: this.db.listExecutionTransitions(task.id),
      snapshots: this.db.listExecutionSnapshots(task.id),
      activeLocks: this.db.listExecutionLocks(task.projectId).filter((l) => l.taskId === task.id),
      providerEvents: this.db.listProviderOperationEvents(task.id),
      providerSessions: this.db.listProviderSessionsForTask(task.id),
      providerSwitches: this.db.listProviderSwitchAudits(task.id),
      updatedVirtualFiles: accessor?.exportVirtualFiles?.(),
    };
  }
}
