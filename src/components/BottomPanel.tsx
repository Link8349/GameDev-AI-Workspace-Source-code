import { useState } from 'react';
import { ChevronDown, ChevronUp, GitBranch, History, RotateCcw, Terminal, Activity, Users } from 'lucide-react';
import type {
  ActivityLogEntry,
  FileSnapshotRecord,
  GitCheckpointRecord,
  GitRepoState,
  TeamActivityEvent,
} from '../../shared/types';
import { ScrollableTabBar } from './ScrollableTabBar';

export type BottomPanelTab = 'activity' | 'team' | 'recovery' | 'git' | 'output';

interface BottomPanelProps {
  height: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  activeTab: BottomPanelTab;
  onChangeTab: (tab: BottomPanelTab) => void;
  activityLogs: ActivityLogEntry[];
  teamActivity?: TeamActivityEvent[];
  snapshots: FileSnapshotRecord[];
  gitCheckpoints: GitCheckpointRecord[];
  gitState: GitRepoState | null;
  outputLines: string[];
  onRestoreSnapshot: (snapshotId: string) => Promise<void>;
  onRollbackTask: (taskId: string) => Promise<void>;
}

export function BottomPanel({
  height,
  collapsed,
  onToggleCollapsed,
  activeTab,
  onChangeTab,
  activityLogs,
  teamActivity = [],
  snapshots,
  gitCheckpoints,
  gitState,
  outputLines,
  onRestoreSnapshot,
  onRollbackTask,
}: BottomPanelProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'agent' | 'user' | 'snapshot'>('all');

  const filteredLogs = activityLogs.filter((entry) => (logFilter === 'all' ? true : entry.actor === logFilter));

  return (
    <section
      aria-label="Workspace console and recovery panel"
      style={{ height: collapsed ? 36 : height }}
      className="shrink-0 flex flex-col bg-[#141821] border-t border-[#252d3d] overflow-hidden"
    >
      {/* Header Tabs */}
      <ScrollableTabBar
        ariaLabel="Bottom panel sections"
        activeTab={activeTab}
        onSelectTab={(tab) => {
          onChangeTab(tab);
          if (collapsed) onToggleCollapsed();
        }}
        className="h-9 px-2 bg-[#141821] border-b border-[#252d3d]"
        tabClassName="px-2 py-1 text-xs font-medium rounded"
        activeTabClassName={!collapsed ? 'bg-[#1f293d] text-slate-100 border border-[#324361]' : 'text-slate-400 hover:text-slate-200 border border-transparent'}
        inactiveTabClassName="text-slate-400 hover:text-slate-200 border border-transparent"
        tabs={[
          { id: 'activity', label: 'Activity Log', icon: Activity, count: activityLogs.length },
          { id: 'team', label: 'Team Feed', icon: Users, count: teamActivity.length },
          { id: 'recovery', label: 'Recovery', icon: History, count: snapshots.length },
          { id: 'git', label: 'Git Status', icon: GitBranch, count: gitState?.changedFiles.length ?? 0 },
          { id: 'output', label: 'Output', icon: Terminal, count: outputLines.length },
        ]}
        rightSlot={
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? 'Expand bottom panel' : 'Collapse bottom panel'}
            className="p-1 text-slate-400 hover:text-slate-100 rounded shrink-0"
          >
            {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        }
      />

      {/* Body */}
      {!collapsed && (
        <div className="flex-1 overflow-auto bg-[#0e1116]">
          {activeTab === 'activity' && (
            <div className="flex flex-col min-h-full">
              <div
                role="group"
                aria-label="Filter activity log by actor"
                className="px-3 py-1.5 bg-[#11151d] border-b border-[#1f2737] flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0"
              >
                <div className="flex items-center gap-1">
                  <span className="text-slate-500 mr-1">Actor:</span>
                  {(['all', 'agent', 'user', 'snapshot'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={logFilter === f}
                      onClick={() => setLogFilter(f)}
                      className={`px-2 py-0.5 rounded capitalize transition-colors ${
                        logFilter === f
                          ? 'bg-[#1f293d] text-slate-100 border border-[#324361]'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                  Showing {filteredLogs.length} of {activityLogs.length}
                </span>
              </div>
              {filteredLogs.length === 0 ? (
                <p className="px-4 py-6 text-xs text-slate-500">No recorded operations match this filter.</p>
              ) : (
                <table className="w-full min-w-[540px] text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#141821] text-[11px] text-slate-400 border-b border-[#252d3d]">
                  <tr>
                    <th className="py-1.5 px-3 font-medium w-24">Time</th>
                    <th className="py-1.5 px-3 font-medium w-24">Actor</th>
                    <th className="py-1.5 px-3 font-medium w-36">Event</th>
                    <th className="py-1.5 px-3 font-medium">Summary</th>
                    <th className="py-1.5 px-3 font-medium w-20 text-right">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a202c]">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#141821]">
                      <td className="py-1.5 px-3 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td className="py-1.5 px-3 capitalize text-slate-300 whitespace-nowrap">{log.actor}</td>
                      <td className="py-1.5 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">{log.eventType}</td>
                      <td className="py-1.5 px-3 text-slate-200">{log.summary}</td>
                      <td
                        className={`py-1.5 px-3 text-right font-mono text-[11px] capitalize whitespace-nowrap ${
                          log.result === 'success'
                            ? 'text-emerald-400'
                            : log.result === 'rejected'
                              ? 'text-amber-400'
                              : log.result === 'error'
                                ? 'text-red-400'
                                : 'text-slate-400'
                        }`}
                      >
                        {log.result}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
            </div>
          )}

          {activeTab === 'team' && (
            teamActivity.length === 0 ? (
              <p className="px-4 py-6 text-xs text-slate-500">No team activity events recorded yet.</p>
            ) : (
              <table className="w-full min-w-[560px] text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#141821] text-[11px] text-slate-400 border-b border-[#252d3d]">
                  <tr>
                    <th className="py-1.5 px-3 font-medium w-24">Time</th>
                    <th className="py-1.5 px-3 font-medium w-36">Member</th>
                    <th className="py-1.5 px-3 font-medium w-36">Agent</th>
                    <th className="py-1.5 px-3 font-medium">Summary</th>
                    <th className="py-1.5 px-3 font-medium w-20 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a202c]">
                  {teamActivity.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#141821]">
                      <td className="py-1.5 px-3 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {new Date(ev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td className="py-1.5 px-3 text-slate-200 whitespace-nowrap">{ev.memberName}</td>
                      <td className="py-1.5 px-3 font-mono text-[11px] text-blue-400 whitespace-nowrap">
                        {ev.agentName ?? 'Human'}
                      </td>
                      <td className="py-1.5 px-3 text-slate-200">{ev.summary}</td>
                      <td
                        className={`py-1.5 px-3 text-right font-mono text-[11px] capitalize whitespace-nowrap ${
                          ev.severity === 'success'
                            ? 'text-emerald-400'
                            : ev.severity === 'warning'
                              ? 'text-amber-400'
                              : ev.severity === 'error'
                                ? 'text-red-400'
                                : 'text-slate-400'
                        }`}
                      >
                        {ev.severity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}

          {activeTab === 'recovery' && (
            <div className="p-3 space-y-4">
              {gitCheckpoints.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-[11px] font-semibold text-slate-300">Task Checkpoints (Git + Standalone Backup)</h4>
                  <div className="divide-y divide-[#1d2330] border border-[#252d3d] rounded bg-[#12161f]">
                    {gitCheckpoints.map((ckpt) => (
                      <div key={ckpt.id} className="px-3 py-2 flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-100">{ckpt.summary}</span>
                            <span className="font-mono text-[11px] text-slate-400">{ckpt.checkpointRef}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Branch: <span className="font-mono">{ckpt.branchName}</span> ·{' '}
                            {ckpt.hadUncommittedUserChanges ? 'Preserved uncommitted user edits' : 'Clean base'}
                            {ckpt.restoredAt ? ' · Rolled back' : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRollbackTask(ckpt.taskId)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-amber-300 border border-amber-800/60 hover:bg-amber-950/40 rounded shrink-0"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Rollback Task
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold text-slate-300">Pre-Change File Snapshots</h4>
                {snapshots.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Snapshots are captured automatically before any approved AI modification is applied. Approve a proposed change to create your first recoverable snapshot.
                  </p>
                ) : (
                  <div className="divide-y divide-[#1d2330] border border-[#252d3d] rounded bg-[#12161f]">
                    {snapshots.map((snap) => (
                      <div key={snap.id} className="px-3 py-2 flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono text-slate-200">{snap.relativePath}</span>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {snap.existedBefore ? 'Previous content captured' : 'Did not exist before task'} ·{' '}
                            <span className="font-mono">{new Date(snap.createdAt).toLocaleTimeString()}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRestoreSnapshot(snap.id)}
                          aria-label={`Restore snapshot for ${snap.relativePath}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-200 border border-[#2d3748] hover:bg-[#1f293d] rounded shrink-0"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Restore File
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'git' && (
            <div className="p-3 text-xs space-y-2">
              {!gitState ? (
                <p className="text-slate-500">Loading Git status...</p>
              ) : !gitState.isRepository ? (
                <p className="text-slate-400">Git is not initialized for this project. Use the Git sidebar to initialize a repository.</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-300">
                    <span>
                      Branch: <strong className="font-mono text-slate-100">{gitState.currentBranch}</strong>
                    </span>
                    {gitState.remoteSync?.remoteUrl && (
                      <span className="font-mono tabular-nums text-slate-300">
                        Sync: <strong className="text-blue-300">{gitState.remoteSync.ahead}</strong> ahead ·{' '}
                        <strong className={gitState.remoteSync.behind > 0 ? 'text-amber-300' : 'text-slate-200'}>
                          {gitState.remoteSync.behind}
                        </strong>{' '}
                        behind
                      </span>
                    )}
                    <span>
                      Version: <span className="font-mono text-slate-400">{gitState.gitVersion}</span>
                    </span>
                    <span>
                      Merge Conflicts:{' '}
                      <span className={gitState.hasMergeConflicts ? 'text-red-400 font-medium' : 'text-emerald-400'}>
                        {gitState.hasMergeConflicts
                          ? `${gitState.conflictFiles.length} conflict(s)`
                          : gitState.mergeInProgress
                            ? 'Merge in progress (commit to finish)'
                            : 'None'}
                      </span>
                    </span>
                  </div>
                  {gitState.remotes.length > 0 && (
                    <p className="text-[11px] text-slate-400 font-mono">
                      Remote: {gitState.remotes.map((r) => `${r.name} (${r.url})`).join(', ')}
                      {gitState.remoteSync?.lastFetchedAt && (
                        <>
                          {' · '}
                          Checked {new Date(gitState.remoteSync.lastFetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </>
                      )}
                    </p>
                  )}
                  {gitState.remoteSync?.statusMessage && (
                    <p className="text-[11px] text-slate-400">{gitState.remoteSync.statusMessage}</p>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === 'output' && (
            <div className="p-3 font-mono text-[11px] text-slate-300 space-y-1">
              {outputLines.map((line, i) => (
                <div key={i} className="leading-relaxed">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
