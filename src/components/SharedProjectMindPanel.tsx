import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Clock,
  GitMerge,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  SHARED_MIND_CATEGORIES,
  type SharedMindCategory,
  type SharedMindRetrievedContext,
  type SharedMindWorkspaceSnapshot,
} from '../../shared/identityAndMindTypes';
import { authFetch, logOut, signInWithGoogle, subscribeToAuthChanges } from '../lib/firebase.ts';
import { getWorkspaceClient } from '../services/workspaceClient';
import { deriveSharedMindPermissions } from '../utils/sharedMindPermissions';

interface SharedProjectMindPanelProps {
  projectId: string;
  teamId: string;
  activeMemberId: string;
  activeMemberRole: string;
  availableFilePaths: string[];
  onOpenFile?: (relativePath: string) => void;
}

const CATEGORY_LABELS: Record<SharedMindCategory, string> = {
  project_identity_goals: 'Project Identity & Goals',
  architecture_decisions: 'Architecture & Systems',
  game_design_mechanics: 'Game Design & Mechanics',
  art_direction_assets: 'Art Direction & Assets',
  animation_rigging: 'Animation & Rigging',
  unity_engine_config: 'Unity & Engine Config',
  files_module_relationships: 'Files & Module Map',
  development_standards: 'Dev Standards & Rules',
  active_tasks_ownership: 'Active Tasks & Owners',
  current_project_state: 'Current Project State',
  known_bugs_limitations: 'Known Bugs & Limits',
  build_test_history: 'Build & Test History',
  approval_recovery_history: 'Approvals & Recovery',
  decisions_rationale: 'Decisions & Rationale',
  team_knowledge_handoffs: 'Team Handoffs',
};

export function SharedProjectMindPanel({
  projectId,
  teamId,
  activeMemberId,
  activeMemberRole,
  availableFilePaths,
  onOpenFile,
}: SharedProjectMindPanelProps) {
  const [mindSnapshot, setMindSnapshot] = useState<SharedMindWorkspaceSnapshot | null>(null);
  const [signedInUser, setSignedInUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const canonicalSeqRef = useRef(0);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SharedMindCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'proposed' | 'stale'>('all');

  // Propose / Publish Entry Form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCategory, setNewCategory] = useState<SharedMindCategory>('architecture_decisions');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newSourceFile, setNewSourceFile] = useState('');
  const [newActorType, setNewActorType] = useState<'human' | 'agent'>('human');
  const [publishAsCanonical, setPublishAsCanonical] = useState(true);

  // EOD Handoff Form
  const [showEodForm, setShowEodForm] = useState(false);
  const [eodSummary, setEodSummary] = useState('');
  const [eodCompleted, setEodCompleted] = useState('');
  const [eodBlockers, setEodBlockers] = useState('');
  const [eodNextSteps, setEodNextSteps] = useState('');

  // Context Retrieval Preview
  const [retrievalQuery, setRetrievalQuery] = useState('');
  const [retrievedContext, setRetrievedContext] = useState<SharedMindRetrievedContext | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const client = getWorkspaceClient();
      const snap = await client.getSharedMindWorkspace(projectId);
      setMindSnapshot(snap);
      canonicalSeqRef.current = snap.canonicalSeq;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Shared Project Mind.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    const unsubscribe = subscribeToAuthChanges((user) => {
      setSignedInUser(user);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!authReady) return;
    void loadSnapshot();
  }, [authReady, signedInUser?.uid, loadSnapshot]);

  // Subscribe to shared-mind-update events forwarded from the single persistent App-level SSE stream
  useEffect(() => {
    const onSharedMindUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (!detail?.projectId || detail.projectId === projectId) {
        void loadSnapshot();
      }
    };
    window.addEventListener('gamedev:shared-mind-update', onSharedMindUpdate);
    return () => {
      window.removeEventListener('gamedev:shared-mind-update', onSharedMindUpdate);
    };
  }, [projectId, loadSnapshot]);

  // Cross-instance incremental delta check when signed in and tab is visible
  useEffect(() => {
    if (!authReady || !signedInUser) return;
    const interval = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await authFetch('/api/team/shared-mind/sync/delta', {
          method: 'POST',
          body: JSON.stringify({ projectId, sinceSeq: canonicalSeqRef.current }),
        });
        if (!res.ok) return;
        const delta = (await res.json()) as { canonicalSeq?: number; events?: unknown[] };
        if (typeof delta.canonicalSeq === 'number' && delta.canonicalSeq > canonicalSeqRef.current) {
          void loadSnapshot();
        }
      } catch {
        // Ignore transient offline check; manual Refresh remains available
      }
    }, 15000);
    return () => window.clearInterval(interval);
  }, [authReady, signedInUser, projectId, loadSnapshot]);

  const handleSignIn = async () => {
    setError(null);
    setStatusMessage(null);
    setBusyAction('signin');
    try {
      const cred = await signInWithGoogle();
      setStatusMessage(`Signed in as ${cred.user.displayName || cred.user.email || 'team member'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in was canceled or could not complete.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignOut = async () => {
    setError(null);
    setStatusMessage(null);
    setBusyAction('signout');
    try {
      await authFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
      await logOut();
      setStatusMessage('Signed out of your individual account.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sign out cleanly.');
    } finally {
      setBusyAction(null);
    }
  };

  const filteredEntries = useMemo(() => {
    if (!mindSnapshot) return [];
    const q = searchQuery.trim().toLowerCase();
    return mindSnapshot.entries.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (statusFilter === 'verified' && entry.verificationStatus !== 'verified') return false;
      if (statusFilter === 'proposed' && entry.verificationStatus !== 'proposed') return false;
      if (statusFilter === 'stale' && !entry.staleFlag) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.content.toLowerCase().includes(q) ||
        entry.authorName.toLowerCase().includes(q) ||
        entry.sourceRefs.some((r) => r.ref.toLowerCase().includes(q))
      );
    });
  }, [mindSnapshot, searchQuery, categoryFilter, statusFilter]);

  const openConflicts = useMemo(
    () => (mindSnapshot?.conflicts ?? []).filter((c) => c.status === 'open'),
    [mindSnapshot],
  );

  const permissions = useMemo(
    () =>
      deriveSharedMindPermissions({
        mindSnapshot,
        hasSignedInClientUser: Boolean(signedInUser),
        previewMemberRole: activeMemberRole,
      }),
    [mindSnapshot, signedInUser, activeMemberRole],
  );
  const { canPropose, canVerifyCanonical, requiresSignInForWrites, effectiveRole } = permissions;

  useEffect(() => {
    if (!canPropose) {
      setShowAddForm(false);
      setShowEodForm(false);
    }
  }, [canPropose]);

  const handleProposeEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    if (!canPropose) {
      setError('Sign in with your individual team account before publishing or proposing Shared Project Mind entries.');
      return;
    }
    if (newTitle.trim().length < 2 || newContent.trim().length < 4) {
      setError('Enter a clear title (2+ chars) and project intelligence content (4+ chars).');
      return;
    }
    setBusyAction('propose');
    try {
      const client = getWorkspaceClient();
      const res = await client.proposeSharedMindEntry({
        projectId,
        teamId,
        category: newCategory,
        title: newTitle.trim(),
        content: newContent.trim(),
        sourceRefs: newSourceFile ? [{ kind: 'file', ref: newSourceFile }] : [],
        publishAsCanonical: newActorType === 'human' && publishAsCanonical && canVerifyCanonical,
        actorMemberId: activeMemberId,
        actorType: newActorType,
      });
      setMindSnapshot(res.workspace);
      setNewTitle('');
      setNewContent('');
      setNewSourceFile('');
      setShowAddForm(false);
      setStatusMessage(
        res.entry.verificationStatus === 'verified'
          ? `Published verified Shared Project Mind entry "${res.entry.title}" (v${res.entry.version}).`
          : `Submitted proposal "${res.entry.title}" awaiting human verification.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit Shared Project Mind entry.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyEntry = async (entryId: string, decision: 'verify' | 'reject') => {
    setError(null);
    setStatusMessage(null);
    setBusyAction(`verify-${entryId}`);
    try {
      const client = getWorkspaceClient();
      const res = await client.verifySharedMindEntry({
        projectId,
        entryId,
        decision,
        actorMemberId: activeMemberId,
      });
      setMindSnapshot(res.workspace);
      setStatusMessage(
        decision === 'verify'
          ? `Verified "${res.entry.title}" as canonical Shared Project Mind knowledge.`
          : `Rejected proposed entry "${res.entry.title}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update entry verification status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveConflict = async (
    conflictId: string,
    resolution: 'keep_server' | 'accept_incoming' | 'merged',
  ) => {
    setError(null);
    setStatusMessage(null);
    setBusyAction(`conflict-${conflictId}`);
    try {
      const client = getWorkspaceClient();
      const res = await client.resolveSharedMindConflict({
        projectId,
        conflictId,
        resolution,
        actorMemberId: activeMemberId,
      });
      setMindSnapshot(res.workspace);
      setStatusMessage(`Resolved conflict (${resolution.replace(/_/g, ' ')}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve conflict.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunEodSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    if (!canPropose) {
      setError('Sign in with your individual team account before creating an End-of-Day handoff checkpoint.');
      return;
    }
    if (eodSummary.trim().length < 4) {
      setError('Provide a concise End-of-Day handoff summary (4+ chars).');
      return;
    }
    setBusyAction('eod-sync');
    try {
      const splitLines = (raw: string) =>
        raw
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      const client = getWorkspaceClient();
      const res = await client.runSharedMindEodSync({
        projectId,
        teamId,
        summary: eodSummary.trim(),
        completedWork: splitLines(eodCompleted),
        blockers: splitLines(eodBlockers),
        recommendedNextSteps: splitLines(eodNextSteps),
        checkpointType: 'eod_handoff',
        actorMemberId: activeMemberId,
      });
      setMindSnapshot(res.workspace);
      setEodSummary('');
      setEodCompleted('');
      setEodBlockers('');
      setEodNextSteps('');
      setShowEodForm(false);
      setStatusMessage(`Saved End-of-Day Handoff Checkpoint at seq #${res.checkpoint.canonicalSeq}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create End-of-Day handoff checkpoint.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePreviewRetrieval = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusyAction('retrieve');
    try {
      const client = getWorkspaceClient();
      const ctx = await client.retrieveSharedMindContext({
        projectId,
        query: retrievalQuery.trim() || undefined,
        tokenBudget: 1600,
        includeProposed: true,
        actorMemberId: activeMemberId,
      });
      setRetrievedContext(ctx);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to retrieve Shared Project Mind context.');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !mindSnapshot) {
    return (
      <div className="p-4 text-xs text-slate-400">Loading Unified Shared Project Mind...</div>
    );
  }

  const authStatus = mindSnapshot?.authStatus;
  const verifiedCount = (mindSnapshot?.entries ?? []).filter((e) => e.verificationStatus === 'verified').length;
  const proposedCount = (mindSnapshot?.entries ?? []).filter((e) => e.verificationStatus === 'proposed').length;
  const staleCount = (mindSnapshot?.entries ?? []).filter((e) => e.staleFlag).length;

  return (
    <div className="space-y-4">
      {/* Individual Account & Shared Project Mind Access Banner */}
      {authStatus && (
        <section
          className={`p-3.5 rounded border ${
            signedInUser
              ? 'bg-[#11191d] border-emerald-800/60'
              : authStatus.configured
                ? 'bg-[#141821] border-blue-800/50'
                : 'bg-[#1a1510] border-amber-700/60'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              {signedInUser ? (
                <UserCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              ) : authStatus.configured ? (
                <Lock className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-semibold text-slate-100">
                    {signedInUser
                      ? `Signed in as ${signedInUser.displayName || signedInUser.email}`
                      : authStatus.configured
                        ? 'Sign in with Your Individual Team Account'
                        : 'Individual Team Authentication Required'}
                  </h3>
                  {signedInUser?.email && (
                    <span className="font-mono text-[11px] text-emerald-400">
                      {signedInUser.email}
                    </span>
                  )}
                  {signedInUser && effectiveRole && (
                    <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-700/60 text-emerald-300">
                      {effectiveRole}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-300 mt-1">
                  {signedInUser
                    ? 'Your Personal AI Agent is connected to Shared Project Mind with individual attribution, private conversation isolation, and team-wide synchronization.'
                    : authStatus.configured
                      ? 'Each team member signs in with their own Google account to register their Personal AI Agent, publish or verify Shared Project Mind knowledge, and create End-of-Day handoffs.'
                      : 'Sign in with an individual team account to publish, verify, or sync Shared Project Mind updates.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {authStatus.configured && !signedInUser && (
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
                >
                  <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                  Sign in with Google
                </button>
              )}
              {signedInUser && (
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-[#141821] border border-[#252d3d] hover:border-slate-500 disabled:opacity-50 rounded"
                >
                  <LogOut className="w-3 h-3" aria-hidden="true" />
                  Sign Out
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadSnapshot()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-[#141821] border border-[#252d3d] hover:border-slate-500 rounded"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh Mind
              </button>
            </div>
          </div>
        </section>
      )}

      {error && (
        <div
          role="alert"
          className="p-2.5 rounded bg-red-950/50 border border-red-800/70 text-xs text-red-300 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      {statusMessage && (
        <div
          role="status"
          className="p-2.5 rounded bg-emerald-950/40 border border-emerald-800/60 text-xs text-emerald-300 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Compact Metric Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
          <span className="text-[11px] text-slate-400">Canonical Sequence</span>
          <p className="mt-1 text-base font-semibold font-mono text-slate-100 tabular-nums">
            #{mindSnapshot?.canonicalSeq ?? 0}
          </p>
          <span className="text-[11px] text-slate-500">Ordered durable event log</span>
        </div>
        <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
          <span className="text-[11px] text-slate-400">Verified Knowledge</span>
          <p className="mt-1 text-base font-semibold font-mono text-emerald-400 tabular-nums">{verifiedCount}</p>
          <span className="text-[11px] text-slate-500">Facts &amp; approved decisions</span>
        </div>
        <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
          <span className="text-[11px] text-slate-400">Pending Proposals</span>
          <p className="mt-1 text-base font-semibold font-mono text-blue-400 tabular-nums">{proposedCount}</p>
          <span className="text-[11px] text-slate-500">Awaiting human review</span>
        </div>
        <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
          <span className="text-[11px] text-slate-400">Open Conflicts</span>
          <p
            className={`mt-1 text-base font-semibold font-mono tabular-nums ${
              openConflicts.length > 0 ? 'text-amber-400' : 'text-slate-100'
            }`}
          >
            {openConflicts.length}
          </p>
          <span className="text-[11px] text-slate-500">Version-checked (no silent overwrite)</span>
        </div>
        <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
          <span className="text-[11px] text-slate-400">Stale Entries</span>
          <p
            className={`mt-1 text-base font-semibold font-mono tabular-nums ${
              staleCount > 0 ? 'text-amber-400' : 'text-slate-100'
            }`}
          >
            {staleCount}
          </p>
          <span className="text-[11px] text-slate-500">Checked against file hashes</span>
        </div>
      </div>

      {/* Connected Personal Agents & Sync Status */}
      <section className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-blue-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-100">Connected Personal AI Agents &amp; Sync Cursors</h3>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            Informational Only · Never Grants Execution/Approval Authority
          </span>
        </div>
        {(mindSnapshot?.connectedAgents ?? []).length === 0 ? (
          <p className="text-[11px] text-slate-400">
            No authenticated individual Personal AI Agents are registered for this project yet. Once team members sign in with Google and join this project, each member&apos;s Personal AI Agent and durable sync cursor appears here.
          </p>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
          {(mindSnapshot?.connectedAgents ?? []).map((agent) => (
            <div
              key={agent.agentId}
              className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-200 truncate">{agent.agentName}</p>
                <p className="text-[11px] text-slate-400 truncate">
                  {agent.memberName} · <span className="capitalize">{agent.role}</span>
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="font-mono text-[11px] text-slate-300 tabular-nums">seq #{agent.lastAckedSeq}</p>
                <p
                  className={`font-mono text-[10px] ${
                    agent.behindBy > 0 ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {agent.behindBy > 0 ? `${agent.behindBy} behind` : 'up to date'}
                </p>
              </div>
            </div>
          ))}
        </div>
        )}
      </section>

      {/* Open Version-Aware Conflicts */}
      {openConflicts.length > 0 && (
        <section className="p-3.5 bg-[#1a1510] border border-amber-700/70 rounded space-y-2.5">
          <div className="flex items-center gap-2">
            <GitMerge className="w-4 h-4 text-amber-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-amber-200">
              Open Knowledge Conflicts ({openConflicts.length}) — Explicit Human Resolution Required
            </h3>
          </div>
          <div className="space-y-2">
            {openConflicts.map((conflict) => (
              <div key={conflict.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-slate-200">{conflict.incomingTitle}</span>
                  <span className="font-mono text-amber-400">
                    base v{conflict.baseVersion} vs server v{conflict.serverVersion} · by {conflict.submittedByName}
                  </span>
                </div>
                <p className="text-xs text-slate-300 whitespace-pre-wrap">{conflict.incomingContent}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!canVerifyCanonical || busyAction !== null}
                    onClick={() => void handleResolveConflict(conflict.id, 'keep_server')}
                    className="px-2.5 py-1 text-[11px] text-slate-200 bg-[#141821] border border-[#252d3d] hover:border-slate-500 disabled:opacity-50 rounded"
                  >
                    Keep Server Version
                  </button>
                  <button
                    type="button"
                    disabled={!canVerifyCanonical || busyAction !== null}
                    onClick={() => void handleResolveConflict(conflict.id, 'accept_incoming')}
                    className="px-2.5 py-1 text-[11px] text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
                  >
                    Accept Incoming
                  </button>
                  <button
                    type="button"
                    disabled={!canVerifyCanonical || busyAction !== null}
                    onClick={() => void handleResolveConflict(conflict.id, 'merged')}
                    className="px-2.5 py-1 text-[11px] text-emerald-200 bg-emerald-900/50 border border-emerald-700/60 hover:bg-emerald-900 disabled:opacity-50 rounded"
                  >
                    Merge Both
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Action Bar: Add Shared Memory Entry & Run End-of-Day Sync */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Shared Project Mind..."
              aria-label="Search Shared Project Mind"
              className="pl-8 pr-2.5 py-1.5 text-xs bg-[#141821] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500 w-56"
            />
          </div>
          <select
            aria-label="Filter Shared Project Mind category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | SharedMindCategory)}
            className="px-2.5 py-1.5 text-xs bg-[#141821] border border-[#252d3d] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All 15 Categories</option>
            {SHARED_MIND_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter Shared Project Mind verification status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'verified' | 'proposed' | 'stale')}
            className="px-2.5 py-1.5 text-xs bg-[#141821] border border-[#252d3d] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="verified">Verified Only</option>
            <option value="proposed">Pending Proposals</option>
            <option value="stale">Stale Flagged</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {requiresSignInForWrites && (
            <span className="text-[11px] text-slate-400 inline-flex items-center gap-1.5 mr-1">
              <Lock className="w-3 h-3 text-blue-400 shrink-0" aria-hidden="true" />
              Sign in with Google to publish or sync
            </span>
          )}
          <button
            type="button"
            disabled={!canPropose}
            title={
              requiresSignInForWrites
                ? 'Sign in with Google above to publish or propose Shared Project Mind knowledge.'
                : undefined
            }
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add / Propose Knowledge
          </button>
          <button
            type="button"
            disabled={!canPropose}
            title={
              requiresSignInForWrites
                ? 'Sign in with Google above to create an End-of-Day handoff checkpoint.'
                : undefined
            }
            onClick={() => setShowEodForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-100 bg-[#1f293d] hover:bg-[#27344d] border border-[#32425e] disabled:opacity-50 disabled:cursor-not-allowed rounded"
          >
            <Clock className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
            End-of-Day Handoff Sync
          </button>
        </div>
      </div>

      {/* Add / Propose Knowledge Form */}
      {showAddForm && (
        <form onSubmit={handleProposeEntry} className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-100">Publish or Propose Shared Project Intelligence</h4>
            <button type="button" onClick={() => setShowAddForm(false)} className="text-[11px] text-slate-400 hover:text-slate-200">
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as SharedMindCategory)}
              aria-label="Knowledge category"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-200"
            >
              {SHARED_MIND_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
            <select
              value={newActorType}
              onChange={(e) => setNewActorType(e.target.value as 'human' | 'agent')}
              aria-label="Author source type"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-200"
            >
              <option value="human">Human Teammate Entry</option>
              <option value="agent">Personal AI Agent Proposal (Requires Verification)</option>
            </select>
            <select
              value={newSourceFile}
              onChange={(e) => setNewSourceFile(e.target.value)}
              aria-label="Source file provenance"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-200"
            >
              <option value="">Source file ref (optional)</option>
              {availableFilePaths.slice(0, 60).map((fp) => (
                <option key={fp} value={fp}>
                  {fp}
                </option>
              ))}
            </select>
          </div>
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Concise title (e.g., CharacterMotor counter-steer invariant)"
            aria-label="Shared mind entry title"
            className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
          />
          <textarea
            rows={3}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="Describe the canonical decision, system contract, or handoff context. Never paste credentials, tokens, or private transcripts."
            aria-label="Shared mind entry content"
            className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={publishAsCanonical && newActorType === 'human' && canVerifyCanonical}
                disabled={newActorType === 'agent' || !canVerifyCanonical}
                onChange={(e) => setPublishAsCanonical(e.target.checked)}
                className="rounded border-[#252d3d]"
              />
              Publish directly as verified human decision (Owner / Lead / Developer only)
            </label>
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
            >
              {newActorType === 'agent' || !publishAsCanonical || !canVerifyCanonical
                ? 'Submit Proposal'
                : 'Publish Canonical Entry'}
            </button>
          </div>
        </form>
      )}

      {/* End-of-Day Handoff Form */}
      {showEodForm && (
        <form onSubmit={handleRunEodSync} className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-100">Create End-of-Day Sync &amp; Team Handoff Checkpoint</h4>
            <button type="button" onClick={() => setShowEodForm(false)} className="text-[11px] text-slate-400 hover:text-slate-200">
              Cancel
            </button>
          </div>
          <input
            type="text"
            value={eodSummary}
            onChange={(e) => setEodSummary(e.target.value)}
            placeholder="Overall handoff summary for tomorrow's session and teammates' agents"
            aria-label="End of day summary"
            className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
          />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <textarea
              rows={3}
              value={eodCompleted}
              onChange={(e) => setEodCompleted(e.target.value)}
              placeholder="Completed work (one per line)"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
            />
            <textarea
              rows={3}
              value={eodBlockers}
              onChange={(e) => setEodBlockers(e.target.value)}
              placeholder="Blockers / open questions (one per line)"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
            />
            <textarea
              rows={3}
              value={eodNextSteps}
              onChange={(e) => setEodNextSteps(e.target.value)}
              placeholder="Recommended next steps (one per line)"
              className="px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            disabled={busyAction !== null}
            className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
          >
            Save Recoverable Handoff Checkpoint
          </button>
        </form>
      )}

      {/* Canonical Entries & Proposals List */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-blue-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-100">
              Shared Project Mind Entries ({filteredEntries.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">
            Strict Private vs Shared boundary: personal chats and secrets are excluded
          </span>
        </div>

        {filteredEntries.length === 0 ? (
          <div className="p-4 bg-[#141821] border border-[#252d3d] rounded text-xs text-slate-400">
            {requiresSignInForWrites ? (
              <>
                No Shared Project Mind entries match your current filter. Click{' '}
                <strong className="text-slate-200">Sign in with Google</strong> above to record your first canonical decision or agent proposal.
              </>
            ) : (
              <>
                No Shared Project Mind entries match your current filter. Click{' '}
                <strong className="text-slate-200">Add / Propose Knowledge</strong> to record your first canonical decision or agent proposal.
              </>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredEntries.map((entry) => (
              <article
                key={entry.entryId}
                className="p-3 bg-[#141821] border border-[#252d3d] rounded space-y-1.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-100">{entry.title}</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        [{CATEGORY_LABELS[entry.category]}] · v{entry.version}
                      </span>
                      <span
                        className={`font-mono text-[11px] ${
                          entry.verificationStatus === 'verified'
                            ? 'text-emerald-400'
                            : entry.verificationStatus === 'proposed'
                              ? 'text-blue-400'
                              : 'text-red-400'
                        }`}
                      >
                        {entry.verificationStatus} ({entry.knowledgeKind.replace(/_/g, ' ')})
                      </span>
                      {entry.staleFlag && (
                        <span className="font-mono text-[11px] text-amber-400">STALE</span>
                      )}
                    </div>
                  </div>

                  {entry.verificationStatus === 'proposed' && canVerifyCanonical && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleVerifyEntry(entry.entryId, 'verify')}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-emerald-300 bg-emerald-950/60 border border-emerald-700/60 hover:bg-emerald-900 rounded"
                      >
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        Verify
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleVerifyEntry(entry.entryId, 'reject')}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-red-300 bg-red-950/60 border border-red-800/60 hover:bg-red-900 rounded"
                      >
                        <XCircle className="w-3 h-3" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-xs text-slate-300 whitespace-pre-wrap">{entry.content}</p>

                {entry.staleFlag && entry.staleReason && (
                  <p className="text-[11px] text-amber-400">Stale warning: {entry.staleReason}</p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                  <span>
                    Author: <span className="text-slate-300">{entry.authorName}</span> ({entry.authorType})
                    {entry.verifiedByName ? ` · Verified by ${entry.verifiedByName}` : ''}
                  </span>
                  {entry.sourceRefs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 font-mono">
                      {entry.sourceRefs.map((ref, idx) =>
                        ref.kind === 'file' && onOpenFile ? (
                          <button
                            key={`${ref.ref}-${idx}`}
                            type="button"
                            onClick={() => onOpenFile(ref.ref)}
                            className="text-blue-400 hover:underline"
                          >
                            {ref.ref}
                          </button>
                        ) : (
                          <span key={`${ref.ref}-${idx}`} className="text-slate-400">
                            {ref.kind}:{ref.ref}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Bottom Grid: Source-of-Truth Hierarchy + Handoff Checkpoints + Context Retrieval */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2.5">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-blue-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-100">
              End-of-Day Handoff &amp; Recovery Checkpoints ({mindSnapshot?.checkpoints.length ?? 0})
            </h3>
          </div>
          {(mindSnapshot?.checkpoints ?? []).length === 0 ? (
            <p className="text-xs text-slate-400">
              No handoff checkpoints saved yet. Run an End-of-Day Handoff Sync to capture state for next-day resumption.
            </p>
          ) : (
            <div className="space-y-2">
              {(mindSnapshot?.checkpoints ?? []).slice(0, 5).map((cp) => (
                <div key={cp.id} className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-blue-400">seq #{cp.canonicalSeq} · {cp.checkpointType}</span>
                    <span className="text-slate-500">{new Date(cp.createdAt).toLocaleString()}</span>
                  </div>
                  <p className="text-xs text-slate-200">{cp.summary}</p>
                  <p className="text-[11px] text-slate-500">
                    By {cp.createdByName} · {cp.completedWork.length} completed · {cp.blockers.length} blockers
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="p-3.5 bg-[#141821] border border-[#252d3d] rounded space-y-2.5">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-slate-100">
              Agent Context Retrieval &amp; Source-of-Truth Hierarchy
            </h3>
          </div>
          <ol className="space-y-1 text-[11px] text-slate-400">
            {(mindSnapshot?.sourceOfTruthHierarchy ?? []).map((item) => (
              <li key={item} className="font-mono text-[11px] text-slate-300">
                {item}
              </li>
            ))}
          </ol>
          <form onSubmit={handlePreviewRetrieval} className="flex items-center gap-2 pt-1">
            <input
              type="text"
              value={retrievalQuery}
              onChange={(e) => setRetrievalQuery(e.target.value)}
              placeholder="Query relevant context (e.g. CharacterMotor, Unity build)"
              className="flex-1 px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded shrink-0"
            >
              Preview Context
            </button>
          </form>
          {retrievedContext && (
            <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>
                  {retrievedContext.selectedEntries.length} entries · ~{retrievedContext.estimatedTokens} /{' '}
                  {retrievedContext.tokenBudget} tokens
                </span>
                <span className="text-emerald-400">READ-ONLY CONTEXT</span>
              </div>
              <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-40 overflow-y-auto">
                {retrievedContext.summaryText}
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
