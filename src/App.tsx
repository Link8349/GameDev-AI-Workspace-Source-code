import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActivityLogEntry,
  AddTeamMemberInput,
  AnimationStudioWorkspaceSnapshot,
  ApprovalBatch,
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
  UpdateAnimationBudgetInput,
  UpdateTeamHostingInput,
  UpdateTeamMemberInput,
  UpsertArtDirectionProfileInput,
  UpsertCharacterProfileInput,
  VisualConsistencyRunRecord,
} from '../shared/types';
import { getWorkspaceClient } from './services/workspaceClient';
import { downloadWindowsPackage } from './services/downloadPackage';
import { TopBar, type CenterMode } from './components/TopBar';
import { LeftSidebar, type LeftSidebarSection } from './components/LeftSidebar';
import { CodeEditorPane, type OpenEditorTab } from './components/CodeEditorPane';
import { AgentWorkspace } from './components/AgentWorkspace';
import { AnimationStudioWorkspace } from './components/AnimationStudioWorkspace';
import { ArtDirectionWorkspace } from './components/ArtDirectionWorkspace';
import { ExecutionWorkspace } from './components/ExecutionWorkspace';
import { HelpDocumentationWorkspace } from './components/HelpDocumentationWorkspace';
import { TeamWorkspace, type TeamWorkspaceTab } from './components/TeamWorkspace';
import { TokenBenchmarkWorkspace } from './components/TokenBenchmarkWorkspace';
import { RightInspector, type RightInspectorTab } from './components/RightInspector';
import { BottomPanel, type BottomPanelTab } from './components/BottomPanel';
import {
  ConfirmDeleteModal,
  RegisterProjectModal,
  RuntimeGuideModal,
  TextPromptModal,
} from './components/Modals';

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
  const [runtime, setRuntime] = useState<RuntimeEnvironment>('browser-preview');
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
  const [artDirectionWorkspace, setArtDirectionWorkspace] = useState<ArtDirectionWorkspaceSnapshot | null>(null);
  const [animationWorkspace, setAnimationWorkspace] = useState<AnimationStudioWorkspaceSnapshot | null>(null);
  const [tokenWorkspace, setTokenWorkspace] = useState<import('../shared/tokenTypes').TokenEfficiencyWorkspaceSnapshot | null>(null);
  const [orcaDiagnostics, setOrcaDiagnostics] = useState<OrcaDiagnosticsReport | null>(null);
  const [activeMemberId, setActiveMemberId] = useState<string | null>(null);
  const [teamTab, setTeamTab] = useState<TeamWorkspaceTab>('overview');
  const [helpTopicId, setHelpTopicId] = useState<string | null>(null);
  const [outputLines, setOutputLines] = useState<string[]>([
    '[workspace] GameDev AI Workspace initialized.',
  ]);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  // Modals & Download State
  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [runtimeGuideOpen, setRuntimeGuideOpen] = useState(false);
  const [downloadingPackage, setDownloadingPackage] = useState(false);
  const [createEntryModal, setCreateEntryModal] = useState<'file' | 'directory' | null>(null);
  const [renameTargetPath, setRenameTargetPath] = useState<string | null>(null);
  const [deleteTargetPath, setDeleteTargetPath] = useState<string | null>(null);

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

  // Load project-scoped data
  const refreshProjectState = useCallback(
    async (projectId: string, options: { resetTabs?: boolean } = {}) => {
      const [projList, tree, convs, batches, git, logs, snaps, ckpts, teamSnap, execSnap, artSnap, animSnap, tokenSnap] = await Promise.all([
        client.listProjects(),
        client.getFileTree(projectId),
        client.listConversations(projectId),
        client.listApprovalBatches(projectId),
        client.getGitState(projectId),
        client.listActivityLogs(projectId),
        client.listSnapshots(projectId),
        client.listGitCheckpoints(projectId),
        client.getTeamWorkspace(projectId).catch(() => null),
        client.getExecutionWorkspace(projectId).catch(() => null),
        client.getArtDirectionWorkspace(projectId).catch(() => null),
        client.getAnimationStudioWorkspace(projectId).catch(() => null),
        client.getTokenEfficiencyWorkspace(projectId).catch(() => null),
      ]);

      setProjects(projList);
      setFileTree(tree);
      setConversations(convs);
      setApprovalBatches(batches);
      setGitState(git);
      setActivityLogs(logs);
      setSnapshots(snaps);
      setGitCheckpoints(ckpts);
      setTeamSnapshot(teamSnap);
      if (teamSnap) {
        setActiveMemberId((curr) =>
          curr && teamSnap.members.some((m) => m.id === curr) ? curr : (teamSnap.members[0]?.id ?? null),
        );
      } else {
        setActiveMemberId(null);
      }
      setExecutionWorkspace(execSnap);
      setArtDirectionWorkspace(artSnap);
      setAnimationWorkspace(animSnap);
      setTokenWorkspace(tokenSnap);

      const firstConv = convs[0] ?? null;
      if (firstConv) {
        const currentConvId = activeConversationIdRef.current;
        const resolvedConvId =
          !options.resetTabs && currentConvId && convs.some((c) => c.id === currentConvId)
            ? currentConvId
            : firstConv.id;
        setActiveConversationId(resolvedConvId);
        const convMsgs = await client.getMessages(resolvedConvId);
        setMessages(convMsgs);
      } else {
        setActiveConversationId(null);
        setMessages([]);
      }

      if (options.resetTabs) {
        const textPaths = flattenTextFilePaths(tree);
        const preferred =
          textPaths.find((p) => p.endsWith('CharacterMotor.cs')) ??
          textPaths.find((p) => p.endsWith('.cs') || p.endsWith('.h')) ??
          textPaths[0] ??
          null;
        if (preferred) {
          const doc = await client.readFile(projectId, preferred);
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

        setOpenTabs(refreshed);
        const currentActive = activeTabPathRef.current;
        if (currentActive && !refreshed.some((t) => t.doc.relativePath === currentActive)) {
          setActiveTabPath(refreshed[refreshed.length - 1]?.doc.relativePath ?? null);
        }
      }
    },
    [client],
  );

  // Initial workspace boot
  useEffect(() => {
    let active = true;
    (async () => {
      const [rt, projList, cliStatus, orcaDiag] = await Promise.all([
        client.getRuntimeInfo(),
        client.listProjects(),
        client.getGeminiStatus(),
        client.getOrcaDiagnostics().catch(() => null),
      ]);
      if (!active) return;
      setRuntime(rt.runtime);
      setProjects(projList);
      setGeminiStatus(cliStatus);
      if (orcaDiag) setOrcaDiagnostics(orcaDiag);
      appendOutput(
        rt.runtime === 'electron-desktop'
          ? `Connected to Electron desktop runtime (${rt.platform}).`
          : 'Running in Browser Preview mode with development fixtures (Electron IPC unavailable in browser).',
      );
      if (projList.length > 0) {
        setActiveProjectId(projList[0].id);
        await refreshProjectState(projList[0].id, { resetTabs: true });
      }
    })();
    return () => {
      active = false;
    };
  }, [client, appendOutput, refreshProjectState]);

  // Live SSE Team Synchronization listener when connected to the Express Team Hub
  useEffect(() => {
    if (runtime === 'electron-desktop' || !activeProjectId || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/team/stream');
    const onTeamUpdate = (ev: MessageEvent) => {
      let updateScope: string | undefined;
      try {
        const data = JSON.parse(String(ev.data)) as { projectId?: string; teamId?: string };
        if (data.projectId && data.projectId !== activeProjectId) return;
        updateScope = data.teamId;
      } catch {
        // Ignore malformed event payload
      }
      if (updateScope === 'art-direction') {
        client
          .getArtDirectionWorkspace(activeProjectId)
          .then((artSnap) => setArtDirectionWorkspace(artSnap))
          .catch(() => {});
        return;
      }
      if (updateScope === 'animation-studio') {
        client
          .getAnimationStudioWorkspace(activeProjectId)
          .then((animSnap) => setAnimationWorkspace(animSnap))
          .catch(() => {});
        return;
      }
      if (updateScope === 'token-benchmark') {
        client
          .getTokenEfficiencyWorkspace(activeProjectId)
          .then((tokSnap) => setTokenWorkspace(tokSnap))
          .catch(() => {});
        return;
      }
      client
        .getTeamWorkspace(activeProjectId)
        .then((snap) => {
          setTeamSnapshot(snap);
          setActiveMemberId((curr) =>
            curr && snap.members.some((m) => m.id === curr) ? curr : (snap.members[0]?.id ?? null),
          );
        })
        .catch(() => {});
      client
        .getExecutionWorkspace(activeProjectId)
        .then((execSnap) => setExecutionWorkspace(execSnap))
        .catch(() => {});
    };
    es.addEventListener('team-update', onTeamUpdate as EventListener);
    return () => {
      es.removeEventListener('team-update', onTeamUpdate as EventListener);
      es.close();
    };
  }, [runtime, activeProjectId, client]);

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
    setActiveProjectId(projectId);
    await refreshProjectState(projectId, { resetTabs: true });
    appendOutput(`Switched workspace to project ${projectId}.`);
  };

  const handleRegisterProject = async (input: { name: string; rootPath: string; engineType: EngineType }) => {
    const created = await client.registerProject(input);
    const updatedList = await client.listProjects();
    setProjects(updatedList);
    setActiveProjectId(created.id);
    await refreshProjectState(created.id, { resetTabs: true });
    appendOutput(`Registered ${created.engineType.toUpperCase()} project "${created.name}".`);
    flashNotice(`Registered project "${created.name}".`);
  };

  const handleRemoveProject = async (projectId: string) => {
    await client.removeProject(projectId);
    const updatedList = await client.listProjects();
    setProjects(updatedList);
    if (activeProjectId === projectId) {
      const next = updatedList[0] ?? null;
      setActiveProjectId(next?.id ?? null);
      if (next) {
        await refreshProjectState(next.id, { resetTabs: true });
      } else {
        setFileTree([]);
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
        setArtDirectionWorkspace(null);
        setAnimationWorkspace(null);
        setTokenWorkspace(null);
      }
    }
    flashNotice('Removed project from workspace (local files untouched).');
  };

  const handleRefreshProject = async (projectId: string) => {
    await client.refreshProject(projectId);
    const updatedList = await client.listProjects();
    setProjects(updatedList);
    if (projectId === activeProjectId) {
      await refreshProjectState(projectId);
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
  };

  const handleChangeDraft = (relativePath: string, value: string) => {
    setOpenTabs((prev) =>
      prev.map((t) =>
        t.doc.relativePath === relativePath
          ? { ...t, draftContent: value, isDirty: value !== t.doc.content }
          : t,
      ),
    );
  };

  const handleSaveFile = async (relativePath: string) => {
    if (!activeProjectId) return;
    const tab = openTabs.find((t) => t.doc.relativePath === relativePath);
    if (!tab) return;
    try {
      const saved = await client.saveFile(activeProjectId, relativePath, tab.draftContent, tab.doc.sha256);
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.doc.relativePath === relativePath ? { doc: saved, draftContent: saved.content, isDirty: false } : t,
        ),
      );
      await refreshProjectState(activeProjectId);
      appendOutput(`Saved ${relativePath}.`);
      flashNotice(`Saved ${relativePath.split('/').pop()}.`);
    } catch (err) {
      reportError(err, `Failed to save ${relativePath}.`);
    }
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
    await refreshProjectState(activeProjectId);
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
    setAttachedFiles((prev) => prev.map((p) => (p === oldPath ? newPath : p)));
    await refreshProjectState(activeProjectId);
    appendOutput(`Renamed ${oldPath} -> ${newPath}.`);
  };

  const handleConfirmDelete = async () => {
    if (!activeProjectId || !deleteTargetPath) return;
    try {
      const target = deleteTargetPath;
      await client.deleteFile(activeProjectId, target);
      handleCloseTab(target);
      setAttachedFiles((prev) => prev.filter((p) => p !== target));
      await refreshProjectState(activeProjectId);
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
    try {
      let convId = activeConversationId;
      if (!convId) {
        const created = await client.createConversation(activeProjectId, prompt.slice(0, 42));
        convId = created.id;
        setActiveConversationId(convId);
        setConversations(await client.listConversations(activeProjectId));
      }
      await client.sendMessage({
        projectId: activeProjectId,
        conversationId: convId,
        prompt,
        referencedFiles: attachedFiles,
        model: geminiStatus?.activeModel ?? 'gemini-2.5-pro',
      });
      setMessages(await client.getMessages(convId));
      await refreshProjectState(activeProjectId);
    } catch (err) {
      reportError(err, 'Failed to send prompt to Gemini CLI.');
    }
  };

  const handleDecideOperation = async (operationId: string, decision: 'approve' | 'reject') => {
    if (!activeProjectId) return;
    try {
      await client.decideApprovalOperation(operationId, decision);
      await refreshProjectState(activeProjectId);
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
      await refreshProjectState(activeProjectId);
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

  const handleRestoreSnapshot = async (snapshotId: string) => {
    if (!activeProjectId) return;
    try {
      const res = await client.restoreFileSnapshot(snapshotId);
      await refreshProjectState(activeProjectId);
      appendOutput(`Restored ${res.restoredPath} from snapshot.`);
      flashNotice(`Restored ${res.restoredPath} and logged recovery operation.`);
    } catch (err) {
      reportError(err, 'Failed to restore file snapshot.');
    }
  };

  const handleRollbackTask = async (taskId: string) => {
    if (!activeProjectId) return;
    try {
      const res = await client.restoreTaskRollback(taskId);
      await refreshProjectState(activeProjectId);
      appendOutput(`Rolled back task ${taskId} (${res.restoredCount} files restored).`);
      flashNotice(`Rolled back task (${res.restoredCount} files restored).`);
    } catch (err) {
      reportError(err, 'Failed to roll back task.');
    }
  };

  // --- Multi-Agent Team Collaboration Handlers ---
  const applyTeamUpdate = useCallback((snap: TeamWorkspaceSnapshot, message?: string) => {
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
    setExecutionWorkspace(snap);
    appendOutput(`[execution] Switched execution mode to ${mode}.`);
    flashNotice(`Execution mode set to ${mode.replace('_', ' ')}.`);
  };

  const handleCreateExecutionTask = async (input: CreateExecutionTaskInput) => {
    const detail = await client.createExecutionTask(input);
    await refreshProjectState(input.projectId);
    appendOutput(`[execution] Staged task ${detail.task.id} (${detail.task.state}).`);
    flashNotice(`Task staged -> ${detail.task.state}.`);
    return detail;
  };

  const handleApproveExecutionPlan = async (input: ApproveExecutionPlanInput) => {
    const detail = await client.approveExecutionPlan(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
    appendOutput(`[execution] Plan ${input.decision}d -> ${detail.task.state}.`);
    flashNotice(`Execution plan ${input.decision}d (${detail.task.state}).`);
    return detail;
  };

  const handleExecuteExecutionTask = async (input: ExecuteExecutionTaskInput) => {
    const detail = await client.executeExecutionTask(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
    appendOutput(`[execution] Executed task ${detail.task.id} -> ${detail.task.state}.`);
    flashNotice(`Task execution reached state: ${detail.task.state}.`);
    return detail;
  };

  const handleRevalidateExecutionTask = async (input: RevalidateExecutionTaskInput) => {
    const detail = await client.revalidateExecutionTask(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
    appendOutput(`[execution] Revalidated task ${detail.task.id} -> ${detail.task.state}.`);
    flashNotice(`Revalidated task (${detail.task.state}).`);
    return detail;
  };

  const handleRollbackExecutionTask = async (input: RollbackExecutionTaskInput) => {
    const res = await client.rollbackExecutionTask(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
    appendOutput(`[execution] ${res.summary}`);
    flashNotice(res.summary);
    return res;
  };

  const handleReplayExecutionTask = async (input: ReplayExecutionTaskInput) => {
    const res = await client.replayExecutionTask(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
    appendOutput(`[execution] ${res.summary}`);
    flashNotice(res.summary);
    return res;
  };

  const handleCancelExecutionTask = async (input: CancelExecutionTaskInput) => {
    const detail = await client.cancelExecutionTask(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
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
    await handleRefreshWorktrees();
    appendOutput(`[worktrees] Created Git worktree on branch "${created.branchName}".`);
    flashNotice(`Created isolated Git worktree on branch "${created.branchName}".`);
  };

  const handleRemoveWorktree = async (input: RemoveWorktreeInput) => {
    const res = await client.removeManagedWorktree(input);
    setExecutionWorkspace((prev) =>
      prev ? { ...prev, worktrees: res.worktrees, worktreeConflicts: res.conflicts } : prev,
    );
    appendOutput(`[worktrees] Safely removed Git worktree ${res.removedWorktreeId}.`);
    flashNotice('Safely removed clean Git worktree.');
  };

  const handleRefreshOrcaDiagnostics = async () => {
    const [diag, reports] = await Promise.all([
      client.getOrcaDiagnostics(),
      client.listExecutionProviders(),
    ]);
    setOrcaDiagnostics(diag);
    setExecutionWorkspace((prev) => (prev ? { ...prev, providers: reports } : prev));
    appendOutput(
      `[orca] Rechecked Orca CLI capabilities (installed=${diag.installed}, connected=${diag.runtimeConnected}, enforcement=${diag.approvalEnforcementLevel}).`,
    );
    flashNotice(
      diag.installed
        ? `Orca CLI ${diag.version ?? 'unknown'} checked (${diag.approvalEnforcementLevel} / ${diag.executionTrustLevel}).`
        : 'Orca CLI not detected on this host (fail-closed).',
    );
  };

  const handleTestOrcaConnection = async () => {
    const diag = await client.testOrcaConnection();
    setOrcaDiagnostics(diag);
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
    setOrcaDiagnostics(res.diagnostics);
    appendOutput(`[orca] ${res.message}`);
    flashNotice(res.message, res.opened ? 'info' : 'error');
  };

  const handleSwitchTaskProvider = async (input: SwitchTaskProviderInput): Promise<SwitchTaskProviderResult> => {
    const res = await client.switchTaskProvider(input);
    if (activeProjectId) await refreshProjectState(activeProjectId);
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
    const snap = await client.getArtDirectionWorkspace(activeProjectId);
    setArtDirectionWorkspace(snap);
  };

  const handleSaveArtBibleDraft = async (input: SaveArtBibleDraftInput) => {
    const snap = await client.saveArtBibleDraft(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Saved Project Art Bible draft v${snap.artBible?.latestVersion ?? '?'}.`);
  };

  const handleApproveArtBibleVersion = async (
    input: ApproveArtBibleVersionInput,
  ): Promise<ArtDirectionImpactReportRecord> => {
    const res = await client.approveArtBibleVersion(input);
    setArtDirectionWorkspace(res.workspace);
    appendOutput(`[art] ${res.impactReport.summary}`);
    flashNotice(res.impactReport.summary);
    return res.impactReport;
  };

  const handleCreateReferenceAsset = async (input: CreateReferenceAssetInput) => {
    const snap = await client.createReferenceAsset(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Registered reference asset "${input.name}" [${input.role}].`);
  };

  const handleApproveReferenceAsset = async (input: ApproveReferenceAssetInput) => {
    const snap = await client.approveReferenceAsset(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Marked reference ${input.referenceId} as ${input.decision}.`);
  };

  const handleUpsertCharacterProfile = async (input: UpsertCharacterProfileInput) => {
    const snap = await client.upsertCharacterProfile(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Saved persistent character identity "${input.name}".`);
  };

  const handleUpsertArtDirectionProfile = async (input: UpsertArtDirectionProfileInput) => {
    const snap = await client.upsertArtDirectionProfile(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Saved production profile "${input.name}" [${input.category}].`);
  };

  const handleSaveAssetRecipe = async (input: SaveAssetRecipeInput) => {
    const snap = await client.saveAssetRecipe(input);
    setArtDirectionWorkspace(snap);
    appendOutput(`[art] Saved Asset Production Recipe "${input.name}".`);
  };

  const handleCompileAssetContract = async (
    input: CompileAssetContractInput,
  ): Promise<AssetProductionContractRecord> => {
    const res = await client.compileAssetContract(input);
    setArtDirectionWorkspace(res.workspace);
    appendOutput(
      `[art] Compiled contract ${res.contract.id} for "${res.contract.assetId}" (${res.contract.approvalStatus}).`,
    );
    return res.contract;
  };

  const handleApproveAssetContract = async (
    input: ApproveAssetContractInput,
  ): Promise<AssetProductionContractRecord> => {
    const res = await client.approveAssetContract(input);
    setArtDirectionWorkspace(res.workspace);
    appendOutput(`[art] Approved Asset Production Contract ${res.contract.id}.`);
    flashNotice(`Approved contract ${res.contract.id}.`);
    return res.contract;
  };

  // --- Animation Art Studio Handlers (Global Phase 4) ---
  const handleRefreshAnimationStudio = async () => {
    if (!activeProjectId) return;
    const snap = await client.getAnimationStudioWorkspace(activeProjectId);
    setAnimationWorkspace(snap);
  };

  const handleCreateAnimationProject = async (input: CreateAnimationProjectInput) => {
    const res = await client.createAnimationProject(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Created Animation Project "${res.animationProject.name}".`);
  };

  const handleCreateAnimationTask = async (input: CreateAnimationTaskInput) => {
    const res = await client.createAnimationTask(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] ${res.deduplicated ? 'Deduplicated' : 'Staged'} task "${res.task.title}" (job ${res.job.id}, ${res.job.status}).`,
    );
  };

  const handleApproveAnimationJob = async (input: ApproveAnimationJobInput) => {
    const res = await client.approveAnimationJob(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Job ${res.job.id} -> ${res.job.status}.`);
  };

  const handleCancelAnimationJob = async (input: CancelAnimationJobInput) => {
    const res = await client.cancelAnimationJob(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Cancelled job ${res.job.id} (${res.job.cancellationState}).`);
  };

  const handleReplayAnimationProcessing = async (input: ReplayAnimationProcessingInput) => {
    const res = await client.replayAnimationProcessing(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Replayed local PNG processing -> rev ${res.version.revisionNumber} (0 cloud calls).`);
  };

  const handleCreateAnimationFrameRevision = async (input: CreateFrameRevisionInput) => {
    const res = await client.createAnimationFrameRevision(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Created frame revision rev ${res.version.revisionNumber} for frame #${input.frameIndex}.`);
  };

  const handleCreateSkeletalClipRevision = async (input: EditSkeletalClipRevisionInput) => {
    const res = await client.createSkeletalClipRevision(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Created 2D skeletal revision rev ${res.version.revisionNumber} (${res.clip.keyframes.length} keyframes, validation=${res.validationRun.overallStatus}).`,
    );
  };

  const handleCreateCharacter3DClipRevision = async (input: EditCharacter3DClipRevisionInput) => {
    const res = await client.createCharacter3DClipRevision(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Created 3D character revision rev ${res.version.revisionNumber} (${res.clip.keyframes.length} keyframes, rootMotion=${res.clip.rootMotionMode}, validation=${res.validationRun.overallStatus}).`,
    );
  };

  const handleRetargetCharacter3DClip = async (input: RetargetCharacter3DClipInput) => {
    const res = await client.retargetCharacter3DClip(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Retargeted 3D clip -> target=${res.retargetingReport.targetRigType} (compatible=${res.retargetingReport.compatible}, mapped=${res.retargetingReport.mappedBones.length}, unmapped=${res.retargetingReport.unmappedAnimatedBones.length}).`,
    );
    return res.retargetingReport;
  };

  const handleRunVisualConsistency = async (
    input: RunVisualConsistencyInput,
  ): Promise<VisualConsistencyRunRecord> => {
    const res = await client.runVisualConsistencyValidation(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Visual Consistency Validation -> ${res.validationRun.overallStatus} (canApprove=${res.validationRun.canApprove}).`,
    );
    return res.validationRun;
  };

  const handleReviewAnimationVersion = async (input: ReviewAnimationVersionInput) => {
    const res = await client.reviewAnimationVersion(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(`[animation] Marked revision ${res.version.revisionNumber} as ${res.version.reviewStatus}.`);
  };

  const handlePlanUnityImport = async (input: PlanUnityImportInput): Promise<UnityAssetImportRecord> => {
    const res = await client.planUnityAssetImport(input);
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Planned Unity 2D import ${res.importRecord.id} -> ${res.importRecord.destinationDir} (${res.importRecord.proposedFiles.length} files).`,
    );
    return res.importRecord;
  };

  const handleApproveUnityImport = async (input: ApproveUnityImportInput): Promise<UnityAssetImportRecord> => {
    const res = await client.approveUnityAssetImport(input);
    setAnimationWorkspace(res.workspace);
    if (activeProjectId) {
      await refreshProjectState(activeProjectId);
    }
    appendOutput(`[animation] Unity 2D import ${res.importRecord.id} -> ${res.importRecord.approvalStatus}.`);
    return res.importRecord;
  };

  const handleRollbackUnityImport = async (input: RollbackUnityImportInput) => {
    const res = await client.rollbackUnityAssetImport(input);
    setAnimationWorkspace(res.workspace);
    if (activeProjectId) {
      await refreshProjectState(activeProjectId);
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
    setAnimationWorkspace(res.workspace);
    appendOutput(
      `[animation] Updated animation cost limits (per-job $${res.budget.perJobLimitUsd.toFixed(2)}, project $${res.budget.projectBudgetLimitUsd.toFixed(2)}).`,
    );
  };

  const handleOpenHelpTopic = (topicId: string) => {
    setHelpTopicId(topicId);
    setCenterMode('help');
  };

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
          onInitGit={async () => {
            if (!activeProjectId) return;
            await client.initGitRepo(activeProjectId);
            setProjects(await client.listProjects());
            await refreshProjectState(activeProjectId);
          }}
          onGitCommit={async (message) => {
            if (!activeProjectId) return;
            await client.gitCommit(activeProjectId, message);
            await refreshProjectState(activeProjectId);
            flashNotice('Created Git commit.');
          }}
          onGitCreateBranch={async (name) => {
            if (!activeProjectId) return;
            await client.gitCreateBranch(activeProjectId, name, true);
            setProjects(await client.listProjects());
            await refreshProjectState(activeProjectId);
            flashNotice(`Created and switched to branch "${name}".`);
          }}
          onGitCheckoutBranch={async (name) => {
            if (!activeProjectId) return;
            await client.gitCheckoutBranch(activeProjectId, name);
            setProjects(await client.listProjects());
            await refreshProjectState(activeProjectId);
            flashNotice(`Switched to branch "${name}".`);
          }}
          onGitRevertCommit={async (hash) => {
            if (!activeProjectId) return;
            await client.gitRevertCommit(activeProjectId, hash);
            await refreshProjectState(activeProjectId);
            flashNotice(`Safely reverted commit ${hash.slice(0, 7)}.`);
          }}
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
              <TeamWorkspace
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
            ) : centerMode === 'help' ? (
              <HelpDocumentationWorkspace initialTopicId={helpTopicId} />
            ) : centerMode === 'art_direction' ? (
              <ArtDirectionWorkspace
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
              />
            ) : centerMode === 'animation_studio' ? (
              <AnimationStudioWorkspace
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
              />
            ) : centerMode === 'token_benchmark' ? (
              <TokenBenchmarkWorkspace
                project={activeProject}
                workspace={tokenWorkspace}
                onRefresh={async () => {
                  if (!activeProjectId) return;
                  const snap = await client.getTokenEfficiencyWorkspace(activeProjectId);
                  setTokenWorkspace(snap);
                }}
                onRunBenchmark={async (input) => {
                  const res = await client.runTokenBenchmark(input);
                  setTokenWorkspace(res.workspace);
                }}
                onCompareRuns={(baselineRunId, optimizedRunId) =>
                  client.compareTokenBenchmarkRuns(baselineRunId, optimizedRunId)
                }
                onPreviewContext={(input) => client.previewContextEngineering(input)}
                onUpdateBudgetPolicy={async (input) => {
                  const res = await client.updateTokenBudgetPolicy(input);
                  setTokenWorkspace(res.workspace);
                }}
                onExportReport={async (format) => {
                  if (!activeProjectId) throw new Error('No active project selected.');
                  return client.exportTokenBenchmarkReport(activeProjectId, format);
                }}
              />
            ) : centerMode === 'execution' ? (
              <ExecutionWorkspace
                project={activeProject}
                runtime={runtime}
                workspace={executionWorkspace}
                orcaDiagnostics={orcaDiagnostics}
                teamSnapshot={teamSnapshot}
                activeMemberId={activeMemberId}
                availableFilePaths={availableFilePaths}
                activeModel={geminiStatus?.activeModel ?? 'gemini-2.5-pro'}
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
                onOpenFile={handleOpenFile}
                onOpenHelpTopic={handleOpenHelpTopic}
              />
            ) : centerMode === 'agent' ? (
              <AgentWorkspace
                geminiStatus={geminiStatus}
                activeConversation={conversations.find((c) => c.id === activeConversationId) ?? null}
                messages={messages}
                availableFilePaths={availableFilePaths}
                attachedFiles={attachedFiles}
                executionMode={executionWorkspace?.activeMode ?? 'controlled'}
                onChangeExecutionMode={handleSetExecutionMode}
                onOpenExecutionWorkspace={() => setCenterMode('execution')}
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
            onRestoreSnapshot={handleRestoreSnapshot}
            onRollbackTask={handleRollbackTask}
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

      <RuntimeGuideModal
        open={runtimeGuideOpen}
        runtime={runtime}
        downloadingPackage={downloadingPackage}
        onDownloadWindowsPackage={handleDownloadWindowsPackage}
        onClose={() => setRuntimeGuideOpen(false)}
      />
    </div>
  );
}
