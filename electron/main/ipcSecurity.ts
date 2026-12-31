import path from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import { isAllowedUpdateReleaseUrl } from '../../shared/updateConfig';

export interface TrustedFrameLike {
  url?: string;
}

export interface TrustedWebContentsLike {
  id?: number;
  mainFrame?: TrustedFrameLike | null;
  getURL?: () => string;
}

export interface TrustedWindowLike {
  isDestroyed: () => boolean;
  webContents: TrustedWebContentsLike;
}

export interface TrustedIpcEventLike {
  sender?: TrustedWebContentsLike | null;
  senderFrame?: TrustedFrameLike | null;
}

export interface TrustedRendererOriginOptions {
  /** Explicit development renderer URL (defaults to `process.env.ELECTRON_RENDERER_URL`). */
  allowedDevUrl?: string | null;
  /**
   * Exact filesystem path to the packaged `dist/index.html` entrypoint
   * (defaults to `resolveDefaultRendererIndexPath()`).
   */
  allowedRendererFilePath?: string | null;
}

export interface TrustedIpcSenderOptions extends TrustedRendererOriginOptions {}

export interface NavigationGuardEventLike {
  preventDefault: () => void;
}

export interface NavigationGuardWebContentsLike {
  on(event: 'will-navigate', listener: (event: NavigationGuardEventLike, url: string) => void): unknown;
  on(event: 'will-redirect', listener: (event: NavigationGuardEventLike, url: string) => void): unknown;
  on(event: 'will-attach-webview', listener: (event: NavigationGuardEventLike) => void): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
}

export interface WindowNavigationGuardOptions extends TrustedRendererOriginOptions {
  /**
   * Callback invoked ONLY when a denied `window.open` / `target="_blank"` URL passes
   * `isAllowedExternalUrl`. Defaults to no-op if omitted.
   */
  openExternalUrl?: (url: string) => Promise<void> | void;
  /**
   * Allow-list predicate for external URLs opened from `setWindowOpenHandler`.
   * Defaults to `isAllowedUpdateReleaseUrl` from `shared/updateConfig.ts`.
   */
  isAllowedExternalUrl?: (url: string) => boolean;
}

export class UntrustedIpcSenderError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UntrustedIpcSenderError';
    this.code = code;
  }
}

interface NormalizedFilePath {
  comparable: string;
  isWindowsDrive: boolean;
}

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:\//;
const LEADING_SLASH_WINDOWS_DRIVE = /^\/[A-Za-z]:\//;

/**
 * Resolves the exact packaged `dist/index.html` path relative to the Electron main bundle
 * (`dist-electron/main/index.cjs` -> `../../dist/index.html`) or source tree
 * (`electron/main/ipcSecurity.ts` -> `../../dist/index.html`).
 */
export function resolveDefaultRendererIndexPath(): string {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return path.resolve(__dirname, '../../dist/index.html');
  }
  return path.resolve(process.cwd(), 'dist/index.html');
}

/**
 * Normalizes a local filesystem path (POSIX or Windows drive-letter path) into a canonical
 * representation for exact equality checks. Rejects UNC network paths, relative paths,
 * null bytes, and uncollapsed traversal segments fail-closed.
 */
export function normalizeFilePathForComparison(rawPath: string): NormalizedFilePath | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  if (rawPath.includes('\0')) return null;

  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  // Reject UNC network paths (`\\server\share` or `//server/share`)
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return null;
  }

  let slashNormalized = trimmed.replace(/\\/g, '/');

  // Convert `/C:/...` (from `file:///C:/...`) into `C:/...`
  if (LEADING_SLASH_WINDOWS_DRIVE.test(slashNormalized)) {
    slashNormalized = slashNormalized.slice(1);
  }

  const isWindowsDrive = WINDOWS_DRIVE_PREFIX.test(slashNormalized);
  if (isWindowsDrive) {
    const winNormalized = path.win32.normalize(slashNormalized).replace(/\\/g, '/');
    if (!WINDOWS_DRIVE_PREFIX.test(winNormalized)) return null;
    const segments = winNormalized.split('/').slice(1);
    if (segments.some((seg) => seg === '..' || seg === '.')) return null;
    return {
      comparable: winNormalized.toLowerCase(),
      isWindowsDrive: true,
    };
  }

  if (!slashNormalized.startsWith('/')) {
    return null;
  }

  const posixNormalized = path.posix.normalize(slashNormalized);
  if (!posixNormalized.startsWith('/') || posixNormalized.startsWith('//')) {
    return null;
  }
  const segments = posixNormalized.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.')) {
    return null;
  }

  return {
    comparable: posixNormalized,
    isWindowsDrive: false,
  };
}

/**
 * Extracts and canonicalizes the local filesystem path from a `file:` URL.
 * Rejects UNC/non-empty hostnames, invalid percent-encoding, encoded backslashes,
 * null bytes, and encoded `.` / `..` path traversal segments.
 */
function extractNormalizedFileUrlPath(parsed: URL): NormalizedFilePath | null {
  if (parsed.protocol !== 'file:') return null;
  // Block UNC shares (`file://attacker/share/...`) and non-empty hostnames
  if (parsed.hostname !== '') return null;

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (!decodedPathname || decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
    return null;
  }

  // Reject any encoded dot segments (`%2e%2e` or `%2e`) that URL parsing did not collapse
  const rawSegments = decodedPathname.split('/');
  if (rawSegments.some((seg) => seg === '..' || seg === '.')) {
    return null;
  }

  return normalizeFilePathForComparison(decodedPathname);
}

/**
 * Validates that a renderer frame URL belongs strictly to the exact packaged local Electron
 * application entrypoint (`dist/index.html`) or an explicitly configured localhost
 * development origin (`ELECTRON_RENDERER_URL`). Rejects arbitrary local `file://.../index.html`
 * files, UNC paths, remote origins, and `data:`/`blob:`/`javascript:` URLs fail-closed.
 */
export function isTrustedRendererOrigin(
  frameUrl: string | null | undefined,
  optionsOrAllowedDevUrl?: string | null | TrustedRendererOriginOptions,
): boolean {
  if (!frameUrl || typeof frameUrl !== 'string') return false;
  const trimmed = frameUrl.trim();
  if (!trimmed) return false;

  const options: TrustedRendererOriginOptions =
    typeof optionsOrAllowedDevUrl === 'object' && optionsOrAllowedDevUrl !== null
      ? optionsOrAllowedDevUrl
      : { allowedDevUrl: optionsOrAllowedDevUrl };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  // Packaged Electron desktop bundle loaded via win.loadFile(dist/index.html)
  if (parsed.protocol === 'file:') {
    const expectedPathRaw = options.allowedRendererFilePath ?? resolveDefaultRendererIndexPath();
    const expectedNormalized = normalizeFilePathForComparison(expectedPathRaw);
    const actualNormalized = extractNormalizedFileUrlPath(parsed);
    if (!expectedNormalized || !actualNormalized) {
      return false;
    }
    return (
      actualNormalized.isWindowsDrive === expectedNormalized.isWindowsDrive &&
      actualNormalized.comparable === expectedNormalized.comparable
    );
  }

  // Explicit development server origin (strictly localhost / 127.0.0.1 / [::1] only)
  const devUrlRaw =
    options.allowedDevUrl !== undefined ? options.allowedDevUrl : process.env.ELECTRON_RENDERER_URL;
  if (devUrlRaw && devUrlRaw.trim()) {
    try {
      const devParsed = new URL(devUrlRaw.trim());
      const devHost = devParsed.hostname.toLowerCase();
      const isLocalDevHost =
        devHost === 'localhost' || devHost === '127.0.0.1' || devHost === '[::1]' || devHost === '::1';
      if (
        isLocalDevHost &&
        (devParsed.protocol === 'http:' || devParsed.protocol === 'https:') &&
        parsed.origin === devParsed.origin
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Attaches mandatory navigation, redirect, webview, and new-window guards to the Electron
 * main window's `webContents`:
 * 1. `will-navigate` and `will-redirect` block any destination other than the app's exact
 *    trusted renderer URL (`dist/index.html` or configured localhost dev origin).
 * 2. `setWindowOpenHandler` always denies in-app child windows and routes ONLY URLs matching
 *    the external allow-list (`isAllowedUpdateReleaseUrl` by default) to `openExternalUrl`.
 * 3. `will-attach-webview` unconditionally blocks `<webview>` attachment.
 */
export function attachWindowNavigationGuards(
  webContents: WebContents | NavigationGuardWebContentsLike,
  options: WindowNavigationGuardOptions = {},
): void {
  const originOptions: TrustedRendererOriginOptions = {
    allowedDevUrl: options.allowedDevUrl,
    allowedRendererFilePath: options.allowedRendererFilePath ?? resolveDefaultRendererIndexPath(),
  };
  const isAllowedExternal = options.isAllowedExternalUrl ?? isAllowedUpdateReleaseUrl;
  const wc = webContents as NavigationGuardWebContentsLike;

  const guardNavigation = (event: NavigationGuardEventLike, targetUrl: string) => {
    if (!isTrustedRendererOrigin(targetUrl, originOptions)) {
      event.preventDefault();
    }
  };

  wc.on('will-navigate', guardNavigation);
  wc.on('will-redirect', guardNavigation);
  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  wc.setWindowOpenHandler((details) => {
    const candidateUrl = typeof details?.url === 'string' ? details.url.trim() : '';
    if (candidateUrl && isAllowedExternal(candidateUrl) && options.openExternalUrl) {
      void Promise.resolve(options.openExternalUrl(candidateUrl)).catch(() => undefined);
    }
    return { action: 'deny' };
  });
}

/**
 * Enforces that an Electron IPC invocation originates strictly from the application's
 * trusted main BrowserWindow, its top-level `mainFrame` (never a subframe/iframe),
 * and an allowed application origin. Fails closed on any mismatch or missing sender metadata.
 */
export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent | TrustedIpcEventLike | null | undefined,
  getWindow: () => BrowserWindow | TrustedWindowLike | null,
  options: TrustedIpcSenderOptions = {},
): void {
  if (!event || !event.sender) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_SENDER',
      'IPC invocation rejected: missing Electron sender context.',
    );
  }

  const win = getWindow();
  if (!win || win.isDestroyed()) {
    throw new UntrustedIpcSenderError(
      'IPC_WINDOW_UNAVAILABLE',
      'IPC invocation rejected: trusted application window is unavailable or destroyed.',
    );
  }

  if (event.sender !== win.webContents) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_WEBCONTENTS',
      'IPC invocation rejected: sender does not match the trusted main application window.',
    );
  }

  if (!event.senderFrame) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_FRAME',
      'IPC invocation rejected: missing senderFrame metadata.',
    );
  }

  const mainFrame = win.webContents.mainFrame;
  if (!mainFrame || event.senderFrame !== mainFrame) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_SUBFRAME',
      'IPC invocation rejected: subframes and iframes are not authorized to invoke privileged Workspace IPC channels.',
    );
  }

  const frameUrl = event.senderFrame.url ?? win.webContents.getURL?.() ?? '';
  if (!isTrustedRendererOrigin(frameUrl, options)) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_ORIGIN',
      `IPC invocation rejected: untrusted renderer origin "${frameUrl || 'empty'}".`,
    );
  }
}
