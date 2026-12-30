import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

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

export interface TrustedIpcSenderOptions {
  /** Explicit development renderer URL (defaults to `process.env.ELECTRON_RENDERER_URL`). */
  allowedDevUrl?: string | null;
}

export class UntrustedIpcSenderError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UntrustedIpcSenderError';
    this.code = code;
  }
}

/**
 * Validates that a renderer frame URL belongs strictly to the packaged local Electron
 * application bundle (`file://.../index.html`) or an explicitly configured localhost
 * development origin (`ELECTRON_RENDERER_URL`). Rejects remote origins, data/blob/javascript
 * URLs, and arbitrary http/https sites fail-closed.
 */
export function isTrustedRendererOrigin(
  frameUrl: string | null | undefined,
  allowedDevUrl?: string | null,
): boolean {
  if (!frameUrl || typeof frameUrl !== 'string') return false;
  const trimmed = frameUrl.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  // Packaged Electron desktop bundle loaded via win.loadFile(dist/index.html)
  if (parsed.protocol === 'file:') {
    const pathname = parsed.pathname.toLowerCase();
    // Reject empty or suspicious file roots; must point to an HTML entrypoint of the app
    return pathname.endsWith('/index.html') || pathname.endsWith('/dist/index.html');
  }

  // Explicit development server origin (strictly localhost / 127.0.0.1 only)
  const devUrlRaw = allowedDevUrl !== undefined ? allowedDevUrl : process.env.ELECTRON_RENDERER_URL;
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
  if (!isTrustedRendererOrigin(frameUrl, options.allowedDevUrl)) {
    throw new UntrustedIpcSenderError(
      'UNTRUSTED_IPC_ORIGIN',
      `IPC invocation rejected: untrusted renderer origin "${frameUrl || 'empty'}".`,
    );
  }
}
