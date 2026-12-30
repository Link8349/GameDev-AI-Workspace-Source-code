import type { AppUpdateDistribution } from './types';

export const GITHUB_UPDATE_REPO = {
  owner: 'Link8349',
  repo: 'GameDev-AI-Workspace-Source-code',
  repoUrl: 'https://github.com/Link8349/GameDev-AI-Workspace-Source-code',
  releasesUrl: 'https://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases',
  latestReleaseUrl: 'https://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases/latest',
} as const;

export const APP_UPDATE_CHECK_INITIAL_DELAY_MS = 15_000;
export const APP_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

/**
 * Strictly allowlists GitHub Releases URLs for this exact repository so no
 * untrusted release metadata can redirect users to an external host.
 */
export function isAllowedUpdateReleaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    const expectedPrefix = `/${GITHUB_UPDATE_REPO.owner}/${GITHUB_UPDATE_REPO.repo}/releases`;
    return (
      parsed.pathname === expectedPrefix ||
      parsed.pathname.startsWith(`${expectedPrefix}/`)
    );
  } catch {
    return false;
  }
}

export function buildVersionReleaseUrl(version: string | null | undefined): string {
  const clean = (version ?? '').trim().replace(/^v/i, '');
  if (!clean || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    return GITHUB_UPDATE_REPO.latestReleaseUrl;
  }
  return `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v${clean}`;
}

/**
 * Classifies how the current app instance is running and whether electron-updater
 * in-place differential updates are supported.
 */
export function resolveUpdateDistribution(input: {
  isElectron: boolean;
  isPackaged: boolean;
  platform: string;
  portableExecutableDir?: string | null;
}): {
  distribution: AppUpdateDistribution;
  autoUpdateSupported: boolean;
  reason: string;
} {
  if (!input.isElectron) {
    return {
      distribution: 'browser_preview',
      autoUpdateSupported: false,
      reason: 'Automatic desktop updates apply only to the installed Windows 11 Electron app.',
    };
  }
  if (!input.isPackaged) {
    return {
      distribution: 'dev_unpacked',
      autoUpdateSupported: false,
      reason: 'Running from an unpackaged development build; automatic updates are disabled.',
    };
  }
  if (input.platform !== 'win32') {
    return {
      distribution: 'dev_unpacked',
      autoUpdateSupported: false,
      reason: 'Automatic updates are currently configured for Windows 11 (x64) releases only.',
    };
  }
  if (input.portableExecutableDir && input.portableExecutableDir.trim().length > 0) {
    return {
      distribution: 'windows_portable',
      autoUpdateSupported: false,
      reason:
        'Portable .exe builds cannot self-update in place. Download the latest release from GitHub or switch to the Windows Setup installer for automatic updates.',
    };
  }
  return {
    distribution: 'nsis_installed',
    autoUpdateSupported: true,
    reason: 'Installed Windows 11 desktop build ready for GitHub Releases differential updates.',
  };
}

export function formatUpdateTransferBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}
