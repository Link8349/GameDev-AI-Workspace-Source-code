import fs from 'node:fs';
import path from 'node:path';
import type {
  AppUpdateDownloadInput,
  AppUpdateInstallInput,
  AppUpdateInstallResult,
  AppUpdateProgress,
  AppUpdateState,
} from '../../shared/types';
import {
  APP_UPDATE_CHECK_INITIAL_DELAY_MS,
  APP_UPDATE_CHECK_INTERVAL_MS,
  GITHUB_UPDATE_REPO,
  buildVersionReleaseUrl,
  isAllowedUpdateReleaseUrl,
  resolveUpdateDistribution,
} from '../../shared/updateConfig';

export interface ElectronUpdateInfoLike {
  version: string;
  releaseName?: string | null;
  releaseDate?: string | null;
  releaseNotes?: string | Array<{ version: string; note: string | null }> | null;
}

export interface ElectronDownloadProgressLike {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export interface ElectronAutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease?: boolean;
  on(event: 'checking-for-update', listener: () => void): unknown;
  on(event: 'update-available', listener: (info: ElectronUpdateInfoLike) => void): unknown;
  on(event: 'update-not-available', listener: (info: ElectronUpdateInfoLike) => void): unknown;
  on(event: 'download-progress', listener: (progress: ElectronDownloadProgressLike) => void): unknown;
  on(event: 'update-downloaded', listener: (info: ElectronUpdateInfoLike) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface GithubLatestReleaseInfo {
  tagName: string;
  name: string | null;
  body: string | null;
  publishedAt: string | null;
  htmlUrl: string;
}

export interface UpdateServiceOptions {
  currentVersion: string;
  isPackaged: boolean;
  platform: string;
  portableExecutableDir?: string | null;
  databasePath: string;
  backupDir?: string;
  resourcesPath?: string | null;
  updater?: ElectronAutoUpdaterLike | null;
  fetchLatestRelease?: () => Promise<GithubLatestReleaseInfo | null>;
  onPrepareShutdown?: () => Promise<void>;
  openExternalUrl?: (url: string) => Promise<void>;
  now?: () => Date;
}

type StateListener = (state: AppUpdateState) => void;

/**
 * Strips HTML tags from GitHub/electron-updater release notes so only plain text
 * is ever passed to the renderer.
 */
export function normalizeReleaseNotes(
  raw: string | Array<{ version: string; note: string | null }> | null | undefined,
): string | null {
  if (!raw) return null;
  let text: string;
  if (Array.isArray(raw)) {
    text = raw
      .map((entry) => {
        const note = (entry.note ?? '').trim();
        return note ? `v${entry.version}\n${note}` : `v${entry.version}`;
      })
      .join('\n\n');
  } else {
    text = String(raw);
  }
  const stripped = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return stripped.length > 0 ? stripped.slice(0, 8000) : null;
}

/**
 * Compares two SemVer strings (e.g., "1.2.1" vs "1.2.0").
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/i, '');
    const [core, pre] = clean.split('-', 2);
    const parts = core.split('.').map((p) => Number.parseInt(p, 10) || 0);
    return {
      major: parts[0] ?? 0,
      minor: parts[1] ?? 0,
      patch: parts[2] ?? 0,
      pre: pre ?? '',
    };
  };
  const va = parse(a);
  const vb = parse(b);
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;
  if (va.pre === vb.pre) return 0;
  if (!va.pre) return 1;
  if (!vb.pre) return -1;
  return va.pre.localeCompare(vb.pre);
}

/**
 * Inspects resources/app-update.yml when packaged to determine whether the build
 * has an Authenticode publisherName configured for signature verification.
 */
export function detectCodeSigningStatus(
  isPackaged: boolean,
  resourcesPath?: string | null,
): 'signed' | 'unsigned_qa' | 'unknown' {
  if (!isPackaged || !resourcesPath) return 'unsigned_qa';
  const updateYmlPath = path.join(resourcesPath, 'app-update.yml');
  try {
    if (!fs.existsSync(updateYmlPath)) return 'unknown';
    const content = fs.readFileSync(updateYmlPath, 'utf8');
    if (/^\s*publisherName\s*:\s*\S+/m.test(content)) {
      return 'signed';
    }
    return 'unsigned_qa';
  } catch {
    return 'unknown';
  }
}

/**
 * Creates a non-destructive pre-update backup copy of the SQLite database inside
 * backupDir (alongside -wal/-shm if present) before launching an installer upgrade.
 */
export function createPreUpdateDatabaseBackup(input: {
  databasePath: string;
  backupDir: string;
  targetVersion: string | null;
  now?: Date;
}): string | null {
  if (!input.databasePath || !fs.existsSync(input.databasePath)) {
    return null;
  }
  fs.mkdirSync(input.backupDir, { recursive: true });
  const stamp = (input.now ?? new Date())
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19);
  const safeVersion = (input.targetVersion ?? 'next')
    .trim()
    .replace(/^v/i, '')
    .replace(/[^0-9A-Za-z._-]/g, '_');
  const backupFileName = `workspace-pre-v${safeVersion}-${stamp}.db`;
  const backupPath = path.join(input.backupDir, backupFileName);
  fs.copyFileSync(input.databasePath, backupPath);

  for (const suffix of ['-wal', '-shm']) {
    const sidecarSrc = `${input.databasePath}${suffix}`;
    if (fs.existsSync(sidecarSrc)) {
      fs.copyFileSync(sidecarSrc, `${backupPath}${suffix}`);
    }
  }
  return backupPath;
}

async function defaultFetchLatestGithubRelease(): Promise<GithubLatestReleaseInfo | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_UPDATE_REPO.owner}/${GITHUB_UPDATE_REPO.repo}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'GameDev-AI-Workspace-Updater',
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) {
      if (res.status === 404) return null;
      throw new Error(`GitHub Releases check failed with HTTP ${res.status}.`);
    }
    const data = (await res.json()) as {
      tag_name?: string;
      name?: string | null;
      body?: string | null;
      published_at?: string | null;
      html_url?: string;
      draft?: boolean;
      prerelease?: boolean;
    };
    if (!data.tag_name || data.draft || data.prerelease) return null;
    const candidateUrl = data.html_url ?? buildVersionReleaseUrl(data.tag_name);
    return {
      tagName: data.tag_name,
      name: data.name ?? data.tag_name,
      body: data.body ?? null,
      publishedAt: data.published_at ?? null,
      htmlUrl: isAllowedUpdateReleaseUrl(candidateUrl)
        ? candidateUrl
        : buildVersionReleaseUrl(data.tag_name),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function sanitizeUpdaterError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown update error.');
  return raw
    .replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1***@')
    .replace(/ghp_[A-Za-z0-9_]+/g, '[redacted-token]')
    .slice(0, 400);
}

export class DesktopUpdateService {
  private readonly options: UpdateServiceOptions;
  private readonly updater: ElectronAutoUpdaterLike | null;
  private readonly fetchLatestRelease: () => Promise<GithubLatestReleaseInfo | null>;
  private readonly now: () => Date;
  private readonly listeners = new Set<StateListener>();
  private state: AppUpdateState;
  private checkInFlight = false;
  private downloadInFlight = false;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: UpdateServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.fetchLatestRelease = options.fetchLatestRelease ?? defaultFetchLatestGithubRelease;

    const dist = resolveUpdateDistribution({
      isElectron: true,
      isPackaged: options.isPackaged,
      platform: options.platform,
      portableExecutableDir: options.portableExecutableDir,
    });

    this.state = {
      status: dist.autoUpdateSupported ? 'idle' : dist.distribution === 'windows_portable' ? 'idle' : 'unsupported',
      distribution: dist.distribution,
      autoUpdateSupported: dist.autoUpdateSupported,
      currentVersion: options.currentVersion,
      availableVersion: null,
      releaseName: null,
      releaseDate: null,
      releaseNotes: null,
      releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
      codeSigningStatus: detectCodeSigningStatus(options.isPackaged, options.resourcesPath),
      downloadProgress: null,
      backupPathBeforeInstall: null,
      lastCheckedAt: null,
      statusMessage: dist.reason,
      errorMessage: null,
    };

    if (dist.autoUpdateSupported && options.updater) {
      this.updater = options.updater;
      this.updater.autoDownload = false;
      this.updater.autoInstallOnAppQuit = false;
      this.updater.allowPrerelease = false;
      this.attachUpdaterEvents(this.updater);
    } else {
      this.updater = null;
    }
  }

  public getState(): AppUpdateState {
    return {
      ...this.state,
      downloadProgress: this.state.downloadProgress ? { ...this.state.downloadProgress } : null,
    };
  }

  public onStateChange(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public startBackgroundChecks(): void {
    if (this.disposed) return;
    if (this.state.distribution !== 'nsis_installed' && this.state.distribution !== 'windows_portable') {
      return;
    }
    this.clearTimers();
    this.initialTimer = setTimeout(() => {
      void this.checkForUpdates(false);
    }, APP_UPDATE_CHECK_INITIAL_DELAY_MS);
    this.intervalTimer = setInterval(() => {
      void this.checkForUpdates(false);
    }, APP_UPDATE_CHECK_INTERVAL_MS);
  }

  public dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.listeners.clear();
  }

  public async checkForUpdates(manual = true): Promise<AppUpdateState> {
    if (this.checkInFlight) {
      return this.getState();
    }
    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState();
    }

    if (this.state.distribution === 'windows_portable') {
      return this.checkPortableUpdate(manual);
    }

    if (!this.state.autoUpdateSupported || !this.updater) {
      if (manual) {
        this.patchState({
          status: 'unsupported',
          lastCheckedAt: this.now().toISOString(),
          errorMessage: null,
        });
      }
      return this.getState();
    }

    this.checkInFlight = true;
    this.patchState({
      status: 'checking',
      errorMessage: null,
      statusMessage: 'Checking GitHub Releases for Windows 11 updates...',
    });

    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      const msg = sanitizeUpdaterError(err);
      this.patchState({
        status: 'error',
        lastCheckedAt: this.now().toISOString(),
        errorMessage: msg,
        statusMessage: `Update check failed: ${msg}`,
      });
    } finally {
      this.checkInFlight = false;
    }

    return this.getState();
  }

  public async downloadUpdate(input: AppUpdateDownloadInput): Promise<AppUpdateState> {
    if (input.approved !== true) {
      throw new Error('Explicit user approval is required before downloading an application update.');
    }
    if (!this.state.autoUpdateSupported || !this.updater) {
      throw new Error(
        this.state.distribution === 'windows_portable'
          ? 'Portable builds cannot download self-installing updates. Open GitHub Releases to download the new Portable .exe.'
          : 'Automatic updates are only available in the installed Windows 11 desktop build.',
      );
    }
    if (this.downloadInFlight) {
      return this.getState();
    }
    if (this.state.status === 'downloaded') {
      return this.getState();
    }
    if (this.state.status !== 'available' && this.state.status !== 'error') {
      throw new Error('No update is currently staged for download. Run Check for Updates first.');
    }

    this.downloadInFlight = true;
    this.patchState({
      status: 'downloading',
      errorMessage: null,
      downloadProgress: {
        percent: 0,
        bytesPerSecond: 0,
        transferredBytes: 0,
        totalBytes: 0,
      },
      statusMessage: `Downloading GameDev AI Workspace v${this.state.availableVersion ?? 'latest'}...`,
    });

    try {
      await this.updater.downloadUpdate();
    } catch (err) {
      const msg = sanitizeUpdaterError(err);
      this.patchState({
        status: 'error',
        downloadProgress: null,
        errorMessage: msg,
        statusMessage: `Update download failed: ${msg}`,
      });
    } finally {
      this.downloadInFlight = false;
    }

    return this.getState();
  }

  public async installUpdate(input: AppUpdateInstallInput): Promise<AppUpdateInstallResult> {
    if (input.approved !== true) {
      throw new Error('Explicit user approval is required before installing an application update.');
    }
    if (!this.state.autoUpdateSupported || !this.updater) {
      throw new Error('Automatic installation is only supported in the installed Windows 11 desktop build.');
    }
    if (this.state.status !== 'downloaded') {
      throw new Error('No verified update package is downloaded yet.');
    }

    const mode = input.mode ?? 'restart_now';
    const shouldBackup = input.createDbBackup !== false;
    let backupPath: string | null = this.state.backupPathBeforeInstall;

    if (shouldBackup && !backupPath) {
      const backupDir =
        this.options.backupDir ?? path.join(path.dirname(this.options.databasePath), 'backups');
      backupPath = createPreUpdateDatabaseBackup({
        databasePath: this.options.databasePath,
        backupDir,
        targetVersion: this.state.availableVersion,
        now: this.now(),
      });
    }

    if (mode === 'install_on_quit') {
      this.updater.autoInstallOnAppQuit = true;
      const msg = `Update v${this.state.availableVersion ?? ''} is staged and will install automatically when you close GameDev AI Workspace.`;
      this.patchState({
        backupPathBeforeInstall: backupPath,
        statusMessage: msg,
      });
      return {
        accepted: true,
        backupPath,
        message: msg,
      };
    }

    const msg = `Restarting to install GameDev AI Workspace v${this.state.availableVersion ?? ''}...`;
    this.patchState({
      status: 'installing',
      backupPathBeforeInstall: backupPath,
      statusMessage: msg,
      errorMessage: null,
    });

    const updater = this.updater;
    const prepareShutdown = this.options.onPrepareShutdown;

    setTimeout(() => {
      void (async () => {
        try {
          if (prepareShutdown) {
            await prepareShutdown();
          }
        } finally {
          updater.quitAndInstall(false, true);
        }
      })();
    }, 150);

    return {
      accepted: true,
      backupPath,
      message: msg,
    };
  }

  public async openReleasePage(requestedUrl?: string): Promise<{ opened: boolean; url: string }> {
    const candidate = (requestedUrl ?? this.state.releaseUrl).trim();
    const safeUrl = isAllowedUpdateReleaseUrl(candidate)
      ? candidate
      : GITHUB_UPDATE_REPO.releasesUrl;
    if (!this.options.openExternalUrl) {
      return { opened: false, url: safeUrl };
    }
    await this.options.openExternalUrl(safeUrl);
    return { opened: true, url: safeUrl };
  }

  private async checkPortableUpdate(manual: boolean): Promise<AppUpdateState> {
    this.checkInFlight = true;
    this.patchState({
      status: 'checking',
      errorMessage: null,
      statusMessage: 'Checking GitHub Releases for a newer Portable build...',
    });

    try {
      const latest = await this.fetchLatestRelease();
      const checkedAt = this.now().toISOString();
      if (!latest) {
        this.patchState({
          status: 'not_available',
          lastCheckedAt: checkedAt,
          availableVersion: null,
          releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
          statusMessage: `You are running v${this.state.currentVersion}. No newer stable release was found on GitHub.`,
        });
        return this.getState();
      }

      const cleanTag = latest.tagName.replace(/^v/i, '');
      const isSemverTag = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(cleanTag);
      if (isSemverTag && compareSemver(cleanTag, this.state.currentVersion) > 0) {
        this.patchState({
          status: 'available',
          lastCheckedAt: checkedAt,
          availableVersion: cleanTag,
          releaseName: latest.name ?? `v${cleanTag}`,
          releaseDate: latest.publishedAt,
          releaseNotes: normalizeReleaseNotes(latest.body),
          releaseUrl: isAllowedUpdateReleaseUrl(latest.htmlUrl)
            ? latest.htmlUrl
            : buildVersionReleaseUrl(cleanTag),
          statusMessage: `Version v${cleanTag} is available on GitHub Releases. Portable builds update by downloading the new .exe manually.`,
        });
      } else {
        this.patchState({
          status: 'not_available',
          lastCheckedAt: checkedAt,
          availableVersion: null,
          releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
          statusMessage: `You are up to date (v${this.state.currentVersion}).`,
        });
      }
    } catch (err) {
      const msg = sanitizeUpdaterError(err);
      this.patchState({
        status: manual ? 'error' : 'idle',
        lastCheckedAt: this.now().toISOString(),
        errorMessage: manual ? msg : null,
        statusMessage: manual ? `Update check failed: ${msg}` : this.state.statusMessage,
      });
    } finally {
      this.checkInFlight = false;
    }

    return this.getState();
  }

  private attachUpdaterEvents(updater: ElectronAutoUpdaterLike): void {
    updater.on('checking-for-update', () => {
      this.patchState({
        status: 'checking',
        errorMessage: null,
        statusMessage: 'Checking GitHub Releases for Windows 11 updates...',
      });
    });

    updater.on('update-available', (info) => {
      const version = info.version.replace(/^v/i, '');
      this.patchState({
        status: 'available',
        availableVersion: version,
        releaseName: info.releaseName ?? `v${version}`,
        releaseDate: info.releaseDate ?? null,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releaseUrl: buildVersionReleaseUrl(version),
        downloadProgress: null,
        lastCheckedAt: this.now().toISOString(),
        errorMessage: null,
        statusMessage: `Version v${version} is available. Review release notes and approve download when ready.`,
      });
    });

    updater.on('update-not-available', () => {
      this.patchState({
        status: 'not_available',
        availableVersion: null,
        releaseName: null,
        releaseDate: null,
        releaseNotes: null,
        downloadProgress: null,
        lastCheckedAt: this.now().toISOString(),
        errorMessage: null,
        statusMessage: `You are up to date (v${this.state.currentVersion}).`,
      });
    });

    updater.on('download-progress', (progress) => {
      const nextProgress: AppUpdateProgress = {
        percent: Math.max(0, Math.min(100, Math.round(progress.percent * 10) / 10)),
        bytesPerSecond: Math.max(0, Math.round(progress.bytesPerSecond)),
        transferredBytes: Math.max(0, Math.round(progress.transferred)),
        totalBytes: Math.max(0, Math.round(progress.total)),
      };
      this.patchState({
        status: 'downloading',
        downloadProgress: nextProgress,
        statusMessage: `Downloading update v${this.state.availableVersion ?? ''} (${nextProgress.percent.toFixed(0)}%)...`,
      });
    });

    updater.on('update-downloaded', (info) => {
      const version = info.version.replace(/^v/i, '');
      this.patchState({
        status: 'downloaded',
        availableVersion: version,
        releaseName: info.releaseName ?? this.state.releaseName ?? `v${version}`,
        releaseDate: info.releaseDate ?? this.state.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        releaseUrl: buildVersionReleaseUrl(version),
        downloadProgress: {
          percent: 100,
          bytesPerSecond: 0,
          transferredBytes: this.state.downloadProgress?.totalBytes ?? 0,
          totalBytes: this.state.downloadProgress?.totalBytes ?? 0,
        },
        errorMessage: null,
        statusMessage: `Version v${version} downloaded and SHA-512 verified. Ready to restart and install.`,
      });
    });

    updater.on('error', (error) => {
      const msg = sanitizeUpdaterError(error);
      this.patchState({
        status: 'error',
        downloadProgress: null,
        lastCheckedAt: this.now().toISOString(),
        errorMessage: msg,
        statusMessage: `Update error: ${msg}`,
      });
    });
  }

  private patchState(partial: Partial<AppUpdateState>): void {
    this.state = {
      ...this.state,
      ...partial,
    };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private clearTimers(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }
}
