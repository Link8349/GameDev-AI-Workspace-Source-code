import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DesktopUpdateService,
  compareSemver,
  createPreUpdateDatabaseBackup,
  detectCodeSigningStatus,
  normalizeReleaseNotes,
  type ElectronAutoUpdaterLike,
  type ElectronUpdateInfoLike,
} from '../electron/main/updateService';
import { GITHUB_UPDATE_REPO } from '../shared/updateConfig';
import type { AppUpdateState } from '../shared/types';

class FakeElectronAutoUpdater extends EventEmitter implements ElectronAutoUpdaterLike {
  public autoDownload = true;
  public autoInstallOnAppQuit = true;
  public allowPrerelease = true;
  public checkCalls = 0;
  public downloadCalls = 0;
  public quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = [];
  public nextInfo: ElectronUpdateInfoLike | null = null;
  public failCheckWith: Error | null = null;

  public async checkForUpdates(): Promise<unknown> {
    this.checkCalls += 1;
    this.emit('checking-for-update');
    if (this.failCheckWith) {
      throw this.failCheckWith;
    }
    if (this.nextInfo) {
      this.emit('update-available', this.nextInfo);
    } else {
      this.emit('update-not-available', { version: '1.2.0' });
    }
    return null;
  }

  public async downloadUpdate(): Promise<unknown> {
    this.downloadCalls += 1;
    this.emit('download-progress', {
      percent: 42.34,
      bytesPerSecond: 2_400_000,
      transferred: 25_000_000,
      total: 59_000_000,
    });
    this.emit('update-downloaded', this.nextInfo ?? { version: '1.2.1' });
    return null;
  }

  public quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter });
  }
}

test('Phase B: NSIS full update lifecycle streams progress, enforces approvals, and creates pre-update SQLite backup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-updater-nsis-'));
  try {
    const dbPath = path.join(tmpDir, 'workspace.db');
    const walPath = `${dbPath}-wal`;
    fs.writeFileSync(dbPath, 'SQLITE_TEST_PAYLOAD_V1');
    fs.writeFileSync(walPath, 'WAL_PAYLOAD_V1');

    const resourcesDir = path.join(tmpDir, 'resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    fs.writeFileSync(
      path.join(resourcesDir, 'app-update.yml'),
      'provider: github\nowner: Link8349\nrepo: GameDev-AI-Workspace-Source-code\n',
    );

    const fakeUpdater = new FakeElectronAutoUpdater();
    fakeUpdater.nextInfo = {
      version: '1.2.1',
      releaseName: 'GameDev AI Workspace v1.2.1',
      releaseDate: '2026-12-30T10:00:00.000Z',
      releaseNotes: '<p>Bug fixes</p><ul><li>Faster Git sync</li><li>Cleaner Agent card</li></ul>',
    };

    let shutdownPrepared = false;
    const observedStates: AppUpdateState[] = [];

    const service = new DesktopUpdateService({
      currentVersion: '1.2.0',
      isPackaged: true,
      platform: 'win32',
      portableExecutableDir: null,
      databasePath: dbPath,
      backupDir: path.join(tmpDir, 'backups'),
      resourcesPath: resourcesDir,
      updater: fakeUpdater,
      onPrepareShutdown: async () => {
        shutdownPrepared = true;
      },
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });

    // Security defaults: never auto-download or silently install on quit before approval
    assert.equal(fakeUpdater.autoDownload, false);
    assert.equal(fakeUpdater.autoInstallOnAppQuit, false);
    assert.equal(service.getState().distribution, 'nsis_installed');
    assert.equal(service.getState().autoUpdateSupported, true);
    assert.equal(service.getState().codeSigningStatus, 'unsigned_qa');

    service.onStateChange((st) => observedStates.push(st));

    // Step 1: Check for updates
    const afterCheck = await service.checkForUpdates(true);
    assert.equal(afterCheck.status, 'available');
    assert.equal(afterCheck.availableVersion, '1.2.1');
    assert.equal(afterCheck.releaseNotes, 'Bug fixes\n\n- Faster Git sync\n- Cleaner Agent card');
    assert.equal(
      afterCheck.releaseUrl,
      `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v1.2.1`,
    );

    // Step 2: Explicit approval required for download
    await assert.rejects(
      () => service.downloadUpdate({ approved: false as unknown as true }),
      /Explicit user approval/,
    );

    const afterDownload = await service.downloadUpdate({ approved: true });
    assert.equal(afterDownload.status, 'downloaded');
    assert.ok(
      observedStates.some((s) => s.status === 'downloading' && s.downloadProgress?.percent === 42.3),
      'must emit live download progress state',
    );

    // Step 3: Explicit approval required for install
    await assert.rejects(
      () => service.installUpdate({ approved: false as unknown as true }),
      /Explicit user approval/,
    );

    // Install on quit first creates SQLite backup + enables autoInstallOnAppQuit
    const quitInstall = await service.installUpdate({
      approved: true,
      mode: 'install_on_quit',
      createDbBackup: true,
    });
    assert.equal(quitInstall.accepted, true);
    assert.ok(quitInstall.backupPath && fs.existsSync(quitInstall.backupPath));
    assert.equal(fs.readFileSync(quitInstall.backupPath, 'utf8'), 'SQLITE_TEST_PAYLOAD_V1');
    assert.equal(fs.existsSync(`${quitInstall.backupPath}-wal`), true);
    assert.equal(fakeUpdater.autoInstallOnAppQuit, true);

    // Restart now invokes shutdown hook + quitAndInstall cleanly
    const restartInstall = await service.installUpdate({
      approved: true,
      mode: 'restart_now',
      createDbBackup: true,
    });
    assert.equal(restartInstall.accepted, true);
    assert.equal(service.getState().status, 'installing');

    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(shutdownPrepared, true);
    assert.equal(fakeUpdater.quitAndInstallCalls.length, 1);
    assert.deepEqual(fakeUpdater.quitAndInstallCalls[0], { isSilent: false, isForceRunAfter: true });

    service.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase B: Portable build checks GitHub Releases honestly, blocks self-install, and allowlists external URLs', async () => {
  const openedUrls: string[] = [];
  const service = new DesktopUpdateService({
    currentVersion: '1.2.0',
    isPackaged: true,
    platform: 'win32',
    portableExecutableDir: 'C:\\Portable\\GameDev',
    databasePath: '/nonexistent/workspace.db',
    fetchLatestRelease: async () => ({
      tagName: 'v1.3.0',
      name: 'Release v1.3.0',
      body: 'New features',
      publishedAt: '2026-12-30T11:00:00Z',
      htmlUrl: `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v1.3.0`,
    }),
    openExternalUrl: async (url) => {
      openedUrls.push(url);
    },
  });

  assert.equal(service.getState().distribution, 'windows_portable');
  assert.equal(service.getState().autoUpdateSupported, false);

  const checked = await service.checkForUpdates(true);
  assert.equal(checked.status, 'available');
  assert.equal(checked.availableVersion, '1.3.0');
  assert.equal(checked.autoUpdateSupported, false);

  await assert.rejects(
    () => service.downloadUpdate({ approved: true }),
    /Portable builds cannot download self-installing updates/,
  );

  // Allowlist check: untrusted URL falls back to official repo releases URL
  const openedEvil = await service.openReleasePage('https://evil.example.com/malware.exe');
  assert.equal(openedEvil.opened, true);
  assert.equal(openedEvil.url, GITHUB_UPDATE_REPO.releasesUrl);

  const openedValid = await service.openReleasePage();
  assert.equal(openedValid.url, `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v1.3.0`);
  assert.deepEqual(openedUrls, [
    GITHUB_UPDATE_REPO.releasesUrl,
    `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v1.3.0`,
  ]);
  service.dispose();
});

test('Phase B: helpers compare SemVer, sanitize HTML release notes, detect code signing, and handle dev builds', () => {
  assert.ok(compareSemver('1.2.1', '1.2.0') > 0);
  assert.ok(compareSemver('1.2.0', '1.2.1') < 0);
  assert.equal(compareSemver('v1.2.0', '1.2.0'), 0);
  assert.ok(compareSemver('1.3.0', '1.3.0-beta.1') > 0);

  assert.equal(
    normalizeReleaseNotes('<script>alert(1)</script><p>Line 1</p><br/><li>Item A</li>'),
    'alert(1)Line 1\n\n- Item A',
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-signing-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'app-update.yml'),
      'provider: github\npublisherName:\n  - GameDev AI Studio LLC\n',
    );
    assert.equal(detectCodeSigningStatus(true, tmpDir), 'signed');
    assert.equal(detectCodeSigningStatus(false, tmpDir), 'unsigned_qa');
    assert.equal(
      createPreUpdateDatabaseBackup({
        databasePath: path.join(tmpDir, 'missing.db'),
        backupDir: path.join(tmpDir, 'backups'),
        targetVersion: '1.2.1',
      }),
      null,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const devService = new DesktopUpdateService({
    currentVersion: '1.2.0',
    isPackaged: false,
    platform: 'win32',
    databasePath: '/tmp/workspace.db',
  });
  assert.equal(devService.getState().status, 'unsupported');
  assert.equal(devService.getState().distribution, 'dev_unpacked');
  devService.dispose();
});
