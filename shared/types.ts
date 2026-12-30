export type EngineType = 'unity' | 'unreal' | 'custom';

export type PermissionMode = 'READ' | 'PROPOSE' | 'EXECUTE';

export type OperationType =
  | 'file_create'
  | 'file_modify'
  | 'file_delete'
  | 'file_rename'
  | 'shell_command'
  | 'git_commit'
  | 'git_branch'
  | 'git_revert'
  | 'unity_automation'
  | 'config_change';

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'applied'
  | 'reverted'
  | 'restored'
  | 'failed';

export type ChangeOrigin = 'user' | 'agent' | 'snapshot';

export type RuntimeEnvironment = 'electron-desktop' | 'browser-preview';

export interface UnityPackageRef {
  name: string;
  version: string;
}

export interface UnityProjectSummary {
  engineVersion: string;
  renderPipeline: 'URP' | 'HDRP' | 'Built-in' | 'Unknown';
  scriptCount: number;
  sceneCount: number;
  prefabCount: number;
  materialCount: number;
  scriptableObjectCount: number;
  asmdefFiles: string[];
  packages: UnityPackageRef[];
  hasAssetsDir: boolean;
  hasPackagesDir: boolean;
  hasProjectSettingsDir: boolean;
  hasLibraryDir: boolean;
}

export interface UnrealProjectSummary {
  uprojectFile: string;
  engineAssociation: string;
  cppSourceCount: number;
  moduleNames: string[];
  contentAssetCount: number;
}

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  engineType: EngineType;
  engineVersion: string;
  gitInitialized: boolean;
  gitBranch: string | null;
  lastAccessedAt: string;
  createdAt: string;
  unitySummary?: UnityProjectSummary;
  unrealSummary?: UnrealProjectSummary;
}

export interface FileNode {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
  sizeBytes?: number;
  modifiedAt?: string;
  extension?: string;
  isBinary?: boolean;
  unityAssetKind?: 'script' | 'scene' | 'prefab' | 'material' | 'asmdef' | 'scriptableobject' | 'package' | 'other';
  modifiedByAgent?: boolean;
  gitStatus?: 'M' | 'A' | 'D' | '?' | 'U' | null;
  children?: FileNode[];
}

export interface FileDocument {
  projectId: string;
  relativePath: string;
  content: string;
  sha256: string;
  sizeBytes: number;
  modifiedAt: string;
  language: string;
  isBinary: boolean;
  modifiedByAgent: boolean;
  externalChangeDetected?: boolean;
}

export interface ContentSearchMatch {
  relativePath: string;
  lineNumber: number;
  linePreview: string;
  column: number;
}

export interface GeminiCliStatus {
  runtime: RuntimeEnvironment;
  installed: boolean;
  executablePath: string | null;
  version: string | null;
  authenticated: boolean;
  authMessage: string;
  activeModel: string;
  availableModels: string[];
  transportMode: 'acp' | 'stream-json' | 'unavailable';
  activeSessionId: string | null;
  isRunning: boolean;
  /** True ONLY when an isolated Workspace-managed Gemini policy explicitly disables arbitrary shell execution. */
  shellRestrictionVerified?: boolean;
  /** Fail-closed: false unless shell execution restrictions are independently verified. */
  pipelineAgentAllowed?: boolean;
  isolatedSettingsPath?: string | null;
  securityBoundaryNote?: string;
}

export interface ToolExecutionEvent {
  id: string;
  toolName: string;
  permissionTier: PermissionMode;
  targetPath?: string;
  status: 'running' | 'completed' | 'awaiting_approval' | 'rejected' | 'failed';
  summary: string;
  timestamp: string;
}

export type MessageCategory = 'analysis' | 'proposal' | 'completed' | 'discussion' | 'system_notice';

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  category: MessageCategory;
  content: string;
  referencedFiles: string[];
  toolEvents: ToolExecutionEvent[];
  approvalBatchId?: string;
  createdAt: string;
  isStreaming?: boolean;
}

export interface AgentStreamEventPayload {
  type: 'status' | 'delta' | 'tool_event' | 'proposal' | 'session' | 'usage' | 'done' | 'error';
  projectId: string;
  conversationId: string;
  text?: string;
  sessionId?: string;
  toolName?: string;
  targetPath?: string;
  error?: string;
  raw?: unknown;
  timestamp?: string;
}

export interface Conversation {
  id: string;
  projectId: string;
  title: string;
  cliSessionId: string | null;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalOperation {
  id: string;
  batchId: string;
  taskId: string;
  projectId: string;
  operationType: OperationType;
  targetPath: string;
  secondaryPath?: string;
  description: string;
  consequences: string;
  beforeContent: string | null;
  afterContent: string | null;
  unifiedDiff: string;
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  restoredAt?: string | null;
  restoredByEventId?: string | null;
}

export interface ApprovalBatch {
  id: string;
  taskId: string;
  projectId: string;
  title: string;
  summary: string;
  status: ApprovalStatus;
  operations: ApprovalOperation[];
  createdAt: string;
}

export interface ActivityLogEntry {
  id: string;
  taskId: string | null;
  projectId: string;
  eventType:
    | 'agent_task'
    | 'tool_call'
    | 'file_created'
    | 'file_modified'
    | 'file_deleted'
    | 'file_renamed'
    | 'approval_approved'
    | 'approval_rejected'
    | 'git_operation'
    | 'snapshot_created'
    | 'restore_executed'
    | 'error';
  actor: ChangeOrigin | 'system';
  summary: string;
  targetPath?: string;
  result: 'success' | 'rejected' | 'error' | 'info';
  details?: string;
  timestamp: string;
}

export interface FileSnapshotRecord {
  id: string;
  taskId: string;
  projectId: string;
  relativePath: string;
  existedBefore: boolean;
  beforeContent: string | null;
  beforeSha256: string | null;
  afterSha256: string | null;
  createdAt: string;
}

export interface GitCheckpointRecord {
  id: string;
  taskId: string;
  projectId: string;
  branchName: string;
  headCommit: string;
  checkpointRef: string;
  hadUncommittedUserChanges: boolean;
  affectedFiles: string[];
  summary: string;
  createdAt: string;
  restoredAt?: string | null;
}

export interface GitChangedFile {
  relativePath: string;
  status: 'M' | 'A' | 'D' | '?' | 'U' | 'R';
  staged: boolean;
  origin: ChangeOrigin;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  message: string;
  origin: ChangeOrigin;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  lastCommitHash: string;
  ahead?: number;
  behind?: number;
}

export interface GitRemoteSyncStatus {
  remoteName: string;
  remoteUrl: string | null;
  upstreamBranch: string | null;
  reachable: boolean;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  lastFetchedAt: string | null;
  statusMessage: string;
}

export interface GitSyncOperationResult {
  operation: 'fetch' | 'pull' | 'push' | 'set_remote' | 'mark_resolved' | 'abort_merge';
  status: 'success' | 'up_to_date' | 'conflict' | 'blocked' | 'error';
  message: string;
  checkpointRef?: string | null;
  conflictFiles?: string[];
  repoState: GitRepoState;
}

export interface GitRepoState {
  gitInstalled: boolean;
  gitVersion: string | null;
  isRepository: boolean;
  currentBranch: string | null;
  remotes: Array<{ name: string; url: string }>;
  changedFiles: GitChangedFile[];
  commits: GitCommitInfo[];
  branches: GitBranchInfo[];
  hasMergeConflicts: boolean;
  conflictFiles: string[];
  mergeInProgress?: boolean;
  remoteSync?: GitRemoteSyncStatus | null;
}

export interface RegisterProjectInput {
  name: string;
  rootPath: string;
  engineType?: EngineType;
}

export interface SendMessageInput {
  projectId: string;
  conversationId: string;
  prompt: string;
  referencedFiles: string[];
  model: string;
}

export type AppUpdateDistribution =
  | 'nsis_installed'
  | 'windows_portable'
  | 'browser_preview'
  | 'dev_unpacked';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not_available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'unsupported'
  | 'error';

export interface AppUpdateProgress {
  percent: number;
  bytesPerSecond: number;
  transferredBytes: number;
  totalBytes: number;
}

export interface AppUpdateState {
  status: AppUpdateStatus;
  distribution: AppUpdateDistribution;
  autoUpdateSupported: boolean;
  currentVersion: string;
  availableVersion: string | null;
  releaseName: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  releaseUrl: string;
  codeSigningStatus: 'signed' | 'unsigned_qa' | 'unknown';
  downloadProgress: AppUpdateProgress | null;
  backupPathBeforeInstall: string | null;
  lastCheckedAt: string | null;
  statusMessage: string;
  errorMessage: string | null;
}

export interface AppUpdateDownloadInput {
  approved: true;
}

export interface AppUpdateInstallInput {
  approved: true;
  mode?: 'restart_now' | 'install_on_quit';
  createDbBackup?: boolean;
}

export interface AppUpdateInstallResult {
  accepted: boolean;
  backupPath: string | null;
  message: string;
}

export interface WorkspaceBridgeApi {
  getRuntimeInfo: () => Promise<{ runtime: RuntimeEnvironment; platform: string; appVersion: string }>;
  // Desktop Auto-Updater (Windows 11 NSIS + GitHub Releases)
  getAppUpdateState?: () => Promise<AppUpdateState>;
  checkForAppUpdates?: (options?: { manual?: boolean }) => Promise<AppUpdateState>;
  downloadAppUpdate?: (input: AppUpdateDownloadInput) => Promise<AppUpdateState>;
  installAppUpdate?: (input: AppUpdateInstallInput) => Promise<AppUpdateInstallResult>;
  openAppUpdateReleasePage?: (url?: string) => Promise<{ opened: boolean; url: string }>;
  subscribeAppUpdate?: (listener: (state: AppUpdateState) => void) => () => void;
  // Projects
  listProjects: () => Promise<Project[]>;
  registerProject: (input: RegisterProjectInput) => Promise<Project>;
  removeProject: (projectId: string) => Promise<void>;
  refreshProject: (projectId: string) => Promise<Project>;
  pickLocalDirectory?: () => Promise<string | null>;
  openProjectInExplorer: (projectId: string) => Promise<{ opened: boolean; message: string }>;
  // Filesystem
  getFileTree: (projectId: string) => Promise<FileNode[]>;
  readFile: (projectId: string, relativePath: string) => Promise<FileDocument>;
  saveFile: (projectId: string, relativePath: string, content: string, expectedSha256?: string) => Promise<FileDocument>;
  createFile: (projectId: string, relativePath: string, kind: 'file' | 'directory', initialContent?: string) => Promise<void>;
  deleteFile: (projectId: string, relativePath: string) => Promise<void>;
  renameFile: (projectId: string, oldPath: string, newPath: string) => Promise<void>;
  searchFiles: (projectId: string, query: string) => Promise<ContentSearchMatch[]>;
  // Gemini CLI & Conversations
  getGeminiStatus: () => Promise<GeminiCliStatus>;
  setGeminiModel: (model: string) => Promise<GeminiCliStatus>;
  listConversations: (projectId: string) => Promise<Conversation[]>;
  createConversation: (projectId: string, title?: string) => Promise<Conversation>;
  getMessages: (conversationId: string) => Promise<ChatMessage[]>;
  sendMessage: (input: SendMessageInput) => Promise<ChatMessage>;
  cancelActiveTask: (projectId: string) => Promise<void>;
  subscribeAgentStream?: (listener: (event: AgentStreamEventPayload) => void) => () => void;
  // Approvals
  listApprovalBatches: (projectId: string) => Promise<ApprovalBatch[]>;
  decideApprovalOperation: (operationId: string, decision: 'approve' | 'reject') => Promise<ApprovalBatch>;
  decideApprovalBatch: (batchId: string, decision: 'approve' | 'reject') => Promise<ApprovalBatch>;
  // Git
  getGitState: (projectId: string) => Promise<GitRepoState>;
  initGitRepo: (projectId: string) => Promise<GitRepoState>;
  gitCommit: (projectId: string, message: string, files?: string[]) => Promise<GitRepoState>;
  gitCreateBranch: (projectId: string, branchName: string, checkout: boolean) => Promise<GitRepoState>;
  gitCheckoutBranch: (projectId: string, branchName: string) => Promise<GitRepoState>;
  gitRevertCommit: (projectId: string, commitHash: string) => Promise<GitRepoState>;
  gitSetRemote: (projectId: string, remoteName: string, remoteUrl: string) => Promise<GitSyncOperationResult>;
  gitFetch: (projectId: string, remoteName?: string) => Promise<GitSyncOperationResult>;
  gitPull: (projectId: string, options?: { remoteName?: string; approved?: boolean }) => Promise<GitSyncOperationResult>;
  gitPush: (projectId: string, options?: { remoteName?: string; setUpstream?: boolean; approved?: boolean }) => Promise<GitSyncOperationResult>;
  gitMarkConflictResolved: (projectId: string, relativePath: string) => Promise<GitSyncOperationResult>;
  gitAbortMerge: (projectId: string, approved?: boolean) => Promise<GitSyncOperationResult>;
  // History & Recovery
  listActivityLogs: (projectId: string) => Promise<ActivityLogEntry[]>;
  listSnapshots: (projectId: string) => Promise<FileSnapshotRecord[]>;
  listGitCheckpoints: (projectId: string) => Promise<GitCheckpointRecord[]>;
  restoreFileSnapshot: (snapshotId: string) => Promise<{ restoredPath: string; logEntry: ActivityLogEntry }>;
  restoreTaskRollback: (taskId: string) => Promise<{ restoredCount: number; logEntry: ActivityLogEntry }>;
  // Multi-Agent Team Collaboration
  getTeamWorkspace: (projectId: string) => Promise<TeamWorkspaceSnapshot>;
  createTeam: (input: CreateTeamInput) => Promise<TeamWorkspaceSnapshot>;
  updateTeamHosting: (input: UpdateTeamHostingInput) => Promise<TeamWorkspaceSnapshot>;
  addTeamMember: (input: AddTeamMemberInput) => Promise<TeamWorkspaceSnapshot>;
  updateTeamMember: (input: UpdateTeamMemberInput) => Promise<TeamWorkspaceSnapshot>;
  removeTeamMember: (teamId: string, memberId: string, actorMemberId: string) => Promise<TeamWorkspaceSnapshot>;
  setFileClaim: (input: SetFileClaimInput) => Promise<TeamWorkspaceSnapshot>;
  createSharedKnowledge: (input: CreateKnowledgeInput) => Promise<TeamWorkspaceSnapshot>;
  togglePinKnowledge: (teamId: string, entryId: string, actorMemberId: string) => Promise<TeamWorkspaceSnapshot>;
  deleteSharedKnowledge: (teamId: string, entryId: string, actorMemberId: string) => Promise<TeamWorkspaceSnapshot>;
  runTeamSync: (input: RunTeamSyncInput) => Promise<TeamWorkspaceSnapshot>;
  // Deterministic Agent Execution Framework
  getExecutionWorkspace: (projectId: string) => Promise<ExecutionWorkspaceSnapshot>;
  setProjectExecutionMode: (projectId: string, mode: ExecutionMode) => Promise<ExecutionWorkspaceSnapshot>;
  createExecutionTask: (input: CreateExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  approveExecutionPlan: (input: ApproveExecutionPlanInput) => Promise<ExecutionTaskDetail>;
  executeExecutionTask: (input: ExecuteExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  revalidateExecutionTask: (input: RevalidateExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  rollbackExecutionTask: (input: RollbackExecutionTaskInput) => Promise<ExecutionRollbackResult>;
  replayExecutionTask: (input: ReplayExecutionTaskInput) => Promise<ExecutionReplayResult>;
  cancelExecutionTask: (input: CancelExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  // Hybrid Execution Providers & Worktrees (Global Phase 1)
  listExecutionProviders: () => Promise<ProviderHealthReport[]>;
  setDefaultExecutionProvider: (
    projectId: string,
    providerId: ExecutionProviderId,
  ) => Promise<ExecutionWorkspaceSnapshot>;
  listManagedWorktrees: (
    projectId: string,
  ) => Promise<{ worktrees: ManagedWorktreeRecord[]; conflicts: WorktreeConflictWarning[] }>;
  createManagedWorktree: (input: CreateWorktreeInput) => Promise<ManagedWorktreeRecord>;
  removeManagedWorktree: (
    input: RemoveWorktreeInput,
  ) => Promise<{
    removedWorktreeId: string;
    worktrees: ManagedWorktreeRecord[];
    conflicts: WorktreeConflictWarning[];
  }>;
  // Orca CLI Diagnostics, Safe Provider Switching & External Change Detection (Global Phase 2)
  getOrcaDiagnostics: () => Promise<OrcaDiagnosticsReport>;
  testOrcaConnection: () => Promise<OrcaDiagnosticsReport>;
  openOrcaApp: () => Promise<{ opened: boolean; message: string; diagnostics: OrcaDiagnosticsReport }>;
  switchTaskProvider: (input: SwitchTaskProviderInput) => Promise<SwitchTaskProviderResult>;
  detectExternalChanges: (taskId: string, virtualFiles?: Record<string, string>) => Promise<ExternalChangeDetectionResult>;
  // Project Art Direction System & Basic Recipe System (Global Phase 3)
  getArtDirectionWorkspace: (projectId: string) => Promise<ArtDirectionWorkspaceSnapshot>;
  saveArtBibleDraft: (input: SaveArtBibleDraftInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  approveArtBibleVersion: (input: ApproveArtBibleVersionInput) => Promise<{
    workspace: ArtDirectionWorkspaceSnapshot;
    impactReport: ArtDirectionImpactReportRecord;
  }>;
  createReferenceAsset: (input: CreateReferenceAssetInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  approveReferenceAsset: (input: ApproveReferenceAssetInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  upsertCharacterProfile: (input: UpsertCharacterProfileInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  upsertArtDirectionProfile: (input: UpsertArtDirectionProfileInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  saveAssetRecipe: (input: SaveAssetRecipeInput) => Promise<ArtDirectionWorkspaceSnapshot>;
  compileAssetContract: (input: CompileAssetContractInput) => Promise<{
    contract: AssetProductionContractRecord;
    workspace: ArtDirectionWorkspaceSnapshot;
  }>;
  approveAssetContract: (input: ApproveAssetContractInput) => Promise<{
    contract: AssetProductionContractRecord;
    workspace: ArtDirectionWorkspaceSnapshot;
  }>;
  // Animation Art Studio, Local Processing & Replay, Visual Consistency Validator, Lineage & Unity 2D Import (Global Phase 4)
  getAnimationStudioWorkspace: (projectId: string) => Promise<AnimationStudioWorkspaceSnapshot>;
  createAnimationProject: (input: CreateAnimationProjectInput) => Promise<{
    animationProject: AnimationProjectRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  createAnimationTask: (input: CreateAnimationTaskInput) => Promise<{
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    deduplicated: boolean;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  approveAnimationJob: (input: ApproveAnimationJobInput) => Promise<{
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    version: AnimationAssetVersionRecord | null;
    validationRun: VisualConsistencyRunRecord | null;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  cancelAnimationJob: (input: CancelAnimationJobInput) => Promise<{
    job: AnimationGenerationJobRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  replayAnimationProcessing: (input: ReplayAnimationProcessingInput) => Promise<{
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  createAnimationFrameRevision: (input: CreateFrameRevisionInput) => Promise<{
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  runVisualConsistencyValidation: (input: RunVisualConsistencyInput) => Promise<{
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  reviewAnimationVersion: (input: ReviewAnimationVersionInput) => Promise<{
    version: AnimationAssetVersionRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  planUnityAssetImport: (input: PlanUnityImportInput) => Promise<{
    importRecord: UnityAssetImportRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  approveUnityAssetImport: (input: ApproveUnityImportInput) => Promise<{
    importRecord: UnityAssetImportRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  rollbackUnityAssetImport: (input: RollbackUnityImportInput) => Promise<{
    record: UnityAssetImportRecord;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  getAssetLineageManifest: (projectId: string, assetVersionId: string) => Promise<AssetLineageManifest>;
  updateAnimationCostBudget: (input: UpdateAnimationBudgetInput) => Promise<{
    budget: AnimationCostBudgetRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  createSkeletalClipRevision: (input: EditSkeletalClipRevisionInput) => Promise<{
    version: AnimationAssetVersionRecord;
    rig: Skeletal2DRigRecord;
    clip: Skeletal2DClipRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  createCharacter3DClipRevision: (input: EditCharacter3DClipRevisionInput) => Promise<{
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  retargetCharacter3DClip: (input: RetargetCharacter3DClipInput) => Promise<{
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    retargetingReport: Character3DRetargetingReport;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }>;
  // Token Efficiency Optimization, Context Engineering & Permanent Benchmark
  getTokenEfficiencyWorkspace: (projectId: string) => Promise<import('./tokenTypes').TokenEfficiencyWorkspaceSnapshot>;
  runTokenBenchmark: (input: import('./tokenTypes').RunTokenBenchmarkInput) => Promise<{
    baselineRun: import('./tokenTypes').TokenBenchmarkRunRecord | null;
    optimizedRun: import('./tokenTypes').TokenBenchmarkRunRecord | null;
    comparison: import('./tokenTypes').BenchmarkComparisonReport | null;
    workspace: import('./tokenTypes').TokenEfficiencyWorkspaceSnapshot;
  }>;
  compareTokenBenchmarkRuns: (
    baselineRunId: string,
    optimizedRunId: string,
  ) => Promise<import('./tokenTypes').BenchmarkComparisonReport>;
  previewContextEngineering: (
    input: import('./tokenTypes').PreviewContextEngineeringInput,
  ) => Promise<import('./tokenTypes').PreviewContextEngineeringResult>;
  updateTokenBudgetPolicy: (input: import('./tokenTypes').UpdateTokenBudgetPolicyInput) => Promise<{
    policy: import('./tokenTypes').TokenBudgetPolicyRecord;
    workspace: import('./tokenTypes').TokenEfficiencyWorkspaceSnapshot;
  }>;
  exportTokenBenchmarkReport: (
    projectId: string,
    format: 'json' | 'markdown',
  ) => Promise<{ filename: string; mimeType: string; content: string }>;
  // Native Unity CLI & Optional Unity Pipeline Integration
  getUnityWorkspace: (projectId: string) => Promise<import('./unityTypes').UnityWorkspaceSnapshot>;
  refreshUnityDiagnostics: (projectId: string) => Promise<import('./unityTypes').UnityWorkspaceSnapshot>;
  listUnityModules: (editorVersion: string) => Promise<import('./unityTypes').UnityModuleDescriptor[]>;
  requestUnityApproval: (
    input: import('./unityTypes').UnityRequestApprovalInput,
  ) => Promise<import('./unityTypes').UnityApprovalRequestRecord>;
  decideUnityApproval: (
    input: import('./unityTypes').UnityDecideApprovalInput,
  ) => Promise<import('./unityTypes').UnityApprovalRequestRecord>;
  revokeUnityApproval: (
    input: import('./unityTypes').UnityRevokeApprovalInput,
  ) => Promise<{ revoked: boolean }>;
  openUnityProject: (input: import('./unityTypes').UnityOpenProjectInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  createLocalUnityProject: (input: import('./unityTypes').UnityCreateProjectInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot | null;
  }>;
  installUnityEditor: (input: import('./unityTypes').UnityInstallEditorInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  runUnityBuild: (input: import('./unityTypes').UnityBuildInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  runUnityTests: (input: import('./unityTypes').UnityTestRunInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  recompileUnityScripts: (input: import('./unityTypes').UnityRecompileInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  cancelUnityJob: (projectId: string, jobId: string) => Promise<{ cancelled: boolean }>;
  installUnityPipeline: (input: import('./unityTypes').UnityInstallPipelineInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  invokeUnityPipelineCommand: (input: import('./unityTypes').UnityInvokePipelineInput) => Promise<{
    job: import('./unityTypes').UnityJobRecord;
    workspace: import('./unityTypes').UnityWorkspaceSnapshot;
  }>;
  proposeUnityAgentAction: (input: {
    projectId: string;
    operationKind: import('./unityTypes').UnityOperationKind;
    title: string;
    rationale: string;
    parameters: Record<string, string | number | boolean | null>;
    affectedFiles?: string[];
  }) => Promise<import('./unityTypes').UnityAgentToolProposal>;

  // --- Phase 4.4: Trusted Identity & Shared Project Mind ---
  getAuthStatus: () => Promise<import('./identityAndMindTypes').OidcProviderConfigurationStatus>;
  getSharedMindWorkspace: (projectId: string) => Promise<import('./identityAndMindTypes').SharedMindWorkspaceSnapshot>;
  proposeSharedMindEntry: (input: {
    projectId: string;
    teamId?: string;
    category: import('./identityAndMindTypes').SharedMindCategory;
    title: string;
    content: string;
    sourceRefs?: import('./identityAndMindTypes').SharedMindSourceRef[];
    sourceCommit?: string | null;
    knowledgeKind?: import('./identityAndMindTypes').SharedMindKnowledgeKind;
    publishAsCanonical?: boolean;
    idempotencyKey?: string;
    actorMemberId?: string;
    actorType?: 'human' | 'agent';
  }) => Promise<{
    entry: import('./identityAndMindTypes').SharedMindEntry;
    workspace: import('./identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }>;
  verifySharedMindEntry: (input: {
    projectId: string;
    entryId: string;
    decision: 'verify' | 'reject';
    note?: string;
    actorMemberId?: string;
  }) => Promise<{
    entry: import('./identityAndMindTypes').SharedMindEntry;
    workspace: import('./identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }>;
  updateSharedMindEntry: (input: {
    projectId: string;
    entryId: string;
    baseVersion: number;
    title: string;
    content: string;
    sourceRefs?: import('./identityAndMindTypes').SharedMindSourceRef[];
    actorMemberId?: string;
  }) => Promise<{
    conflicted: boolean;
    entry: import('./identityAndMindTypes').SharedMindEntry;
    conflict: import('./identityAndMindTypes').SharedMindConflictRecord | null;
    workspace: import('./identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }>;
  resolveSharedMindConflict: (input: {
    projectId: string;
    conflictId: string;
    resolution: 'keep_server' | 'accept_incoming' | 'merged';
    mergedTitle?: string;
    mergedContent?: string;
    resolutionNote?: string;
    actorMemberId?: string;
  }) => Promise<{
    conflict: import('./identityAndMindTypes').SharedMindConflictRecord;
    workspace: import('./identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }>;
  runSharedMindEodSync: (input: {
    projectId: string;
    teamId?: string;
    summary: string;
    completedWork?: string[];
    incompleteWork?: string[];
    blockers?: string[];
    recommendedNextSteps?: string[];
    mustNotChange?: string[];
    unresolvedQuestions?: string[];
    checkpointType?: 'eod_handoff' | 'manual' | 'recovery';
    actorMemberId?: string;
  }) => Promise<{
    checkpoint: import('./identityAndMindTypes').SharedMindCheckpointRecord;
    workspace: import('./identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }>;
  retrieveSharedMindContext: (input: {
    projectId: string;
    query?: string;
    categories?: import('./identityAndMindTypes').SharedMindCategory[];
    tokenBudget?: number;
    includeProposed?: boolean;
    actorMemberId?: string;
  }) => Promise<import('./identityAndMindTypes').SharedMindRetrievedContext>;
}

// --- Multi-Agent Team Collaboration Types ---

export type TeamRole = 'owner' | 'lead' | 'developer' | 'reviewer';

export type AgentPresenceStatus = 'idle' | 'analyzing' | 'proposing' | 'syncing' | 'offline';

export type KnowledgeCategory =
  | 'architecture'
  | 'gameplay_rule'
  | 'unity_convention'
  | 'agent_decision'
  | 'known_issue';

export type SyncDirection = 'pull' | 'push' | 'bidirectional' | 'conflict_check';

export type SyncHealthStatus = 'synced' | 'ahead' | 'behind' | 'diverged' | 'conflict' | 'error';

export interface Team {
  id: string;
  name: string;
  description: string;
  projectId: string;
  hostedRepoUrl: string;
  defaultBranch: string;
  syncHubUrl: string;
  autoSyncEnabled: boolean;
  requireLockForSceneAssets: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMember {
  id: string;
  teamId: string;
  displayName: string;
  email: string;
  role: TeamRole;
  specialty: string;
  agentName: string;
  agentModel: string;
  agentStatus: AgentPresenceStatus;
  activeBranch: string;
  activeTask: string;
  claimedFiles: string[];
  lastSeenAt: string;
  createdAt: string;
}

export interface SharedKnowledgeEntry {
  id: string;
  teamId: string;
  projectId: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  tags: string[];
  relatedFiles: string[];
  authorMemberId: string | null;
  authorName: string;
  sourceOrigin: 'human' | 'agent';
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SyncEventRecord {
  id: string;
  teamId: string;
  projectId: string;
  memberId: string | null;
  memberName: string;
  direction: SyncDirection;
  status: SyncHealthStatus;
  branchName: string;
  commitsAhead: number;
  commitsBehind: number;
  conflictFiles: string[];
  summary: string;
  createdAt: string;
}

export interface TeamActivityEvent {
  id: string;
  teamId: string;
  projectId: string;
  memberId: string | null;
  memberName: string;
  agentName: string | null;
  eventType: string;
  summary: string;
  targetPath?: string;
  severity: 'info' | 'success' | 'warning' | 'error';
  createdAt: string;
}

export interface CollaborationConflictWarning {
  relativePath: string;
  riskLevel: 'high' | 'medium';
  reason: string;
  involvedMembers: string[];
  isEngineBinaryOrScene: boolean;
}

export interface TeamWorkspaceSnapshot {
  team: Team;
  teams: Team[];
  members: TeamMember[];
  knowledge: SharedKnowledgeEntry[];
  syncEvents: SyncEventRecord[];
  activity: TeamActivityEvent[];
  conflicts: CollaborationConflictWarning[];
  lastSyncedAt: string | null;
}

export interface CreateTeamInput {
  projectId: string;
  name: string;
  description?: string;
  hostedRepoUrl?: string;
  defaultBranch?: string;
  syncHubUrl?: string;
  ownerDisplayName: string;
  ownerEmail: string;
}

export interface UpdateTeamHostingInput {
  teamId: string;
  actorMemberId: string;
  hostedRepoUrl: string;
  defaultBranch: string;
  syncHubUrl: string;
  autoSyncEnabled: boolean;
  requireLockForSceneAssets: boolean;
}

export interface AddTeamMemberInput {
  teamId: string;
  actorMemberId: string;
  displayName: string;
  email: string;
  role: TeamRole;
  specialty: string;
  agentName: string;
  agentModel: string;
  activeBranch?: string;
}

export interface UpdateTeamMemberInput {
  teamId: string;
  memberId: string;
  actorMemberId: string;
  role?: TeamRole;
  agentStatus?: AgentPresenceStatus;
  agentModel?: string;
  activeBranch?: string;
  activeTask?: string;
}

export interface SetFileClaimInput {
  teamId: string;
  memberId: string;
  relativePath: string;
  action: 'claim' | 'release';
}

export interface CreateKnowledgeInput {
  teamId: string;
  projectId: string;
  actorMemberId: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  tags: string[];
  relatedFiles: string[];
  sourceOrigin: 'human' | 'agent';
  pinned?: boolean;
}

export interface RunTeamSyncInput {
  teamId: string;
  projectId: string;
  memberId: string;
  direction: SyncDirection;
  branchName?: string;
  pendingApprovalPaths?: string[];
  note?: string;
}

// --- Deterministic Agent Execution Framework Types (v1.2.0) ---

export type ExecutionMode = 'flexible' | 'controlled' | 'strict_deterministic';

export type ExecutionState =
  | 'IDLE'
  | 'PLANNING'
  | 'VALIDATION'
  | 'AWAITING_APPROVAL'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'VERIFICATION_FAILED'
  | 'COMPLETED'
  | 'REJECTED'
  | 'FAILED'
  | 'CANCELLED'
  | 'BLOCKED'
  | 'ROLLBACK_REQUIRED';

export type ExecutionOperationKind =
  | 'file_read'
  | 'file_create'
  | 'file_modify'
  | 'file_delete'
  | 'file_rename'
  | 'config_change'
  | 'shell_command'
  | 'dependency_install'
  | 'git_commit'
  | 'git_branch'
  | 'git_revert';

export type ExecutionToolCallStatus =
  | 'succeeded'
  | 'blocked'
  | 'rejected'
  | 'failed'
  | 'replayed_cached'
  | 'awaiting_approval';

export interface ProjectFileFingerprint {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
}

export interface ProjectStateFingerprint {
  fingerprintHash: string;
  gitCommit: string;
  gitBranch: string | null;
  uncommittedFiles: string[];
  engineType: EngineType;
  engineVersion: string;
  dependencyManifestHash: string | null;
  fileHashes: ProjectFileFingerprint[];
  capturedAt: string;
}

export interface ExecutionEnvironmentSnapshot {
  model: string;
  promptVersion: string;
  executionMode: ExecutionMode;
  seed: number;
  availableTools: ExecutionOperationKind[];
  engineType: EngineType;
  engineVersion: string;
  nodeVersion: string;
  platform: string;
  dependencies: Record<string, string>;
  contextSummary: string;
  capturedAt: string;
}

export interface PlannedExecutionStep {
  id: string;
  index: number;
  title: string;
  description: string;
  operationType: ExecutionOperationKind;
  toolName: string;
  targetPath: string;
  secondaryPath?: string;
  proposedContent?: string;
  commandArgs?: string[];
  idempotencyKey: string;
  requiresSensitiveApproval: boolean;
  isNonIdempotentSideEffect: boolean;
  expectedSha256?: string;
  status: 'pending' | 'approved' | 'executed' | 'blocked' | 'failed' | 'skipped';
}

export interface ExecutionValidationCriterion {
  id: string;
  label: string;
  kind:
    | 'file_exists'
    | 'file_contains'
    | 'file_not_exists'
    | 'sha256_matches'
    | 'no_unexpected_changes'
    | 'command_test';
  targetPath?: string;
  expectedValue?: string;
  command?: string;
  args?: string[];
  mandatory?: boolean;
}

export interface ExecutionExpectedOutcome {
  relativePath: string;
  action: 'create' | 'modify' | 'delete' | 'rename' | 'verify';
  summary: string;
  expectedSha256?: string;
}

export interface ExecutionVerificationCheckResult {
  criterionId: string;
  label: string;
  passed: boolean;
  toolUnavailable?: boolean;
  details: string;
}

export interface ExecutionVerificationReport {
  passed: boolean;
  toolUnavailable?: boolean;
  verifiedAt: string;
  checks: ExecutionVerificationCheckResult[];
  expectedFilesVerified: string[];
  unexpectedChanges: string[];
  unifiedDiff: string;
  checkpointId: string | null;
  summary: string;
}

export interface ExecutionToolCallRecord {
  id: string;
  taskId: string;
  stepId: string;
  idempotencyKey: string;
  operationType: ExecutionOperationKind;
  toolName: string;
  targetPath: string;
  inputJson: string;
  outputJson: string | null;
  status: ExecutionToolCallStatus;
  requiresExtraApproval: boolean;
  approvedBy: string | null;
  errorMessage: string | null;
  durationMs: number;
  createdAt: string;
  completedAt: string | null;
}

export interface ExecutionTransitionRecord {
  id: string;
  taskId: string;
  fromState: ExecutionState;
  toState: ExecutionState;
  actor: string;
  reason: string;
  createdAt: string;
}

export interface ExecutionFileSnapshotRecord {
  id: string;
  taskId: string;
  projectId: string;
  relativePath: string;
  existedBefore: boolean;
  beforeContent: string | null;
  beforeSha256: string | null;
  afterContent: string | null;
  afterSha256: string | null;
  unifiedDiff: string;
  createdAt: string;
}

export interface ExecutionFileLockRecord {
  projectId: string;
  relativePath: string;
  taskId: string;
  agentId: string;
  memberId: string | null;
  acquiredAt: string;
}

export interface ExecutionTaskRecord {
  id: string;
  projectId: string;
  agentId: string;
  userId: string;
  memberId: string | null;
  objective: string;
  executionMode: ExecutionMode;
  state: ExecutionState;
  baseGitCommit: string;
  projectStateFingerprint: ProjectStateFingerprint;
  seed: number;
  promptVersion: string;
  allowedOperations: ExecutionOperationKind[];
  restrictedOperations: ExecutionOperationKind[];
  targetFiles: string[];
  plannedSteps: PlannedExecutionStep[];
  requiredApprovals: string[];
  approvedStepIds: string[];
  sensitiveApprovals: string[];
  approvedPlanHash: string | null;
  validationCriteria: ExecutionValidationCriterion[];
  expectedOutcomes: ExecutionExpectedOutcome[];
  environmentSnapshot: ExecutionEnvironmentSnapshot;
  verificationReport: ExecutionVerificationReport | null;
  currentStepIndex: number;
  replayedFromTaskId: string | null;
  blockReason: string | null;
  errorMessage: string | null;
  // Hybrid Execution Provider Metadata (Global Phase 1 / Migration 005)
  executionProvider?: ExecutionProviderId;
  providerVersion?: string | null;
  providerCapabilities?: Partial<ProviderCapabilities>;
  providerSessionId?: string | null;
  providerWorktreeId?: string | null;
  launchOperationId?: string | null;
  providerConfigurationVersion?: string | null;
  approvalEnforcementLevel?: ApprovalEnforcementLevel;
  executionTrustLevel?: ExecutionTrustLevel;
  attemptNumber?: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ReviseExecutionPlanInput {
  taskId: string;
  actorMemberId: string;
  objective?: string;
  targetFiles?: string[];
  steps?: CreateExecutionStepInput[];
  validationCriteria?: ExecutionValidationCriterion[];
  reason?: string;
}

export interface ExecutionTaskDetail {
  task: ExecutionTaskRecord;
  toolCalls: ExecutionToolCallRecord[];
  transitions: ExecutionTransitionRecord[];
  snapshots: ExecutionFileSnapshotRecord[];
  activeLocks: ExecutionFileLockRecord[];
  providerEvents?: NormalizedExecutionEvent[];
  providerSessions?: ProviderSessionRecord[];
  providerSwitches?: ProviderSwitchAuditRecord[];
  updatedVirtualFiles?: Record<string, string>;
}

export interface ExecutionWorkspaceSnapshot {
  projectId: string;
  activeMode: ExecutionMode;
  defaultProvider: ExecutionProviderId;
  providers: ProviderHealthReport[];
  worktrees: ManagedWorktreeRecord[];
  worktreeConflicts: WorktreeConflictWarning[];
  tasks: ExecutionTaskDetail[];
  activeLocks: ExecutionFileLockRecord[];
  determinismNotice: string;
}

export interface CreateExecutionStepInput {
  title: string;
  description: string;
  operationType: ExecutionOperationKind;
  toolName?: string;
  targetPath: string;
  secondaryPath?: string;
  proposedContent?: string;
  commandArgs?: string[];
  idempotencyKey?: string;
}

export interface CreateExecutionTaskInput {
  projectId: string;
  agentId: string;
  userId: string;
  memberId?: string;
  objective: string;
  executionMode?: ExecutionMode;
  executionProvider?: ExecutionProviderId;
  providerWorktreeId?: string;
  model?: string;
  seed?: number;
  promptVersion?: string;
  allowedOperations?: ExecutionOperationKind[];
  restrictedOperations?: ExecutionOperationKind[];
  targetFiles: string[];
  steps: CreateExecutionStepInput[];
  validationCriteria?: ExecutionValidationCriterion[];
  virtualFiles?: Record<string, string>;
}

export interface ApproveExecutionPlanInput {
  taskId: string;
  actorMemberId: string;
  decision: 'approve' | 'reject';
  approvedStepIds?: string[];
  sensitiveApprovalStepIds?: string[];
  reason?: string;
}

export interface ExecuteExecutionTaskInput {
  taskId: string;
  actorMemberId: string;
  stopAfterOneStep?: boolean;
  virtualFiles?: Record<string, string>;
}

export interface RevalidateExecutionTaskInput {
  taskId: string;
  actorMemberId: string;
  resolution: 'rebaseline' | 'cancel';
  virtualFiles?: Record<string, string>;
}

export interface RollbackExecutionTaskInput {
  taskId: string;
  actorMemberId: string;
  virtualFiles?: Record<string, string>;
}

export interface ExecutionRollbackResult {
  task: ExecutionTaskRecord;
  restoredFiles: string[];
  preservedExternalFiles: Array<{ relativePath: string; reason: string }>;
  updatedVirtualFiles?: Record<string, string>;
  summary: string;
}

export interface ReplayExecutionTaskInput {
  sourceTaskId: string;
  actorMemberId: string;
  replayMode?: 'deterministic_replay' | 'gemini_reexecute';
  reauthorizedStepIds?: string[];
  proposedSteps?: CreateExecutionStepInput[];
  virtualFiles?: Record<string, string>;
}

export interface ExecutionReplayResult {
  replayedTask: ExecutionTaskDetail;
  blockedNonIdempotentStepIds: string[];
  reproducedStepIds: string[];
  stateDriftDetected?: boolean;
  stateDriftReasons?: string[];
  requiresNewPlanAndApproval?: boolean;
  updatedVirtualFiles?: Record<string, string>;
  summary: string;
}

export interface CancelExecutionTaskInput {
  taskId: string;
  actorMemberId: string;
  reason?: string;
}

// --- Hybrid Execution Provider & Git Worktree Types (Global Phase 1) ---

export type ExecutionProviderId = 'native_gemini' | 'orca_gemini';

export type ProviderCapabilityStatus = 'VERIFIED' | 'LIMITED' | 'UNVERIFIED' | 'UNSUPPORTED';

export type ApprovalEnforcementLevel = 'FULL' | 'PARTIAL' | 'INSUFFICIENT';

export type ExecutionTrustLevel = 'VERIFIED' | 'LIMITED' | 'UNVERIFIED';

export interface ProviderCapabilities {
  agentLaunch: ProviderCapabilityStatus;
  structuredOutput: ProviderCapabilityStatus;
  sessionInspection: ProviderCapabilityStatus;
  sessionMessaging: ProviderCapabilityStatus;
  sessionTermination: ProviderCapabilityStatus;
  terminalControl: ProviderCapabilityStatus;
  worktreeManagement: ProviderCapabilityStatus;
  filesystemOperationControl: ProviderCapabilityStatus;
  approvalEnforcement: ProviderCapabilityStatus;
  operationLogging: ProviderCapabilityStatus;
  verificationIntegration: ProviderCapabilityStatus;
  replaySupport: ProviderCapabilityStatus;
  recoverySupport: ProviderCapabilityStatus;
}

export interface ProviderHealthReport {
  id: ExecutionProviderId;
  displayName: string;
  configVersion: string;
  available: boolean;
  connected: boolean;
  version: string | null;
  executablePath: string | null;
  capabilities: ProviderCapabilities;
  approvalEnforcementLevel: ApprovalEnforcementLevel;
  executionTrustLevel: ExecutionTrustLevel;
  warnings: string[];
  unavailableReason: string | null;
  checkedAt: string;
}

export interface AgentLaunchRequest {
  taskId: string;
  projectId: string;
  projectRoot?: string;
  teamId?: string | null;
  userId: string;
  agentId: string;
  model: string;
  prompt?: string;
  contextPreamble?: string;
  conversationId?: string;
  resumeSessionId?: string | null;
  worktreeId?: string | null;
  worktreePath?: string | null;
  baseCommit?: string | null;
  launchOperationId?: string;
  approvalReference?: string | null;
}

export interface AgentSessionSnapshot {
  sessionId: string;
  launchOperationId: string | null;
  providerId: ExecutionProviderId;
  taskId: string;
  projectId: string;
  worktreeId: string | null;
  status: 'waiting' | 'working' | 'completed' | 'blocked' | 'interrupted' | 'failed' | 'unknown';
  confirmed: boolean;
  startedAt: string;
  updatedAt: string;
  lastMessage: string | null;
}

export type NormalizedExecutionEventType =
  | 'TASK_CREATED'
  | 'PLAN_GENERATED'
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_GRANTED'
  | 'PROVIDER_SELECTED'
  | 'AGENT_LAUNCHED'
  | 'AGENT_WAITING'
  | 'AGENT_PROGRESS'
  | 'AGENT_BLOCKED'
  | 'AGENT_COMPLETED'
  | 'AGENT_FAILED'
  | 'TOOL_OPERATION_REQUESTED'
  | 'TOOL_OPERATION_APPROVED'
  | 'TOOL_OPERATION_REJECTED'
  | 'FILE_CHANGED'
  | 'WORKTREE_CREATED'
  | 'WORKTREE_CHANGED'
  | 'WORKTREE_REMOVED'
  | 'TERMINAL_CREATED'
  | 'VERIFICATION_STARTED'
  | 'VERIFICATION_PASSED'
  | 'VERIFICATION_FAILED'
  | 'REPLAY_STARTED'
  | 'RECOVERY_STARTED'
  | 'PROVIDER_SWITCHED';

export interface NormalizedExecutionEvent {
  id: string;
  taskId: string;
  teamId: string | null;
  projectId: string;
  userId: string;
  agentId: string;
  executionProvider: ExecutionProviderId;
  providerSessionId: string | null;
  worktreeId: string | null;
  eventType: NormalizedExecutionEventType;
  operationId: string | null;
  result: 'success' | 'blocked' | 'rejected' | 'failed' | 'info';
  approvalReference: string | null;
  fileRefs: string[];
  gitRef: string | null;
  confirmed: boolean;
  rawPayload?: Record<string, unknown> | null;
  createdAt: string;
}

export type WorktreeLifecycleState = 'active' | 'dirty' | 'stale' | 'unmanaged' | 'removed' | 'error';

export interface GitWorktreeInfo {
  worktreePath: string;
  headCommit: string;
  branchName: string | null;
  isMain: boolean;
  isBare: boolean;
  isDetached: boolean;
  isPrunable: boolean;
  isDirty: boolean;
  uncommittedFiles: string[];
}

export interface ManagedWorktreeRecord {
  id: string;
  teamId: string | null;
  projectId: string;
  userId: string;
  taskId: string | null;
  agentId: string | null;
  executionProvider: ExecutionProviderId;
  externalWorktreeId: string | null;
  worktreePath: string;
  gitRepositoryId: string | null;
  branchName: string;
  baseCommit: string;
  lifecycleState: WorktreeLifecycleState;
  isDirty?: boolean;
  uncommittedFiles?: string[];
  isMain?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeConflictWarning {
  branchName: string;
  worktreeIds: string[];
  reason: string;
  severity: 'warning' | 'high';
}

export interface CreateWorktreeInput {
  projectId: string;
  userId: string;
  teamId?: string;
  taskId?: string;
  agentId?: string;
  executionProvider?: ExecutionProviderId;
  branchName: string;
  worktreeName?: string;
  baseCommit?: string;
}

export interface RemoveWorktreeInput {
  projectId: string;
  worktreeId: string;
  actorMemberId: string;
}

// --- Orca CLI Integration, Sessions & Safe Provider Switching (Global Phase 2) ---

export interface ProviderSessionRecord {
  id: string;
  launchOperationId: string;
  providerSessionId: string | null;
  taskId: string;
  projectId: string;
  teamId: string | null;
  userId: string;
  agentId: string;
  executionProvider: ExecutionProviderId;
  worktreeId: string | null;
  status: AgentSessionSnapshot['status'];
  confirmed: boolean;
  attemptNumber: number;
  lastMessage: string | null;
  rawState?: Record<string, unknown> | null;
  launchedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface ProviderSwitchAuditRecord {
  id: string;
  taskId: string;
  projectId: string;
  actorMemberId: string;
  fromProvider: ExecutionProviderId;
  toProvider: ExecutionProviderId;
  previousSessionId: string | null;
  previousAttemptNumber: number;
  newAttemptNumber: number;
  reconciledFingerprintHash: string;
  externalChangesDetected: string[];
  reason: string | null;
  createdAt: string;
}

export interface OrcaDiagnosticsReport {
  installed: boolean;
  executablePath: string | null;
  version: string | null;
  minimumSupportedVersion: string;
  versionSupported: boolean;
  runtimeConnected: boolean;
  geminiAgentInstalled: boolean;
  permissionMode: 'manual' | 'auto_or_bypass' | 'unknown';
  yoloFlagBlocked: true;
  approvalEnforcementLevel: ApprovalEnforcementLevel;
  executionTrustLevel: ExecutionTrustLevel;
  capabilities: ProviderCapabilities;
  supportedCommands: string[];
  permissionWarnings: string[];
  diagnostics: string[];
  unavailableReason: string | null;
  checkedAt: string;
}

export interface SwitchTaskProviderInput {
  taskId: string;
  targetProvider: ExecutionProviderId;
  actorMemberId: string;
  reason?: string;
  virtualFiles?: Record<string, string>;
}

export interface SwitchTaskProviderResult {
  taskDetail: ExecutionTaskDetail;
  switchAudit: ProviderSwitchAuditRecord;
  externalChangesDetected: string[];
  requiresNewApproval: true;
  warning: string;
}

export interface ExternalChangeDetectionResult {
  taskId: string;
  hasExternalChanges: boolean;
  modifiedFiles: string[];
  untrackedFiles: string[];
  baselineFingerprintHash: string;
  currentFingerprintHash: string;
  gitDriftDetected: boolean;
  summary: string;
  checkedAt: string;
}

// --- Project Art Direction System & Basic Recipe System (Global Phase 3) ---

export type ArtDirectionRuleClassification =
  | 'mandatory'
  | 'preferred'
  | 'optional'
  | 'category'
  | 'technical';

export type ArtProductionCategory =
  | 'character'
  | 'environment'
  | 'prop'
  | '2d_animation'
  | '2d_skeletal'
  | '3d_animation'
  | 'vfx'
  | 'ui_art';

export type ReferenceAssetKind =
  | 'character_sheet'
  | 'character_turnaround'
  | 'character_pose'
  | 'environment'
  | 'prop'
  | 'color_palette'
  | 'material'
  | 'animation'
  | 'vfx'
  | 'ui'
  | 'approved_production_asset'
  | 'user_reference';

export type ReferenceRole =
  | 'character_identity'
  | 'art_style'
  | 'color'
  | 'composition'
  | 'motion'
  | 'material'
  | 'environment'
  | 'shape_silhouette';

export interface ArtDirectionRule {
  id: string;
  classification: ArtDirectionRuleClassification;
  category: ArtProductionCategory | 'global';
  key: string;
  statement: string;
  requiredCapability?: string | null;
}

export interface ArtBibleSections {
  globalArtDirection: {
    overallVision: string;
    artStyle: string;
    renderingStyle: string;
    visualIdentity: string;
    referenceInfluences: string;
    atmosphere: string;
    visualComplexity: string;
    levelOfDetail: string;
  };
  colorAndLighting: {
    primaryPalette: string[];
    secondaryPalette: string[];
    accentColors: string[];
    colorRestrictions: string;
    lightingRules: string;
    contrast: string;
    shadowBehavior: string;
    highlightConventions: string;
  };
  characterDesign: {
    proportions: string;
    silhouetteRules: string;
    headToBodyRatio: string;
    anatomyConventions: string;
    clothingAndEquipment: string;
    facialDesign: string;
    materialConventions: string;
    distinctiveFeatures: string;
  };
  environmentAndProps: {
    environmentStyle: string;
    architecturalLanguage: string;
    scaleConventions: string;
    perspective: string;
    materialProperties: string;
    surfaceDetails: string;
    propDesignConventions: string;
    environmentalLighting: string;
  };
  animationDirection: {
    motionLanguage: string;
    animationTiming: string;
    weight: string;
    accelerationDeceleration: string;
    anticipation: string;
    followThrough: string;
    motionExaggeration: string;
    loopConventions: string;
    characterMotionRules: string;
  };
  vfxDirection: {
    effectShapes: string;
    colorBehavior: string;
    particleDensity: string;
    motionBehavior: string;
    opacity: string;
    visualIntensity: string;
    stylization: string;
    effectDuration: string;
  };
  technicalStandards: {
    preferredResolutions: string;
    textureStandards: string;
    fileFormats: string;
    spriteConventions: string;
    pixelsPerUnit: number;
    pivotConventions: string;
    namingConventions: string;
    folderStructure: string;
    unityImportSettings: string;
  };
}

export interface ProjectArtBibleRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  title: string;
  activeApprovedVersion: number | null;
  latestVersion: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtBibleVersionRecord {
  id: string;
  artBibleId: string;
  projectId: string;
  versionNumber: number;
  status: 'draft' | 'approved' | 'superseded';
  summary: string;
  sections: ArtBibleSections;
  rules: ArtDirectionRule[];
  contentHash: string;
  createdBy: string;
  approvedBy: string | null;
  approvalNote: string | null;
  createdAt: string;
  approvedAt: string | null;
}

export interface ReferenceAssetRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  name: string;
  assetKind: ReferenceAssetKind;
  role: ReferenceRole;
  characterId: string | null;
  version: number;
  relativePath: string | null;
  sourceOrigin: 'user_upload' | 'project_file' | 'promoted_production';
  fileHash: string;
  mimeType: string | null;
  byteSize: number;
  previewDataUrl: string | null;
  notes: string;
  ownerId: string;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  approvedBy: string | null;
  promotedFromAssetId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CharacterProfileRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  name: string;
  description: string;
  version: number;
  frontRefId: string | null;
  sideRefId: string | null;
  backRefId: string | null;
  referenceIds: string[];
  styleReferenceIds: string[];
  approvedRefVersions: Record<string, number>;
  colorPalette: string[];
  appearanceAttributes: Record<string, string>;
  clothingEquipment: string;
  proportions: string;
  distinctiveFeatures: string;
  ownerId: string;
  approvalStatus: 'draft' | 'approved';
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileOverrideRule {
  ruleKey: string;
  value: string;
  rationale: string;
}

export interface ArtDirectionProfileRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  category: ArtProductionCategory;
  name: string;
  version: number;
  artBibleVersion: number;
  referenceIds: string[];
  technicalRequirements: Record<string, string | number | boolean>;
  generationRequirements: Record<string, string | number | boolean>;
  processingRules: string[];
  validationCriteria: string[];
  exportRequirements: Record<string, string | number | boolean>;
  categoryOverrides: ProfileOverrideRule[];
  ownerId: string;
  approvalStatus: 'draft' | 'approved';
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AssetProductionRecipeRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  name: string;
  assetCategory: ArtProductionCategory;
  assetType: string;
  version: number;
  artBibleVersion: number;
  profileId: string | null;
  supportedProviders: string[];
  requiredCapabilities: string[];
  requiredReferenceRoles: ReferenceRole[];
  generationSettings: Record<string, string | number | boolean>;
  promptTemplate: string;
  negativePromptTemplate: string | null;
  processingPipeline: string[];
  validationCriteria: string[];
  exportConfig: Record<string, string | number | boolean>;
  unityImportSettings: Record<string, string | number | boolean>;
  ownerId: string;
  approvalState: 'draft' | 'approved';
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtGenerationProviderCapabilities {
  providerId: string;
  displayName: string;
  availability: 'UNCONFIGURED_CLOUD_SPEC' | 'VERIFIED' | 'LIMITED' | 'UNVERIFIED';
  supportedCategories: ArtProductionCategory[];
  supportedReferenceRoles: ReferenceRole[];
  supportsNegativePrompt: boolean;
  supportsSeed: boolean;
  supportsTransparency: boolean;
  maxResolutionPx: number;
  supportedCapabilities: string[];
  notes: string;
}

export interface UnsupportedRequirementReport {
  requirementKey: string;
  severity: 'mandatory' | 'preferred' | 'technical';
  reason: string;
  suggestedAlternative: string;
}

export interface CompiledArtDirectionPackage {
  compilerVersion: string;
  packageHash: string;
  artBibleVersion: number;
  profileId: string;
  profileVersion: number;
  recipeId: string | null;
  recipeVersion: number | null;
  characterId: string | null;
  targetProviderId: string;
  applicableRules: ArtDirectionRule[];
  mandatoryConstraints: ArtDirectionRule[];
  preferredCharacteristics: ArtDirectionRule[];
  referenceIds: string[];
  referenceHashes: Record<string, string>;
  promptInstructions: string;
  negativePromptInstructions: string | null;
  providerParameters: Record<string, string | number | boolean | string[]>;
  unsupportedRequirements: UnsupportedRequirementReport[];
  blockingUnsupportedMandatory: boolean;
  expectedOutputs: string[];
  validationCriteria: string[];
  determinismDisclaimer: string;
  compiledAt: string;
}

export interface AssetProductionContractRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  userId: string;
  agentId: string | null;
  assetId: string;
  assetCategory: ArtProductionCategory;
  assetType: string;
  artBibleVersion: number;
  profileId: string;
  profileVersion: number;
  recipeId: string | null;
  recipeVersion: number | null;
  characterId: string | null;
  referenceIds: string[];
  referenceHashes: Record<string, string>;
  targetProviderId: string;
  prompt: string;
  negativePrompt: string | null;
  compiledPackage: CompiledArtDirectionPackage;
  technicalRequirements: Record<string, string | number | boolean>;
  expectedOutputs: string[];
  processingPipeline: string[];
  validationCriteria: string[];
  targetDirectories: string[];
  estimatedCostUsd: number | null;
  costLimitUsd: number | null;
  costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
  approvalStatus: 'draft' | 'awaiting_approval' | 'approved' | 'invalidated' | 'blocked';
  approvedBy: string | null;
  approvedAt: string | null;
  invalidationReason: string | null;
  recoveryStrategy: string;
  contractHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtDirectionImpactReportRecord {
  id: string;
  projectId: string;
  fromArtBibleVersion: number | null;
  toArtBibleVersion: number;
  affectedProfileIds: string[];
  affectedRecipeIds: string[];
  affectedContractIds: string[];
  invalidatedContractIds: string[];
  summary: string;
  migrationPlan: string[];
  createdBy: string;
  createdAt: string;
}

export interface ArtDirectionWorkspaceSnapshot {
  projectId: string;
  artBible: ProjectArtBibleRecord | null;
  versions: ArtBibleVersionRecord[];
  activeApprovedVersion: ArtBibleVersionRecord | null;
  references: ReferenceAssetRecord[];
  characters: CharacterProfileRecord[];
  profiles: ArtDirectionProfileRecord[];
  recipes: AssetProductionRecipeRecord[];
  contracts: AssetProductionContractRecord[];
  impactReports: ArtDirectionImpactReportRecord[];
  targetProviderSpecs: ArtGenerationProviderCapabilities[];
}

export interface SaveArtBibleDraftInput {
  projectId: string;
  actorMemberId: string;
  title?: string;
  summary: string;
  sections: ArtBibleSections;
  rules: ArtDirectionRule[];
}

export interface ApproveArtBibleVersionInput {
  projectId: string;
  versionNumber: number;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  approvalNote?: string;
}

export interface CreateReferenceAssetInput {
  projectId: string;
  actorMemberId: string;
  name: string;
  assetKind: ReferenceAssetKind;
  role: ReferenceRole;
  characterId?: string | null;
  relativePath?: string | null;
  sourceOrigin: 'user_upload' | 'project_file' | 'promoted_production';
  contentBase64OrText?: string;
  fileHash?: string;
  mimeType?: string | null;
  byteSize?: number;
  previewDataUrl?: string | null;
  notes?: string;
  promotedFromAssetId?: string | null;
}

export interface ApproveReferenceAssetInput {
  projectId: string;
  referenceId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  decision: 'approved' | 'rejected';
}

export interface UpsertCharacterProfileInput {
  id?: string;
  projectId: string;
  actorMemberId: string;
  name: string;
  description: string;
  frontRefId?: string | null;
  sideRefId?: string | null;
  backRefId?: string | null;
  referenceIds: string[];
  styleReferenceIds?: string[];
  colorPalette: string[];
  appearanceAttributes?: Record<string, string>;
  clothingEquipment?: string;
  proportions?: string;
  distinctiveFeatures?: string;
  approve?: boolean;
  actorType?: 'human' | 'agent';
}

export interface UpsertArtDirectionProfileInput {
  id?: string;
  projectId: string;
  actorMemberId: string;
  category: ArtProductionCategory;
  name: string;
  referenceIds?: string[];
  technicalRequirements?: Record<string, string | number | boolean>;
  generationRequirements?: Record<string, string | number | boolean>;
  processingRules?: string[];
  validationCriteria?: string[];
  exportRequirements?: Record<string, string | number | boolean>;
  categoryOverrides?: ProfileOverrideRule[];
  approve?: boolean;
  actorType?: 'human' | 'agent';
}

export interface SaveAssetRecipeInput {
  id?: string;
  projectId: string;
  actorMemberId: string;
  name: string;
  assetCategory: ArtProductionCategory;
  assetType: string;
  profileId?: string | null;
  supportedProviders?: string[];
  requiredCapabilities?: string[];
  requiredReferenceRoles?: ReferenceRole[];
  generationSettings?: Record<string, string | number | boolean>;
  promptTemplate: string;
  negativePromptTemplate?: string | null;
  processingPipeline?: string[];
  validationCriteria?: string[];
  exportConfig?: Record<string, string | number | boolean>;
  unityImportSettings?: Record<string, string | number | boolean>;
  approve?: boolean;
  actorType?: 'human' | 'agent';
}

export interface CompileAssetContractInput {
  projectId: string;
  userId: string;
  agentId?: string | null;
  assetId: string;
  assetCategory: ArtProductionCategory;
  assetType: string;
  profileId: string;
  recipeId?: string | null;
  characterId?: string | null;
  referenceIds?: string[];
  targetProviderId: string;
  prompt: string;
  negativePrompt?: string | null;
  targetDirectories?: string[];
  costLimitUsd?: number | null;
  extraRequiredCapabilities?: string[];
  requestedOverrides?: ProfileOverrideRule[];
}

export interface ApproveAssetContractInput {
  projectId: string;
  contractId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  authorizeUnsupportedAlternative?: boolean;
  alternativeNote?: string;
}

// --- Animation Art Studio, Visual Consistency Validator, Asset Lineage & Unity 2D Import Types (Global Phase 4) ---

export type AnimationType = '2d_frame_by_frame' | '2d_skeletal' | '3d_character' | 'vfx_environment';

export type AnimationPresetName =
  | 'idle'
  | 'walk'
  | 'run'
  | 'attack'
  | 'jump'
  | 'fall'
  | 'hit'
  | 'death'
  | 'interaction'
  | 'custom';

export type AnimationJobStatus =
  | 'QUEUED'
  | 'VALIDATING'
  | 'AWAITING_APPROVAL'
  | 'SUBMITTING'
  | 'SUBMITTED'
  | 'PROCESSING'
  | 'DOWNLOADING'
  | 'POST_PROCESSING'
  | 'VERIFYING'
  | 'AWAITING_REVIEW'
  | 'COMPLETED'
  | 'FAILED'
  | 'BLOCKED'
  | 'CANCELLED'
  | 'COST_LIMIT_REACHED';

export type VisualConsistencyCheckStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_APPLICABLE' | 'UNVERIFIED';

export type ProvenanceSourceKind =
  | 'confirmed_provider_data'
  | 'locally_recorded_processing_data'
  | 'inferred_information';

export interface CloudGenerationProviderDescriptor {
  providerId: string;
  displayName: string;
  modelId: string;
  modelVersion: string;
  availability:
    | 'VERIFIED'
    | 'LIMITED'
    | 'UNVERIFIED'
    | 'BLOCKED_BY_MISSING_CREDENTIALS'
    | 'NON_PRODUCTION_TEST_FIXTURE';
  configured: boolean;
  isTestFixture: boolean;
  credentialEnvVar: string | null;
  supportedAnimationTypes: AnimationType[];
  supportedInputFormats: string[];
  supportedOutputFormats: string[];
  maxResolutionPx: number;
  maxFrames: number;
  supportsTransparency: boolean;
  supportsReferenceInput: boolean;
  supportsSeed: boolean;
  supportsNegativePrompt: boolean;
  supportsRemoteCancellation: boolean;
  supportsStructuredSkeletalRig?: boolean;
  skeletalDataDisclosure?: string;
  supportsStructured3DMotion?: boolean;
  supportsReferenceVideoToMotion?: boolean;
  supportsNativeFbxExport?: boolean;
  motion3dDataDisclosure?: string;
  costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
  estimatedCostPerJobUsd: number | null;
  notes: string;
}

export interface AnimationModuleAvailability {
  animationType: AnimationType;
  label: string;
  status: 'Available with limitations' | 'Planned / Not yet implemented';
  notes: string;
}

export interface AnimationProjectRecord {
  id: string;
  projectId: string;
  teamId: string | null;
  name: string;
  description: string;
  unityTargetDir: string;
  defaultArtBibleVersion: number | null;
  defaultProfileId: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnimationTaskRecord {
  id: string;
  projectId: string;
  animationProjectId: string;
  teamId: string | null;
  userId: string;
  agentId: string | null;
  assetId: string;
  title: string;
  animationType: AnimationType;
  presetName: AnimationPresetName;
  contractId: string;
  artBibleVersion: number;
  profileId: string;
  profileVersion: number;
  recipeId: string | null;
  recipeVersion: number | null;
  characterId: string | null;
  referenceIds: string[];
  referenceHashes: Record<string, string>;
  targetProviderId: string;
  modelId: string;
  frameCount: number;
  fps: number;
  widthPx: number;
  heightPx: number;
  loopEnabled: boolean;
  seed: number | null;
  status: AnimationJobStatus;
  blockReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnimationGenerationJobRecord {
  id: string;
  animationTaskId: string;
  projectId: string;
  teamId: string | null;
  userId: string;
  agentId: string | null;
  providerId: string;
  modelId: string;
  modelVersion: string;
  idempotencyKey: string;
  requestParams: Record<string, unknown>;
  inputReferenceHashes: Record<string, string>;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costLimitUsd: number | null;
  costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
  status: AnimationJobStatus;
  approvalStatus: 'awaiting_approval' | 'approved' | 'rejected';
  approvedBy: string | null;
  approvedAt: string | null;
  providerRequestId: string | null;
  resultReferences: string[];
  outputHashes: Record<string, string>;
  errorDetails: string | null;
  retryHistory: Array<{ attempt: number; timestamp: string; reason: string }>;
  cancellationState: 'none' | 'local_cancelled' | 'confirmed_remote_cancelled';
  isTestFixture: boolean;
  provenanceSource: ProvenanceSourceKind;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnimationFrameRecord {
  index: number;
  fileName: string;
  relativePath: string;
  sha256: string;
  widthPx: number;
  heightPx: number;
  hasAlpha: boolean;
  isDuplicateOf: number | null;
  isCorrupted: boolean;
  previewDataUrl: string | null;
}

export interface AnimationAssetVersionRecord {
  id: string;
  animationTaskId: string;
  generationJobId: string;
  projectId: string;
  teamId: string | null;
  assetId: string;
  revisionNumber: number;
  parentVersionId: string | null;
  artBibleVersion: number;
  profileId: string;
  profileVersion: number;
  recipeId: string | null;
  recipeVersion: number | null;
  contractId: string;
  providerId: string;
  modelId: string;
  rawOutputDir: string;
  processedOutputDir: string;
  rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }>;
  frames: AnimationFrameRecord[];
  spritesheetPath: string | null;
  spritesheetSha256: string | null;
  metadataPath: string | null;
  metadataSha256: string | null;
  widthPx: number;
  heightPx: number;
  frameCount: number;
  fps: number;
  loopEnabled: boolean;
  pivotX: number;
  pivotY: number;
  reviewStatus: 'pending_review' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  isTestFixture: boolean;
  createdBy: string;
  createdAt: string;
}

export interface AssetProcessingOperationRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  operationType: string;
  toolName: string;
  toolVersion: string;
  inputHashes: Record<string, string>;
  parameters: Record<string, unknown>;
  outputHashes: Record<string, string>;
  outputFiles: string[];
  status: 'completed' | 'failed';
  errorMessage: string | null;
  replayedFromOperationId: string | null;
  executedBy: string;
  createdAt: string;
}

export interface VisualConsistencyResultRecord {
  id: string;
  runId: string;
  criterionId: string;
  category: 'technical' | 'visual' | 'animation';
  expectedRuleOrRef: string;
  actualMeasurement: string;
  status: VisualConsistencyCheckStatus;
  severity: 'critical' | 'major' | 'minor' | 'info';
  confidence: number | null;
  supportingEvidence: string;
  validatorVersion: string;
  createdAt: string;
}

export interface VisualConsistencyRunRecord {
  id: string;
  projectId: string;
  animationTaskId: string | null;
  assetVersionId: string;
  artBibleVersion: number;
  profileId: string;
  validatorVersion: string;
  overallStatus: 'PASS' | 'WARNING' | 'FAIL' | 'UNVERIFIED';
  canApprove: boolean;
  requiresHumanReview: boolean;
  blockingReasons: string[];
  summary: string;
  results: VisualConsistencyResultRecord[];
  executedBy: string;
  createdAt: string;
}

export interface UnityImportConfig {
  spriteMode: 'Single' | 'Multiple';
  pixelsPerUnit: number;
  pivotX: number;
  pivotY: number;
  filterMode: 'Point' | 'Bilinear' | 'Trilinear';
  fps: number;
  loopTime: boolean;
  generateAnimationClipMetadata: boolean;
  requiredUnityPackages?: string[];
  rigType3d?: Character3DRigType;
  rootMotionMode3d?: Character3DRootMotionMode;
  exportFormat3d?: Character3DExportFormat;
  fbxDisclosure?: string;
  slices: Array<{ name: string; x: number; y: number; width: number; height: number }>;
}

export interface UnityAssetImportRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  targetEngine: 'unity';
  destinationDir: string;
  proposedFiles: Array<{ relativePath: string; action: 'create' | 'overwrite'; description: string }>;
  overwrittenFiles: string[];
  unityImportConfig: UnityImportConfig;
  approvalStatus: 'awaiting_approval' | 'approved' | 'rejected' | 'imported' | 'rolled_back' | 'failed';
  approvedBy: string | null;
  approvedAt: string | null;
  recoveryTaskId: string | null;
  gitCheckpointRef: string | null;
  gitCommitHash: string | null;
  postImportValidation: {
    passed: boolean;
    checks: Array<{ check: string; passed: boolean; detail: string }>;
  } | null;
  importedFiles: Array<{ relativePath: string; sha256: string; byteSize: number }>;
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnimationCostBudgetRecord {
  projectId: string;
  perJobLimitUsd: number;
  projectBudgetLimitUsd: number;
  userQuotaLimitUsd: number | null;
  warningThresholdPct: number;
  totalEstimatedUsd: number;
  totalActualUsd: number;
  updatedBy: string;
  updatedAt: string;
}

export interface AssetLineageManifest {
  manifestVersion: string;
  exportedAt: string;
  privacyNotice: string;
  project: {
    id: string;
    name: string;
    engineType: string;
  };
  asset: {
    assetId: string;
    assetVersionId: string;
    revisionNumber: number;
    parentVersionId: string | null;
    isTestFixture: boolean;
    createdBy: string;
    createdAt: string;
  };
  artDirection: {
    artBibleVersion: number;
    profileId: string;
    profileVersion: number;
    recipeId: string | null;
    recipeVersion: number | null;
    contractId: string;
    contractHash: string | null;
    referenceIds: string[];
    referenceHashes: Record<string, string>;
  };
  generation: {
    animationTaskId: string;
    generationJobId: string;
    providerId: string;
    modelId: string;
    modelVersion: string;
    providerRequestId: string | null;
    provenanceSource: ProvenanceSourceKind;
    estimatedCostUsd: number | null;
    actualCostUsd: number | null;
    costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
    approvedBy: string | null;
    approvedAt: string | null;
    rawOutputHashes: Record<string, string>;
    promptSummaryRedacted: string;
  };
  processingOperations: Array<{
    id: string;
    operationType: string;
    toolName: string;
    toolVersion: string;
    inputHashes: Record<string, string>;
    parameters: Record<string, unknown>;
    outputHashes: Record<string, string>;
    replayedFromOperationId: string | null;
    createdAt: string;
  }>;
  validationRuns: Array<{
    runId: string;
    validatorVersion: string;
    overallStatus: 'PASS' | 'WARNING' | 'FAIL' | 'UNVERIFIED';
    canApprove: boolean;
    requiresHumanReview: boolean;
    summary: string;
    createdAt: string;
    resultCounts: Record<VisualConsistencyCheckStatus, number>;
  }>;
  reviewAndApproval: {
    reviewStatus: 'pending_review' | 'approved' | 'rejected';
    reviewedBy: string | null;
    reviewNote: string | null;
    reviewedAt: string | null;
  };
  unityImports: Array<{
    importId: string;
    destinationDir: string;
    approvalStatus: UnityAssetImportRecord['approvalStatus'];
    approvedBy: string | null;
    gitCheckpointRef: string | null;
    gitCommitHash: string | null;
    postImportPassed: boolean | null;
    importedFiles: Array<{ relativePath: string; sha256: string }>;
  }>;
  revisionHistorySummary: Array<{
    assetVersionId: string;
    revisionNumber: number;
    parentVersionId: string | null;
    reviewStatus: 'pending_review' | 'approved' | 'rejected';
    spritesheetSha256: string | null;
    createdAt: string;
  }>;
  skeletalData?: {
    rigId: string;
    clipId: string;
    rigVersion: number;
    dataClassification: 'structured_skeletal_rig';
    visualAssetSource: SkeletalVisualAssetSource;
    targetUnityPackage: string;
    boneCount: number;
    layerCount: number;
    keyframeCount: number;
    layerHashes: Record<string, string>;
  } | null;
  motion3dData?: {
    skeletonId: string;
    clipId: string;
    skeletonVersion: number;
    rigType: Character3DRigType;
    motionSource: Character3DMotionSource;
    exportFormat: Character3DExportFormat;
    nativeFbxFabricated: boolean;
    rootMotionMode: Character3DRootMotionMode;
    boneCount: number;
    mappedHumanoidBoneCount: number;
    keyframeCount: number;
    retargetingCompatible: boolean;
    retargetingTargetRigType: Character3DRigType;
  } | null;
}

// --- Global Phase 5: Module B (2D Skeletal Animation) Types ---

export type SkeletalVisualAssetSource =
  | 'ai_cloud_visual_layers'
  | 'local_structured_authoring'
  | 'non_production_test_fixture';

export type SkeletalFixtureScenario =
  | 'compliant'
  | 'bone_cycle_defect'
  | 'orphan_bone_defect'
  | 'corrupted_layer_defect'
  | 'palette_deviation';

export interface SkeletalCharacterLayer {
  layerId: string;
  name: string;
  partType: 'torso' | 'head' | 'left_arm' | 'right_arm' | 'left_leg' | 'right_leg' | 'prop' | 'accessory';
  zOrder: number;
  visible: boolean;
  boneId: string;
  pivotX: number;
  pivotY: number;
  widthPx: number;
  heightPx: number;
  offsetX: number;
  offsetY: number;
  fileName: string;
  filePath: string;
  sha256: string;
  visualSourceKind: 'raster_layer_png';
  previewDataUrl?: string;
}

export interface SkeletalBone {
  boneId: string;
  name: string;
  parentBoneId: string | null;
  restX: number;
  restY: number;
  restRotationDeg: number;
  lengthPx: number;
  colorHex: string;
}

export interface SkeletalJointConstraint {
  jointId: string;
  boneId: string;
  parentBoneId: string | null;
  minAngleDeg: number;
  maxAngleDeg: number;
  allowTranslation: boolean;
}

export interface SkeletalRigMetadata {
  schemaVersion: string;
  rigType: '2d_humanoid_layered' | '2d_custom_layered';
  canvasWidthPx: number;
  canvasHeightPx: number;
  pixelsPerUnit: number;
  coordinateSpace: 'unity_2d_xy_ccw_deg';
  targetUnityPackage: string;
  verifiedCompatibilityNote: string;
  thirdPartyPackageClaim: 'none_verified_unity_2d_animation_only';
  aiVisualVsRigDisclosure: string;
}

export interface SkeletalKeyframe {
  timeSec: number;
  boneId: string;
  x: number;
  y: number;
  rotationDeg: number;
  scaleX: number;
  scaleY: number;
  easing: 'linear' | 'ease_in_out' | 'step';
}

export interface SkeletalMotionParams {
  presetName: AnimationPresetName;
  fps: number;
  durationSec: number;
  loopEnabled: boolean;
  swingAmplitudeDeg: number;
  bounceAmplitudePx: number;
  interpolationMode: 'linear_fk';
}

export interface Skeletal2DRigRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  assetId: string;
  rigVersion: number;
  dataClassification: 'structured_skeletal_rig';
  visualAssetSource: SkeletalVisualAssetSource;
  coordinateSpace: 'unity_2d_xy_ccw_deg';
  pixelsPerUnit: number;
  targetUnityPackage: string;
  layers: SkeletalCharacterLayer[];
  bones: SkeletalBone[];
  joints: SkeletalJointConstraint[];
  rigMetadata: SkeletalRigMetadata;
  createdBy: string;
  createdAt: string;
}

export interface Skeletal2DClipRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  rigId: string;
  clipName: string;
  presetName: AnimationPresetName;
  fps: number;
  durationSec: number;
  loopEnabled: boolean;
  motionParams: SkeletalMotionParams;
  keyframes: SkeletalKeyframe[];
  poseReferences: string[];
  revisionNote: string | null;
  createdBy: string;
  createdAt: string;
}

export interface EditSkeletalClipRevisionInput {
  projectId: string;
  sourceVersionId: string;
  actorMemberId: string;
  fps?: number;
  loopEnabled?: boolean;
  keyframeUpdates?: Array<{
    timeSec: number;
    boneId: string;
    rotationDeg: number;
    x?: number;
    y?: number;
    scaleX?: number;
    scaleY?: number;
    easing?: 'linear' | 'ease_in_out' | 'step';
  }>;
  layerUpdates?: Array<{
    layerId: string;
    zOrder?: number;
    visible?: boolean;
    boneId?: string;
    offsetX?: number;
    offsetY?: number;
  }>;
  revisionNote: string;
}

// --- Global Phase 6 (Workstream 2 Phase 3): 3D Character Animation Types ---

export type Character3DRigType = 'humanoid' | 'generic';

export type Character3DRootMotionMode = 'in_place' | 'apply_root_motion' | 'bake_into_pose';

export type Character3DExportFormat = 'unity_anim_yaml_and_rig_json';

export type Character3DMotionSource =
  | 'local_structured_text_to_motion'
  | 'non_production_test_fixture'
  | 'cloud_verified_motion_provider';

export type Character3DFixtureScenario =
  | 'compliant'
  | 'bone_cycle_defect'
  | 'missing_humanoid_bones_defect'
  | 'retargeting_mismatch_defect'
  | 'root_motion_drift_defect';

export type UnityHumanoidBoneSlot =
  | 'Hips'
  | 'Spine'
  | 'Chest'
  | 'Neck'
  | 'Head'
  | 'LeftUpperArm'
  | 'LeftLowerArm'
  | 'LeftHand'
  | 'RightUpperArm'
  | 'RightLowerArm'
  | 'RightHand'
  | 'LeftUpperLeg'
  | 'LeftLowerLeg'
  | 'LeftFoot'
  | 'RightUpperLeg'
  | 'RightLowerLeg'
  | 'RightFoot';

export interface Character3DVec3 {
  x: number;
  y: number;
  z: number;
}

export interface Character3DBone {
  boneId: string;
  name: string;
  parentBoneId: string | null;
  unityPath: string;
  humanoidSlot: UnityHumanoidBoneSlot | null;
  bindPosition: Character3DVec3;
  bindEulerDeg: Character3DVec3;
  lengthMeters: number;
  colorHex: string;
}

export type Character3DHumanoidBoneMap = Partial<Record<UnityHumanoidBoneSlot, string>>;

export interface Character3DSkeletonMetadata {
  skeletonTemplateName: string;
  unitScaleMetersPerUnit: number;
  estimatedHeightMeters: number;
  unityAvatarAnimationType: 2 | 3; // 3 = Humanoid, 2 = Generic (Unity ModelImporterAnimationType)
  supportedExportFormats: Character3DExportFormat[];
  fbxDisclosure: string;
  referenceVideoToMotionUsed: boolean;
  notes: string;
}

export interface Character3DSkeletonRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  assetId: string;
  skeletonVersion: number;
  dataClassification: 'structured_3d_skeleton';
  motionSource: Character3DMotionSource;
  rigType: Character3DRigType;
  coordinateSpace: 'unity_3d_left_handed_y_up_meters';
  exportFormat: Character3DExportFormat;
  nativeFbxFabricated: boolean;
  bones: Character3DBone[];
  humanoidBoneMap: Character3DHumanoidBoneMap;
  skeletonMetadata: Character3DSkeletonMetadata;
  createdBy: string;
  createdAt: string;
}

export interface Character3DKeyframe {
  timeSec: number;
  boneId: string;
  posX: number;
  posY: number;
  posZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  easing: 'linear' | 'ease_in_out' | 'step';
}

export interface Character3DMotionParams {
  presetName: AnimationPresetName;
  motionIntensity: number;
  strideLengthMeters: number;
  rootMotionMode: Character3DRootMotionMode;
  targetRetargetRigType: Character3DRigType;
  textToMotionPromptSummary: string;
  referenceVideoToMotionRequested: boolean;
}

export interface Character3DRetargetingReport {
  sourceRigType: Character3DRigType;
  targetRigType: Character3DRigType;
  compatible: boolean;
  mappedBones: Array<{ sourceBoneId: string; targetBoneId: string; humanoidSlot: UnityHumanoidBoneSlot | null }>;
  unmappedAnimatedBones: string[];
  missingRequiredHumanoidSlots: UnityHumanoidBoneSlot[];
  warnings: string[];
  summary: string;
}

export interface Character3DMotionClipRecord {
  id: string;
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  skeletonId: string;
  clipName: string;
  presetName: AnimationPresetName;
  rigType: Character3DRigType;
  fps: number;
  durationSec: number;
  loopEnabled: boolean;
  rootMotionMode: Character3DRootMotionMode;
  motionParams: Character3DMotionParams;
  keyframes: Character3DKeyframe[];
  retargetingReport: Character3DRetargetingReport;
  characterReferences: string[];
  revisionNote: string | null;
  createdBy: string;
  createdAt: string;
}

export interface EditCharacter3DClipRevisionInput {
  projectId: string;
  sourceVersionId: string;
  actorMemberId: string;
  fps?: number;
  loopEnabled?: boolean;
  rootMotionMode?: Character3DRootMotionMode;
  keyframeUpdates?: Array<{
    timeSec: number;
    boneId: string;
    rotX: number;
    rotY: number;
    rotZ: number;
    posX?: number;
    posY?: number;
    posZ?: number;
    scaleX?: number;
    scaleY?: number;
    scaleZ?: number;
    easing?: 'linear' | 'ease_in_out' | 'step';
  }>;
  revisionNote: string;
}

export interface RetargetCharacter3DClipInput {
  projectId: string;
  sourceVersionId: string;
  actorMemberId: string;
  targetRigType: Character3DRigType;
  targetBoneMapOverrides?: Record<string, string>;
  revisionNote: string;
}

export interface AnimationStudioWorkspaceSnapshot {
  projectId: string;
  animationProjects: AnimationProjectRecord[];
  tasks: AnimationTaskRecord[];
  jobs: AnimationGenerationJobRecord[];
  versions: AnimationAssetVersionRecord[];
  skeletalRigs: Skeletal2DRigRecord[];
  skeletalClips: Skeletal2DClipRecord[];
  skeletons3d: Character3DSkeletonRecord[];
  motionClips3d: Character3DMotionClipRecord[];
  processingOperations: AssetProcessingOperationRecord[];
  validationRuns: VisualConsistencyRunRecord[];
  unityImports: UnityAssetImportRecord[];
  budget: AnimationCostBudgetRecord;
  providers: CloudGenerationProviderDescriptor[];
  moduleAvailability: AnimationModuleAvailability[];
}

export interface CreateAnimationProjectInput {
  projectId: string;
  actorMemberId: string;
  name: string;
  description?: string;
  unityTargetDir?: string;
  defaultProfileId?: string | null;
}

export interface CreateAnimationTaskInput {
  projectId: string;
  animationProjectId: string;
  actorMemberId: string;
  agentId?: string | null;
  title: string;
  animationType: AnimationType;
  presetName?: AnimationPresetName;
  contractId: string;
  providerId: string;
  frameCount?: number;
  fps?: number;
  widthPx?: number;
  heightPx?: number;
  loopEnabled?: boolean;
  seed?: number | null;
  costLimitUsd?: number | null;
  idempotencyKey?: string;
  fixtureScenario?:
    | 'compliant'
    | 'palette_deviation'
    | 'silhouette_deviation'
    | 'frame_alignment_drift'
    | 'technical_defect';
  skeletalFixtureScenario?: SkeletalFixtureScenario;
  rigType3d?: Character3DRigType;
  rootMotionMode3d?: Character3DRootMotionMode;
  durationSec3d?: number;
  requestReferenceVideoToMotion?: boolean;
  character3dFixtureScenario?: Character3DFixtureScenario;
}

export interface ApproveAnimationJobInput {
  projectId: string;
  jobId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  decision: 'approve' | 'reject';
  note?: string;
}

export interface CancelAnimationJobInput {
  projectId: string;
  jobId: string;
  actorMemberId: string;
  reason?: string;
}

export interface ReplayAnimationProcessingInput {
  projectId: string;
  sourceVersionId: string;
  actorMemberId: string;
  targetWidthPx?: number;
  targetHeightPx?: number;
  fps?: number;
  loopEnabled?: boolean;
  pivotX?: number;
  pivotY?: number;
  removeBackgroundColorHex?: string | null;
}

export interface CreateFrameRevisionInput {
  projectId: string;
  sourceVersionId: string;
  actorMemberId: string;
  frameIndex: number;
  offsetX?: number;
  offsetY?: number;
  tintHex?: string | null;
  adjustmentNote: string;
}

export interface RunVisualConsistencyInput {
  projectId: string;
  assetVersionId: string;
  actorMemberId: string;
  referenceVersionPathOverride?: string | null;
}

export interface ReviewAnimationVersionInput {
  projectId: string;
  assetVersionId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  decision: 'approved' | 'rejected';
  note?: string;
}

export interface PlanUnityImportInput {
  projectId: string;
  assetVersionId: string;
  actorMemberId: string;
  destinationDir: string;
  pixelsPerUnit?: number;
  filterMode?: 'Point' | 'Bilinear' | 'Trilinear';
  fps?: number;
  loopTime?: boolean;
}

export interface ApproveUnityImportInput {
  projectId: string;
  importId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
  decision: 'approve' | 'reject';
  allowOverwrite?: boolean;
}

export interface RollbackUnityImportInput {
  projectId: string;
  importId: string;
  actorMemberId: string;
  actorType?: 'human' | 'agent';
}

export interface UpdateAnimationBudgetInput {
  projectId: string;
  actorMemberId: string;
  perJobLimitUsd: number;
  projectBudgetLimitUsd: number;
  userQuotaLimitUsd?: number | null;
  warningThresholdPct?: number;
}

export * from './tokenTypes';
export * from './unityTypes';
export * from './identityAndMindTypes';
