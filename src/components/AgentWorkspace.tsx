import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  Copy,
  FileCode2,
  Paperclip,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
  X,
  Info,
} from 'lucide-react';
import type {
  ChatMessage,
  Conversation,
  ExecutionMode,
  GeminiCliStatus,
  UnityAgentToolProposal,
  UnityJobRecord,
  UnityOperationKind,
  UnityWorkspaceSnapshot,
} from '../../shared/types';
import { tokenizeProseWithTechnicalIsolates } from '../utils/bidiText';
import type { AgentLiveRunState, CompletedAgentRunSummary } from '../utils/agentLiveActivity';
import { AgentLiveActivityCard, CompletedRunSummaryBar } from './AgentLiveActivityCard';

interface AgentWorkspaceProps {
  geminiStatus: GeminiCliStatus | null;
  activeConversation: Conversation | null;
  messages: ChatMessage[];
  availableFilePaths: string[];
  attachedFiles: string[];
  executionMode?: ExecutionMode;
  unityWorkspace?: UnityWorkspaceSnapshot | null;
  actorName?: string;
  onChangeExecutionMode?: (mode: ExecutionMode) => Promise<void>;
  onOpenExecutionWorkspace?: () => void;
  onProposeUnityAction?: (input: {
    operationKind: UnityOperationKind;
    title: string;
    rationale: string;
    parameters: Record<string, string | number | boolean | null>;
    affectedFiles?: string[];
  }) => Promise<UnityAgentToolProposal>;
  onApproveUnityProposal?: (proposal: UnityAgentToolProposal) => Promise<UnityJobRecord>;
  onToggleAttachedFile: (path: string) => void;
  onChangeModel: (model: string) => Promise<void>;
  onSendMessage: (prompt: string) => Promise<void>;
  onCancelTask: () => Promise<void>;
  onInspectApprovalBatch: (batchId: string) => void;
  onOpenFile: (relativePath: string) => void;
  onOpenRuntimeGuide: () => void;
  liveRun?: AgentLiveRunState | null;
  completedRunSummaries?: Record<string, CompletedAgentRunSummary>;
  onDismissLiveRun?: () => void;
}

function renderMessageContent(content: string, onCopyCode: (text: string, idx: number) => void, copiedIdx: number | null) {
  const parts = content.split(/(```[\s\S]*?```)/g);
  return parts.map((segment, index) => {
    if (segment.startsWith('```') && segment.endsWith('```')) {
      const inner = segment.slice(3, -3);
      const firstNewline = inner.indexOf('\n');
      const lang = firstNewline > -1 ? inner.slice(0, firstNewline).trim() : 'code';
      const code = firstNewline > -1 ? inner.slice(firstNewline + 1) : inner;
      return (
        <div
          key={index}
          dir="ltr"
          className="my-2.5 border border-[#252d3d] rounded bg-[#0b0e13] overflow-hidden text-left"
        >
          <div className="px-3 py-1.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-mono">{lang || 'text'}</span>
            <button
              type="button"
              onClick={() => onCopyCode(code, index)}
              className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
            >
              {copiedIdx === index ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedIdx === index ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre dir="ltr" className="p-3 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed text-left">
            <code>{code}</code>
          </pre>
        </div>
      );
    }

    const paragraphs = segment.split('\n');
    return (
      <div key={index} className="space-y-1 text-[13px] leading-relaxed text-slate-200">
        {paragraphs.map((line, lineIdx) => {
          if (line.length === 0) {
            return <div key={lineIdx} className="h-2" aria-hidden="true" />;
          }
          const tokens = tokenizeProseWithTechnicalIsolates(line);
          return (
            <p
              key={lineIdx}
              dir="auto"
              className="whitespace-pre-wrap break-words [unicode-bidi:plaintext]"
            >
              {tokens.map((token, tIdx) => {
                if (token.kind === 'inline_code') {
                  return (
                    <code
                      key={tIdx}
                      dir="ltr"
                      className="inline-block px-1.5 py-0.5 mx-0.5 text-[12px] font-mono bg-[#0b0e13] border border-[#252d3d] text-blue-300 rounded [unicode-bidi:isolate]"
                    >
                      {token.value}
                    </code>
                  );
                }
                if (token.kind === 'file_path') {
                  return (
                    <span
                      key={tIdx}
                      dir="ltr"
                      className="font-mono text-[12px] text-blue-300 [unicode-bidi:isolate]"
                    >
                      {token.value}
                    </span>
                  );
                }
                return <span key={tIdx}>{token.value}</span>;
              })}
            </p>
          );
        })}
      </div>
    );
  });
}

export function AgentWorkspace({
  geminiStatus,
  activeConversation,
  messages,
  availableFilePaths,
  attachedFiles,
  executionMode = 'controlled',
  unityWorkspace = null,
  actorName = 'Local Developer',
  onChangeExecutionMode,
  onOpenExecutionWorkspace,
  onProposeUnityAction,
  onApproveUnityProposal,
  onToggleAttachedFile,
  onChangeModel,
  onSendMessage,
  onCancelTask,
  onInspectApprovalBatch,
  onOpenFile,
  onOpenRuntimeGuide,
  liveRun = null,
  completedRunSummaries = {},
  onDismissLiveRun,
}: AgentWorkspaceProps) {
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [showUnityTools, setShowUnityTools] = useState(false);
  const [unityProposals, setUnityProposals] = useState<
    Array<{ proposal: UnityAgentToolProposal; status: 'pending' | 'approved' | 'rejected' | 'error'; resultNote?: string }>
  >([]);
  const [unityBusyId, setUnityBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  const unityInspection = unityWorkspace?.diagnostics.projectInspection ?? null;
  const unityPipeline = unityWorkspace?.diagnostics.pipelineStatus ?? null;
  const isUnityProject = Boolean(unityInspection?.isUnityProject);
  const unityCliReady = Boolean(
    unityWorkspace?.diagnostics.detected && unityWorkspace?.diagnostics.runtime === 'electron-desktop',
  );

  const handleStageUnityProposal = async (kind: UnityOperationKind) => {
    if (!onProposeUnityAction) return;
    if (!unityCliReady) {
      setActionError(
        unityWorkspace?.diagnostics.runtime === 'browser-preview'
          ? 'Local Unity CLI actions are unavailable in Browser Preview. Use Windows 11 Electron Desktop with the standalone `unity` CLI installed.'
          : 'Official standalone `unity` CLI was not detected. Open Execution → Unity CLI to run diagnostics first.',
      );
      return;
    }
    setActionError(null);
    const presetMap: Record<
      string,
      { title: string; rationale: string; parameters: Record<string, string | number | boolean | null>; affectedFiles?: string[] }
    > = {
      run_tests: {
        title: 'Run Unity Edit Mode Tests (NUnit)',
        rationale: 'Verify C# script logic and Unity Edit Mode tests after recent changes.',
        parameters: { mode: 'editmode' },
      },
      recompile_scripts: {
        title: 'Recompile Unity C# Scripts & Inspect Diagnostics',
        rationale: 'Check for C# compiler errors and warnings before opening Play Mode or building.',
        parameters: {},
      },
      build_player: {
        title: 'Build Unity Windows x64 Player (Collision-Checked)',
        rationale: 'Produce a local StandaloneWindows64 Player build without overwriting existing artifacts silently.',
        parameters: { target: 'StandaloneWindows64', outputPath: 'Builds/Win64/Game.exe' },
      },
      open_project: {
        title: 'Open Project in Compatible Unity Editor',
        rationale: 'Launch the matching installed Unity Editor for visual scene inspection.',
        parameters: { editorVersion: unityInspection?.requiredUnityVersion ?? null },
      },
      install_pipeline: {
        title: 'Install Optional `com.unity.pipeline` Package (Unity 6.0+)',
        rationale: 'Enable localhost-only structured Unity Editor Pipeline commands after snapshotting Packages/manifest.json.',
        parameters: {},
        affectedFiles: ['Packages/manifest.json'],
      },
    };
    const preset = presetMap[kind];
    if (!preset) return;
    try {
      const proposal = await onProposeUnityAction({
        operationKind: kind,
        title: preset.title,
        rationale: preset.rationale,
        parameters: preset.parameters,
        affectedFiles: preset.affectedFiles,
      });
      setUnityProposals((prev) => [{ proposal, status: 'pending' }, ...prev]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to stage Unity action proposal.');
    }
  };

  const handleApproveProposalCard = async (proposal: UnityAgentToolProposal) => {
    if (!onApproveUnityProposal) return;
    setUnityBusyId(proposal.id);
    try {
      const job = await onApproveUnityProposal(proposal);
      setUnityProposals((prev) =>
        prev.map((item) =>
          item.proposal.id === proposal.id
            ? { ...item, status: 'approved', resultNote: `Executed (${job.status}): ${job.errorMessage ?? job.title}` }
            : item,
        ),
      );
    } catch (err) {
      setUnityProposals((prev) =>
        prev.map((item) =>
          item.proposal.id === proposal.id
            ? { ...item, status: 'error', resultNote: err instanceof Error ? err.message : String(err) }
            : item,
        ),
      );
    } finally {
      setUnityBusyId(null);
    }
  };

  const handleTimelineScroll = () => {
    const el = timelineContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom <= 72;
  };

  useEffect(() => {
    if (!pinnedToBottomRef.current) return;
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, liveRun?.phase, liveRun?.steps.length, liveRun?.streamedText.length]);

  const handleCopy = (text: string, idx: number) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || sending) return;
    const text = prompt.trim();
    setPrompt('');
    setSending(true);
    try {
      await onSendMessage(text);
    } finally {
      setSending(false);
    }
  };

  const categoryLabel = (category: ChatMessage['category']) => {
    switch (category) {
      case 'analysis':
        return { text: 'Analysis', tone: 'text-blue-400' };
      case 'proposal':
        return { text: 'Proposed Changes', tone: 'text-amber-400' };
      case 'completed':
        return { text: 'Completed Operation', tone: 'text-emerald-400' };
      case 'system_notice':
        return { text: 'Runtime Notice', tone: 'text-amber-300' };
      default:
        return { text: 'Discussion', tone: 'text-slate-400' };
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116]">
      {/* Agent Session Header */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <h2 className="text-xs font-semibold text-slate-100 truncate">
            {activeConversation?.title ?? 'Gemini CLI Agent Session'}
          </h2>
          <p
            title={`Permission Mode: READ / PROPOSE · ${
              geminiStatus?.installed
                ? `CLI ${geminiStatus.version ?? 'detected'} (${geminiStatus.transportMode})`
                : 'Local CLI Offline in Browser Preview'
            }`}
            className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5"
          >
            <span className="whitespace-nowrap">Permission Mode: READ / PROPOSE</span>
            <span aria-hidden="true" className="text-slate-600">
              {' · '}
            </span>
            <span className="font-mono break-words">
              {geminiStatus?.installed
                ? `CLI ${geminiStatus.version ?? 'detected'} (${geminiStatus.transportMode})`
                : 'Local CLI Offline in Browser Preview'}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onChangeExecutionMode && (
            <>
              <label htmlFor="agent-execution-mode-select" className="sr-only">
                Execution mode
              </label>
              <select
                id="agent-execution-mode-select"
                value={executionMode}
                onChange={(e) => {
                  const nextMode = e.target.value as ExecutionMode;
                  setActionError(null);
                  void Promise.resolve(onChangeExecutionMode(nextMode)).catch((err) => {
                    setActionError(err instanceof Error ? err.message : 'Failed to change execution mode.');
                  });
                }}
                className="px-2 py-1 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-blue-300 focus:border-blue-500 focus:outline-none"
                title="Active Deterministic Execution Mode"
              >
                <option value="flexible">Mode: Flexible</option>
                <option value="controlled">Mode: Controlled</option>
                <option value="strict_deterministic">Mode: Strict Deterministic</option>
              </select>
            </>
          )}

          {onOpenExecutionWorkspace && (
            <button
              type="button"
              onClick={onOpenExecutionWorkspace}
              className="px-2 py-1 text-[11px] text-slate-300 hover:text-white border border-[#252d3d] rounded"
            >
              Execution Plan
            </button>
          )}

          <label htmlFor="gemini-model-select" className="sr-only">
            Active Gemini model
          </label>
          <select
            id="gemini-model-select"
            value={geminiStatus?.activeModel ?? 'gemini-3.8-flash'}
            onChange={(e) => {
              const nextModel = e.target.value;
              setActionError(null);
              void Promise.resolve(onChangeModel(nextModel)).catch((err) => {
                setActionError(err instanceof Error ? err.message : 'Failed to switch Gemini model.');
              });
            }}
            className="px-2.5 py-1 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            {(
              geminiStatus?.availableModels ?? [
                'gemini-3.8-flash',
                'auto',
                'gemini-helium',
                'gemini-4-neon',
                'gemini-3.5-flash-lite',
              ]
            ).map((m) => (
              <option key={m} value={m}>
                {m === 'auto' ? 'auto (CLI default)' : m}
              </option>
            ))}
          </select>

          {(sending || geminiStatus?.isRunning) && (
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                void Promise.resolve(onCancelTask()).catch((err) => {
                  setActionError(err instanceof Error ? err.message : 'Failed to cancel active task.');
                });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-300 border border-red-900/70 hover:bg-red-950/50 rounded"
            >
              <Square className="w-3 h-3" aria-hidden="true" />
              Stop Task
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="px-4 py-2 bg-red-950/60 border-b border-red-800/70 flex items-center justify-between gap-3 text-xs text-red-200 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
            <span className="break-words">{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-[11px] text-red-300 hover:text-white shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Honest Browser Preview Runtime Banner */}
      {geminiStatus?.runtime === 'browser-preview' && (
        <div className="px-4 py-2.5 bg-[#171c26] border-b border-[#252d3d] flex items-start justify-between gap-4 text-xs text-slate-300 shrink-0">
          <div className="flex items-start gap-2 min-w-0">
            <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-snug break-words">
              Browser Preview Mode: Local Gemini CLI execution requires the Windows Electron desktop app. Messages below will not fabricate fake AI replies.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenRuntimeGuide}
            className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 mt-0.5"
          >
            Windows Setup Guide
          </button>
        </div>
      )}

      {/* Unity CLI & Optional Pipeline Agent Context Bar */}
      {isUnityProject && (
        <div className="px-4 py-2 bg-[#121722] border-b border-[#252d3d] space-y-2 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Box className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              <span className="font-medium text-slate-200">
                Unity {unityInspection?.requiredUnityVersion ?? 'Project'}
              </span>
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-300">
                CLI: {unityWorkspace?.diagnostics.detected ? `detected (${unityWorkspace.diagnostics.cliVersion ?? 'ok'})` : 'offline'}
              </span>
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-300">
                Pipeline: {unityPipeline?.available ? 'localhost connected' : unityPipeline?.editorVersionEligible ? 'eligible (6.0+)' : 'unavailable'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {onProposeUnityAction && (
                <button
                  type="button"
                  onClick={() => setShowUnityTools((v) => !v)}
                  className="px-2 py-0.5 text-[11px] font-medium bg-[#1a2233] hover:bg-[#222d44] border border-[#2c3a54] text-blue-300 rounded"
                >
                  {showUnityTools ? 'Hide Unity Actions' : 'Propose Unity Action'}
                </button>
              )}
              {onOpenExecutionWorkspace && (
                <button
                  type="button"
                  onClick={onOpenExecutionWorkspace}
                  className="text-[11px] text-slate-400 hover:text-slate-200 underline"
                >
                  Open Unity CLI Tab
                </button>
              )}
            </div>
          </div>

          {showUnityTools && (
            <div className="pt-2 border-t border-[#1e2638] space-y-2">
              {!unityCliReady && (
                <div className="p-2 rounded bg-amber-950/35 border border-amber-800/60 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {unityWorkspace?.diagnostics.runtime === 'browser-preview'
                      ? 'Unity CLI actions are disabled in Browser Preview because browsers cannot run local `unity` executables. Use the Windows 11 Electron Desktop app to stage and run real Unity CLI operations.'
                      : 'Standalone `unity` CLI not detected. Open Execution → Unity CLI to verify your Unity CLI installation before staging actions.'}
                  </span>
                  {unityWorkspace?.diagnostics.runtime === 'browser-preview' && (
                    <button
                      type="button"
                      onClick={onOpenRuntimeGuide}
                      className="text-[11px] font-medium text-blue-300 hover:text-blue-200 underline shrink-0"
                    >
                      Windows Setup Guide
                    </button>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-400 mr-1">Stage approved-only Unity proposal:</span>
                <button
                  type="button"
                  disabled={!unityCliReady}
                  title={!unityCliReady ? 'Requires Windows 11 Electron Desktop with standalone Unity CLI detected.' : undefined}
                  onClick={() => void handleStageUnityProposal('run_tests')}
                  className="px-2 py-1 bg-[#0e1116] hover:bg-[#19202e] border border-[#252d3d] text-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded"
                >
                  Run Edit Mode Tests
                </button>
                <button
                  type="button"
                  disabled={!unityCliReady}
                  title={!unityCliReady ? 'Requires Windows 11 Electron Desktop with standalone Unity CLI detected.' : undefined}
                  onClick={() => void handleStageUnityProposal('recompile_scripts')}
                  className="px-2 py-1 bg-[#0e1116] hover:bg-[#19202e] border border-[#252d3d] text-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded"
                >
                  Recompile Scripts
                </button>
                <button
                  type="button"
                  disabled={!unityCliReady}
                  title={!unityCliReady ? 'Requires Windows 11 Electron Desktop with standalone Unity CLI detected.' : undefined}
                  onClick={() => void handleStageUnityProposal('build_player')}
                  className="px-2 py-1 bg-[#0e1116] hover:bg-[#19202e] border border-[#252d3d] text-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded"
                >
                  Build Windows x64
                </button>
                <button
                  type="button"
                  disabled={!unityCliReady}
                  title={!unityCliReady ? 'Requires Windows 11 Electron Desktop with standalone Unity CLI detected.' : undefined}
                  onClick={() => void handleStageUnityProposal('open_project')}
                  className="px-2 py-1 bg-[#0e1116] hover:bg-[#19202e] border border-[#252d3d] text-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded"
                >
                  Open Unity Editor
                </button>
                <button
                  type="button"
                  disabled={!unityCliReady}
                  title={!unityCliReady ? 'Requires Windows 11 Electron Desktop with standalone Unity CLI detected.' : undefined}
                  onClick={() => void handleStageUnityProposal('install_pipeline')}
                  className="px-2 py-1 bg-[#0e1116] hover:bg-[#19202e] border border-[#252d3d] text-slate-200 disabled:opacity-45 disabled:cursor-not-allowed rounded"
                >
                  Install Pipeline (6.0+)
                </button>
              </div>

              {unityProposals.length > 0 && (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {unityProposals.map(({ proposal, status, resultNote }) => (
                    <div
                      key={proposal.id}
                      className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                          <span>{proposal.title}</span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#141821] border border-[#252d3d] text-amber-300">
                            {proposal.permissionCategory}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] text-slate-400">
                          {status === 'pending' ? 'Awaiting Human Approval' : status.toUpperCase()}
                        </span>
                      </div>
                      <div className="font-mono text-[10.5px] text-blue-300 bg-[#0b0e13] px-2 py-1 rounded border border-[#1f2737] break-all">
                        {proposal.commandPreview}
                      </div>
                      <p className="text-slate-400">
                        <span className="text-slate-300 font-medium">Rollback:</span> {proposal.rollbackNotice}
                      </p>
                      {proposal.warnings.map((w, idx) => (
                        <div key={idx} className="flex items-start gap-1 text-amber-300/90">
                          <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" aria-hidden="true" />
                          <span>{w}</span>
                        </div>
                      ))}
                      {resultNote && (
                        <div
                          className={`px-2 py-1 rounded text-[10.5px] ${
                            status === 'error'
                              ? 'bg-red-950/50 border border-red-900/70 text-red-200'
                              : 'bg-emerald-950/40 border border-emerald-900/60 text-emerald-200'
                          }`}
                        >
                          {resultNote}
                        </div>
                      )}
                      {status === 'pending' && (
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[10px] text-slate-500">Approver: {actorName}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setUnityProposals((prev) =>
                                  prev.map((item) =>
                                    item.proposal.id === proposal.id
                                      ? { ...item, status: 'rejected', resultNote: 'Rejected by user.' }
                                      : item,
                                  ),
                                )
                              }
                              className="px-2 py-1 text-[11px] text-slate-300 hover:text-white bg-[#1a202c] border border-[#252d3d] rounded"
                            >
                              Reject
                            </button>
                            <button
                              type="button"
                              disabled={unityBusyId === proposal.id}
                              onClick={() => handleApproveProposalCard(proposal)}
                              className="px-2.5 py-1 text-[11px] font-medium text-white bg-blue-600 hover:bg-blue-500 rounded disabled:opacity-40"
                            >
                              {unityBusyId === proposal.id ? 'Executing…' : 'Approve & Execute'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Conversation Timeline */}
      <div
        ref={timelineContainerRef}
        onScroll={handleTimelineScroll}
        className="flex-1 overflow-y-auto px-5 py-4 space-y-5"
      >
        {messages.length === 0 && !liveRun ? (
          <div className="max-w-xl mx-auto py-12 text-center space-y-2">
            <Terminal className="w-8 h-8 text-slate-600 mx-auto" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-200">Start Collaborating on This Project</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Discuss gameplay mechanics, request architecture reviews, or ask Gemini CLI to prototype Unity C# scripts. All file mutations are staged for explicit diff review before applying.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const cat = categoryLabel(msg.category);
            const runSummary = completedRunSummaries[msg.id];
            return (
              <article
                key={msg.id}
                className={`max-w-4xl border rounded-md p-4 ${
                  msg.role === 'user'
                    ? 'bg-[#141925] border-[#253149] ml-8'
                    : msg.role === 'system'
                      ? 'bg-[#171a21] border-amber-900/50'
                      : 'bg-[#12161f] border-[#252d3d] mr-4'
                }`}
              >
                <div className="flex items-center justify-between gap-3 mb-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-200">
                      {msg.role === 'user' ? 'Developer' : msg.role === 'system' ? 'Workspace Runtime' : 'Gemini CLI Agent'}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className={`font-medium ${cat.tone}`}>{cat.text}</span>
                  </div>
                  <time className="font-mono text-slate-500 tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </div>

                {runSummary && <CompletedRunSummaryBar summary={runSummary} />}

                {renderMessageContent(msg.content, handleCopy, copiedIdx)}

                {/* Referenced Files */}
                {msg.referencedFiles.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    <span className="text-slate-500">Referenced:</span>
                    {msg.referencedFiles.map((filePath) => (
                      <button
                        key={filePath}
                        type="button"
                        dir="ltr"
                        onClick={() => onOpenFile(filePath)}
                        className="inline-flex items-center gap-1 font-mono text-blue-400 hover:text-blue-300 [unicode-bidi:isolate]"
                      >
                        <FileCode2 className="w-3 h-3" aria-hidden="true" />
                        {filePath}
                      </button>
                    ))}
                  </div>
                )}

                {/* Tool Execution Events */}
                {msg.toolEvents.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533] space-y-1.5">
                    {msg.toolEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-center justify-between gap-3 text-[11px] px-2.5 py-1.5 bg-[#0e1116] border border-[#222938] rounded"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                          <span className="font-mono text-slate-200 shrink-0">{ev.toolName}</span>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="text-slate-400 truncate">{ev.summary}</span>
                        </div>
                        <span
                          className={`font-mono text-[10px] shrink-0 ${
                            ev.status === 'completed'
                              ? 'text-emerald-400'
                              : ev.status === 'awaiting_approval'
                                ? 'text-amber-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {ev.permissionTier} · {ev.status.replace('_', ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Link directly to Approval Diff Viewer */}
                {msg.approvalBatchId && (
                  <div className="mt-3 pt-2.5 border-t border-[#1e2533]">
                    <button
                      type="button"
                      onClick={() => onInspectApprovalBatch(msg.approvalBatchId!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      Inspect Proposed Diff &amp; Approve
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}

        {/* Live AI Studio-style Agent Activity Card at bottom of timeline */}
        {liveRun && (!activeConversation || liveRun.conversationId === activeConversation.id) && (
          <AgentLiveActivityCard
            run={liveRun}
            onCancel={() => {
              setActionError(null);
              void Promise.resolve(onCancelTask()).catch((err) => {
                setActionError(err instanceof Error ? err.message : 'Failed to cancel active task.');
              });
            }}
            onInspectApprovalBatch={onInspectApprovalBatch}
            onDismissTerminal={onDismissLiveRun}
          />
        )}

        <div ref={timelineEndRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="p-3 bg-[#141821] border-t border-[#252d3d] shrink-0 space-y-2">
        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-500">Context files:</span>
            {attachedFiles.map((path) => (
              <span key={path} className="inline-flex items-center gap-1 font-mono text-slate-200 bg-[#0e1116] border border-[#252d3d] px-2 py-0.5 rounded">
                {path}
                <button
                  type="button"
                  onClick={() => onToggleAttachedFile(path)}
                  aria-label={`Remove ${path} from context`}
                  className="text-slate-500 hover:text-slate-200"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {showFilePicker && (
          <div className="max-h-36 overflow-y-auto p-2 bg-[#0e1116] border border-[#252d3d] rounded space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-400 px-1 pb-1 border-b border-[#1f2633]">
              <span>Attach project files to prompt context</span>
              <button type="button" onClick={() => setShowFilePicker(false)} className="hover:text-slate-200">
                Done
              </button>
            </div>
            {availableFilePaths.map((fp) => {
              const selected = attachedFiles.includes(fp);
              return (
                <button
                  key={fp}
                  type="button"
                  onClick={() => onToggleAttachedFile(fp)}
                  className={`w-full flex items-center justify-between px-2 py-1 text-left text-xs font-mono rounded ${
                    selected ? 'bg-[#1d2638] text-blue-300' : 'text-slate-300 hover:bg-[#161b24]'
                  }`}
                >
                  <span className="truncate">{fp}</span>
                  <span>{selected ? 'Attached' : 'Add'}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={() => setShowFilePicker((v) => !v)}
            aria-label="Reference project files"
            title="Attach project files"
            className="h-9 px-2.5 flex items-center justify-center text-slate-400 hover:text-slate-100 bg-[#0e1116] border border-[#252d3d] rounded shrink-0"
          >
            <Paperclip className="w-4 h-4" aria-hidden="true" />
          </button>

          <textarea
            rows={2}
            dir="auto"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder="Describe a gameplay system, ask for project analysis, or request a prototype patch..."
            aria-label="Message to Gemini CLI agent"
            className="flex-1 resize-none px-3 py-2 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-100 placeholder:text-slate-500 [unicode-bidi:plaintext]"
          />

          <button
            type="submit"
            disabled={!prompt.trim() || sending}
            className="h-9 px-4 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed rounded transition-colors shrink-0"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
