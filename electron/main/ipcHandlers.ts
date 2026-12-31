import crypto from 'node:crypto';
import type { IpcMain, BrowserWindow, Dialog, Shell } from 'electron';
import {
  AddTeamMemberSchema,
  AppUpdateCheckSchema,
  AppUpdateDownloadSchema,
  AppUpdateInstallSchema,
  AppUpdateOpenReleasePageSchema,
  ApproveArtBibleVersionSchema,
  ApproveAssetContractSchema,
  ApproveAnimationJobSchema,
  ApproveExecutionPlanSchema,
  ApproveReferenceAssetSchema,
  ApproveUnityImportSchema,
  CancelAnimationJobSchema,
  CancelExecutionTaskSchema,
  CompileAssetContractSchema,
  CreateAnimationProjectSchema,
  CreateAnimationTaskSchema,
  CreateExecutionTaskSchema,
  CreateFileSchema,
  CreateFrameRevisionSchema,
  CreateKnowledgeSchema,
  CreateReferenceAssetSchema,
  CreateTeamSchema,
  CreateWorktreeSchema,
  DecisionSchema,
  DetectExternalChangesSchema,
  EditCharacter3DClipRevisionSchema,
  EditSkeletalClipRevisionSchema,
  ExecuteExecutionTaskSchema,
  GitAbortMergeSchema,
  GitCheckoutBranchSchema,
  GitCommitSchema,
  GitCreateBranchSchema,
  GitFetchSchema,
  GitMarkConflictResolvedSchema,
  GitPullSchema,
  GitPushSchema,
  GitRevertSchema,
  GitSetRemoteSchema,
  KnowledgeActionSchema,
  PlanUnityImportSchema,
  ProjectIdSchema,
  ReadFileSchema,
  RegisterProjectSchema,
  RemoveTeamMemberSchema,
  RemoveWorktreeSchema,
  RenameFileSchema,
  ReplayAnimationProcessingSchema,
  ReplayExecutionTaskSchema,
  RestoreSnapshotSchema,
  RestoreTaskSchema,
  RetargetCharacter3DClipSchema,
  RevalidateExecutionTaskSchema,
  ReviewAnimationVersionSchema,
  RollbackExecutionTaskSchema,
  RollbackUnityImportSchema,
  RunTeamSyncSchema,
  RunVisualConsistencySchema,
  SaveArtBibleDraftSchema,
  SaveAssetRecipeSchema,
  SaveFileSchema,
  SearchFilesSchema,
  SendMessageSchema,
  SetDefaultExecutionProviderSchema,
  SetExecutionModeSchema,
  SetFileClaimSchema,
  SharedMindEodSyncSchema,
  SharedMindProposeSchema,
  SharedMindResolveConflictSchema,
  SharedMindRetrieveContextSchema,
  SharedMindUpdateSchema,
  SharedMindVerifySchema,
  CompareTokenBenchmarkSchema,
  ExportTokenBenchmarkReportSchema,
  PreviewContextEngineeringSchema,
  RunTokenBenchmarkSchema,
  SwitchTaskProviderSchema,
  UnityBuildSchema,
  UnityCancelJobSchema,
  UnityCreateProjectSchema,
  UnityDecideApprovalSchema,
  UnityInstallEditorSchema,
  UnityInstallPipelineSchema,
  UnityInvokePipelineSchema,
  UnityListModulesSchema,
  UnityOpenProjectSchema,
  UnityProposeAgentActionSchema,
  UnityRecompileSchema,
  UnityRequestApprovalSchema,
  UnityRevokeApprovalSchema,
  UnityTestRunSchema,
  UpdateAnimationBudgetSchema,
  UpdateTeamHostingSchema,
  UpdateTeamMemberSchema,
  UpdateTokenBudgetPolicySchema,
  UpsertArtDirectionProfileSchema,
  UpsertCharacterProfileSchema,
} from '../../shared/ipcSchemas';
import { assertTrustedIpcSender } from './ipcSecurity';
import type { DesktopUpdateService } from './updateService';
import type { AppUpdateState, ApprovalBatch, ChatMessage, Conversation } from '../../shared/types';
import { GITHUB_UPDATE_REPO, isAllowedUpdateReleaseUrl } from '../../shared/updateConfig';
import { TrustedIdentityService } from '../../backend/auth/identityService';
import { resolveTrustedDesktopActorMember } from '../../backend/auth/apiSecurity';
import { buildEngineeredContext, updateConversationSummaryIncrementally } from '../../backend/tokens/contextEngineering';
import { evaluateModelGateAndRoute } from '../../backend/tokens/orchestrationOptimizer';
import type { TokenEfficiencyService } from '../../backend/tokens/tokenEfficiencyService';
import type { UnityBuildTestService } from '../../backend/unity/unityBuildTestService';
import type { UnityEnvironmentService } from '../../backend/unity/unityEnvironmentService';
import type { GeminiAgentAdapter } from '../../backend/agent/geminiAdapter';
import { normalizeGeminiCliModel } from '../../backend/agent/geminiAdapter';
import type { AnimationStudioService } from '../../backend/animation/animationStudioService';
import type { ArtDirectionService } from '../../backend/art/artDirectionService';
import type { WorkspaceDatabase } from '../../backend/database/sqliteDatabase';
import type { DeterministicExecutionController } from '../../backend/execution/executionController';
import type { ProjectFileService } from '../../backend/filesystem/fileService';
import type { GitService } from '../../backend/git/gitService';
import type { RecoveryService } from '../../backend/history/recoveryService';
import type { PermissionManager } from '../../backend/permissions/permissionManager';
import type { ProjectService } from '../../backend/projects/projectService';
import { SharedProjectMindService } from '../../backend/team/sharedProjectMindService';
import type { TeamCollaborationService } from '../../backend/team/teamService';

export interface MainServices {
  db: WorkspaceDatabase;
  projectService: ProjectService;
  fileService: ProjectFileService;
  gitService: GitService;
  permissionManager: PermissionManager;
  recoveryService: RecoveryService;
  geminiAdapter: GeminiAgentAdapter;
  teamService: TeamCollaborationService;
  identityService?: TrustedIdentityService;
  sharedMindService?: SharedProjectMindService;
  executionController: DeterministicExecutionController;
  artDirectionService: ArtDirectionService;
  animationStudioService: AnimationStudioService;
  tokenEfficiencyService: TokenEfficiencyService;
  unityEnvironmentService?: UnityEnvironmentService;
  unityBuildTestService?: UnityBuildTestService;
  updateService?: DesktopUpdateService;
  appVersion: string;
  getWindow: () => BrowserWindow | null;
  dialog: Dialog;
  shell: Shell;
}

/**
 * Registers all Zod-validated IPC handlers on Electron's main process.
 * No raw fs/child_process access is ever exposed to the renderer.
 */
export function registerWorkspaceIpcHandlers(ipcMain: IpcMain, services: MainServices): void {
  const {
    db,
    projectService,
    fileService,
    gitService,
    permissionManager,
    recoveryService,
    geminiAdapter,
    teamService,
    executionController,
    artDirectionService,
    animationStudioService,
    tokenEfficiencyService,
    updateService,
    appVersion,
    getWindow,
    dialog,
    shell,
  } = services;

  geminiAdapter.on('stream', (event) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('workspace:agent-stream', event);
    }
  });

  if (updateService) {
    updateService.onStateChange((state) => {
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('workspace:update-state', state);
      }
    });
  }

  const fallbackUpdateState = (): AppUpdateState => ({
    status: 'unsupported',
    distribution: 'dev_unpacked',
    autoUpdateSupported: false,
    currentVersion: appVersion,
    availableVersion: null,
    releaseName: null,
    releaseDate: null,
    releaseNotes: null,
    releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
    codeSigningStatus: 'unsigned_qa',
    downloadProgress: null,
    backupPathBeforeInstall: null,
    lastCheckedAt: null,
    statusMessage: 'Automatic updates are disabled in this runtime.',
    errorMessage: null,
  });

  ipcMain.handle('workspace:runtime-info', async () => ({
    runtime: 'electron-desktop' as const,
    platform: process.platform,
    appVersion,
  }));

  // --- Desktop Auto-Updater IPC Handlers ---
  ipcMain.handle('update:get-state', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return updateService ? updateService.getState() : fallbackUpdateState();
  });

  ipcMain.handle('update:check', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { manual } = AppUpdateCheckSchema.parse(rawInput ?? {});
    return updateService ? updateService.checkForUpdates(manual) : fallbackUpdateState();
  });

  ipcMain.handle('update:download', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = AppUpdateDownloadSchema.parse(rawInput);
    if (!updateService) {
      throw new Error('Desktop updater is not initialized in this runtime.');
    }
    return updateService.downloadUpdate(input);
  });

  ipcMain.handle('update:install', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = AppUpdateInstallSchema.parse(rawInput);
    if (!updateService) {
      throw new Error('Desktop updater is not initialized in this runtime.');
    }
    return updateService.installUpdate(input);
  });

  ipcMain.handle('update:open-release-page', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { url } = AppUpdateOpenReleasePageSchema.parse(rawInput ?? {});
    if (updateService) {
      return updateService.openReleasePage(url);
    }
    const safeUrl = url && isAllowedUpdateReleaseUrl(url) ? url : GITHUB_UPDATE_REPO.releasesUrl;
    await shell.openExternal(safeUrl);
    return { opened: true, url: safeUrl };
  });

  // --- Projects ---
  ipcMain.handle('projects:list', async () => projectService.listProjects());

  ipcMain.handle('projects:register', async (_ev, rawInput) => {
    const input = RegisterProjectSchema.parse(rawInput);
    const project = await projectService.registerProject(input);
    recoveryService.logActivity({
      projectId: project.id,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Registered ${project.engineType.toUpperCase()} project "${project.name}"`,
      result: 'success',
    });
    return project;
  });

  ipcMain.handle('projects:remove', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    projectService.removeProject(projectId);
  });

  ipcMain.handle('projects:refresh', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return projectService.refreshProject(projectId);
  });

  ipcMain.handle('projects:pick-directory', async () => {
    const win = getWindow();
    const options = {
      title: 'Select Unity or Unreal Project Directory',
      properties: ['openDirectory'] as Array<'openDirectory'>,
    };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('projects:open-explorer', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const errMsg = await shell.openPath(project.rootPath);
    return { opened: !errMsg, message: errMsg || `Opened ${project.rootPath}` };
  });

  // --- Filesystem ---
  ipcMain.handle('fs:tree', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const gitState = await gitService.getRepoState(project.rootPath);
    const gitStatusMap = new Map(gitState.changedFiles.map((f) => [f.relativePath, f.status === 'R' ? 'M' : f.status]));
    return fileService.scanFileTree(project.rootPath, { gitStatusMap });
  });

  ipcMain.handle('fs:read', async (_ev, rawInput) => {
    const { projectId, relativePath } = ReadFileSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    return fileService.readFile(projectId, project.rootPath, relativePath);
  });

  ipcMain.handle('fs:save', async (_ev, rawInput) => {
    const { projectId, relativePath, content, expectedSha256 } = SaveFileSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const doc = fileService.writeFile(projectId, project.rootPath, relativePath, content, { expectedSha256 });
    recoveryService.logActivity({
      projectId,
      eventType: 'file_modified',
      actor: 'user',
      summary: `Saved ${doc.relativePath}`,
      targetPath: doc.relativePath,
      result: 'success',
    });
    return doc;
  });

  ipcMain.handle('fs:create', async (_ev, rawInput) => {
    const { projectId, relativePath, kind, initialContent } = CreateFileSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const created = fileService.createEntry(project.rootPath, relativePath, kind, initialContent ?? '');
    recoveryService.logActivity({
      projectId,
      eventType: 'file_created',
      actor: 'user',
      summary: `Created ${kind} ${created}`,
      targetPath: created,
      result: 'success',
    });
  });

  ipcMain.handle('fs:delete', async (_ev, rawInput) => {
    const { projectId, relativePath } = ReadFileSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const deleted = fileService.deleteEntry(project.rootPath, relativePath);
    recoveryService.logActivity({
      projectId,
      eventType: 'file_deleted',
      actor: 'user',
      summary: `Deleted ${deleted}`,
      targetPath: deleted,
      result: 'success',
    });
  });

  ipcMain.handle('fs:rename', async (_ev, rawInput) => {
    const { projectId, oldPath, newPath } = RenameFileSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const res = fileService.renameEntry(project.rootPath, oldPath, newPath);
    recoveryService.logActivity({
      projectId,
      eventType: 'file_renamed',
      actor: 'user',
      summary: `Renamed ${res.from} -> ${res.to}`,
      targetPath: res.to,
      result: 'success',
    });
  });

  ipcMain.handle('fs:search', async (_ev, rawInput) => {
    const { projectId, query } = SearchFilesSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    return fileService.searchInProject(project.rootPath, query);
  });

  // --- Gemini CLI & Conversations ---
  ipcMain.handle('agent:status', async () => geminiAdapter.detectInstallation());

  ipcMain.handle('agent:set-model', async (_ev, model: unknown) => {
    if (typeof model !== 'string' || !model.trim()) {
      throw new Error('Invalid model identifier');
    }
    const normalizedModel = normalizeGeminiCliModel(model);
    geminiAdapter.setActiveModel(normalizedModel);
    db.setSetting('active_gemini_model', normalizedModel);
    return geminiAdapter.detectInstallation();
  });

  ipcMain.handle('conversations:list', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return db.listConversations(projectId);
  });

  ipcMain.handle('conversations:create', async (_ev, rawInput: { projectId: string; title?: string }) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const now = new Date().toISOString();
    const conv: Conversation = {
      id: `conv_${crypto.randomUUID()}`,
      projectId,
      title: rawInput.title?.trim() || 'New Session',
      cliSessionId: null,
      model: normalizeGeminiCliModel(db.getSetting('active_gemini_model')),
      createdAt: now,
      updatedAt: now,
    };
    db.createConversation(conv);
    return conv;
  });

  ipcMain.handle('conversations:messages', async (_ev, conversationId: unknown) => {
    if (typeof conversationId !== 'string' || !conversationId) {
      throw new Error('Invalid conversation ID');
    }
    return db.listMessages(conversationId);
  });

  ipcMain.handle('agent:send', async (_ev, rawInput) => {
    const input = SendMessageSchema.parse(rawInput);
    const project = projectService.getProject(input.projectId);
    const now = new Date().toISOString();

    const explicitFiles = input.referencedFiles
      .map((relPath) => fileService.readFile(project.id, project.rootPath, relPath))
      .filter((doc) => !doc.isBinary)
      .map((doc) => ({ relativePath: doc.relativePath, content: doc.content }));

    const userMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID()}`,
      conversationId: input.conversationId,
      role: 'user',
      category: 'discussion',
      content: input.prompt,
      referencedFiles: input.referencedFiles,
      toolEvents: [],
      createdAt: now,
    };
    db.insertMessage(userMsg);

    const recentLogs = db.listActivityLogs(project.id, 6).map((l) => `${l.eventType}: ${l.summary}`);
    const teamSnapshot = teamService.getOrInitWorkspace(project.id);
    const relevantKnowledge = tokenEfficiencyService.memoryOpt.retrieveScopedSharedKnowledge({
      projectId: project.id,
      entries: teamSnapshot.knowledge,
      prompt: input.prompt,
      referencedFiles: input.referencedFiles,
      limit: 4,
    });
    const teamFileClaims = teamSnapshot.members.flatMap((m) =>
      m.claimedFiles.map((relativePath) => ({
        relativePath,
        memberName: m.displayName,
        agentName: m.agentName,
      })),
    );

    const convs = db.listConversations(project.id);
    const activeConv = convs.find((c) => c.id === input.conversationId);
    const allMessages = db.listMessages(input.conversationId);
    const convSummary =
      allMessages.length >= 4
        ? updateConversationSummaryIncrementally({
            repo: tokenEfficiencyService.repo,
            projectId: project.id,
            conversationId: input.conversationId,
            messages: allMessages,
          })
        : null;

    const prevHash = tokenEfficiencyService.getLastSessionContextHash(input.conversationId);
    const engineered = buildEngineeredContext({
      project,
      agentRole: project.engineType === 'unity' ? 'unity' : 'coding',
      taskCategory: input.referencedFiles.length > 1 ? 'multi_file_change' : 'simple_code_edit',
      userPrompt: input.prompt,
      explicitFiles,
      candidateFiles: [],
      recentTaskSummaries: recentLogs,
      sharedKnowledge: relevantKnowledge,
      teamFileClaims,
      conversationSummary: convSummary?.summary ?? null,
      executionMode: executionController.getProjectExecutionMode(project.id),
      resumedSessionId: activeConv?.cliSessionId ?? null,
      previousContextHash: prevHash,
    });

    const routing = evaluateModelGateAndRoute({
      prompt: input.prompt,
      taskCategory: input.referencedFiles.length > 1 ? 'multi_file_change' : 'simple_code_edit',
      agentRole: project.engineType === 'unity' ? 'unity' : 'coding',
      contextTokens: engineered.breakdown.totalEstimatedTokens,
      preferredModel: input.model,
    });

    const resolvedModel = normalizeGeminiCliModel(input.model || routing.selectedModel);

    const result = await geminiAdapter.sendTurn({
      projectId: project.id,
      projectRoot: project.rootPath,
      conversationId: input.conversationId,
      prompt: input.prompt,
      contextPreamble: engineered.preamble,
      deltaContextPreamble: engineered.breakdown.deltaModeUsed ? engineered.preamble : null,
      model: resolvedModel,
      resumeSessionId: activeConv?.cliSessionId ?? null,
    });

    if (result.sessionId) {
      db.updateConversationSession(input.conversationId, result.sessionId);
      tokenEfficiencyService.setLastSessionContextHash(input.conversationId, engineered.contextHash);
    }

    tokenEfficiencyService.recordRuntimeInvocation({
      projectId: project.id,
      conversationId: input.conversationId,
      agentRole: project.engineType === 'unity' ? 'unity' : 'coding',
      taskCategory: input.referencedFiles.length > 1 ? 'multi_file_change' : 'simple_code_edit',
      provider: 'gemini',
      model: resolvedModel,
      promptText: `${engineered.preamble}\n\nUser request:\n${input.prompt}`,
      outputText: result.fullText,
      providerUsage: result.usageMetadata,
      contextChars: engineered.preamble.length,
      repeatedContextSavedTokens: engineered.breakdown.repeatedContextSavedTokens,
      toolCallsCount: result.toolCallsCount,
      latencyMs: result.latencyMs,
      gateDecision: 'invoke_llm',
      outcome: 'success',
      metadata: {
        deltaModeUsed: engineered.breakdown.deltaModeUsed,
        routingReason: routing.reason,
      },
    });

    const assistantMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID()}`,
      conversationId: input.conversationId,
      role: 'assistant',
      category: 'analysis',
      content: result.fullText,
      referencedFiles: engineered.breakdown.includedFiles,
      toolEvents: [],
      createdAt: new Date().toISOString(),
    };
    db.insertMessage(assistantMsg);
    return assistantMsg;
  });

  ipcMain.handle('agent:cancel', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    geminiAdapter.cancel(projectId);
  });

  // --- Approvals & Controlled Execution ---
  ipcMain.handle('approvals:list', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return db.listApprovalBatches(projectId);
  });

  const applyApprovedOperation = async (operationId: string): Promise<void> => {
    const record = db.getApprovalOperation(operationId);
    if (!record) throw new Error(`Unknown approval operation ${operationId}`);
    const project = projectService.getProject(record.projectId);

    permissionManager.verifyAuthorizedExecution(operationId, {
      projectId: record.projectId,
      operationType: record.operationType,
      targetPath: record.targetPath,
      secondaryPath: record.secondaryPath,
      afterContent: record.afterContent,
    });

    db.updateTaskStatus(record.taskId, 'in_progress');
    const checkpoint = await gitService.createNonDestructiveCheckpoint(
      project.id,
      project.rootPath,
      record.taskId,
      [record.targetPath],
      record.description,
    );
    if (checkpoint) {
      db.insertGitCheckpoint(checkpoint);
    }

    recoveryService.capturePreChangeSnapshot(
      project.id,
      project.rootPath,
      record.taskId,
      record.targetPath,
      record.afterContent,
    );

    if (record.operationType === 'file_modify' || record.operationType === 'file_create' || record.operationType === 'config_change') {
      fileService.writeFile(project.id, project.rootPath, record.targetPath, record.afterContent ?? '', {
        agentModified: true,
      });
    } else if (record.operationType === 'file_delete') {
      fileService.deleteEntry(project.rootPath, record.targetPath);
    } else if (record.operationType === 'file_rename' && record.secondaryPath) {
      fileService.renameEntry(project.rootPath, record.targetPath, record.secondaryPath);
    }

    permissionManager.markApplied(operationId);
    db.updateTaskStatus(record.taskId, 'completed', new Date().toISOString());
    recoveryService.logActivity({
      projectId: project.id,
      taskId: record.taskId,
      eventType: 'approval_approved',
      actor: 'agent',
      summary: `Applied approved ${record.operationType}: ${record.targetPath}`,
      targetPath: record.targetPath,
      result: 'success',
    });
    teamService.recordExternalWorkspaceEvent({
      projectId: project.id,
      memberName: 'Local Operator',
      agentName: 'Local Gemini CLI',
      eventType: 'approval_applied',
      summary: `Applied approved ${record.operationType} on ${record.targetPath}`,
      targetPath: record.targetPath,
      severity: 'success',
    });
  };

  ipcMain.handle('approvals:decide-operation', async (_ev, rawInput): Promise<ApprovalBatch> => {
    const { id, decision } = DecisionSchema.parse(rawInput);
    const updated = permissionManager.recordDecision(id, decision);
    if (decision === 'approve') {
      await applyApprovedOperation(id);
    } else {
      recoveryService.logActivity({
        projectId: updated.projectId,
        taskId: updated.taskId,
        eventType: 'approval_rejected',
        actor: 'user',
        summary: `Rejected ${updated.operationType} on ${updated.targetPath}`,
        targetPath: updated.targetPath,
        result: 'rejected',
      });
    }
    const batches = db.listApprovalBatches(updated.projectId);
    return batches.find((b) => b.id === updated.batchId)!;
  });

  ipcMain.handle('approvals:decide-batch', async (_ev, rawInput): Promise<ApprovalBatch> => {
    const { id, decision } = DecisionSchema.parse(rawInput);
    // Find batch across registered projects
    const projects = projectService.listProjects();
    let targetBatch: ApprovalBatch | undefined;
    for (const p of projects) {
      targetBatch = db.listApprovalBatches(p.id).find((b) => b.id === id);
      if (targetBatch) break;
    }
    if (!targetBatch) throw new Error(`Approval batch not found: ${id}`);

    for (const op of targetBatch.operations) {
      if (op.status !== 'pending') continue;
      permissionManager.recordDecision(op.id, decision);
      if (decision === 'approve') {
        await applyApprovedOperation(op.id);
      } else {
        recoveryService.logActivity({
          projectId: op.projectId,
          taskId: op.taskId,
          eventType: 'approval_rejected',
          actor: 'user',
          summary: `Rejected ${op.operationType} on ${op.targetPath}`,
          targetPath: op.targetPath,
          result: 'rejected',
        });
      }
    }
    return db.listApprovalBatches(targetBatch.projectId).find((b) => b.id === id)!;
  });

  // --- Git ---
  ipcMain.handle('git:state', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:init', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.initRepository(project.rootPath);
    await projectService.refreshProject(projectId);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: 'Initialized Git repository',
      result: 'success',
    });
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:commit', async (_ev, rawInput) => {
    const { projectId, message, files } = GitCommitSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.commitFiles(project.rootPath, message, files);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Git commit: ${message}`,
      result: 'success',
    });
    teamService.recordExternalWorkspaceEvent({
      projectId,
      memberName: 'Local Operator',
      agentName: null,
      eventType: 'git_commit',
      summary: `Committed changes: ${message}`,
      severity: 'success',
    });
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:create-branch', async (_ev, rawInput) => {
    const { projectId, branchName, checkout } = GitCreateBranchSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.createBranch(project.rootPath, branchName, checkout);
    await projectService.refreshProject(projectId);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Created Git branch "${branchName}"`,
      result: 'success',
    });
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:checkout-branch', async (_ev, rawInput) => {
    const { projectId, branchName } = GitCheckoutBranchSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.checkoutBranch(project.rootPath, branchName);
    await projectService.refreshProject(projectId);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Switched to Git branch "${branchName}"`,
      result: 'success',
    });
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:revert-commit', async (_ev, rawInput) => {
    const { projectId, commitHash } = GitRevertSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.revertCommitSafely(project.rootPath, commitHash);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Safely reverted commit ${commitHash.slice(0, 7)}`,
      result: 'success',
    });
    return gitService.getRepoState(project.rootPath);
  });

  ipcMain.handle('git:set-remote', async (_ev, rawInput) => {
    const { projectId, remoteName, remoteUrl } = GitSetRemoteSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    await gitService.setRemoteUrl(project.rootPath, remoteName, remoteUrl);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Configured Git remote "${remoteName}"`,
      result: 'success',
    });
    const repoState = await gitService.getRepoState(project.rootPath);
    return {
      operation: 'set_remote' as const,
      status: 'success' as const,
      message: `Connected remote "${remoteName}".`,
      repoState,
    };
  });

  ipcMain.handle('git:fetch', async (_ev, rawInput) => {
    const { projectId, remoteName } = GitFetchSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    return gitService.fetchRemote(project.rootPath, remoteName);
  });

  ipcMain.handle('git:pull', async (_ev, rawInput) => {
    const { projectId, remoteName } = GitPullSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const { result, checkpoint } = await gitService.pullRemoteSafe(project.rootPath, projectId, remoteName);
    if (checkpoint) {
      db.insertGitCheckpoint(checkpoint);
    }
    await projectService.refreshProject(projectId);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git pull (${remoteName}): ${result.message}`,
      result: result.status === 'success' || result.status === 'up_to_date' ? 'success' : 'error',
    });
    teamService.recordExternalWorkspaceEvent({
      projectId,
      memberName: 'Local Operator',
      agentName: null,
      eventType: 'git_pull',
      summary: result.message,
      severity: result.status === 'conflict' ? 'warning' : result.status === 'error' ? 'error' : 'success',
    });
    return result;
  });

  ipcMain.handle('git:push', async (_ev, rawInput) => {
    const { projectId, remoteName, setUpstream } = GitPushSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const result = await gitService.pushRemoteSafe(project.rootPath, remoteName, setUpstream);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git push (${remoteName}): ${result.message}`,
      result: result.status === 'success' || result.status === 'up_to_date' ? 'success' : 'error',
    });
    if (result.status === 'success') {
      teamService.recordExternalWorkspaceEvent({
        projectId,
        memberName: 'Local Operator',
        agentName: null,
        eventType: 'git_push',
        summary: result.message,
        severity: 'success',
      });
    }
    return result;
  });

  ipcMain.handle('git:mark-conflict-resolved', async (_ev, rawInput) => {
    const { projectId, relativePath } = GitMarkConflictResolvedSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const result = await gitService.markConflictResolved(project.rootPath, relativePath);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: result.message,
      targetPath: relativePath,
      result: result.status === 'success' ? 'success' : 'error',
    });
    return result;
  });

  ipcMain.handle('git:abort-merge', async (_ev, rawInput) => {
    const { projectId } = GitAbortMergeSchema.parse(rawInput);
    const project = projectService.getProject(projectId);
    const result = await gitService.abortMergeSafe(project.rootPath);
    await projectService.refreshProject(projectId);
    recoveryService.logActivity({
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git merge abort: ${result.message}`,
      result: result.status === 'success' ? 'success' : 'error',
    });
    return result;
  });

  // --- History & Recovery ---
  ipcMain.handle('history:logs', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return db.listActivityLogs(projectId);
  });

  ipcMain.handle('history:snapshots', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return db.listFileSnapshots(projectId);
  });

  ipcMain.handle('history:checkpoints', async (_ev, rawInput) => {
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return db.listGitCheckpoints(projectId);
  });

  ipcMain.handle('history:restore-snapshot', async (_ev, rawInput) => {
    const { snapshotId } = RestoreSnapshotSchema.parse(rawInput);
    const snap = db.getFileSnapshot(snapshotId);
    if (!snap) throw new Error(`Snapshot not found: ${snapshotId}`);
    const project = projectService.getProject(snap.projectId);
    return recoveryService.restoreFileSnapshot(project.rootPath, snapshotId);
  });

  ipcMain.handle('history:restore-task', async (_ev, rawInput) => {
    const { taskId } = RestoreTaskSchema.parse(rawInput);
    const projects = projectService.listProjects();
    for (const project of projects) {
      const snaps = db.listSnapshotsForTask(taskId);
      if (snaps.length > 0 && snaps[0].projectId === project.id) {
        return recoveryService.rollbackTask(project.id, project.rootPath, taskId);
      }
    }
    throw new Error(`No rollback snapshots found for task ${taskId}`);
  });

  // --- Trusted Desktop Actor Identity Helper (Main-Process Authoritative) ---
  const identitySvc = services.identityService ?? new TrustedIdentityService({ db });
  const resolveDesktopActorId = (
    scope: { teamId?: string; projectId?: string },
    rendererClaimedMemberId?: string | null,
    required = true,
  ): string => {
    const member = resolveTrustedDesktopActorMember({
      db,
      identityService: identitySvc,
      teamId: scope.teamId,
      projectId: scope.projectId,
      rendererClaimedMemberId,
      required,
    });
    if (!member) {
      throw new Error('Unable to resolve trusted desktop workspace actor.');
    }
    return member.id;
  };
  const resolveOptionalDesktopActorId = (
    scope: { teamId?: string; projectId?: string },
    rendererClaimedMemberId?: string | null,
  ): string | null => {
    const member = resolveTrustedDesktopActorMember({
      db,
      identityService: identitySvc,
      teamId: scope.teamId,
      projectId: scope.projectId,
      rendererClaimedMemberId,
      required: false,
    });
    return member?.id ?? null;
  };

  // --- Multi-Agent Team Collaboration ---
  ipcMain.handle('team:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const pendingApprovalPaths = db
      .listApprovalBatches(projectId)
      .flatMap((b) => b.operations.filter((o) => o.status === 'pending').map((o) => o.targetPath));
    return teamService.getOrInitWorkspace(projectId, { pendingApprovalPaths });
  });

  ipcMain.handle('team:create', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateTeamSchema.parse(rawInput);
    return teamService.createTeam(input);
  });

  ipcMain.handle('team:update-hosting', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpdateTeamHostingSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    const team = db.getTeam(input.teamId);
    const project = team ? db.getProject(team.projectId) : null;
    return teamService.updateTeamHosting({ ...input, actorMemberId }, project?.rootPath);
  });

  ipcMain.handle('team:add-member', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = AddTeamMemberSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    return teamService.addMember({ ...input, actorMemberId });
  });

  ipcMain.handle('team:update-member', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpdateTeamMemberSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    return teamService.updateMember({ ...input, actorMemberId });
  });

  ipcMain.handle('team:remove-member', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RemoveTeamMemberSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    return teamService.removeMember(input.teamId, input.memberId, actorMemberId);
  });

  ipcMain.handle('team:set-claim', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SetFileClaimSchema.parse(rawInput);
    const memberId = resolveDesktopActorId({ teamId: input.teamId }, input.memberId);
    return teamService.setFileClaim({ ...input, memberId });
  });

  ipcMain.handle('team:create-knowledge', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateKnowledgeSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId, projectId: input.projectId }, input.actorMemberId);
    return teamService.createSharedKnowledge({ ...input, actorMemberId });
  });

  ipcMain.handle('team:toggle-pin-knowledge', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = KnowledgeActionSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    return teamService.togglePinKnowledge(input.teamId, input.entryId, actorMemberId);
  });

  ipcMain.handle('team:delete-knowledge', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = KnowledgeActionSchema.parse(rawInput);
    const actorMemberId = resolveDesktopActorId({ teamId: input.teamId }, input.actorMemberId);
    return teamService.deleteSharedKnowledge(input.teamId, input.entryId, actorMemberId);
  });

  ipcMain.handle('team:sync', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RunTeamSyncSchema.parse(rawInput);
    const memberId = resolveDesktopActorId({ teamId: input.teamId, projectId: input.projectId }, input.memberId);
    const project = db.getProject(input.projectId);
    const pendingApprovalPaths = db
      .listApprovalBatches(input.projectId)
      .flatMap((b) => b.operations.filter((o) => o.status === 'pending').map((o) => o.targetPath));
    return teamService.runSync({ ...input, memberId }, {
      projectRoot: project?.rootPath,
      pendingApprovalPaths,
    });
  });

  // --- Deterministic Agent Execution Framework ---
  ipcMain.handle('execution:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return executionController.getExecutionWorkspace(projectId);
  });

  ipcMain.handle('execution:set-mode', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId, mode } = SetExecutionModeSchema.parse(rawInput);
    return executionController.setProjectExecutionMode(projectId, mode);
  });

  ipcMain.handle('execution:create-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateExecutionTaskSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.memberId);
    return executionController.createAndPlanTask({
      ...input,
      memberId: actorMemberId ?? input.memberId,
      userId: actorMemberId ?? input.userId,
    });
  });

  ipcMain.handle('execution:approve-plan', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveExecutionPlanSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.approveOrRejectPlan({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:execute-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ExecuteExecutionTaskSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.executeApprovedTask({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:revalidate-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RevalidateExecutionTaskSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.revalidateBlockedTask({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:rollback-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RollbackExecutionTaskSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.rollbackExecutionTask({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:replay-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ReplayExecutionTaskSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.sourceTaskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.replayExecutionTask({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:cancel-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CancelExecutionTaskSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.cancelTask({ ...input, actorMemberId });
  });

  // --- Hybrid Execution Providers & Managed Git Worktrees (Global Phase 1) ---
  ipcMain.handle('execution:providers', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return executionController.listExecutionProviders();
  });

  ipcMain.handle('execution:set-default-provider', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId, providerId } = SetDefaultExecutionProviderSchema.parse(rawInput);
    return executionController.setDefaultExecutionProvider(projectId, providerId);
  });

  ipcMain.handle('execution:worktrees-list', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return executionController.listManagedWorktrees(projectId);
  });

  ipcMain.handle('execution:worktrees-create', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateWorktreeSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId, teamId: input.teamId }, input.userId);
    return executionController.createManagedWorktree({
      ...input,
      userId: actorMemberId ?? input.userId,
    });
  });

  ipcMain.handle('execution:worktrees-remove', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RemoveWorktreeSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return executionController.removeManagedWorktree({ ...input, actorMemberId });
  });

  // --- Orca CLI Diagnostics, Safe Provider Switching & External Change Detection (Global Phase 2) ---
  ipcMain.handle('execution:orca-diagnostics', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return executionController.getOrcaDiagnostics();
  });

  ipcMain.handle('execution:orca-test-connection', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return executionController.testOrcaConnection();
  });

  ipcMain.handle('execution:orca-open', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return executionController.openOrcaApp();
  });

  ipcMain.handle('execution:switch-provider', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SwitchTaskProviderSchema.parse(rawInput);
    const taskProjectId = db.getExecutionTask(input.taskId)?.projectId;
    const actorMemberId =
      (taskProjectId ? resolveOptionalDesktopActorId({ projectId: taskProjectId }, input.actorMemberId) : null) ??
      input.actorMemberId;
    return executionController.switchTaskProvider({ ...input, actorMemberId });
  });

  ipcMain.handle('execution:detect-external-changes', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = DetectExternalChangesSchema.parse(rawInput);
    return executionController.detectExternalChanges(input.taskId, input.virtualFiles);
  });

  // --- Project Art Direction System & Basic Recipe System (Global Phase 3) ---
  ipcMain.handle('art:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return artDirectionService.getWorkspace(projectId);
  });

  ipcMain.handle('art:save-bible-draft', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SaveArtBibleDraftSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.saveArtBibleDraft(
      { ...input, actorMemberId } as unknown as Parameters<typeof artDirectionService.saveArtBibleDraft>[0],
    );
  });

  ipcMain.handle('art:approve-bible-version', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveArtBibleVersionSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.approveArtBibleVersion({ ...input, actorMemberId });
  });

  ipcMain.handle('art:create-reference', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateReferenceAssetSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.createReferenceAsset({ ...input, actorMemberId });
  });

  ipcMain.handle('art:approve-reference', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveReferenceAssetSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.approveReferenceAsset({ ...input, actorMemberId });
  });

  ipcMain.handle('art:upsert-character', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpsertCharacterProfileSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.upsertCharacterProfile({ ...input, actorMemberId });
  });

  ipcMain.handle('art:upsert-profile', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpsertArtDirectionProfileSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.upsertArtDirectionProfile({ ...input, actorMemberId });
  });

  ipcMain.handle('art:save-recipe', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SaveAssetRecipeSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.saveAssetRecipe({ ...input, actorMemberId });
  });

  ipcMain.handle('art:compile-contract', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CompileAssetContractSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.userId);
    return artDirectionService.compileAssetContract({
      ...input,
      userId: actorMemberId ?? input.userId,
    });
  });

  ipcMain.handle('art:approve-contract', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveAssetContractSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    return artDirectionService.approveAssetContract({ ...input, actorMemberId });
  });

  // --- Animation Art Studio, Visual Consistency Validator, Lineage & Unity 2D Import (Global Phase 4) ---
  ipcMain.handle('animation:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return animationStudioService.getWorkspace(projectId);
  });

  ipcMain.handle('animation:create-project', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateAnimationProjectSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const animationProject = animationStudioService.createAnimationProject({ ...input, actorMemberId });
    return { animationProject, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:create-task', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateAnimationTaskSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.createAnimationTaskAndJob({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:approve-job', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveAnimationJobSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = await animationStudioService.approveAndExecuteJob({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:cancel-job', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CancelAnimationJobSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const job = await animationStudioService.cancelJob({ ...input, actorMemberId });
    return { job, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:replay-processing', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ReplayAnimationProcessingSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.replayProcessing({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:frame-revision', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CreateFrameRevisionSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.createFrameRevision({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:skeletal-revision', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = EditSkeletalClipRevisionSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.createSkeletalClipRevision({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:character3d-revision', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = EditCharacter3DClipRevisionSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.createCharacter3DClipRevision({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:character3d-retarget', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RetargetCharacter3DClipSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = animationStudioService.retargetCharacter3DClip({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:validate-consistency', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RunVisualConsistencySchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const validationRun = animationStudioService.runVisualConsistencyValidation({ ...input, actorMemberId });
    return { validationRun, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:review-version', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ReviewAnimationVersionSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const version = animationStudioService.reviewAnimationVersion({ ...input, actorMemberId });
    return { version, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:plan-unity-import', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = PlanUnityImportSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const importRecord = animationStudioService.planUnityImport({ ...input, actorMemberId });
    return { importRecord, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:approve-unity-import', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ApproveUnityImportSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const importRecord = await animationStudioService.approveAndExecuteUnityImport({ ...input, actorMemberId });
    return { importRecord, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:rollback-unity-import', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RollbackUnityImportSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const result = await animationStudioService.rollbackUnityImport({ ...input, actorMemberId });
    return { ...result, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  ipcMain.handle('animation:lineage', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const parsed = rawInput as { projectId?: string; assetVersionId?: string };
    const { projectId } = ProjectIdSchema.parse({ projectId: parsed?.projectId });
    const assetVersionId = String(parsed?.assetVersionId ?? '').trim();
    if (!assetVersionId) throw new Error('assetVersionId is required.');
    return animationStudioService.getAssetLineageManifest(projectId, assetVersionId);
  });

  ipcMain.handle('animation:update-budget', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpdateAnimationBudgetSchema.parse(rawInput);
    const actorMemberId = resolveOptionalDesktopActorId({ projectId: input.projectId }, input.actorMemberId) ?? input.actorMemberId;
    const budget = animationStudioService.updateCostBudget({ ...input, actorMemberId });
    return { budget, workspace: animationStudioService.getWorkspace(input.projectId) };
  });

  // --- Token Efficiency Optimization, Context Engineering & Permanent Benchmark ---

  ipcMain.handle('tokens:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return tokenEfficiencyService.getWorkspaceSnapshot(projectId);
  });

  ipcMain.handle('tokens:run-benchmark', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = RunTokenBenchmarkSchema.parse(rawInput);
    return tokenEfficiencyService.runBenchmark(input);
  });

  ipcMain.handle('tokens:compare-runs', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = CompareTokenBenchmarkSchema.parse(rawInput);
    return tokenEfficiencyService.compareBenchmarkRuns(input.baselineRunId, input.optimizedRunId);
  });

  ipcMain.handle('tokens:preview-context', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = PreviewContextEngineeringSchema.parse(rawInput);
    const project = projectService.getProject(input.projectId);
    const teamSnapshot = teamService.getOrInitWorkspace(input.projectId);
    const explicitFiles = (input.referencedFiles ?? [])
      .map((rel) => {
        try {
          const doc = fileService.readFile(project.id, project.rootPath, rel);
          return doc.isBinary ? null : { relativePath: doc.relativePath, content: doc.content };
        } catch {
          return null;
        }
      })
      .filter((x): x is { relativePath: string; content: string } => x !== null);
    return tokenEfficiencyService.previewContextEngineering({
      request: input,
      project,
      explicitFiles,
      candidateFiles: [],
      sharedKnowledge: teamSnapshot.knowledge,
    });
  });

  ipcMain.handle('tokens:update-budget', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UpdateTokenBudgetPolicySchema.parse(rawInput);
    const policy = tokenEfficiencyService.updateBudgetPolicy(input);
    return { policy, workspace: tokenEfficiencyService.getWorkspaceSnapshot(input.projectId) };
  });

  ipcMain.handle('tokens:export-report', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = ExportTokenBenchmarkReportSchema.parse(rawInput);
    return tokenEfficiencyService.exportReport(input.projectId, input.format);
  });

  // --- Native Unity CLI & Optional Unity Pipeline Integration ---

  const requireUnityServices = () => {
    if (!services.unityEnvironmentService || !services.unityBuildTestService) {
      throw new Error('Unity CLI services are not initialized in this runtime.');
    }
    return {
      unityEnv: services.unityEnvironmentService,
      unityBuildTest: services.unityBuildTestService,
    };
  };

  const buildUnityWorkspaceSnapshot = async (projectId: string) => {
    const { unityEnv, unityBuildTest } = requireUnityServices();
    const project = projectService.getProject(projectId);
    const diagnostics = await unityEnv.getDiagnostics(project.rootPath);
    const buildProfiles = await unityBuildTest.discoverBuildProfiles(project.rootPath);
    const recentJobs = unityEnv.listRecentJobs(projectId);
    const activeJobId = recentJobs.find((j) => j.status === 'running')?.id ?? null;
    const pendingApprovals = unityEnv.listPendingApprovals(projectId);
    return {
      projectId,
      diagnostics,
      buildProfiles,
      recentJobs,
      activeJobId,
      pendingApprovals,
    };
  };

  ipcMain.handle('unity:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return buildUnityWorkspaceSnapshot(projectId);
  });

  ipcMain.handle('unity:refresh-diagnostics', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    return buildUnityWorkspaceSnapshot(projectId);
  });

  ipcMain.handle('unity:list-modules', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { editorVersion } = UnityListModulesSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    return unityEnv.listModulesForEditor(editorVersion);
  });

  ipcMain.handle('unity:request-approval', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityRequestApprovalSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    return unityEnv.requestOperationApproval(project.rootPath, input);
  });

  ipcMain.handle('unity:decide-approval', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityDecideApprovalSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    projectService.getProject(input.projectId);
    return unityEnv.decideOperationApproval({
      ...input,
      actorType: 'human',
    });
  });

  ipcMain.handle('unity:revoke-approval', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityRevokeApprovalSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    projectService.getProject(input.projectId);
    return { revoked: unityEnv.revokeOperationApproval(input.projectId, input.approvalId, input.reason) };
  });

  ipcMain.handle('unity:open-project', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityOpenProjectSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityEnv.openUnityProject(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:create-project', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityCreateProjectSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    projectService.getProject(input.projectId);
    const job = await unityEnv.createLocalUnityProject(input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:install-editor', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityInstallEditorSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityEnv.installEditorOrModules(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:run-build', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityBuildSchema.parse(rawInput);
    const { unityBuildTest } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityBuildTest.runBuild(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:run-tests', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityTestRunSchema.parse(rawInput);
    const { unityBuildTest } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityBuildTest.runTests(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:recompile-scripts', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityRecompileSchema.parse(rawInput);
    const { unityBuildTest } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityBuildTest.recompileScripts(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:cancel-job', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId, jobId } = UnityCancelJobSchema.parse(rawInput);
    const { unityBuildTest } = requireUnityServices();
    const project = projectService.getProject(projectId);
    return { cancelled: unityBuildTest.cancelJob(projectId, jobId, project.rootPath) };
  });

  ipcMain.handle('unity:install-pipeline', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityInstallPipelineSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityEnv.installPipelinePackage(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:invoke-pipeline', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityInvokePipelineSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    const project = projectService.getProject(input.projectId);
    const job = await unityEnv.invokePipelineCommand(project.rootPath, input);
    const workspace = await buildUnityWorkspaceSnapshot(input.projectId);
    return { job, workspace };
  });

  ipcMain.handle('unity:propose-agent-action', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = UnityProposeAgentActionSchema.parse(rawInput);
    const { unityEnv } = requireUnityServices();
    return unityEnv.buildAgentToolProposal(input);
  });

  // --- Phase 4.4: Trusted Identity & Shared Project Mind IPC Handlers ---
  const sharedMindSvc =
    services.sharedMindService ??
    new SharedProjectMindService({
      db,
      identityService: identitySvc,
      teamService,
    });

  const buildDesktopSharedMindActor = (
    projectId: string,
    rendererClaimedMemberId?: string | null,
    actorType: 'human' | 'agent' | 'system' = 'human',
  ) => {
    const sessionToken = identitySvc.getActiveDesktopSessionToken();
    const memberId = resolveOptionalDesktopActorId({ projectId }, rendererClaimedMemberId);
    return {
      sessionToken,
      memberId,
      actorType,
    };
  };

  ipcMain.handle('auth:status', async (ev) => {
    assertTrustedIpcSender(ev, getWindow);
    return identitySvc.getAuthConfigurationStatus();
  });

  ipcMain.handle('shared-mind:workspace', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const { projectId } = ProjectIdSchema.parse(rawInput);
    const sessionToken = identitySvc.getActiveDesktopSessionToken();
    const memberId = resolveOptionalDesktopActorId({ projectId }, null);
    return sharedMindSvc.getWorkspaceSnapshot(projectId, { sessionToken, memberId });
  });

  ipcMain.handle('shared-mind:propose-entry', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindProposeSchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, input.actorType ?? 'human');
    const res = sharedMindSvc.proposeOrPublishEntry({
      ...input,
      actor,
    });
    return { entry: res.entry, workspace: sharedMindSvc.getWorkspaceSnapshot(input.projectId, { sessionToken: actor.sessionToken, memberId: actor.memberId }) };
  });

  ipcMain.handle('shared-mind:verify-entry', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindVerifySchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, 'human');
    const res = sharedMindSvc.verifyOrRejectEntry({
      ...input,
      actor,
    });
    return { entry: res.entry, workspace: sharedMindSvc.getWorkspaceSnapshot(input.projectId, { sessionToken: actor.sessionToken, memberId: actor.memberId }) };
  });

  ipcMain.handle('shared-mind:update-entry', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindUpdateSchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, input.actorType ?? 'human');
    const res = sharedMindSvc.updateEntryWithVersionCheck({
      ...input,
      actor,
    });
    return { ...res, workspace: sharedMindSvc.getWorkspaceSnapshot(input.projectId, { sessionToken: actor.sessionToken, memberId: actor.memberId }) };
  });

  ipcMain.handle('shared-mind:resolve-conflict', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindResolveConflictSchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, 'human');
    const res = sharedMindSvc.resolveConflict({
      ...input,
      actor,
    });
    return { conflict: res.conflict, workspace: sharedMindSvc.getWorkspaceSnapshot(input.projectId, { sessionToken: actor.sessionToken, memberId: actor.memberId }) };
  });

  ipcMain.handle('shared-mind:eod-sync', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindEodSyncSchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, 'human');
    const res = sharedMindSvc.runEndOfDaySync({
      ...input,
      actor,
    });
    return { checkpoint: res.checkpoint, workspace: sharedMindSvc.getWorkspaceSnapshot(input.projectId, { sessionToken: actor.sessionToken, memberId: actor.memberId }) };
  });

  ipcMain.handle('shared-mind:retrieve-context', async (ev, rawInput) => {
    assertTrustedIpcSender(ev, getWindow);
    const input = SharedMindRetrieveContextSchema.parse(rawInput);
    const actor = buildDesktopSharedMindActor(input.projectId, input.actorMemberId, 'human');
    return sharedMindSvc.retrieveRelevantContextForAgent({
      ...input,
      actor: { sessionToken: actor.sessionToken, memberId: actor.memberId },
    });
  });
}
