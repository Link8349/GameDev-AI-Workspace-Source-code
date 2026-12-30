import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AppUpdateState } from '../shared/types';
import {
  evaluateUpdateInstallSafety,
  formatDistributionLabel,
  formatSigningStatusLabel,
  getTopBarUpdateBadge,
} from '../src/utils/appUpdateSafety';

function makeState(overrides: Partial<AppUpdateState> = {}): AppUpdateState {
  return {
    status: 'idle',
    distribution: 'nsis_installed',
    autoUpdateSupported: true,
    currentVersion: '1.2.0',
    availableVersion: null,
    releaseName: null,
    releaseDate: null,
    releaseNotes: null,
    releaseUrl: 'https://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases',
    codeSigningStatus: 'unsigned_qa',
    downloadProgress: null,
    backupPathBeforeInstall: null,
    lastCheckedAt: null,
    statusMessage: 'Ready to check for updates.',
    errorMessage: null,
    ...overrides,
  };
}

test('evaluateUpdateInstallSafety passes when workspace has no unsaved or active work', () => {
  const res = evaluateUpdateInstallSafety({
    dirtyFiles: [],
    activeAgentRun: false,
    activeExecutionTaskCount: 0,
    activeUnityJobCount: 0,
    gitMergeInProgress: false,
  });
  assert.equal(res.canRestartSafely, true);
  assert.equal(res.blockers.length, 0);
});

test('evaluateUpdateInstallSafety blocks immediate restart for unsaved files, active tasks, and Git merge conflicts', () => {
  const res = evaluateUpdateInstallSafety({
    dirtyFiles: ['a.cs', 'b.cs', 'c.cs', 'd.cs'],
    activeAgentRun: true,
    activeExecutionTaskCount: 2,
    activeUnityJobCount: 1,
    gitMergeInProgress: true,
  });
  assert.equal(res.canRestartSafely, false);
  assert.equal(res.blockers.length, 5);

  const kinds = res.blockers.map((b) => b.kind);
  assert.deepEqual(kinds, [
    'unsaved_files',
    'active_agent',
    'active_execution',
    'active_unity',
    'git_merge',
  ]);
  assert.match(res.blockers[0].detail, /\+1 more/);
});

test('getTopBarUpdateBadge maps all updater statuses to compact, accurate indicators', () => {
  assert.equal(getTopBarUpdateBadge(null).label, 'Updates');

  const checking = getTopBarUpdateBadge(makeState({ status: 'checking' }));
  assert.equal(checking.spinning, true);
  assert.equal(checking.tone, 'info');

  const avail = getTopBarUpdateBadge(makeState({ status: 'available', availableVersion: '1.3.0' }));
  assert.equal(avail.label, 'Update v1.3.0');
  assert.equal(avail.highlightDot, true);
  assert.equal(avail.tone, 'attention');

  const dl = getTopBarUpdateBadge(
    makeState({
      status: 'downloading',
      downloadProgress: { percent: 64.7, bytesPerSecond: 1024000, transferredBytes: 650, totalBytes: 1000 },
    }),
  );
  assert.equal(dl.label, 'Downloading 65%');
  assert.equal(dl.compactLabel, '65%');
  assert.equal(dl.spinning, true);

  const ready = getTopBarUpdateBadge(makeState({ status: 'downloaded', availableVersion: '1.3.0' }));
  assert.equal(ready.label, 'Restart to Update');
  assert.equal(ready.tone, 'ready');
  assert.equal(ready.highlightDot, true);

  const err = getTopBarUpdateBadge(makeState({ status: 'error', errorMessage: 'Network offline' }));
  assert.equal(err.tone, 'error');
  assert.match(err.tooltip, /Network offline/);

  const upToDate = getTopBarUpdateBadge(makeState({ status: 'not_available', currentVersion: '1.2.0' }));
  assert.equal(upToDate.label, 'v1.2.0');
  assert.equal(upToDate.tone, 'neutral');
});

test('distribution and signing labels remain clear and honest', () => {
  assert.equal(formatDistributionLabel('nsis_installed'), 'Installed Windows 11 Setup');
  assert.equal(formatDistributionLabel('windows_portable'), 'Windows Portable (.exe)');
  assert.equal(formatDistributionLabel('browser_preview'), 'Browser Preview');
  assert.equal(formatDistributionLabel('dev_unpacked'), 'Unpackaged Dev Build');

  assert.equal(formatSigningStatusLabel('signed'), 'Authenticode Signed');
  assert.equal(formatSigningStatusLabel('unsigned_qa'), 'Unsigned QA Build');
  assert.equal(formatSigningStatusLabel('unknown'), 'Signing Status Unverified');
});

test('Help documentation and USER_GUIDE.md include synchronized Tutorial 15 Git Remote Sync guide and Desktop Updates docs', () => {
  const helpSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/HelpDocumentationWorkspace.tsx'),
    'utf-8',
  );
  const guideMd = fs.readFileSync(path.join(process.cwd(), 'docs/USER_GUIDE.md'), 'utf-8');

  // Tutorial 15 + navigation in HelpDocumentationWorkspace.tsx
  assert.match(helpSrc, /id:\s*'tutorial-15'/);
  assert.match(helpSrc, /Full Git Remote Sync, Selective Commits & Conflict Resolution/);
  assert.match(helpSrc, /Tutorials \(1–15\)/);
  assert.match(helpSrc, /jumpToTopic\('tutorial-15'\)/);
  assert.match(helpSrc, /Git Sync Guide/);
  assert.match(helpSrc, /Desktop Updates Modal/);
  assert.match(helpSrc, /Abort Merge/);

  // Synchronized Tutorial 15 + navigation + troubleshooting + Auto-Updater status in docs/USER_GUIDE.md
  assert.match(guideMd, /Tutorials 1–15/);
  assert.match(guideMd, /### Tutorial 15: Full Git Remote Sync, Selective Commits, and Conflict Resolution/);
  assert.match(guideMd, /Git Sync Guide \(Tutorial 15\)/);
  assert.match(guideMd, /Desktop Updates Modal/);
  assert.match(guideMd, /Git `Push` blocked while behind remote/);
  assert.match(guideMd, /Git `Resolved` rejected on conflicted file/);
  assert.match(guideMd, /Desktop Auto-Updater \(Windows 11\)/);
});
