import { contextBridge, ipcRenderer } from 'electron';
import type { AgentStreamEventPayload, AppUpdateState, WorkspaceBridgeApi } from '../../shared/types';

/**
 * Secure preload bridge: exposes only explicitly allowlisted IPC methods.
 * Zero Node.js APIs, fs handles, or raw ipcRenderer objects are exposed to the renderer.
 */
const api: WorkspaceBridgeApi = {
  getRuntimeInfo: () => ipcRenderer.invoke('workspace:runtime-info'),
  getAppUpdateState: () => ipcRenderer.invoke('update:get-state'),
  checkForAppUpdates: (options) => ipcRenderer.invoke('update:check', options ?? { manual: true }),
  downloadAppUpdate: (input) => ipcRenderer.invoke('update:download', input),
  installAppUpdate: (input) => ipcRenderer.invoke('update:install', input),
  openAppUpdateReleasePage: (url) => ipcRenderer.invoke('update:open-release-page', { url }),
  subscribeAppUpdate: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => {
      listener(state);
    };
    ipcRenderer.on('workspace:update-state', wrapped);
    return () => {
      ipcRenderer.removeListener('workspace:update-state', wrapped);
    };
  },
  listProjects: () => ipcRenderer.invoke('projects:list'),
  registerProject: (input) => ipcRenderer.invoke('projects:register', input),
  removeProject: (projectId) => ipcRenderer.invoke('projects:remove', { projectId }),
  refreshProject: (projectId) => ipcRenderer.invoke('projects:refresh', { projectId }),
  pickLocalDirectory: () => ipcRenderer.invoke('projects:pick-directory'),
  openProjectInExplorer: (projectId) => ipcRenderer.invoke('projects:open-explorer', { projectId }),

  getFileTree: (projectId) => ipcRenderer.invoke('fs:tree', { projectId }),
  readFile: (projectId, relativePath) => ipcRenderer.invoke('fs:read', { projectId, relativePath }),
  saveFile: (projectId, relativePath, content, expectedSha256) =>
    ipcRenderer.invoke('fs:save', { projectId, relativePath, content, expectedSha256 }),
  createFile: (projectId, relativePath, kind, initialContent) =>
    ipcRenderer.invoke('fs:create', { projectId, relativePath, kind, initialContent }),
  deleteFile: (projectId, relativePath) => ipcRenderer.invoke('fs:delete', { projectId, relativePath }),
  renameFile: (projectId, oldPath, newPath) => ipcRenderer.invoke('fs:rename', { projectId, oldPath, newPath }),
  searchFiles: (projectId, query) => ipcRenderer.invoke('fs:search', { projectId, query }),

  getGeminiStatus: () => ipcRenderer.invoke('agent:status'),
  setGeminiModel: (model) => ipcRenderer.invoke('agent:set-model', model),
  listConversations: (projectId) => ipcRenderer.invoke('conversations:list', { projectId }),
  createConversation: (projectId, title) => ipcRenderer.invoke('conversations:create', { projectId, title }),
  getMessages: (conversationId) => ipcRenderer.invoke('conversations:messages', conversationId),
  sendMessage: (input) => ipcRenderer.invoke('agent:send', input),
  cancelActiveTask: (projectId) => ipcRenderer.invoke('agent:cancel', { projectId }),
  subscribeAgentStream: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AgentStreamEventPayload) => {
      listener(payload);
    };
    ipcRenderer.on('workspace:agent-stream', wrapped);
    return () => {
      ipcRenderer.removeListener('workspace:agent-stream', wrapped);
    };
  },

  listApprovalBatches: (projectId) => ipcRenderer.invoke('approvals:list', { projectId }),
  decideApprovalOperation: (operationId, decision) =>
    ipcRenderer.invoke('approvals:decide-operation', { id: operationId, decision }),
  decideApprovalBatch: (batchId, decision) =>
    ipcRenderer.invoke('approvals:decide-batch', { id: batchId, decision }),

  getGitState: (projectId) => ipcRenderer.invoke('git:state', { projectId }),
  initGitRepo: (projectId) => ipcRenderer.invoke('git:init', { projectId }),
  gitCommit: (projectId, message, files) => ipcRenderer.invoke('git:commit', { projectId, message, files }),
  gitCreateBranch: (projectId, branchName, checkout) =>
    ipcRenderer.invoke('git:create-branch', { projectId, branchName, checkout }),
  gitCheckoutBranch: (projectId, branchName) =>
    ipcRenderer.invoke('git:checkout-branch', { projectId, branchName }),
  gitRevertCommit: (projectId, commitHash) =>
    ipcRenderer.invoke('git:revert-commit', { projectId, commitHash }),
  gitSetRemote: (projectId, remoteName, remoteUrl) =>
    ipcRenderer.invoke('git:set-remote', { projectId, remoteName, remoteUrl }),
  gitFetch: (projectId, remoteName) =>
    ipcRenderer.invoke('git:fetch', { projectId, remoteName }),
  gitPull: (projectId, options) =>
    ipcRenderer.invoke('git:pull', { projectId, remoteName: options?.remoteName, approved: options?.approved }),
  gitPush: (projectId, options) =>
    ipcRenderer.invoke('git:push', {
      projectId,
      remoteName: options?.remoteName,
      setUpstream: options?.setUpstream,
      approved: options?.approved,
    }),
  gitMarkConflictResolved: (projectId, relativePath) =>
    ipcRenderer.invoke('git:mark-conflict-resolved', { projectId, relativePath }),
  gitAbortMerge: (projectId, approved) =>
    ipcRenderer.invoke('git:abort-merge', { projectId, approved }),

  listActivityLogs: (projectId) => ipcRenderer.invoke('history:logs', { projectId }),
  listSnapshots: (projectId) => ipcRenderer.invoke('history:snapshots', { projectId }),
  listGitCheckpoints: (projectId) => ipcRenderer.invoke('history:checkpoints', { projectId }),
  restoreFileSnapshot: (snapshotId) => ipcRenderer.invoke('history:restore-snapshot', { snapshotId }),
  restoreTaskRollback: (taskId) => ipcRenderer.invoke('history:restore-task', { taskId }),

  getTeamWorkspace: (projectId) => ipcRenderer.invoke('team:workspace', { projectId }),
  createTeam: (input) => ipcRenderer.invoke('team:create', input),
  updateTeamHosting: (input) => ipcRenderer.invoke('team:update-hosting', input),
  addTeamMember: (input) => ipcRenderer.invoke('team:add-member', input),
  updateTeamMember: (input) => ipcRenderer.invoke('team:update-member', input),
  removeTeamMember: (teamId, memberId, actorMemberId) =>
    ipcRenderer.invoke('team:remove-member', { teamId, memberId, actorMemberId }),
  setFileClaim: (input) => ipcRenderer.invoke('team:set-claim', input),
  createSharedKnowledge: (input) => ipcRenderer.invoke('team:create-knowledge', input),
  togglePinKnowledge: (teamId, entryId, actorMemberId) =>
    ipcRenderer.invoke('team:toggle-pin-knowledge', { teamId, entryId, actorMemberId }),
  deleteSharedKnowledge: (teamId, entryId, actorMemberId) =>
    ipcRenderer.invoke('team:delete-knowledge', { teamId, entryId, actorMemberId }),
  runTeamSync: (input) => ipcRenderer.invoke('team:sync', input),

  getExecutionWorkspace: (projectId) => ipcRenderer.invoke('execution:workspace', { projectId }),
  setProjectExecutionMode: (projectId, mode) => ipcRenderer.invoke('execution:set-mode', { projectId, mode }),
  createExecutionTask: (input) => ipcRenderer.invoke('execution:create-task', input),
  approveExecutionPlan: (input) => ipcRenderer.invoke('execution:approve-plan', input),
  executeExecutionTask: (input) => ipcRenderer.invoke('execution:execute-task', input),
  revalidateExecutionTask: (input) => ipcRenderer.invoke('execution:revalidate-task', input),
  rollbackExecutionTask: (input) => ipcRenderer.invoke('execution:rollback-task', input),
  replayExecutionTask: (input) => ipcRenderer.invoke('execution:replay-task', input),
  cancelExecutionTask: (input) => ipcRenderer.invoke('execution:cancel-task', input),

  listExecutionProviders: () => ipcRenderer.invoke('execution:providers'),
  setDefaultExecutionProvider: (projectId, providerId) =>
    ipcRenderer.invoke('execution:set-default-provider', { projectId, providerId }),
  listManagedWorktrees: (projectId) => ipcRenderer.invoke('execution:worktrees-list', { projectId }),
  createManagedWorktree: (input) => ipcRenderer.invoke('execution:worktrees-create', input),
  removeManagedWorktree: (input) => ipcRenderer.invoke('execution:worktrees-remove', input),

  getOrcaDiagnostics: () => ipcRenderer.invoke('execution:orca-diagnostics'),
  testOrcaConnection: () => ipcRenderer.invoke('execution:orca-test-connection'),
  openOrcaApp: () => ipcRenderer.invoke('execution:orca-open'),
  switchTaskProvider: (input) => ipcRenderer.invoke('execution:switch-provider', input),
  detectExternalChanges: (taskId, virtualFiles) =>
    ipcRenderer.invoke('execution:detect-external-changes', { taskId, virtualFiles }),

  getArtDirectionWorkspace: (projectId) => ipcRenderer.invoke('art:workspace', { projectId }),
  saveArtBibleDraft: (input) => ipcRenderer.invoke('art:save-bible-draft', input),
  approveArtBibleVersion: (input) => ipcRenderer.invoke('art:approve-bible-version', input),
  createReferenceAsset: (input) => ipcRenderer.invoke('art:create-reference', input),
  approveReferenceAsset: (input) => ipcRenderer.invoke('art:approve-reference', input),
  upsertCharacterProfile: (input) => ipcRenderer.invoke('art:upsert-character', input),
  upsertArtDirectionProfile: (input) => ipcRenderer.invoke('art:upsert-profile', input),
  saveAssetRecipe: (input) => ipcRenderer.invoke('art:save-recipe', input),
  compileAssetContract: (input) => ipcRenderer.invoke('art:compile-contract', input),
  approveAssetContract: (input) => ipcRenderer.invoke('art:approve-contract', input),

  getAnimationStudioWorkspace: (projectId) => ipcRenderer.invoke('animation:workspace', { projectId }),
  createAnimationProject: (input) => ipcRenderer.invoke('animation:create-project', input),
  createAnimationTask: (input) => ipcRenderer.invoke('animation:create-task', input),
  approveAnimationJob: (input) => ipcRenderer.invoke('animation:approve-job', input),
  cancelAnimationJob: (input) => ipcRenderer.invoke('animation:cancel-job', input),
  replayAnimationProcessing: (input) => ipcRenderer.invoke('animation:replay-processing', input),
  createAnimationFrameRevision: (input) => ipcRenderer.invoke('animation:frame-revision', input),
  runVisualConsistencyValidation: (input) => ipcRenderer.invoke('animation:validate-consistency', input),
  reviewAnimationVersion: (input) => ipcRenderer.invoke('animation:review-version', input),
  planUnityAssetImport: (input) => ipcRenderer.invoke('animation:plan-unity-import', input),
  approveUnityAssetImport: (input) => ipcRenderer.invoke('animation:approve-unity-import', input),
  rollbackUnityAssetImport: (input) => ipcRenderer.invoke('animation:rollback-unity-import', input),
  getAssetLineageManifest: (projectId, assetVersionId) =>
    ipcRenderer.invoke('animation:lineage', { projectId, assetVersionId }),
  updateAnimationCostBudget: (input) => ipcRenderer.invoke('animation:update-budget', input),
  createSkeletalClipRevision: (input) => ipcRenderer.invoke('animation:skeletal-revision', input),
  createCharacter3DClipRevision: (input) => ipcRenderer.invoke('animation:character3d-revision', input),
  retargetCharacter3DClip: (input) => ipcRenderer.invoke('animation:character3d-retarget', input),

  getTokenEfficiencyWorkspace: (projectId) => ipcRenderer.invoke('tokens:workspace', { projectId }),
  runTokenBenchmark: (input) => ipcRenderer.invoke('tokens:run-benchmark', input),
  compareTokenBenchmarkRuns: (baselineRunId, optimizedRunId) =>
    ipcRenderer.invoke('tokens:compare-runs', { baselineRunId, optimizedRunId }),
  previewContextEngineering: (input) => ipcRenderer.invoke('tokens:preview-context', input),
  updateTokenBudgetPolicy: (input) => ipcRenderer.invoke('tokens:update-budget', input),
  exportTokenBenchmarkReport: (projectId, format) =>
    ipcRenderer.invoke('tokens:export-report', { projectId, format }),

  getUnityWorkspace: (projectId) => ipcRenderer.invoke('unity:workspace', { projectId }),
  refreshUnityDiagnostics: (projectId) => ipcRenderer.invoke('unity:refresh-diagnostics', { projectId }),
  listUnityModules: (editorVersion) => ipcRenderer.invoke('unity:list-modules', { editorVersion }),
  requestUnityApproval: (input) => ipcRenderer.invoke('unity:request-approval', input),
  decideUnityApproval: (input) => ipcRenderer.invoke('unity:decide-approval', input),
  revokeUnityApproval: (input) => ipcRenderer.invoke('unity:revoke-approval', input),
  openUnityProject: (input) => ipcRenderer.invoke('unity:open-project', input),
  createLocalUnityProject: (input) => ipcRenderer.invoke('unity:create-project', input),
  installUnityEditor: (input) => ipcRenderer.invoke('unity:install-editor', input),
  runUnityBuild: (input) => ipcRenderer.invoke('unity:run-build', input),
  runUnityTests: (input) => ipcRenderer.invoke('unity:run-tests', input),
  recompileUnityScripts: (input) => ipcRenderer.invoke('unity:recompile-scripts', input),
  cancelUnityJob: (projectId, jobId) => ipcRenderer.invoke('unity:cancel-job', { projectId, jobId }),
  installUnityPipeline: (input) => ipcRenderer.invoke('unity:install-pipeline', input),
  invokeUnityPipelineCommand: (input) => ipcRenderer.invoke('unity:invoke-pipeline', input),
  proposeUnityAgentAction: (input) => ipcRenderer.invoke('unity:propose-agent-action', input),

  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  getSharedMindWorkspace: (projectId) => ipcRenderer.invoke('shared-mind:workspace', { projectId }),
  proposeSharedMindEntry: (input) => ipcRenderer.invoke('shared-mind:propose-entry', input),
  verifySharedMindEntry: (input) => ipcRenderer.invoke('shared-mind:verify-entry', input),
  updateSharedMindEntry: (input) => ipcRenderer.invoke('shared-mind:update-entry', input),
  resolveSharedMindConflict: (input) => ipcRenderer.invoke('shared-mind:resolve-conflict', input),
  runSharedMindEodSync: (input) => ipcRenderer.invoke('shared-mind:eod-sync', input),
  retrieveSharedMindContext: (input) => ipcRenderer.invoke('shared-mind:retrieve-context', input),
};

contextBridge.exposeInMainWorld('gamedevBridge', Object.freeze(api));
