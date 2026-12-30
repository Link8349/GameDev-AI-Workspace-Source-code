/**
 * Shared types for Native Unity CLI Integration and Optional Unity Pipeline Bridge.
 *
 * All capabilities are discovered dynamically from the installed `unity` CLI binary
 * (`unity --help` and structured `--format json` outputs where supported).
 * Experimental status and rollback limitations are surfaced honestly in every type.
 */

export type UnityPermissionCategory =
  | 'read_only'
  | 'editor_launch'
  | 'build_run'
  | 'test_run'
  | 'editor_install'
  | 'dependency_mutation'
  | 'pipeline_install'
  | 'pipeline_command'
  | 'editor_code_execution';

export type UnityOperationKind =
  | 'inspect_environment'
  | 'inspect_project'
  | 'open_project'
  | 'create_project'
  | 'install_editor'
  | 'install_modules'
  | 'build_player'
  | 'run_tests'
  | 'recompile_scripts'
  | 'install_pipeline'
  | 'invoke_pipeline_command'
  | 'pipeline_script_eval';

export type UnityCliOutputFormat = 'json' | 'tsv' | 'text';

export interface UnityDiscoveredCommand {
  name: string;
  description: string;
  subcommands: string[];
  supportsJsonFormat: boolean;
  permissionCategory: UnityPermissionCategory;
}

export interface UnityCommandManifest {
  discoveredAt: string;
  cliVersion: string | null;
  rawHelpExcerpt: string;
  supportedFormats: UnityCliOutputFormat[];
  commands: UnityDiscoveredCommand[];
  supportsNoCloudFlag: boolean;
  supportsBareFlag?: boolean;
  supportsNoSkillsFlag?: boolean;
  subcommandHelpProbed?: string[];
  supportsPipelineSubcommand: boolean;
  supportsBuildSubcommand: boolean;
  supportsTestSubcommand: boolean;
  experimentalWarning: string;
}

export interface UnityInstalledEditor {
  version: string;
  installPath: string;
  source: 'unity_cli' | 'unity_hub' | 'standard_path';
  modules: string[];
  isDefault: boolean;
  supportsPipeline: boolean; // Unity 6000.0+ (Unity 6.0+)
}

export interface UnityAvailableRelease {
  version: string;
  releaseType: 'lts' | 'tech' | 'beta' | 'alpha' | 'unknown';
  installed: boolean;
  supportsPipeline: boolean;
}

export interface UnityModuleDescriptor {
  id: string;
  name: string;
  installed: boolean;
  downloadSizeMb: number | null;
  diskSizeMb: number | null;
}

export interface UnityAuthSummary {
  status: 'authenticated' | 'not_authenticated' | 'unknown' | 'unavailable';
  summary: string;
  /** Strictly redacted — never contains tokens, cookies, emails, or license keys. */
  licenseStatus: 'active' | 'missing' | 'unknown' | 'unavailable';
  licenseSummary: string;
}

export interface UnityProjectInspection {
  isUnityProject: boolean;
  projectRoot: string;
  accessible: boolean;
  hasAssetsDir: boolean;
  hasProjectSettingsDir: boolean;
  hasProjectVersionFile: boolean;
  requiredUnityVersion: string | null;
  revisionHash: string | null;
  hasPackagesManifest: boolean;
  pipelinePackageInstalled: boolean;
  pipelinePackageVersion: string | null;
  supportsPipelineByEditorVersion: boolean;
  matchingInstalledEditor: UnityInstalledEditor | null;
  compatibilityStatus:
    | 'compatible'
    | 'editor_version_mismatch'
    | 'no_editors_installed'
    | 'not_a_unity_project'
    | 'inaccessible';
  compatibilitySummary: string;
  missingDependencies: string[];
  issues: string[];
}

export interface UnityRunningEditorInstance {
  instanceId: string;
  projectPath: string;
  editorVersion: string | null;
  pid: number | null;
  pipelineConnected: boolean;
  /** Validated localhost-only bind address (127.0.0.1 / localhost). Never exposes tokens. */
  bindAddress: string | null;
  securityStatus: 'localhost_verified' | 'non_localhost_blocked' | 'wrong_owner_blocked' | 'unverified';
}

export interface UnityPipelineCommandSchema {
  group: string;
  name: string;
  fullCommand: string;
  description: string;
  isCodeExecution: boolean;
  mutatesProject: boolean;
  parameters: Array<{
    name: string;
    type: string;
    required: boolean;
    description: string;
  }>;
}

export interface UnityPipelineStatus {
  available: boolean;
  installedInProject: boolean;
  packageName: string;
  packageVersion: string | null;
  requiredPackageMinimum?: string;
  packageVersionSafe?: boolean;
  editorVersionEligible: boolean;
  requiredEditorMinimum: string;
  runningInstances: UnityRunningEditorInstance[];
  connectedInstance: UnityRunningEditorInstance | null;
  localhostOnlyVerified: boolean;
  endpointVerificationMode?: 'os_verified' | 'unverified' | 'blocked';
  scriptEvalEnabled: boolean;
  securityNotice: string;
  availableCommands: UnityPipelineCommandSchema[];
  issues: string[];
}

export interface UnityCliDiagnosticsReport {
  checkedAt: string;
  runtime: 'electron-desktop' | 'browser-preview';
  detected: boolean;
  executablePath: string | null;
  installationSource: 'hub_managed' | 'standalone' | 'path' | 'explicit' | 'none';
  cliVersion: string | null;
  experimentalNotice: string;
  unityHubDetected: boolean;
  unityHubPath: string | null;
  installedEditors: UnityInstalledEditor[];
  availableReleases: UnityAvailableRelease[];
  auth: UnityAuthSummary;
  commandManifest: UnityCommandManifest | null;
  projectInspection: UnityProjectInspection | null;
  pipelineStatus: UnityPipelineStatus | null;
  missingDependencies: string[];
  installGuidance: string[];
  warnings: string[];
}

export interface UnityBuildProfileInfo {
  id: string;
  name: string;
  target: string;
  isActive: boolean;
  requiredModuleId: string | null;
  moduleInstalled: boolean | null;
}

export interface UnityCompileDiagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string | null;
  message: string;
  filePath: string | null;
  line: number | null;
  column: number | null;
}

export interface UnityNUnitTestCaseResult {
  name: string;
  fullName: string;
  outcome: 'Passed' | 'Failed' | 'Skipped' | 'Inconclusive';
  durationSec: number | null;
  message: string | null;
  stackTrace: string | null;
  sourceFile: string | null;
  sourceLine: number | null;
}

export interface UnityNUnitReportSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  inconclusive: number;
  completedNormally: boolean;
  cases: UnityNUnitTestCaseResult[];
}

export type UnityJobStatus =
  | 'pending_approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'blocked';

export interface UnityJobRecord {
  id: string;
  projectId: string;
  kind: UnityOperationKind;
  permissionCategory: UnityPermissionCategory;
  title: string;
  commandPreview: string;
  status: UnityJobStatus;
  approvalRequired: boolean;
  approvedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  outputPath: string | null;
  canRollbackFiles: boolean;
  rollbackLimitationNotice: string | null;
  snapshotId: string | null;
  compileDiagnostics: UnityCompileDiagnostic[];
  testReport: UnityNUnitReportSummary | null;
  sanitizedLog: string;
  errorMessage: string | null;
}

export type UnityRequesterType = 'human' | 'agent' | 'external_provider';

export type UnityApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'revoked'
  | 'consumed'
  | 'failed';

export type UnityProjectCreationProfile = 'minimal_local' | 'unity_prepared_local';

export interface UnityApprovalRequestRecord {
  id: string;
  projectId: string;
  canonicalProjectRoot: string;
  projectStateFingerprint: string;
  operationKind: UnityOperationKind;
  permissionCategory: UnityPermissionCategory;
  title: string;
  executablePath: string;
  args: string[];
  commandPreview: string;
  planHash: string;
  authorizationNonce: string;
  requesterType: UnityRequesterType;
  requesterId: string;
  status: UnityApprovalStatus;
  approverMemberId: string | null;
  approverDisplayName: string | null;
  approverRole: string | null;
  allowAgentSkillInstall: boolean;
  separateAgentSkillApproved: boolean;
  rollbackNotice: string;
  warnings: string[];
  affectedFiles: string[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  consumedAt: string | null;
  rejectionReason: string | null;
}

export interface UnityRequestApprovalInput {
  projectId: string;
  operationKind: Exclude<UnityOperationKind, 'inspect_environment' | 'inspect_project' | 'pipeline_script_eval'>;
  requesterType?: UnityRequesterType;
  requesterId?: string;
  // Operation-specific parameters used by main process to build & bind exact args[]
  editorVersion?: string | null;
  targetPath?: string;
  template?: string | null;
  creationProfile?: UnityProjectCreationProfile;
  confirmNonEmptyDirectory?: boolean;
  allowUnityCloud?: boolean;
  version?: string;
  modules?: string[];
  target?: string;
  buildProfile?: string | null;
  outputPath?: string;
  confirmOverwrite?: boolean;
  mode?: 'editmode' | 'playmode';
  testFilter?: string | null;
  packageVersion?: string | null;
  allowAgentSkillInstall?: boolean;
  group?: string;
  command?: string;
  args?: Record<string, string | number | boolean>;
  timeoutMs?: number;
}

export interface UnityDecideApprovalInput {
  projectId: string;
  approvalId: string;
  decision: 'approve' | 'reject';
  approverMemberId: string;
  approveAgentSkillInstall?: boolean;
  reason?: string;
}

export interface UnityRevokeApprovalInput {
  projectId: string;
  approvalId: string;
  reason?: string;
}

export interface UnityCancelJobInput {
  projectId: string;
  jobId: string;
}

export interface UnityWorkspaceSnapshot {
  projectId: string;
  diagnostics: UnityCliDiagnosticsReport;
  buildProfiles: UnityBuildProfileInfo[];
  recentJobs: UnityJobRecord[];
  activeJobId: string | null;
  pendingApprovals?: UnityApprovalRequestRecord[];
}

export interface UnityOpenProjectInput {
  projectId: string;
  editorVersion?: string | null;
  approvalId: string;
}

export interface UnityCreateProjectInput {
  projectId: string;
  targetPath: string;
  template?: string | null;
  editorVersion?: string | null;
  creationProfile?: UnityProjectCreationProfile;
  confirmNonEmptyDirectory?: boolean;
  allowUnityCloud?: boolean;
  approvalId: string;
}

export interface UnityInstallEditorInput {
  projectId: string;
  version: string;
  modules?: string[];
  approvalId: string;
}

export interface UnityBuildInput {
  projectId: string;
  target: string;
  buildProfile?: string | null;
  outputPath: string;
  confirmOverwrite?: boolean;
  approvalId: string;
  timeoutMs?: number;
}

export interface UnityTestRunInput {
  projectId: string;
  mode: 'editmode' | 'playmode';
  testFilter?: string | null;
  approvalId: string;
  timeoutMs?: number;
}

export interface UnityRecompileInput {
  projectId: string;
  approvalId: string;
}

export interface UnityInstallPipelineInput {
  projectId: string;
  packageVersion?: string | null;
  allowAgentSkillInstall?: boolean;
  approvalId: string;
}

export interface UnityInvokePipelineInput {
  projectId: string;
  group: string;
  command: string;
  args?: Record<string, string | number | boolean>;
  approvalId: string;
  timeoutMs?: number;
}

export interface UnityAgentToolProposal {
  id: string;
  projectId: string;
  operationKind: UnityOperationKind;
  permissionCategory: UnityPermissionCategory;
  title: string;
  rationale: string;
  parameters: Record<string, string | number | boolean | null>;
  commandPreview: string;
  requiresApproval: boolean;
  mutatesProjectFiles: boolean;
  affectedFiles: string[];
  rollbackCapability: 'file_snapshot' | 'external_no_auto_rollback' | 'read_only';
  rollbackNotice: string;
  warnings: string[];
}
