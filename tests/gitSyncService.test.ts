import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GitService, sanitizeGitRemoteDisplay } from '../backend/git/gitService';
import { GitAbortMergeSchema, GitPullSchema, GitPushSchema } from '../shared/ipcSchemas';

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function setupRepoWithIdentity(dir: string): void {
  git(['config', 'user.name', 'Test Developer'], dir);
  git(['config', 'user.email', 'dev@example.com'], dir);
}

test('sanitizeGitRemoteDisplay redacts embedded credentials without altering clean URLs', () => {
  assert.equal(
    sanitizeGitRemoteDisplay('https://alice:ghp_secret123@github.com/org/repo.git'),
    'https://***@github.com/org/repo.git',
  );
  assert.equal(
    sanitizeGitRemoteDisplay('https://github.com/org/repo.git'),
    'https://github.com/org/repo.git',
  );
});

test('Zod Git sync schemas enforce explicit user approval on Pull, Push, and Abort Merge', () => {
  assert.equal(GitPullSchema.safeParse({ projectId: 'p1', remoteName: 'origin' }).success, false);
  assert.equal(GitPullSchema.safeParse({ projectId: 'p1', remoteName: 'origin', approved: false }).success, false);
  assert.equal(GitPullSchema.safeParse({ projectId: 'p1', remoteName: 'origin', approved: true }).success, true);

  assert.equal(GitPushSchema.safeParse({ projectId: 'p1', remoteName: 'origin' }).success, false);
  assert.equal(GitPushSchema.safeParse({ projectId: 'p1', remoteName: 'origin', approved: true }).success, true);

  assert.equal(GitAbortMergeSchema.safeParse({ projectId: 'p1' }).success, false);
  assert.equal(GitAbortMergeSchema.safeParse({ projectId: 'p1', approved: true }).success, true);
});

test('GitService real remote sync: fetch, push with upstream, behind-remote guard, and safe pull with checkpoint', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-git-sync-'));
  const bareDir = path.join(tmpRoot, 'remote.git');
  const repoA = path.join(tmpRoot, 'repoA');
  const repoB = path.join(tmpRoot, 'repoB');
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(repoA, { recursive: true });

  const service = new GitService();
  try {
    git(['init', '--bare', '-b', 'main'], bareDir);

    await service.initRepository(repoA);
    setupRepoWithIdentity(repoA);
    fs.writeFileSync(path.join(repoA, 'README.md'), '# ChronoStride\nline 1\n', 'utf8');
    await service.commitFiles(repoA, 'Initial commit');
    await service.setRemoteUrl(repoA, 'origin', bareDir);

    // Push initial branch with upstream
    const pushInitial = await service.pushRemoteSafe(repoA, 'origin', true);
    assert.equal(pushInitial.status, 'success');
    assert.equal(pushInitial.repoState.remoteSync?.ahead, 0);
    assert.equal(pushInitial.repoState.remoteSync?.behind, 0);
    assert.equal(pushInitial.repoState.remoteSync?.hasUpstream, true);

    // Clone repoB from bare remote and push a new commit
    git(['clone', bareDir, repoB], tmpRoot);
    setupRepoWithIdentity(repoB);
    fs.writeFileSync(path.join(repoB, 'NOTES.md'), 'Remote update from teammate\n', 'utf8');
    await service.commitFiles(repoB, 'Add teammate notes');
    const pushB = await service.pushRemoteSafe(repoB, 'origin', true);
    assert.equal(pushB.status, 'success');

    // Repo A fetches and sees 1 commit behind
    const fetchA = await service.fetchRemote(repoA, 'origin');
    assert.equal(fetchA.status, 'success');
    assert.equal(fetchA.repoState.remoteSync?.behind, 1);

    // Repo A commits locally and tries to push while behind -> MUST be blocked
    fs.writeFileSync(path.join(repoA, 'LOCAL.md'), 'Local work\n', 'utf8');
    await service.commitFiles(repoA, 'Local work');
    const blockedPush = await service.pushRemoteSafe(repoA, 'origin', true);
    assert.equal(blockedPush.status, 'blocked');
    assert.match(blockedPush.message, /behind/i);

    // Repo A pulls safely -> creates non-destructive checkpoint and merges cleanly
    const { result: pullRes, checkpoint } = await service.pullRemoteSafe(repoA, 'proj_test', 'origin');
    assert.equal(pullRes.status, 'success');
    assert.ok(checkpoint, 'Expected pre-pull non-destructive checkpoint');
    assert.ok(checkpoint.checkpointRef.startsWith('refs/gamedev-ai/checkpoints/git_pull_'));
    assert.equal(fs.existsSync(path.join(repoA, 'NOTES.md')), true);
    assert.equal(fs.existsSync(path.join(repoA, 'LOCAL.md')), true);

    // Now Repo A can push cleanly
    const pushAfterPull = await service.pushRemoteSafe(repoA, 'origin', true);
    assert.equal(pushAfterPull.status, 'success');
    assert.equal(pushAfterPull.repoState.remoteSync?.ahead, 0);
    assert.equal(pushAfterPull.repoState.remoteSync?.behind, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GitService real merge conflict workflow: detect conflict, block unresolved markers, mark resolved, and abort merge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-git-conflict-'));
  const bareDir = path.join(tmpRoot, 'remote.git');
  const repoA = path.join(tmpRoot, 'repoA');
  const repoB = path.join(tmpRoot, 'repoB');
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(repoA, { recursive: true });

  const service = new GitService();
  try {
    git(['init', '--bare', '-b', 'main'], bareDir);
    await service.initRepository(repoA);
    setupRepoWithIdentity(repoA);
    fs.writeFileSync(path.join(repoA, 'config.txt'), 'speed=10\n', 'utf8');
    await service.commitFiles(repoA, 'Base config');
    await service.setRemoteUrl(repoA, 'origin', bareDir);
    await service.pushRemoteSafe(repoA, 'origin', true);

    // Clone repoB and push conflicting edit
    git(['clone', bareDir, repoB], tmpRoot);
    setupRepoWithIdentity(repoB);
    fs.writeFileSync(path.join(repoB, 'config.txt'), 'speed=20\n', 'utf8');
    await service.commitFiles(repoB, 'Remote speed=20');
    await service.pushRemoteSafe(repoB, 'origin', true);

    // Repo A makes conflicting local edit
    fs.writeFileSync(path.join(repoA, 'config.txt'), 'speed=15\n', 'utf8');
    await service.commitFiles(repoA, 'Local speed=15');

    // Pull triggers conflict
    const { result: conflictPull } = await service.pullRemoteSafe(repoA, 'proj_conflict', 'origin');
    assert.equal(conflictPull.status, 'conflict');
    assert.deepEqual(conflictPull.conflictFiles, ['config.txt']);
    assert.equal(conflictPull.repoState.hasMergeConflicts, true);
    assert.equal(conflictPull.repoState.mergeInProgress, true);

    // Marking resolved while markers still exist MUST be blocked
    const blockedResolve = await service.markConflictResolved(repoA, 'config.txt');
    assert.equal(blockedResolve.status, 'blocked');
    assert.match(blockedResolve.message, /conflict markers/i);

    // Abort merge restores clean pre-merge working tree
    const abortRes = await service.abortMergeSafe(repoA);
    assert.equal(abortRes.status, 'success');
    assert.equal(abortRes.repoState.hasMergeConflicts, false);
    assert.equal(abortRes.repoState.mergeInProgress, false);
    assert.equal(
      fs.readFileSync(path.join(repoA, 'config.txt'), 'utf8').replace(/\r\n/g, '\n'),
      'speed=15\n',
    );

    // Trigger conflict again, manually resolve markers, mark resolved, and commit
    const { result: conflictPull2 } = await service.pullRemoteSafe(repoA, 'proj_conflict', 'origin');
    assert.equal(conflictPull2.status, 'conflict');
    fs.writeFileSync(path.join(repoA, 'config.txt'), 'speed=18\n', 'utf8');
    const resolved = await service.markConflictResolved(repoA, 'config.txt');
    assert.equal(resolved.status, 'success');
    assert.equal(resolved.repoState.hasMergeConflicts, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
