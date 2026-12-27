import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseGeminiStreamLine } from '../backend/agent/geminiAdapter';
import {
  CANONICAL_MIGRATION_FILENAME_REGEX,
  WorkspaceDatabase,
} from '../backend/database/sqliteDatabase';
import {
  buildEngineeredContext,
  compressSourcePreservingSemantics,
  updateConversationSummaryIncrementally,
} from '../backend/tokens/contextEngineering';
import { MemoryOptimizationService } from '../backend/tokens/memoryOptimization';
import {
  evaluateModelGateAndRoute,
  executeSafeDeterministicBatch,
  filterUnityCompileLogDeterministic,
  getBlenderIntegrationStatus,
  inspectUnityMetaDeterministic,
  OrchestrationOptimizationService,
} from '../backend/tokens/orchestrationOptimizer';
import { resolveUsageWithProvenance } from '../backend/tokens/pricingAndTelemetry';
import { TokenEfficiencyService } from '../backend/tokens/tokenEfficiencyService';
import { TokenRepository } from '../backend/tokens/tokenRepository';
import type { ChatMessage, Project, SharedKnowledgeEntry } from '../shared/types';

function cleanupTempResources(
  testError: unknown,
  closers: Array<() => void>,
  tmpDir: string,
): void {
  const cleanupErrors: unknown[] = [];
  for (const closeFn of closers) {
    try {
      closeFn();
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (err) {
    cleanupErrors.push(err);
  }
  if (cleanupErrors.length > 0) {
    if (testError) {
      throw new AggregateError(
        [testError, ...cleanupErrors],
        `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`,
      );
    }
    throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed');
  }
}

function withTempDb(run: (ctx: { tmpDir: string; db: WorkspaceDatabase }) => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-token-bench-'));
  const dbPath = path.join(tmpDir, 'workspace.sqlite');
  const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
  let db: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    db = new WorkspaceDatabase(dbPath, migrationsDir);
    run({ tmpDir, db });
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    cleanupTempResources(
      testError,
      [
        () => {
          if (db) {
            const handle = db;
            db = null;
            handle.close();
          }
        },
      ],
      tmpDir,
    );
  }
}

test('Phase 1: parseGeminiStreamLine extracts provider usageMetadata and resolveUsageWithProvenance never confuses measured vs estimated', () => {
  const line = JSON.stringify({
    type: 'result',
    session_id: 'sess_usage_1',
    usageMetadata: {
      promptTokenCount: 840,
      candidatesTokenCount: 210,
      totalTokenCount: 1050,
      cachedContentTokenCount: 300,
    },
  });
  const parsed = parseGeminiStreamLine(line);
  assert.equal(parsed?.sessionId, 'sess_usage_1');
  assert.equal(parsed?.usageMetadata?.inputTokens, 840);
  assert.equal(parsed?.usageMetadata?.outputTokens, 210);
  assert.equal(parsed?.usageMetadata?.cachedInputTokens, 300);

  const reported = resolveUsageWithProvenance({
    providerUsage: parsed?.usageMetadata,
    promptText: 'short',
    outputText: 'short',
  });
  assert.equal(reported.measurementSource, 'provider_reported');
  assert.equal(reported.inputTokens, 840);
  assert.equal(reported.promptCacheActive, true);

  const estimated = resolveUsageWithProvenance({
    providerUsage: null,
    promptText: 'A'.repeat(400),
    outputText: 'B'.repeat(200),
  });
  assert.equal(estimated.measurementSource, 'locally_estimated');
  assert.equal(estimated.inputTokens, 100);
  assert.equal(estimated.outputTokens, 50);
  assert.equal(estimated.promptCacheActive, false);
});

test('Phase 2: 5-Layer Context Engineering compresses verbose comments while preserving identifiers/constraints and delta-resumed sessions save repeated tokens', () => {
  withTempDb(({ tmpDir, db }) => {
    const project: Project = {
      id: 'proj_ctx_1',
      name: 'Chronostride Unity',
      rootPath: tmpDir,
      engineType: 'unity',
      engineVersion: '6000.0',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };

    const noisyScript = [
      'using UnityEngine;',
      'public class PlayerController : MonoBehaviour {',
      '  [SerializeField] private float cooldownSeconds = 1.25f;',
      ...Array.from({ length: 40 }, (_, i) => `  // Verbose historical commentary line ${i} explaining old prototype ideas`),
      '  // CONSTRAINT: Must validate stamina before dashing.',
      '  public bool TryDash() { return cooldownSeconds > 0f; }',
      '}',
    ].join('\n');

    const comp = compressSourcePreservingSemantics('Assets/Scripts/PlayerController.cs', noisyScript, 2400);
    assert.ok(comp.compressedChars < comp.originalChars);
    assert.ok(comp.compressed.includes('PlayerController'));
    assert.ok(comp.compressed.includes('cooldownSeconds'));
    assert.ok(comp.compressed.includes('CONSTRAINT: Must validate stamina'));

    const turn1 = buildEngineeredContext({
      project,
      agentRole: 'coding',
      taskCategory: 'simple_code_edit',
      userPrompt: 'Set cooldownSeconds to 0.9f in PlayerController.cs',
      explicitFiles: [{ relativePath: 'Assets/Scripts/PlayerController.cs', content: noisyScript }],
      candidateFiles: [],
      executionMode: 'strict_deterministic',
    });
    assert.equal(turn1.breakdown.deltaModeUsed, false);

    const turn2 = buildEngineeredContext({
      project,
      agentRole: 'coding',
      taskCategory: 'simple_code_edit',
      userPrompt: 'Confirm exact patch line.',
      explicitFiles: [{ relativePath: 'Assets/Scripts/PlayerController.cs', content: noisyScript }],
      candidateFiles: [],
      executionMode: 'strict_deterministic',
      resumedSessionId: 'sess_123',
      previousContextHash: turn1.contextHash,
    });
    assert.equal(turn2.breakdown.deltaModeUsed, true);
    assert.ok(turn2.breakdown.totalEstimatedTokens < turn1.breakdown.totalEstimatedTokens);
    assert.ok(turn2.breakdown.repeatedContextSavedTokens > 0);

    // Incremental conversation summarization
    const repo = new TokenRepository(db);
    const msgs: ChatMessage[] = [
      {
        id: 'm1',
        conversationId: 'conv_1',
        role: 'user',
        category: 'discussion',
        content: 'We must strictly preserve FixedUpdate determinism in PlayerController.cs.',
        referencedFiles: ['Assets/Scripts/PlayerController.cs'],
        toolEvents: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'm2',
        conversationId: 'conv_1',
        role: 'assistant',
        category: 'analysis',
        content: 'Decided to update cooldownSeconds to 0.9f and verified no GC allocation.',
        referencedFiles: ['Assets/Scripts/PlayerController.cs'],
        toolEvents: [],
        createdAt: new Date().toISOString(),
      },
    ];
    const sum1 = updateConversationSummaryIncrementally({
      repo,
      projectId: project.id,
      conversationId: 'conv_1',
      messages: msgs,
    });
    assert.equal(sum1.summaryVersion, 1);
    assert.equal(sum1.coveredMessageCount, 2);
    assert.equal(sum1.originalMessageIds.length, 2);
    assert.ok(sum1.summary.importantConstraints.length >= 1);
  });
});

test('Phase 3: Scoped Memory Optimization excludes deprecated entries, ranks verified higher, and flags conflicting duplicates without silent deletion', () => {
  withTempDb(({ db }) => {
    const repo = new TokenRepository(db);
    const mem = new MemoryOptimizationService(repo);
    const now = new Date().toISOString();

    const entries: SharedKnowledgeEntry[] = [
      {
        id: 'kn_1',
        teamId: 't1',
        projectId: 'proj_mem',
        category: 'agent_decision',
        title: 'URP Shader Pipeline',
        content: 'Use URP Toon Lit shader with Point filter mode for all hero sprites.',
        tags: ['unity', 'shader'],
        relatedFiles: ['Assets/Art/Hero.png.meta'],
        pinned: true,
        authorMemberId: 'm1',
        authorName: 'Maya',
        sourceOrigin: 'human',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'kn_2',
        teamId: 't1',
        projectId: 'proj_mem',
        category: 'agent_decision',
        title: 'URP Shader Pipeline Legacy',
        content: 'Never use URP; switch to HDRP Trilinear filtering for hero sprites.',
        tags: ['unity', 'shader'],
        relatedFiles: ['Assets/Art/Hero.png.meta'],
        pinned: false,
        authorMemberId: 'm2',
        authorName: 'Old',
        sourceOrigin: 'agent',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'kn_3',
        teamId: 't1',
        projectId: 'proj_mem',
        category: 'unity_convention',
        title: 'Deprecated Shader Note',
        content: 'Old deprecated note about shader testing.',
        tags: ['shader'],
        relatedFiles: [],
        pinned: false,
        authorMemberId: 'm2',
        authorName: 'Old',
        sourceOrigin: 'agent',
        createdAt: now,
        updatedAt: now,
      },
    ];

    mem.setKnowledgeLifecycle({
      projectId: 'proj_mem',
      knowledgeEntryId: 'kn_3',
      verificationStatus: 'deprecated',
    });

    const retrieved = mem.retrieveScopedSharedKnowledge({
      projectId: 'proj_mem',
      entries,
      prompt: 'Check Unity shader pipeline rules',
      limit: 5,
    });
    assert.ok(retrieved.every((r) => r.scope === 'shared_project_knowledge'));
    assert.equal(retrieved.some((r) => r.id === 'kn_3'), false);
    assert.equal(retrieved[0]?.id, 'kn_1');

    const dupes = mem.detectDuplicatesAndConflicts(entries, 0.3);
    assert.ok(dupes.some((d) => d.entryIdA === 'kn_1' && d.entryIdB === 'kn_2' && d.hasConflict));
  });
});

test('Phase 4-6: Model Gate bypasses deterministic ops, Router blocks high-impact downgrade, Safe Batch rejects writes, and Cache invalidates on state drift', () => {
  withTempDb(({ db }) => {
    const gateBypass = evaluateModelGateAndRoute({
      prompt: 'Validate Unity .meta import settings for HeroDash.png.meta',
      taskCategory: 'unity_integration',
      agentRole: 'unity',
      contextTokens: 200,
    });
    assert.equal(gateBypass.gateDecision, 'deterministic_bypass');
    assert.equal(gateBypass.selectedModel, 'none');

    const blockedDowngrade = evaluateModelGateAndRoute({
      prompt: 'Refactor multi-file combat migration',
      taskCategory: 'multi_file_change',
      agentRole: 'coding',
      contextTokens: 1500,
      preferredModel: 'gemini-2.5-flash',
    });
    assert.equal(blockedDowngrade.selectedModel, 'gemini-2.5-pro');
    assert.equal(blockedDowngrade.downgradeBlocked, true);

    const batch = executeSafeDeterministicBatch([
      {
        id: 'op1',
        operationName: 'meta',
        targetResource: 'Hero.png.meta',
        isStateChanging: false,
        requiresIndividualApproval: false,
        execute: () => inspectUnityMetaDeterministic('Hero.png.meta', 'guid: abc123\nTextureImporter:\n'),
      },
      {
        id: 'op2',
        operationName: 'meta',
        targetResource: 'Hero.png.meta',
        isStateChanging: false,
        requiresIndividualApproval: false,
        execute: () => inspectUnityMetaDeterministic('Hero.png.meta', 'guid: abc123\nTextureImporter:\n'),
      },
      {
        id: 'op3',
        operationName: 'write_file',
        targetResource: 'Player.cs',
        isStateChanging: true,
        requiresIndividualApproval: true,
        execute: () => ({ relativePath: 'Player.cs', guid: null, importerType: 'Write', spritePixelsPerUnit: null, filterMode: null, valid: true, issues: [] }),
      },
    ]);
    assert.equal(batch.batchedCount, 1);
    assert.equal(batch.deduplicatedCount, 1);
    assert.equal(batch.sequentialFallbackCount, 1);
    assert.equal(batch.rejectedBatchReasons.length, 1);

    const logSummary = filterUnityCompileLogDeterministic(
      'noise line 1\nAssets/Scripts/Player.cs(12,5): error CS0103: Missing symbol\nnoise line 2',
    );
    assert.equal(logSummary.errorCount, 1);
    assert.deepEqual(logSummary.affectedFiles, ['Assets/Scripts/Player.cs']);

    // Truthful Blender status
    const blender = getBlenderIntegrationStatus();
    assert.equal(blender.available, false);

    // State-fingerprinted cache MUST invalidate when file hashes drift
    const repo = new TokenRepository(db);
    const orch = new OrchestrationOptimizationService(repo);
    const first = orch.getOrComputeCachedAnalysis({
      projectId: 'proj_cache',
      cacheLevel: 'analysis',
      cacheKeySeed: 'player_analysis',
      fileHashes: { 'Player.cs': 'sha_v1' },
      gitHead: 'head1',
      analysisVersion: '1.0.0',
      compute: () => ({ v: 1 }),
    });
    assert.equal(first.cacheHit, false);

    const second = orch.getOrComputeCachedAnalysis({
      projectId: 'proj_cache',
      cacheLevel: 'analysis',
      cacheKeySeed: 'player_analysis',
      fileHashes: { 'Player.cs': 'sha_v1' },
      gitHead: 'head1',
      analysisVersion: '1.0.0',
      compute: () => ({ v: 999 }),
    });
    assert.equal(second.cacheHit, true);
    assert.equal(second.value.v, 1);

    const drifted = orch.getOrComputeCachedAnalysis({
      projectId: 'proj_cache',
      cacheLevel: 'analysis',
      cacheKeySeed: 'player_analysis',
      fileHashes: { 'Player.cs': 'sha_v2_modified' },
      gitHead: 'head2',
      analysisVersion: '1.0.0',
      compute: () => ({ v: 2 }),
    });
    assert.equal(drifted.cacheHit, false);
    assert.equal(drifted.value.v, 2);
  });
});

test('Phase 8-9: Permanent Token Benchmark preserves immutable baseline, defers Blender truthfully, meets all Part XIII targets, and exports reports', () => {
  withTempDb(({ db }) => {
    const service = new TokenEfficiencyService({
      db,
      appVersion: '1.2.0',
      workspaceRootDir: process.cwd(),
    });

    const snap = service.getWorkspaceSnapshot('proj_unity_bench_test');
    assert.ok(snap.baselineRun);
    assert.ok(snap.latestOptimizedRun);
    assert.ok(snap.comparison);
    assert.equal(snap.baselineRun.label, 'TOKEN_BENCHMARK_BASELINE');
    assert.equal(snap.baselineRun.isImmutable, true);

    // Attempting to overwrite immutable baseline must throw
    assert.throws(() => {
      service.benchmarkEngine.runSuite({
        projectId: 'proj_unity_bench_test',
        mode: 'baseline',
        label: 'TOKEN_BENCHMARK_BASELINE',
        isImmutable: true,
      });
    }, /Immutable benchmark baseline/);

    // Blender scenarios S04 and S05 must be truthfully deferred
    const s04 = snap.latestOptimizedRun.records.find((r) => r.scenarioId === 'S04_blender_modeling');
    const s05 = snap.latestOptimizedRun.records.find((r) => r.scenarioId === 'S05_blender_rigging_animation');
    assert.equal(s04?.taskOutcome, 'deferred');
    assert.equal(s05?.taskOutcome, 'deferred');

    // All Part XIII acceptance targets must pass with 0 critical safety regressions
    const cmp = snap.comparison;
    assert.equal(cmp.qualityGatesPassed, true);
    assert.equal(cmp.approvalCompliancePct, 100);
    assert.equal(cmp.criticalSafetyRegressions, 0);
    assert.ok(cmp.runtimeTotalSavingsPct >= 25, `Expected >=25% runtime savings, got ${cmp.runtimeTotalSavingsPct}%`);
    assert.ok(cmp.repeatedContextSavingsPct >= 50, `Expected >=50% repeated context cut, got ${cmp.repeatedContextSavingsPct}%`);
    assert.ok(cmp.unnecessaryModelCallReductionPct >= 30, `Expected >=30% model call cut, got ${cmp.unnecessaryModelCallReductionPct}%`);
    assert.ok(cmp.duplicateToolCallReductionPct >= 40, `Expected >=40% duplicate tool cut, got ${cmp.duplicateToolCallReductionPct}%`);
    assert.ok(cmp.devWorkflowProxySavingsPct >= 20, `Expected >=20% dev proxy cut, got ${cmp.devWorkflowProxySavingsPct}%`);

    for (const target of cmp.acceptanceTargets) {
      assert.equal(target.met, true, `Acceptance target failed: ${target.metric} (${target.measured})`);
    }

    const md = service.exportReport('proj_unity_bench_test', 'markdown');
    assert.ok(md.content.includes('TOKEN_BENCHMARK_BASELINE'));
    assert.ok(md.content.includes('QUALITY') || md.content.includes('Quality Gates'));

    const json = service.exportReport('proj_unity_bench_test', 'json');
    const parsed = JSON.parse(json.content) as { comparison: { qualityGatesPassed: boolean } };
    assert.equal(parsed.comparison.qualityGatesPassed, true);
  });
});

test('Phase 9 Migration Compatibility: Migration 011 upgrades an existing 001–010 SQLite database cleanly without losing existing data', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig-011-'));
  let dbOld: WorkspaceDatabase | null = null;
  let dbNew: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    const partialMigrations = path.join(tmpDir, 'migs');
    fs.mkdirSync(partialMigrations, { recursive: true });
    const fullMigrations = path.resolve(process.cwd(), 'backend/database/migrations');

    // Copy strictly canonical migrations 001..010 only (must exclude 011 and 012)
    const partialFiles = fs
      .readdirSync(fullMigrations)
      .filter((f) => {
        const match = CANONICAL_MIGRATION_FILENAME_REGEX.exec(f);
        if (!match) return false;
        const num = Number.parseInt(match[1], 10);
        return num >= 1 && num <= 10;
      })
      .sort();
    assert.equal(partialFiles.length, 10, `Expected exactly 10 partial migrations (001-010), got ${partialFiles.length}`);
    assert.equal(partialFiles.some((f) => f.startsWith('011_') || f.startsWith('012_')), false);
    for (const file of partialFiles) {
      fs.copyFileSync(path.join(fullMigrations, file), path.join(partialMigrations, file));
    }

    const dbPath = path.join(tmpDir, 'upgrade.sqlite');
    dbOld = new WorkspaceDatabase(dbPath, partialMigrations);
    const appliedBefore = dbOld
      .getConnection()
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: string }>;
    assert.deepEqual(
      appliedBefore.map((r) => r.version),
      partialFiles,
      'Pre-upgrade database must contain strictly migrations 001-010',
    );

    const now = new Date().toISOString();
    dbOld.upsertProject({
      id: 'proj_pre_011',
      name: 'Pre-011 Unity Project',
      rootPath: tmpDir,
      engineType: 'unity',
      engineVersion: '6000.0',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });
    const oldHandle = dbOld;
    dbOld = null;
    oldHandle.close();

    // Now apply full migrations including 011 (and 012)
    dbNew = new WorkspaceDatabase(dbPath, fullMigrations);
    const appliedAfter = dbNew
      .getConnection()
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: string }>;
    assert.ok(appliedAfter.some((r) => r.version === '011_token_efficiency_benchmark.sql'));
    const existing = dbNew.getProject('proj_pre_011');
    assert.equal(existing?.name, 'Pre-011 Unity Project');

    const service = new TokenEfficiencyService({ db: dbNew, workspaceRootDir: process.cwd() });
    const snap = service.getWorkspaceSnapshot('proj_pre_011');
    assert.ok(snap.baselineRun);
    assert.equal(snap.comparison?.qualityGatesPassed, true);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    cleanupTempResources(
      testError,
      [
        () => {
          if (dbNew) {
            const handle = dbNew;
            dbNew = null;
            handle.close();
          }
        },
        () => {
          if (dbOld) {
            const handle = dbOld;
            dbOld = null;
            handle.close();
          }
        },
      ],
      tmpDir,
    );
  }
});
