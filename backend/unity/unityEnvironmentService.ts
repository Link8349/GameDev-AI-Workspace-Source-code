import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  UnityAgentToolProposal,
  UnityAuthSummary,
  UnityAvailableRelease,
  UnityCliDiagnosticsReport,
  UnityCommandManifest,
  UnityCreateProjectInput,
  UnityInstallEditorInput,
  UnityInstallPipelineInput,
  UnityInstalledEditor,
  UnityInvokePipelineInput,
  UnityJobRecord,
  UnityModuleDescriptor,
  UnityOpenProjectInput,
  UnityPipelineCommandSchema,
  UnityPipelineStatus,
  UnityRunningEditorInstance,
} from '../../shared/unityTypes';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { RecoveryService } from '../history/recoveryService';
import { UnityCliAdapter, UnityCliSecurityError } from './unityCliAdapter';
import {
  getUnityPermissionCategory,
  isLocalhostPipelineAddress,
  isUnity6OrLater,
  parseUnityHelpOutput,
  redactUnitySecrets,
  UNITY_CLI_EXPERIMENTAL_NOTICE,
  UNITY_CLI_INSTALL_GUIDANCE,
} from './unityCommandRegistry';
import {
  inspectUnityProjectOnDisk,
  resolvePathInsideProject,
  UNITY_PIPELINE_PACKAGE_NAME,
} from './unityProjectDetector';

export interface UnityEnvironmentServiceOptions {
  adapter: UnityCliAdapter;
  db?: WorkspaceDatabase;
  recoveryService?: RecoveryService;
  runtime?: 'electron-desktop' | 'browser-preview';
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

function assertHumanApproval(
  approvalGranted: boolean,
  approvedBy: string | null | undefined,
  actionName: string,
): string {
  if (!approvalGranted) {
    throw new UnityCliSecurityError(
      'APPROVAL_REQUIRED',
      `Explicit user approval is required before executing "${actionName}".`,
    );
  }
  const actor = approvedBy?.trim() || '';
  if (!actor || /^agent\b|^gemini\b|^ai\b/i.test(actor)) {
    throw new UnityCliSecurityError(
      'HUMAN_APPROVAL_REQUIRED',
      `An explicit human approver is required for "${actionName}". Agents cannot self-approve operations.`,
    );
  }
  return actor;
}

export class UnityEnvironmentService {
  private readonly adapter: UnityCliAdapter;
  private readonly db?: WorkspaceDatabase;
  private readonly recoveryService?: RecoveryService;
  private readonly runtime: 'electron-desktop' | 'browser-preview';
  private cachedManifest: UnityCommandManifest | null = null;
  private readonly jobRecords: UnityJobRecord[] = [];

  constructor(options: UnityEnvironmentServiceOptions) {
    this.adapter = options.adapter;
    this.db = options.db;
    this.recoveryService = options.recoveryService;
    this.runtime = options.runtime ?? 'electron-desktop';
  }

  public getAdapter(): UnityCliAdapter {
    return this.adapter;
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

    // 2. Dynamic --help capability discovery
    const helpRes = await this.adapter.runCommand(exe, ['--help'], { timeoutMs: 10_000 });
    const manifest = parseUnityHelpOutput(helpRes.stdout || helpRes.stderr, cliVersion);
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
    const approver = assertHumanApproval(input.approvalGranted, input.approvedBy, 'Open Unity Project');
    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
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

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    const res = await this.adapter.runCommand(diagnostics.executablePath, args, {
      cwd: inspection.projectRoot,
      jobId,
      timeoutMs: 30_000,
    });

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'open_project',
      permissionCategory: getUnityPermissionCategory('open_project'),
      title: `Open Unity Project (${input.editorVersion || inspection.requiredUnityVersion || 'default'})`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: approver,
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
      commandPreview: job.commandPreview,
      approvedBy: approver,
    });
    return job;
  }

  /**
   * Creates a new local Unity project via `unity project create` / `unity projects create`.
   * Enforces local-only default (`--no-cloud` when supported) and blocks Unity Cloud unless explicitly authorized.
   */
  public async createLocalUnityProject(input: UnityCreateProjectInput): Promise<UnityJobRecord> {
    const approver = assertHumanApproval(input.approvalGranted, input.approvedBy, 'Create Unity Project');
    if (input.allowUnityCloud === true) {
      throw new UnityCliSecurityError(
        'CLOUD_POLICY_GUARD',
        'Unity Cloud project linking is disabled by default. Create projects locally first and configure cloud linkage explicitly inside Unity if needed.',
      );
    }

    const diagnostics = await this.getDiagnostics();
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }

    const targetDir = path.resolve(input.targetPath);
    const args = ['projects', 'create', targetDir];
    if (input.template?.trim()) {
      args.push('--template', input.template.trim());
    }
    if (input.editorVersion?.trim()) {
      args.push('--version', input.editorVersion.trim());
    }
    // Always enforce local-only project creation when supported by the installed CLI
    if (diagnostics.commandManifest?.supportsNoCloudFlag ?? true) {
      args.push('--no-cloud');
    }

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    const res = await this.adapter.runCommand(diagnostics.executablePath, args, {
      jobId,
      timeoutMs: 120_000,
    });

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId || 'global',
      kind: 'create_project',
      permissionCategory: getUnityPermissionCategory('create_project'),
      title: `Create Local Unity Project (${path.basename(targetDir)})`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: approver,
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
    if (input.projectId) {
      this.logAudit(input.projectId, 'unity_operation', job.title, job.status === 'completed' ? 'success' : 'failed', {
        jobId,
        targetDir,
        noCloudEnforced: args.includes('--no-cloud'),
        approvedBy: approver,
      });
    }
    return job;
  }

  /**
   * Installs a Unity Editor version and optional modules after explicit user approval.
   * Never uninstalls or replaces existing Editors.
   */
  public async installEditorOrModules(input: UnityInstallEditorInput): Promise<UnityJobRecord> {
    const approver = assertHumanApproval(input.approvalGranted, input.approvedBy, 'Install Unity Editor / Modules');
    const diagnostics = await this.getDiagnostics();
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }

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

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    const res = await this.adapter.runCommand(diagnostics.executablePath, args, {
      jobId,
      timeoutMs: 600_000,
    });

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: cleanModules.length > 0 ? 'install_modules' : 'install_editor',
      permissionCategory: getUnityPermissionCategory(cleanModules.length > 0 ? 'install_modules' : 'install_editor'),
      title:
        cleanModules.length > 0
          ? `Install Unity ${version} + modules (${cleanModules.join(', ')})`
          : `Install Unity Editor ${version}`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: approver,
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
      version,
      modules: cleanModules,
      approvedBy: approver,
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
    const approver = assertHumanApproval(input.approvalGranted, input.approvedBy, 'Install Unity Pipeline Package');
    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error('Target directory is not an accessible Unity project.');
    }
    if (!inspection.supportsPipelineByEditorVersion) {
      throw new UnityCliSecurityError(
        'UNSUPPORTED_EDITOR_FOR_PIPELINE',
        `Unity Pipeline requires Unity Editor 6.0 (6000.0) or later. This project specifies ${inspection.requiredUnityVersion ?? 'an unknown version'}.`,
      );
    }

    // Capture pre-change recovery snapshot of Packages/manifest.json before modifying project dependencies
    let snapshotId: string | null = null;
    const pipelineTaskId = `unity_pipeline_${crypto.randomUUID().slice(0, 8)}`;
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

    const args = ['pipeline', 'install', '--project', inspection.projectRoot];
    if (input.packageVersion?.trim()) {
      if (!/^[0-9]+\.[0-9]+\.[0-9a-zA-Z.-]+$/.test(input.packageVersion.trim())) {
        throw new UnityCliSecurityError('INVALID_PACKAGE_VERSION', 'Invalid Unity Pipeline package version.');
      }
      args.push('--version', input.packageVersion.trim());
    }

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    const res = await this.adapter.runCommand(diagnostics.executablePath, args, {
      cwd: inspection.projectRoot,
      jobId,
      timeoutMs: 120_000,
    });

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'install_pipeline',
      permissionCategory: getUnityPermissionCategory('install_pipeline'),
      title: `Install ${UNITY_PIPELINE_PACKAGE_NAME} into project`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: approver,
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
      snapshotId,
      approvedBy: approver,
    });
    return job;
  }

  /**
   * Invokes an approved structured Unity Pipeline command against a verified localhost-only
   * running Unity Editor session. Blocks `script eval` by default unless explicitly opted-in
   * AND explicitly approved as code execution.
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

    const isScriptEval = group === 'script' && command === 'eval';
    if (isScriptEval && !input.explicitCodeExecutionApproved) {
      throw new UnityCliSecurityError(
        'SCRIPT_EVAL_BLOCKED',
        'Arbitrary C# execution via `unity command script eval` is disabled by default. Use structured Editor commands, or explicitly approve code execution.',
      );
    }

    const approver = assertHumanApproval(
      input.approvalGranted,
      input.approvedBy,
      isScriptEval ? 'Unity Pipeline C# Script Eval (Code Execution)' : `Unity Pipeline Command (${group} ${command})`,
    );

    const diagnostics = await this.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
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
    if (!pipeline.connectedInstance) {
      throw new UnityCliSecurityError(
        'NO_PIPELINE_EDITOR_CONNECTED',
        'No running Unity Editor instance with an active localhost-verified Pipeline session was detected for this project.',
      );
    }
    if (!pipeline.localhostOnlyVerified || pipeline.connectedInstance.securityStatus === 'non_localhost_blocked') {
      throw new UnityCliSecurityError(
        'NON_LOCALHOST_PIPELINE_BLOCKED',
        'Refusing to invoke Unity Pipeline command on a non-localhost endpoint.',
      );
    }

    const args = ['command', group, command, '--project', path.resolve(projectRoot), '--format', 'json'];
    if (input.args) {
      for (const [k, v] of Object.entries(input.args)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,48}$/.test(k)) {
          throw new UnityCliSecurityError('INVALID_PIPELINE_ARG', `Invalid parameter name "${k}".`);
        }
        args.push(`--${k}`, String(v));
      }
    }

    const jobId = `unity_job_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    const res = await this.adapter.runCommand(diagnostics.executablePath, args, {
      cwd: path.resolve(projectRoot),
      jobId,
      timeoutMs: input.timeoutMs ?? 60_000,
    });

    const kind = isScriptEval ? 'pipeline_script_eval' : 'invoke_pipeline_command';
    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind,
      permissionCategory: getUnityPermissionCategory(kind),
      title: isScriptEval
        ? 'Unity Pipeline Code Execution: script eval'
        : `Unity Pipeline: ${group} ${command}`,
      commandPreview: redactUnitySecrets(`unity ${args.join(' ')}`),
      status: res.cancelled ? 'cancelled' : res.timedOut ? 'timed_out' : res.exitCode === 0 ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: approver,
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
      group,
      command,
      isScriptEval,
      approvedBy: approver,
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
      warnings.push('HIGH PRIVILEGE: Arbitrary C# code execution (`unity command script eval`) is blocked by default and requires explicit code-execution approval.');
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
    const res = await this.adapter.runCommand(exe, [editorCmd, 'list', '--format', 'json'], { timeoutMs: 12_000 });
    if (res.exitCode !== 0) {
      // Fallback: plain `unity editors`
      const fallback = await this.adapter.runCommand(exe, [editorCmd], { timeoutMs: 12_000 });
      if (fallback.exitCode === 0) {
        this.parseEditorsFromText(fallback.stdout, installedEditors);
      } else {
        warnings.push('Could not list installed Unity Editors from `unity editors`; check CLI version compatibility.');
      }
      return { installedEditors, availableReleases, editorWarnings: warnings };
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
      'Unity Pipeline commands run with your local user permissions. GameDev AI Workspace enforces localhost-only (127.0.0.1) verification, never exposes Pipeline tokens to the UI, blocks `script eval` by default, and never enables Pipeline in production Player builds.';

    if (!projectInspection.isUnityProject) {
      return this.buildUnavailablePipelineStatus(projectInspection, ['Active project is not a Unity project.']);
    }

    if (!projectInspection.supportsPipelineByEditorVersion) {
      issues.push(
        `Unity Pipeline requires Unity Editor 6.0 (6000.0) or later (project specifies ${projectInspection.requiredUnityVersion ?? 'unknown'}).`,
      );
    }

    if (!projectInspection.pipelinePackageInstalled) {
      issues.push(
        `${UNITY_PIPELINE_PACKAGE_NAME} is not installed in Packages/manifest.json. Installation is optional and requires explicit approval.`,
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
        const localhostOk = bindAddress ? isLocalhostPipelineAddress(bindAddress) : false;
        const securityStatus: UnityRunningEditorInstance['securityStatus'] = !bindAddress
          ? 'unverified'
          : localhostOk
            ? 'localhost_verified'
            : 'non_localhost_blocked';

        if (securityStatus === 'non_localhost_blocked') {
          issues.push(`Blocked non-localhost Pipeline endpoint "${bindAddress}". Only 127.0.0.1 / localhost endpoints are permitted.`);
        }

        runningInstances.push({
          instanceId: String(r.id ?? r.instanceId ?? `editor_${runningInstances.length + 1}`),
          projectPath: String(r.projectPath ?? projectInspection.projectRoot),
          editorVersion: typeof r.editorVersion === 'string' ? r.editorVersion : projectInspection.requiredUnityVersion,
          pid: typeof r.pid === 'number' ? r.pid : null,
          pipelineConnected: Boolean(r.connected ?? r.pipelineConnected ?? localhostOk) && securityStatus === 'localhost_verified',
          bindAddress: localhostOk ? bindAddress : null,
          securityStatus,
        });
      }

      // Discover official Pipeline commands dynamically if a verified localhost Editor session is connected
      const verifiedConnected = runningInstances.find((i) => i.pipelineConnected && i.securityStatus === 'localhost_verified');
      if (verifiedConnected && projectInspection.pipelinePackageInstalled) {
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
              description: String(c.description ?? ''),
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
      runningInstances.find((i) => i.pipelineConnected && i.securityStatus === 'localhost_verified') ?? null;

    return {
      available: Boolean(
        projectInspection.supportsPipelineByEditorVersion &&
          projectInspection.pipelinePackageInstalled &&
          connectedInstance,
      ),
      installedInProject: projectInspection.pipelinePackageInstalled,
      packageName: UNITY_PIPELINE_PACKAGE_NAME,
      packageVersion: projectInspection.pipelinePackageVersion,
      editorVersionEligible: projectInspection.supportsPipelineByEditorVersion,
      requiredEditorMinimum: '6000.0 (Unity 6.0+)',
      runningInstances,
      connectedInstance,
      localhostOnlyVerified: runningInstances.every((i) => i.securityStatus !== 'non_localhost_blocked'),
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
      editorVersionEligible: projectInspection.supportsPipelineByEditorVersion,
      requiredEditorMinimum: '6000.0 (Unity 6.0+)',
      runningInstances: [],
      connectedInstance: null,
      localhostOnlyVerified: true,
      scriptEvalEnabled: false,
      securityNotice:
        'Unity Pipeline is optional, requires Unity 6.0+ (`6000.0+`), binds strictly to localhost (127.0.0.1), and never exposes local tokens to the UI.',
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
