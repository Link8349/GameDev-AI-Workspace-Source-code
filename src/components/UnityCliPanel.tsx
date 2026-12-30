import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderPlus,
  Hammer,
  Info,
  Play,
  Plug,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  Project,
  RuntimeEnvironment,
  TeamRole,
  UnityApprovalRequestRecord,
  UnityBuildInput,
  UnityCreateProjectInput,
  UnityDecideApprovalInput,
  UnityInstallEditorInput,
  UnityInstallPipelineInput,
  UnityInvokePipelineInput,
  UnityJobRecord,
  UnityOpenProjectInput,
  UnityPermissionCategory,
  UnityRecompileInput,
  UnityRequestApprovalInput,
  UnityRevokeApprovalInput,
  UnityTestRunInput,
  UnityWorkspaceSnapshot,
} from '../../shared/types';
import { ContextualHelp } from './ContextualHelp';

export interface UnityCliPanelProps {
  project: Project;
  runtime: RuntimeEnvironment;
  unityWorkspace: UnityWorkspaceSnapshot | null;
  loading: boolean;
  actorName: string;
  actorMemberId: string | null;
  actorRole?: TeamRole | null;
  onRefresh: () => Promise<void>;
  onRequestApproval: (input: UnityRequestApprovalInput) => Promise<UnityApprovalRequestRecord>;
  onDecideApproval: (input: UnityDecideApprovalInput) => Promise<UnityApprovalRequestRecord>;
  onRevokeApproval: (input: UnityRevokeApprovalInput) => Promise<{ revoked: boolean }>;
  onOpenProject: (input: UnityOpenProjectInput) => Promise<UnityJobRecord>;
  onCreateLocalProject: (input: UnityCreateProjectInput) => Promise<UnityJobRecord>;
  onInstallEditor: (input: UnityInstallEditorInput) => Promise<UnityJobRecord>;
  onRunBuild: (input: UnityBuildInput) => Promise<UnityJobRecord>;
  onRunTests: (input: UnityTestRunInput) => Promise<UnityJobRecord>;
  onRecompileScripts: (input: UnityRecompileInput) => Promise<UnityJobRecord>;
  onCancelJob: (projectId: string, jobId: string) => Promise<void>;
  onInstallPipeline: (input: UnityInstallPipelineInput) => Promise<UnityJobRecord>;
  onInvokePipeline: (input: UnityInvokePipelineInput) => Promise<UnityJobRecord>;
  onOpenFile: (relativePath: string) => void;
  onOpenHelpTopic: (topicId: string) => void;
}

interface PendingUnityApproval {
  record: UnityApprovalRequestRecord;
  execute: (approvalId: string) => Promise<void>;
}

function permissionBadgeTone(category: UnityPermissionCategory): string {
  switch (category) {
    case 'read_only':
      return 'text-slate-300 bg-[#19202e] border-[#252d3d]';
    case 'test_run':
    case 'editor_launch':
      return 'text-blue-300 bg-blue-950/60 border-blue-800/70';
    case 'build_run':
    case 'pipeline_command':
      return 'text-amber-300 bg-amber-950/60 border-amber-800/70';
    case 'editor_install':
    case 'dependency_mutation':
    case 'pipeline_install':
      return 'text-orange-300 bg-orange-950/60 border-orange-800/70';
    case 'editor_code_execution':
      return 'text-red-300 bg-red-950/60 border-red-800/70';
  }
}

export function UnityCliPanel({
  project,
  runtime,
  unityWorkspace,
  loading,
  actorName,
  actorMemberId,
  actorRole = null,
  onRefresh,
  onRequestApproval,
  onDecideApproval,
  onRevokeApproval,
  onOpenProject,
  onCreateLocalProject,
  onInstallEditor,
  onRunBuild,
  onRunTests,
  onRecompileScripts,
  onCancelJob,
  onInstallPipeline,
  onInvokePipeline,
  onOpenFile,
  onOpenHelpTopic,
}: UnityCliPanelProps) {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingUnityApproval | null>(null);

  // Build form state
  const [buildTarget, setBuildTarget] = useState('StandaloneWindows64');
  const [buildProfile, setBuildProfile] = useState('');
  const [buildOutputPath, setBuildOutputPath] = useState('Builds/Win64/Game.exe');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);

  // Test form state
  const [testMode, setTestMode] = useState<'editmode' | 'playmode'>('editmode');
  const [testFilter, setTestFilter] = useState('');

  // Create local Unity project form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newProjectPath, setNewProjectPath] = useState('');
  const [newProjectTemplate, setNewProjectTemplate] = useState('3d-urp');
  const [newProjectVersion, setNewProjectVersion] = useState('');
  const [newProjectProfile, setNewProjectProfile] = useState<'minimal_local' | 'unity_prepared_local'>('minimal_local');
  const [confirmNonEmptyDir, setConfirmNonEmptyDir] = useState(false);

  // Install Editor/modules form state
  const [showInstallForm, setShowInstallForm] = useState(false);
  const [installVersion, setInstallVersion] = useState('6000.0.40f1');
  const [installModulesText, setInstallModulesText] = useState('windows-il2cpp');

  // Pipeline command & install form state
  const [allowAgentSkillInstall, setAllowAgentSkillInstall] = useState(false);
  const [approveAgentSkillConsent, setApproveAgentSkillConsent] = useState(false);
  const [pipelineGroup, setPipelineGroup] = useState('scene');
  const [pipelineCommand, setPipelineCommand] = useState('list');
  const [pipelineArgsJson, setPipelineArgsJson] = useState('{}');

  const diagnostics = unityWorkspace?.diagnostics ?? null;
  const inspection = diagnostics?.projectInspection ?? null;
  const pipeline = diagnostics?.pipelineStatus ?? null;
  const buildProfiles = unityWorkspace?.buildProfiles ?? [];
  const recentJobs = unityWorkspace?.recentJobs ?? [];
  const latestJob = recentJobs[0] ?? null;
  const approverLabel = actorName.trim() || 'Local Developer';
  const isReviewerReadOnly = actorRole === 'reviewer';

  const cliReady = Boolean(diagnostics?.detected && runtime === 'electron-desktop');

  const selectedProfileInfo = useMemo(
    () => buildProfiles.find((p) => p.target === buildTarget) ?? null,
    [buildProfiles, buildTarget],
  );

  const executeGuarded = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await fn();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stageServerApproval = async (
    requestInput: UnityRequestApprovalInput,
    execute: (approvalId: string) => Promise<void>,
  ) => {
    setApproveAgentSkillConsent(false);
    await executeGuarded(async () => {
      const record = await onRequestApproval(requestInput);
      setPendingApproval({ record, execute });
    });
  };

  const handleConfirmPendingApproval = async () => {
    if (!pendingApproval) return;
    if (!actorMemberId) {
      setErrorMsg('Select an active human team member before approving Unity operations.');
      return;
    }
    const { record, execute } = pendingApproval;
    if (record.allowAgentSkillInstall && !approveAgentSkillConsent) {
      setErrorMsg('You must explicitly confirm the separate Agent Skill installation consent checkbox before approving.');
      return;
    }
    await executeGuarded(async () => {
      await onDecideApproval({
        projectId: project.id,
        approvalId: record.id,
        decision: 'approve',
        approverMemberId: actorMemberId,
        approveAgentSkillInstall: record.allowAgentSkillInstall ? approveAgentSkillConsent : undefined,
      });
      setPendingApproval(null);
      setApproveAgentSkillConsent(false);
      await execute(record.id);
    });
  };

  const handleCancelPendingApproval = async () => {
    if (!pendingApproval) return;
    const { record } = pendingApproval;
    setPendingApproval(null);
    try {
      await onRevokeApproval({
        projectId: project.id,
        approvalId: record.id,
        reason: 'Cancelled by user in approval review dialog.',
      });
    } catch {
      // Best-effort revocation on cancel
    }
  };

  const requestOpenProject = () => {
    const version = inspection?.requiredUnityVersion ?? diagnostics?.installedEditors[0]?.version ?? null;
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'open_project',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        editorVersion: version,
      },
      async (approvalId) => {
        const job = await onOpenProject({
          projectId: project.id,
          editorVersion: version,
          approvalId,
        });
        setNoticeMsg(`Unity open job ${job.status}: ${job.title}`);
      },
    );
  };

  const requestCreateLocalProject = () => {
    if (!newProjectPath.trim()) {
      setErrorMsg('Enter a local folder path for the new Unity project.');
      return;
    }
    const targetPath = newProjectPath.trim();
    const template = newProjectTemplate.trim() || null;
    const editorVersion = newProjectVersion.trim() || null;
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'create_project',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        targetPath,
        template,
        editorVersion,
        creationProfile: newProjectProfile,
        confirmNonEmptyDirectory: confirmNonEmptyDir,
        allowUnityCloud: false,
      },
      async (approvalId) => {
        const job = await onCreateLocalProject({
          projectId: project.id,
          targetPath,
          template,
          editorVersion,
          creationProfile: newProjectProfile,
          confirmNonEmptyDirectory: confirmNonEmptyDir,
          allowUnityCloud: false,
          approvalId,
        });
        setShowCreateForm(false);
        setNoticeMsg(`Create project job ${job.status}: ${job.title}`);
      },
    );
  };

  const requestInstallEditor = () => {
    const cleanVersion = installVersion.trim();
    const modules = installModulesText
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    if (!cleanVersion) {
      setErrorMsg('Enter a Unity Editor version to install (e.g. 6000.0.40f1).');
      return;
    }
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: modules.length > 0 ? 'install_modules' : 'install_editor',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        version: cleanVersion,
        modules,
      },
      async (approvalId) => {
        const job = await onInstallEditor({
          projectId: project.id,
          version: cleanVersion,
          modules,
          approvalId,
        });
        setShowInstallForm(false);
        setNoticeMsg(`Unity install job ${job.status}: ${job.title}`);
      },
    );
  };

  const requestRunBuild = () => {
    if (!buildOutputPath.trim()) {
      setErrorMsg('Enter a relative output path inside the project (for example Builds/Win64/Game.exe).');
      return;
    }
    const outputPath = buildOutputPath.trim();
    const profile = buildProfile.trim() || null;
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'build_player',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        target: buildTarget,
        buildProfile: profile,
        outputPath,
        confirmOverwrite,
      },
      async (approvalId) => {
        const job = await onRunBuild({
          projectId: project.id,
          target: buildTarget,
          buildProfile: profile,
          outputPath,
          confirmOverwrite,
          approvalId,
        });
        setNoticeMsg(`Unity build ${job.status}: ${job.title}`);
      },
    );
  };

  const requestRunTests = () => {
    const filter = testFilter.trim() || null;
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'run_tests',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        mode: testMode,
        testFilter: filter,
      },
      async (approvalId) => {
        const job = await onRunTests({
          projectId: project.id,
          mode: testMode,
          testFilter: filter,
          approvalId,
        });
        setNoticeMsg(`Unity test run ${job.status}: ${job.title}`);
      },
    );
  };

  const requestRecompileScripts = () => {
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'recompile_scripts',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
      },
      async (approvalId) => {
        const job = await onRecompileScripts({
          projectId: project.id,
          approvalId,
        });
        setNoticeMsg(`Script compilation ${job.status}`);
      },
    );
  };

  const requestInstallPipeline = () => {
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'install_pipeline',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        allowAgentSkillInstall,
      },
      async (approvalId) => {
        const job = await onInstallPipeline({
          projectId: project.id,
          allowAgentSkillInstall,
          approvalId,
        });
        setNoticeMsg(`Unity Pipeline installation ${job.status}`);
      },
    );
  };

  const requestInvokePipeline = () => {
    const cleanGroup = pipelineGroup.trim().toLowerCase();
    const cleanCommand = pipelineCommand.trim().toLowerCase();
    if (cleanGroup === 'script' && cleanCommand === 'eval') {
      setErrorMsg(
        'Arbitrary C# execution via `unity command script eval` is permanently disabled in GameDev AI Workspace. Use structured Editor commands or reviewed C# script files instead.',
      );
      return;
    }
    let parsedArgs: Record<string, string | number | boolean> = {};
    if (pipelineArgsJson.trim()) {
      try {
        const raw = JSON.parse(pipelineArgsJson) as Record<string, unknown>;
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            parsedArgs[k] = v;
          }
        }
      } catch {
        setErrorMsg('Pipeline arguments must be valid JSON (for example {"path":"Assets/Scenes/Main.unity"}).');
        return;
      }
    }
    void stageServerApproval(
      {
        projectId: project.id,
        operationKind: 'invoke_pipeline_command',
        requesterType: 'human',
        requesterId: actorMemberId ?? approverLabel,
        group: cleanGroup,
        command: cleanCommand,
        args: parsedArgs,
      },
      async (approvalId) => {
        const job = await onInvokePipeline({
          projectId: project.id,
          group: cleanGroup,
          command: cleanCommand,
          args: parsedArgs,
          approvalId,
        });
        setNoticeMsg(`Pipeline command ${job.status}: ${job.title}`);
      },
    );
  };

  return (
    <div className="space-y-4">
      {/* Experimental Notice & Header Actions */}
      <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Box className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-100">Native Unity CLI & Optional Unity Pipeline</h3>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-amber-800/70 bg-amber-950/50 text-amber-300">
              Experimental Official CLI
            </span>
            <ContextualHelp
              title="Native Unity CLI Integration"
              explanation="Integrates the official standalone Unity CLI (`unity`) for Editor/module discovery, local-only project creation (`--no-cloud`), builds, Edit/Play Mode tests, and optional Unity 6.0+ localhost Pipeline automation — all governed by explicit human approval."
              warning="Official Unity CLI is experimental and requires the Windows 11 Desktop app with `unity` installed locally. Browser Preview inspects virtual Unity files honestly without simulating CLI execution."
              helpTopicId="chapter-n"
              onOpenHelpTopic={onOpenHelpTopic}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => executeGuarded(onRefresh)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#1a202c] hover:bg-[#232b3b] border border-[#252d3d] text-slate-200 rounded disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh Unity Diagnostics
            </button>
          </div>
        </div>

        <div className="px-3 py-2 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] text-slate-300 flex items-start gap-2">
          <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {diagnostics?.experimentalNotice ??
              'Official Unity CLI is experimental. GameDev AI Workspace discovers supported commands dynamically and gates all consequential Unity operations behind explicit human approval.'}
          </span>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-3 py-2 bg-red-950/60 border border-red-900/70 rounded text-xs text-red-200 flex items-center justify-between gap-2"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {errorMsg}
            </span>
            <button type="button" onClick={() => setErrorMsg(null)} className="text-[11px] underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {noticeMsg && (
          <div className="px-3 py-2 bg-emerald-950/50 border border-emerald-800/70 rounded text-xs text-emerald-200 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {noticeMsg}
            </span>
            <button type="button" onClick={() => setNoticeMsg(null)} className="text-[11px] underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* Environment Detection Grid */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-[11px]">
          <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
            <span className="block text-[10px] uppercase tracking-wider text-slate-500">Official Unity CLI</span>
            <span
              className={`font-mono font-semibold mt-0.5 block ${
                diagnostics?.detected ? 'text-emerald-300' : 'text-amber-300'
              }`}
            >
              {diagnostics?.detected ? `Detected (${diagnostics.cliVersion ?? 'version unknown'})` : 'Not Detected'}
            </span>
            <span className="text-[10px] text-slate-400 block truncate mt-0.5">
              {diagnostics?.executablePath ?? (runtime === 'browser-preview' ? 'Browser Preview runtime' : 'Not found in Hub or PATH')}
            </span>
          </div>

          <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
            <span className="block text-[10px] uppercase tracking-wider text-slate-500">Project Unity Version</span>
            <span className="font-mono font-semibold text-slate-100 mt-0.5 block">
              {inspection?.requiredUnityVersion ?? (inspection?.isUnityProject ? 'Unknown' : 'Non-Unity Project')}
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              {inspection?.compatibilityStatus?.replace(/_/g, ' ') ?? 'Not inspected'}
            </span>
          </div>

          <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
            <span className="block text-[10px] uppercase tracking-wider text-slate-500">Unity Auth & License</span>
            <span className="font-mono font-semibold text-slate-200 mt-0.5 block">
              Auth: {diagnostics?.auth.status ?? 'unavailable'} · Lic: {diagnostics?.auth.licenseStatus ?? 'unavailable'}
            </span>
            <span className="text-[10px] text-slate-400 block leading-snug mt-0.5">
              Secrets and license keys are never displayed
            </span>
          </div>

          <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
            <span className="block text-[10px] uppercase tracking-wider text-slate-500">Optional Unity Pipeline</span>
            <span
              className={`font-mono font-semibold mt-0.5 block ${
                pipeline?.available
                  ? 'text-emerald-300'
                  : pipeline?.editorVersionEligible
                    ? 'text-blue-300'
                    : 'text-slate-400'
              }`}
            >
              {pipeline?.available
                ? 'Connected (127.0.0.1)'
                : pipeline?.installedInProject
                  ? 'Installed (Editor Offline)'
                  : pipeline?.editorVersionEligible
                    ? 'Eligible (Unity 6.0+)'
                    : 'Requires Unity 6.0+'}
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              script eval: permanently disabled
            </span>
          </div>
        </div>

        {/* Missing CLI / Install Guidance */}
        {diagnostics && !diagnostics.detected && (
          <div className="p-3 bg-[#0e1116] border border-amber-900/60 rounded space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Official Unity CLI (`unity`) Setup Guidance
            </div>
            <p className="text-[11px] text-slate-300">{inspection?.compatibilitySummary}</p>
            <ul className="space-y-1 text-[11px] text-slate-400 list-disc list-inside">
              {diagnostics.installGuidance.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Installed Editors + Quick Project Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#252d3d]">
          <div className="text-[11px] text-slate-400">
            Installed Editors:{' '}
            <span className="font-mono text-slate-200">
              {diagnostics?.installedEditors.length
                ? diagnostics.installedEditors.map((e) => `${e.version}${e.supportsPipeline ? ' (6.0+)' : ''}`).join(', ')
                : 'None detected in current runtime'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!cliReady || busy || !inspection?.isUnityProject}
              onClick={requestOpenProject}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-blue-600 hover:bg-blue-500 text-white rounded disabled:opacity-40"
            >
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
              Open in Unity Editor
            </button>
            <button
              type="button"
              disabled={!cliReady || busy}
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#1a202c] hover:bg-[#232b3b] border border-[#252d3d] text-slate-200 rounded disabled:opacity-40"
            >
              <FolderPlus className="w-3 h-3" aria-hidden="true" />
              New Local Unity Project
            </button>
            <button
              type="button"
              disabled={!cliReady || busy}
              onClick={() => setShowInstallForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#1a202c] hover:bg-[#232b3b] border border-[#252d3d] text-slate-200 rounded disabled:opacity-40"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              Install Editor / Modules
            </button>
          </div>
        </div>

        {/* Create Local Unity Project Drawer */}
        {showCreateForm && (
          <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2.5">
            <div className="text-xs font-semibold text-slate-100">
              Create Local Unity Project (`--no-cloud` enforced)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Local Folder Path</span>
                <input
                  type="text"
                  value={newProjectPath}
                  onChange={(e) => setNewProjectPath(e.target.value)}
                  placeholder="C:\UnityProjects\MyNewGame"
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Template (optional)</span>
                <input
                  type="text"
                  value={newProjectTemplate}
                  onChange={(e) => setNewProjectTemplate(e.target.value)}
                  placeholder="3d-urp"
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Unity Version (optional)</span>
                <input
                  type="text"
                  value={newProjectVersion}
                  onChange={(e) => setNewProjectVersion(e.target.value)}
                  placeholder="6000.0.40f1"
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Creation Profile</span>
                <select
                  value={newProjectProfile}
                  onChange={(e) => setNewProjectProfile(e.target.value as 'minimal_local' | 'unity_prepared_local')}
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100"
                >
                  <option value="minimal_local">Minimal Local (--no-cloud --bare)</option>
                  <option value="unity_prepared_local">Unity-Prepared Local (--no-cloud, may add Pipeline)</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={confirmNonEmptyDir}
                  onChange={(e) => setConfirmNonEmptyDir(e.target.checked)}
                  className="rounded border-[#252d3d] bg-[#141821]"
                />
                <span>Allow non-empty target directory (never overwrites existing Unity/.git projects)</span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-2.5 py-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={requestCreateLocalProject}
                className="px-3 py-1 text-[11px] font-medium bg-blue-600 hover:bg-blue-500 text-white rounded"
              >
                Review & Approve Creation
              </button>
            </div>
          </div>
        )}

        {/* Install Editor / Modules Drawer */}
        {showInstallForm && (
          <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2.5">
            <div className="text-xs font-semibold text-slate-100">
              Install Unity Editor / Platform Modules (Non-Destructive)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Unity Editor Version</span>
                <input
                  type="text"
                  value={installVersion}
                  onChange={(e) => setInstallVersion(e.target.value)}
                  placeholder="6000.0.40f1"
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>Modules (comma-separated)</span>
                <input
                  type="text"
                  value={installModulesText}
                  onChange={(e) => setInstallModulesText(e.target.value)}
                  placeholder="windows-il2cpp, android, webgl"
                  className="w-full px-2.5 py-1.5 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowInstallForm(false)}
                className="px-2.5 py-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={requestInstallEditor}
                className="px-3 py-1 text-[11px] font-medium bg-orange-600 hover:bg-orange-500 text-white rounded"
              >
                Review & Approve Install
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Build & Test Runners Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Unity Player Build Runner */}
        <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Hammer className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
              <h4 className="text-xs font-semibold text-slate-100">Unity Player Build Runner</h4>
            </div>
            <span className="font-mono text-[10px] text-slate-400">Collision-checked · Approval required</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Target Platform</span>
              <select
                value={buildTarget}
                onChange={(e) => setBuildTarget(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100"
              >
                {buildProfiles.map((p) => (
                  <option key={p.id} value={p.target}>
                    {p.name}
                    {p.moduleInstalled === false ? ' (module missing)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Build Profile (optional)</span>
              <input
                type="text"
                value={buildProfile}
                onChange={(e) => setBuildProfile(e.target.value)}
                placeholder="Windows x64 Release"
                className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
              />
            </label>
          </div>

          {selectedProfileInfo?.moduleInstalled === false && (
            <div
              role="alert"
              className="px-3 py-2 bg-amber-950/40 border border-amber-800/70 rounded text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                <span>
                  Build support module for <strong className="text-amber-100">{selectedProfileInfo.name}</strong>
                  {selectedProfileInfo.requiredModuleId ? (
                    <>
                      {' '}
                      (<code className="font-mono">{selectedProfileInfo.requiredModuleId}</code>)
                    </>
                  ) : null}{' '}
                  is not installed for the active Unity Editor.
                </span>
              </span>
              {selectedProfileInfo.requiredModuleId && (
                <button
                  type="button"
                  onClick={() => {
                    setInstallModulesText(selectedProfileInfo.requiredModuleId ?? '');
                    if (inspection?.requiredUnityVersion) {
                      setInstallVersion(inspection.requiredUnityVersion);
                    }
                    setShowInstallForm(true);
                  }}
                  className="px-2 py-0.5 text-[11px] font-medium bg-amber-900/50 hover:bg-amber-800/60 border border-amber-700/70 text-amber-100 rounded shrink-0"
                >
                  Prepare Module Install
                </button>
              )}
            </div>
          )}

          <label className="block space-y-1 text-[11px] text-slate-400">
            <span>Relative Output Path (inside project)</span>
            <input
              type="text"
              value={buildOutputPath}
              onChange={(e) => setBuildOutputPath(e.target.value)}
              placeholder="Builds/Win64/Game.exe"
              className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
            />
          </label>

          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmOverwrite}
              onChange={(e) => setConfirmOverwrite(e.target.checked)}
              className="rounded border-[#252d3d] bg-[#0e1116]"
            />
            <span>Allow overwriting an existing non-empty build output folder/file</span>
          </label>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[10.5px] text-slate-500">
              Never enables Unity Pipeline in production Player builds.
            </span>
            <button
              type="button"
              disabled={!cliReady || busy || !inspection?.isUnityProject}
              onClick={requestRunBuild}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-600 hover:bg-amber-500 text-white rounded disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Run Unity Build
            </button>
          </div>
        </section>

        {/* Unity Edit Mode & Play Mode Test Runner */}
        <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
              <h4 className="text-xs font-semibold text-slate-100">Unity Test Runner & Script Compile</h4>
            </div>
            <span className="font-mono text-[10px] text-slate-400">NUnit XML/JSON · C# Diagnostics</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Test Mode</span>
              <select
                value={testMode}
                onChange={(e) => setTestMode(e.target.value as 'editmode' | 'playmode')}
                className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100"
              >
                <option value="editmode">Edit Mode Tests (Fast, Editor-side)</option>
                <option value="playmode">Play Mode Tests (Runtime scenes)</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Test Filter (optional)</span>
              <input
                type="text"
                value={testFilter}
                onChange={(e) => setTestFilter(e.target.value)}
                placeholder="CombatTests"
                className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={!cliReady || busy || !inspection?.isUnityProject}
              onClick={requestRecompileScripts}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1a202c] hover:bg-[#232b3b] border border-[#252d3d] text-slate-200 rounded disabled:opacity-40"
            >
              <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
              Recompile Scripts
            </button>
            <button
              type="button"
              disabled={!cliReady || busy || !inspection?.isUnityProject}
              onClick={requestRunTests}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Run {testMode === 'editmode' ? 'Edit Mode' : 'Play Mode'} Tests
            </button>
          </div>
        </section>
      </div>

      {/* Optional Unity Pipeline Bridge (Unity 6.0+ / Localhost-Only) */}
      <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h4 className="text-xs font-semibold text-slate-100">
              Optional Unity Pipeline Bridge (`com.unity.pipeline`)
            </h4>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-300">
              Unity 6.0+ · Localhost 127.0.0.1 Only
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!pipeline?.installedInProject && (
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowAgentSkillInstall}
                  onChange={(e) => setAllowAgentSkillInstall(e.target.checked)}
                  className="rounded border-[#252d3d] bg-[#0e1116]"
                />
                <span>Include Unity Agent Skill side-effect consent</span>
              </label>
            )}
            <button
              type="button"
              disabled={
                !cliReady ||
                busy ||
                !pipeline?.editorVersionEligible ||
                Boolean(pipeline?.installedInProject)
              }
              onClick={requestInstallPipeline}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-blue-600 hover:bg-blue-500 text-white rounded disabled:opacity-40"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              {pipeline?.installedInProject ? 'com.unity.pipeline Installed' : 'Install com.unity.pipeline'}
            </button>
          </div>
        </div>

        <div className="px-3 py-2 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] text-slate-300 flex items-start gap-2">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{pipeline?.securityNotice}</span>
        </div>

        {pipeline && pipeline.issues.length > 0 && (
          <ul className="space-y-1 text-[11px] text-amber-300/90 list-disc list-inside">
            {pipeline.issues.map((issue, idx) => (
              <li key={idx}>{issue}</li>
            ))}
          </ul>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-end">
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>Command Group</span>
            <input
              type="text"
              value={pipelineGroup}
              onChange={(e) => setPipelineGroup(e.target.value)}
              placeholder="scene"
              className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
            />
          </label>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>Command Name</span>
            <input
              type="text"
              value={pipelineCommand}
              onChange={(e) => setPipelineCommand(e.target.value)}
              placeholder="list"
              className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
            />
          </label>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>JSON Arguments</span>
            <input
              type="text"
              value={pipelineArgsJson}
              onChange={(e) => setPipelineArgsJson(e.target.value)}
              placeholder="{}"
              className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-100 font-mono"
            />
          </label>
          <button
            type="button"
            disabled={!cliReady || busy || !pipeline?.available}
            onClick={requestInvokePipeline}
            className="px-3 py-1.5 text-xs font-medium bg-[#1a202c] hover:bg-[#232b3b] border border-[#252d3d] text-slate-100 rounded disabled:opacity-40"
          >
            Invoke Pipeline Command
          </button>
        </div>
      </section>

      {/* Latest Job Diagnostics / NUnit Results & History */}
      <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-100">
            Unity CLI Job History & Diagnostics ({recentJobs.length})
          </h4>
          {unityWorkspace?.activeJobId && (
            <button
              type="button"
              onClick={() => executeGuarded(() => onCancelJob(project.id, unityWorkspace.activeJobId!))}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-red-950/70 hover:bg-red-900/70 border border-red-800/70 text-red-200 rounded"
            >
              <Square className="w-3 h-3" aria-hidden="true" />
              Cancel Running Job
            </button>
          )}
        </div>

        {latestJob && latestJob.testReport && (
          <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-100">Latest NUnit Test Summary</span>
              <span className="font-mono text-[11px] text-slate-300">
                Total: {latestJob.testReport.total} · Passed: {latestJob.testReport.passed} · Failed:{' '}
                {latestJob.testReport.failed} · Skipped: {latestJob.testReport.skipped}
              </span>
            </div>
            {latestJob.testReport.cases
              .filter((c) => c.outcome === 'Failed')
              .map((c, idx) => (
                <div key={idx} className="p-2 bg-red-950/40 border border-red-900/60 rounded text-[11px] space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-red-200">{c.fullName}</span>
                    {c.sourceFile && (
                      <button
                        type="button"
                        onClick={() => onOpenFile(c.sourceFile!)}
                        className="font-mono text-[10.5px] text-blue-300 hover:underline"
                      >
                        {c.sourceFile}
                        {c.sourceLine ? `:${c.sourceLine}` : ''}
                      </button>
                    )}
                  </div>
                  {c.message && <p className="text-red-300/90">{c.message}</p>}
                </div>
              ))}
          </div>
        )}

        {latestJob && latestJob.compileDiagnostics.length > 0 && (
          <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
            <div className="text-xs font-semibold text-slate-100">
              C# Compilation Diagnostics ({latestJob.compileDiagnostics.length})
            </div>
            {latestJob.compileDiagnostics.map((d, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-2 text-[11px] py-1 border-b border-[#1c2330] last:border-0"
              >
                <span className={d.severity === 'error' ? 'text-red-300' : 'text-amber-300'}>
                  [{d.severity.toUpperCase()} {d.code ?? ''}] {d.message}
                </span>
                {d.filePath && (
                  <button
                    type="button"
                    onClick={() => onOpenFile(d.filePath!)}
                    className="font-mono text-[10.5px] text-blue-300 hover:underline"
                  >
                    {d.filePath}
                    {d.line ? `:${d.line}` : ''}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {recentJobs.length === 0 ? (
          <p className="text-xs text-slate-500">
            No Unity CLI jobs have been executed for this project yet. All Unity builds, tests, installs, and Pipeline actions are logged here with approval provenance.
          </p>
        ) : (
          <div className="space-y-1.5">
            {recentJobs.map((job) => (
              <div
                key={job.id}
                className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {job.status === 'completed' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
                    )}
                    <span className="font-medium text-slate-100">{job.title}</span>
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${permissionBadgeTone(job.permissionCategory)}`}
                    >
                      {job.permissionCategory}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 mt-0.5 truncate">{job.commandPreview}</div>
                  {job.errorMessage && <div className="text-red-300 mt-0.5">{job.errorMessage}</div>}
                </div>
                <div className="text-right font-mono text-[10px] text-slate-400 shrink-0">
                  <div>Status: {job.status}</div>
                  <div>Approved by: {job.approvedBy ?? '—'}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Explicit Main-Process Bound Human Approval Modal */}
      {pendingApproval && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="unity-approval-modal-title"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg bg-[#141821] border border-[#2b3447] rounded-lg shadow-2xl overflow-hidden">
            <div className="px-4 py-3 bg-[#10141d] border-b border-[#252d3d] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                <h3 id="unity-approval-modal-title" className="text-xs font-semibold text-slate-100">
                  Confirm Main-Process Unity Approval
                </h3>
              </div>
              <span
                className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${permissionBadgeTone(pendingApproval.record.permissionCategory)}`}
              >
                {pendingApproval.record.permissionCategory}
              </span>
            </div>

            <div className="p-4 space-y-3 text-xs text-slate-300">
              <div className="font-semibold text-slate-100">{pendingApproval.record.title}</div>

              <div className="p-2.5 bg-[#0b0e13] border border-[#252d3d] rounded font-mono text-[11px] text-blue-300 break-all">
                {pendingApproval.record.commandPreview}
              </div>

              <div className="grid grid-cols-2 gap-2 text-[10.5px] font-mono text-slate-400">
                <div>Approval ID: {pendingApproval.record.id}</div>
                <div>Plan Hash: {pendingApproval.record.planHash.slice(0, 16)}…</div>
              </div>

              <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] text-slate-300">
                <span className="font-semibold text-slate-200">Rollback Disclosure: </span>
                {pendingApproval.record.rollbackNotice}
              </div>

              {pendingApproval.record.warnings.length > 0 && (
                <div className="p-2.5 bg-amber-950/40 border border-amber-800/70 rounded space-y-1 text-[11px] text-amber-200">
                  {pendingApproval.record.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {pendingApproval.record.allowAgentSkillInstall && (
                <label className="flex items-start gap-2 p-2.5 bg-orange-950/40 border border-orange-800/70 rounded text-[11px] text-orange-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approveAgentSkillConsent}
                    onChange={(e) => setApproveAgentSkillConsent(e.target.checked)}
                    className="mt-0.5 rounded border-orange-700 bg-[#0e1116]"
                  />
                  <span>
                    <strong>Separate Agent Skill Consent Required:</strong> I understand `unity pipeline install` will write Unity Agent Skill files to the disclosed skill directory and explicitly approve this side effect.
                  </span>
                </label>
              )}

              {isReviewerReadOnly && (
                <div className="p-2.5 bg-red-950/50 border border-red-800/70 rounded text-[11px] text-red-200">
                  Your current team role is <strong>reviewer</strong> (read-only). Reviewers cannot approve consequential Unity operations; the main process enforces this restriction.
                </div>
              )}

              <div className="text-[11px] text-slate-400">
                Verified approver: <span className="font-mono text-slate-200">{approverLabel}</span>
                {actorRole ? <span className="ml-1 font-mono text-slate-500">({actorRole})</span> : null}
              </div>
            </div>

            <div className="px-4 py-3 bg-[#10141d] border-t border-[#252d3d] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleCancelPendingApproval()}
                className="px-3 py-1.5 text-xs text-slate-300 hover:text-white bg-[#1a202c] border border-[#252d3d] rounded"
              >
                Cancel & Revoke
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  isReviewerReadOnly ||
                  !actorMemberId ||
                  (pendingApproval.record.allowAgentSkillInstall && !approveAgentSkillConsent)
                }
                onClick={() => void handleConfirmPendingApproval()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded disabled:opacity-40"
              >
                Approve & Execute
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
