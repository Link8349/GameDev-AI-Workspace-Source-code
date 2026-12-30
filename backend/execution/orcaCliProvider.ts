import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentLaunchRequest,
  AgentSessionSnapshot,
  ApprovalEnforcementLevel,
  ExecutionTrustLevel,
  NormalizedExecutionEvent,
  OrcaDiagnosticsReport,
  ProviderCapabilities,
  ProviderHealthReport,
  ProviderSessionRecord,
} from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import {
  ProviderSelectionError,
  type AgentExecutionProvider,
  type ProviderDetectionResult,
} from './providerInterface';
import {
  buildWindowsSpawnSpec,
  resolveWindowsCmdEntrypoint,
  selectPreferredWindowsExecutable,
} from '../utils/windowsCommandShim';

export const MINIMUM_SUPPORTED_ORCA_VERSION = '0.5.0';

/**
 * Permission-bypass flags that MUST NEVER be passed to Orca or Gemini CLI launches.
 */
export const FORBIDDEN_PERMISSION_BYPASS_FLAGS = [
  '--yolo',
  '-y',
  '--auto-approve',
  '--dangerously-skip-permissions',
  '--skip-permissions',
  '--no-confirm',
  '--allow-all',
  '--bypass-permissions',
] as const;

export interface OrcaCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type OrcaCommandRunner = (
  executable: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number },
) => Promise<OrcaCommandResult>;

export interface OrcaCliProviderOptions {
  db?: WorkspaceDatabase;
  commandRunner?: OrcaCommandRunner;
  explicitExecutablePath?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  existsSync?: (filePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  minimumSupportedVersion?: string;
}

export interface CreateOrcaRunnerOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  execFileFn?: typeof execFile;
  existsSync?: (filePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
}

export function createDefaultOrcaCommandRunner(
  runnerOptions: CreateOrcaRunnerOptions = {},
): OrcaCommandRunner {
  const execFileImpl = runnerOptions.execFileFn ?? execFile;
  const platform = runnerOptions.platform ?? process.platform;
  const execPath = runnerOptions.execPath ?? process.execPath;
  const baseEnv = runnerOptions.env ?? process.env;
  const existsSyncFn = runnerOptions.existsSync ?? fs.existsSync;
  const readFileSyncFn = runnerOptions.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));

  return (
    executable: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number },
  ): Promise<OrcaCommandResult> => {
    let spawnSpec;
    try {
      spawnSpec = buildWindowsSpawnSpec(executable, args, {
        platform,
        execPath,
        env: baseEnv,
        resolveScript: (cmdPath) =>
          resolveWindowsCmdEntrypoint(cmdPath, {
            readFileSync: readFileSyncFn,
            existsSync: existsSyncFn,
          }),
      });
    } catch (err) {
      return Promise.resolve({
        exitCode: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
      });
    }

    return new Promise((resolve) => {
      execFileImpl(
        spawnSpec.command,
        spawnSpec.args,
        {
          cwd: options?.cwd,
          timeout: options?.timeoutMs ?? 12_000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          env: spawnSpec.env,
          ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ exitCode: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
            return;
          }
          const code = typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : 1;
          resolve({
            exitCode: code,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? '') || error.message,
          });
        },
      );
    });
  };
}

/**
 * Parses semver string (e.g., "0.7.2", "orca v0.8.1-beta.1") into [major, minor, patch].
 */
export function parseSemver(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null;
  const match = raw.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isVersionAtLeast(actual: string | null | undefined, minimum: string): boolean {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] >= b[2];
}

/**
 * Security gate: rejects any CLI argument list containing --yolo or equivalent permission-bypass flags.
 */
export function assertSafeOrcaLaunchArgs(args: string[]): void {
  for (const arg of args) {
    const lower = arg.trim().toLowerCase();
    for (const forbidden of FORBIDDEN_PERMISSION_BYPASS_FLAGS) {
      if (lower === forbidden || lower.startsWith(`${forbidden}=`)) {
        throw new ProviderSelectionError(
          'PROVIDER_ENFORCEMENT_INSUFFICIENT',
          `Security violation blocked: forbidden permission-bypass flag "${arg}" is strictly prohibited in Orca/Gemini launches.`,
        );
      }
    }
    if (
      lower.includes('yolo') &&
      (lower.startsWith('--') || lower.startsWith('-'))
    ) {
      throw new ProviderSelectionError(
        'PROVIDER_ENFORCEMENT_INSUFFICIENT',
        `Security violation blocked: permission-bypass flag "${arg}" is prohibited.`,
      );
    }
    if (
      (lower.startsWith('--approval-mode=') || lower.startsWith('--permission-mode=') || lower.startsWith('--permissions=')) &&
      !lower.endsWith('=manual')
    ) {
      throw new ProviderSelectionError(
        'PROVIDER_ENFORCEMENT_INSUFFICIENT',
        `Security violation blocked: Orca agent permissions must remain "manual" (rejected "${arg}").`,
      );
    }
  }
}

function safeParseJson<T = Record<string, unknown>>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Handle CLI output that prepends non-JSON banner lines before a JSON object/array
    const firstBrace = trimmed.indexOf('{');
    const firstBracket = trimmed.indexOf('[');
    const start =
      firstBrace === -1
        ? firstBracket
        : firstBracket === -1
          ? firstBrace
          : Math.min(firstBrace, firstBracket);
    if (start >= 0) {
      try {
        return JSON.parse(trimmed.slice(start)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function mapOrcaSessionStatus(rawStatus: unknown): {
  status: AgentSessionSnapshot['status'];
  confirmed: boolean;
} {
  if (typeof rawStatus !== 'string') {
    return { status: 'unknown', confirmed: false };
  }
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized === 'waiting' || normalized === 'idle' || normalized === 'awaiting_input') {
    return { status: 'waiting', confirmed: true };
  }
  if (normalized === 'working' || normalized === 'running' || normalized === 'in_progress' || normalized === 'active') {
    return { status: 'working', confirmed: true };
  }
  if (normalized === 'completed' || normalized === 'done' || normalized === 'succeeded') {
    return { status: 'completed', confirmed: true };
  }
  if (normalized === 'blocked' || normalized === 'awaiting_approval' || normalized === 'paused') {
    return { status: 'blocked', confirmed: true };
  }
  if (normalized === 'interrupted' || normalized === 'stopped' || normalized === 'cancelled' || normalized === 'canceled') {
    return { status: 'interrupted', confirmed: true };
  }
  if (normalized === 'failed' || normalized === 'error' || normalized === 'crashed') {
    return { status: 'failed', confirmed: true };
  }
  return { status: 'unknown', confirmed: false };
}

const DEFAULT_UNVERIFIED_ORCA_CAPS: ProviderCapabilities = {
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
};

/**
 * Provider B: Orca-managed Gemini Execution Provider (Global Phase 2).
 *
 * Integrates with the official external Orca CLI (`orca status --json`, `orca agent ...`,
 * `orca worktree ...`, `orca terminal ...`, `orca file diff ...`) under GameDev AI Workspace's
 * single Deterministic Control Plane.
 *
 * Non-negotiable security posture (Master Spec Section 8B-C):
 * - NEVER launches Gemini with --yolo or any permission-bypass flag.
 * - Enforces Orca Agent Permissions = manual.
 * - Treats Manual mode alone as INSUFFICIENT proof of end-to-end approval enforcement:
 *   unless Orca reports verified mutation interception hooks, marks
 *   approvalEnforcementLevel = 'INSUFFICIENT' and executionTrustLevel = 'UNVERIFIED',
 *   disabling Strict Deterministic Mode and authoritative merges while retaining
 *   Native Agent Bridge for controlled project mutations.
 */
export class OrcaGeminiExecutionProvider implements AgentExecutionProvider {
  public readonly id = 'orca_gemini' as const;
  public readonly displayName = 'Orca-managed Agent (Orca CLI)';
  public readonly configVersion = 'orca-cli-v2';
  public capabilities: ProviderCapabilities = { ...DEFAULT_UNVERIFIED_ORCA_CAPS };

  private readonly db?: WorkspaceDatabase;
  private readonly runCommand: OrcaCommandRunner;
  private readonly explicitExecutablePath?: string | null;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly minimumSupportedVersion: string;

  private resolvedExecutable: string | null = null;
  private latestDiagnostics: OrcaDiagnosticsReport | null = null;
  private readonly memorySessions = new Map<string, { snapshot: AgentSessionSnapshot; events: NormalizedExecutionEvent[] }>();

  private readonly existsSyncFn: (filePath: string) => boolean;
  private readonly hasCustomFs: boolean;

  constructor(options: OrcaCliProviderOptions = {}) {
    this.db = options.db;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.existsSyncFn = options.existsSync ?? fs.existsSync;
    this.hasCustomFs = Boolean(options.existsSync);
    this.runCommand =
      options.commandRunner ??
      createDefaultOrcaCommandRunner({
        platform: this.platform,
        execPath: options.execPath,
        env: this.env,
        existsSync: this.existsSyncFn,
        readFileSync: options.readFileSync,
      });
    this.explicitExecutablePath = options.explicitExecutablePath;
    this.minimumSupportedVersion = options.minimumSupportedVersion ?? MINIMUM_SUPPORTED_ORCA_VERSION;
  }

  /**
   * Resolves the Orca CLI executable path on Windows, macOS, and Linux.
   */
  public async resolveExecutablePath(): Promise<string | null> {
    if (this.explicitExecutablePath) {
      return this.explicitExecutablePath;
    }

    const envOverride = this.env.GAMEDEV_ORCA_BIN?.trim();
    if (envOverride) {
      return envOverride;
    }

    // 1. Check PATH via `where` (Windows) or `which` (POSIX)
    const locator = this.platform === 'win32' ? 'where' : 'which';
    const locateRes = await this.runCommand(locator, ['orca'], { timeoutMs: 4_000 });
    if (locateRes.exitCode === 0 && locateRes.stdout.trim()) {
      const lines = locateRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const requireExists = this.hasCustomFs || this.platform === process.platform;
      const selected = selectPreferredWindowsExecutable(lines, {
        platform: this.platform,
        existsSync: this.existsSyncFn,
        requireExists,
        rejectExtensionlessOnWindows: true,
      });
      if (selected) {
        return selected;
      }
    }

    // 2. Windows standard Orca Desktop installation locations
    if (this.platform === 'win32') {
      const pathApi = path.win32;
      const candidates: string[] = [];
      if (this.env.LOCALAPPDATA) {
        candidates.push(pathApi.join(this.env.LOCALAPPDATA, 'Programs', 'Orca', 'orca.exe'));
        candidates.push(pathApi.join(this.env.LOCALAPPDATA, 'Orca', 'bin', 'orca.exe'));
        candidates.push(pathApi.join(this.env.LOCALAPPDATA, 'Orca', 'bin', 'orca.cmd'));
      }
      if (this.env.ProgramFiles) {
        candidates.push(pathApi.join(this.env.ProgramFiles, 'Orca', 'orca.exe'));
      }
      if (this.env.APPDATA) {
        candidates.push(pathApi.join(this.env.APPDATA, 'npm', 'orca.cmd'));
      }
      if (this.env.USERPROFILE) {
        candidates.push(pathApi.join(this.env.USERPROFILE, '.orca', 'bin', 'orca.exe'));
        candidates.push(pathApi.join(this.env.USERPROFILE, '.orca', 'bin', 'orca.cmd'));
      }
      const selectedFallback = selectPreferredWindowsExecutable(candidates, {
        platform: 'win32',
        existsSync: this.existsSyncFn,
        requireExists: true,
        rejectExtensionlessOnWindows: true,
      });
      if (selectedFallback) {
        return selectedFallback;
      }
    }

    return null;
  }

  /**
   * Inspects local Orca CLI installation, version compatibility, runtime connection,
   * installed Gemini agent, and approval enforcement posture.
   */
  public async getDiagnostics(): Promise<OrcaDiagnosticsReport> {
    const checkedAt = new Date().toISOString();
    const diagnostics: string[] = [];
    const permissionWarnings: string[] = [];
    const supportedCommands: string[] = [];

    const executablePath = await this.resolveExecutablePath();
    this.resolvedExecutable = executablePath;

    if (!executablePath) {
      this.capabilities = { ...DEFAULT_UNVERIFIED_ORCA_CAPS };
      permissionWarnings.push(
        'Orca CLI is not installed or not on PATH. Native Agent Bridge remains the active controlled execution provider.',
      );
      diagnostics.push(
        this.platform === 'win32'
          ? 'Checked `where orca` and standard Windows paths (%LOCALAPPDATA%\\Programs\\Orca\\orca.exe, %ProgramFiles%\\Orca\\orca.exe).'
          : 'Checked `which orca` (and optional GAMEDEV_ORCA_BIN environment override).',
      );
      const report: OrcaDiagnosticsReport = {
        installed: false,
        executablePath: null,
        version: null,
        minimumSupportedVersion: this.minimumSupportedVersion,
        versionSupported: false,
        runtimeConnected: false,
        geminiAgentInstalled: false,
        permissionMode: 'unknown',
        yoloFlagBlocked: true,
        approvalEnforcementLevel: 'INSUFFICIENT',
        executionTrustLevel: 'UNVERIFIED',
        capabilities: { ...this.capabilities },
        supportedCommands,
        permissionWarnings,
        diagnostics,
        unavailableReason:
          'Orca CLI binary was not found on this machine. Install Orca Desktop & CLI or set GAMEDEV_ORCA_BIN.',
        checkedAt,
      };
      this.latestDiagnostics = report;
      return report;
    }

    diagnostics.push(`Resolved Orca CLI binary: ${executablePath}`);

    // Step 1: Version & Status inspection (`orca status --json`, fallback `orca --version`)
    const statusRes = await this.runCommand(executablePath, ['status', '--json']);
    const statusJson = statusRes.exitCode === 0 ? safeParseJson<Record<string, unknown>>(statusRes.stdout) : null;

    let version: string | null =
      (typeof statusJson?.version === 'string' && statusJson.version) ||
      (typeof statusJson?.cliVersion === 'string' && statusJson.cliVersion) ||
      null;

    if (!version) {
      const verRes = await this.runCommand(executablePath, ['--version']);
      if (verRes.exitCode === 0) {
        const parsed = parseSemver(verRes.stdout || verRes.stderr);
        if (parsed) {
          version = `${parsed[0]}.${parsed[1]}.${parsed[2]}`;
        } else if (verRes.stdout.trim()) {
          version = verRes.stdout.trim().split(/\r?\n/)[0].slice(0, 64);
        }
      }
    }

    const versionSupported = isVersionAtLeast(version, this.minimumSupportedVersion);
    if (!version) {
      diagnostics.push('Could not determine Orca CLI version from `orca status --json` or `orca --version`.');
    } else if (!versionSupported) {
      diagnostics.push(
        `Detected unsupported Orca CLI version ${version}; minimum supported version is ${this.minimumSupportedVersion}.`,
      );
    } else {
      diagnostics.push(`Orca CLI version ${version} meets minimum requirement (>= ${this.minimumSupportedVersion}).`);
    }

    // Reject unsupported versions immediately (fail closed)
    if (!versionSupported) {
      this.capabilities = { ...DEFAULT_UNVERIFIED_ORCA_CAPS };
      permissionWarnings.push(
        `Orca CLI version "${version ?? 'unknown'}" is unsupported (minimum required: ${this.minimumSupportedVersion}). Upgrade Orca before enabling Orca-managed execution.`,
      );
      const report: OrcaDiagnosticsReport = {
        installed: true,
        executablePath,
        version,
        minimumSupportedVersion: this.minimumSupportedVersion,
        versionSupported: false,
        runtimeConnected: false,
        geminiAgentInstalled: false,
        permissionMode: 'unknown',
        yoloFlagBlocked: true,
        approvalEnforcementLevel: 'INSUFFICIENT',
        executionTrustLevel: 'UNVERIFIED',
        capabilities: { ...this.capabilities },
        supportedCommands,
        permissionWarnings,
        diagnostics,
        unavailableReason: `Unsupported Orca CLI version "${version ?? 'unknown'}". Minimum supported version is ${this.minimumSupportedVersion}.`,
        checkedAt,
      };
      this.latestDiagnostics = report;
      return report;
    }

    // Step 2: Runtime connection inspection
    const runtimeConnected = Boolean(
      statusRes.exitCode === 0 &&
        statusJson &&
        statusJson.connected !== false &&
        statusJson.running !== false &&
        statusJson.status !== 'disconnected' &&
        statusJson.status !== 'stopped',
    );

    if (!runtimeConnected) {
      diagnostics.push(
        `Orca runtime is not connected (${statusRes.stderr.trim() || String(statusJson?.status ?? 'disconnected')}). Click "Open Orca" explicitly to start Orca Desktop.`,
      );
      this.capabilities = { ...DEFAULT_UNVERIFIED_ORCA_CAPS };
      permissionWarnings.push(
        'Orca runtime is disconnected. GameDev AI Workspace does not silently start Orca or silently fall back to Native Agent Bridge.',
      );
      const report: OrcaDiagnosticsReport = {
        installed: true,
        executablePath,
        version,
        minimumSupportedVersion: this.minimumSupportedVersion,
        versionSupported: true,
        runtimeConnected: false,
        geminiAgentInstalled: false,
        permissionMode: 'unknown',
        yoloFlagBlocked: true,
        approvalEnforcementLevel: 'INSUFFICIENT',
        executionTrustLevel: 'UNVERIFIED',
        capabilities: { ...this.capabilities },
        supportedCommands: ['orca status --json', 'orca open --json'],
        permissionWarnings,
        diagnostics,
        unavailableReason:
          'Orca CLI is installed, but the Orca Desktop runtime is not running or disconnected. Open Orca explicitly and recheck connection.',
        checkedAt,
      };
      this.latestDiagnostics = report;
      return report;
    }

    supportedCommands.push('orca status --json', 'orca open --json');
    diagnostics.push('Orca runtime connected via structured JSON status interface.');

    // Step 3: Installed agents inspection (`orca agent installed --json`)
    const agentsRes = await this.runCommand(executablePath, ['agent', 'installed', '--json']);
    const agentsJson = agentsRes.exitCode === 0 ? safeParseJson<unknown>(agentsRes.stdout) : null;
    let geminiAgentInstalled = false;
    if (Array.isArray(agentsJson)) {
      geminiAgentInstalled = agentsJson.some((item) => {
        if (typeof item === 'string') return item.toLowerCase().includes('gemini');
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const name = String(obj.id ?? obj.name ?? obj.agent ?? '').toLowerCase();
          return name.includes('gemini') && obj.installed !== false;
        }
        return false;
      });
    } else if (agentsJson && typeof agentsJson === 'object') {
      const list = (agentsJson as Record<string, unknown>).agents;
      if (Array.isArray(list)) {
        geminiAgentInstalled = list.some((item) => {
          if (typeof item === 'string') return item.toLowerCase().includes('gemini');
          if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const name = String(obj.id ?? obj.name ?? obj.agent ?? '').toLowerCase();
            return name.includes('gemini') && obj.installed !== false;
          }
          return false;
        });
      }
    }

    if (agentsRes.exitCode === 0) {
      supportedCommands.push(
        'orca agent installed --json',
        'orca agent launch --agent gemini --json',
        'orca agent list --json',
        'orca agent show --json',
        'orca agent read --json',
        'orca agent send --json',
      );
    }
    diagnostics.push(
      geminiAgentInstalled
        ? 'Orca reports Gemini CLI agent is installed and launchable.'
        : 'Orca runtime is connected, but Gemini CLI agent was not reported in `orca agent installed --json`.',
    );

    // Step 4: Inspect Orca permission posture & approval interception guarantees (Section 8B-C)
    const rawPerm = String(
      statusJson?.permissionMode ??
        statusJson?.agentPermissions ??
        statusJson?.approvalMode ??
        'unknown',
    ).toLowerCase();

    const permissionMode: OrcaDiagnosticsReport['permissionMode'] =
      rawPerm === 'manual'
        ? 'manual'
        : rawPerm.includes('yolo') || rawPerm.includes('auto') || rawPerm.includes('bypass')
          ? 'auto_or_bypass'
          : 'unknown';

    const verifiedInterception =
      permissionMode === 'manual' &&
      statusJson?.mutationInterceptionVerified === true &&
      statusJson?.approvalCallbackVerified === true;

    let approvalEnforcementLevel: ApprovalEnforcementLevel = 'INSUFFICIENT';
    let executionTrustLevel: ExecutionTrustLevel = 'UNVERIFIED';

    if (permissionMode === 'auto_or_bypass') {
      permissionWarnings.push(
        'CRITICAL: Orca reports automatic/bypass agent permissions. Configure Orca Agent Permissions to Manual. GameDev AI Workspace strictly blocks --yolo and auto-approval launches.',
      );
    } else if (!verifiedInterception) {
      permissionWarnings.push(
        'Fail-closed security active: Orca Manual mode alone does not prove end-to-end interception of native filesystem/shell mutations. approvalEnforcementLevel=INSUFFICIENT and executionTrustLevel=UNVERIFIED; Strict Deterministic Mode is disabled for Orca and authoritative controlled mutations remain on Native Agent Bridge.',
      );
    } else {
      approvalEnforcementLevel = 'FULL';
      executionTrustLevel = 'VERIFIED';
      diagnostics.push('Orca reported verified end-to-end mutation interception and approval callbacks.');
    }

    const worktreeCap = statusJson?.worktreesSupported !== false ? 'VERIFIED' : 'LIMITED';
    if (worktreeCap === 'VERIFIED') {
      supportedCommands.push('orca worktree ps --json', 'orca worktree create --json', 'orca file diff --worktree --json');
    }

    this.capabilities = {
      agentLaunch: geminiAgentInstalled && permissionMode !== 'auto_or_bypass' ? 'VERIFIED' : 'UNVERIFIED',
      structuredOutput: statusJson ? 'VERIFIED' : 'UNVERIFIED',
      sessionInspection: agentsRes.exitCode === 0 ? 'VERIFIED' : 'UNVERIFIED',
      sessionMessaging: agentsRes.exitCode === 0 ? 'VERIFIED' : 'UNVERIFIED',
      sessionTermination: agentsRes.exitCode === 0 ? 'VERIFIED' : 'UNVERIFIED',
      terminalControl: statusJson?.terminalSupported === true ? 'VERIFIED' : 'LIMITED',
      worktreeManagement: worktreeCap,
      filesystemOperationControl: verifiedInterception ? 'VERIFIED' : 'UNVERIFIED',
      approvalEnforcement: verifiedInterception ? 'VERIFIED' : 'UNVERIFIED',
      operationLogging: 'LIMITED',
      verificationIntegration: 'LIMITED',
      replaySupport: 'LIMITED',
      recoverySupport: 'LIMITED',
    };

    const unavailableReason = !geminiAgentInstalled
      ? 'Orca runtime is connected, but Gemini agent is not installed in Orca.'
      : permissionMode === 'auto_or_bypass'
        ? 'Blocked: Orca Agent Permissions are set to auto/bypass. Switch Orca permissions to Manual.'
        : null;

    const report: OrcaDiagnosticsReport = {
      installed: true,
      executablePath,
      version,
      minimumSupportedVersion: this.minimumSupportedVersion,
      versionSupported: true,
      runtimeConnected: true,
      geminiAgentInstalled,
      permissionMode,
      yoloFlagBlocked: true,
      approvalEnforcementLevel,
      executionTrustLevel,
      capabilities: { ...this.capabilities },
      supportedCommands,
      permissionWarnings,
      diagnostics,
      unavailableReason,
      checkedAt,
    };

    this.latestDiagnostics = report;
    return report;
  }

  public async detect(): Promise<ProviderDetectionResult> {
    const diag = await this.getDiagnostics();
    const available =
      diag.installed &&
      diag.versionSupported &&
      diag.runtimeConnected &&
      diag.geminiAgentInstalled &&
      diag.permissionMode !== 'auto_or_bypass';

    return {
      available,
      connected: diag.runtimeConnected,
      version: diag.version,
      executablePath: diag.executablePath,
      capabilities: { ...diag.capabilities },
      approvalEnforcementLevel: diag.approvalEnforcementLevel,
      executionTrustLevel: diag.executionTrustLevel,
      warnings: [...diag.permissionWarnings],
      unavailableReason: available ? null : diag.unavailableReason,
    };
  }

  /**
   * Explicitly opens Orca Desktop when requested by the user (`orca open --json`).
   * Never invoked automatically during passive detection.
   */
  public async openExternalApp(): Promise<{
    opened: boolean;
    message: string;
    diagnostics: OrcaDiagnosticsReport;
  }> {
    const executablePath = await this.resolveExecutablePath();
    if (!executablePath) {
      const diagnostics = await this.getDiagnostics();
      return {
        opened: false,
        message: 'Cannot open Orca: Orca CLI executable was not found on this system.',
        diagnostics,
      };
    }

    const res = await this.runCommand(executablePath, ['open', '--json']);
    const diagnostics = await this.getDiagnostics();
    if (res.exitCode !== 0) {
      return {
        opened: false,
        message: `Orca open command exited with code ${res.exitCode}: ${res.stderr.trim() || res.stdout.trim() || 'unknown error'}`,
        diagnostics,
      };
    }

    return {
      opened: true,
      message: diagnostics.runtimeConnected
        ? `Orca opened and runtime connected (v${diagnostics.version ?? 'unknown'}).`
        : 'Orca launch command succeeded; waiting for Orca runtime connection.',
      diagnostics,
    };
  }

  public async connect(): Promise<ProviderHealthReport> {
    const detected = await this.detect();
    if (!detected.available) {
      throw new ProviderSelectionError(
        'PROVIDER_UNAVAILABLE',
        detected.unavailableReason ?? 'Orca runtime is unavailable.',
      );
    }
    return {
      id: this.id,
      displayName: this.displayName,
      configVersion: this.configVersion,
      available: detected.available,
      connected: detected.connected,
      version: detected.version,
      executablePath: detected.executablePath,
      capabilities: detected.capabilities,
      approvalEnforcementLevel: detected.approvalEnforcementLevel,
      executionTrustLevel: detected.executionTrustLevel,
      warnings: detected.warnings,
      unavailableReason: detected.unavailableReason,
      checkedAt: new Date().toISOString(),
    };
  }

  public async disconnect(): Promise<void> {
    // External Orca Desktop stays managed by the user; disconnecting does not kill unrelated user windows.
  }

  /**
   * Explicit fail-closed Unity security boundary:
   * Orca Desktop / Orca CLI does not provide verified per-operation approval interception
   * (`approvalEnforcementLevel = INSUFFICIENT`). Therefore Orca is strictly prohibited from
   * executing consequential Unity CLI operations, receiving Unity Pipeline endpoints/tokens,
   * or installing Unity Agent Skills.
   */
  public isUnityOperationPermitted(): {
    allowed: false;
    code: 'ORCA_UNITY_EXECUTION_FORBIDDEN';
    reason: string;
  } {
    return {
      allowed: false,
      code: 'ORCA_UNITY_EXECUTION_FORBIDDEN',
      reason:
        'Orca-managed execution is prohibited from executing consequential Unity operations, accessing Unity Pipeline endpoints, or installing Unity Agent Skills because Orca approval enforcement is INSUFFICIENT/UNVERIFIED.',
    };
  }

  public assertUnityExecutionDenied(operationLabel = 'Unity operation'): never {
    const verdict = this.isUnityOperationPermitted();
    throw new ProviderSelectionError(
      'PROVIDER_ENFORCEMENT_INSUFFICIENT',
      `Blocked ${operationLabel}: ${verdict.reason}`,
    );
  }

  /**
   * Launches a Gemini CLI session via Orca CLI with strict permission-bypass blocking
   * and launch-operation idempotency to prevent duplicate sessions after interrupted launches.
   */
  public async launch(input: AgentLaunchRequest): Promise<AgentSessionSnapshot> {
    if (
      /\bunity\s+(?:pipeline|command|build|test|install|open|projects)\b/i.test(input.prompt ?? '') ||
      /\bUNITY_PIPELINE_(?:TOKEN|ENDPOINT|URL)\b/i.test(input.prompt ?? '')
    ) {
      this.assertUnityExecutionDenied('Orca Unity CLI / Pipeline launch');
    }
    const diag = await this.getDiagnostics();
    if (!diag.installed || !diag.executablePath || !diag.versionSupported) {
      throw new ProviderSelectionError(
        'PROVIDER_UNAVAILABLE',
        diag.unavailableReason ?? 'Orca CLI is not installed or version is unsupported.',
      );
    }
    if (!diag.runtimeConnected) {
      throw new ProviderSelectionError(
        'PROVIDER_UNAVAILABLE',
        'Orca runtime is disconnected. Reconnect Orca explicitly before launching.',
      );
    }
    if (!diag.geminiAgentInstalled) {
      throw new ProviderSelectionError(
        'PROVIDER_UNAVAILABLE',
        'Gemini CLI agent is not installed in Orca (`orca agent installed --json`).',
      );
    }
    if (diag.permissionMode === 'auto_or_bypass') {
      throw new ProviderSelectionError(
        'PROVIDER_ENFORCEMENT_INSUFFICIENT',
        'Blocked: Orca Agent Permissions are set to auto/bypass. Switch Orca permissions to Manual before launching.',
      );
    }

    const launchOperationId = input.launchOperationId ?? `orca_launch_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    // Launch Reliability (Section 5C): Check existing persisted launchOperationId to prevent duplicate spawns
    if (this.db) {
      const existingLaunch = this.db.getProviderSessionByLaunchOpId(launchOperationId);
      if (existingLaunch) {
        if (existingLaunch.providerSessionId) {
          const inspected = await this.inspect(existingLaunch.providerSessionId);
          return {
            ...inspected,
            launchOperationId,
            taskId: existingLaunch.taskId,
            projectId: existingLaunch.projectId,
            worktreeId: existingLaunch.worktreeId,
          };
        }
        // Previous launch had no confirmed session ID (lost response) -> reconcile via `orca agent list --json`
        const reconciled = await this.reconcileLostLaunch(diag.executablePath, existingLaunch);
        if (reconciled) {
          return reconciled;
        }
        throw new ProviderSelectionError(
          'PROVIDER_SWITCH_BLOCKED',
          `Previous Orca launch operation "${launchOperationId}" has unknown outcome and could not be reconciled. Do not spawn a duplicate session automatically; inspect Orca sessions first.`,
        );
      }

      // Also enforce One Task, One Active Execution Owner at launch boundary
      const activeForTask = this.db.listActiveProviderSessionsForTask(input.taskId);
      if (activeForTask.length > 0) {
        throw new ProviderSelectionError(
          'PROVIDER_SWITCH_BLOCKED',
          `Task "${input.taskId}" already has an active execution session (${activeForTask[0].executionProvider} / ${activeForTask[0].providerSessionId ?? activeForTask[0].launchOperationId}). Pause and reconcile before launching another session.`,
        );
      }

      // Persist launch intent BEFORE executing CLI call so lost responses are recoverable
      const intentRecord: ProviderSessionRecord = {
        id: `psess_${crypto.randomUUID().slice(0, 12)}`,
        launchOperationId,
        providerSessionId: null,
        taskId: input.taskId,
        projectId: input.projectId,
        teamId: input.teamId ?? null,
        userId: input.userId,
        agentId: input.agentId,
        executionProvider: this.id,
        worktreeId: input.worktreeId ?? null,
        status: 'unknown',
        confirmed: false,
        attemptNumber: 1,
        lastMessage: 'Launch operation dispatched to Orca CLI; awaiting session ID.',
        rawState: { phase: 'dispatching' },
        launchedAt: now,
        updatedAt: now,
        endedAt: null,
      };
      this.db.upsertProviderSession(intentRecord);
    }

    // Build launch args strictly WITHOUT --yolo or any permission-bypass flags
    const launchArgs: string[] = [
      'agent',
      'launch',
      '--agent',
      'gemini',
      '--permissions=manual',
      '--operation-id',
      launchOperationId,
      '--json',
    ];
    if (input.worktreeId) {
      launchArgs.push('--worktree', input.worktreeId);
    }
    if (input.model) {
      launchArgs.push('--model', input.model);
    }

    // Mandatory security assertion: will throw if any bypass flag ever enters launchArgs
    assertSafeOrcaLaunchArgs(launchArgs);

    const launchRes = await this.runCommand(diag.executablePath, launchArgs, {
      cwd: input.worktreePath ?? input.projectRoot,
      timeoutMs: 20_000,
    });

    const payload = safeParseJson<Record<string, unknown>>(launchRes.stdout);
    const returnedSessionId =
      (typeof payload?.sessionId === 'string' && payload.sessionId) ||
      (typeof payload?.session_id === 'string' && payload.session_id) ||
      (typeof payload?.id === 'string' && payload.id) ||
      null;

    if (launchRes.exitCode !== 0 || !returnedSessionId) {
      const errMsg =
        launchRes.stderr.trim() ||
        launchRes.stdout.trim() ||
        'Orca launch returned no session ID (possible lost launch response).';
      if (this.db) {
        const existing = this.db.getProviderSessionByLaunchOpId(launchOperationId);
        if (existing) {
          this.db.upsertProviderSession({
            ...existing,
            status: 'unknown',
            confirmed: false,
            lastMessage: errMsg,
            rawState: { exitCode: launchRes.exitCode, payload },
            updatedAt: new Date().toISOString(),
          });
        }
      }
      throw new Error(`Orca agent launch did not confirm a session ID: ${errMsg}`);
    }

    const mapped = mapOrcaSessionStatus(payload?.status ?? 'working');
    const updatedAt = new Date().toISOString();
    const snapshot: AgentSessionSnapshot = {
      sessionId: returnedSessionId,
      launchOperationId,
      providerId: this.id,
      taskId: input.taskId,
      projectId: input.projectId,
      worktreeId: input.worktreeId ?? null,
      status: mapped.status,
      confirmed: mapped.confirmed,
      startedAt: now,
      updatedAt,
      lastMessage: typeof payload?.message === 'string' ? payload.message : null,
    };

    if (this.db) {
      const existing = this.db.getProviderSessionByLaunchOpId(launchOperationId);
      this.db.upsertProviderSession({
        id: existing?.id ?? `psess_${crypto.randomUUID().slice(0, 12)}`,
        launchOperationId,
        providerSessionId: returnedSessionId,
        taskId: input.taskId,
        projectId: input.projectId,
        teamId: input.teamId ?? null,
        userId: input.userId,
        agentId: input.agentId,
        executionProvider: this.id,
        worktreeId: input.worktreeId ?? null,
        status: snapshot.status,
        confirmed: snapshot.confirmed,
        attemptNumber: existing?.attemptNumber ?? 1,
        lastMessage: snapshot.lastMessage,
        rawState: payload ?? null,
        launchedAt: existing?.launchedAt ?? now,
        updatedAt,
        endedAt: null,
      });
    }

    const launchEvent: NormalizedExecutionEvent = {
      id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
      taskId: input.taskId,
      teamId: input.teamId ?? null,
      projectId: input.projectId,
      userId: input.userId,
      agentId: input.agentId,
      executionProvider: this.id,
      providerSessionId: returnedSessionId,
      worktreeId: input.worktreeId ?? null,
      eventType: 'AGENT_LAUNCHED',
      operationId: launchOperationId,
      result: 'success',
      approvalReference: input.approvalReference ?? null,
      fileRefs: [],
      gitRef: input.baseCommit ?? null,
      confirmed: snapshot.confirmed,
      rawPayload: {
        launchArgs,
        approvalEnforcementLevel: diag.approvalEnforcementLevel,
        executionTrustLevel: diag.executionTrustLevel,
      },
      createdAt: updatedAt,
    };

    this.memorySessions.set(returnedSessionId, { snapshot, events: [launchEvent] });
    return { ...snapshot };
  }

  private async reconcileLostLaunch(
    executablePath: string,
    record: ProviderSessionRecord,
  ): Promise<AgentSessionSnapshot | null> {
    const listRes = await this.runCommand(executablePath, ['agent', 'list', '--json']);
    if (listRes.exitCode !== 0) return null;
    const parsed = safeParseJson<unknown>(listRes.stdout);
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).sessions)
        ? ((parsed as Record<string, unknown>).sessions as unknown[])
        : [];

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const opId = String(obj.launchOperationId ?? obj.operationId ?? obj.operation_id ?? '');
      if (opId === record.launchOperationId) {
        const sid = String(obj.sessionId ?? obj.session_id ?? obj.id ?? '');
        if (!sid) continue;
        const mapped = mapOrcaSessionStatus(obj.status);
        const now = new Date().toISOString();
        const snapshot: AgentSessionSnapshot = {
          sessionId: sid,
          launchOperationId: record.launchOperationId,
          providerId: this.id,
          taskId: record.taskId,
          projectId: record.projectId,
          worktreeId: record.worktreeId,
          status: mapped.status,
          confirmed: mapped.confirmed,
          startedAt: record.launchedAt,
          updatedAt: now,
          lastMessage: typeof obj.message === 'string' ? obj.message : 'Reconciled session from Orca agent list.',
        };
        if (this.db) {
          this.db.upsertProviderSession({
            ...record,
            providerSessionId: sid,
            status: snapshot.status,
            confirmed: snapshot.confirmed,
            lastMessage: snapshot.lastMessage,
            rawState: obj,
            updatedAt: now,
          });
        }
        return snapshot;
      }
    }
    return null;
  }

  /**
   * Inspects an Orca agent session via `orca agent show <sessionId> --json`.
   * A missing session or unreadable state is ALWAYS returned as status='unknown', confirmed=false —
   * NEVER interpreted as successful completion.
   */
  public async inspect(sessionId: string): Promise<AgentSessionSnapshot> {
    const now = new Date().toISOString();
    const persisted = this.db?.getProviderSessionByProviderSessionId(this.id, sessionId) ?? null;
    const executablePath = this.resolvedExecutable ?? (await this.resolveExecutablePath());

    if (!executablePath) {
      return {
        sessionId,
        launchOperationId: persisted?.launchOperationId ?? null,
        providerId: this.id,
        taskId: persisted?.taskId ?? '',
        projectId: persisted?.projectId ?? '',
        worktreeId: persisted?.worktreeId ?? null,
        status: 'unknown',
        confirmed: false,
        startedAt: persisted?.launchedAt ?? now,
        updatedAt: now,
        lastMessage: 'Orca CLI unavailable; session state cannot be determined (UNKNOWN).',
      };
    }

    const res = await this.runCommand(executablePath, ['agent', 'show', sessionId, '--json']);
    if (res.exitCode !== 0) {
      const unknownSnap: AgentSessionSnapshot = {
        sessionId,
        launchOperationId: persisted?.launchOperationId ?? null,
        providerId: this.id,
        taskId: persisted?.taskId ?? '',
        projectId: persisted?.projectId ?? '',
        worktreeId: persisted?.worktreeId ?? null,
        status: 'unknown',
        confirmed: false,
        startedAt: persisted?.launchedAt ?? now,
        updatedAt: now,
        lastMessage: `Orca could not inspect session "${sessionId}": ${res.stderr.trim() || 'session missing or runtime disconnected'}.`,
      };
      if (this.db && persisted) {
        this.db.upsertProviderSession({
          ...persisted,
          status: 'unknown',
          confirmed: false,
          lastMessage: unknownSnap.lastMessage,
          updatedAt: now,
        });
      }
      return unknownSnap;
    }

    const payload = safeParseJson<Record<string, unknown>>(res.stdout);
    const mapped = mapOrcaSessionStatus(payload?.status);
    const snapshot: AgentSessionSnapshot = {
      sessionId,
      launchOperationId: persisted?.launchOperationId ?? (typeof payload?.operationId === 'string' ? payload.operationId : null),
      providerId: this.id,
      taskId: persisted?.taskId ?? '',
      projectId: persisted?.projectId ?? '',
      worktreeId: persisted?.worktreeId ?? (typeof payload?.worktreeId === 'string' ? payload.worktreeId : null),
      status: mapped.status,
      confirmed: mapped.confirmed,
      startedAt: persisted?.launchedAt ?? now,
      updatedAt: now,
      lastMessage: typeof payload?.lastMessage === 'string' ? payload.lastMessage : typeof payload?.message === 'string' ? payload.message : null,
    };

    if (this.db && persisted) {
      const isTerminal = snapshot.status === 'completed' || snapshot.status === 'interrupted' || snapshot.status === 'failed';
      this.db.upsertProviderSession({
        ...persisted,
        status: snapshot.status,
        confirmed: snapshot.confirmed,
        lastMessage: snapshot.lastMessage,
        rawState: payload ?? null,
        updatedAt: now,
        endedAt: isTerminal ? now : persisted.endedAt,
      });
    }

    return snapshot;
  }

  public async read(sessionId: string): Promise<string[]> {
    const executablePath = this.resolvedExecutable ?? (await this.resolveExecutablePath());
    if (!executablePath) return [];
    const res = await this.runCommand(executablePath, ['agent', 'read', sessionId, '--json']);
    if (res.exitCode !== 0) return [];
    const payload = safeParseJson<unknown>(res.stdout);
    if (Array.isArray(payload)) {
      return payload.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
    }
    if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (Array.isArray(obj.messages)) {
        return obj.messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m)));
      }
      if (typeof obj.output === 'string') {
        return obj.output.split(/\r?\n/);
      }
    }
    return [];
  }

  public async send(sessionId: string, message: string): Promise<void> {
    const executablePath = this.resolvedExecutable ?? (await this.resolveExecutablePath());
    if (!executablePath) {
      throw new ProviderSelectionError('PROVIDER_UNAVAILABLE', 'Orca CLI is unavailable.');
    }
    // Use structured `orca agent send` command; never raw terminal keystroke injection
    const res = await this.runCommand(executablePath, ['agent', 'send', sessionId, message, '--json']);
    if (res.exitCode !== 0) {
      throw new Error(`Orca agent send failed: ${res.stderr.trim() || res.stdout.trim()}`);
    }
  }

  public async stop(sessionId: string): Promise<void> {
    const executablePath = this.resolvedExecutable ?? (await this.resolveExecutablePath());
    const now = new Date().toISOString();
    if (executablePath) {
      await this.runCommand(executablePath, ['agent', 'stop', sessionId, '--json']);
    }
    if (this.db) {
      const persisted = this.db.getProviderSessionByProviderSessionId(this.id, sessionId);
      if (persisted) {
        this.db.upsertProviderSession({
          ...persisted,
          status: 'interrupted',
          confirmed: true,
          lastMessage: 'Session stopped/detached by GameDev AI Workspace control plane.',
          updatedAt: now,
          endedAt: now,
        });
      }
    }
    const mem = this.memorySessions.get(sessionId);
    if (mem) {
      mem.snapshot = { ...mem.snapshot, status: 'interrupted', updatedAt: now };
    }
  }

  public async getEvents(sessionId: string): Promise<NormalizedExecutionEvent[]> {
    const mem = this.memorySessions.get(sessionId);
    return mem ? [...mem.events] : [];
  }

  public getLatestDiagnostics(): OrcaDiagnosticsReport | null {
    return this.latestDiagnostics;
  }
}
