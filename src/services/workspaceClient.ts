import type { WorkspaceBridgeApi } from '../../shared/types';
import { BrowserPreviewWorkspaceAdapter } from './browserPreviewAdapter';

declare global {
  interface Window {
    gamedevBridge?: WorkspaceBridgeApi;
  }
}

let cachedClient: WorkspaceBridgeApi | null = null;

/**
 * Returns the real Electron IPC bridge when running inside the Windows desktop runtime,
 * or the clearly labeled Browser Preview Adapter when running in a standard web browser.
 */
export function getWorkspaceClient(): WorkspaceBridgeApi {
  if (cachedClient) return cachedClient;
  if (typeof window !== 'undefined' && window.gamedevBridge) {
    cachedClient = window.gamedevBridge;
  } else {
    cachedClient = new BrowserPreviewWorkspaceAdapter();
  }
  return cachedClient;
}

export function isElectronDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.gamedevBridge);
}
