import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Bot,
  Brain,
  CheckCircle2,
  Cloud,
  FileCode2,
  GitBranch,
  Lock,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  Unlock,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  AddTeamMemberInput,
  AgentPresenceStatus,
  CreateKnowledgeInput,
  CreateTeamInput,
  KnowledgeCategory,
  RunTeamSyncInput,
  SetFileClaimInput,
  TeamRole,
  TeamWorkspaceSnapshot,
  UpdateTeamHostingInput,
  UpdateTeamMemberInput,
} from '../../shared/types';
import { SharedProjectMindPanel } from './SharedProjectMindPanel';

export type TeamWorkspaceTab = 'overview' | 'shared-mind' | 'members' | 'knowledge' | 'sync';

interface TeamWorkspaceProps {
  projectId: string;
  projectBranch: string | null;
  snapshot: TeamWorkspaceSnapshot | null;
  activeMemberId: string | null;
  onSelectActiveMember: (memberId: string) => void;
  activeTab: TeamWorkspaceTab;
  onChangeTab: (tab: TeamWorkspaceTab) => void;
  availableFilePaths: string[];
  onOpenFile: (relativePath: string) => void;
  onCreateTeam: (input: CreateTeamInput) => Promise<void>;
  onUpdateHosting: (input: UpdateTeamHostingInput) => Promise<void>;
  onAddMember: (input: AddTeamMemberInput) => Promise<void>;
  onUpdateMember: (input: UpdateTeamMemberInput) => Promise<void>;
  onRemoveMember: (memberId: string) => Promise<void>;
  onSetFileClaim: (input: SetFileClaimInput) => Promise<void>;
  onCreateKnowledge: (input: CreateKnowledgeInput) => Promise<void>;
  onTogglePinKnowledge: (entryId: string) => Promise<void>;
  onDeleteKnowledge: (entryId: string) => Promise<void>;
  onRunSync: (input: RunTeamSyncInput) => Promise<void>;
}

const KNOWLEDGE_CATEGORIES: Array<{ value: KnowledgeCategory; label: string }> = [
  { value: 'architecture', label: 'Architecture' },
  { value: 'gameplay_rule', label: 'Gameplay Rule' },
  { value: 'unity_convention', label: 'Engine Convention' },
  { value: 'agent_decision', label: 'Agent Decision' },
  { value: 'known_issue', label: 'Known Issue' },
];

const AGENT_STATUS_OPTIONS: AgentPresenceStatus[] = ['idle', 'analyzing', 'proposing', 'syncing', 'offline'];

const ROLE_OPTIONS: TeamRole[] = ['owner', 'lead', 'developer', 'reviewer'];

function statusTone(status: AgentPresenceStatus): string {
  switch (status) {
    case 'proposing':
      return 'text-amber-400';
    case 'analyzing':
    case 'syncing':
      return 'text-blue-400';
    case 'idle':
      return 'text-emerald-400';
    default:
      return 'text-slate-500';
  }
}

export function TeamWorkspace({
  projectId,
  projectBranch,
  snapshot,
  activeMemberId,
  onSelectActiveMember,
  activeTab,
  onChangeTab,
  availableFilePaths,
  onOpenFile,
  onCreateTeam,
  onUpdateHosting,
  onAddMember,
  onUpdateMember,
  onRemoveMember,
  onSetFileClaim,
  onCreateKnowledge,
  onTogglePinKnowledge,
  onDeleteKnowledge,
  onRunSync,
}: TeamWorkspaceProps) {
  const [activityFilter, setActivityFilter] = useState<'all' | 'agents' | 'humans' | 'sync'>('all');
  const [showNewTeamForm, setShowNewTeamForm] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamDesc, setNewTeamDesc] = useState('');
  const [newTeamRepo, setNewTeamRepo] = useState('');
  const [newTeamError, setNewTeamError] = useState<string | null>(null);

  // Add Member form state
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<TeamRole>('developer');
  const [memberSpecialty, setMemberSpecialty] = useState('Gameplay Systems');
  const [memberAgentName, setMemberAgentName] = useState('');
  const [memberAgentModel, setMemberAgentModel] = useState('gemini-3.8-flash');
  const [memberError, setMemberError] = useState<string | null>(null);
  const [claimFileSelection, setClaimFileSelection] = useState<Record<string, string>>({});

  // Knowledge form & filter state
  const [knowledgeQuery, setKnowledgeQuery] = useState('');
  const [knowledgeCategoryFilter, setKnowledgeCategoryFilter] = useState<'all' | KnowledgeCategory>('all');
  const [knowTitle, setKnowTitle] = useState('');
  const [knowCategory, setKnowCategory] = useState<KnowledgeCategory>('architecture');
  const [knowContent, setKnowContent] = useState('');
  const [knowTags, setKnowTags] = useState('');
  const [knowFile, setKnowFile] = useState('');
  const [knowOrigin, setKnowOrigin] = useState<'human' | 'agent'>('human');
  const [knowPinned, setKnowPinned] = useState(true);
  const [knowError, setKnowError] = useState<string | null>(null);

  // Hosting & Sync form state
  const [hostedRepoUrl, setHostedRepoUrl] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [syncHubUrl, setSyncHubUrl] = useState('');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);
  const [requireLockForSceneAssets, setRequireLockForSceneAssets] = useState(true);
  const [syncNote, setSyncNote] = useState('');
  const [hostingError, setHostingError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const team = snapshot?.team ?? null;

  useEffect(() => {
    if (!team) return;
    setHostedRepoUrl(team.hostedRepoUrl);
    setDefaultBranch(team.defaultBranch);
    setSyncHubUrl(team.syncHubUrl);
    setAutoSyncEnabled(team.autoSyncEnabled);
    setRequireLockForSceneAssets(team.requireLockForSceneAssets);
  }, [team]);

  const activeMember = useMemo(
    () => snapshot?.members.find((m) => m.id === activeMemberId) ?? snapshot?.members[0] ?? null,
    [snapshot, activeMemberId],
  );

  const canManageTeam = activeMember?.role === 'owner' || activeMember?.role === 'lead';

  const filteredActivity = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.activity.filter((ev) => {
      if (activityFilter === 'agents') return Boolean(ev.agentName);
      if (activityFilter === 'humans') return !ev.agentName;
      if (activityFilter === 'sync') return ev.eventType.startsWith('sync_') || ev.eventType === 'hosting_updated';
      return true;
    });
  }, [snapshot, activityFilter]);

  const filteredKnowledge = useMemo(() => {
    if (!snapshot) return [];
    const q = knowledgeQuery.trim().toLowerCase();
    return snapshot.knowledge.filter((entry) => {
      if (knowledgeCategoryFilter !== 'all' && entry.category !== knowledgeCategoryFilter) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.content.toLowerCase().includes(q) ||
        entry.tags.some((t) => t.toLowerCase().includes(q)) ||
        entry.relatedFiles.some((f) => f.toLowerCase().includes(q))
      );
    });
  }, [snapshot, knowledgeQuery, knowledgeCategoryFilter]);

  if (!snapshot || !team || !activeMember) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0e1116] text-xs text-slate-400">
        Loading Team Collaboration workspace...
      </div>
    );
  }

  const handleCreateTeamSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewTeamError(null);
    if (newTeamName.trim().length < 2) {
      setNewTeamError('Enter a team name (at least 2 characters).');
      return;
    }
    setBusyAction('create-team');
    try {
      await onCreateTeam({
        projectId,
        name: newTeamName.trim(),
        description: newTeamDesc.trim(),
        hostedRepoUrl: newTeamRepo.trim(),
        defaultBranch: projectBranch || 'main',
        syncHubUrl: team.syncHubUrl,
        ownerDisplayName: activeMember.displayName,
        ownerEmail: activeMember.email,
      });
      setNewTeamName('');
      setNewTeamDesc('');
      setNewTeamRepo('');
      setShowNewTeamForm(false);
    } catch (err) {
      setNewTeamError(err instanceof Error ? err.message : 'Failed to create team.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddMemberSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemberError(null);
    if (!memberName.trim() || !memberEmail.trim()) {
      setMemberError('Member name and email address are required.');
      return;
    }
    const resolvedAgentName =
      memberAgentName.trim() || `${memberName.trim().split(/\s+/)[0]}-Gemini-CLI`;

    setBusyAction('add-member');
    try {
      await onAddMember({
        teamId: team.id,
        actorMemberId: activeMember.id,
        displayName: memberName.trim(),
        email: memberEmail.trim(),
        role: memberRole,
        specialty: memberSpecialty.trim() || 'Gameplay Systems',
        agentName: resolvedAgentName,
        agentModel: memberAgentModel,
        activeBranch: projectBranch || team.defaultBranch,
      });
      setMemberName('');
      setMemberEmail('');
      setMemberAgentName('');
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Failed to add member.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateKnowledgeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setKnowError(null);
    if (knowTitle.trim().length < 3 || knowContent.trim().length < 5) {
      setKnowError('Enter a title (3+ chars) and clear knowledge details (5+ chars).');
      return;
    }
    setBusyAction('add-knowledge');
    try {
      const tags = knowTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const relatedFiles = knowFile ? [knowFile] : [];
      await onCreateKnowledge({
        teamId: team.id,
        projectId,
        actorMemberId: activeMember.id,
        category: knowCategory,
        title: knowTitle.trim(),
        content: knowContent.trim(),
        tags,
        relatedFiles,
        sourceOrigin: knowOrigin,
        pinned: knowPinned,
      });
      setKnowTitle('');
      setKnowContent('');
      setKnowTags('');
      setKnowFile('');
    } catch (err) {
      setKnowError(err instanceof Error ? err.message : 'Failed to publish shared knowledge.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveHosting = async (e: React.FormEvent) => {
    e.preventDefault();
    setHostingError(null);
    if (!defaultBranch.trim()) {
      setHostingError('Default integration branch is required.');
      return;
    }
    setBusyAction('save-hosting');
    try {
      await onUpdateHosting({
        teamId: team.id,
        actorMemberId: activeMember.id,
        hostedRepoUrl: hostedRepoUrl.trim(),
        defaultBranch: defaultBranch.trim(),
        syncHubUrl: syncHubUrl.trim(),
        autoSyncEnabled,
        requireLockForSceneAssets,
      });
    } catch (err) {
      setHostingError(err instanceof Error ? err.message : 'Failed to save hosting configuration.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerSync = async (direction: RunTeamSyncInput['direction']) => {
    setBusyAction(`sync-${direction}`);
    try {
      await onRunSync({
        teamId: team.id,
        projectId,
        memberId: activeMember.id,
        direction,
        branchName: projectBranch || activeMember.activeBranch || team.defaultBranch,
        note: syncNote.trim() || undefined,
      });
      setSyncNote('');
    } finally {
      setBusyAction(null);
    }
  };

  const onlineAgentsCount = snapshot.members.filter((m) => m.agentStatus !== 'offline').length;
  const pinnedKnowledgeCount = snapshot.knowledge.filter((k) => k.pinned).length;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116]">
      {/* Team Workspace Header */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-slate-100 truncate">{team.name}</h2>
            <span className="font-mono text-[11px] text-slate-400">
              · {onlineAgentsCount}/{snapshot.members.length} agents active
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5">
            <span>
              Centralized branch: <span className="font-mono text-slate-300">{team.defaultBranch}</span>
            </span>
            {team.hostedRepoUrl && (
              <>
                <span aria-hidden="true" className="text-slate-600">
                  {' · '}
                </span>
                <span className="font-mono text-slate-400 break-all">{team.hostedRepoUrl}</span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label
            htmlFor="active-team-member-select"
            className="text-[11px] text-slate-400"
            title="Local workspace preview selector only. Never grants authenticated identity or Unity approval authority."
          >
            Previewing as
          </label>
          <select
            id="active-team-member-select"
            value={activeMember.id}
            onChange={(e) => onSelectActiveMember(e.target.value)}
            title="Local display preview selector only (decoupled from authenticated OIDC identity and RBAC)"
            className="px-2 py-1 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            {snapshot.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName} ({m.role})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleTriggerSync('bidirectional')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'sync-bidirectional' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Sync Now
          </button>
        </div>
      </div>

      {/* Team Sub-Navigation Tabs */}
      <div className="px-4 py-1.5 bg-[#11151d] border-b border-[#252d3d] flex items-center justify-between gap-2 shrink-0">
        <div role="tablist" aria-label="Team collaboration sections" className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'overview', label: 'Team Workspace', icon: Activity, count: snapshot.activity.length },
              { id: 'shared-mind', label: 'Shared Project Mind', icon: Brain, count: 0 },
              { id: 'members', label: 'Team Members', icon: Users, count: snapshot.members.length },
              { id: 'knowledge', label: 'Shared Knowledge', icon: BookOpen, count: snapshot.knowledge.length },
              { id: 'sync', label: 'Synchronization', icon: Cloud, count: snapshot.conflicts.length },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => onChangeTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      tab.id === 'sync' ? 'text-amber-400' : 'text-slate-400'
                    }`}
                  >
                    ({tab.count})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setShowNewTeamForm((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white border border-[#252d3d] hover:border-slate-600 rounded shrink-0"
        >
          <Plus className="w-3 h-3" aria-hidden="true" />
          New Team
        </button>
      </div>

      {/* Collapsible New Team Creator */}
      {showNewTeamForm && (
        <form onSubmit={handleCreateTeamSubmit} className="px-4 py-3 bg-[#141821] border-b border-[#252d3d] space-y-2.5 shrink-0">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">Create Additional Team Workspace for This Project</span>
            <button type="button" onClick={() => setShowNewTeamForm(false)} className="text-[11px] text-slate-400 hover:text-slate-200">
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <input
              type="text"
              value={newTeamName}
              onChange={(e) => setNewTeamName(e.target.value)}
              placeholder="Team name (e.g. Combat AI Pod)"
              aria-label="New team name"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
            />
            <input
              type="text"
              value={newTeamRepo}
              onChange={(e) => setNewTeamRepo(e.target.value)}
              placeholder="Central Git repo URL (optional)"
              aria-label="Central Git repo URL"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
            />
            <input
              type="text"
              value={newTeamDesc}
              onChange={(e) => setNewTeamDesc(e.target.value)}
              placeholder="Team mission / focus"
              aria-label="Team description"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
            />
          </div>
          {newTeamError && <p className="text-[11px] text-red-400">{newTeamError}</p>}
          <button
            type="submit"
            disabled={busyAction === 'create-team'}
            className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded"
          >
            Create Team Workspace
          </button>
        </form>
      )}

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* TAB 1: TEAM WORKSPACE OVERVIEW & ACTIVITY */}
        {activeTab === 'overview' && (
          <>
            {/* Compact Metric Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <span className="text-[11px] text-slate-400">Independent Agents</span>
                <p className="mt-1 text-base font-semibold font-mono text-slate-100 tabular-nums">
                  {onlineAgentsCount} / {snapshot.members.length}
                </p>
                <span className="text-[11px] text-slate-500">Each teammate runs local Gemini CLI</span>
              </div>
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <span className="text-[11px] text-slate-400">Shared Intelligence</span>
                <p className="mt-1 text-base font-semibold font-mono text-slate-100 tabular-nums">
                  {snapshot.knowledge.length}
                </p>
                <span className="text-[11px] text-slate-500">{pinnedKnowledgeCount} pinned to agent prompts</span>
              </div>
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <span className="text-[11px] text-slate-400">Conflict Warnings</span>
                <p
                  className={`mt-1 text-base font-semibold font-mono tabular-nums ${
                    snapshot.conflicts.length > 0 ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {snapshot.conflicts.length}
                </p>
                <span className="text-[11px] text-slate-500">
                  {snapshot.conflicts.length > 0 ? 'Overlapping file claims detected' : 'No file or scene overlaps'}
                </span>
              </div>
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <span className="text-[11px] text-slate-400">Last Synced</span>
                <p className="mt-1 text-sm font-semibold font-mono text-slate-100 tabular-nums">
                  {snapshot.lastSyncedAt
                    ? new Date(snapshot.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : 'Not yet'}
                </p>
                <span className="text-[11px] text-slate-500">
                  {team.autoSyncEnabled ? 'Auto-sync enabled' : 'Manual sync mode'}
                </span>
              </div>
            </div>

            {/* Active Conflict Alerts */}
            {snapshot.conflicts.length > 0 && (
              <section className="p-3 bg-amber-950/30 border border-amber-800/60 rounded space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                    Active Overlap &amp; Scene Lock Warnings
                  </h3>
                  <button
                    type="button"
                    onClick={() => onChangeTab('sync')}
                    className="text-[11px] text-amber-200 hover:text-white underline"
                  >
                    Open Sync Center
                  </button>
                </div>
                {snapshot.conflicts.map((c) => (
                  <div key={c.relativePath} className="text-xs text-slate-200 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenFile(c.relativePath)}
                        className="font-mono text-amber-200 hover:underline"
                      >
                        {c.relativePath}
                      </button>
                      <p className="text-[11px] text-slate-400">
                        {c.reason} Involved: {c.involvedMembers.join(', ')}
                      </p>
                    </div>
                    <span className="font-mono text-[10px] uppercase text-amber-300 shrink-0">{c.riskLevel} risk</span>
                  </div>
                ))}
              </section>
            )}

            {/* Independent Agents Live Grid */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-200">Active Teammates &amp; Independent Gemini CLI Agents</h3>
                <button
                  type="button"
                  onClick={() => onChangeTab('members')}
                  className="text-[11px] text-blue-400 hover:text-blue-300"
                >
                  Manage Members &amp; Claims
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">
                {snapshot.members.map((m) => (
                  <div key={m.id} className="p-3 bg-[#141821] border border-[#252d3d] rounded space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-100 truncate">{m.displayName}</p>
                        <p className="text-[11px] text-slate-400 truncate">{m.specialty}</p>
                      </div>
                      <span className={`font-mono text-[10px] uppercase shrink-0 ${statusTone(m.agentStatus)}`}>
                        {m.agentStatus}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-[#1e2533] space-y-1 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                        <span className="inline-flex items-center gap-1 font-mono text-blue-300">
                          <Bot className="w-3 h-3 shrink-0" aria-hidden="true" />
                          {m.agentName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">{m.agentModel}</span>
                      </div>
                      <div className="flex items-center gap-1 text-slate-400 font-mono truncate">
                        <GitBranch className="w-3 h-3 shrink-0 text-slate-500" aria-hidden="true" />
                        <span className="truncate">{m.activeBranch}</span>
                      </div>
                      <p className="text-slate-300 leading-snug">{m.activeTask || 'Standing by'}</p>
                    </div>
                    {m.claimedFiles.length > 0 && (
                      <div className="pt-1.5 border-t border-[#1e2533] flex flex-wrap gap-1.5">
                        {m.claimedFiles.map((fp) => (
                          <button
                            key={fp}
                            type="button"
                            onClick={() => onOpenFile(fp)}
                            className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-300 bg-[#0e1116] border border-[#252d3d] hover:border-blue-500 px-1.5 py-0.5 rounded"
                          >
                            <Lock className="w-2.5 h-2.5 text-amber-400" aria-hidden="true" />
                            {fp.split('/').pop()}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Team-Wide Activity Visibility Feed */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-200">Team-Wide Activity Feed</h3>
                <div className="flex items-center gap-1 text-[11px]">
                  {(['all', 'agents', 'humans', 'sync'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setActivityFilter(f)}
                      className={`px-2 py-0.5 rounded capitalize ${
                        activityFilter === f ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border border-[#252d3d] rounded bg-[#141821] divide-y divide-[#1e2533]">
                {filteredActivity.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500 text-center">No team activity events match this filter.</p>
                ) : (
                  filteredActivity.slice(0, 25).map((ev) => (
                    <div key={ev.id} className="px-3 py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-semibold text-slate-200">{ev.memberName}</span>
                          {ev.agentName && (
                            <span className="font-mono text-blue-400">[{ev.agentName}]</span>
                          )}
                          <span className="font-mono text-slate-500">{ev.eventType}</span>
                        </div>
                        <p className="text-slate-300 leading-snug">{ev.summary}</p>
                        {ev.targetPath && (
                          <button
                            type="button"
                            onClick={() => onOpenFile(ev.targetPath!)}
                            className="inline-flex items-center gap-1 text-[11px] font-mono text-blue-400 hover:text-blue-300"
                          >
                            <FileCode2 className="w-3 h-3" aria-hidden="true" />
                            {ev.targetPath}
                          </button>
                        )}
                      </div>
                      <time className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                        {new Date(ev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </time>
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        )}

        {/* TAB 2: TEAM MEMBERS & INDEPENDENT GEMINI AGENTS */}
        {activeTab === 'members' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <section className="xl:col-span-2 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-200">
                  Team Roster &amp; Independent Local Gemini CLI Agents ({snapshot.members.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Each member authenticates their own local CLI — zero shared credentials
                </span>
              </div>

              <div className="space-y-3">
                {snapshot.members.map((m) => {
                  const selectedPath = claimFileSelection[m.id] ?? availableFilePaths[0] ?? '';
                  return (
                    <div key={m.id} className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-slate-100">{m.displayName}</span>
                            {m.id === activeMember.id && (
                              <span className="text-[10px] font-mono text-blue-400">Current Operator</span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            {m.email} · {m.specialty}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <label htmlFor={`role-${m.id}`} className="sr-only">
                            Role for {m.displayName}
                          </label>
                          <select
                            id={`role-${m.id}`}
                            value={m.role}
                            disabled={!canManageTeam || m.role === 'owner'}
                            onChange={(e) =>
                              onUpdateMember({
                                teamId: team.id,
                                memberId: m.id,
                                actorMemberId: activeMember.id,
                                role: e.target.value as TeamRole,
                              })
                            }
                            className="px-2 py-1 text-[11px] bg-[#0e1116] border border-[#252d3d] rounded text-slate-200 disabled:opacity-60"
                          >
                            {ROLE_OPTIONS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>

                          <label htmlFor={`status-${m.id}`} className="sr-only">
                            Agent status for {m.displayName}
                          </label>
                          <select
                            id={`status-${m.id}`}
                            value={m.agentStatus}
                            onChange={(e) =>
                              onUpdateMember({
                                teamId: team.id,
                                memberId: m.id,
                                actorMemberId: activeMember.id,
                                agentStatus: e.target.value as AgentPresenceStatus,
                              })
                            }
                            className={`px-2 py-1 text-[11px] font-mono bg-[#0e1116] border border-[#252d3d] rounded ${statusTone(m.agentStatus)}`}
                          >
                            {AGENT_STATUS_OPTIONS.map((st) => (
                              <option key={st} value={st} className="text-slate-200">
                                {st}
                              </option>
                            ))}
                          </select>

                          {canManageTeam && m.role !== 'owner' && (
                            <button
                              type="button"
                              onClick={() => onRemoveMember(m.id)}
                              aria-label={`Remove ${m.displayName}`}
                              className="p-1 text-slate-500 hover:text-red-400 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] pt-2 border-t border-[#1e2533]">
                        <div>
                          <span className="text-slate-500 block">Independent Agent</span>
                          <span className="font-mono text-blue-300">{m.agentName}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Active Model</span>
                          <span className="font-mono text-slate-200">{m.agentModel}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Git Branch</span>
                          <span className="font-mono text-slate-200">{m.activeBranch}</span>
                        </div>
                      </div>

                      {/* File Claims / Soft Locks */}
                      <div className="pt-2 border-t border-[#1e2533] space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-300">
                            Claimed Files / Soft Locks ({m.claimedFiles.length})
                          </span>
                          {availableFilePaths.length > 0 && (
                            <div className="flex items-center gap-1.5">
                              <select
                                aria-label={`Select file to claim for ${m.displayName}`}
                                value={selectedPath}
                                onChange={(e) =>
                                  setClaimFileSelection((prev) => ({ ...prev, [m.id]: e.target.value }))
                                }
                                className="max-w-[200px] px-2 py-1 text-[11px] font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-200"
                              >
                                {availableFilePaths.map((fp) => (
                                  <option key={fp} value={fp}>
                                    {fp}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  selectedPath &&
                                  onSetFileClaim({
                                    teamId: team.id,
                                    memberId: m.id,
                                    relativePath: selectedPath,
                                    action: 'claim',
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-200 bg-[#1f293d] hover:bg-[#2a3854] rounded"
                              >
                                <Lock className="w-3 h-3" aria-hidden="true" />
                                Claim
                              </button>
                            </div>
                          )}
                        </div>

                        {m.claimedFiles.length === 0 ? (
                          <p className="text-[11px] text-slate-500">No files currently claimed.</p>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {m.claimedFiles.map((fp) => (
                              <span
                                key={fp}
                                className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-200 bg-[#0e1116] border border-[#252d3d] px-2 py-0.5 rounded"
                              >
                                <button
                                  type="button"
                                  onClick={() => onOpenFile(fp)}
                                  className="hover:text-blue-300"
                                >
                                  {fp}
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Release claim on ${fp} for ${m.displayName}`}
                                  onClick={() =>
                                    onSetFileClaim({
                                      teamId: team.id,
                                      memberId: m.id,
                                      relativePath: fp,
                                      action: 'release',
                                    })
                                  }
                                  className="text-slate-500 hover:text-amber-300"
                                >
                                  <Unlock className="w-3 h-3" aria-hidden="true" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Add Team Member Form */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded h-fit xl:sticky xl:top-0 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <UserPlus className="w-4 h-4 text-blue-400" aria-hidden="true" />
                <span>Invite Member &amp; Independent Agent</span>
              </div>
              {!canManageTeam && (
                <p className="text-[11px] text-amber-300 bg-amber-950/30 border border-amber-900/50 rounded p-2">
                  Switch active operator to an Owner or Lead to invite new team members.
                </p>
              )}
              <form onSubmit={handleAddMemberSubmit} className="space-y-2.5">
                <div>
                  <label htmlFor="tm-name" className="block text-[11px] text-slate-400 mb-1">
                    Teammate Name
                  </label>
                  <input
                    id="tm-name"
                    type="text"
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    placeholder="Jordan Vance"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <div>
                  <label htmlFor="tm-email" className="block text-[11px] text-slate-400 mb-1">
                    Email Address
                  </label>
                  <input
                    id="tm-email"
                    type="email"
                    value={memberEmail}
                    onChange={(e) => setMemberEmail(e.target.value)}
                    placeholder="jordan@chronostride.studio"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="tm-role" className="block text-[11px] text-slate-400 mb-1">
                      Role
                    </label>
                    <select
                      id="tm-role"
                      value={memberRole}
                      onChange={(e) => setMemberRole(e.target.value as TeamRole)}
                      className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    >
                      <option value="lead">Lead</option>
                      <option value="developer">Developer</option>
                      <option value="reviewer">Reviewer</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="tm-model" className="block text-[11px] text-slate-400 mb-1">
                      Gemini CLI Model
                    </label>
                    <select
                      id="tm-model"
                      value={memberAgentModel}
                      onChange={(e) => setMemberAgentModel(e.target.value)}
                      className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    >
                      <option value="gemini-3.8-flash">gemini-3.8-flash</option>
                      <option value="auto">auto (CLI default)</option>
                      <option value="gemini-helium">gemini-helium</option>
                      <option value="gemini-4-neon">gemini-4-neon</option>
                      <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="tm-specialty" className="block text-[11px] text-slate-400 mb-1">
                    Discipline / Specialty
                  </label>
                  <input
                    id="tm-specialty"
                    type="text"
                    value={memberSpecialty}
                    onChange={(e) => setMemberSpecialty(e.target.value)}
                    placeholder="AI / Combat Programming"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <div>
                  <label htmlFor="tm-agent" className="block text-[11px] text-slate-400 mb-1">
                    Independent Agent Label
                  </label>
                  <input
                    id="tm-agent"
                    type="text"
                    value={memberAgentName}
                    onChange={(e) => setMemberAgentName(e.target.value)}
                    placeholder="Jordan-Gemini-CLI"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                {memberError && <p className="text-[11px] text-red-400">{memberError}</p>}
                <button
                  type="submit"
                  disabled={!canManageTeam || busyAction === 'add-member'}
                  className="w-full py-2 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded transition-colors"
                >
                  Add Team Member
                </button>
              </form>
            </section>
          </div>
        )}

        {/* TAB 3: SHARED PROJECT KNOWLEDGE / INTELLIGENCE */}
        {activeTab === 'knowledge' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <section className="xl:col-span-2 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" aria-hidden="true" />
                  <input
                    type="text"
                    dir="auto"
                    value={knowledgeQuery}
                    onChange={(e) => setKnowledgeQuery(e.target.value)}
                    placeholder="Search shared architecture, gameplay rules, tags, files..."
                    aria-label="Search shared project knowledge"
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#141821] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <select
                  aria-label="Filter knowledge by category"
                  value={knowledgeCategoryFilter}
                  onChange={(e) => setKnowledgeCategoryFilter(e.target.value as 'all' | KnowledgeCategory)}
                  className="px-2.5 py-1.5 text-xs bg-[#141821] border border-[#252d3d] rounded text-slate-200"
                >
                  <option value="all">All Categories</option>
                  {KNOWLEDGE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <p className="text-[11px] text-slate-400">
                Pinned entries are automatically injected into every teammate&apos;s independent Gemini CLI context preamble so all agents follow shared architecture and engine rules.
              </p>

              <div className="space-y-3">
                {filteredKnowledge.length === 0 ? (
                  <p className="p-6 text-xs text-slate-500 text-center border border-[#252d3d] rounded bg-[#141821]">
                    No shared knowledge entries match your search.
                  </p>
                ) : (
                  filteredKnowledge.map((entry) => (
                    <article key={entry.id} className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-mono text-blue-400 uppercase">{entry.category.replace('_', ' ')}</span>
                            <span className="text-slate-500">·</span>
                            <span className="text-slate-400">{entry.authorName}</span>
                            {entry.pinned && (
                              <span className="font-mono text-emerald-400">· Pinned to Agent Context</span>
                            )}
                          </div>
                          <h4 dir="auto" className="mt-1 text-xs font-semibold text-slate-100 [unicode-bidi:plaintext]">
                            {entry.title}
                          </h4>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onTogglePinKnowledge(entry.id)}
                            aria-label={`${entry.pinned ? 'Unpin' : 'Pin'} "${entry.title}"`}
                            title={entry.pinned ? 'Unpin from Gemini CLI context' : 'Pin to Gemini CLI context'}
                            className={`p-1.5 rounded transition-colors ${
                              entry.pinned
                                ? 'text-emerald-400 bg-emerald-950/40'
                                : 'text-slate-400 hover:text-slate-100 hover:bg-[#1f293d]'
                            }`}
                          >
                            <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteKnowledge(entry.id)}
                            aria-label={`Delete "${entry.title}"`}
                            className="p-1.5 text-slate-500 hover:text-red-400 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <p dir="auto" className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap [unicode-bidi:plaintext]">
                        {entry.content}
                      </p>

                      {(entry.relatedFiles.length > 0 || entry.tags.length > 0) && (
                        <div className="pt-2 border-t border-[#1e2533] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex flex-wrap items-center gap-2">
                            {entry.relatedFiles.map((fp) => (
                              <button
                                key={fp}
                                type="button"
                                dir="ltr"
                                onClick={() => onOpenFile(fp)}
                                className="inline-flex items-center gap-1 font-mono text-blue-400 hover:text-blue-300 [unicode-bidi:isolate]"
                              >
                                <FileCode2 className="w-3 h-3" aria-hidden="true" />
                                {fp}
                              </button>
                            ))}
                          </div>
                          {entry.tags.length > 0 && (
                            <span className="font-mono text-slate-500">
                              {entry.tags.map((t) => `#${t}`).join(' ')}
                            </span>
                          )}
                        </div>
                      )}
                    </article>
                  ))
                )}
              </div>
            </section>

            {/* Publish Knowledge Form */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded h-fit xl:sticky xl:top-0 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <BookOpen className="w-4 h-4 text-blue-400" aria-hidden="true" />
                <span>Publish Shared Project Intelligence</span>
              </div>
              <form onSubmit={handleCreateKnowledgeSubmit} className="space-y-2.5">
                <div>
                  <label htmlFor="know-title" className="block text-[11px] text-slate-400 mb-1">
                    Title
                  </label>
                  <input
                    id="know-title"
                    type="text"
                    dir="auto"
                    value={knowTitle}
                    onChange={(e) => setKnowTitle(e.target.value)}
                    placeholder="e.g. FixedUpdate physics contract for CharacterMotor"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500 [unicode-bidi:plaintext]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="know-cat" className="block text-[11px] text-slate-400 mb-1">
                      Category
                    </label>
                    <select
                      id="know-cat"
                      value={knowCategory}
                      onChange={(e) => setKnowCategory(e.target.value as KnowledgeCategory)}
                      className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    >
                      {KNOWLEDGE_CATEGORIES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="know-origin" className="block text-[11px] text-slate-400 mb-1">
                      Source
                    </label>
                    <select
                      id="know-origin"
                      value={knowOrigin}
                      onChange={(e) => setKnowOrigin(e.target.value as 'human' | 'agent')}
                      className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    >
                      <option value="human">Developer Note</option>
                      <option value="agent">Gemini CLI Finding</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="know-content" className="block text-[11px] text-slate-400 mb-1">
                    Decision / Rule / Context Details
                  </label>
                  <textarea
                    id="know-content"
                    rows={4}
                    dir="auto"
                    value={knowContent}
                    onChange={(e) => setKnowContent(e.target.value)}
                    placeholder="Document architecture constraints, Unity prefab conventions, or verified agent findings..."
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500 resize-none [unicode-bidi:plaintext]"
                  />
                </div>
                <div>
                  <label htmlFor="know-file" className="block text-[11px] text-slate-400 mb-1">
                    Linked Project File (optional)
                  </label>
                  <select
                    id="know-file"
                    value={knowFile}
                    onChange={(e) => setKnowFile(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                  >
                    <option value="">None</option>
                    {availableFilePaths.map((fp) => (
                      <option key={fp} value={fp}>
                        {fp}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="know-tags" className="block text-[11px] text-slate-400 mb-1">
                    Tags (comma separated)
                  </label>
                  <input
                    id="know-tags"
                    type="text"
                    value={knowTags}
                    onChange={(e) => setKnowTags(e.target.value)}
                    placeholder="unity, movement, physics"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={knowPinned}
                    onChange={(e) => setKnowPinned(e.target.checked)}
                    className="rounded border-[#252d3d] bg-[#0e1116]"
                  />
                  <span>Pin to every teammate&apos;s Gemini CLI prompt context</span>
                </label>
                {knowError && <p className="text-[11px] text-red-400">{knowError}</p>}
                <button
                  type="submit"
                  disabled={busyAction === 'add-knowledge'}
                  className="w-full py-2 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded transition-colors"
                >
                  Publish Shared Knowledge
                </button>
              </form>
            </section>
          </div>
        )}

        {/* TAB 4: CENTRALIZED HOSTING & SYNCHRONIZATION */}
        {activeTab === 'sync' && (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Centralized Project Hosting Config */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Server className="w-4 h-4 text-blue-400" aria-hidden="true" />
                <span>Centralized Project Hosting &amp; Sync Policy</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Configure the shared Git origin and Team Sync Hub endpoint used by all connected desktop workspaces. Local approval gates and pre-change snapshots remain enforced on every developer&apos;s machine.
              </p>

              <form onSubmit={handleSaveHosting} className="space-y-2.5">
                <div>
                  <label htmlFor="host-repo" className="block text-[11px] text-slate-400 mb-1">
                    Centralized Git Repository URL (origin)
                  </label>
                  <input
                    id="host-repo"
                    type="text"
                    value={hostedRepoUrl}
                    onChange={(e) => setHostedRepoUrl(e.target.value)}
                    placeholder="https://github.com/studio/chronostride-unity.git"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="host-branch" className="block text-[11px] text-slate-400 mb-1">
                      Integration Branch
                    </label>
                    <input
                      id="host-branch"
                      type="text"
                      value={defaultBranch}
                      onChange={(e) => setDefaultBranch(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="host-hub" className="block text-[11px] text-slate-400 mb-1">
                      Team Sync Hub Endpoint
                    </label>
                    <input
                      id="host-hub"
                      type="text"
                      value={syncHubUrl}
                      onChange={(e) => setSyncHubUrl(e.target.value)}
                      placeholder="http://localhost:3000/api/team"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSyncEnabled}
                    onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                  />
                  <span>Auto-sync team knowledge, claims, and activity via live stream</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requireLockForSceneAssets}
                    onChange={(e) => setRequireLockForSceneAssets(e.target.checked)}
                  />
                  <span>Flag high-risk warnings for overlapping Unity scenes (.unity) &amp; prefabs (.prefab)</span>
                </label>
                {hostingError && <p className="text-[11px] text-red-400">{hostingError}</p>}
                <button
                  type="submit"
                  disabled={!canManageTeam || busyAction === 'save-hosting'}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded transition-colors"
                >
                  Save Hosting Configuration
                </button>
              </form>
            </section>

            {/* Live Sync Actions & Conflict Detector */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Cloud className="w-4 h-4 text-blue-400" aria-hidden="true" />
                <span>Synchronization Controls &amp; Overlap Detector</span>
              </div>

              <div>
                <label htmlFor="sync-note" className="block text-[11px] text-slate-400 mb-1">
                  Optional Sync Checkpoint Note
                </label>
                <input
                  id="sync-note"
                  type="text"
                  value={syncNote}
                  onChange={(e) => setSyncNote(e.target.value)}
                  placeholder="e.g. Verified momentum ScriptableObject contract before merge"
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTriggerSync('bidirectional')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Sync Workspace Now
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTriggerSync('push')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1f293d] hover:bg-[#2a3854] disabled:opacity-50 rounded"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  Publish Agent Context
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTriggerSync('conflict_check')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 border border-amber-800/60 hover:bg-amber-950/40 disabled:opacity-50 rounded"
                >
                  <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                  Scan Overlaps
                </button>
              </div>

              <div className="pt-2 border-t border-[#1e2533] space-y-2">
                <span className="block text-[11px] font-semibold text-slate-300">
                  Detected File &amp; Scene Overlaps ({snapshot.conflicts.length})
                </span>
                {snapshot.conflicts.length === 0 ? (
                  <p className="flex items-center gap-1.5 text-xs text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    All active teammate claims and pending proposals are conflict-free.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {snapshot.conflicts.map((c) => (
                      <div key={c.relativePath} className="p-2.5 bg-amber-950/30 border border-amber-800/60 rounded text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenFile(c.relativePath)}
                            className="font-mono text-amber-200 hover:underline truncate"
                          >
                            {c.relativePath}
                          </button>
                          <span className="font-mono text-[10px] uppercase text-amber-300 shrink-0">{c.riskLevel}</span>
                        </div>
                        <p className="text-[11px] text-slate-300">{c.reason}</p>
                        <p className="text-[11px] text-slate-400">Involved: {c.involvedMembers.join(' · ')}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Sync Event History Table */}
            <section className="xl:col-span-2 space-y-2">
              <h3 className="text-xs font-semibold text-slate-200">
                Synchronization History ({snapshot.syncEvents.length})
              </h3>
              <div className="border border-[#252d3d] rounded bg-[#141821] overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#11151d] text-[11px] text-slate-400 border-b border-[#252d3d]">
                    <tr>
                      <th className="py-2 px-2.5 font-medium">Time</th>
                      <th className="py-2 px-2.5 font-medium">Member</th>
                      <th className="py-2 px-2.5 font-medium">Mode</th>
                      <th className="py-2 px-2.5 font-medium">Branch</th>
                      <th className="py-2 px-2.5 font-medium">Summary</th>
                      <th className="py-2 px-2.5 font-medium text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1e2533]">
                    {snapshot.syncEvents.map((ev) => (
                      <tr key={ev.id} className="hover:bg-[#191f2b]">
                        <td className="py-2 px-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                          {new Date(ev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </td>
                        <td className="py-2 px-2.5 text-slate-200 whitespace-nowrap">{ev.memberName}</td>
                        <td className="py-2 px-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">{ev.direction}</td>
                        <td className="py-2 px-2.5 font-mono text-[11px] text-slate-300 max-w-[140px] truncate" title={ev.branchName}>
                          {ev.branchName}
                        </td>
                        <td className="py-2 px-2.5 text-slate-300">{ev.summary}</td>
                        <td
                          className={`py-2 px-2.5 text-right font-mono text-[11px] capitalize whitespace-nowrap ${
                            ev.status === 'synced'
                              ? 'text-emerald-400'
                              : ev.status === 'conflict' || ev.status === 'error'
                                ? 'text-amber-400'
                                : 'text-blue-400'
                          }`}
                        >
                          {ev.status}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 5: UNIFIED SHARED PROJECT MIND (PART E) */}
        {activeTab === 'shared-mind' && (
          <SharedProjectMindPanel
            projectId={projectId}
            teamId={team.id}
            activeMemberId={activeMember.id}
            activeMemberRole={activeMember.role}
            availableFilePaths={availableFilePaths}
            onOpenFile={onOpenFile}
          />
        )}
      </div>
    </div>
  );
}
