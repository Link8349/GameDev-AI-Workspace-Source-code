import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  UnityAgentToolProposal,
  UnityApprovalRequestRecord,
  UnityAuthSummary,
  UnityAvailableRelease,
  UnityCliDiagnosticsReport,
  UnityCommandManifest,
  UnityCreateProjectInput,
  UnityDecideApprovalInput,
  UnityInstallEditorInput,
  UnityInstallPipelineInput,
  UnityInstalledEditor,
  UnityInvokePipelineInput,
  UnityJobRecord,
  UnityModuleDescriptor,
  UnityOpenProjectInput,
  UnityPipelineCommandSchema,
  UnityPipelineStatus,
  UnityProjectCreationProfile,
  UnityRequestApprovalInput,
  UnityRunningEditorInstance,
} from '../../shared/unityTypes';
import type { TrustedIdentityService } from '../auth/identityService';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { RecoveryService } from '../history/recoveryService';
import type { TeamCollaborationService } from '../team/teamService';
import {
  canonicalizeProjectRoot,
  computeUnityProjectStateFingerprint,
  UnityApprovalAuthority,
} from './unityApprovalAuthority';
import { UnityCliAdapter, UnityCliSecurityError } from './unityCliAdapter';
import {
  extractSubcommandNamesFromHelp,
  getUnityPermissionCategory,
  isLocalhostPipelineAddress,
  isPipelineVersionSafe,
  isUnity6OrLater,
  isUnityCliVersionAtLeast,
  MINIMUM_SAFE_PIPELINE_VERSION,
  parseUnityHelpOutput,
  redactUnitySecrets,
  UNITY_CLI_EXPERIMENTAL_NOTICE,
  UNITY_CLI_INSTALL_GUIDANCE,
} from './unityCommandRegistry';
import {
  inspectUnityProjectOnDisk,
  resolvePathInsideProject,
  UNITY_PIPELINE_PACKAGE_NAME,
  validateSafeUnityProjectCreationTargetPath,
} from './unityProjectDetector';

export interface PipelineSocketProcessOwnerInfo {
  pid: number;
  owner: string | null;
  uid?: number | null;
  executable?: string | null;
}

export interface PipelineOsSocketProbes {
  platform?: NodeJS.Platform;
  listSocketOutput?: () => Promise<string | null>;
  getProcessOwner?: (pid: number) => Promise<PipelineSocketProcessOwnerInfo | null>;
  currentUser?: { username: string; uid?: number | null };
}

export type UnityPipelineEndpointVerifier = (
  instance: {
    endpoint: string | null;
    pid: number | null;
  },
  osProbes?: PipelineOsSocketProbes,
) => Promise<{
  status: UnityRunningEditorInstance['securityStatus'];
  reason: string;
  verifiedPid?: number | null;
  verifiedOwner?: string | null;
}>;

export interface UnityEnvironmentServiceOptions {
  adapter: UnityCliAdapter;
  db?: WorkspaceDatabase;
  recoveryService?: RecoveryService;
  teamService?: TeamCollaborationService;
  identityService?: TrustedIdentityService;
  enforceMultiMemberOidcAuth?: boolean;
  approvalAuthority?: UnityApprovalAuthority;
  pipelineEndpointVerifier?: UnityPipelineEndpointVerifier;
  runtime?: 'electron-desktop' | 'browser-preview';
}

export interface UnityJobOwnershipRecord {
  jobId: string;
  projectId: string;
  canonicalProjectRoot: string;
}

const FORBIDDEN_PIPELINE_ARG_KEYS = new Set([
  'bind',
  'bindaddress',
  'bindall',
  'host',
  'listen',
  'listenaddress',
  'listenall',
  'endpoint',
  'url',
  'address',
  'enablelan',
  'allowremote',
  'exposenetwork',
  'yolo',
  'skipapproval',
]);

function runSocketProbeCommand(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { shell: false, timeout: 2_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      resolve(String(stdout ?? ''));
    });
  });
}

function normalizeWindowsUsername(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const slashIdx = trimmed.lastIndexOf('\\');
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

function extractListenerPidFromLine(line: string, isWin: boolean): number | null {
  if (isWin) {
    const cols = line.split(/\s+/);
    const tail = cols[cols.length - 1];
    if (tail && /^\d+$/.test(tail)) {
      const parsed = Number.parseInt(tail, 10);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
  }

  // Linux `ss -lntHp`: users:(("node",pid=12345,fd=19))
  const ssMatch = line.match(/\bpid=(\d+)\b/);
  if (ssMatch) {
    const parsed = Number.parseInt(ssMatch[1], 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  // Linux `netstat -lntp`: last column `12345/node`
  const netstatMatch = line.match(/\b(\d+)\/[^\s]+$/);
  if (netstatMatch) {
    const parsed = Number.parseInt(netstatMatch[1], 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  return null;
}

async function resolveOsProcessOwner(
  pid: number,
  isWin: boolean,
): Promise<PipelineSocketProcessOwnerInfo | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;

  if (!isWin) {
    try {
      const statusText = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const uidLine = statusText
        .split(/\r?\n/)
        .find((l) => l.startsWith('Uid:'));
      if (!uidLine) return null;
      const parts = uidLine.replace(/^Uid:\s*/, '').trim().split(/\s+/);
      const effectiveUid = Number.parseInt(parts[1] ?? parts[0] ?? '', 10);
      if (!Number.isFinite(effectiveUid)) return null;
      let executable: string | null = null;
      try {
        executable = fs.readlinkSync(`/proc/${pid}/exe`);
      } catch {
        // Optional exe path
      }
      const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
      const ownerLabel =
        currentUid !== null && effectiveUid === currentUid
          ? os.userInfo().username
          : `uid:${effectiveUid}`;
      return {
        pid,
        owner: ownerLabel,
        uid: effectiveUid,
        executable,
      };
    } catch {
      return null;
    }
  }

  // Windows: query Win32_Process owner safely with validated integer PID and shell:false
  const psScript = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner; [PSCustomObject]@{ user=$o.User; domain=$o.Domain; exe=$p.ExecutablePath } | ConvertTo-Json -Compress }`;
  const raw = await runSocketProbeCommand('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    psScript,
  ]);
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw.trim()) as { user?: string; domain?: string; exe?: string };
    if (!parsed.user) return null;
    return {
      pid,
      owner: parsed.domain ? `${parsed.domain}\\${parsed.user}` : parsed.user,
      uid: null,
      executable: parsed.exe ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Independently verifies a reported Unity Pipeline TCP endpoint against OS listening sockets
 * (`netstat -ano -p tcp` on Windows, `ss -lntHp` on Linux/POSIX) AND verifies Wave 3 listener
 * process PID + OS user ownership.
 *
 * Fails closed (`non_localhost_blocked`, `wrong_owner_blocked`, or `unverified`) whenever
 * loopback binding, expected PID, or current-user ownership cannot be independently confirmed.
 */
export async function verifyPipelineEndpointWithOsSocketCheck(
  instance: {
    endpoint: string | null;
    pid: number | null;
  },
  osProbes?: PipelineOsSocketProbes,
): Promise<{
  status: UnityRunningEditorInstance['securityStatus'];
  reason: string;
  verifiedPid?: number | null;
  verifiedOwner?: string | null;
}> {
  if (!instance.endpoint || !instance.endpoint.trim()) {
    return {
      status: 'unverified',
      reason: 'Unity Pipeline status did not report an endpoint address; failing closed as UNVERIFIED.',
    };
  }
  if (!isLocalhostPipelineAddress(instance.endpoint)) {
    return {
      status: 'non_localhost_blocked',
      reason: `Reported Pipeline endpoint "${instance.endpoint}" is not strictly localhost (127.0.0.1 / ::1).`,
    };
  }

  let port: number;
  try {
    const withScheme = /^https?:\/\//i.test(instance.endpoint) ? instance.endpoint : `http://${instance.endpoint}`;
    const parsed = new URL(withScheme);
    port = Number.parseInt(parsed.port || (parsed.protocol === 'https:' ? '443' : '80'), 10);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      return {
        status: 'unverified',
        reason: `Could not parse valid TCP port from Pipeline endpoint "${instance.endpoint}".`,
      };
    }
  } catch {
    return {
      status: 'unverified',
      reason: `Malformed Pipeline endpoint "${instance.endpoint}".`,
    };
  }

  const platform = osProbes?.platform ?? process.platform;
  const isWin = platform === 'win32';
  const rawOutput = osProbes?.listSocketOutput
    ? await osProbes.listSocketOutput()
    : isWin
      ? await runSocketProbeCommand('netstat', ['-ano', '-p', 'tcp'])
      : (await runSocketProbeCommand('ss', ['-lntHp'])) ?? (await runSocketProbeCommand('netstat', ['-lntp']));

  if (!rawOutput) {
    return {
      status: 'unverified',
      reason: 'OS socket inspection unavailable to independently confirm localhost-only listener; failing closed as UNVERIFIED.',
    };
  }

  let sawLoopbackListener = false;
  let sawNonLoopbackListener = false;
  const loopbackListenerPids = new Set<number>();
  const portToken = `:${port}`;

  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes(portToken)) continue;
    if (isWin && !/\bLISTENING\b/i.test(line)) continue;

    // Extract local address column (col 2 in netstat, col 4 in ss -lntHp)
    const cols = line.split(/\s+/);
    const localAddr = cols.find((c) => c.endsWith(portToken));
    if (!localAddr) continue;

    if (
      localAddr === `0.0.0.0:${port}` ||
      localAddr === `*:${port}` ||
      localAddr === `[::]:${port}` ||
      localAddr === `:::${port}`
    ) {
      sawNonLoopbackListener = true;
    } else if (
      localAddr === `127.0.0.1:${port}` ||
      localAddr === `[::1]:${port}` ||
      localAddr === `::1:${port}` ||
      localAddr.toLowerCase() === `localhost:${port}`
    ) {
      sawLoopbackListener = true;
      const listenerPid = extractListenerPidFromLine(line, isWin);
      if (listenerPid !== null) {
        loopbackListenerPids.add(listenerPid);
      }
    } else {
      // Bound to a specific non-loopback LAN interface IP
      sawNonLoopbackListener = true;
    }
  }

  if (sawNonLoopbackListener) {
    return {
      status: 'non_localhost_blocked',
      reason: `OS socket inspection detected a non-loopback/wildcard listener on port ${port}; blocking Pipeline execution.`,
    };
  }
  if (!sawLoopbackListener) {
    return {
      status: 'unverified',
      reason: `OS socket inspection could not confirm an active loopback listener on port ${port}; failing closed as UNVERIFIED.`,
    };
  }

  // Wave 3: Verify listener PID & OS user ownership so another local OS user/process cannot hijack loopback port
  if (loopbackListenerPids.size === 0) {
    return {
      status: 'unverified',
      reason: `OS socket inspection found loopback port ${port}, but could not confirm listener PID ownership; failing closed as UNVERIFIED.`,
    };
  }

  if (instance.pid !== null && !loopbackListenerPids.has(instance.pid)) {
    return {
      status: 'wrong_owner_blocked',
      reason: `Loopback listener on port ${port} belongs to PID(s) [${Array.from(loopbackListenerPids).join(', ')}], which does not match expected Unity Editor PID ${instance.pid}. Blocking fail-closed.`,
    };
  }

  const targetPid = instance.pid ?? Array.from(loopbackListenerPids)[0];
  const ownerProbe = osProbes?.getProcessOwner
    ? await osProbes.getProcessOwner(targetPid)
    : await resolveOsProcessOwner(targetPid, isWin);

  if (!ownerProbe || (!ownerProbe.owner && ownerProbe.uid === undefined)) {
    return {
      status: 'unverified',
      reason: `Loopback listener PID ${targetPid} on port ${port} could not be mapped to an OS process owner; failing closed as UNVERIFIED.`,
    };
  }

  const currentUser = osProbes?.currentUser ?? {
    username: os.userInfo().username,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
  };

  let ownerMatches = false;
  if (!isWin && currentUser.uid !== null && currentUser.uid !== undefined && ownerProbe.uid !== null && ownerProbe.uid !== undefined) {
    ownerMatches = ownerProbe.uid === currentUser.uid;
  } else if (ownerProbe.owner) {
    ownerMatches = normalizeWindowsUsername(ownerProbe.owner) === normalizeWindowsUsername(currentUser.username);
  }

  if (!ownerMatches) {
    return {
      status: 'wrong_owner_blocked',
      reason: `Loopback listener PID ${targetPid} on port ${port} is owned by "${ownerProbe.owner ?? `uid:${ownerProbe.uid}`}", not current OS user "${currentUser.username}". Blocking fail-closed.`,
    };
  }

  return {
    status: 'localhost_verified',
    reason: `OS socket inspection verified strictly loopback-only listener on port ${port} owned by PID ${targetPid} (${ownerProbe.owner ?? `uid:${ownerProbe.uid}`}).`,
    verifiedPid: targetPid,
    verifiedOwner: ownerProbe.owner ?? (ownerProbe.uid !== undefined && ownerProbe.uid !== null ? `uid:${ownerProbe.uid}` : null),
  };
}

function tryParseJson<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Handle leading/trailing warnings around JSON block
    const firstBrace = trimmed.indexOf('{');
    const firstBracket = trimmed.indexOf('[');
    const start =
      firstBrace === -1
        ? firstBracket
        : firstBracket === -1
          ? firstBrace
          : Math.min(firstBrace, firstBracket);
    if (start === -1) return null;
    try {
      return JSON.parse(trimmed.slice(start)) as T;
    } catch {
      return null;
    }
  }
}

export function buildSortedPipelineArgs(
  argsMap: Record<string, string | number | boolean> | undefined,
): string[] {
  if (!argsMap) return [];
  const out: string[] = [];
  for (const key of Object.keys(argsMap).sort()) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,48}$/.test(key)) {
      throw new UnityCliSecurityError('INVALID_PIPELINE_ARG', `Invalid parameter name "${key}".`);
    }
    const normalizedKey = key.toLowerCase().replace(/[-_]/g, '');
    if (FORBIDDEN_PIPELINE_ARG_KEYS.has(normalizedKey)) {
      throw new UnityCliSecurityError(
        'FORBIDDEN_PIPELINE_ARG',
        `Pipeline parameter "--${key}" is blocked by workspace network and security policy.`,
      );
    }
    out.push(`--${key}`, String(argsMap[key]));
  }
  return out;
}

export class UnityEnvironmentService {
  private readonly adapter: UnityCliAdapter;
  private readonly db?: WorkspaceDatabase;
  private readonly recoveryService?: RecoveryService;
  private readonly approvalAuthority: UnityApprovalAuthority;
  private readonly pipelineEndpointVerifier: UnityPipelineEndpointVerifier;
  private readonly runtime: 'electron-desktop' | 'browser-preview';
  private cachedManifest: UnityCommandManifest | null = null;
  private readonly manifestCache = new Map<string, UnityCommandManifest>();
  private readonly jobRecords: UnityJobRecord[] = [];
  private readonly jobOwnership = new Map<string, UnityJobOwnershipRecord>();

  constructor(options: UnityEnvironmentServiceOptions) {
    this.adapter = options.adapter;
    this.db = options.db;
    this.recoveryService = options.recoveryService;
    this.pipelineEndpointVerifier = options.pipelineEndpointVerifier ?? verifyPipelineEndpointWithOsSocketCheck;
    this.approvalAuthority =
      options.approvalAuthority ??
      new UnityApprovalAuthority({
        db: options.db,
        teamService: options.teamService,
        identityService: options.identityService,
        enforceMultiMemberOidcAuth: options.enforceMultiMemberOidcAuth,
      });
    this.runtime = options.runtime ?? 'electron-desktop';
  }

  public getAdapter(): UnityCliAdapter {
    return this.adapter;
  }

  public getApprovalAuthority(): UnityApprovalAuthority {
    return this.approvalAuthority;
  }

  public clearManifestCache(): void {
    this.manifestCache.clear();
    this.cachedManifest = null;
  }

  public assertCommandSupported(
    manifest: UnityCommandManifest | null,
    allowedNames: readonly string[],
    operationLabel: string,
  ): void {
    if (!manifest || manifest.commands.length === 0) return;
    const supported = manifest.commands.some((cmd) => allowedNames.includes(cmd.name));
    if (!supported) {
      throw new UnityCliSecurityError(
        'UNSUPPORTED_UNITY_CLI_SUBCOMMAND',
        `Installed Unity CLI (${manifest.cliVersion ?? 'unknown'}) did not report support for "${allowedNames.join('" / "')}" required for ${operationLabel}.`,
      );
    }
  }

  public registerJobOwnership(jobId: string, projectId: string, projectRoot: string): void {
    this.jobOwnership.set(jobId, {
      jobId,
      projectId,
      canonicalProjectRoot: canonicalizeProjectRoot(projectRoot),
    });
  }

  public unregisterJobOwnership(jobId: string): void {
    this.jobOwnership.delete(jobId);
  }

  public cancelJobOwnedByProject(
    projectId: string,
    jobId: string,
    expectedProjectRoot?: string | null,
  ): boolean {
    const owner = this.jobOwnership.get(jobId);
    const knownJob = this.jobRecords.find((j) => j.id === jobId);
    if (owner) {
      if (owner.projectId !== projectId) {
        throw new UnityCliSecurityError(
          'JOB_OWNERSHIP_MISMATCH',
          `Cannot cancel Unity job "${jobId}": it belongs to a different project.`,
        );
      }
      if (expectedProjectRoot) {
        const expectedCanonical = canonicalizeProjectRoot(expectedProjectRoot);
        const rootsMatch =
          process.platform === 'win32'
            ? owner.canonicalProjectRoot.toLowerCase() === expectedCanonical.toLowerCase()
            : owner.canonicalProjectRoot === expectedCanonical;
        if (!rootsMatch) {
          throw new UnityCliSecurityError(
            'JOB_OWNERSHIP_MISMATCH',
            `Cannot cancel Unity job "${jobId}": project root mismatch.`,
          );
        }
      }
      return this.adapter.cancelJob(jobId);
    }

    if (knownJob && knownJob.projectId !== projectId) {
      throw new UnityCliSecurityError(
        'JOB_OWNERSHIP_MISMATCH',
        `Cannot cancel Unity job "${jobId}": it belongs to a different project.`,
      );
    }

    // Fail closed if job ownership is not established for this project
    return false;
  }

  public listPendingApprovals(projectId: string): UnityApprovalRequestRecord[] {
    return this.approvalAuthority.listApprovals(projectId);
  }

  public decideOperationApproval(
    input: UnityDecideApprovalInput & { actorType?: 'human' | 'agent' | 'external_provider' },
  ): UnityApprovalRequestRecord {
    return this.approvalAuthority.decideApproval(input);
  }

  public revokeOperationApproval(projectId: string, approvalId: string, reason?: string): boolean {
    return this.approvalAuthority.revokeApproval(projectId, approvalId, reason);
  }

  /**
   * Stages a main-process persisted approval request bound to exact resolved CLI arguments,
   * executable identity, canonical project root, and live project state fingerprint.
   */
  public async requestOperationApproval(
    projectRoot: string,
    input: UnityRequestApprovalInput,
  ): Promise<UnityApprovalRequestRecord> {
    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    const exe = diagnostics.executablePath;
    const inspection = diagnostics.projectInspection;
    const requesterType = input.requesterType ?? 'human';
    const requesterId = input.requesterId?.trim() || (requesterType === 'human' ? 'workspace_user' : requesterType);

    switch (input.operationKind) {
      case 'open_project': {
        if (!inspection?.isUnityProject || !inspection.accessible) {
          throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
        }
        const args = ['open', inspection.projectRoot];
        if (input.editorVersion?.trim()) {
          args.push('--version', input.editorVersion.trim());
        } else if (inspection.compatibilityStatus === 'editor_version_mismatch') {
          throw new UnityCliSecurityError(
            'EDITOR_VERSION_MISMATCH',
            `${inspection.compatibilitySummary} Explicitly select an Editor version or install ${inspection.requiredUnityVersion} before opening.`,
          );
        }
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: inspection.projectRoot,
          operationKind: 'open_project',
          title: `Open Unity Project (${input.editorVersion || inspection.requiredUnityVersion || 'default'})`,
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice:
            'Opening Unity Editor launches an external desktop process and does not create a file rollback snapshot.',
          warnings:
            inspection.compatibilityStatus === 'editor_version_mismatch'
              ? [inspection.compatibilitySummary]
              : [],
          affectedFiles: [],
          requesterType,
          requesterId,
        });
      }

      case 'create_project': {
        const spec = this.buildCreateProjectCommandSpec(diagnostics, {
          targetPath: input.targetPath ?? '',
          template: input.template,
          editorVersion: input.editorVersion,
          creationProfile: input.creationProfile,
          confirmNonEmptyDirectory: input.confirmNonEmptyDirectory,
          allowUnityCloud: input.allowUnityCloud,
        });
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: spec.targetDir,
          operationKind: 'create_project',
          title: `Create Local Unity Project (${path.basename(spec.targetDir)}) [${spec.profile === 'minimal_local' ? 'Minimal Local' : 'Unity-Prepared Local'}]`,
          executablePath: exe,
          args: spec.args,
          commandPreview: `unity ${spec.args.join(' ')}`,
          rollbackNotice:
            'Creating a new Unity project directory cannot be undone via single-file snapshots; delete the folder manually if unneeded.',
          warnings: spec.warnings,
          affectedFiles: [spec.targetDir],
          requesterType,
          requesterId,
        });
      }

      case 'install_editor':
      case 'install_modules': {
        const version = input.version?.trim() || '';
        if (!/^[0-9]{4}\.[0-9]+\.[0-9a-zA-Z]+$/.test(version)) {
          throw new UnityCliSecurityError('INVALID_UNITY_VERSION', `Invalid Unity Editor version string "${version}".`);
        }
        const args = ['install', version];
        const cleanModules = (input.modules ?? []).map((m) => m.trim()).filter(Boolean);
        for (const mod of cleanModules) {
          if (!/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(mod)) {
            throw new UnityCliSecurityError('INVALID_MODULE_ID', `Invalid Unity module identifier "${mod}".`);
          }
          args.push('-m', mod);
        }
        const resolvedKind = cleanModules.length > 0 ? 'install_modules' : 'install_editor';
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot,
          operationKind: resolvedKind,
          title:
            cleanModules.length > 0
              ? `Install Unity ${version} + modules (${cleanModules.join(', ')})`
              : `Install Unity Editor ${version}`,
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice:
            'External Unity Editor and module installations cannot be automatically rolled back by workspace file snapshots. Uninstall manually via Unity Hub if required.',
          warnings: ['Downloads large platform binaries and modifies local Unity installation directories.'],
          affectedFiles: [],
          requesterType,
          requesterId,
        });
      }

      case 'build_player': {
        if (!inspection?.isUnityProject || !inspection.accessible) {
          throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
        }
        const target = input.target?.trim() || '';
        if (!/^[A-Za-z0-9_-]{2,40}$/.test(target)) {
          throw new UnityCliSecurityError('INVALID_BUILD_TARGET', `Invalid Unity build target "${target}".`);
        }
        if (!input.outputPath?.trim()) {
          throw new UnityCliSecurityError('INVALID_OUTPUT_PATH', 'A relative build outputPath is required.');
        }
        const resolvedOutput = resolvePathInsideProject(inspection.projectRoot, input.outputPath);
        const args = ['build', '--project', inspection.projectRoot, '--target', target, '--output', resolvedOutput];
        if (input.buildProfile?.trim()) {
          const profile = input.buildProfile.trim();
          if (!/^[A-Za-z0-9 ._/-]{1,120}$/.test(profile) || profile.includes('..')) {
            throw new UnityCliSecurityError('INVALID_BUILD_PROFILE', `Invalid Unity build profile "${profile}".`);
          }
          args.push('--profile', profile);
        }
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: inspection.projectRoot,
          operationKind: 'build_player',
          title: `Unity Build (${target}${input.buildProfile ? ` · ${input.buildProfile}` : ''})`,
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice:
            'Compiled Player artifacts in the build output folder are preserved on disk and are not tracked by single-file source snapshots.',
          warnings: input.confirmOverwrite
            ? ['Overwrite confirmation is enabled: existing build artifacts at the target path may be replaced.']
            : ['Build will stop safely if target output already exists unless overwrite is explicitly confirmed.'],
          affectedFiles: [input.outputPath],
          requesterType,
          requesterId,
        });
      }

      case 'run_tests': {
        if (!inspection?.isUnityProject || !inspection.accessible) {
          throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
        }
        const mode = input.mode ?? 'editmode';
        const testCmd = diagnostics.commandManifest?.commands.some((c) => c.name === 'tests') ? 'tests' : 'test';
        const args = [testCmd, 'run', '--project', inspection.projectRoot, '--mode', mode, '--format', 'json'];
        if (input.testFilter?.trim()) {
          const filter = input.testFilter.trim();
          if (!/^[A-Za-z0-9_.*+-]{1,160}$/.test(filter)) {
            throw new UnityCliSecurityError('INVALID_TEST_FILTER', `Invalid Unity test filter "${filter}".`);
          }
          args.push('--filter', filter);
        }
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: inspection.projectRoot,
          operationKind: 'run_tests',
          title: `Unity ${mode === 'editmode' ? 'Edit Mode' : 'Play Mode'} Tests${input.testFilter ? ` (${input.testFilter})` : ''}`,
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice: 'Unity Test Runner captures NUnit reports without mutating project scripts.',
          warnings: ['Tests are never marked as passed if the Unity process crashes, times out, or produces an incomplete report.'],
          affectedFiles: [],
          requesterType,
          requesterId,
        });
      }

      case 'recompile_scripts': {
        if (!inspection?.isUnityProject || !inspection.accessible) {
          throw new Error('Target directory is not an accessible Unity project.');
        }
        const args = ['command', 'script', 'compile', '--project', inspection.projectRoot, '--format', 'json'];
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: inspection.projectRoot,
          operationKind: 'recompile_scripts',
          title: 'Unity Script Recompilation & Diagnostics',
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice: 'Triggers Unity assembly compilation and reports compiler diagnostics without modifying source files.',
          warnings: ['Requires Unity 6.0+ and a localhost-verified Pipeline 0.8.0+ Editor session.'],
          affectedFiles: [],
          requesterType,
          requesterId,
        });
      }

      case 'install_pipeline': {
        if (!inspection?.isUnityProject || !inspection.accessible) {
          throw new Error('Target directory is not an accessible Unity project.');
        }
        const spec = this.buildInstallPipelineCommandSpec(diagnostics, inspection, {
          packageVersion: input.packageVersion,
          allowAgentSkillInstall: input.allowAgentSkillInstall,
        });
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: inspection.projectRoot,
          operationKind: 'install_pipeline',
          title: `Install ${UNITY_PIPELINE_PACKAGE_NAME} into project`,
          executablePath: exe,
          args: spec.args,
          commandPreview: `unity ${spec.args.join(' ')}`,
          rollbackNotice:
            'A pre-change snapshot of Packages/manifest.json will be captured before installation.',
          warnings: spec.warnings,
          affectedFiles: spec.affectedFiles,
          allowAgentSkillInstall: Boolean(input.allowAgentSkillInstall),
          requesterType,
          requesterId,
        });
      }

      case 'invoke_pipeline_command': {
        const group = input.group?.trim().toLowerCase() || '';
        const command = input.command?.trim().toLowerCase() || '';
        if (!/^[a-z][a-z0-9_-]{0,40}$/.test(group) || !/^[a-z][a-z0-9_-]{0,40}$/.test(command)) {
          throw new UnityCliSecurityError('INVALID_PIPELINE_COMMAND', 'Pipeline command group and name must be simple alphanumeric identifiers.');
        }
        if (group === 'script' && command === 'eval') {
          throw new UnityCliSecurityError(
            'SCRIPT_EVAL_PERMANENTLY_BLOCKED',
            'Arbitrary C# execution via `unity command script eval` is permanently disabled in GameDev AI Workspace.',
          );
        }
        const canonicalRoot = canonicalizeProjectRoot(projectRoot);
        const args = [
          'command',
          group,
          command,
          '--project',
          canonicalRoot,
          '--format',
          'json',
          ...buildSortedPipelineArgs(input.args),
        ];
        return this.approvalAuthority.requestApproval({
          projectId: input.projectId,
          projectRoot: canonicalRoot,
          operationKind: 'invoke_pipeline_command',
          title: `Unity Pipeline: ${group} ${command}`,
          executablePath: exe,
          args,
          commandPreview: `unity ${args.join(' ')}`,
          rollbackNotice:
            'Live Unity Editor Pipeline operations mutate in-memory Editor scene/asset state; save or commit in Git before running bulk modifications.',
          warnings: ['Runs strictly against a localhost-verified (127.0.0.1) Unity Editor session with Pipeline 0.8.0+.'],
          affectedFiles: [],
          pipelineGroup: group,
          pipelineCommand: command,
          pipelineArgs: input.args ?? null,
          requesterType,
          requesterId,
        });
      }
    }
  }

  public listRecentJobs(projectId: string): UnityJobRecord[] {
    return this.jobRecords.filter((j) => j.projectId === projectId).slice(0, 30);
  }

  public recordJob(job: UnityJobRecord): void {
    const idx = this.jobRecords.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      this.jobRecords[idx] = job;
    } else {
      this.jobRecords.unshift(job);
    }
    if (this.jobRecords.length > 100) {
      this.jobRecords.length = 100;
    }
  }

  /**
   * Runs full non-destructive Unity CLI diagnostics, dynamically querying `unity --version`,
   * `unity --help`, installed Editors, releases, auth/license safe summaries, project
   * compatibility, and optional Unity Pipeline status.
   */
  public async getDiagnostics(projectRoot?: string | null): Promise<UnityCliDiagnosticsReport> {
    const checkedAt = new Date().toISOString();
    const warnings: string[] = [];
    const missingDependencies: string[] = [];

    const detection = this.adapter.detectInstallation();

    if (!detection.detected || !detection.executablePath) {
      missingDependencies.push('Official Unity CLI (`unity`)');
      const projectInspection = projectRoot ? inspectUnityProjectOnDisk(projectRoot, []) : null;
      return {
        checkedAt,
        runtime: this.runtime,
        detected: false,
        executablePath: null,
        installationSource: 'none',
        cliVersion: null,
        experimentalNotice: UNITY_CLI_EXPERIMENTAL_NOTICE,
        unityHubDetected: detection.unityHubDetected,
        unityHubPath: detection.unityHubPath,
        installedEditors: [],
        availableReleases: [],
        auth: {
          status: 'unavailable',
          summary: 'Unity CLI is not installed; authentication status cannot be checked.',
          licenseStatus: 'unavailable',
          licenseSummary: 'Unity CLI is not installed; license status cannot be checked.',
        },
        commandManifest: null,
        projectInspection,
        pipelineStatus: projectInspection
          ? this.buildUnavailablePipelineStatus(projectInspection, [
              'Official Unity CLI (`unity`) is not detected on this machine.',
            ])
          : null,
        missingDependencies,
        installGuidance: [...UNITY_CLI_INSTALL_GUIDANCE],
        warnings,
      };
    }

    const exe = detection.executablePath;

    // 1. Version
    const versionRes = await this.adapter.runCommand(exe, ['--version'], { timeoutMs: 10_000 });
    const cliVersion =
      versionRes.exitCode === 0
        ? versionRes.stdout.trim().split(/\r?\n/)[0]?.trim() || null
        : null;
    if (!cliVersion) {
      warnings.push('Unity CLI responded unexpectedly to `--version`; output format may differ on this release.');
    }

    // 2. Dynamic --help + per-subcommand capability discovery (cached by exact executable + CLI version)
    const manifest = await this.discoverManifestWithSubcommandHelp(exe, cliVersion);
    this.cachedManifest = manifest;

    // 3. Installed Editors + available releases
    const { installedEditors, availableReleases, editorWarnings } = await this.discoverEditors(exe, manifest);
    warnings.push(...editorWarnings);

    // 4. Safe Auth & License summaries (never expose tokens or serials)
    const auth = await this.inspectAuthAndLicense(exe, manifest);

    // 5. Project inspection
    const projectInspection = projectRoot ? inspectUnityProjectOnDisk(projectRoot, installedEditors) : null;
    if (projectInspection) {
      missingDependencies.push(...projectInspection.missingDependencies);
    }

    // 6. Optional Unity Pipeline status
    const pipelineStatus = projectInspection
      ? await this.inspectPipelineStatus(exe, manifest, projectInspection)
      : null;

    return {
      checkedAt,
      runtime: this.runtime,
      detected: true,
      executablePath: exe,
      installationSource: detection.installationSource,
      cliVersion,
      experimentalNotice: UNITY_CLI_EXPERIMENTAL_NOTICE,
      unityHubDetected: detection.unityHubDetected,
      unityHubPath: detection.unityHubPath,
      installedEditors,
      availableReleases,
      auth,
      commandManifest: manifest,
      projectInspection,
      pipelineStatus,
      missingDependencies: Array.from(new Set(missingDependencies)),
      installGuidance: [...UNITY_CLI_INSTALL_GUIDANCE],
      warnings,
    };
  }

  public async listModulesForEditor(editorVersion: string): Promise<UnityModuleDescriptor[]> {
    const detection = this.adapter.detectInstallation();
    if (!detection.detected || !detection.executablePath) return [];
    const args = ['modules', 'list', editorVersion.trim(), '--format', 'json'];
    const res = await this.adapter.runCommand(detection.executablePath, args, { timeoutMs: 15_000 });
    if (res.exitCode !== 0) return [];
    const parsed = tryParseJson<unknown>(res.stdout);
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { modules?: unknown[] }).modules)
        ? (parsed as { modules: unknown[] }).modules
        : [];
    return items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: String(item.id ?? item.moduleId ?? item.slug ?? 'unknown'),
        name: String(item.name ?? item.displayName ?? item.id ?? 'Module'),
        installed: Boolean(item.installed),
        downloadSizeMb: typeof item.downloadSizeMb === 'number' ? item.downloadSizeMb : null,
        diskSizeMb: typeof item.diskSizeMb === 'number' ? item.diskSizeMb : null,
      }));
  }

  /**
   * Opens a Unity project with a compatible installed Editor.
   * Never silently switches to an incompatible Editor version unless explicitly approved.
   */
  public async openUnityProject(
    projectRoot: string,
    input: UnityOpenProjectInput,
  ): Promise<UnityJobRecord> {
    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.assertCommandSupported(diagnostics.commandManifest, ['open'], 'opening a Unity project');
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
    }

    const args = ['open', inspection.projectRoot];
    if (input.editorVersion?.trim()) {
      args.push('--version', input.editorVersion.trim());
    } else if (
      inspection.compatibilityStatus === 'editor_version_mismatch' &&
      !input.editorVersion
    ) {
      throw new UnityCliSecurityError(
        'EDITOR_VERSION_MISMATCH',
        `${inspection.compatibilitySummary} Explicitly select an Editor version or install ${inspection.requiredUnityVersion} before opening.`,
      );
    }

    const verified = this.approvalAuthority.verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: inspection.projectRoot,
      projectStateFingerprint: '',
      operationKind: 'open_project',
      permissionCategory: getUnityPermissionCategory('open_project'),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.registerJobOwnership(jobId, input.projectId, inspection.projectRoot);
    let res;
    try {
      res = await this.adapter.runCommand(diagnostics.executablePath, args, {
        cwd: inspection.projectRoot,
        jobId,
        timeoutMs: 30_000,
      });
    } finally {
      this.unregisterJobOwnership(jobId);
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'open_project',
      permissionCategory: getUnityPermissionCategory('open_project'),
      title: `Open Unity Project (${input.editorVersion || inspection.requiredUnityVersion || 'default'})`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: inspection.projectRoot,
      canRollbackFiles: false,
      rollbackLimitationNotice: 'Opening Unity Editor launches an external desktop process and does not create a file rollback snapshot.',
      snapshotId: null,
      compileDiagnostics: [],
      testReport: null,
      sanitizedLog: [res.stdout, res.stderr].filter(Boolean).join('\n').trim(),
      errorMessage: res.exitCode === 0 ? null : res.stderr.trim() || `unity open exited with code ${res.exitCode}`,
    };
    this.recordJob(job);
    this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
      jobId,
      approvalId: input.approvalId,
      commandPreview: job.commandPreview,
      approvedBy: verified.approverDisplayName,
      approverMemberId: verified.approverMemberId,
      approverRole: verified.approverRole,
    });
    return job;
  }

  /**
   * Creates a new local Unity project via `unity projects create`.
   * Enforces local-only default (`--no-cloud` when supported) and blocks Unity Cloud unless explicitly authorized.
   */
  /**
   * Builds and validates the exact deterministic `unity projects create` command specification
   * shared identically between approval staging and execution.
   */
  public buildCreateProjectCommandSpec(
    diagnostics: UnityCliDiagnosticsReport,
    input: {
      targetPath: string;
      template?: string | null;
      editorVersion?: string | null;
      creationProfile?: UnityProjectCreationProfile;
      confirmNonEmptyDirectory?: boolean;
      allowUnityCloud?: boolean;
    },
  ): {
    targetDir: string;
    profile: UnityProjectCreationProfile;
    args: string[];
    warnings: string[];
  } {
    if (input.allowUnityCloud === true) {
      throw new UnityCliSecurityError(
        'CLOUD_POLICY_GUARD',
        'Unity Cloud project linking is disabled by default. Create projects locally first and configure cloud linkage explicitly inside Unity if needed.',
      );
    }
    let validated;
    try {
      validated = validateSafeUnityProjectCreationTargetPath(input.targetPath, {
        confirmNonEmptyDirectory: input.confirmNonEmptyDirectory,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = msg.includes(':') ? msg.slice(0, msg.indexOf(':')) : 'INVALID_TARGET_PATH';
      throw new UnityCliSecurityError(code, msg);
    }

    const profile: UnityProjectCreationProfile = input.creationProfile ?? 'minimal_local';
    const targetDir = validated.resolvedPath;
    const args = ['projects', 'create', targetDir];
    if (input.template?.trim()) {
      args.push('--template', input.template.trim());
    }
    if (input.editorVersion?.trim()) {
      args.push('--version', input.editorVersion.trim());
    }
    const warnings: string[] = [
      'Local-only default (`--no-cloud`) is enforced. Unity Cloud is never linked automatically.',
    ];
    if (diagnostics.commandManifest?.supportsNoCloudFlag ?? true) {
      args.push('--no-cloud');
    } else {
      warnings.push(
        'Warning: Installed Unity CLI help did not report `--no-cloud`. Verify Unity Cloud settings manually after creation.',
      );
    }

    if (profile === 'minimal_local') {
      if (diagnostics.commandManifest?.supportsBareFlag) {
        args.push('--bare');
        warnings.push('Minimal Local profile (`--no-cloud --bare`): skips optional default Unity Pipeline / agent packages.');
      } else {
        warnings.push(
          'Minimal Local profile requested, but installed Unity CLI did not advertise `--bare`; inspect Packages/manifest.json after creation.',
        );
      }
    } else {
      warnings.push(
        'Unity-Prepared Local profile (`--no-cloud`): Unity CLI may install default Unity Pipeline / companion packages into the new project.',
      );
    }

    if (validated.wasNonEmpty) {
      warnings.push('Target directory is non-empty (explicitly confirmed by user).');
    }

    return { targetDir, profile, args, warnings };
  }

  /**
   * Builds and validates the exact deterministic `unity pipeline install` command specification,
   * enforcing Unity 6.0+, `unity auth login` preflight, `>= 0.8.0` version floor, and
   * version-aware Agent Skill side-effect disclosure / separate consent.
   */
  public buildInstallPipelineCommandSpec(
    diagnostics: UnityCliDiagnosticsReport,
    inspection: NonNullable<UnityCliDiagnosticsReport['projectInspection']>,
    input: {
      packageVersion?: string | null;
      allowAgentSkillInstall?: boolean;
    },
  ): {
    args: string[];
    warnings: string[];
    affectedFiles: string[];
    agentSkillScope: 'project_dir' | 'user_home_dir';
  } {
    if (!inspection.supportsPipelineByEditorVersion) {
      throw new UnityCliSecurityError(
        'UNSUPPORTED_EDITOR_FOR_PIPELINE',
        `Unity Pipeline requires Unity Editor 6.0 (6000.0) or later. This project specifies ${inspection.requiredUnityVersion ?? 'an unknown version'}.`,
      );
    }

    // Auth preflight: `unity pipeline install` requires an authenticated Unity CLI session
    if (diagnostics.auth.status !== 'authenticated') {
      throw new UnityCliSecurityError(
        'UNITY_AUTH_REQUIRED',
        'Unity CLI is not authenticated (`unity auth status` did not report signed-in). Run `unity auth login` in your terminal first before installing `com.unity.pipeline`.',
      );
    }

    const args = ['pipeline', 'install', '--project', inspection.projectRoot];
    if (input.packageVersion?.trim()) {
      const requestedVer = input.packageVersion.trim();
      if (!isPipelineVersionSafe(requestedVer)) {
        throw new UnityCliSecurityError(
          'PIPELINE_VERSION_UNSAFE',
          `Requested ${UNITY_PIPELINE_PACKAGE_NAME} version "${requestedVer}" is below the minimum localhost-only safe version (${MINIMUM_SAFE_PIPELINE_VERSION}) or is not a valid semver.`,
        );
      }
      args.push('--version', requestedVer);
    }

    // Version-aware Agent Skill installation side-effect handling
    const cliIs14OrLater = isUnityCliVersionAtLeast(diagnostics.cliVersion, 1, 4, 0);
    const agentSkillScope: 'project_dir' | 'user_home_dir' =
      cliIs14OrLater === true ? 'project_dir' : 'user_home_dir';
    const supportsNoSkills = Boolean(diagnostics.commandManifest?.supportsNoSkillsFlag);

    const affectedFiles = ['Packages/manifest.json'];
    const warnings = [
      'Modifies Packages/manifest.json and triggers Unity domain reload / recompilation.',
      `Requires Unity Editor 6.0 (6000.0) or later and ${UNITY_PIPELINE_PACKAGE_NAME} ${MINIMUM_SAFE_PIPELINE_VERSION}+.`,
    ];

    if (input.allowAgentSkillInstall) {
      const skillPathDisclosure =
        agentSkillScope === 'project_dir'
          ? 'project-scoped Agent Skill directory (Unity CLI 1.4.0+)'
          : 'user home-level Agent Skill directory (e.g., ~/.claude/skills or ~/.gemini/skills on Unity CLI < 1.4.0 / unverified CLI version)';
      affectedFiles.push(
        agentSkillScope === 'project_dir' ? '.unity/skills (project Agent Skill directory)' : '~/.agent-skills (user home Agent Skill directory)',
      );
      warnings.push(
        `AGENT SKILL SIDE EFFECT: Installing Unity Pipeline will also install Unity Agent Skill files into ${skillPathDisclosure}. Requires separate explicit human Agent Skill consent.`,
      );
    } else if (supportsNoSkills) {
      args.push('--no-skills');
      warnings.push('Agent Skill installation is suppressed via `--no-skills`.');
    } else {
      throw new UnityCliSecurityError(
        'UNAPPROVED_AGENT_SKILL_SIDE_EFFECT',
        `This Unity CLI (${diagnostics.cliVersion ?? 'unknown version'}) does not advertise \`--no-skills\`, so \`unity pipeline install\` may install Agent Skill files into ${
          agentSkillScope === 'project_dir'
            ? 'the project Agent Skill directory'
            : 'your user home directory'
        }. Explicitly opt in with \`allowAgentSkillInstall: true\` and grant separate human Agent Skill consent to proceed.`,
      );
    }

    return { args, warnings, affectedFiles, agentSkillScope };
  }

  /**
   * Shared fail-closed Pipeline execution security gate used by BOTH `invokePipelineCommand`
   * and `UnityBuildTestService.recompileScripts`.
   */
  public assertPipelineReadyForExecution(diagnostics: UnityCliDiagnosticsReport): void {
    const pipeline = diagnostics.pipelineStatus;
    if (!pipeline?.installedInProject) {
      throw new UnityCliSecurityError(
        'PIPELINE_NOT_INSTALLED',
        `${UNITY_PIPELINE_PACKAGE_NAME} is not installed in this project.`,
      );
    }
    if (!pipeline.editorVersionEligible) {
      throw new UnityCliSecurityError(
        'UNSUPPORTED_EDITOR_FOR_PIPELINE',
        'Unity Pipeline requires Unity Editor 6.0 (6000.0) or later.',
      );
    }
    if (!isPipelineVersionSafe(pipeline.packageVersion)) {
      throw new UnityCliSecurityError(
        'PIPELINE_VERSION_UNSAFE',
        `Installed ${UNITY_PIPELINE_PACKAGE_NAME} version "${pipeline.packageVersion ?? 'unknown'}" does not meet the minimum localhost-only safe version (${MINIMUM_SAFE_PIPELINE_VERSION}). Upgrade to ${MINIMUM_SAFE_PIPELINE_VERSION}+ before enabling Pipeline automation.`,
      );
    }
    if (!pipeline.connectedInstance) {
      const hasUnverified = pipeline.runningInstances.some((i) => i.securityStatus === 'unverified');
      const hasWrongOwner = pipeline.runningInstances.some((i) => i.securityStatus === 'wrong_owner_blocked');
      const hasBlocked = pipeline.runningInstances.some((i) => i.securityStatus === 'non_localhost_blocked');
      if (hasWrongOwner) {
        throw new UnityCliSecurityError(
          'PIPELINE_WRONG_OWNER_BLOCKED',
          'Refusing to invoke Unity Pipeline command: loopback port is owned by a different OS user or mismatched PID.',
        );
      }
      if (hasBlocked) {
        throw new UnityCliSecurityError(
          'NON_LOCALHOST_PIPELINE_BLOCKED',
          'Refusing to invoke Unity Pipeline command: detected a non-localhost/wildcard Pipeline binding.',
        );
      }
      if (hasUnverified) {
        throw new UnityCliSecurityError(
          'PIPELINE_ENDPOINT_UNVERIFIED',
          'Refusing to invoke Unity Pipeline command: localhost-only socket binding could not be independently verified (UNVERIFIED).',
        );
      }
      throw new UnityCliSecurityError(
        'NO_PIPELINE_EDITOR_CONNECTED',
        'No running Unity Editor instance with an active localhost-verified Pipeline session was detected for this project.',
      );
    }
    if (!pipeline.localhostOnlyVerified || pipeline.connectedInstance.securityStatus !== 'localhost_verified') {
      throw new UnityCliSecurityError(
        'NON_LOCALHOST_PIPELINE_BLOCKED',
        'Refusing to invoke Unity Pipeline command on an unverified or non-localhost endpoint.',
      );
    }
  }

  public async createLocalUnityProject(input: UnityCreateProjectInput): Promise<UnityJobRecord> {
    const diagnostics = await this.getDiagnostics();
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.assertCommandSupported(diagnostics.commandManifest, ['projects', 'project'], 'creating a local Unity project');

    const spec = this.buildCreateProjectCommandSpec(diagnostics, input);
    const { targetDir, args } = spec;

    const verified = this.approvalAuthority.verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: targetDir,
      projectStateFingerprint: '',
      operationKind: 'create_project',
      permissionCategory: getUnityPermissionCategory('create_project'),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.registerJobOwnership(jobId, input.projectId, targetDir);
    let res;
    try {
      res = await this.adapter.runCommand(diagnostics.executablePath, args, {
        jobId,
        timeoutMs: 120_000,
      });
    } finally {
      this.unregisterJobOwnership(jobId);
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'create_project',
      permissionCategory: getUnityPermissionCategory('create_project'),
      title: `Create Local Unity Project (${path.basename(targetDir)})`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: targetDir,
      canRollbackFiles: false,
      rollbackLimitationNotice: 'Creating a new Unity project directory cannot be undone via single-file snapshots; delete the folder manually if unneeded.',
      snapshotId: null,
      compileDiagnostics: [],
      testReport: null,
      sanitizedLog: [res.stdout, res.stderr].filter(Boolean).join('\n').trim(),
      errorMessage: res.exitCode === 0 ? null : res.stderr.trim() || `unity projects create exited with code ${res.exitCode}`,
    };
    this.recordJob(job);
    this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
      jobId,
      approvalId: input.approvalId,
      targetDir,
      noCloudEnforced: args.includes('--no-cloud'),
      approvedBy: verified.approverDisplayName,
      approverMemberId: verified.approverMemberId,
      approverRole: verified.approverRole,
    });
    return job;
  }

  /**
   * Installs a Unity Editor version and optional modules after explicit user approval.
   * Never uninstalls or replaces existing Editors.
   */
  public async installEditorOrModules(
    projectRoot: string,
    input: UnityInstallEditorInput,
  ): Promise<UnityJobRecord> {
    const diagnostics = await this.getDiagnostics();
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.assertCommandSupported(diagnostics.commandManifest, ['install'], 'installing Unity Editors or modules');

    const version = input.version.trim();
    if (!/^[0-9]{4}\.[0-9]+\.[0-9a-zA-Z]+$/.test(version)) {
      throw new UnityCliSecurityError('INVALID_UNITY_VERSION', `Invalid Unity Editor version string "${version}".`);
    }

    const args = ['install', version];
    const cleanModules = (input.modules ?? []).map((m) => m.trim()).filter(Boolean);
    for (const mod of cleanModules) {
      if (!/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(mod)) {
        throw new UnityCliSecurityError('INVALID_MODULE_ID', `Invalid Unity module identifier "${mod}".`);
      }
      args.push('-m', mod);
    }

    const resolvedKind = cleanModules.length > 0 ? 'install_modules' : 'install_editor';
    const verified = this.approvalAuthority.verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: projectRoot,
      projectStateFingerprint: '',
      operationKind: resolvedKind,
      permissionCategory: getUnityPermissionCategory(resolvedKind),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.registerJobOwnership(jobId, input.projectId, projectRoot);
    let res;
    try {
      res = await this.adapter.runCommand(diagnostics.executablePath, args, {
        jobId,
        timeoutMs: 600_000,
      });
    } finally {
      this.unregisterJobOwnership(jobId);
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: resolvedKind,
      permissionCategory: getUnityPermissionCategory(resolvedKind),
      title:
        cleanModules.length > 0
          ? `Install Unity ${version} + modules (${cleanModules.join(', ')})`
          : `Install Unity Editor ${version}`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: null,
      canRollbackFiles: false,
      rollbackLimitationNotice:
        'External Unity Editor and module installations cannot be automatically rolled back by workspace file snapshots. Uninstall manually via Unity Hub if required.',
      snapshotId: null,
      compileDiagnostics: [],
      testReport: null,
      sanitizedLog: [res.stdout, res.stderr].filter(Boolean).join('\n').trim(),
      errorMessage: res.exitCode === 0 ? null : res.stderr.trim() || `unity install exited with code ${res.exitCode}`,
    };
    this.recordJob(job);
    this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
      jobId,
      approvalId: input.approvalId,
      version,
      modules: cleanModules,
      approvedBy: verified.approverDisplayName,
      approverMemberId: verified.approverMemberId,
      approverRole: verified.approverRole,
    });
    return job;
  }

  /**
   * Installs `com.unity.pipeline` into an eligible Unity 6.0+ project ONLY after explicit user
   * approval and a verified pre-change snapshot of `Packages/manifest.json`.
   */
  public async installPipelinePackage(
    projectRoot: string,
    input: UnityInstallPipelineInput,
  ): Promise<UnityJobRecord> {
    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.assertCommandSupported(diagnostics.commandManifest, ['pipeline'], 'installing Unity Pipeline');
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error('Target directory is not an accessible Unity project.');
    }
    const spec = this.buildInstallPipelineCommandSpec(diagnostics, inspection, {
      packageVersion: input.packageVersion,
      allowAgentSkillInstall: input.allowAgentSkillInstall,
    });
    const { args } = spec;

    const verified = this.approvalAuthority.verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: inspection.projectRoot,
      projectStateFingerprint: '',
      operationKind: 'install_pipeline',
      permissionCategory: getUnityPermissionCategory('install_pipeline'),
      executablePath: diagnostics.executablePath,
      args,
      allowAgentSkillInstall: Boolean(input.allowAgentSkillInstall),
    });

    // Capture pre-change recovery snapshot of Packages/manifest.json before modifying project dependencies
    let snapshotId: string | null = null;
    const pipelineTaskId = `unity_pipeline_${crypto.randomUUID().slice(0, 8)}`;
    let createdTask = false;
    const manifestAbsPath = resolvePathInsideProject(inspection.projectRoot, 'Packages/manifest.json');
    if (this.recoveryService && fs.existsSync(manifestAbsPath)) {
      if (this.db) {
        this.db.createTask({
          id: pipelineTaskId,
          projectId: input.projectId,
          title: `Install ${UNITY_PIPELINE_PACKAGE_NAME}`,
          status: 'in_progress',
          createdAt: new Date().toISOString(),
        });
        createdTask = true;
      }
      const snap = this.recoveryService.capturePreChangeSnapshot(
        input.projectId,
        inspection.projectRoot,
        pipelineTaskId,
        'Packages/manifest.json',
        null,
      );
      snapshotId = snap.id;
    }

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.registerJobOwnership(jobId, input.projectId, inspection.projectRoot);
    let res;
    try {
      res = await this.adapter.runCommand(diagnostics.executablePath, args, {
        cwd: inspection.projectRoot,
        jobId,
        timeoutMs: 120_000,
      });
    } catch (err) {
      if (createdTask && this.db) {
        this.db.updateTaskStatus(pipelineTaskId, 'failed', new Date().toISOString());
      }
      throw err;
    } finally {
      this.unregisterJobOwnership(jobId);
    }

    const finalStatus = res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed';
    if (createdTask && this.db) {
      this.db.updateTaskStatus(
        pipelineTaskId,
        finalStatus === 'completed' ? 'completed' : 'failed',
        new Date().toISOString(),
      );
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'install_pipeline',
      permissionCategory: getUnityPermissionCategory('install_pipeline'),
      title: `Install ${UNITY_PIPELINE_PACKAGE_NAME} into project`,
      commandPreview: `unity ${args.join(' ')}`,
      status: finalStatus,
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: manifestAbsPath,
      canRollbackFiles: Boolean(snapshotId),
      rollbackLimitationNotice: snapshotId
        ? 'Packages/manifest.json was snapshotted prior to installation and can be restored from Recovery. Unity Editor will re-resolve packages upon reload.'
        : 'Package manifest snapshot was unavailable; revert Packages/manifest.json via Git if needed.',
      snapshotId,
      compileDiagnostics: [],
      testReport: null,
      sanitizedLog: [res.stdout, res.stderr].filter(Boolean).join('\n').trim(),
      errorMessage: res.exitCode === 0 ? null : res.stderr.trim() || `unity pipeline install exited with code ${res.exitCode}`,
    };
    this.recordJob(job);
    this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
      jobId,
      approvalId: input.approvalId,
      snapshotId,
      approvedBy: verified.approverDisplayName,
      approverMemberId: verified.approverMemberId,
      approverRole: verified.approverRole,
    });
    return job;
  }

  /**
   * Invokes an approved structured Unity Pipeline command against a verified localhost-only
   * running Unity Editor session. Permanently blocks `script eval`.
   */
  public async invokePipelineCommand(
    projectRoot: string,
    input: UnityInvokePipelineInput,
  ): Promise<UnityJobRecord> {
    const group = input.group.trim().toLowerCase();
    const command = input.command.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,40}$/.test(group) || !/^[a-z][a-z0-9_-]{0,40}$/.test(command)) {
      throw new UnityCliSecurityError('INVALID_PIPELINE_COMMAND', 'Pipeline command group and name must be simple alphanumeric identifiers.');
    }

    if (group === 'script' && command === 'eval') {
      throw new UnityCliSecurityError(
        'SCRIPT_EVAL_PERMANENTLY_BLOCKED',
        'Arbitrary C# execution via `unity command script eval` is permanently disabled in GameDev AI Workspace. Use structured Editor commands or explicit C# script files reviewed in Approvals.',
      );
    }

    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.assertCommandSupported(diagnostics.commandManifest, ['command'], 'invoking a Unity Pipeline command');
    this.assertPipelineReadyForExecution(diagnostics);

    const canonicalRoot = canonicalizeProjectRoot(projectRoot);
    const args = [
      'command',
      group,
      command,
      '--project',
      canonicalRoot,
      '--format',
      'json',
      ...buildSortedPipelineArgs(input.args),
    ];

    const verified = this.approvalAuthority.verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: canonicalRoot,
      projectStateFingerprint: '',
      operationKind: 'invoke_pipeline_command',
      permissionCategory: getUnityPermissionCategory('invoke_pipeline_command'),
      executablePath: diagnostics.executablePath,
      args,
      pipelineGroup: group,
      pipelineCommand: command,
      pipelineArgs: input.args ?? null,
    });

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.registerJobOwnership(jobId, input.projectId, canonicalRoot);
    let res;
    try {
      res = await this.adapter.runCommand(diagnostics.executablePath, args, {
        cwd: canonicalRoot,
        jobId,
        timeoutMs: input.timeoutMs ?? 60_000,
      });
    } finally {
      this.unregisterJobOwnership(jobId);
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'invoke_pipeline_command',
      permissionCategory: getUnityPermissionCategory('invoke_pipeline_command'),
      title: `Unity Pipeline: ${group} ${command}`,
      commandPreview: redactUnitySecrets(`unity ${args.join(' ')}`),
      status: res.cancelled ? 'cancelled' : res.timedOut ? 'timed_out' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: null,
      canRollbackFiles: false,
      rollbackLimitationNotice:
        'Live Unity Editor Pipeline operations mutate in-memory Editor scene/asset state; save or commit in Git before running bulk modifications.',
      snapshotId: null,
      compileDiagnostics: [],
      testReport: null,
      sanitizedLog: [res.stdout, res.stderr].filter(Boolean).join('\n').trim(),
      errorMessage: res.exitCode === 0 ? null : res.stderr.trim() || `Pipeline command exited with code ${res.exitCode}`,
    };
    this.recordJob(job);
    this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
      jobId,
      approvalId: input.approvalId,
      group,
      command,
      approvedBy: verified.approverDisplayName,
      approverMemberId: verified.approverMemberId,
      approverRole: verified.approverRole,
    });
    return job;
  }

  /**
   * Builds a structured, inspectable Unity Agent tool proposal so Gemini Agent can propose
   * Unity actions with explicit permission categories, parameters, rollback notes, and warnings
   * without silently executing anything.
   */
  public buildAgentToolProposal(params: {
    projectId: string;
    operationKind: UnityAgentToolProposal['operationKind'];
    title: string;
    rationale: string;
    parameters: Record<string, string | number | boolean | null>;
    affectedFiles?: string[];
  }): UnityAgentToolProposal {
    const permissionCategory = getUnityPermissionCategory(params.operationKind);
    const requiresApproval = permissionCategory !== 'read_only';
    const warnings: string[] = [];
    let rollbackCapability: UnityAgentToolProposal['rollbackCapability'] = 'read_only';
    let rollbackNotice = 'Read-only diagnostic check; makes no changes to files or external tools.';
    let mutatesProjectFiles = false;

    if (params.operationKind === 'install_pipeline') {
      mutatesProjectFiles = true;
      rollbackCapability = 'file_snapshot';
      rollbackNotice = 'Pre-change snapshot of Packages/manifest.json will be captured before installation.';
      warnings.push('Modifies Packages/manifest.json and triggers Unity domain reload/recompilation.');
      warnings.push('Requires Unity Editor 6.0 (6000.0) or later and localhost-only Pipeline binding.');
    } else if (params.operationKind === 'pipeline_script_eval') {
      mutatesProjectFiles = true;
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Arbitrary C# evaluation runs inside the Editor process with your user privileges and cannot be automatically rolled back.';
      warnings.push('PERMANENTLY DISABLED: Arbitrary C# code execution (`unity command script eval`) is permanently blocked by workspace security policy and cannot be approved.');
    } else if (params.operationKind === 'install_editor' || params.operationKind === 'install_modules') {
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Installing Unity Editors or modules modifies system directories outside the project and cannot be undone by workspace snapshots.';
      warnings.push('Downloads large platform binaries and modifies local Unity installation directories.');
    } else if (params.operationKind === 'build_player') {
      mutatesProjectFiles = false;
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Build artifacts are written to the chosen output directory; overwriting existing output requires explicit confirmation.';
    } else if (params.operationKind === 'run_tests') {
      rollbackCapability = 'read_only';
      rollbackNotice = 'Executes Unity Test Runner and captures NUnit results without modifying source scripts.';
    } else if (params.operationKind === 'open_project') {
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Launches the local Unity Editor desktop application for this project.';
    } else if (params.operationKind === 'create_project') {
      mutatesProjectFiles = true;
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Creates a local-only Unity project (`--no-cloud`); Unity Cloud is never enabled automatically.';
    } else if (params.operationKind === 'invoke_pipeline_command') {
      mutatesProjectFiles = true;
      rollbackCapability = 'external_no_auto_rollback';
      rollbackNotice = 'Invokes a structured command against the connected local Unity Editor over localhost (127.0.0.1).';
    }

    const paramPreview = Object.entries(params.parameters)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `--${k} ${String(v)}`)
      .join(' ');

    return {
      id: `unity_prop_${crypto.randomUUID().slice(0, 10)}`,
      projectId: params.projectId,
      operationKind: params.operationKind,
      permissionCategory,
      title: params.title,
      rationale: params.rationale,
      parameters: params.parameters,
      commandPreview: redactUnitySecrets(`unity ${params.operationKind.replace(/_/g, ' ')} ${paramPreview}`.trim()),
      requiresApproval,
      mutatesProjectFiles,
      affectedFiles: params.affectedFiles ?? [],
      rollbackCapability,
      rollbackNotice,
      warnings,
    };
  }

  private async discoverManifestWithSubcommandHelp(
    exe: string,
    cliVersion: string | null,
  ): Promise<UnityCommandManifest> {
    const cacheKey = `${exe}|${cliVersion ?? 'unknown'}`;
    const cached = this.manifestCache.get(cacheKey);
    if (cached) return cached;

    const helpRes = await this.adapter.runCommand(exe, ['--help'], { timeoutMs: 10_000 });
    const manifest = parseUnityHelpOutput(helpRes.stdout || helpRes.stderr, cliVersion);

    const hasCmd = (names: string[]) => manifest.commands.find((c) => names.includes(c.name));
    const probes: Array<{ targetCmd: string; args: string[] }> = [];

    const projectsCmd = hasCmd(['projects', 'project']);
    if (projectsCmd) probes.push({ targetCmd: projectsCmd.name, args: [projectsCmd.name, 'create', '--help'] });
    const pipelineCmd = hasCmd(['pipeline']);
    if (pipelineCmd) probes.push({ targetCmd: pipelineCmd.name, args: ['pipeline', 'install', '--help'] });
    const buildCmd = hasCmd(['build']);
    if (buildCmd) probes.push({ targetCmd: buildCmd.name, args: ['build', '--help'] });
    const testCmd = hasCmd(['test', 'tests']);
    if (testCmd) probes.push({ targetCmd: testCmd.name, args: [testCmd.name, '--help'] });
    const commandCmd = hasCmd(['command']);
    if (commandCmd) probes.push({ targetCmd: commandCmd.name, args: ['command', '--help'] });
    const editorsCmd = hasCmd(['editors', 'editor']);
    if (editorsCmd) probes.push({ targetCmd: editorsCmd.name, args: [editorsCmd.name, '--help'] });

    let supportsNoCloudFlag = manifest.supportsNoCloudFlag;
    let supportsBareFlag = manifest.supportsBareFlag;
    let supportsNoSkillsFlag = manifest.supportsNoSkillsFlag;
    const probedNames: string[] = [];

    for (const probe of probes) {
      try {
        const subRes = await this.adapter.runCommand(exe, probe.args, { timeoutMs: 6_000 });
        const subText = `${subRes.stdout}\n${subRes.stderr}`;
        probedNames.push(probe.args.slice(0, -1).join(' '));
        if (subRes.exitCode === 0 && subText.trim()) {
          if (probe.targetCmd === 'projects' || probe.targetCmd === 'project') {
            if (/--no-cloud\b/i.test(subText)) supportsNoCloudFlag = true;
            if (/--bare\b/i.test(subText)) supportsBareFlag = true;
          }
          if (probe.targetCmd === 'pipeline') {
            if (/--no-skills?\b|--skip-skills?\b/i.test(subText)) supportsNoSkillsFlag = true;
          }
          const cmdObj = manifest.commands.find((c) => c.name === probe.targetCmd);
          if (cmdObj) {
            const children = extractSubcommandNamesFromHelp(subText);
            if (children.length > 0) {
              cmdObj.subcommands = Array.from(new Set([...cmdObj.subcommands, ...children]));
            }
          }
        }
      } catch {
        // Non-fatal: some experimental CLI releases may not expose help for every subcommand
      }
    }

    const enriched: UnityCommandManifest = {
      ...manifest,
      supportsNoCloudFlag,
      supportsBareFlag,
      supportsNoSkillsFlag,
      subcommandHelpProbed: probedNames,
    };
    this.manifestCache.set(cacheKey, enriched);
    return enriched;
  }

  private async discoverEditors(
    exe: string,
    manifest: UnityCommandManifest,
  ): Promise<{
    installedEditors: UnityInstalledEditor[];
    availableReleases: UnityAvailableRelease[];
    editorWarnings: string[];
  }> {
    const warnings: string[] = [];
    const installedEditors: UnityInstalledEditor[] = [];
    const availableReleases: UnityAvailableRelease[] = [];

    const editorCmd = manifest.commands.some((c) => c.name === 'editors') ? 'editors' : 'editor';
    let res = await this.adapter.runCommand(exe, [editorCmd, 'list', '--format', 'json'], { timeoutMs: 12_000 });
    if (res.exitCode !== 0) {
      // Fallback 1: modern `unity editors --format json` (in case `list` subcommand is deprecated/omitted)
      const jsonFallback = await this.adapter.runCommand(exe, [editorCmd, '--format', 'json'], { timeoutMs: 12_000 });
      if (jsonFallback.exitCode === 0) {
        res = jsonFallback;
      } else {
        // Fallback 2: plain `unity editors` text output
        const fallback = await this.adapter.runCommand(exe, [editorCmd], { timeoutMs: 12_000 });
        if (fallback.exitCode === 0) {
          this.parseEditorsFromText(fallback.stdout, installedEditors);
        } else {
          warnings.push('Could not list installed Unity Editors from `unity editors`; check CLI version compatibility.');
        }
        return { installedEditors, availableReleases, editorWarnings: warnings };
      }
    }

    const parsed = tryParseJson<unknown>(res.stdout);
    if (!parsed) {
      this.parseEditorsFromText(res.stdout, installedEditors);
      return { installedEditors, availableReleases, editorWarnings: warnings };
    }

    const rawEditors = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null
        ? ((parsed as { installed?: unknown[]; editors?: unknown[] }).installed ??
            (parsed as { editors?: unknown[] }).editors ??
            [])
        : [];

    for (const item of rawEditors) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const version = String(rec.version ?? rec.editorVersion ?? '').trim();
      const installPath = String(rec.path ?? rec.installPath ?? rec.location ?? '').trim();
      if (!version) continue;
      installedEditors.push({
        version,
        installPath,
        source: 'unity_cli',
        modules: Array.isArray(rec.modules) ? rec.modules.map((m) => String(m)) : [],
        isDefault: Boolean(rec.isDefault ?? rec.default),
        supportsPipeline: isUnity6OrLater(version),
      });
    }

    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { releases?: unknown[] }).releases)) {
      const installedSet = new Set(installedEditors.map((e) => e.version));
      for (const rel of (parsed as { releases: unknown[] }).releases) {
        if (!rel || typeof rel !== 'object') continue;
        const r = rel as Record<string, unknown>;
        const version = String(r.version ?? '').trim();
        if (!version) continue;
        const rawType = String(r.type ?? r.releaseType ?? 'unknown').toLowerCase();
        const releaseType: UnityAvailableRelease['releaseType'] =
          rawType === 'lts' || rawType === 'tech' || rawType === 'beta' || rawType === 'alpha'
            ? rawType
            : 'unknown';
        availableReleases.push({
          version,
          releaseType,
          installed: installedSet.has(version),
          supportsPipeline: isUnity6OrLater(version),
        });
      }
    }

    return { installedEditors, availableReleases, editorWarnings: warnings };
  }

  private parseEditorsFromText(stdout: string, target: UnityInstalledEditor[]): void {
    const lines = stdout.split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/\b((?:20\d{2}|6\d{3})\.\d+\.\d+[a-z]\d+)\b(.*)$/i);
      if (!match) continue;
      const version = match[1].trim();
      const remainder = match[2].trim();
      if (target.some((e) => e.version === version)) continue;
      target.push({
        version,
        installPath: remainder.replace(/^[-–|:\s]+/, '').trim(),
        source: 'unity_cli',
        modules: [],
        isDefault: /\(default\)|\*/i.test(line),
        supportsPipeline: isUnity6OrLater(version),
      });
    }
  }

  private async inspectAuthAndLicense(
    exe: string,
    manifest: UnityCommandManifest,
  ): Promise<UnityAuthSummary> {
    let status: UnityAuthSummary['status'] = 'unknown';
    let summary = 'Authentication status not reported by this Unity CLI version.';
    let licenseStatus: UnityAuthSummary['licenseStatus'] = 'unknown';
    let licenseSummary = 'License status not reported by this Unity CLI version.';

    if (manifest.commands.some((c) => c.name === 'auth')) {
      const authRes = await this.adapter.runCommand(exe, ['auth', 'status', '--format', 'json'], { timeoutMs: 8_000 });
      const parsed = tryParseJson<Record<string, unknown>>(authRes.stdout);
      if (parsed) {
        if (parsed.authenticated === true || parsed.loggedIn === true || parsed.status === 'authenticated') {
          status = 'authenticated';
          summary = 'Signed in to Unity CLI (credentials redacted).';
        } else if (parsed.authenticated === false || parsed.loggedIn === false) {
          status = 'not_authenticated';
          summary = 'Not signed in to Unity CLI. Sign in via your terminal if Unity services or builds require it.';
        }
      } else if (authRes.exitCode === 0 && /authenticated|logged in/i.test(authRes.stdout)) {
        status = 'authenticated';
        summary = 'Signed in to Unity CLI (credentials redacted).';
      } else if (/not (logged in|authenticated)/i.test(authRes.stdout + authRes.stderr)) {
        status = 'not_authenticated';
        summary = 'Not signed in to Unity CLI.';
      }
    }

    const licCmd = manifest.commands.find((c) => c.name === 'license' || c.name === 'licenses')?.name;
    if (licCmd) {
      const licRes = await this.adapter.runCommand(exe, [licCmd, 'status', '--format', 'json'], { timeoutMs: 8_000 });
      const parsed = tryParseJson<Record<string, unknown>>(licRes.stdout);
      if (parsed) {
        if (parsed.active === true || parsed.valid === true || parsed.status === 'active') {
          licenseStatus = 'active';
          licenseSummary = `Active Unity license detected${parsed.type ? ` (${String(parsed.type)})` : ''} (serials redacted).`;
        } else if (parsed.active === false || parsed.valid === false) {
          licenseStatus = 'missing';
          licenseSummary = 'No active Unity license detected.';
        }
      } else if (licRes.exitCode === 0 && /active|valid|personal|pro|enterprise/i.test(licRes.stdout)) {
        licenseStatus = 'active';
        licenseSummary = 'Active Unity license detected (serials redacted).';
      } else if (/no license|missing|unlicensed/i.test(licRes.stdout + licRes.stderr)) {
        licenseStatus = 'missing';
        licenseSummary = 'No active Unity license detected.';
      }
    }

    return { status, summary, licenseStatus, licenseSummary };
  }

  private async inspectPipelineStatus(
    exe: string,
    manifest: UnityCommandManifest,
    projectInspection: NonNullable<UnityCliDiagnosticsReport['projectInspection']>,
  ): Promise<UnityPipelineStatus> {
    const issues: string[] = [];
    const securityNotice =
      `Unity Pipeline commands run with your local user permissions. GameDev AI Workspace enforces Unity 6.0+, ${UNITY_PIPELINE_PACKAGE_NAME} ${MINIMUM_SAFE_PIPELINE_VERSION}+, independent OS localhost-only (127.0.0.1) socket verification, never exposes Pipeline tokens to the UI, permanently disables \`script eval\`, and never enables Pipeline in production Player builds.`;

    if (!projectInspection.isUnityProject) {
      return this.buildUnavailablePipelineStatus(projectInspection, ['Active project is not a Unity project.']);
    }

    if (!projectInspection.supportsPipelineByEditorVersion) {
      issues.push(
        `Unity Pipeline requires Unity Editor 6.0 (6000.0) or later (project specifies ${projectInspection.requiredUnityVersion ?? 'unknown'}).`,
      );
    }

    const packageVersionSafe = isPipelineVersionSafe(projectInspection.pipelinePackageVersion);
    if (!projectInspection.pipelinePackageInstalled) {
      issues.push(
        `${UNITY_PIPELINE_PACKAGE_NAME} is not installed in Packages/manifest.json. Installation is optional and requires explicit approval.`,
      );
    } else if (!packageVersionSafe) {
      issues.push(
        `SECURITY BLOCK: Installed ${UNITY_PIPELINE_PACKAGE_NAME} version "${projectInspection.pipelinePackageVersion ?? 'unknown'}" is below the localhost-only minimum (${MINIMUM_SAFE_PIPELINE_VERSION}) or is not a valid semver. Earlier versions may listen on all network interfaces; Pipeline execution is disabled until upgraded to ${MINIMUM_SAFE_PIPELINE_VERSION}+.`,
      );
    }

    const runningInstances: UnityRunningEditorInstance[] = [];
    let availableCommands: UnityPipelineCommandSchema[] = [];

    if (manifest.supportsPipelineSubcommand) {
      const statusRes = await this.adapter.runCommand(
        exe,
        ['pipeline', 'status', '--project', projectInspection.projectRoot, '--format', 'json'],
        { timeoutMs: 8_000 },
      );
      const parsed = tryParseJson<Record<string, unknown>>(statusRes.stdout);
      const rawInstances = parsed
        ? Array.isArray(parsed.instances)
          ? parsed.instances
          : parsed.connected || parsed.instance
            ? [parsed.instance ?? parsed]
            : []
        : [];

      for (const raw of rawInstances) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const bindAddress = typeof r.endpoint === 'string'
          ? r.endpoint
          : typeof r.bindAddress === 'string'
            ? r.bindAddress
            : typeof r.url === 'string'
              ? r.url
              : null;
        const pid = typeof r.pid === 'number' ? r.pid : null;
        const verification = await this.pipelineEndpointVerifier({ endpoint: bindAddress, pid });
        const securityStatus = verification.status;

        if (securityStatus === 'non_localhost_blocked' || securityStatus === 'wrong_owner_blocked') {
          issues.push(verification.reason);
        } else if (securityStatus === 'unverified') {
          issues.push(verification.reason);
        }

        const isVerifiedLocal = securityStatus === 'localhost_verified' && packageVersionSafe;
        runningInstances.push({
          instanceId: String(r.id ?? r.instanceId ?? `editor_${runningInstances.length + 1}`),
          projectPath: String(r.projectPath ?? projectInspection.projectRoot),
          editorVersion: typeof r.editorVersion === 'string' ? r.editorVersion : projectInspection.requiredUnityVersion,
          pid,
          pipelineConnected: Boolean(r.connected ?? r.pipelineConnected ?? true) && isVerifiedLocal,
          bindAddress: securityStatus === 'localhost_verified' ? bindAddress : null,
          securityStatus,
        });
      }

      // Discover official Pipeline commands dynamically ONLY if a verified localhost Editor session & safe >= 0.8.0 package are confirmed
      const verifiedConnected = runningInstances.find(
        (i) => i.pipelineConnected && i.securityStatus === 'localhost_verified',
      );
      if (verifiedConnected && projectInspection.pipelinePackageInstalled && packageVersionSafe) {
        const cmdListRes = await this.adapter.runCommand(
          exe,
          ['command', '--list', '--project', projectInspection.projectRoot, '--format', 'json'],
          { timeoutMs: 8_000 },
        );
        const parsedCmds = tryParseJson<unknown>(cmdListRes.stdout);
        const rawCmds = Array.isArray(parsedCmds)
          ? parsedCmds
          : parsedCmds && typeof parsedCmds === 'object' && Array.isArray((parsedCmds as { commands?: unknown[] }).commands)
            ? (parsedCmds as { commands: unknown[] }).commands
            : [];

        availableCommands = rawCmds
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => {
            const group = String(c.group ?? 'editor').toLowerCase();
            const name = String(c.name ?? 'unknown').toLowerCase();
            const isCodeExecution = group === 'script' && name === 'eval';
            return {
              group,
              name,
              fullCommand: `unity command ${group} ${name}`,
              description: isCodeExecution
                ? 'PERMANENTLY DISABLED in GameDev AI Workspace for security.'
                : String(c.description ?? ''),
              isCodeExecution,
              mutatesProject: Boolean(c.mutatesProject ?? (group !== 'info' && name !== 'list' && name !== 'inspect')),
              parameters: Array.isArray(c.parameters)
                ? c.parameters
                    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
                    .map((p) => ({
                      name: String(p.name ?? 'param'),
                      type: String(p.type ?? 'string'),
                      required: Boolean(p.required),
                      description: String(p.description ?? ''),
                    }))
                : [],
            };
          });
      }
    } else {
      issues.push('Installed Unity CLI help did not report `pipeline` / `command` subcommands.');
    }

    const connectedInstance =
      packageVersionSafe
        ? runningInstances.find((i) => i.pipelineConnected && i.securityStatus === 'localhost_verified') ?? null
        : null;

    const localhostOnlyVerified = Boolean(
      packageVersionSafe &&
        runningInstances.length > 0 &&
        connectedInstance !== null &&
        runningInstances.every((i) => i.securityStatus === 'localhost_verified'),
    );

    const endpointVerificationMode: UnityPipelineStatus['endpointVerificationMode'] =
      runningInstances.some(
        (i) => i.securityStatus === 'non_localhost_blocked' || i.securityStatus === 'wrong_owner_blocked',
      )
        ? 'blocked'
        : localhostOnlyVerified
          ? 'os_verified'
          : 'unverified';

    return {
      available: Boolean(
        projectInspection.supportsPipelineByEditorVersion &&
          projectInspection.pipelinePackageInstalled &&
          packageVersionSafe &&
          localhostOnlyVerified &&
          connectedInstance,
      ),
      installedInProject: projectInspection.pipelinePackageInstalled,
      packageName: UNITY_PIPELINE_PACKAGE_NAME,
      packageVersion: projectInspection.pipelinePackageVersion,
      requiredPackageMinimum: MINIMUM_SAFE_PIPELINE_VERSION,
      packageVersionSafe,
      editorVersionEligible: projectInspection.supportsPipelineByEditorVersion,
      requiredEditorMinimum: '6000.0 (Unity 6.0+)',
      runningInstances,
      connectedInstance,
      localhostOnlyVerified,
      endpointVerificationMode,
      scriptEvalEnabled: false,
      securityNotice,
      availableCommands,
      issues,
    };
  }

  private buildUnavailablePipelineStatus(
    projectInspection: NonNullable<UnityCliDiagnosticsReport['projectInspection']>,
    issues: string[],
  ): UnityPipelineStatus {
    return {
      available: false,
      installedInProject: projectInspection.pipelinePackageInstalled,
      packageName: UNITY_PIPELINE_PACKAGE_NAME,
      packageVersion: projectInspection.pipelinePackageVersion,
      requiredPackageMinimum: MINIMUM_SAFE_PIPELINE_VERSION,
      packageVersionSafe: isPipelineVersionSafe(projectInspection.pipelinePackageVersion),
      editorVersionEligible: projectInspection.supportsPipelineByEditorVersion,
      requiredEditorMinimum: '6000.0 (Unity 6.0+)',
      runningInstances: [],
      connectedInstance: null,
      localhostOnlyVerified: false,
      endpointVerificationMode: 'unverified',
      scriptEvalEnabled: false,
      securityNotice:
        `Unity Pipeline is optional, requires Unity 6.0+ (\`6000.0+\`) and ${UNITY_PIPELINE_PACKAGE_NAME} ${MINIMUM_SAFE_PIPELINE_VERSION}+, requires independent localhost (127.0.0.1) socket verification, and permanently disables \`script eval\`.`,
      availableCommands: [],
      issues,
    };
  }

  private logAudit(
    projectId: string,
    _eventType: string,
    summary: string,
    result: 'success' | 'failed' | 'info',
    payload: Record<string, unknown>,
  ): void {
    try {
      if (this.recoveryService) {
        this.recoveryService.logActivity({
          projectId,
          taskId: null,
          eventType: result === 'failed' ? 'error' : 'tool_call',
          actor: 'user',
          summary,
          result: result === 'failed' ? 'error' : result,
          details: JSON.stringify(payload),
        });
      } else if (this.db) {
        this.db.insertActivityLog({
          id: `act_${crypto.randomUUID().slice(0, 12)}`,
          taskId: null,
          projectId,
          eventType: result === 'failed' ? 'error' : 'tool_call',
          actor: 'user',
          summary,
          result: result === 'failed' ? 'error' : result,
          details: JSON.stringify(payload),
          timestamp: new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal if project is not registered in SQLite (e.g. unit test without project row)
    }
  }
}
