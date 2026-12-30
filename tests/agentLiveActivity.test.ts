import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAgentLiveRun,
  finalizeAgentRun,
  formatElapsedDuration,
  reduceAgentStreamEvent,
} from '../src/utils/agentLiveActivity';

test('agentLiveActivity transitions cleanly through preparing -> running -> tool -> streaming -> completed', () => {
  let run = createAgentLiveRun({
    runId: 'run_1',
    projectId: 'proj_a',
    conversationId: 'conv_1',
    referencedFilesCount: 2,
    nowMs: 1000,
  });
  assert.equal(run.phase, 'preparing');
  assert.equal(run.steps.length, 1);

  run = reduceAgentStreamEvent(
    run,
    { type: 'status', projectId: 'proj_a', conversationId: 'conv_1', text: 'Running local Gemini CLI session...' },
    1200,
  )!;
  assert.equal(run.phase, 'running');
  assert.equal(run.steps[0].status, 'completed');
  assert.equal(run.steps[1].status, 'running');

  run = reduceAgentStreamEvent(
    run,
    {
      type: 'tool_event',
      projectId: 'proj_a',
      conversationId: 'conv_1',
      toolName: 'fs.readFile',
      targetPath: 'Assets/Scripts/Movement/CharacterMotor.cs',
    },
    1800,
  )!;
  assert.equal(run.phase, 'using_tool');
  assert.equal(run.activeToolName, 'fs.readFile');

  run = reduceAgentStreamEvent(
    run,
    { type: 'delta', projectId: 'proj_a', conversationId: 'conv_1', text: 'Refactored planar velocity ' },
    2500,
  )!;
  assert.equal(run.phase, 'streaming');
  assert.equal(run.streamedText, 'Refactored planar velocity ');

  run = reduceAgentStreamEvent(
    run,
    { type: 'delta', projectId: 'proj_a', conversationId: 'conv_1', text: 'with inertia.' },
    2900,
  )!;
  assert.equal(run.streamedText, 'Refactored planar velocity with inertia.');

  const finalized = finalizeAgentRun(run, { status: 'completed', nowMs: 4200 });
  assert.ok(finalized);
  assert.equal(finalized.summary.durationMs, 3200);
  assert.equal(finalized.summary.toolCount, 1);
  assert.equal(finalized.summary.finalPhase, 'completed');
  assert.ok(finalized.summary.steps.every((s) => s.status !== 'running'));
});

test('agentLiveActivity isolates events by projectId and conversationId and ignores post-terminal events', () => {
  const run = createAgentLiveRun({
    runId: 'run_2',
    projectId: 'proj_a',
    conversationId: 'conv_1',
    nowMs: 1000,
  });

  // Event for another conversation MUST be ignored
  const afterWrongConv = reduceAgentStreamEvent(
    run,
    { type: 'tool_event', projectId: 'proj_a', conversationId: 'conv_other', toolName: 'other_tool' },
    1500,
  )!;
  assert.equal(afterWrongConv.phase, 'preparing');
  assert.equal(afterWrongConv.steps.length, 1);

  // Event for another project MUST be ignored
  const afterWrongProj = reduceAgentStreamEvent(
    run,
    { type: 'error', projectId: 'proj_b', conversationId: 'conv_1', error: 'unrelated' },
    1600,
  )!;
  assert.equal(afterWrongProj.phase, 'preparing');

  // Terminal error ignores subsequent events
  const errored = reduceAgentStreamEvent(
    run,
    { type: 'error', projectId: 'proj_a', conversationId: 'conv_1', error: 'CLI timed out' },
    2000,
  )!;
  assert.equal(errored.phase, 'error');
  assert.equal(errored.errorMessage, 'CLI timed out');

  const ignoredLateDelta = reduceAgentStreamEvent(
    errored,
    { type: 'delta', projectId: 'proj_a', conversationId: 'conv_1', text: 'late chunk' },
    2500,
  )!;
  assert.equal(ignoredLateDelta.phase, 'error');
  assert.equal(ignoredLateDelta.streamedText, '');
});

test('agentLiveActivity handles awaiting_approval and cancellation cleanly', () => {
  let run = createAgentLiveRun({
    runId: 'run_3',
    projectId: 'proj_a',
    conversationId: 'conv_1',
    nowMs: 1000,
  });

  run = reduceAgentStreamEvent(
    run,
    { type: 'proposal', projectId: 'proj_a', conversationId: 'conv_1', text: 'Proposed 2 file patches' },
    2000,
  )!;
  assert.equal(run.phase, 'awaiting_approval');

  const completedWithApproval = finalizeAgentRun(run, {
    status: 'completed',
    approvalBatchId: 'batch_99',
    nowMs: 3000,
  });
  assert.equal(completedWithApproval?.summary.finalPhase, 'awaiting_approval');

  const cancelled = finalizeAgentRun(
    createAgentLiveRun({ runId: 'run_4', projectId: 'proj_a', conversationId: 'conv_1', nowMs: 5000 }),
    { status: 'cancelled', nowMs: 6500 },
  );
  assert.equal(cancelled?.summary.finalPhase, 'cancelled');
  assert.equal(cancelled?.summary.durationMs, 1500);
});

test('formatElapsedDuration formats sub-10s, seconds, and minutes cleanly', () => {
  assert.equal(formatElapsedDuration(800), '0.8s');
  assert.equal(formatElapsedDuration(4250), '4.3s');
  assert.equal(formatElapsedDuration(14_400), '14s');
  assert.equal(formatElapsedDuration(75_000), '1m 15s');
});
