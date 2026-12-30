import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GITHUB_UPDATE_REPO,
  buildVersionReleaseUrl,
  formatUpdateTransferBytes,
  isAllowedUpdateReleaseUrl,
  resolveUpdateDistribution,
} from '../shared/updateConfig';
import {
  AppUpdateCheckSchema,
  AppUpdateDownloadSchema,
  AppUpdateInstallSchema,
} from '../shared/ipcSchemas';

const rootDir = process.cwd();

test('Phase A: electron-builder.json configures GitHub Releases publish and NSIS differential blockmaps', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'electron/electron-builder.json'), 'utf8');
  const cfg = JSON.parse(raw) as {
    publish?: Array<{
      provider?: string;
      owner?: string;
      repo?: string;
      releaseType?: string;
      vPrefixedTagName?: boolean;
    }>;
    nsis?: {
      artifactName?: string;
      differentialPackage?: boolean;
      oneClick?: boolean;
    };
    portable?: {
      artifactName?: string;
    };
  };

  assert.ok(Array.isArray(cfg.publish) && cfg.publish.length >= 1, 'publish array must be configured');
  const gh = cfg.publish[0];
  assert.equal(gh.provider, 'github');
  assert.equal(gh.owner, GITHUB_UPDATE_REPO.owner);
  assert.equal(gh.repo, GITHUB_UPDATE_REPO.repo);
  assert.equal(gh.releaseType, 'release');
  assert.equal(gh.vPrefixedTagName, true);

  assert.equal(cfg.nsis?.differentialPackage, true);
  assert.equal(cfg.nsis?.oneClick, false);
  assert.ok(!cfg.nsis?.artifactName?.includes(' '), 'NSIS artifactName should not contain spaces');
  assert.ok(!cfg.portable?.artifactName?.includes(' '), 'Portable artifactName should not contain spaces');
});

test('Phase A: package.json declares electron-updater and matching GitHub repository URL', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw) as {
    repository?: { type?: string; url?: string };
    dependencies?: Record<string, string>;
  };

  assert.ok(pkg.dependencies?.['electron-updater'], 'electron-updater must be installed in dependencies');
  assert.equal(pkg.repository?.type, 'git');
  assert.equal(
    pkg.repository?.url,
    `https://github.com/${GITHUB_UPDATE_REPO.owner}/${GITHUB_UPDATE_REPO.repo}.git`,
  );
});

test('Phase A: isAllowedUpdateReleaseUrl strictly allowlists this repository releases over HTTPS', () => {
  assert.equal(isAllowedUpdateReleaseUrl(GITHUB_UPDATE_REPO.releasesUrl), true);
  assert.equal(isAllowedUpdateReleaseUrl(GITHUB_UPDATE_REPO.latestReleaseUrl), true);
  assert.equal(isAllowedUpdateReleaseUrl(buildVersionReleaseUrl('1.2.1')), true);
  assert.equal(isAllowedUpdateReleaseUrl(buildVersionReleaseUrl('v1.3.0-beta.1')), true);

  // Reject unsafe or external URLs
  assert.equal(
    isAllowedUpdateReleaseUrl('http://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases'),
    false,
  );
  assert.equal(
    isAllowedUpdateReleaseUrl('https://github.com/evil-owner/GameDev-AI-Workspace-Source-code/releases'),
    false,
  );
  assert.equal(
    isAllowedUpdateReleaseUrl('https://evil-github.com/Link8349/GameDev-AI-Workspace-Source-code/releases'),
    false,
  );
  assert.equal(isAllowedUpdateReleaseUrl('javascript:alert(1)'), false);
  assert.equal(buildVersionReleaseUrl('bad/../../url'), GITHUB_UPDATE_REPO.latestReleaseUrl);
});

test('Phase A: resolveUpdateDistribution distinguishes NSIS installed, Portable, Dev, and Browser Preview', () => {
  const nsis = resolveUpdateDistribution({
    isElectron: true,
    isPackaged: true,
    platform: 'win32',
    portableExecutableDir: null,
  });
  assert.equal(nsis.distribution, 'nsis_installed');
  assert.equal(nsis.autoUpdateSupported, true);

  const portable = resolveUpdateDistribution({
    isElectron: true,
    isPackaged: true,
    platform: 'win32',
    portableExecutableDir: 'D:\\PortableApps\\GameDev',
  });
  assert.equal(portable.distribution, 'windows_portable');
  assert.equal(portable.autoUpdateSupported, false);

  const dev = resolveUpdateDistribution({
    isElectron: true,
    isPackaged: false,
    platform: 'win32',
  });
  assert.equal(dev.distribution, 'dev_unpacked');
  assert.equal(dev.autoUpdateSupported, false);

  const browser = resolveUpdateDistribution({
    isElectron: false,
    isPackaged: false,
    platform: 'web',
  });
  assert.equal(browser.distribution, 'browser_preview');
  assert.equal(browser.autoUpdateSupported, false);
});

test('Phase A: Update Zod schemas enforce explicit human approval on download and install', () => {
  assert.deepEqual(AppUpdateCheckSchema.parse({}), { manual: true });
  assert.deepEqual(AppUpdateCheckSchema.parse({ manual: false }), { manual: false });

  assert.equal(AppUpdateDownloadSchema.safeParse({}).success, false);
  assert.equal(AppUpdateDownloadSchema.safeParse({ approved: false }).success, false);
  assert.equal(AppUpdateDownloadSchema.safeParse({ approved: true }).success, true);

  assert.equal(AppUpdateInstallSchema.safeParse({}).success, false);
  assert.equal(AppUpdateInstallSchema.safeParse({ approved: false }).success, false);
  const parsedInstall = AppUpdateInstallSchema.parse({ approved: true });
  assert.equal(parsedInstall.approved, true);
  assert.equal(parsedInstall.mode, 'restart_now');
  assert.equal(parsedInstall.createDbBackup, true);

  assert.equal(formatUpdateTransferBytes(512), '512 B');
  assert.equal(formatUpdateTransferBytes(2048), '2.0 KB');
  assert.equal(formatUpdateTransferBytes(5 * 1024 * 1024), '5.0 MB');
});
