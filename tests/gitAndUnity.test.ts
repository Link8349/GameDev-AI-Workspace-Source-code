import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitService } from '../backend/git/gitService';
import { UnityProjectAdapter } from '../integrations/unity/unityAdapter';

test('GitService creates non-destructive checkpoints preserving uncommitted user changes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-git-'));
  const git = new GitService();

  try {
    await git.initRepository(tmpDir);
    execFileSync('git', ['config', 'user.email', 'dev@local.test'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.name', 'Dev'], { cwd: tmpDir });

    fs.mkdirSync(path.join(tmpDir, 'Assets/Scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Player.cs'), 'class Player { int v = 1; }\n');
    await git.commitFiles(tmpDir, 'Initial commit');

    // User makes uncommitted local edit that MUST NOT be discarded or staged by checkpointing
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Player.cs'), 'class Player { int v = 2; /* user wip */ }\n');

    const ckpt = await git.createNonDestructiveCheckpoint(
      'proj_git',
      tmpDir,
      'task_42',
      ['Assets/Scripts/Enemy.cs'],
      'Before adding enemy prototype',
    );
    assert.ok(ckpt !== null);
    assert.equal(ckpt.hadUncommittedUserChanges, true);
    assert.equal(ckpt.checkpointRef, 'refs/gamedev-ai/checkpoints/task_42');

    // Verify user's uncommitted edit is still intact on disk
    assert.equal(
      fs.readFileSync(path.join(tmpDir, 'Assets/Scripts/Player.cs'), 'utf8'),
      'class Player { int v = 2; /* user wip */ }\n',
    );

    // Verify branch creation and switching work safely
    await git.createBranch(tmpDir, 'feat/ai-prototype', true);
    const state = await git.getRepoState(tmpDir);
    assert.equal(state.currentBranch, 'feat/ai-prototype');
    assert.equal(state.changedFiles.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UnityProjectAdapter detects Unity structure, version, render pipeline, scripts, scenes, and asmdefs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-unity-'));
  const unity = new UnityProjectAdapter();

  try {
    fs.mkdirSync(path.join(tmpDir, 'Assets/Scripts'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'Assets/Scenes'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'Packages'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'ProjectSettings'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: 6000.0.28f1\n');
    fs.writeFileSync(
      path.join(tmpDir, 'Packages/manifest.json'),
      JSON.stringify({
        dependencies: {
          'com.unity.render-pipelines.universal': '17.0.3',
          'com.unity.inputsystem': '1.11.2',
        },
      }),
    );
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Motor.cs'), 'using UnityEngine;');
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Game.asmdef'), '{"name":"Game"}');
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scenes/Main.unity'), '%YAML 1.1');

    assert.equal(unity.detect(tmpDir), true);
    const info = unity.inspect(tmpDir);
    assert.equal(info.engineType, 'unity');
    assert.equal(info.engineVersion, '6000.0.28f1');
    assert.equal(info.unitySummary?.renderPipeline, 'URP');
    assert.equal(info.unitySummary?.scriptCount, 1);
    assert.equal(info.unitySummary?.sceneCount, 1);
    assert.deepEqual(info.unitySummary?.asmdefFiles, ['Assets/Scripts/Game.asmdef']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
