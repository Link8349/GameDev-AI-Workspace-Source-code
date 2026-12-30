import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActivityLogEntry,
  AddTeamMemberInput,
  AnimationStudioWorkspaceSnapshot,
  ApprovalBatch,
  AppUpdateInstallInput,
  AppUpdateState,
  ApproveAnimationJobInput,
  ApproveArtBibleVersionInput,
  ApproveAssetContractInput,
  ApproveExecutionPlanInput,
  ApproveReferenceAssetInput,
  ApproveUnityImportInput,
  ArtDirectionImpactReportRecord,
  ArtDirectionWorkspaceSnapshot,
  AssetLineageManifest,
  AssetProductionContractRecord,
  CancelAnimationJobInput,
  CancelExecutionTaskInput,
  ChatMessage,
  CompileAssetContractInput,
  Conversation,
  CreateAnimationProjectInput,
  CreateAnimationTaskInput,
  CreateExecutionTaskInput,
  CreateFrameRevisionInput,
  CreateKnowledgeInput,
  CreateReferenceAssetInput,
  CreateTeamInput,
  CreateWorktreeInput,
  EditCharacter3DClipRevisionInput,
  EditSkeletalClipRevisionInput,
  EngineType,
  ExecuteExecutionTaskInput,
  ExecutionMode,
  ExecutionProviderId,
  ExecutionWorkspaceSnapshot,
  ExternalChangeDetectionResult,
  FileNode,
  FileSnapshotRecord,
  GeminiCliStatus,
  GitCheckpointRecord,
  GitRepoState,
  OrcaDiagnosticsReport,
  PlanUnityImportInput,
  Project,
  RemoveWorktreeInput,
  ReplayAnimationProcessingInput,
  ReplayExecutionTaskInput,
  RetargetCharacter3DClipInput,
  RevalidateExecutionTaskInput,
  ReviewAnimationVersionInput,
  RollbackExecutionTaskInput,
  RollbackUnityImportInput,
  RunTeamSyncInput,
  RunVisualConsistencyInput,
  RuntimeEnvironment,
  SaveArtBibleDraftInput,
  SaveAssetRecipeInput,
  SetFileClaimInput,
  SwitchTaskProviderInput,
  SwitchTaskProviderResult,
  TeamWorkspaceSnapshot,
  UnityAssetImportRecord,
  UnityBuildInput,
  UnityCreateProjectInput,
  UnityInstallEditorInput,
  UnityInstallPipelineInput,
  UnityInvokePipelineInput,
  UnityOpenProjectInput,
  UnityRecompileInput,
  UnityTestRunInput,
  UnityWorkspaceSnapshot,
  UpdateAnimationBudgetInput,
  UpdateTeamHostingInput,
  UpdateTeamMemberInput,
  UpsertArtDirectionProfileInput,
  UpsertCharacterProfileInput,
  VisualConsistencyRunRecord,
} from '../shared/types';
import {
  getWorkspaceClient,
  isElectronDesktopRuntime,
  resolveRuntimeEnvironment,
} from './services/workspaceClient';
import { downloadWindowsPackage } from './services/downloadPackage';
import { TopBar, type CenterMode } from './components/TopBar';
import { LeftSidebar, type LeftSidebarSection } from './components/LeftSidebar';
import { CodeEditorPane, type OpenEditorTab } from './components/CodeEditorPane';
import { disposeEditorModelByPath, disposeEditorModelsExcept } from './components/monacoSetup';
import { AgentWorkspace } from './components/AgentWorkspace';
import type { TeamWorkspaceTab } from './components/TeamWorkspace';
import {
  WorkspaceErrorBoundary,
  WorkspaceLoadingFallback,
  sanitizeErrorMessage,
  type SanitizedWorkspaceErrorLog,
} from './components/WorkspaceErrorBoundary';
import {
  LAZY_WORKSPACE_CONTROLLERS,
  LAZY_WORKSPACE_LABELS,
  animationStudioLazy,
  artDirectionLazy,
  executionLazy,
  helpDocumentationLazy,
  teamLazy,
  tokenBenchmarkLazy,
  type LazyWorkspaceId,
} from './components/lazyWorkspaces';
import { RightInspector, type RightInspectorTab } from './components/RightInspector';
import { BottomPanel, type BottomPanelTab } from './components/BottomPanel';
import {
  ConfirmDeleteModal,
  ConfirmDestructiveActionModal,
  RegisterProjectModal,
  RuntimeGuideModal,
  TextPromptModal,
} from './components/Modals';
import { GitSyncApprovalModal, type GitApprovalAction } from './components/GitSyncApprovalModal';
import { AppUpdateModal } from './components/AppUpdateModal';
import { evaluateUpdateInstallSafety } from './utils/appUpdateSafety';
import {
  createAgentLiveRun,
  finalizeAgentRun,
  isTerminalAgentPhase,
  reduceAgentStreamEvent,
  type AgentLiveRunState,
  type CompletedAgentRunSummary,
} from './utils/agentLiveActivity';
import {
  applyDraftChangeToTabs,
  applySaveSuccessToTabs,
  resolveSaveTarget,
  ScopedSaveCoordinator,
} from './components/editorSaveController';
import {
  buildRestoreSnapshotRequest,
  buildRollbackExecutionTaskRequest,
  buildRollbackTaskRequest,
  buildSafeRevertCommitRequest,
  type DestructiveActionRequest,
} from './components/destructiveActionConfirm';
import {
  ProjectTransitionGuard,
  SelfMutationEchoTracker,
  planReconnectReconciliation,
  planScopedRefresh,
  planTeamUpdateAction,
  useDeferredWorkspaceCache,
  type MutationRefreshKind,
} from './hooks/useDeferredWorkspaceCache';

function flattenTextFilePaths(nodes: FileNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind === 'file' && !n.isBinary) out.push(n.relativePath);
    if (n.children) out.push(...flattenTextFilePaths(n.children));
  }
  return out;
}

export default function App() {
  const client = useMemo(() => getWorkspaceClient(), []);

  // Runtime & Layout State
  const [runtime, setRuntime] = useState<RuntimeEnvironment>(() =>
    isElectronDesktopRuntime() ? 'electron-desktop' : 'browser-preview',
  );
  const [leftSection, setLeftSection] = useState<LeftSidebarSection>('explorer');
  const [centerMode, setCenterMode] = useState<CenterMode>('editor');
  const [rightTab, setRightTab] = useState<RightInspectorTab>('approvals');
  const [bottomTab, setBottomTab] = useState<BottomPanelTab>('activity');
  const [bottomCollapsed, setBottomCollapsed] = useState(false);

  // Resizable panel dimensions
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440));
  const [leftWidth, setLeftWidth] = useState(296);
  const [rightWidth, setRightWidth] = useState(316);
  const [bottomHeight, setBottomHeight] = useState(196);
  const dragStateRef = useRef<{ kind: 'left' | 'right' | 'bottom'; startPos: number; startSize: number } | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveLeftWidth = viewportWidth < 1200 ? Math.min(leftWidth, 240) : leftWidth;
  const effectiveRightWidth = viewportWidth < 1200 ? Math.min(rightWidth, 260) : rightWidth;

  // Workspace Data State
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  const [openTabs, setOpenTabs] = useState<OpenEditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const openTabsRef = useRef<OpenEditorTab[]>([]);
  const activeTabPathRef = useRef<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);

  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);
  useEffect(() => {
    activeTabPathRef.current = activeTabPath;
  }, [activeTabPath]);

  const [geminiStatus, setGeminiStatus] = useState<GeminiCliStatus | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);

  const [approvalBatches, setApprovalBatches] = useState<ApprovalBatch[]>([]);
  const [selectedOperationId, setSelectedOperationId] = useState<string | null>(null);

  const [gitState, setGitState] = useState<GitRepoState | null>(null);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [snapshots, setSnapshots] = useState<FileSnapshotRecord[]>([]);
  const [gitCheckpoints, setGitCheckpoints] = useState<GitCheckpointRecord[]>([]);
  const [teamSnapshot, setTeamSnapshot] = useState<TeamWorkspaceSnapshot | null>(null);
  const [executionWorkspace, setExecutionWorkspace] = useState<ExecutionWorkspaceSnapshot | null>(null);
  const [unityWorkspace, setUnityWorkspace] = useState<UnityWorkspaceSnapshot | null>(null);
  const [unityLoading, setUnityLoading] = useState(false);
  const { controller: deferredCache } = useDeferredWorkspaceCache({ maxProjects: 8 });
  const projectGuardRef = useRef(new ProjectTransitionGuard());
  const echoTrackerRef = useRef(new SelfMutationEchoTracker());
  const activeProjectIdRef = useRef<string | null>(null);
  const centerModeRef = useRef<CenterMode>('editor');

  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
    deferredCache.setActiveProject(activeProjectId);
  }, [activeProjectId, deferredCache]);

  useEffect(() => {
    centerModeRef.current = centerMode;
  }, [centerMode]);

  const artDirectionEntry = deferredCache.getEntry(activeProjectId, 'art_direction');
  const animationEntry = deferredCache.getEntry(activeProjectId, 'animation_studio');
  const tokenEntry = deferredCache.getEntry(activeProjectId, 'token_benchmark');
  const orcaEntry = deferredCache.getOrcaEntry();
  const animationUiState = deferredCache.getAnimationStudioUiState(activeProjectId);

  const artDirectionWorkspace: ArtDirectionWorkspaceSnapshot | null = artDirectionEntry.data;
  const animationWorkspace: AnimationStudioWorkspaceSnapshot | null = animationEntry.data;
  const tokenWorkspace = tokenEntry.data;
  const orcaDiagnostics: OrcaDiagnosticsReport | null = orcaEntry.data;

  const [activeMemberId, setActiveMemberId] = useState<string | null>(null);
  const [teamTab, setTeamTab] = useState<TeamWorkspaceTab>('overview');
  const [helpTopicId, setHelpTopicId] = useState<string | null>(null);
  const [lazyRetryVersions, setLazyRetryVersions] = useState<Record<LazyWorkspaceId, number>>({
    animation_studio: 0,
    art_direction: 0,
    execution: 0,
    team: 0,
    token_benchmark: 0,
    help: 0,
  });
  const [outputLines, setOutputLines] = useState<string[]>([
    '[workspace] GameDev AI Workspace initialized.',
  ]);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  // Modals & Download State
  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [runtimeGuideOpen, setRuntimeGuideOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateActionError, setUpdateActionError] = useState<string | null>(null);
  const [downloadingPackage, setDownloadingPackage] = useState(false);
  const [createEntryModal, setCreateEntryModal] = useState<'file' | 'directory' | null>(null);
  const [renameTargetPath, setRenameTargetPath] = useState<string | null>(null);
  const [deleteTargetPath, setDeleteTargetPath] = useState<string | null>(null);
  const [pendingDestructiveAction, setPendingDestructiveAction] = useState<DestructiveActionRequest | null>(null);
  const [pendingGitApproval, setPendingGitApproval] = useState<GitApprovalAction | null>(null);
  const [gitSyncBusy, setGitSyncBusy] = useState(false);
  const [gitApprovalError, setGitApprovalError] = useState<string | null>(null);
  const pendingGitCommitResolverRef = useRef<((committed: boolean) => void) | null>(null);
  const autoFetchInFlightRef = useRef(false);
  const lastAutoFetchAtRef = useRef(0);
  const gitStateRef = useRef<GitRepoState | null>(null);

  useEffect(() => {
    gitStateRef.current = gitState;
  }, [gitState]);

  const [liveAgentRun, setLiveAgentRun] = useState<AgentLiveRunState | null>(null);
  const liveAgentRunRef = useRef<AgentLiveRunState | null>(null);
  const [completedRunSummaries, setCompletedRunSummaries] = useState<Record<string, CompletedAgentRunSummary>>({});

  useEffect(() => {
    liveAgentRunRef.current = liveAgentRun;
  }, [liveAgentRun]);

  useEffect(() => {
    if (!client.subscribeAgentStream) return;
    return client.subscribeAgentStream((event) => {
      setLiveAgentRun((prev) => {
        const next = reduceAgentStreamEvent(prev, event);
        liveAgentRunRef.current = next;
        return next;
      });
    });
  }, [client]);

  // Desktop Auto-Updater live state & subscription
  useEffect(() => {
    let active = true;
    if (client.getAppUpdateState) {
      void client
        .getAppUpdateState()
        .then((next) => {
          if (active) setAppUpdateState(next);
        })
        .catch(() => {
          // Ignore non-critical startup update state fetch failures
        });
    }
    const unsubscribe = client.subscribeAppUpdate?.((next) => {
      if (active) setAppUpdateState(next);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [client]);

  const pendingExecutionRollbackResolverRef = useRef<{
    resolve: (res: import('../shared/types').ExecutionRollbackResult) => void;
    reject: (err: unknown) => void;
    input: RollbackExecutionTaskInput;
    task: import('../shared/types').ExecutionTaskRecord;
  } | null>(null);
  const saveCoordinatorRef = useRef(new ScopedSaveCoordinator());

  const appendOutput = useCallback((line: string) => {
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setOutputLines((prev) => [`[${stamp}] ${line}`, ...prev].slice(0, 120));
  }, []);

  const flashNotice = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setStatusNotice({ text, tone });
    setTimeout(() => {
      setStatusNotice((curr) => (curr?.text === text ? null : curr));
    }, 4500);
  }, []);

  const reportError = useCallback(
    (err: unknown, fallback: string) => {
      const msg = err instanceof Error ? err.message : fallback;
      appendOutput(`[error] ${msg}`);
      flashNotice(msg, 'error');
    },
    [appendOutput, flashNotice],
  );

  // Drag resize listeners
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      if (drag.kind === 'left') {
        setLeftWidth(Math.min(420, Math.max(220, drag.startSize + (e.clientX - drag.startPos))));
      } else if (drag.kind === 'right') {
        setRightWidth(Math.min(440, Math.max(250, drag.startSize - (e.clientX - drag.startPos))));
      } else if (drag.kind === 'bottom') {
        setBottomHeight(Math.min(420, Math.max(120, drag.startSize - (e.clientY - drag.startPos))));
      }
    };
    const handleMouseUp = () => {
      dragStateRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const startDrag = (kind: 'left' | 'right' | 'bottom', e: React.MouseEvent) => {
    e.preventDefault();
    dragStateRef.current = {
      kind,
      startPos: kind === 'bottom' ? e.clientY : e.clientX,
      startSize: kind === 'left' ? leftWidth : kind === 'right' ? rightWidth : bottomHeight,
    };
    document.body.style.cursor = kind === 'bottom' ? 'row-resize' : 'col-resize';
  };

  const deferredSliceFetchers = useMemo(
    () => ({
      art_direction: (pid: string) => client.getArtDirectionWorkspace(pid),
      animation_studio: (pid: string) => client.getAnimationStudioWorkspace(pid),
      token_benchmark: (pid: string) => client.getTokenEfficiencyWorkspace(pid),
    }),
    [client],
  );

  // Demand-driven Category C loading when active project or workspace view changes
  useEffect(() => {
    if (centerMode === 'execution') {
      void deferredCache.ensureOrcaDiagnostics(() => client.getOrcaDiagnostics());
    }
    if (!activeProjectId) return;
    if (
      centerMode === 'art_direction' ||
      centerMode === 'animation_studio' ||
      centerMode === 'token_benchmark'
    ) {
      void deferredCache.ensureSlicesForWorkspace(activeProjectId, centerMode, deferredSliceFetchers);
    }
  }, [activeProjectId, centerMode, client, deferredCache, deferredSliceFetchers]);

  // Load project-scoped data (Category B active-project critical, scoped per mutation kind)
  const refreshProjectState = useCallback(
    async (
      projectId: string,
      options: {
        resetTabs?: boolean;
        kind?: MutationRefreshKind;
        includeProjects?: boolean;
      } = {},
    ) => {
      const kind: MutationRefreshKind = options.kind ?? (options.resetTabs ? 'full_project_load' : 'manual_refresh');
      const plan = planScopedRefresh(kind, { includeProjects: options.includeProjects });

      // Full project transitions establish a new active-project generation; scoped
      // same-project mutation refreshes validate against the current active generation
      // without invalidating unrelated concurrent work.
      const transitionToken =
        kind === 'full_project_load'
          ? projectGuardRef.current.begin(projectId)
          : { projectId, generation: projectGuardRef.current.getGeneration() };

      const isStillValid = () =>
        kind === 'full_project_load'
          ? projectGuardRef.current.isCurrent(transitionToken)
          : projectGuardRef.current.isActiveProject(projectId) &&
            projectGuardRef.current.getGeneration() === transitionToken.generation;

      const [
        projList,
        tree,
        convs,
        batches,
        git,
        logs,
        snaps,
        ckpts,
        teamSnap,
        execSnap,
      ] = await Promise.all([
        plan.listProjects ? client.listProjects() : Promise.resolve(null),
        plan.fileTree ? client.getFileTree(projectId) : Promise.resolve(null),
        plan.conversations ? client.listConversations(projectId) : Promise.resolve(null),
        plan.approvalBatches ? client.listApprovalBatches(projectId) : Promise.resolve(null),
        plan.gitState ? client.getGitState(projectId) : Promise.resolve(null),
        plan.activityLogs ? client.listActivityLogs(projectId) : Promise.resolve(null),
        plan.snapshots ? client.listSnapshots(projectId) : Promise.resolve(null),
        plan.gitCheckpoints ? client.listGitCheckpoints(projectId) : Promise.resolve(null),
        plan.teamWorkspace ? client.getTeamWorkspace(projectId).catch(() => null) : Promise.resolve(undefined),
        plan.executionWorkspace ? client.getExecutionWorkspace(projectId).catch(() => null) : Promise.resolve(undefined),
      ]);

      if (!isStillValid()) return;

      if (projList !== null) setProjects(projList);
      if (tree !== null) setFileTree(tree);
      if (convs !== null) setConversations(convs);
      if (batches !== null) setApprovalBatches(batches);
      if (git !== null) setGitState(git);
      if (logs !== null) setActivityLogs(logs);
      if (snaps !== null) setSnapshots(snaps);
      if (ckpts !== null) setGitCheckpoints(ckpts);
      if (teamSnap !== undefined) {
        setTeamSnapshot(teamSnap);
        if (teamSnap) {
          setActiveMemberId((curr) =>
            curr && teamSnap.members.some((m) => m.id === curr) ? curr : (teamSnap.members[0]?.id ?? null),
          );
        } else {
          setActiveMemberId(null);
        }
      }
      if (execSnap !== undefined) {
        setExecutionWorkspace(execSnap);
      }

      if (plan.conversations && convs !== null) {
        const firstConv = convs[0] ?? null;
        if (firstConv) {
          const currentConvId = activeConversationIdRef.current;
          const resolvedConvId =
            !options.resetTabs && currentConvId && convs.some((c) => c.id === currentConvId)
              ? currentConvId
              : firstConv.id;
          setActiveConversationId(resolvedConvId);
          const convMsgs = await client.getMessages(resolvedConvId);
          if (!isStillValid()) return;
          setMessages(convMsgs);
        } else {
          setActiveConversationId(null);
          setMessages([]);
        }
      }

      if (plan.openTabs) {
        if (options.resetTabs) {
          // Clear prior project's editor models so undo stacks never bleed across projects sharing relative paths.
          disposeEditorModelsExcept(new Set());
          const textPaths = flattenTextFilePaths(tree ?? []);
          const preferred =
            textPaths.find((p) => p.endsWith('CharacterMotor.cs')) ??
            textPaths.find((p) => p.endsWith('.cs') || p.endsWith('.h')) ??
            textPaths[0] ??
            null;
          if (preferred) {
            const doc = await client.readFile(projectId, preferred);
            if (!isStillValid()) return;
            setOpenTabs([{ doc, draftContent: doc.content, isDirty: false }]);
            setActiveTabPath(doc.relativePath);
          } else {
            setOpenTabs([]);
            setActiveTabPath(null);
          }
          setAttachedFiles([]);
        } else {
          // Refresh content of open tabs cleanly outside any state updater
          const currentTabs = openTabsRef.current;
          const refreshed = (
            await Promise.all(
              currentTabs.map(async (tab) => {
                try {
                  const fresh = await client.readFile(projectId, tab.doc.relativePath);
                  return tab.isDirty ? { ...tab, doc: fresh } : { doc: fresh, draftContent: fresh.content, isDirty: false };
                } catch {
                  return null;
                }
              }),
            )
          ).filter((t): t is OpenEditorTab => t !== null);

          if (!isStillValid()) return;
          setOpenTabs(refreshed);
          const currentActive = activeTabPathRef.current;
          if (currentActive && !refreshed.some((t) => t.doc.relativePath === currentActive)) {
            setActiveTabPath(refreshed[refreshed.length - 1]?.doc.relativePath ?? null);
          }
        }
      }
    },
    [client],
  );

  // Initial workspace boot (Category A once + Category B for initial project)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [rt, projList, cliStatus] = await Promise.all([
          client.getRuntimeInfo(),
          client.listProjects(),
          client.getGeminiStatus(),
        ]);
        if (!active) return;
        const effectiveRuntime = resolveRuntimeEnvironment(rt.runtime);
        setRuntime(effectiveRuntime);
        setProjects(projList);
        setGeminiStatus(cliStatus);
        appendOutput(
          effectiveRuntime === 'electron-desktop'
            ? `Connected to Electron desktop runtime (${rt.platform}).`
            : 'Running in Browser Preview mode with development fixtures (Electron IPC unavailable in browser).',
        );
        if (projList.length > 0) {
          setActiveProjectId(projList[0].id);
          await refreshProjectState(projList[0].id, {
            resetTabs: true,
            kind: 'full_project_load',
            includeProjects: false,
          });
        }
      } catch (err) {
        if (!active) return;
        const safeDetail = sanitizeErrorMessage(err);
        reportError(
          new Error(
            `Failed to initialize workspace runtime: ${safeDetail} Please reload the app or try again.`,
          ),
          'Failed to initialize workspace runtime. Please reload the app or try again.',
        );
      }
    })();
    return () => {
      active = false;
    };
  }, [client, appendOutput, refreshProjectState, reportError]);

  // Live SSE Team Synchronization listener when connected to the Express Team Hub.
  // Keeps one persistent connection across project switches, separates team/execution scopes,
  // marks unopened deferred slices stale without background fetches, and reconciles on reconnect.
  useEffect(() => {
    if (
      runtime === 'electron-desktop' ||
      isElectronDesktopRuntime() ||
      typeof EventSource === 'undefined'
    ) {
      return;
    }
    const es = new EventSource('/api/team/stream');
    let hasConnectedOnce = false;
    let wasDisconnected = false;
    let reconciling = false;

    const refreshScopedTeam = (projectId: string) => {
      const gen = projectGuardRef.current.getGeneration();
      return client
        .getTeamWorkspace(projectId)
        .then((snap) => {
          if (
            !projectGuardRef.current.isActiveProject(projectId) ||
            projectGuardRef.current.getGeneration() !== gen
          ) {
            return;
          }
          setTeamSnapshot(snap);
          setActiveMemberId((curr) =>
            curr && snap.members.some((m) => m.id === curr) ? curr : (snap.members[0]?.id ?? null),
          );
        })
        .catch(() => {});
    };

    const refreshScopedExecution = (projectId: string) => {
      const gen = projectGuardRef.current.getGeneration();
      return client
        .getExecutionWorkspace(projectId)
        .then((execSnap) => {
          if (
            !projectGuardRef.current.isActiveProject(projectId) ||
            projectGuardRef.current.getGeneration() !== gen
          ) {
            return;
          }
          setExecutionWorkspace(execSnap);
        })
        .catch(() => {});
    };

    const refreshDeferredSlice = (projectId: string, slice: 'art_direction' | 'animation_studio' | 'token_benchmark') => {
      if (slice === 'art_direction') {
        return deferredCache.ensureSlice(projectId, 'art_direction', deferredSliceFetchers.art_direction, {
          force: true,
        });
      }
      if (slice === 'animation_studio') {
        return deferredCache.ensureSlice(projectId, 'animation_studio', deferredSliceFetchers.animation_studio, {
          force: true,
        });
      }
      return deferredCache.ensureSlice(projectId, 'token_benchmark', deferredSliceFetchers.token_benchmark, {
        force: true,
      });
    };

    const onTeamUpdate = (ev: MessageEvent) => {
      let eventProjectId: string | undefined;
      let eventTeamId: string | undefined;
      try {
        const data = JSON.parse(String(ev.data)) as { projectId?: string; teamId?: string };
        eventProjectId = data.projectId;
        eventTeamId = data.teamId;
      } catch {
        // Ignore malformed event payload
        return;
      }

      const action = planTeamUpdateAction({
        eventProjectId,
        eventTeamId,
        activeProjectId: activeProjectIdRef.current,
        activeCenterMode: centerModeRef.current,
        echoTracker: echoTrackerRef.current,
      });

      if (action.suppressedEcho || !action.targetProjectId) return;

      for (const slice of action.markStaleDeferredSlices) {
        deferredCache.markStale(action.targetProjectId, slice);
      }
      for (const slice of action.refreshDeferredSlices) {
        void refreshDeferredSlice(action.targetProjectId, slice);
      }
      if (action.refreshTeam) {
        void refreshScopedTeam(action.targetProjectId);
      }
      if (action.refreshExecution) {
        void refreshScopedExecution(action.targetProjectId);
      }
    };

    const handleConnectionReady = () => {
      if (!hasConnectedOnce) {
        hasConnectedOnce = true;
        return;
      }
      if (!wasDisconnected || reconciling) return;
      wasDisconnected = false;
      reconciling = true;

      const currentProjectId = activeProjectIdRef.current;
      const currentMode = centerModeRef.current;
      const plan = planReconnectReconciliation(currentProjectId, currentMode);

      if (plan.markAllDeferredStale) {
        deferredCache.markAllProjectSlicesStale();
      }

      const tasks: Array<Promise<unknown>> = [];
      if (currentProjectId) {
        if (plan.refreshTeam) tasks.push(refreshScopedTeam(currentProjectId));
        if (plan.refreshExecution) tasks.push(refreshScopedExecution(currentProjectId));
        for (const slice of plan.refreshActiveDeferredSlices) {
          tasks.push(refreshDeferredSlice(currentProjectId, slice));
        }
      }

      void Promise.all(tasks).finally(() => {
        reconciling = false;
      });
    };

    const handleError = () => {
      if (hasConnectedOnce) {
        wasDisconnected = true;
      }
    };

    const onSharedMindUpdate = (ev: MessageEvent) => {
      let detail: { projectId?: string } = {};
      try {
        detail = JSON.parse(String(ev.data || '{}')) as { projectId?: string };
      } catch {
        detail = {};
      }
      window.dispatchEvent(new CustomEvent('gamedev:shared-mind-update', { detail }));
    };

    es.addEventListener('team-update', onTeamUpdate as EventListener);
    es.addEventListener('shared-mind-update', onSharedMindUpdate as EventListener);
    es.addEventListener('connected', handleConnectionReady as EventListener);
    es.addEventListener('open', handleConnectionReady as EventListener);
    es.addEventListener('error', handleError as EventListener);

    return () => {
      es.removeEventListener('team-update', onTeamUpdate as EventListener);
      es.removeEventListener('shared-mind-update', onSharedMindUpdate as EventListener);
      es.removeEventListener('connected', handleConnectionReady as EventListener);
      es.removeEventListener('open', handleConnectionReady as EventListener);
      es.removeEventListener('error', handleError as EventListener);
      es.close();
    };
  }, [runtime, client, deferredCache, deferredSliceFetchers]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  const activeTab = useMemo(
    () => openTabs.find((t) => t.doc.relativePath === activeTabPath) ?? null,
    [openTabs, activeTabPath],
  );

  const availableFilePaths = useMemo(() => flattenTextFilePaths(fileTree), [fileTree]);

  const pendingApprovalCount = useMemo(
    () => approvalBatches.reduce((acc, b) => acc + b.operations.filter((o) => o.status === 'pending').length, 0),
    [approvalBatches],
  );

  const activeExecutionCount = useMemo(
    () =>
      (executionWorkspace?.tasks ?? []).filter((t) =>
        ['AWAITING_APPROVAL', 'EXECUTING', 'VERIFYING', 'VERIFICATION_FAILED', 'BLOCKED', 'ROLLBACK_REQUIRED'].includes(t.task.state),
      ).length,
    [executionWorkspace],
  );

  // Handlers
  const handleSelectProject = async (projectId: string) => {
    setPendingGitApproval(null);
    setGitApprovalError(null);
    if (pendingGitCommitResolverRef.current) {
      pendingGitCommitResolverRef.current(false);
      pendingGitCommitResolverRef.current = null;
    }
    setActiveProjectId(projectId);
    await refreshProjectState(projectId, {
      resetTabs: true,
      kind: 'full_project_load',
      includeProjects: false,
    });
    appendOutput(`Switched workspace to project ${projectId}.`);
  };

  // --- Git Remote Sync Handlers (Auto-Fetch + Explicit Approval for Mutations) ---
  const handleGitSetRemote = async (remoteName: string, remoteUrl: string) => {
    if (!activeProjectId) return;
    setGitSyncBusy(true);
    try {
      const res = await client.gitSetRemote(activeProjectId, remoteName, remoteUrl);
      setGitState(res.repoState);
      appendOutput(`[git] ${res.message}`);
      flashNotice(res.message, res.status === 'error' ? 'error' : 'info');
    } finally {
      setGitSyncBusy(false);
    }
  };

  const handleGitFetch = useCallback(
    async (options?: { silent?: boolean }) => {
      const pid = activeProjectIdRef.current;
      if (!pid || autoFetchInFlightRef.current) return;
      autoFetchInFlightRef.current = true;
      lastAutoFetchAtRef.current = Date.now();
      if (!options?.silent) {
        setGitSyncBusy(true);
      }
      try {
        const res = await client.gitFetch(pid);
        if (activeProjectIdRef.current === pid) {
          setGitState(res.repoState);
        }
        if (!options?.silent) {
          appendOutput(`[git] ${res.message}`);
          const ok = res.status === 'success' || res.status === 'up_to_date';
          flashNotice(res.message, ok ? 'info' : 'error');
        }
      } catch (err) {
        if (!options?.silent) {
          reportError(err, 'Git fetch failed.');
        }
      } finally {
        autoFetchInFlightRef.current = false;
        if (!options?.silent) {
          setGitSyncBusy(false);
        }
      }
    },
    [client, appendOutput, flashNotice],
  );

  // Automatic read-only Remote Fetch on project load, window focus (throttled), and every 2 minutes
  const hasConfiguredGitRemote = Boolean(
    gitState?.isRepository &&
      (gitState.remotes.length > 0 || Boolean(gitState.remoteSync?.remoteUrl)),
  );
  useEffect(() => {
    if (!activeProjectId || !hasConfiguredGitRemote) return;
    const runSilentFetch = (minAgeMs: number) => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastAutoFetchAtRef.current < minAgeMs) return;
      void handleGitFetch({ silent: true });
    };
    const initialTimer = window.setTimeout(() => runSilentFetch(5_000), 600);
    const intervalId = window.setInterval(() => runSilentFetch(110_000), 120_000);
    const onFocus = () => runSilentFetch(30_000);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
    };
  }, [activeProjectId, hasConfiguredGitRemote, handleGitFetch]);

  const handleRequestGitCommit = (message: string, files?: string[]): Promise<boolean> => {
    const repo = gitStateRef.current;
    if (!activeProjectId || !repo?.isRepository) {
      return Promise.resolve(false);
    }
    const allPaths = repo.changedFiles.map((f) => f.relativePath);
    const chosenFiles = files && files.length > 0 ? files : allPaths;
    if (pendingGitCommitResolverRef.current) {
      pendingGitCommitResolverRef.current(false);
      pendingGitCommitResolverRef.current = null;
    }
    setGitApprovalError(null);
    return new Promise<boolean>((resolve) => {
      pendingGitCommitResolverRef.current = resolve;
      setPendingGitApproval({
        kind: 'commit',
        branchName: repo.currentBranch || 'main',
        message,
        files: chosenFiles,
        totalChangedCount: allPaths.length,
      });
    });
  };

  const handleRequestGitPull = () => {
    const repo = gitStateRef.current;
    if (!activeProjectId || !repo?.isRepository) return;
    setGitApprovalError(null);
    setPendingGitApproval({
      kind: 'pull',
      branchName: repo.currentBranch || 'main',
      remoteName: repo.remoteSync?.remoteName || 'origin',
      upstreamBranch: repo.remoteSync?.upstreamBranch ?? null,
      behind: repo.remoteSync?.behind ?? 0,
      uncommittedCount: repo.changedFiles.length,
    });
  };

  const handleRequestGitPush = () => {
    const repo = gitStateRef.current;
    if (!activeProjectId || !repo?.isRepository) return;
    setGitApprovalError(null);
    setPendingGitApproval({
      kind: 'push',
      branchName: repo.currentBranch || 'main',
      remoteName: repo.remoteSync?.remoteName || 'origin',
      upstreamBranch: repo.remoteSync?.upstreamBranch ?? null,
      ahead: repo.remoteSync?.ahead ?? 0,
      hasUpstream: repo.remoteSync?.hasUpstream ?? false,
    });
  };

  const handleRequestGitAbortMerge = () => {
    const repo = gitStateRef.current;
    if (!activeProjectId || !repo?.isRepository) return;
    setGitApprovalError(null);
    setPendingGitApproval({
      kind: 'abort_merge',
      branchName: repo.currentBranch || 'main',
      conflictFiles: repo.conflictFiles,
    });
  };

  const handleCancelGitApproval = useCallback(() => {
    setPendingGitApproval(null);
    setGitApprovalError(null);
    if (pendingGitCommitResolverRef.current) {
      pendingGitCommitResolverRef.current(false);
      pendingGitCommitResolverRef.current = null;
    }
  }, []);

  const handleApproveGitAction = async () => {
    const action = pendingGitApproval;
    const pid = activeProjectIdRef.current;
    if (!action || !pid) return;
    setGitSyncBusy(true);
    setGitApprovalError(null);
    try {
      if (action.kind === 'commit') {
        const selectAll = action.files.length === action.totalChangedCount;
        await client.gitCommit(pid, action.message, selectAll ? undefined : action.files);
        await refreshProjectState(pid, {
          kind: 'git_commit_or_branch',
          includeProjects: false,
        });
        appendOutput(`[git] Committed ${action.files.length} file(s): "${action.message}".`);
        flashNotice(`Created Git commit (${action.files.length} file${action.files.length === 1 ? '' : 's'}).`);
        setPendingGitApproval(null);
        if (pendingGitCommitResolverRef.current) {
          pendingGitCommitResolverRef.current(true);
          pendingGitCommitResolverRef.current = null;
        }
        return;
      }

      if (action.kind === 'pull') {
        const res = await client.gitPull(pid, {
          remoteName: action.remoteName,
          approved: true,
        });
        setGitState(res.repoState);
        await refreshProjectState(pid, {
          kind: 'git_checkout_or_revert',
          includeProjects: true,
        });
        appendOutput(`[git] ${res.message}`);
        if (res.status === 'conflict') {
          setPendingGitApproval(null);
          flashNotice(res.message, 'error');
        } else if (res.status === 'error' || res.status === 'blocked') {
          setGitApprovalError(res.message);
          flashNotice(res.message, 'error');
        } else {
          setPendingGitApproval(null);
          flashNotice(res.message);
        }
        return;
      }

      if (action.kind === 'push') {
        const res = await client.gitPush(pid, {
          remoteName: action.remoteName,
          approved: true,
        });
        setGitState(res.repoState);
        await refreshProjectState(pid, {
          kind: 'git_commit_or_branch',
          includeProjects: false,
        });
        appendOutput(`[git] ${res.message}`);
        if (res.status === 'error' || res.status === 'blocked') {
          setGitApprovalError(res.message);
          flashNotice(res.message, 'error');
        } else {
          setPendingGitApproval(null);
          flashNotice(res.message);
        }
        return;
      }

      if (action.kind === 'abort_merge') {
        const res = await client.gitAbortMerge(pid, true);
        setGitState(res.repoState);
        await refreshProjectState(pid, {
          kind: 'git_checkout_or_revert',
          includeProjects: true,
        });
        appendOutput(`[git] ${res.message}`);
        if (res.status === 'error' || res.status === 'blocked') {
          setGitApprovalError(res.message);
          flashNotice(res.message, 'error');
        } else {
          setPendingGitApproval(null);
          flashNotice(res.message);
        }
      }
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      setGitApprovalError(msg);
      appendOutput(`[git-error] ${msg}`);
    } finally {
      setGitSyncBusy(false);
    }
  };

  const handleGitMarkConflictResolved = async (relativePath: string) => {
    if (!activeProjectId) return;
    setGitSyncBusy(true);
    try {
      const res = await client.gitMarkConflictResolved(activeProjectId, relativePath);
      setGitState(res.repoState);
      await refreshProjectState(activeProjectId, {
        kind: 'git_commit_or_branch',
        includeProjects: false,
      });
      appendOutput(`[git] ${res.message}`);
      flashNotice(res.message, res.status === 'success' ? 'info' : 'error');
    } catch (err) {
      reportError(err, `Failed to mark ${relativePath} resolved.`);
    } finally {
      setGitSyncBusy(false);
    }
  };

  const handleRegisterProject = async (input: { name: string; rootPath: string; engineType: EngineType }) => {
    const created = await client.registerProject(input);
    const updatedList = await client.listProjects();
    setProjects(updatedList);
    setActiveProjectId(created.id);
    await refreshProjectState(created.id, {
      resetTabs: true,
      kind: 'full_project_load',
      includeProjects: false,
    });
    appendOutput(`Registered ${created.engineType.toUpperCase()} project "${created.name}".`);
    flashNotice(`Registered project "${created.name}".`);
  };

  const handleRemoveProject = async (projectId: string) => {
    await client.removeProject(projectId);
    deferredCache.evictProject(projectId);
    const updatedList = await client.listProjects();
    setProjects(updatedList);
    if (activeProjectId === projectId) {
      const next = updatedList[0] ?? null;
      setActiveProjectId(next?.id ?? null);
      if (next) {
        await refreshProjectState(next.id, {
          resetTabs: true,
          kind: 'full_project_load',
          includeProjects: false,
        });
      } else {
        projectGuardRef.current.setActiveProject(null);
        setFileTree([]);
        disposeEditorModelsExcept(new Set());
        setOpenTabs([]);
        setActiveTabPath(null);
        setConversations([]);
        setActiveConversationId(null);
        setMessages([]);
        setAttachedFiles([]);
        setApprovalBatches([]);
        setGitState(null);
        setActivityLogs([]);
        setSnapshots([]);
        setGitCheckpoints([]);
        setTeamSnapshot(null);
        setActiveMemberId(null);
        setExecutionWorkspace(null);
        setUnityWorkspace(null);
      }
    }
    flashNotice('Removed project from workspace (local files untouched).');
  };

  const handleRefreshUnityWorkspace = useCallback(
    async (projectIdOverride?: string) => {
      const pid = projectIdOverride ?? activeProjectIdRef.current;
      if (!pid) return;
      setUnityLoading(true);
      try {
        const snap = await client.refreshUnityDiagnostics(pid);
        if (activeProjectIdRef.current === pid) {
          setUnityWorkspace(snap);
        }
      } catch (err) {
        reportError(err, 'Failed to inspect Unity CLI diagnostics.');
      } finally {
        setUnityLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (!activeProjectId) {
      setUnityWorkspace(null);
      return;
    }
    if (centerMode === 'execution' || centerMode === 'agent') {
      void handleRefreshUnityWorkspace(activeProjectId);
    }
  }, [activeProjectId, centerMode, handleRefreshUnityWorkspace]);

  const handleRequestUnityApproval = async (
    input: import('../shared/types').UnityRequestApprovalInput,
  ) => client.requestUnityApproval(input);

  const handleDecideUnityApproval = async (
    input: import('../shared/types').UnityDecideApprovalInput,
  ) => client.decideUnityApproval(input);

  const handleRevokeUnityApproval = async (
    input: import('../shared/types').UnityRevokeApprovalInput,
  ) => client.revokeUnityApproval(input);

  const handleOpenUnityProject = async (input: UnityOpenProjectInput) => {
    const res = await client.openUnityProject(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleCreateLocalUnityProject = async (input: UnityCreateProjectInput) => {
    const res = await client.createLocalUnityProject(input);
    if (res.workspace) setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleInstallUnityEditor = async (input: UnityInstallEditorInput) => {
    const res = await client.installUnityEditor(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleRunUnityBuild = async (input: UnityBuildInput) => {
    const res = await client.runUnityBuild(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleRunUnityTests = async (input: UnityTestRunInput) => {
    const res = await client.runUnityTests(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleRecompileUnityScripts = async (input: UnityRecompileInput) => {
    const res = await client.recompileUnityScripts(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity CLI: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleCancelUnityJob = async (projectId: string, jobId: string) => {
    const res = await client.cancelUnityJob(projectId, jobId);
    if (res.cancelled) {
      appendOutput(`Cancelled Unity CLI job ${jobId}.`);
      await handleRefreshUnityWorkspace();
    }
  };

  const handleInstallUnityPipeline = async (input: UnityInstallPipelineInput) => {
    const res = await client.installUnityPipeline(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity Pipeline: ${res.job.title} (${res.job.status})`);
    if (activeProjectId) {
      const nextSnaps = await client.listSnapshots(activeProjectId);
      setSnapshots(nextSnaps);
    }
    return res.job;
  };

  const handleInvokeUnityPipeline = async (input: UnityInvokePipelineInput) => {
    const res = await client.invokeUnityPipelineCommand(input);
    setUnityWorkspace(res.workspace);
    appendOutput(`Unity Pipeline: ${res.job.title} (${res.job.status})`);
    return res.job;
  };

  const handleRefreshProject = async (projectId: string) => {
    await client.refreshProject(projectId);
    if (projectId === activeProjectId) {
      // Single listProjects() inside manual_refresh + mark cached deferred slices stale
      await refreshProjectState(projectId, { kind: 'manual_refresh', includeProjects: true });
      deferredCache.markStale(projectId, 'art_direction');
      deferredCache.markStale(projectId, 'animation_studio');
      deferredCache.markStale(projectId, 'token_benchmark');
      if (
        centerModeRef.current === 'art_direction' ||
        centerModeRef.current === 'animation_studio' ||
        centerModeRef.current === 'token_benchmark'
      ) {
        await deferredCache.ensureSlicesForWorkspace(projectId, centerModeRef.current, deferredSliceFetchers, {
          force: true,
        });
      }
    } else {
      const updatedList = await client.listProjects();
      setProjects(updatedList);
    }
    appendOutput('Refreshed project structure and Git state.');
  };

  const handleOpenProjectFolder = async (projectId: string) => {
    const res = await client.openProjectInExplorer(projectId);
    appendOutput(res.message);
    flashNotice(res.message);
  };

  const handleDownloadWindowsPackage = async () => {
    if (downloadingPackage) return;
    setDownloadingPackage(true);
    try {
      const { filename, sizeBytes } = await downloadWindowsPackage();
      const kb = (sizeBytes / 1024).toFixed(1);
      appendOutput(`Downloaded ${filename} (${kb} KB).`);
      flashNotice(`Downloaded ${filename} (${kb} KB). Unzip and double-click build-windows-exe.bat on Windows 11.`);
    } catch (err) {
      reportError(err, 'Failed to download Windows 11 package.');
    } finally {
      setDownloadingPackage(false);
    }
  };

  const handleOpenFile = async (relativePath: string) => {
    if (!activeProjectId) return;
    const existing = openTabs.find((t) => t.doc.relativePath === relativePath);
    if (existing) {
      setActiveTabPath(relativePath);
      setCenterMode('editor');
      return;
    }
    try {
      const doc = await client.readFile(activeProjectId, relativePath);
      setOpenTabs((prev) => [...prev, { doc, draftContent: doc.content, isDirty: false }]);
      setActiveTabPath(doc.relativePath);
      setCenterMode('editor');
    } catch (err) {
      // If the file is a staged proposed creation not yet applied to disk, open it in the Approvals Diff Viewer
      for (const batch of approvalBatches) {
        const stagedOp = batch.operations.find((op) => op.targetPath === relativePath);
        if (stagedOp) {
          setSelectedOperationId(stagedOp.id);
          setCenterMode('approvals');
          flashNotice(
            `Opened proposed file "${relativePath.split('/').pop()}" in Approvals Diff Viewer (not written to disk until approved).`,
          );
          return;
        }
      }
      reportError(err, `Could not open ${relativePath}.`);
    }
  };

  const handleCloseTab = (relativePath: string) => {
    setOpenTabs((prev) => {
      const filtered = prev.filter((t) => t.doc.relativePath !== relativePath);
      if (activeTabPath === relativePath) {
        setActiveTabPath(filtered[filtered.length - 1]?.doc.relativePath ?? null);
      }
      return filtered;
    });
    disposeEditorModelByPath(relativePath);
  };

  const handleChangeDraft = (relativePath: string, value: string) => {
    setOpenTabs((prev) => {
      const next = applyDraftChangeToTabs(prev, relativePath, value);
      openTabsRef.current = next;
      return next;
    });
  };

  const handleSaveFile = async (relativePath: string, contentOverride?: string) => {
    const projectId = activeProjectIdRef.current;
    if (!projectId) return;
    const target = resolveSaveTarget(openTabsRef.current, relativePath, contentOverride);
    if (!target) return;
    await saveCoordinatorRef.current.runSave(target.relativePath, async () => {
      try {
        const saved = await client.saveFile(
          projectId,
          target.relativePath,
          target.content,
          target.expectedSha256,
        );
        setOpenTabs((prev) => {
          const next = applySaveSuccessToTabs(prev, target.relativePath, saved, target.content);
          openTabsRef.current = next;
          return next;
        });
        await refreshProjectState(projectId, { kind: 'file_save' });
        appendOutput(`Saved ${target.relativePath}.`);
        flashNotice(`Saved ${target.relativePath.split('/').pop()}.`);
      } catch (err) {
        reportError(err, `Failed to save ${target.relativePath}.`);
      }
    });
  };

  const handleDiscardFile = (relativePath: string) => {
    setOpenTabs((prev) =>
      prev.map((t) =>
        t.doc.relativePath === relativePath ? { ...t, draftContent: t.doc.content, isDirty: false } : t,
      ),
    );
  };

  const handleCreateEntry = async (relativePath: string) => {
    if (!activeProjectId || !createEntryModal) return;
    const initialContent =
      createEntryModal === 'file' && relativePath.endsWith('.cs')
        ? `using UnityEngine;\n\npublic class ${relativePath.split('/').pop()?.replace('.cs', '') || 'NewBehaviour'} : MonoBehaviour\n{\n}\n`
        : '';
    await client.createFile(activeProjectId, relativePath, createEntryModal, initialContent);
    await refreshProjectState(activeProjectId, { kind: 'structural_file_mutation' });
    if (createEntryModal === 'file') {
      await handleOpenFile(relativePath);
    }
    appendOutput(`Created ${createEntryModal} ${relativePath}.`);
  };

  const handleRenameEntry = async (newPath: string) => {
    if (!activeProjectId || !renameTargetPath) return;
    const oldPath = renameTargetPath;
    await client.renameFile(activeProjectId, oldPath, newPath);
    const updatedTabs = openTabsRef.current.map((t) =>
      t.doc.relativePath === oldPath ? { ...t, doc: { ...t.doc, relativePath: newPath } } : t,
    );
    openTabsRef.current = updatedTabs;
    setOpenTabs(updatedTabs);
    if (activeTabPathRef.current === oldPath) {
      activeTabPathRef.current = newPath;
      setActiveTabPath(newPath);
    }
    disposeEditorModelByPath(oldPath);
    setAttachedFiles((prev) => prev.map((p) => (p === oldPath ? newPath : p)));
    await refreshProjectState(activeProjectId, { kind: 'structural_file_mutation' });
    appendOutput(`Renamed ${oldPath} -> ${newPath}.`);
  };

  const handleConfirmDelete = async () => {
    if (!activeProjectId || !deleteTargetPath) return;
    try {
      const target = deleteTargetPath;
      await client.deleteFile(activeProjectId, target);
      handleCloseTab(target);
      setAttachedFiles((prev) => prev.filter((p) => p !== target));
      await refreshProjectState(activeProjectId, { kind: 'structural_file_mutation' });
      appendOutput(`Deleted ${target}.`);
    } catch (err) {
      reportError(err, 'Failed to delete file.');
    }
  };

  const handleSelectConversation = async (conversationId: string) => {
    try {
      setActiveConversationId(conversationId);
      const convMsgs = await client.getMessages(conversationId);
      setMessages(convMsgs);
      setCenterMode('agent');
    } catch (err) {
      reportError(err, 'Failed to load conversation.');
    }
  };

  const handleCreateConversation = async () => {
    if (!activeProjectId) return;
    try {
      const conv = await client.createConversation(activeProjectId);
      const convs = await client.listConversations(activeProjectId);
      setConversations(convs);
      setActiveConversationId(conv.id);
      setMessages([]);
      setCenterMode('agent');
    } catch (err) {
      reportError(err, 'Failed to create agent session.');
    }
  };

  const handleSendMessage = async (prompt: string) => {
    if (!activeProjectId) return;
    const projectId = activeProjectId;
    const filesSnapshot = [...attachedFiles];
    try {
      let convId = activeConversationId;
      if (!convId) {
        const created = await client.createConversation(projectId, prompt.slice(0, 42));
        convId = created.id;
        activeConversationIdRef.current = convId;
        setActiveConversationId(convId);
      }

      const nowIso = new Date().toISOString();
      const optimisticUserMsg: ChatMessage = {
        id: `optimistic_user_${Date.now()}`,
        conversationId: convId,
        role: 'user',
        category: 'discussion',
        content: prompt,
        referencedFiles: filesSnapshot,
        toolEvents: [],
        createdAt: nowIso,
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);

      const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const initialRun = createAgentLiveRun({
        runId,
        projectId,
        conversationId: convId,
        referencedFilesCount: filesSnapshot.length,
      });
      liveAgentRunRef.current = initialRun;
      setLiveAgentRun(initialRun);

      const replyMessage = await client.sendMessage({
        projectId,
        conversationId: convId,
        prompt,
        referencedFiles: filesSnapshot,
        model: geminiStatus?.activeModel ?? 'gemini-3.8-flash',
      });

      const finalized = finalizeAgentRun(liveAgentRunRef.current, {
        status: 'completed',
        approvalBatchId: replyMessage?.approvalBatchId ?? null,
      });
      if (finalized && replyMessage?.id) {
        setCompletedRunSummaries((prev) => ({
          ...prev,
          [replyMessage.id]: finalized.summary,
        }));
      }

      await refreshProjectState(projectId, { kind: 'chat_mutation' });
      if (liveAgentRunRef.current?.runId === runId) {
        liveAgentRunRef.current = null;
        setLiveAgentRun(null);
      }
    } catch (err) {
      const errText = sanitizeErrorMessage(err);
      const finalized = finalizeAgentRun(liveAgentRunRef.current, {
        status: 'error',
        errorMessage: errText,
      });
      if (finalized) {
        liveAgentRunRef.current = finalized.finalRun;
        setLiveAgentRun(finalized.finalRun);
      }
      reportError(err, 'Failed to send prompt to Gemini CLI.');
    }
  };

  const handleDecideOperation = async (operationId: string, decision: 'approve' | 'reject') => {
    if (!activeProjectId) return;
    try {
      await client.decideApprovalOperation(operationId, decision);
      await refreshProjectState(activeProjectId, {
        kind: decision === 'approve' ? 'approval_applied' : 'approval_rejected',
      });
      appendOutput(
        decision === 'approve'
          ? `Approved and applied operation ${operationId} (snapshot + checkpoint recorded).`
          : `Rejected proposed operation ${operationId}.`,
      );
      flashNotice(decision === 'approve' ? 'Approved change applied with automatic recovery snapshot.' : 'Proposed change rejected.');
    } catch (err) {
      reportError(err, `Failed to ${decision} operation.`);
    }
  };

  const handleDecideBatch = async (batchId: string, decision: 'approve' | 'reject') => {
    if (!activeProjectId) return;
    try {
      await client.decideApprovalBatch(batchId, decision);
      await refreshProjectState(activeProjectId, {
        kind: decision === 'approve' ? 'approval_applied' : 'approval_rejected',
      });
      appendOutput(
        decision === 'approve'
          ? `Approved and applied batch ${batchId} with pre-change snapshots and Git checkpoint.`
          : `Rejected approval batch ${batchId}.`,
      );
      flashNotice(decision === 'approve' ? 'Batch approved and applied safely.' : 'Approval batch rejected.');
    } catch (err) {
      reportError(err, `Failed to ${decision} batch.`);
    }
  };

  const handleRequestRestoreSnapshot = async (snapshotId: string) => {
    if (!activeProjectId) return;
    const snap = snapshots.find((s) => s.id === snapshotId);
    if (!snap) {
      reportError(new Error(`Snapshot "${snapshotId}" was not found.`), 'Snapshot unavailable.');
      return;
    }
    const openTab = openTabsRef.current.find((t) => t.doc.relativePath === snap.relativePath);
    const hasUncommittedGitChanges = Boolean(
      gitState?.changedFiles.some((f) => f.relativePath === snap.relativePath),
    );
    setPendingDestructiveAction(
      buildRestoreSnapshotRequest({
        projectId: activeProjectId,
        snapshot: snap,
        hasUnsavedEditorChanges: Boolean(openTab?.isDirty),
        hasUncommittedGitChanges,
      }),
    );
  };

  const handleRequestRollbackTask = async (taskId: string) => {
    if (!activeProjectId) return;
    const checkpoint = gitCheckpoints.find((c) => c.taskId === taskId) ?? null;
    const taskSnapshots = snapshots.filter((s) => s.taskId === taskId);
    const dirtyOpenPaths = openTabsRef.current.filter((t) => t.isDirty).map((t) => t.doc.relativePath);
    setPendingDestructiveAction(
      buildRollbackTaskRequest({
        projectId: activeProjectId,
        taskId,
        checkpoint,
        taskSnapshots,
        dirtyOpenPaths,
      }),
    );
  };

  const handleRequestGitRevertCommit = async (hash: string) => {
    if (!activeProjectId) return;
    const commit = gitState?.commits.find((c) => c.hash === hash);
    if (!commit) {
      reportError(new Error(`Commit "${hash}" was not found in history.`), 'Commit unavailable.');
      return;
    }
    setPendingDestructiveAction(
      buildSafeRevertCommitRequest({
        projectId: activeProjectId,
        commit,
        gitState,
      }),
    );
  };

  const handleCancelDestructiveAction = useCallback(() => {
    setPendingDestructiveAction(null);
    const pendingExec = pendingExecutionRollbackResolverRef.current;
    if (pendingExec) {
      pendingExecutionRollbackResolverRef.current = null;
      pendingExec.resolve({
        task: pendingExec.task,
        restoredFiles: [],
        preservedExternalFiles: [],
        summary: 'Rollback cancelled — no workspace files were changed.',
      });
    }
  }, []);

  const handleConfirmDestructiveAction = async (request: DestructiveActionRequest) => {
    // Re-verify active project scope at execution time so stale dialogs cannot mutate another project.
    const currentProjectId = activeProjectIdRef.current;
    if (!currentProjectId || currentProjectId !== request.projectId) {
      setPendingDestructiveAction(null);
      reportError(
        new Error('Active project changed before confirmation completed. Operation cancelled safely.'),
        'Project context changed.',
      );
      return;
    }

    const syncOpenTabsAfterRecovery = async (projectId: string) => {
      const currentTabs = openTabsRef.current;
      if (currentTabs.length === 0) return;
      const updatedTabs: typeof currentTabs = [];
      const removedPaths: string[] = [];
      for (const tab of currentTabs) {
        if (tab.isDirty) {
          updatedTabs.push(tab);
          continue;
        }
        try {
          const freshDoc = await client.readFile(projectId, tab.doc.relativePath);
          updatedTabs.push({ doc: freshDoc, draftContent: freshDoc.content, isDirty: false });
        } catch {
          removedPaths.push(tab.doc.relativePath);
        }
      }
      if (activeProjectIdRef.current !== projectId) return;
      for (const removed of removedPaths) {
        disposeEditorModelByPath(removed);
      }
      openTabsRef.current = updatedTabs;
      setOpenTabs(updatedTabs);
      setActiveTabPath((curr) =>
        curr && updatedTabs.some((t) => t.doc.relativePath === curr)
          ? curr
          : (updatedTabs[updatedTabs.length - 1]?.doc.relativePath ?? null),
      );
    };

    if (request.kind === 'restore_snapshot') {
      try {
        const res = await client.restoreFileSnapshot(request.targetId);
        await refreshProjectState(currentProjectId, { kind: 'rollback_mutation' });
        await syncOpenTabsAfterRecovery(currentProjectId);
        appendOutput(`Restored ${res.restoredPath} from snapshot.`);
        flashNotice(`Restored ${res.restoredPath} and updated Approval Queue & recovery log.`);
        setPendingDestructiveAction(null);
      } catch (err) {
        reportError(err, 'Failed to restore file snapshot.');
        throw err;
      }
      return;
    }

    if (request.kind === 'rollback_task') {
      try {
        const res = await client.restoreTaskRollback(request.targetId);
        await refreshProjectState(currentProjectId, { kind: 'rollback_mutation' });
        await syncOpenTabsAfterRecovery(currentProjectId);
        appendOutput(`Rolled back task ${request.targetId} (${res.restoredCount} files restored).`);
        flashNotice(`Rolled back task (${res.restoredCount} files restored) and updated Approval Queue.`);
        setPendingDestructiveAction(null);
      } catch (err) {
        reportError(err, 'Failed to roll back task.');
        throw err;
      }
      return;
    }

    if (request.kind === 'rollback_execution_task') {
      const pendingExec = pendingExecutionRollbackResolverRef.current;
      const input: RollbackExecutionTaskInput = pendingExec?.input ?? {
        taskId: request.targetId,
        actorMemberId: request.actorMemberId ?? 'local_operator',
      };
      try {
        const res = await client.rollbackExecutionTask(input);
        echoTrackerRef.current.recordAuthoritativeMutation(currentProjectId, 'execution');
        await refreshProjectState(currentProjectId, { kind: 'rollback_mutation' });
        appendOutput(`[execution] ${res.summary}`);
        flashNotice(res.summary);
        setPendingDestructiveAction(null);
        if (pendingExec) {
          pendingExecutionRollbackResolverRef.current = null;
          pendingExec.resolve(res);
        }
      } catch (err) {
        if (pendingExec) {
          pendingExecutionRollbackResolverRef.current = null;
          pendingExec.reject(err);
        }
        reportError(err, 'Failed to roll back execution task.');
        throw err;
      }
      return;
    }

    if (request.kind === 'safe_revert') {
      try {
        await client.gitRevertCommit(currentProjectId, request.targetId);
        await refreshProjectState(currentProjectId, {
          kind: 'git_checkout_or_revert',
          includeProjects: false,
        });
        appendOutput(`Safely reverted commit ${request.targetId.slice(0, 7)}.`);
        flashNotice(`Safely reverted commit ${request.targetId.slice(0, 7)}.`);
        setPendingDestructiveAction(null);
      } catch (err) {
        reportError(err, 'Failed to revert commit.');
        throw err;
      }
    }
  };

  // --- Multi-Agent Team Collaboration Handlers ---
  const applyTeamUpdate = useCallback((snap: TeamWorkspaceSnapshot, message?: string) => {
    echoTrackerRef.current.recordAuthoritativeMutation(snap.team.projectId, 'team');
    setTeamSnapshot(snap);
    setActiveMemberId((curr) =>
      curr && snap.members.some((m) => m.id === curr) ? curr : (snap.members[0]?.id ?? null),
    );
    if (message) {
      appendOutput(`[team] ${message}`);
      flashNotice(message);
    }
  }, [appendOutput, flashNotice]);

  const handleCreateTeam = async (input: CreateTeamInput) => {
    const snap = await client.createTeam(input);
    applyTeamUpdate(snap, `Created team workspace "${snap.team.name}".`);
  };

  const handleUpdateTeamHosting = async (input: UpdateTeamHostingInput) => {
    const snap = await client.updateTeamHosting(input);
    applyTeamUpdate(snap, `Saved centralized hosting and sync settings for "${snap.team.name}".`);
  };

  const handleAddTeamMember = async (input: AddTeamMemberInput) => {
    const snap = await client.addTeamMember(input);
    applyTeamUpdate(snap, `Added ${input.displayName} (${input.agentName}) to ${snap.team.name}.`);
  };

  const handleUpdateTeamMember = async (input: UpdateTeamMemberInput) => {
    try {
      const snap = await client.updateTeamMember(input);
      applyTeamUpdate(snap, 'Updated teammate and independent agent status.');
    } catch (err) {
      reportError(err, 'Failed to update team member.');
    }
  };

  const handleRemoveTeamMember = async (memberId: string) => {
    if (!teamSnapshot || !activeMemberId) return;
    try {
      const snap = await client.removeTeamMember(teamSnapshot.team.id, memberId, activeMemberId);
      applyTeamUpdate(snap, 'Removed member from team workspace.');
    } catch (err) {
      reportError(err, 'Failed to remove team member.');
    }
  };

  const handleSetFileClaim = async (input: SetFileClaimInput) => {
    try {
      const snap = await client.setFileClaim(input);
      applyTeamUpdate(
        snap,
        input.action === 'claim'
          ? `Claimed ${input.relativePath.split('/').pop()} for active agent.`
          : `Released claim on ${input.relativePath.split('/').pop()}.`,
      );
    } catch (err) {
      reportError(err, 'Failed to update file claim.');
    }
  };

  const handleCreateSharedKnowledge = async (input: CreateKnowledgeInput) => {
    const snap = await client.createSharedKnowledge(input);
    applyTeamUpdate(snap, `Published shared knowledge "${input.title}".`);
  };

  const handleTogglePinKnowledge = async (entryId: string) => {
    if (!teamSnapshot || !activeMemberId) return;
    try {
      const snap = await client.togglePinKnowledge(teamSnapshot.team.id, entryId, activeMemberId);
      applyTeamUpdate(snap, 'Updated shared knowledge pin state for team Gemini CLI context.');
    } catch (err) {
      reportError(err, 'Failed to toggle knowledge pin.');
    }
  };

  const handleDeleteSharedKnowledge = async (entryId: string) => {
    if (!teamSnapshot || !activeMemberId) return;
    try {
      const snap = await client.deleteSharedKnowledge(teamSnapshot.team.id, entryId, activeMemberId);
      applyTeamUpdate(snap, 'Removed shared knowledge entry.');
    } catch (err) {
      reportError(err, 'Failed to delete shared knowledge entry.');
    }
  };

  const handleRunTeamSync = async (input: RunTeamSyncInput) => {
    try {
      const snap = await client.runTeamSync(input);
      const latest = snap.syncEvents[0];
      applyTeamUpdate(snap, latest ? latest.summary : 'Synchronized team workspace.');
    } catch (err) {
      reportError(err, 'Team synchronization failed.');
    }
  };

  // --- Deterministic Agent Execution Framework Handlers ---
  const handleSetExecutionMode = async (mode: ExecutionMode) => {
    if (!activeProjectId) return;
    const snap = await client.setProjectExecutionMode(activeProjectId, mode);
    echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
    setExecutionWorkspace(snap);
    appendOutput(`[execution] Switched execution mode to ${mode}.`);
    flashNotice(`Execution mode set to ${mode.replace('_', ' ')}.`);
  };

  const handleCreateExecutionTask = async (input: CreateExecutionTaskInput) => {
    const detail = await client.createExecutionTask(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'execution');
    await refreshProjectState(input.projectId, { kind: 'execution_metadata_mutation' });
    appendOutput(`[execution] Staged task ${detail.task.id} (${detail.task.state}).`);
    flashNotice(`Task staged -> ${detail.task.state}.`);
    return detail;
  };

  const handleApproveExecutionPlan = async (input: ApproveExecutionPlanInput) => {
    const detail = await client.approveExecutionPlan(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_metadata_mutation' });
    }
    appendOutput(`[execution] Plan ${input.decision}d -> ${detail.task.state}.`);
    flashNotice(`Execution plan ${input.decision}d (${detail.task.state}).`);
    return detail;
  };

  const handleExecuteExecutionTask = async (input: ExecuteExecutionTaskInput) => {
    const detail = await client.executeExecutionTask(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_mutating_run' });
    }
    appendOutput(`[execution] Executed task ${detail.task.id} -> ${detail.task.state}.`);
    flashNotice(`Task execution reached state: ${detail.task.state}.`);
    return detail;
  };

  const handleRevalidateExecutionTask = async (input: RevalidateExecutionTaskInput) => {
    const detail = await client.revalidateExecutionTask(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_metadata_mutation' });
    }
    appendOutput(`[execution] Revalidated task ${detail.task.id} -> ${detail.task.state}.`);
    flashNotice(`Revalidated task (${detail.task.state}).`);
    return detail;
  };

  const handleRollbackExecutionTask = async (input: RollbackExecutionTaskInput) => {
    const currentProjectId = activeProjectIdRef.current;
    const taskDetail = executionWorkspace?.tasks.find((t) => t.task.id === input.taskId);
    if (!currentProjectId || !taskDetail) {
      throw new Error('Execution task is unavailable in the active project.');
    }
    const dirtyOpenPaths = openTabsRef.current.filter((t) => t.isDirty).map((t) => t.doc.relativePath);
    return await new Promise<import('../shared/types').ExecutionRollbackResult>((resolve, reject) => {
      pendingExecutionRollbackResolverRef.current = {
        resolve,
        reject,
        input,
        task: taskDetail.task,
      };
      setPendingDestructiveAction(
        buildRollbackExecutionTaskRequest({
          projectId: currentProjectId,
          taskDetail,
          actorMemberId: input.actorMemberId,
          dirtyOpenPaths,
        }),
      );
    });
  };

  const handleReplayExecutionTask = async (input: ReplayExecutionTaskInput) => {
    const res = await client.replayExecutionTask(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_mutating_run' });
    }
    appendOutput(`[execution] ${res.summary}`);
    flashNotice(res.summary);
    return res;
  };

  const handleCancelExecutionTask = async (input: CancelExecutionTaskInput) => {
    const detail = await client.cancelExecutionTask(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_metadata_mutation' });
    }
    appendOutput(`[execution] Cancelled task ${detail.task.id}.`);
    flashNotice(`Cancelled task ${detail.task.id}.`);
    return detail;
  };

  const handleRefreshExecutionProviders = async () => {
    const reports = await client.listExecutionProviders();
    setExecutionWorkspace((prev) => (prev ? { ...prev, providers: reports } : prev));
    appendOutput(`[providers] Refreshed health for ${reports.length} execution provider(s).`);
    flashNotice('Execution provider health and capabilities refreshed.');
  };

  const handleSetDefaultExecutionProvider = async (providerId: ExecutionProviderId) => {
    if (!activeProjectId) return;
    const snap = await client.setDefaultExecutionProvider(activeProjectId, providerId);
    echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
    setExecutionWorkspace(snap);
    appendOutput(`[providers] Default execution provider set to ${providerId}.`);
    flashNotice(`Default execution provider set to ${providerId}.`);
  };

  const handleRefreshWorktrees = async () => {
    if (!activeProjectId) return;
    const data = await client.listManagedWorktrees(activeProjectId);
    setExecutionWorkspace((prev) =>
      prev ? { ...prev, worktrees: data.worktrees, worktreeConflicts: data.conflicts } : prev,
    );
    appendOutput(`[worktrees] Inspected ${data.worktrees.length} Git worktree(s).`);
  };

  const handleCreateWorktree = async (input: CreateWorktreeInput) => {
    const created = await client.createManagedWorktree(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'execution');
    await handleRefreshWorktrees();
    appendOutput(`[worktrees] Created Git worktree on branch "${created.branchName}".`);
    flashNotice(`Created isolated Git worktree on branch "${created.branchName}".`);
  };

  const handleRemoveWorktree = async (input: RemoveWorktreeInput) => {
    const res = await client.removeManagedWorktree(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
    }
    setExecutionWorkspace((prev) =>
      prev ? { ...prev, worktrees: res.worktrees, worktreeConflicts: res.conflicts } : prev,
    );
    appendOutput(`[worktrees] Safely removed Git worktree ${res.removedWorktreeId}.`);
    flashNotice('Safely removed clean Git worktree.');
  };

  const handleRefreshOrcaDiagnostics = async () => {
    const [diag, reports] = await Promise.all([
      deferredCache.ensureOrcaDiagnostics(() => client.getOrcaDiagnostics(), { force: true }),
      client.listExecutionProviders(),
    ]);
    setExecutionWorkspace((prev) => (prev ? { ...prev, providers: reports } : prev));
    if (diag) {
      appendOutput(
        `[orca] Rechecked Orca CLI capabilities (installed=${diag.installed}, connected=${diag.runtimeConnected}, enforcement=${diag.approvalEnforcementLevel}).`,
      );
      flashNotice(
        diag.installed
          ? `Orca CLI ${diag.version ?? 'unknown'} checked (${diag.approvalEnforcementLevel} / ${diag.executionTrustLevel}).`
          : 'Orca CLI not detected on this host (fail-closed).',
      );
    }
  };

  const handleTestOrcaConnection = async () => {
    const diag = await client.testOrcaConnection();
    deferredCache.setAuthoritativeOrcaDiagnostics(diag);
    appendOutput(
      `[orca] Connection test completed (connected=${diag.runtimeConnected}, geminiAgent=${diag.geminiAgentInstalled}).`,
    );
    flashNotice(
      diag.runtimeConnected
        ? `Orca runtime connected (version ${diag.version ?? 'unknown'}).`
        : diag.unavailableReason ?? 'Orca runtime is not connected.',
      diag.runtimeConnected ? 'info' : 'error',
    );
  };

  const handleOpenOrcaApp = async () => {
    const res = await client.openOrcaApp();
    deferredCache.setAuthoritativeOrcaDiagnostics(res.diagnostics);
    appendOutput(`[orca] ${res.message}`);
    flashNotice(res.message, res.opened ? 'info' : 'error');
  };

  const handleSwitchTaskProvider = async (input: SwitchTaskProviderInput): Promise<SwitchTaskProviderResult> => {
    const res = await client.switchTaskProvider(input);
    if (activeProjectId) {
      echoTrackerRef.current.recordAuthoritativeMutation(activeProjectId, 'execution');
      await refreshProjectState(activeProjectId, { kind: 'execution_metadata_mutation' });
    }
    appendOutput(
      `[providers] Switched task ${input.taskId} from ${res.switchAudit.fromProvider} -> ${res.switchAudit.toProvider} (attempt #${res.switchAudit.newAttemptNumber}; new approval required).`,
    );
    flashNotice(res.warning);
    return res;
  };

  const handleDetectExternalChanges = async (taskId: string): Promise<ExternalChangeDetectionResult> => {
    const res = await client.detectExternalChanges(taskId);
    appendOutput(`[execution] External change check for ${taskId}: ${res.summary}`);
    flashNotice(res.summary, res.hasExternalChanges ? 'error' : 'info');
    return res;
  };

  // --- Project Art Direction System Handlers (Global Phase 3) ---
  const handleRefreshArtDirection = async () => {
    if (!activeProjectId) return;
    await deferredCache.ensureSlice(activeProjectId, 'art_direction', deferredSliceFetchers.art_direction, { force: true });
  };

  const handleSaveArtBibleDraft = async (input: SaveArtBibleDraftInput) => {
    const snap = await client.saveArtBibleDraft(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Saved Project Art Bible draft v${snap.artBible?.latestVersion ?? '?'}.`);
  };

  const handleApproveArtBibleVersion = async (
    input: ApproveArtBibleVersionInput,
  ): Promise<ArtDirectionImpactReportRecord> => {
    const res = await client.approveArtBibleVersion(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', res.workspace);
    deferredCache.invalidate(input.projectId, 'animation_studio');
    appendOutput(`[art] ${res.impactReport.summary}`);
    flashNotice(res.impactReport.summary);
    return res.impactReport;
  };

  const handleCreateReferenceAsset = async (input: CreateReferenceAssetInput) => {
    const snap = await client.createReferenceAsset(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Registered reference asset "${input.name}" [${input.role}].`);
  };

  const handleApproveReferenceAsset = async (input: ApproveReferenceAssetInput) => {
    const snap = await client.approveReferenceAsset(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Marked reference ${input.referenceId} as ${input.decision}.`);
  };

  const handleUpsertCharacterProfile = async (input: UpsertCharacterProfileInput) => {
    const snap = await client.upsertCharacterProfile(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Saved persistent character identity "${input.name}".`);
  };

  const handleUpsertArtDirectionProfile = async (input: UpsertArtDirectionProfileInput) => {
    const snap = await client.upsertArtDirectionProfile(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Saved production profile "${input.name}" [${input.category}].`);
  };

  const handleSaveAssetRecipe = async (input: SaveAssetRecipeInput) => {
    const snap = await client.saveAssetRecipe(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', snap);
    appendOutput(`[art] Saved Asset Production Recipe "${input.name}".`);
  };

  const handleCompileAssetContract = async (
    input: CompileAssetContractInput,
  ): Promise<AssetProductionContractRecord> => {
    const res = await client.compileAssetContract(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', res.workspace);
    appendOutput(
      `[art] Compiled contract ${res.contract.id} for "${res.contract.assetId}" (${res.contract.approvalStatus}).`,
    );
    return res.contract;
  };

  const handleApproveAssetContract = async (
    input: ApproveAssetContractInput,
  ): Promise<AssetProductionContractRecord> => {
    const res = await client.approveAssetContract(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'art-direction');
    deferredCache.setAuthoritativeData(input.projectId, 'art_direction', res.workspace);
    deferredCache.invalidate(input.projectId, 'animation_studio');
    appendOutput(`[art] Approved Asset Production Contract ${res.contract.id}.`);
    flashNotice(`Approved contract ${res.contract.id}.`);
    return res.contract;
  };

  // --- Animation Art Studio Handlers (Global Phase 4) ---
  const handleRefreshAnimationStudio = async () => {
    if (!activeProjectId) return;
    await deferredCache.ensureSlicesForWorkspace(activeProjectId, 'animation_studio', deferredSliceFetchers, {
      force: true,
    });
  };

  const handleCreateAnimationProject = async (input: CreateAnimationProjectInput) => {
    const res = await client.createAnimationProject(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Created Animation Project "${res.animationProject.name}".`);
  };

  const handleCreateAnimationTask = async (input: CreateAnimationTaskInput) => {
    const res = await client.createAnimationTask(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] ${res.deduplicated ? 'Deduplicated' : 'Staged'} task "${res.task.title}" (job ${res.job.id}, ${res.job.status}).`,
    );
  };

  const handleApproveAnimationJob = async (input: ApproveAnimationJobInput) => {
    const res = await client.approveAnimationJob(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Job ${res.job.id} -> ${res.job.status}.`);
  };

  const handleCancelAnimationJob = async (input: CancelAnimationJobInput) => {
    const res = await client.cancelAnimationJob(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Cancelled job ${res.job.id} (${res.job.cancellationState}).`);
  };

  const handleReplayAnimationProcessing = async (input: ReplayAnimationProcessingInput) => {
    const res = await client.replayAnimationProcessing(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Replayed local PNG processing -> rev ${res.version.revisionNumber} (0 cloud calls).`);
  };

  const handleCreateAnimationFrameRevision = async (input: CreateFrameRevisionInput) => {
    const res = await client.createAnimationFrameRevision(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Created frame revision rev ${res.version.revisionNumber} for frame #${input.frameIndex}.`);
  };

  const handleCreateSkeletalClipRevision = async (input: EditSkeletalClipRevisionInput) => {
    const res = await client.createSkeletalClipRevision(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Created 2D skeletal revision rev ${res.version.revisionNumber} (${res.clip.keyframes.length} keyframes, validation=${res.validationRun.overallStatus}).`,
    );
  };

  const handleCreateCharacter3DClipRevision = async (input: EditCharacter3DClipRevisionInput) => {
    const res = await client.createCharacter3DClipRevision(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Created 3D character revision rev ${res.version.revisionNumber} (${res.clip.keyframes.length} keyframes, rootMotion=${res.clip.rootMotionMode}, validation=${res.validationRun.overallStatus}).`,
    );
  };

  const handleRetargetCharacter3DClip = async (input: RetargetCharacter3DClipInput) => {
    const res = await client.retargetCharacter3DClip(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Retargeted 3D clip -> target=${res.retargetingReport.targetRigType} (compatible=${res.retargetingReport.compatible}, mapped=${res.retargetingReport.mappedBones.length}, unmapped=${res.retargetingReport.unmappedAnimatedBones.length}).`,
    );
    return res.retargetingReport;
  };

  const handleRunVisualConsistency = async (
    input: RunVisualConsistencyInput,
  ): Promise<VisualConsistencyRunRecord> => {
    const res = await client.runVisualConsistencyValidation(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Visual Consistency Validation -> ${res.validationRun.overallStatus} (canApprove=${res.validationRun.canApprove}).`,
    );
    return res.validationRun;
  };

  const handleReviewAnimationVersion = async (input: ReviewAnimationVersionInput) => {
    const res = await client.reviewAnimationVersion(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(`[animation] Marked revision ${res.version.revisionNumber} as ${res.version.reviewStatus}.`);
  };

  const handlePlanUnityImport = async (input: PlanUnityImportInput): Promise<UnityAssetImportRecord> => {
    const res = await client.planUnityAssetImport(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Planned Unity 2D import ${res.importRecord.id} -> ${res.importRecord.destinationDir} (${res.importRecord.proposedFiles.length} files).`,
    );
    return res.importRecord;
  };

  const handleApproveUnityImport = async (input: ApproveUnityImportInput): Promise<UnityAssetImportRecord> => {
    const res = await client.approveUnityAssetImport(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    if (activeProjectId) {
      await refreshProjectState(activeProjectId, { kind: 'unity_import_mutation' });
    }
    appendOutput(`[animation] Unity 2D import ${res.importRecord.id} -> ${res.importRecord.approvalStatus}.`);
    return res.importRecord;
  };

  const handleRollbackUnityImport = async (input: RollbackUnityImportInput) => {
    const res = await client.rollbackUnityAssetImport(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    if (activeProjectId) {
      await refreshProjectState(activeProjectId, { kind: 'unity_import_mutation' });
    }
    appendOutput(
      `[animation] Rolled back Unity import ${input.importId}: restored=${res.restoredFiles.length}, deleted=${res.deletedFiles.length}, preservedExternal=${res.preservedExternalEdits.length}.`,
    );
    return {
      restoredFiles: res.restoredFiles,
      deletedFiles: res.deletedFiles,
      preservedExternalEdits: res.preservedExternalEdits,
    };
  };

  const handleLoadAssetLineage = useCallback(
    async (projectId: string, assetVersionId: string): Promise<AssetLineageManifest> => {
      return client.getAssetLineageManifest(projectId, assetVersionId);
    },
    [client],
  );

  const handleUpdateAnimationBudget = async (input: UpdateAnimationBudgetInput) => {
    const res = await client.updateAnimationCostBudget(input);
    echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'animation-studio');
    deferredCache.setAuthoritativeData(input.projectId, 'animation_studio', res.workspace);
    appendOutput(
      `[animation] Updated animation cost limits (per-job $${res.budget.perJobLimitUsd.toFixed(2)}, project $${res.budget.projectBudgetLimitUsd.toFixed(2)}).`,
    );
  };

  const handleOpenHelpTopic = (topicId: string) => {
    setHelpTopicId(topicId);
    setCenterMode('help');
  };

  const handleRetryLazyWorkspace = useCallback((workspaceId: LazyWorkspaceId) => {
    const nextGen = LAZY_WORKSPACE_CONTROLLERS[workspaceId].retry();
    setLazyRetryVersions((prev) => ({ ...prev, [workspaceId]: nextGen }));
    appendOutput(`[workspace] Retrying load for ${LAZY_WORKSPACE_LABELS[workspaceId]} (attempt #${nextGen + 1}).`);
  }, [appendOutput]);

  const handleLazyWorkspaceError = useCallback(
    (record: SanitizedWorkspaceErrorLog) => {
      const label =
        LAZY_WORKSPACE_LABELS[record.workspaceId as LazyWorkspaceId] ?? record.workspaceId;
      appendOutput(`[workspace-error] ${label} failed (${record.errorName}): ${record.message}`);
      flashNotice(`${label} failed to load. You can retry or switch to another workspace.`, 'error');
    },
    [appendOutput, flashNotice],
  );

  // --- Desktop Auto-Updater Handlers (Phase C) ---
  const handleCheckForAppUpdates = useCallback(async () => {
    if (!client.checkForAppUpdates) return;
    setUpdateBusy(true);
    setUpdateActionError(null);
    try {
      const next = await client.checkForAppUpdates({ manual: true });
      setAppUpdateState(next);
      appendOutput(`[updates] ${next.statusMessage}`);
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      setUpdateActionError(msg);
      appendOutput(`[updates] Check failed: ${msg}`);
    } finally {
      setUpdateBusy(false);
    }
  }, [appendOutput, client]);

  const handleDownloadAppUpdate = useCallback(async () => {
    if (!client.downloadAppUpdate) return;
    setUpdateBusy(true);
    setUpdateActionError(null);
    try {
      const next = await client.downloadAppUpdate({ approved: true });
      setAppUpdateState(next);
      appendOutput(`[updates] Approved download: ${next.statusMessage}`);
      flashNotice(next.statusMessage);
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      setUpdateActionError(msg);
      appendOutput(`[updates] Download failed: ${msg}`);
    } finally {
      setUpdateBusy(false);
    }
  }, [appendOutput, client, flashNotice]);

  const handleInstallAppUpdate = useCallback(
    async (input: AppUpdateInstallInput) => {
      if (!client.installAppUpdate) return;
      setUpdateBusy(true);
      setUpdateActionError(null);
      try {
        const res = await client.installAppUpdate(input);
        appendOutput(`[updates] ${res.message}`);
        flashNotice(res.message);
        if (client.getAppUpdateState) {
          const refreshed = await client.getAppUpdateState();
          setAppUpdateState(refreshed);
        }
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        setUpdateActionError(msg);
        appendOutput(`[updates] Install failed: ${msg}`);
      } finally {
        setUpdateBusy(false);
      }
    },
    [appendOutput, client, flashNotice],
  );

  const handleOpenUpdateReleasePage = useCallback(
    async (url: string) => {
      if (!client.openAppUpdateReleasePage) return;
      try {
        const res = await client.openAppUpdateReleasePage(url);
        if (!res.opened) {
          setUpdateActionError('Could not open the GitHub Releases page automatically.');
        }
      } catch (err) {
        setUpdateActionError(sanitizeErrorMessage(err));
      }
    },
    [client],
  );

  const updateInstallSafety = useMemo(() => {
    const dirtyFiles = openTabs.filter((t) => t.isDirty).map((t) => t.doc.relativePath);
    const activeAgentRun = Boolean(liveAgentRun && !isTerminalAgentPhase(liveAgentRun.phase));
    const activeExecTasks = (executionWorkspace?.tasks ?? []).filter(
      (t) => t.task.state === 'EXECUTING' || t.task.state === 'VERIFYING',
    ).length;
    const runningRecentUnityJobs = (unityWorkspace?.recentJobs ?? []).filter(
      (j) => j.status === 'running',
    ).length;
    const activeUnityJobs = Math.max(runningRecentUnityJobs, unityWorkspace?.activeJobId ? 1 : 0);
    const gitMergeInProgress = Boolean(gitState?.mergeInProgress || gitState?.hasMergeConflicts);
    return evaluateUpdateInstallSafety({
      dirtyFiles,
      activeAgentRun,
      activeExecutionTaskCount: activeExecTasks,
      activeUnityJobCount: activeUnityJobs,
      gitMergeInProgress,
    });
  }, [
    executionWorkspace?.tasks,
    gitState?.hasMergeConflicts,
    gitState?.mergeInProgress,
    liveAgentRun,
    openTabs,
    unityWorkspace?.activeJobId,
    unityWorkspace?.recentJobs,
  ]);

  const LazyTeamWorkspace = teamLazy.getComponent();
  const LazyHelpDocumentationWorkspace = helpDocumentationLazy.getComponent();
  const LazyArtDirectionWorkspace = artDirectionLazy.getComponent();
  const LazyAnimationStudioWorkspace = animationStudioLazy.getComponent();
  const LazyTokenBenchmarkWorkspace = tokenBenchmarkLazy.getComponent();
  const LazyExecutionWorkspace = executionLazy.getComponent();

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0e1116] text-slate-200 overflow-hidden">
      <TopBar
        activeProject={activeProject}
        centerMode={centerMode}
        onChangeCenterMode={setCenterMode}
        pendingApprovalCount={pendingApprovalCount}
        activeExecutionCount={activeExecutionCount}
        teamConflictCount={teamSnapshot?.conflicts.length ?? 0}
        runtime={runtime}
        downloadingPackage={downloadingPackage}
        onDownloadWindowsPackage={handleDownloadWindowsPackage}
        onOpenRegisterProject={() => setRegisterModalOpen(true)}
        onOpenRuntimeGuide={() => setRuntimeGuideOpen(true)}
        updateState={appUpdateState}
        onOpenUpdateModal={() => {
          setUpdateActionError(null);
          setUpdateModalOpen(true);
        }}
      />

      {statusNotice && (
        <div
          role={statusNotice.tone === 'error' ? 'alert' : 'status'}
          className={`px-4 py-1.5 border-b text-xs flex items-center justify-between shrink-0 ${
            statusNotice.tone === 'error'
              ? 'bg-red-950/60 border-red-900/70 text-red-200'
              : 'bg-[#172133] border-[#253654] text-blue-200'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button type="button" onClick={() => setStatusNotice(null)} className="text-slate-400 hover:text-white text-[11px]">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Workbench Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LeftSidebar
          width={effectiveLeftWidth}
          activeSection={leftSection}
          onChangeSection={setLeftSection}
          projects={projects}
          activeProject={activeProject}
          onSelectProject={handleSelectProject}
          onRefreshProject={handleRefreshProject}
          onRemoveProject={handleRemoveProject}
          onOpenProjectFolder={handleOpenProjectFolder}
          onOpenRegisterProject={() => setRegisterModalOpen(true)}
          fileTree={fileTree}
          activeFilePath={activeTabPath}
          onOpenFile={handleOpenFile}
          onRequestNewFile={(kind) => setCreateEntryModal(kind)}
          onRequestDeleteFile={(path) => setDeleteTargetPath(path)}
          onRequestRenameFile={(path) => setRenameTargetPath(path)}
          onSearchCode={(query) => (activeProjectId ? client.searchFiles(activeProjectId, query) : Promise.resolve([]))}
          gitState={gitState}
          gitSyncBusy={gitSyncBusy}
          onInitGit={async () => {
            if (!activeProjectId) return;
            await client.initGitRepo(activeProjectId);
            await refreshProjectState(activeProjectId, {
              kind: 'git_commit_or_branch',
              includeProjects: true,
            });
          }}
          onGitCommit={handleRequestGitCommit}
          onGitCreateBranch={async (name) => {
            if (!activeProjectId) return;
            await client.gitCreateBranch(activeProjectId, name, true);
            await refreshProjectState(activeProjectId, {
              kind: 'git_commit_or_branch',
              includeProjects: true,
            });
            flashNotice(`Created and switched to branch "${name}".`);
          }}
          onGitCheckoutBranch={async (name) => {
            if (!activeProjectId) return;
            await client.gitCheckoutBranch(activeProjectId, name);
            await refreshProjectState(activeProjectId, {
              kind: 'git_checkout_or_revert',
              includeProjects: true,
            });
            flashNotice(`Switched to branch "${name}".`);
          }}
          onGitRevertCommit={handleRequestGitRevertCommit}
          onGitSetRemote={handleGitSetRemote}
          onGitFetch={() => handleGitFetch({ silent: false })}
          onRequestGitPull={handleRequestGitPull}
          onRequestGitPush={handleRequestGitPush}
          onGitMarkConflictResolved={handleGitMarkConflictResolved}
          onRequestGitAbortMerge={handleRequestGitAbortMerge}
          conversations={conversations}
          activeConversationId={activeConversationId}
          onSelectConversation={handleSelectConversation}
          onCreateConversation={handleCreateConversation}
          teamSnapshot={teamSnapshot}
          activeTeamTab={teamTab}
          onOpenTeamTab={(tab) => {
            setTeamTab(tab);
            setCenterMode('team');
          }}
        />

        {/* Left Resize Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize left sidebar"
          onMouseDown={(e) => startDrag('left', e)}
          className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-blue-500/40 transition-colors"
        />

        {/* Center + Bottom Column */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {centerMode === 'team' ? (
              <WorkspaceErrorBoundary
                workspaceId="team"
                workspaceLabel={LAZY_WORKSPACE_LABELS.team}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('team')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.team} />}>
                  <LazyTeamWorkspace
                    key={`team-${lazyRetryVersions.team}`}
                    projectId={activeProjectId ?? ''}
                    projectBranch={activeProject?.gitBranch ?? null}
                    snapshot={teamSnapshot}
                    activeMemberId={activeMemberId}
                    onSelectActiveMember={setActiveMemberId}
                    activeTab={teamTab}
                    onChangeTab={setTeamTab}
                    availableFilePaths={availableFilePaths}
                    onOpenFile={handleOpenFile}
                    onCreateTeam={handleCreateTeam}
                    onUpdateHosting={handleUpdateTeamHosting}
                    onAddMember={handleAddTeamMember}
                    onUpdateMember={handleUpdateTeamMember}
                    onRemoveMember={handleRemoveTeamMember}
                    onSetFileClaim={handleSetFileClaim}
                    onCreateKnowledge={handleCreateSharedKnowledge}
                    onTogglePinKnowledge={handleTogglePinKnowledge}
                    onDeleteKnowledge={handleDeleteSharedKnowledge}
                    onRunSync={handleRunTeamSync}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'help' ? (
              <WorkspaceErrorBoundary
                workspaceId="help"
                workspaceLabel={LAZY_WORKSPACE_LABELS.help}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('help')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.help} />}>
                  <LazyHelpDocumentationWorkspace
                    key={`help-${lazyRetryVersions.help}`}
                    initialTopicId={helpTopicId}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'art_direction' ? (
              <WorkspaceErrorBoundary
                workspaceId="art_direction"
                workspaceLabel={LAZY_WORKSPACE_LABELS.art_direction}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('art_direction')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.art_direction} />}>
                  <LazyArtDirectionWorkspace
                    key={`art_direction-${lazyRetryVersions.art_direction}`}
                    project={activeProject}
                    workspace={artDirectionWorkspace}
                    teamSnapshot={teamSnapshot}
                    activeMemberId={activeMemberId}
                    onRefresh={handleRefreshArtDirection}
                    onSaveArtBibleDraft={handleSaveArtBibleDraft}
                    onApproveArtBibleVersion={handleApproveArtBibleVersion}
                    onCreateReferenceAsset={handleCreateReferenceAsset}
                    onApproveReferenceAsset={handleApproveReferenceAsset}
                    onUpsertCharacterProfile={handleUpsertCharacterProfile}
                    onUpsertArtDirectionProfile={handleUpsertArtDirectionProfile}
                    onSaveAssetRecipe={handleSaveAssetRecipe}
                    onCompileAssetContract={handleCompileAssetContract}
                    onApproveAssetContract={handleApproveAssetContract}
                    onOpenHelpTopic={handleOpenHelpTopic}
                    loadingState={artDirectionEntry.status}
                    loadError={artDirectionEntry.error}
                    onRetryLoad={handleRefreshArtDirection}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'animation_studio' ? (
              <WorkspaceErrorBoundary
                workspaceId="animation_studio"
                workspaceLabel={LAZY_WORKSPACE_LABELS.animation_studio}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('animation_studio')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.animation_studio} />}>
                  <LazyAnimationStudioWorkspace
                    key={`animation_studio-${lazyRetryVersions.animation_studio}`}
                    project={activeProject}
                    artDirectionWorkspace={artDirectionWorkspace}
                    workspace={animationWorkspace}
                    activeMemberId={activeMemberId}
                    onRefresh={handleRefreshAnimationStudio}
                    onCreateProject={handleCreateAnimationProject}
                    onCreateTask={handleCreateAnimationTask}
                    onApproveJob={handleApproveAnimationJob}
                    onCancelJob={handleCancelAnimationJob}
                    onReplayProcessing={handleReplayAnimationProcessing}
                    onCreateFrameRevision={handleCreateAnimationFrameRevision}
                    onCreateSkeletalClipRevision={handleCreateSkeletalClipRevision}
                    onCreateCharacter3DClipRevision={handleCreateCharacter3DClipRevision}
                    onRetargetCharacter3DClip={handleRetargetCharacter3DClip}
                    onRunValidation={handleRunVisualConsistency}
                    onReviewVersion={handleReviewAnimationVersion}
                    onPlanUnityImport={handlePlanUnityImport}
                    onApproveUnityImport={handleApproveUnityImport}
                    onRollbackUnityImport={handleRollbackUnityImport}
                    onLoadLineage={handleLoadAssetLineage}
                    onUpdateBudget={handleUpdateAnimationBudget}
                    onOpenHelpTopic={handleOpenHelpTopic}
                    onSwitchToArtDirection={() => setCenterMode('art_direction')}
                    loadingState={animationUiState.status}
                    loadError={animationUiState.error}
                    onRetryLoad={handleRefreshAnimationStudio}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'token_benchmark' ? (
              <WorkspaceErrorBoundary
                workspaceId="token_benchmark"
                workspaceLabel={LAZY_WORKSPACE_LABELS.token_benchmark}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('token_benchmark')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.token_benchmark} />}>
                  <LazyTokenBenchmarkWorkspace
                    key={`token_benchmark-${lazyRetryVersions.token_benchmark}`}
                    project={activeProject}
                    workspace={tokenWorkspace}
                    loadingState={tokenEntry.status}
                    loadError={tokenEntry.error}
                    onRetryLoad={async () => {
                      if (!activeProjectId) return;
                      await deferredCache.ensureSlice(
                        activeProjectId,
                        'token_benchmark',
                        deferredSliceFetchers.token_benchmark,
                        { force: true },
                      );
                    }}
                    onRefresh={async () => {
                      if (!activeProjectId) return;
                      await deferredCache.ensureSlice(
                        activeProjectId,
                        'token_benchmark',
                        deferredSliceFetchers.token_benchmark,
                        { force: true },
                      );
                    }}
                    onRunBenchmark={async (input) => {
                      const res = await client.runTokenBenchmark(input);
                      echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'token-benchmark');
                      deferredCache.setAuthoritativeData(input.projectId, 'token_benchmark', res.workspace);
                    }}
                    onCompareRuns={(baselineRunId, optimizedRunId) =>
                      client.compareTokenBenchmarkRuns(baselineRunId, optimizedRunId)
                    }
                    onPreviewContext={(input) => client.previewContextEngineering(input)}
                    onUpdateBudgetPolicy={async (input) => {
                      const res = await client.updateTokenBudgetPolicy(input);
                      echoTrackerRef.current.recordAuthoritativeMutation(input.projectId, 'token-benchmark');
                      deferredCache.setAuthoritativeData(input.projectId, 'token_benchmark', res.workspace);
                    }}
                    onExportReport={async (format) => {
                      if (!activeProjectId) throw new Error('No active project selected.');
                      return client.exportTokenBenchmarkReport(activeProjectId, format);
                    }}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'execution' ? (
              <WorkspaceErrorBoundary
                workspaceId="execution"
                workspaceLabel={LAZY_WORKSPACE_LABELS.execution}
                resetKey={activeProjectId}
                onRetry={() => handleRetryLazyWorkspace('execution')}
                onReturnToSafeWorkspace={() => setCenterMode('editor')}
                onError={handleLazyWorkspaceError}
              >
                <Suspense fallback={<WorkspaceLoadingFallback workspaceLabel={LAZY_WORKSPACE_LABELS.execution} />}>
                  <LazyExecutionWorkspace
                    key={`execution-${lazyRetryVersions.execution}`}
                    project={activeProject}
                    runtime={runtime}
                    workspace={executionWorkspace}
                    orcaDiagnostics={orcaDiagnostics}
                    unityWorkspace={unityWorkspace}
                    unityLoading={unityLoading}
                    teamSnapshot={teamSnapshot}
                    activeMemberId={activeMemberId}
                    availableFilePaths={availableFilePaths}
                    activeModel={geminiStatus?.activeModel ?? 'gemini-3.8-flash'}
                    onChangeMode={handleSetExecutionMode}
                    onRefreshProviders={handleRefreshExecutionProviders}
                    onSetDefaultProvider={handleSetDefaultExecutionProvider}
                    onRefreshOrcaDiagnostics={handleRefreshOrcaDiagnostics}
                    onTestOrcaConnection={handleTestOrcaConnection}
                    onOpenOrcaApp={handleOpenOrcaApp}
                    onSwitchTaskProvider={handleSwitchTaskProvider}
                    onDetectExternalChanges={handleDetectExternalChanges}
                    onRefreshWorktrees={handleRefreshWorktrees}
                    onCreateWorktree={handleCreateWorktree}
                    onRemoveWorktree={handleRemoveWorktree}
                    onCreateTask={handleCreateExecutionTask}
                    onApprovePlan={handleApproveExecutionPlan}
                    onExecuteTask={handleExecuteExecutionTask}
                    onRevalidateTask={handleRevalidateExecutionTask}
                    onRollbackTask={handleRollbackExecutionTask}
                    onReplayTask={handleReplayExecutionTask}
                    onCancelTask={handleCancelExecutionTask}
                    onRefreshUnity={() => handleRefreshUnityWorkspace()}
                    onRequestUnityApproval={handleRequestUnityApproval}
                    onDecideUnityApproval={handleDecideUnityApproval}
                    onRevokeUnityApproval={handleRevokeUnityApproval}
                    onOpenUnityProject={handleOpenUnityProject}
                    onCreateLocalUnityProject={handleCreateLocalUnityProject}
                    onInstallUnityEditor={handleInstallUnityEditor}
                    onRunUnityBuild={handleRunUnityBuild}
                    onRunUnityTests={handleRunUnityTests}
                    onRecompileUnityScripts={handleRecompileUnityScripts}
                    onCancelUnityJob={handleCancelUnityJob}
                    onInstallUnityPipeline={handleInstallUnityPipeline}
                    onInvokeUnityPipeline={handleInvokeUnityPipeline}
                    onOpenFile={handleOpenFile}
                    onOpenHelpTopic={handleOpenHelpTopic}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            ) : centerMode === 'agent' ? (
              <AgentWorkspace
                geminiStatus={geminiStatus}
                activeConversation={conversations.find((c) => c.id === activeConversationId) ?? null}
                messages={messages}
                availableFilePaths={availableFilePaths}
                attachedFiles={attachedFiles}
                executionMode={executionWorkspace?.activeMode ?? 'controlled'}
                unityWorkspace={unityWorkspace}
                actorName={
                  teamSnapshot?.members.find((m) => m.id === activeMemberId)?.displayName ?? 'Local Developer'
                }
                onChangeExecutionMode={handleSetExecutionMode}
                onOpenExecutionWorkspace={() => setCenterMode('execution')}
                onProposeUnityAction={async (input) => {
                  if (!activeProjectId) throw new Error('No active project selected.');
                  return client.proposeUnityAgentAction({
                    projectId: activeProjectId,
                    ...input,
                  });
                }}
                onApproveUnityProposal={async (proposal) => {
                  if (!activeProjectId) throw new Error('No active project selected.');
                  const approverMemberId = activeMemberId ?? teamSnapshot?.members[0]?.id;
                  if (!approverMemberId) {
                    throw new Error('Select an active human team member before approving Unity proposals.');
                  }
                  const approveBound = async (
                    req: import('../shared/types').UnityRequestApprovalInput,
                  ): Promise<string> => {
                    const staged = await handleRequestUnityApproval({
                      ...req,
                      requesterType: 'agent',
                      requesterId: proposal.id,
                    });
                    await handleDecideUnityApproval({
                      projectId: activeProjectId,
                      approvalId: staged.id,
                      decision: 'approve',
                      approverMemberId,
                    });
                    return staged.id;
                  };
                  switch (proposal.operationKind) {
                    case 'run_tests': {
                      const mode = proposal.parameters.mode === 'playmode' ? 'playmode' : 'editmode';
                      const testFilter =
                        typeof proposal.parameters.testFilter === 'string'
                          ? proposal.parameters.testFilter
                          : null;
                      const approvalId = await approveBound({
                        projectId: activeProjectId,
                        operationKind: 'run_tests',
                        mode,
                        testFilter,
                      });
                      return handleRunUnityTests({
                        projectId: activeProjectId,
                        mode,
                        testFilter,
                        approvalId,
                      });
                    }
                    case 'recompile_scripts': {
                      const approvalId = await approveBound({
                        projectId: activeProjectId,
                        operationKind: 'recompile_scripts',
                      });
                      return handleRecompileUnityScripts({
                        projectId: activeProjectId,
                        approvalId,
                      });
                    }
                    case 'build_player': {
                      const target =
                        typeof proposal.parameters.target === 'string'
                          ? proposal.parameters.target
                          : 'StandaloneWindows64';
                      const outputPath =
                        typeof proposal.parameters.outputPath === 'string'
                          ? proposal.parameters.outputPath
                          : 'Builds/Win64/Game.exe';
                      const approvalId = await approveBound({
                        projectId: activeProjectId,
                        operationKind: 'build_player',
                        target,
                        outputPath,
                        confirmOverwrite: false,
                      });
                      return handleRunUnityBuild({
                        projectId: activeProjectId,
                        target,
                        outputPath,
                        confirmOverwrite: false,
                        approvalId,
                      });
                    }
                    case 'open_project': {
                      const editorVersion =
                        typeof proposal.parameters.editorVersion === 'string'
                          ? proposal.parameters.editorVersion
                          : null;
                      const approvalId = await approveBound({
                        projectId: activeProjectId,
                        operationKind: 'open_project',
                        editorVersion,
                      });
                      return handleOpenUnityProject({
                        projectId: activeProjectId,
                        editorVersion,
                        approvalId,
                      });
                    }
                    case 'install_pipeline': {
                      const approvalId = await approveBound({
                        projectId: activeProjectId,
                        operationKind: 'install_pipeline',
                      });
                      return handleInstallUnityPipeline({
                        projectId: activeProjectId,
                        approvalId,
                      });
                    }
                    default:
                      throw new Error(
                        `Execute "${proposal.operationKind}" directly from Execution → Unity CLI so full parameters can be confirmed.`,
                      );
                  }
                }}
                onToggleAttachedFile={(path) =>
                  setAttachedFiles((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]))
                }
                onChangeModel={async (model) => {
                  const next = await client.setGeminiModel(model);
                  setGeminiStatus(next);
                }}
                onSendMessage={handleSendMessage}
                onCancelTask={async () => {
                  if (activeProjectId) await client.cancelActiveTask(activeProjectId);
                  const finalized = finalizeAgentRun(liveAgentRunRef.current, {
                    status: 'cancelled',
                  });
                  if (finalized) {
                    liveAgentRunRef.current = finalized.finalRun;
                    setLiveAgentRun(finalized.finalRun);
                  }
                }}
                liveRun={
                  liveAgentRun &&
                  liveAgentRun.projectId === activeProjectId &&
                  liveAgentRun.conversationId === activeConversationId
                    ? liveAgentRun
                    : null
                }
                completedRunSummaries={completedRunSummaries}
                onDismissLiveRun={() => {
                  liveAgentRunRef.current = null;
                  setLiveAgentRun(null);
                }}
                onInspectApprovalBatch={(batchId) => {
                  const batch = approvalBatches.find((b) => b.id === batchId);
                  if (batch && batch.operations.length > 0) {
                    const nextOp = batch.operations.find((o) => o.status === 'pending') ?? batch.operations[0];
                    setSelectedOperationId(nextOp.id);
                  }
                  setCenterMode('approvals');
                }}
                onOpenFile={handleOpenFile}
                onOpenRuntimeGuide={() => setRuntimeGuideOpen(true)}
              />
            ) : (
              <CodeEditorPane
                mode={centerMode}
                tabs={openTabs}
                activeTabPath={activeTabPath}
                onSelectTab={setActiveTabPath}
                onCloseTab={handleCloseTab}
                onChangeDraft={handleChangeDraft}
                onSaveFile={handleSaveFile}
                onDiscardFile={handleDiscardFile}
                approvalBatches={approvalBatches}
                selectedOperationId={selectedOperationId}
                onSelectOperation={setSelectedOperationId}
                onDecideOperation={handleDecideOperation}
                onDecideBatch={handleDecideBatch}
              />
            )}
          </div>

          {/* Bottom Resize Handle */}
          {!bottomCollapsed && (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize bottom panel"
              onMouseDown={(e) => startDrag('bottom', e)}
              className="h-1 shrink-0 cursor-row-resize bg-transparent hover:bg-blue-500/40 transition-colors"
            />
          )}

          <BottomPanel
            height={bottomHeight}
            collapsed={bottomCollapsed}
            onToggleCollapsed={() => setBottomCollapsed((c) => !c)}
            activeTab={bottomTab}
            onChangeTab={setBottomTab}
            activityLogs={activityLogs}
            teamActivity={teamSnapshot?.activity ?? []}
            snapshots={snapshots}
            gitCheckpoints={gitCheckpoints}
            gitState={gitState}
            outputLines={outputLines}
            onRestoreSnapshot={handleRequestRestoreSnapshot}
            onRollbackTask={handleRequestRollbackTask}
          />
        </main>

        {/* Right Resize Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize inspector sidebar"
          onMouseDown={(e) => startDrag('right', e)}
          className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-blue-500/40 transition-colors"
        />

        <RightInspector
          width={effectiveRightWidth}
          activeTab={rightTab}
          onChangeTab={setRightTab}
          geminiStatus={geminiStatus}
          activeProject={activeProject}
          activeFile={activeTab?.doc ?? null}
          approvalBatches={approvalBatches}
          teamSnapshot={teamSnapshot}
          activeMemberId={activeMemberId}
          onToggleClaimFile={async (relativePath, currentlyClaimedByMe) => {
            if (!teamSnapshot || !activeMemberId) return;
            await handleSetFileClaim({
              teamId: teamSnapshot.team.id,
              memberId: activeMemberId,
              relativePath,
              action: currentlyClaimedByMe ? 'release' : 'claim',
            });
          }}
          onOpenTeamKnowledge={() => {
            setTeamTab('knowledge');
            setCenterMode('team');
          }}
          onInspectOperation={(opId) => {
            setSelectedOperationId(opId);
            setCenterMode('approvals');
          }}
          onDecideOperation={handleDecideOperation}
          onDecideBatch={handleDecideBatch}
          onAttachActiveFileToChat={(relPath) => {
            setAttachedFiles((prev) => (prev.includes(relPath) ? prev : [...prev, relPath]));
            setCenterMode('agent');
          }}
        />
      </div>

      {/* Modals */}
      <RegisterProjectModal
        open={registerModalOpen}
        canPickLocalDir={Boolean(client.pickLocalDirectory)}
        onPickDirectory={client.pickLocalDirectory}
        onClose={() => setRegisterModalOpen(false)}
        onSubmit={handleRegisterProject}
      />

      <TextPromptModal
        key={createEntryModal ?? 'closed'}
        open={createEntryModal !== null}
        title={createEntryModal === 'directory' ? 'Create New Folder' : 'Create New File'}
        label="Project-Relative Path"
        placeholder={createEntryModal === 'directory' ? 'Assets/Scripts/Combat' : 'Assets/Scripts/Movement/DashController.cs'}
        confirmLabel={createEntryModal === 'directory' ? 'Create Folder' : 'Create File'}
        onClose={() => setCreateEntryModal(null)}
        onConfirm={handleCreateEntry}
      />

      <TextPromptModal
        key={renameTargetPath ?? 'no-rename'}
        open={renameTargetPath !== null}
        title="Rename / Move File"
        label="New Project-Relative Path"
        placeholder="Assets/Scripts/Movement/CharacterMotorV2.cs"
        initialValue={renameTargetPath ?? ''}
        confirmLabel="Rename"
        onClose={() => setRenameTargetPath(null)}
        onConfirm={handleRenameEntry}
      />

      <ConfirmDeleteModal
        targetPath={deleteTargetPath}
        onClose={() => setDeleteTargetPath(null)}
        onConfirm={handleConfirmDelete}
      />

      <ConfirmDestructiveActionModal
        request={pendingDestructiveAction}
        onCancel={handleCancelDestructiveAction}
        onConfirm={handleConfirmDestructiveAction}
      />

      <GitSyncApprovalModal
        action={pendingGitApproval}
        busy={gitSyncBusy}
        error={gitApprovalError}
        onCancel={handleCancelGitApproval}
        onApprove={handleApproveGitAction}
      />

      <RuntimeGuideModal
        open={runtimeGuideOpen}
        runtime={runtime}
        downloadingPackage={downloadingPackage}
        onDownloadWindowsPackage={handleDownloadWindowsPackage}
        onClose={() => setRuntimeGuideOpen(false)}
      />

      <AppUpdateModal
        open={updateModalOpen}
        updateState={appUpdateState}
        safety={updateInstallSafety}
        busy={updateBusy}
        actionError={updateActionError}
        canOpenReleaseViaBridge={runtime === 'electron-desktop' && Boolean(client.openAppUpdateReleasePage)}
        onCheckForUpdates={handleCheckForAppUpdates}
        onDownloadUpdate={handleDownloadAppUpdate}
        onInstallUpdate={handleInstallAppUpdate}
        onOpenReleasePage={handleOpenUpdateReleasePage}
        onClose={() => setUpdateModalOpen(false)}
      />
    </div>
  );
}
