import { z } from 'zod';

const safeRelativePath = z
  .string()
  .min(1, 'Path is required')
  .max(512, 'Path exceeds maximum length')
  .refine((val) => !val.includes('\0'), 'Path contains null byte')
  .refine((val) => !/^[a-zA-Z]:/.test(val) && !val.startsWith('/') && !val.startsWith('\\'), 'Path must be relative to project root');

const safeGitRefName = z
  .string()
  .min(1, 'Branch name is required')
  .max(120, 'Branch name is too long')
  .refine((val) => !val.startsWith('-'), 'Branch name cannot start with a hyphen')
  .refine((val) => !/\s|\.\.|~|\^|:|\?|\*|\[|\\/.test(val), 'Branch name contains invalid Git ref characters');

export const RegisterProjectSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required').max(120),
  rootPath: z
    .string()
    .trim()
    .min(2, 'Local filesystem path is required')
    .max(512)
    .refine((val) => !val.includes('\0'), 'Invalid path characters'),
  engineType: z.enum(['unity', 'unreal', 'custom']).optional(),
});

export const ProjectIdSchema = z.object({
  projectId: z.string().min(1).max(128),
});

export const ReadFileSchema = z.object({
  projectId: z.string().min(1).max(128),
  relativePath: safeRelativePath,
});

export const SaveFileSchema = z.object({
  projectId: z.string().min(1).max(128),
  relativePath: safeRelativePath,
  content: z.string().max(5_000_000, 'File exceeds 5MB editor safety cap'),
  expectedSha256: z.string().length(64).optional(),
});

export const CreateFileSchema = z.object({
  projectId: z.string().min(1).max(128),
  relativePath: safeRelativePath,
  kind: z.enum(['file', 'directory']),
  initialContent: z.string().max(1_000_000).optional(),
});

export const RenameFileSchema = z.object({
  projectId: z.string().min(1).max(128),
  oldPath: safeRelativePath,
  newPath: safeRelativePath,
});

export const SearchFilesSchema = z.object({
  projectId: z.string().min(1).max(128),
  query: z.string().trim().min(1).max(200),
});

export const SendMessageSchema = z.object({
  projectId: z.string().min(1).max(128),
  conversationId: z.string().min(1).max(128),
  prompt: z.string().trim().min(1, 'Message cannot be empty').max(32_000),
  referencedFiles: z.array(safeRelativePath).max(25),
  model: z.string().min(1).max(100),
});

export const DecisionSchema = z.object({
  id: z.string().min(1).max(128),
  decision: z.enum(['approve', 'reject']),
});

export const GitCommitSchema = z.object({
  projectId: z.string().min(1).max(128),
  message: z.string().trim().min(1, 'Commit message is required').max(500),
  files: z.array(safeRelativePath).optional(),
});

export const GitCreateBranchSchema = z.object({
  projectId: z.string().min(1).max(128),
  branchName: safeGitRefName,
  checkout: z.boolean(),
});

export const GitCheckoutBranchSchema = z.object({
  projectId: z.string().min(1).max(128),
  branchName: safeGitRefName,
});

export const GitRevertSchema = z.object({
  projectId: z.string().min(1).max(128),
  commitHash: z.string().regex(/^[0-9a-f]{7,40}$/i, 'Invalid commit hash'),
});

const safeGitRemoteName = z
  .string()
  .trim()
  .min(1, 'Remote name is required')
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Remote name may only contain letters, numbers, dots, underscores, and hyphens');

export const GitSetRemoteSchema = z.object({
  projectId: z.string().min(1).max(128),
  remoteName: safeGitRemoteName.default('origin'),
  remoteUrl: z
    .string()
    .trim()
    .min(1, 'Remote URL is required')
    .max(500)
    .refine((val) => !val.includes('\0'), 'Remote URL contains invalid characters')
    .refine((val) => !val.startsWith('-'), 'Remote URL cannot start with a hyphen'),
});

export const GitFetchSchema = z.object({
  projectId: z.string().min(1).max(128),
  remoteName: safeGitRemoteName.optional().default('origin'),
});

export const GitPullSchema = z.object({
  projectId: z.string().min(1).max(128),
  remoteName: safeGitRemoteName.optional().default('origin'),
  approved: z.literal(true, {
    message: 'Explicit user approval is required before running git pull.',
  }),
});

export const GitPushSchema = z.object({
  projectId: z.string().min(1).max(128),
  remoteName: safeGitRemoteName.optional().default('origin'),
  setUpstream: z.boolean().optional().default(true),
  approved: z.literal(true, {
    message: 'Explicit user approval is required before running git push.',
  }),
});

export const GitMarkConflictResolvedSchema = z.object({
  projectId: z.string().min(1).max(128),
  relativePath: safeRelativePath,
});

export const GitAbortMergeSchema = z.object({
  projectId: z.string().min(1).max(128),
  approved: z.literal(true, {
    message: 'Explicit user approval is required before aborting a merge.',
  }),
});

export const RestoreSnapshotSchema = z.object({
  snapshotId: z.string().min(1).max(128),
});

export const RestoreTaskSchema = z.object({
  taskId: z.string().min(1).max(128),
});

// --- Desktop Auto-Updater Schemas (Explicit Approval Required for Download & Install) ---

export const AppUpdateCheckSchema = z.object({
  manual: z.boolean().optional().default(true),
});

export const AppUpdateDownloadSchema = z.object({
  approved: z.literal(true, {
    message: 'Explicit user approval is required before downloading an application update.',
  }),
});

export const AppUpdateInstallSchema = z.object({
  approved: z.literal(true, {
    message: 'Explicit user approval is required before installing an application update.',
  }),
  mode: z.enum(['restart_now', 'install_on_quit']).optional().default('restart_now'),
  createDbBackup: z.boolean().optional().default(true),
});

export const AppUpdateOpenReleasePageSchema = z.object({
  url: z.string().trim().max(500).optional(),
});

// --- Multi-Agent Team Collaboration Schemas ---

const TeamRoleEnum = z.enum(['owner', 'lead', 'developer', 'reviewer']);
const AgentStatusEnum = z.enum(['idle', 'analyzing', 'proposing', 'syncing', 'offline']);
const KnowledgeCategoryEnum = z.enum([
  'architecture',
  'gameplay_rule',
  'unity_convention',
  'agent_decision',
  'known_issue',
]);
const SyncDirectionEnum = z.enum(['pull', 'push', 'bidirectional', 'conflict_check']);

export const CreateTeamSchema = z.object({
  projectId: z.string().min(1).max(128),
  name: z.string().trim().min(2, 'Team name must be at least 2 characters').max(100),
  description: z.string().trim().max(500).optional().default(''),
  hostedRepoUrl: z.string().trim().max(400).optional().default(''),
  defaultBranch: safeGitRefName.optional().default('main'),
  syncHubUrl: z.string().trim().max(400).optional().default(''),
  ownerDisplayName: z.string().trim().min(1, 'Display name is required').max(80),
  ownerEmail: z.string().trim().email('Valid email address is required').max(160),
});

export const UpdateTeamHostingSchema = z.object({
  teamId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  hostedRepoUrl: z.string().trim().max(400),
  defaultBranch: safeGitRefName,
  syncHubUrl: z.string().trim().max(400),
  autoSyncEnabled: z.boolean(),
  requireLockForSceneAssets: z.boolean(),
});

export const AddTeamMemberSchema = z.object({
  teamId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  displayName: z.string().trim().min(2, 'Member name is required').max(80),
  email: z.string().trim().email('Valid email address is required').max(160),
  role: TeamRoleEnum,
  specialty: z.string().trim().min(1, 'Specialty is required').max(100),
  agentName: z.string().trim().min(2, 'Agent name is required').max(80),
  agentModel: z.string().trim().min(1).max(100),
  activeBranch: safeGitRefName.optional(),
});

export const UpdateTeamMemberSchema = z.object({
  teamId: z.string().min(1).max(128),
  memberId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  role: TeamRoleEnum.optional(),
  agentStatus: AgentStatusEnum.optional(),
  agentModel: z.string().trim().min(1).max(100).optional(),
  activeBranch: safeGitRefName.optional(),
  activeTask: z.string().trim().max(240).optional(),
});

export const RemoveTeamMemberSchema = z.object({
  teamId: z.string().min(1).max(128),
  memberId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
});

export const SetFileClaimSchema = z.object({
  teamId: z.string().min(1).max(128),
  memberId: z.string().min(1).max(128),
  relativePath: safeRelativePath,
  action: z.enum(['claim', 'release']),
});

export const CreateKnowledgeSchema = z.object({
  teamId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  category: KnowledgeCategoryEnum,
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(140),
  content: z.string().trim().min(5, 'Knowledge content is required').max(6000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  relatedFiles: z.array(safeRelativePath).max(12),
  sourceOrigin: z.enum(['human', 'agent']),
  pinned: z.boolean().optional(),
});

export const KnowledgeActionSchema = z.object({
  teamId: z.string().min(1).max(128),
  entryId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
});

export const RunTeamSyncSchema = z.object({
  teamId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  memberId: z.string().min(1).max(128),
  direction: SyncDirectionEnum,
  branchName: safeGitRefName.optional(),
  pendingApprovalPaths: z.array(safeRelativePath).max(50).optional(),
  note: z.string().trim().max(300).optional(),
});

// --- Deterministic Agent Execution Framework Schemas (v1.2.0) ---

export const ExecutionModeEnum = z.enum(['flexible', 'controlled', 'strict_deterministic']);

export const ExecutionOperationKindEnum = z.enum([
  'file_read',
  'file_create',
  'file_modify',
  'file_delete',
  'file_rename',
  'config_change',
  'shell_command',
  'dependency_install',
  'git_commit',
  'git_branch',
  'git_revert',
]);

export const SetExecutionModeSchema = z.object({
  projectId: z.string().min(1).max(128),
  mode: ExecutionModeEnum,
});

export const ExecutionValidationCriterionSchema = z.object({
  id: z.string().min(1).max(128),
  label: z.string().trim().min(2).max(200),
  kind: z.enum([
    'file_exists',
    'file_contains',
    'file_not_exists',
    'sha256_matches',
    'no_unexpected_changes',
    'command_test',
  ]),
  targetPath: safeRelativePath.optional(),
  expectedValue: z.string().max(4000).optional(),
  command: z.string().trim().min(1).max(200).optional(),
  args: z.array(z.string().max(240)).max(24).optional(),
  mandatory: z.boolean().optional(),
});

export const CreateExecutionStepSchema = z.object({
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().min(2).max(1000),
  operationType: ExecutionOperationKindEnum,
  toolName: z.string().trim().min(1).max(80).optional(),
  targetPath: z.string().min(1).max(500),
  secondaryPath: z.string().min(1).max(500).optional(),
  proposedContent: z.string().max(2_000_000).optional(),
  commandArgs: z.array(z.string().max(240)).max(24).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export const ExecutionProviderIdEnum = z.enum(['native_gemini', 'orca_gemini']);

export const CreateExecutionTaskSchema = z.object({
  projectId: z.string().min(1).max(128),
  agentId: z.string().trim().min(1).max(128),
  userId: z.string().trim().min(1).max(128),
  memberId: z.string().trim().min(1).max(128).optional(),
  objective: z.string().trim().min(3).max(600),
  executionMode: ExecutionModeEnum.optional(),
  executionProvider: ExecutionProviderIdEnum.optional(),
  providerWorktreeId: z.string().trim().min(1).max(128).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  promptVersion: z.string().trim().min(1).max(64).optional(),
  allowedOperations: z.array(ExecutionOperationKindEnum).max(20).optional(),
  restrictedOperations: z.array(ExecutionOperationKindEnum).max(20).optional(),
  targetFiles: z.array(z.string().min(1).max(500)).min(1).max(40),
  steps: z.array(CreateExecutionStepSchema).min(1).max(30),
  validationCriteria: z.array(ExecutionValidationCriterionSchema).max(20).optional(),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const ApproveExecutionPlanSchema = z.object({
  taskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  decision: z.enum(['approve', 'reject']),
  approvedStepIds: z.array(z.string().min(1).max(128)).max(30).optional(),
  sensitiveApprovalStepIds: z.array(z.string().min(1).max(128)).max(30).optional(),
  reason: z.string().trim().max(400).optional(),
});

export const ExecuteExecutionTaskSchema = z.object({
  taskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  stopAfterOneStep: z.boolean().optional(),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const RevalidateExecutionTaskSchema = z.object({
  taskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  resolution: z.enum(['rebaseline', 'cancel']),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const RollbackExecutionTaskSchema = z.object({
  taskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const ReplayExecutionTaskSchema = z.object({
  sourceTaskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  replayMode: z.enum(['deterministic_replay', 'gemini_reexecute']).optional(),
  reauthorizedStepIds: z.array(z.string().min(1).max(128)).max(30).optional(),
  proposedSteps: z.array(CreateExecutionStepSchema).min(1).max(30).optional(),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const CancelExecutionTaskSchema = z.object({
  taskId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  reason: z.string().trim().max(400).optional(),
});

export const SetDefaultExecutionProviderSchema = z.object({
  projectId: z.string().min(1).max(128),
  providerId: ExecutionProviderIdEnum,
});

export const CreateWorktreeSchema = z.object({
  projectId: z.string().min(1).max(128),
  userId: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128).optional(),
  taskId: z.string().trim().min(1).max(128).optional(),
  agentId: z.string().trim().min(1).max(128).optional(),
  executionProvider: ExecutionProviderIdEnum.optional(),
  branchName: safeGitRefName,
  worktreeName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Worktree name may contain only letters, numbers, dots, underscores, and hyphens')
    .optional(),
  baseCommit: z.string().regex(/^[0-9a-f]{7,40}$/i, 'Invalid base commit hash').optional(),
});

export const RemoveWorktreeSchema = z.object({
  projectId: z.string().min(1).max(128),
  worktreeId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
});

export const SwitchTaskProviderSchema = z.object({
  taskId: z.string().min(1).max(128),
  targetProvider: ExecutionProviderIdEnum,
  actorMemberId: z.string().min(1).max(128),
  reason: z.string().trim().max(400).optional(),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

export const DetectExternalChangesSchema = z.object({
  taskId: z.string().min(1).max(128),
  virtualFiles: z.record(z.string(), z.string()).optional(),
});

// --- Project Art Direction System Schemas (Global Phase 3) ---

export const ArtDirectionRuleClassificationEnum = z.enum([
  'mandatory',
  'preferred',
  'optional',
  'category',
  'technical',
]);

export const ArtProductionCategoryEnum = z.enum([
  'character',
  'environment',
  'prop',
  '2d_animation',
  '2d_skeletal',
  '3d_animation',
  'vfx',
  'ui_art',
]);

export const ReferenceAssetKindEnum = z.enum([
  'character_sheet',
  'character_turnaround',
  'character_pose',
  'environment',
  'prop',
  'color_palette',
  'material',
  'animation',
  'vfx',
  'ui',
  'approved_production_asset',
  'user_reference',
]);

export const ReferenceRoleEnum = z.enum([
  'character_identity',
  'art_style',
  'color',
  'composition',
  'motion',
  'material',
  'environment',
  'shape_silhouette',
]);

export const ArtDirectionRuleSchema = z.object({
  id: z.string().trim().min(1).max(120),
  classification: ArtDirectionRuleClassificationEnum,
  category: z.union([ArtProductionCategoryEnum, z.literal('global')]),
  key: z.string().trim().min(1).max(120),
  statement: z.string().trim().min(1).max(600),
  requiredCapability: z.string().trim().max(120).nullable().optional(),
});

export const ProfileOverrideRuleSchema = z.object({
  ruleKey: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(400),
  rationale: z.string().trim().max(400),
});

export const SaveArtBibleDraftSchema = z.object({
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(160).optional(),
  summary: z.string().trim().min(1).max(500),
  sections: z.record(z.string(), z.record(z.string(), z.unknown())),
  rules: z.array(ArtDirectionRuleSchema).max(200),
});

export const ApproveArtBibleVersionSchema = z.object({
  projectId: z.string().min(1).max(128),
  versionNumber: z.number().int().min(1).max(10_000),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  approvalNote: z.string().trim().max(500).optional(),
});

export const CreateReferenceAssetSchema = z.object({
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(160),
  assetKind: ReferenceAssetKindEnum,
  role: ReferenceRoleEnum,
  characterId: z.string().trim().max(128).nullable().optional(),
  relativePath: z.string().trim().max(500).nullable().optional(),
  sourceOrigin: z.enum(['user_upload', 'project_file', 'promoted_production']),
  contentBase64OrText: z.string().max(4_000_000).optional(),
  fileHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  mimeType: z.string().trim().max(120).nullable().optional(),
  byteSize: z.number().int().min(0).max(50_000_000).optional(),
  previewDataUrl: z.string().max(2_000_000).nullable().optional(),
  notes: z.string().trim().max(1000).optional(),
  promotedFromAssetId: z.string().trim().max(128).nullable().optional(),
});

export const ApproveReferenceAssetSchema = z.object({
  projectId: z.string().min(1).max(128),
  referenceId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  decision: z.enum(['approved', 'rejected']),
});

export const UpsertCharacterProfileSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1200),
  frontRefId: z.string().trim().max(128).nullable().optional(),
  sideRefId: z.string().trim().max(128).nullable().optional(),
  backRefId: z.string().trim().max(128).nullable().optional(),
  referenceIds: z.array(z.string().min(1).max(128)).max(50),
  styleReferenceIds: z.array(z.string().min(1).max(128)).max(30).optional(),
  colorPalette: z.array(z.string().trim().min(1).max(60)).max(32),
  appearanceAttributes: z.record(z.string(), z.string().max(300)).optional(),
  clothingEquipment: z.string().trim().max(600).optional(),
  proportions: z.string().trim().max(400).optional(),
  distinctiveFeatures: z.string().trim().max(600).optional(),
  approve: z.boolean().optional(),
  actorType: z.enum(['human', 'agent']).optional(),
});

export const UpsertArtDirectionProfileSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  category: ArtProductionCategoryEnum,
  name: z.string().trim().min(1).max(160),
  referenceIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  technicalRequirements: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  generationRequirements: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  processingRules: z.array(z.string().trim().max(240)).max(30).optional(),
  validationCriteria: z.array(z.string().trim().max(240)).max(30).optional(),
  exportRequirements: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  categoryOverrides: z.array(ProfileOverrideRuleSchema).max(30).optional(),
  approve: z.boolean().optional(),
  actorType: z.enum(['human', 'agent']).optional(),
});

export const SaveAssetRecipeSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(160),
  assetCategory: ArtProductionCategoryEnum,
  assetType: z.string().trim().min(1).max(120),
  profileId: z.string().trim().max(128).nullable().optional(),
  supportedProviders: z.array(z.string().trim().max(120)).max(20).optional(),
  requiredCapabilities: z.array(z.string().trim().max(120)).max(30).optional(),
  requiredReferenceRoles: z.array(ReferenceRoleEnum).max(16).optional(),
  generationSettings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  promptTemplate: z.string().trim().min(1).max(2000),
  negativePromptTemplate: z.string().trim().max(1000).nullable().optional(),
  processingPipeline: z.array(z.string().trim().max(200)).max(30).optional(),
  validationCriteria: z.array(z.string().trim().max(240)).max(30).optional(),
  exportConfig: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  unityImportSettings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  approve: z.boolean().optional(),
  actorType: z.enum(['human', 'agent']).optional(),
});

export const CompileAssetContractSchema = z.object({
  projectId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  agentId: z.string().trim().max(128).nullable().optional(),
  assetId: z.string().trim().min(1).max(160),
  assetCategory: ArtProductionCategoryEnum,
  assetType: z.string().trim().min(1).max(120),
  profileId: z.string().min(1).max(128),
  recipeId: z.string().trim().max(128).nullable().optional(),
  characterId: z.string().trim().max(128).nullable().optional(),
  referenceIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  targetProviderId: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(2000),
  negativePrompt: z.string().trim().max(1000).nullable().optional(),
  targetDirectories: z.array(z.string().trim().min(1).max(300)).max(16).optional(),
  costLimitUsd: z.number().min(0).max(100_000).nullable().optional(),
  extraRequiredCapabilities: z.array(z.string().trim().max(120)).max(20).optional(),
  requestedOverrides: z.array(ProfileOverrideRuleSchema).max(20).optional(),
});

export const ApproveAssetContractSchema = z.object({
  projectId: z.string().min(1).max(128),
  contractId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  authorizeUnsupportedAlternative: z.boolean().optional(),
  alternativeNote: z.string().trim().max(500).optional(),
});

// --- Global Phase 4: Animation Art Studio, Validator, Lineage & Unity 2D Import Schemas ---

export const AnimationTypeEnum = z.enum(['2d_frame_by_frame', '2d_skeletal', '3d_character', 'vfx_environment']);

export const AnimationPresetEnum = z.enum([
  'idle',
  'walk',
  'run',
  'attack',
  'jump',
  'fall',
  'hit',
  'death',
  'interaction',
  'custom',
]);

export const FixtureScenarioEnum = z.enum([
  'compliant',
  'palette_deviation',
  'silhouette_deviation',
  'frame_alignment_drift',
  'technical_defect',
]);

export const CreateAnimationProjectSchema = z.object({
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional(),
  unityTargetDir: z.string().trim().min(1).max(300).optional(),
  defaultProfileId: z.string().trim().max(128).nullable().optional(),
});

export const SkeletalFixtureScenarioEnum = z.enum([
  'compliant',
  'bone_cycle_defect',
  'orphan_bone_defect',
  'corrupted_layer_defect',
  'palette_deviation',
]);

export const Character3DRigTypeEnum = z.enum(['humanoid', 'generic']);

export const Character3DRootMotionModeEnum = z.enum([
  'in_place',
  'apply_root_motion',
  'bake_into_pose',
]);

export const Character3DFixtureScenarioEnum = z.enum([
  'compliant',
  'bone_cycle_defect',
  'missing_humanoid_bones_defect',
  'retargeting_mismatch_defect',
  'root_motion_drift_defect',
]);

export const CreateAnimationTaskSchema = z.object({
  projectId: z.string().min(1).max(128),
  animationProjectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  agentId: z.string().trim().max(128).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  animationType: AnimationTypeEnum,
  presetName: AnimationPresetEnum.optional(),
  contractId: z.string().min(1).max(128),
  providerId: z.string().trim().min(1).max(120),
  frameCount: z.number().int().min(1).max(60).optional(),
  fps: z.number().int().min(1).max(60).optional(),
  widthPx: z.number().int().min(16).max(1024).optional(),
  heightPx: z.number().int().min(16).max(1024).optional(),
  loopEnabled: z.boolean().optional(),
  seed: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
  costLimitUsd: z.number().min(0).max(100_000).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  fixtureScenario: FixtureScenarioEnum.optional(),
  skeletalFixtureScenario: SkeletalFixtureScenarioEnum.optional(),
  rigType3d: Character3DRigTypeEnum.optional(),
  rootMotionMode3d: Character3DRootMotionModeEnum.optional(),
  durationSec3d: z.number().min(0.25).max(30).optional(),
  requestReferenceVideoToMotion: z.boolean().optional(),
  character3dFixtureScenario: Character3DFixtureScenarioEnum.optional(),
});

export const ApproveAnimationJobSchema = z.object({
  projectId: z.string().min(1).max(128),
  jobId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).optional(),
});

export const CancelAnimationJobSchema = z.object({
  projectId: z.string().min(1).max(128),
  jobId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  reason: z.string().trim().max(400).optional(),
});

export const ReplayAnimationProcessingSchema = z.object({
  projectId: z.string().min(1).max(128),
  sourceVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  targetWidthPx: z.number().int().min(16).max(1024).optional(),
  targetHeightPx: z.number().int().min(16).max(1024).optional(),
  fps: z.number().int().min(1).max(60).optional(),
  loopEnabled: z.boolean().optional(),
  pivotX: z.number().min(0).max(1).optional(),
  pivotY: z.number().min(0).max(1).optional(),
  removeBackgroundColorHex: z
    .string()
    .regex(/^#?[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

export const CreateFrameRevisionSchema = z.object({
  projectId: z.string().min(1).max(128),
  sourceVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  frameIndex: z.number().int().min(0).max(100),
  offsetX: z.number().int().min(-256).max(256).optional(),
  offsetY: z.number().int().min(-256).max(256).optional(),
  tintHex: z
    .string()
    .regex(/^#?[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
  adjustmentNote: z.string().trim().min(1).max(400),
});

export const RunVisualConsistencySchema = z.object({
  projectId: z.string().min(1).max(128),
  assetVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  referenceVersionPathOverride: z.string().trim().max(500).nullable().optional(),
});

export const ReviewAnimationVersionSchema = z.object({
  projectId: z.string().min(1).max(128),
  assetVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(500).optional(),
});

export const PlanUnityImportSchema = z.object({
  projectId: z.string().min(1).max(128),
  assetVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  destinationDir: z.string().trim().min(1).max(300),
  pixelsPerUnit: z.number().int().min(1).max(1024).optional(),
  filterMode: z.enum(['Point', 'Bilinear', 'Trilinear']).optional(),
  fps: z.number().int().min(1).max(60).optional(),
  loopTime: z.boolean().optional(),
});

export const ApproveUnityImportSchema = z.object({
  projectId: z.string().min(1).max(128),
  importId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
  decision: z.enum(['approve', 'reject']),
  allowOverwrite: z.boolean().optional(),
});

export const RollbackUnityImportSchema = z.object({
  projectId: z.string().min(1).max(128),
  importId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  actorType: z.enum(['human', 'agent']).optional(),
});

export const UpdateAnimationBudgetSchema = z.object({
  projectId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  perJobLimitUsd: z.number().min(0).max(100_000),
  projectBudgetLimitUsd: z.number().min(0).max(1_000_000),
  userQuotaLimitUsd: z.number().min(0).max(100_000).nullable().optional(),
  warningThresholdPct: z.number().int().min(10).max(100).optional(),
});

// --- Global Phase 5: 2D Skeletal Motion Editing Schema ---

export const SkeletalKeyframePatchSchema = z.object({
  timeSec: z.number().min(0).max(60),
  boneId: z.string().trim().min(1).max(80),
  rotationDeg: z.number().min(-360).max(360),
  x: z.number().min(-512).max(512).optional(),
  y: z.number().min(-512).max(512).optional(),
  scaleX: z.number().min(0.1).max(4).optional(),
  scaleY: z.number().min(0.1).max(4).optional(),
  easing: z.enum(['linear', 'ease_in_out', 'step']).optional(),
});

export const SkeletalLayerPatchSchema = z.object({
  layerId: z.string().trim().min(1).max(80),
  zOrder: z.number().int().min(-100).max(100).optional(),
  visible: z.boolean().optional(),
  boneId: z.string().trim().min(1).max(80).optional(),
  offsetX: z.number().min(-512).max(512).optional(),
  offsetY: z.number().min(-512).max(512).optional(),
});

export const EditSkeletalClipRevisionSchema = z.object({
  projectId: z.string().min(1).max(128),
  sourceVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  fps: z.number().int().min(1).max(60).optional(),
  loopEnabled: z.boolean().optional(),
  keyframeUpdates: z.array(SkeletalKeyframePatchSchema).max(128).optional(),
  layerUpdates: z.array(SkeletalLayerPatchSchema).max(32).optional(),
  revisionNote: z.string().trim().min(1).max(400),
});

// --- Global Phase 6: 3D Character Animation Motion Editing & Retargeting Schemas ---

export const Character3DKeyframePatchSchema = z.object({
  timeSec: z.number().min(0).max(60),
  boneId: z.string().trim().min(1).max(80),
  rotX: z.number().min(-360).max(360),
  rotY: z.number().min(-360).max(360),
  rotZ: z.number().min(-360).max(360),
  posX: z.number().min(-100).max(100).optional(),
  posY: z.number().min(-100).max(100).optional(),
  posZ: z.number().min(-100).max(100).optional(),
  scaleX: z.number().min(0.1).max(4).optional(),
  scaleY: z.number().min(0.1).max(4).optional(),
  scaleZ: z.number().min(0.1).max(4).optional(),
  easing: z.enum(['linear', 'ease_in_out', 'step']).optional(),
});

export const EditCharacter3DClipRevisionSchema = z.object({
  projectId: z.string().min(1).max(128),
  sourceVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  fps: z.number().int().min(1).max(60).optional(),
  loopEnabled: z.boolean().optional(),
  rootMotionMode: Character3DRootMotionModeEnum.optional(),
  keyframeUpdates: z.array(Character3DKeyframePatchSchema).max(256).optional(),
  revisionNote: z.string().trim().min(1).max(400),
});

export const RetargetCharacter3DClipSchema = z.object({
  projectId: z.string().min(1).max(128),
  sourceVersionId: z.string().min(1).max(128),
  actorMemberId: z.string().min(1).max(128),
  targetRigType: Character3DRigTypeEnum,
  targetBoneMapOverrides: z.record(z.string().min(1).max(80), z.string().min(1).max(80)).optional(),
  revisionNote: z.string().trim().min(1).max(400),
});

// --- Token Efficiency Optimization & Permanent Benchmark Schemas ---

export const BenchmarkSuiteIdEnum = z.enum([
  'all',
  'A_runtime_agent',
  'B_context_efficiency',
  'C_tool_efficiency',
  'D_blender_workflow',
  'E_unity_workflow',
  'F_team_collaboration',
  'G_development_workflow',
  'H_end_to_end',
]);

export const AgentRoleProfileEnum = z.enum([
  'main_agent',
  'game_design',
  'coding',
  'unity',
  'blender_placeholder',
  'art_asset',
  'verification',
  'team_knowledge',
]);

export const TokenTaskCategoryEnum = z.enum([
  'simple_code_edit',
  'multi_file_change',
  'architecture_question',
  'blender_modeling',
  'blender_rigging',
  'unity_integration',
  'team_handoff',
  'eod_sync',
  'complex_debugging',
  'app_development',
  'recovery_replay',
  'end_to_end',
]);

export const TokenBudgetScopeTypeEnum = z.enum([
  'task',
  'agent_role',
  'project_workflow',
  'team_sync',
  'blender_workflow',
  'unity_workflow',
  'benchmark_run',
]);

export const RunTokenBenchmarkSchema = z.object({
  projectId: z.string().min(1).max(128),
  suiteId: BenchmarkSuiteIdEnum.optional(),
  scenarioIds: z.array(z.string().min(1).max(64)).max(24).optional(),
  mode: z.enum(['baseline', 'optimized', 'both']).optional(),
  label: z.string().trim().min(1).max(120).optional(),
});

export const CompareTokenBenchmarkSchema = z.object({
  baselineRunId: z.string().min(1).max(128),
  optimizedRunId: z.string().min(1).max(128),
});

export const PreviewContextEngineeringSchema = z.object({
  projectId: z.string().min(1).max(128),
  agentRole: AgentRoleProfileEnum,
  taskCategory: TokenTaskCategoryEnum,
  prompt: z.string().trim().min(1).max(4000),
  referencedFiles: z.array(z.string().min(1).max(400)).max(16).optional(),
  resumedSession: z.boolean().optional(),
  highImpact: z.boolean().optional(),
});

export const UpdateTokenBudgetPolicySchema = z.object({
  projectId: z.string().min(1).max(128),
  scopeType: TokenBudgetScopeTypeEnum,
  scopeKey: z.string().trim().min(1).max(120),
  maxInputTokens: z.number().int().min(200).max(500_000),
  maxOutputTokens: z.number().int().min(100).max(100_000),
  maxTotalTokens: z.number().int().min(400).max(600_000),
  warningThresholdPct: z.number().int().min(20).max(100).optional(),
  enforcementMode: z.enum(['warn_only', 'require_approval_on_change']).optional(),
});

export const ExportTokenBenchmarkReportSchema = z.object({
  projectId: z.string().min(1).max(128),
  format: z.enum(['json', 'markdown']),
});

// --- Native Unity CLI & Optional Unity Pipeline Integration Schemas ---

const safeUnityVersion = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .regex(/^[0-9]{4}\.[0-9]+\.[0-9a-zA-Z]+$/, 'Invalid Unity version format');

const safeUnityApprovalId = z
  .string()
  .trim()
  .min(6)
  .max(128)
  .regex(/^uap_[a-zA-Z0-9_-]+$/, 'Invalid Unity approvalId format');

const safeUnityMemberId = z.string().trim().min(1).max(128);

export const UnityOperationKindEnum = z.enum([
  'inspect_environment',
  'inspect_project',
  'open_project',
  'create_project',
  'install_editor',
  'install_modules',
  'build_player',
  'run_tests',
  'recompile_scripts',
  'install_pipeline',
  'invoke_pipeline_command',
  'pipeline_script_eval',
]);

export const UnityApprovableOperationKindEnum = z.enum([
  'open_project',
  'create_project',
  'install_editor',
  'install_modules',
  'build_player',
  'run_tests',
  'recompile_scripts',
  'install_pipeline',
  'invoke_pipeline_command',
]);

export const UnityProjectCreationProfileEnum = z.enum(['minimal_local', 'unity_prepared_local']);

export const UnityListModulesSchema = z
  .object({
    editorVersion: safeUnityVersion,
  })
  .strict();

export const UnityRequestApprovalSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    operationKind: UnityApprovableOperationKindEnum,
    requesterType: z.enum(['human', 'agent', 'external_provider']).optional(),
    requesterId: z.string().trim().min(1).max(128).optional(),
    editorVersion: safeUnityVersion.nullable().optional(),
    targetPath: z
      .string()
      .trim()
      .min(2)
      .max(512)
      .refine((val) => !val.includes('\0'), 'Invalid path')
      .optional(),
    template: z.string().trim().max(80).nullable().optional(),
    creationProfile: UnityProjectCreationProfileEnum.optional(),
    confirmNonEmptyDirectory: z.boolean().optional(),
    allowUnityCloud: z.boolean().optional(),
    version: safeUnityVersion.optional(),
    modules: z
      .array(z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,60}$/i, 'Invalid module identifier'))
      .max(20)
      .optional(),
    target: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, 'Invalid build target').optional(),
    buildProfile: z.string().trim().max(120).nullable().optional(),
    outputPath: safeRelativePath.optional(),
    confirmOverwrite: z.boolean().optional(),
    mode: z.enum(['editmode', 'playmode']).optional(),
    testFilter: z.string().trim().max(160).nullable().optional(),
    packageVersion: z.string().trim().max(40).nullable().optional(),
    allowAgentSkillInstall: z.boolean().optional(),
    group: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/, 'Invalid pipeline command group').optional(),
    command: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/, 'Invalid pipeline command name').optional(),
    args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    timeoutMs: z.number().int().min(5_000).max(1_800_000).optional(),
  })
  .strict();

export const UnityDecideApprovalSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    approvalId: safeUnityApprovalId,
    decision: z.enum(['approve', 'reject']),
    approverMemberId: safeUnityMemberId,
    approveAgentSkillInstall: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const UnityRevokeApprovalSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    approvalId: safeUnityApprovalId,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const UnityOpenProjectSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    editorVersion: safeUnityVersion.nullable().optional(),
    approvalId: safeUnityApprovalId,
  })
  .strict();

export const UnityCreateProjectSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    targetPath: z
      .string()
      .trim()
      .min(2)
      .max(512)
      .refine((val) => !val.includes('\0'), 'Invalid path'),
    template: z.string().trim().max(80).nullable().optional(),
    editorVersion: safeUnityVersion.nullable().optional(),
    creationProfile: UnityProjectCreationProfileEnum.optional(),
    confirmNonEmptyDirectory: z.boolean().optional(),
    allowUnityCloud: z.boolean().optional(),
    approvalId: safeUnityApprovalId,
  })
  .strict();

export const UnityInstallEditorSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    version: safeUnityVersion,
    modules: z
      .array(z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,60}$/i, 'Invalid module identifier'))
      .max(20)
      .optional(),
    approvalId: safeUnityApprovalId,
  })
  .strict();

export const UnityBuildSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    target: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, 'Invalid build target'),
    buildProfile: z.string().trim().max(120).nullable().optional(),
    outputPath: safeRelativePath,
    confirmOverwrite: z.boolean().optional(),
    approvalId: safeUnityApprovalId,
    timeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
  })
  .strict();

export const UnityTestRunSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    mode: z.enum(['editmode', 'playmode']),
    testFilter: z.string().trim().max(160).nullable().optional(),
    approvalId: safeUnityApprovalId,
    timeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
  })
  .strict();

export const UnityRecompileSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    approvalId: safeUnityApprovalId,
  })
  .strict();

export const UnityCancelJobSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    jobId: z.string().trim().min(1).max(128),
  })
  .strict();

export const UnityInstallPipelineSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    packageVersion: z.string().trim().max(40).nullable().optional(),
    allowAgentSkillInstall: z.boolean().optional(),
    approvalId: safeUnityApprovalId,
  })
  .strict();

export const UnityInvokePipelineSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    group: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/, 'Invalid pipeline command group'),
    command: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/, 'Invalid pipeline command name'),
    args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    approvalId: safeUnityApprovalId,
    timeoutMs: z.number().int().min(5_000).max(300_000).optional(),
  })
  .strict();

export const UnityProposeAgentActionSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    operationKind: UnityOperationKindEnum,
    title: z.string().trim().min(2).max(200),
    rationale: z.string().trim().min(2).max(1000),
    parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    affectedFiles: z.array(z.string().max(400)).max(24).optional(),
  })
  .strict();

// --- Phase 4.4: Trusted Identity & Shared Project Mind Schemas ---

export const SharedMindCategoryEnum = z.enum([
  'project_identity_goals',
  'architecture_decisions',
  'game_design_mechanics',
  'art_direction_assets',
  'animation_rigging',
  'unity_engine_config',
  'files_module_relationships',
  'development_standards',
  'active_tasks_ownership',
  'current_project_state',
  'known_bugs_limitations',
  'build_test_history',
  'approval_recovery_history',
  'decisions_rationale',
  'team_knowledge_handoffs',
]);

export const SharedMindKnowledgeKindEnum = z.enum([
  'verified_fact',
  'human_approved_decision',
  'agent_proposal',
  'unverified_hypothesis',
  'superseded',
]);

export const SharedMindSourceRefSchema = z
  .object({
    kind: z.enum(['file', 'git_commit', 'snapshot', 'task', 'approval', 'doc_section', 'test_report']),
    ref: z.string().trim().min(1).max(400),
    label: z.string().trim().max(160).optional(),
  })
  .strict();

export const SharedMindProposeSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    teamId: z.string().min(1).max(128).optional(),
    category: SharedMindCategoryEnum,
    title: z.string().trim().min(2).max(200),
    content: z.string().trim().min(4).max(12_000),
    sourceRefs: z.array(SharedMindSourceRefSchema).max(20).optional(),
    sourceCommit: z.string().trim().max(64).nullable().optional(),
    sourceFileHashes: z.record(z.string().max(300), z.string().max(128)).optional(),
    knowledgeKind: SharedMindKnowledgeKindEnum.optional(),
    publishAsCanonical: z.boolean().optional(),
    idempotencyKey: z.string().trim().min(1).max(160).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
    actorType: z.enum(['human', 'agent']).optional(),
  })
  .strict();

export const SharedMindVerifySchema = z
  .object({
    projectId: z.string().min(1).max(128),
    entryId: z.string().trim().min(1).max(128),
    decision: z.enum(['verify', 'reject']),
    note: z.string().trim().max(600).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
  })
  .strict();

export const SharedMindUpdateSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    entryId: z.string().trim().min(1).max(128),
    baseVersion: z.number().int().min(0).max(1_000_000),
    title: z.string().trim().min(2).max(200),
    content: z.string().trim().min(4).max(12_000),
    sourceRefs: z.array(SharedMindSourceRefSchema).max(20).optional(),
    sourceCommit: z.string().trim().max(64).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(160).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
    actorType: z.enum(['human', 'agent']).optional(),
  })
  .strict();

export const SharedMindResolveConflictSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    conflictId: z.string().trim().min(1).max(128),
    resolution: z.enum(['keep_server', 'accept_incoming', 'merged']),
    mergedTitle: z.string().trim().max(200).optional(),
    mergedContent: z.string().trim().max(12_000).optional(),
    resolutionNote: z.string().trim().max(600).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
  })
  .strict();

export const SharedMindSyncDeltaSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    sinceSeq: z.number().int().min(0).max(10_000_000),
    clientId: z.string().trim().max(128).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
  })
  .strict();

export const SharedMindReconcileOfflineSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    lastAckedSeq: z.number().int().min(0).max(10_000_000),
    actorMemberId: z.string().trim().max(128).optional(),
    queuedOperations: z
      .array(
        z
          .object({
            idempotencyKey: z.string().trim().min(1).max(160),
            operation: z.enum(['propose_entry', 'update_entry', 'verified_project_event']),
            entryId: z.string().trim().max(128).optional(),
            baseVersion: z.number().int().min(0).optional(),
            category: SharedMindCategoryEnum,
            title: z.string().trim().min(2).max(200),
            content: z.string().trim().min(2).max(12_000),
            sourceRefs: z.array(SharedMindSourceRefSchema).max(20).optional(),
            sourceCommit: z.string().trim().max(64).nullable().optional(),
            knowledgeKind: SharedMindKnowledgeKindEnum.optional(),
            queuedAt: z.string().trim().min(1).max(64),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

export const SharedMindEodSyncSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    teamId: z.string().min(1).max(128).optional(),
    summary: z.string().trim().min(4).max(4000),
    completedWork: z.array(z.string().trim().max(400)).max(30).optional(),
    incompleteWork: z.array(z.string().trim().max(400)).max(30).optional(),
    blockers: z.array(z.string().trim().max(400)).max(30).optional(),
    recommendedNextSteps: z.array(z.string().trim().max(400)).max(30).optional(),
    mustNotChange: z.array(z.string().trim().max(400)).max(30).optional(),
    unresolvedQuestions: z.array(z.string().trim().max(400)).max(30).optional(),
    checkpointType: z.enum(['eod_handoff', 'manual', 'recovery']).optional(),
    actorMemberId: z.string().trim().max(128).optional(),
  })
  .strict();

export const SharedMindRetrieveContextSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    query: z.string().trim().max(500).optional(),
    categories: z.array(SharedMindCategoryEnum).max(15).optional(),
    tokenBudget: z.number().int().min(256).max(32_000).optional(),
    includeProposed: z.boolean().optional(),
    actorMemberId: z.string().trim().max(128).optional(),
  })
  .strict();


