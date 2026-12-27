import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractImageBase64FromInteraction,
  GeminiCloudImageProvider,
} from '../backend/animation/cloudProviderLayer';
import { parseGeminiStreamLine } from '../backend/agent/geminiAdapter';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { RecoveryService } from '../backend/history/recoveryService';

test('BUG-1 Regression: GeminiCloudImageProvider uses gemini-4-image and extracts output_image, steps, and legacy outputs', () => {
  const provider = new GeminiCloudImageProvider();
  const desc = provider.getDescriptor();
  assert.equal(desc.modelId, 'gemini-4-image');

  assert.equal(
    extractImageBase64FromInteraction({ output_image: { data: 'iVBORw0KGgoAAAANSUhEUg==' } }),
    'iVBORw0KGgoAAAANSUhEUg==',
  );
  assert.equal(
    extractImageBase64FromInteraction({ output_image: 'rawBase64String==' }),
    'rawBase64String==',
  );
  assert.equal(
    extractImageBase64FromInteraction({
      steps: [{ type: 'model_output', content: [{ type: 'image', data: 'fromStepsBase64==' }] }],
    }),
    'fromStepsBase64==',
  );
  assert.equal(
    extractImageBase64FromInteraction({
      outputs: [{ type: 'image', data: 'fromLegacyOutputs==' }],
    }),
    'fromLegacyOutputs==',
  );
  assert.equal(extractImageBase64FromInteraction({}), null);
});

test('BUG-2 Regression: parseGeminiStreamLine parses JSON session_id, assistant message, tool_use, and plain text lines', () => {
  const sessionMsg = parseGeminiStreamLine(
    JSON.stringify({ session_id: 'sess_abc', type: 'message', role: 'assistant', content: 'Hello Unity!' }),
  );
  assert.equal(sessionMsg?.sessionId, 'sess_abc');
  assert.equal(sessionMsg?.deltaText, 'Hello Unity!');

  const toolMsg = parseGeminiStreamLine(
    JSON.stringify({ type: 'tool_use', tool_name: 'read_file', path: 'Assets/Scripts/Player.cs' }),
  );
  assert.equal(toolMsg?.toolEvent?.toolName, 'read_file');

  const plain = parseGeminiStreamLine('Plain trailing line without newline');
  assert.equal(plain?.deltaText, 'Plain trailing line without newline\n');
  assert.equal(parseGeminiStreamLine('   '), null);
});

test('BUG-5 Regression: RecoveryService captures and restores binary PNG assets bit-for-bit losslessly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-binary-snap-'));
  let db: WorkspaceDatabase | null = null;
  try {
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
    db = new WorkspaceDatabase(dbPath, migrationsDir);
    const projectRoot = path.join(tmpDir, 'unity-proj');
    fs.mkdirSync(path.join(projectRoot, 'Assets/Art'), { recursive: true });

    const now = new Date().toISOString();
    db.upsertProject({
      id: 'proj_bin_test',
      name: 'Binary Snapshot Test',
      rootPath: projectRoot,
      engineType: 'unity',
      engineVersion: '6000.0',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });

    db.createTask({
      id: 'task_bin_1',
      projectId: 'proj_bin_test',
      conversationId: null,
      title: 'Binary asset snapshot test',
      status: 'in_progress',
      createdAt: now,
    });

    const binaryPath = path.join(projectRoot, 'Assets/Art/sprite.png');
    // Real PNG header + non-UTF8 bytes (0x89, 0xFF, 0xFE, 0x00, 0x80) that UTF-8 decoding would corrupt
    const originalBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28]);
    fs.writeFileSync(binaryPath, originalBytes);

    const recovery = new RecoveryService(db);
    const snap = recovery.capturePreChangeSnapshot('proj_bin_test', projectRoot, 'task_bin_1', 'Assets/Art/sprite.png', null);

    // Overwrite/delete the binary file
    fs.rmSync(binaryPath);
    assert.equal(fs.existsSync(binaryPath), false);

    // Restore from snapshot and assert exact byte-for-byte identity
    recovery.restoreFileSnapshot(projectRoot, snap.id);
    const restoredBytes = fs.readFileSync(binaryPath);
    assert.deepEqual(restoredBytes, originalBytes);
  } finally {
    try {
      db?.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
