import type { RuntimeEnvironment, WorkspaceBridgeApi } from '../../shared/types';

declare global {
  interface Window {
    gamedevBridge?: WorkspaceBridgeApi;
  }
}

let cachedClient: WorkspaceBridgeApi | null = null;

/**
 * Creates a lightweight lazy Proxy over an asynchronously loaded WorkspaceBridgeApi adapter.
 *
 * - Shares a single in-flight Promise across concurrent calls during initialization.
 * - Caches the resolved adapter instance for the lifetime of the proxy.
 * - Clears the failed in-flight Promise on rejection so a later user-triggered call can retry
 *   without introducing automatic retry loops.
 * - Returns `undefined` for `pickLocalDirectory` (Electron-only optional capability) and `then`
 *   (prevents accidental thenable assimilation).
 * - Preserves argument forwarding, receiver (`this`) binding, and rejection propagation.
 */
export function createLazyAdapterProxy(
  loader: () => Promise<WorkspaceBridgeApi>,
): WorkspaceBridgeApi {
  let adapterInstance: WorkspaceBridgeApi | null = null;
  let pendingPromise: Promise<WorkspaceBridgeApi> | null = null;

  const ensureAdapter = (): Promise<WorkspaceBridgeApi> => {
    if (adapterInstance) return Promise.resolve(adapterInstance);
    if (!pendingPromise) {
      let loadPromise: Promise<WorkspaceBridgeApi>;
      try {
        loadPromise = loader();
      } catch (err: unknown) {
        return Promise.reject(err);
      }
      pendingPromise = loadPromise
        .then((instance) => {
          adapterInstance = instance;
          return instance;
        })
        .catch((err: unknown) => {
          pendingPromise = null;
          throw err;
        });
    }
    return pendingPromise;
  };

  return new Proxy({} as WorkspaceBridgeApi, {
    get(_target, prop) {
      if (prop === 'pickLocalDirectory' || prop === 'then') return undefined;
      if (prop === 'subscribeAgentStream') {
        return (listener: (event: import('../../shared/types').AgentStreamEventPayload) => void) => {
          let active = true;
          let innerUnsub: (() => void) | null = null;
          void ensureAdapter()
            .then((adapter) => {
              if (!active || !adapter.subscribeAgentStream) return;
              innerUnsub = adapter.subscribeAgentStream(listener);
            })
            .catch(() => {
              // Adapter load errors are surfaced by the primary RPC call
            });
          return () => {
            active = false;
            if (innerUnsub) {
              innerUnsub();
              innerUnsub = null;
            }
          };
        };
      }
      if (prop === 'subscribeAppUpdate') {
        return (listener: (state: import('../../shared/types').AppUpdateState) => void) => {
          let active = true;
          let innerUnsub: (() => void) | null = null;
          void ensureAdapter()
            .then((adapter) => {
              if (!active || !adapter.subscribeAppUpdate) return;
              innerUnsub = adapter.subscribeAppUpdate(listener);
            })
            .catch(() => {});
          return () => {
            active = false;
            if (innerUnsub) {
              innerUnsub();
              innerUnsub = null;
            }
          };
        };
      }
      if (typeof prop !== 'string') return undefined;
      return async (...args: unknown[]) => {
        const adapter = await ensureAdapter();
        const member = (adapter as unknown as Record<string, unknown>)[prop];
        if (typeof member !== 'function') {
          throw new TypeError(`Workspace adapter method "${prop}" is not available.`);
        }
        return (member as (...methodArgs: unknown[]) => unknown).apply(adapter, args);
      };
    },
  });
}

/**
 * Returns the real Electron IPC bridge synchronously when running inside the desktop runtime,
 * or a lightweight lazy Proxy over the dynamically imported Browser Preview Adapter in a web browser.
 */
export function getWorkspaceClient(): WorkspaceBridgeApi {
  if (typeof window !== 'undefined' && window.gamedevBridge) {
    if (!cachedClient || cachedClient !== window.gamedevBridge) {
      cachedClient = window.gamedevBridge;
    }
    return cachedClient;
  }
  if (!cachedClient) {
    cachedClient = createLazyAdapterProxy(() =>
      import('./browserPreviewAdapter').then((m) => new m.BrowserPreviewWorkspaceAdapter()),
    );
  }
  return cachedClient;
}

export function isElectronDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.gamedevBridge);
}

/**
 * Reconciles an asynchronous runtime info report against synchronous Electron preload
 * bridge detection so Electron can never be downgraded to Browser Preview and Browser
 * Preview can never be misclassified as Electron.
 */
export function resolveRuntimeEnvironment(
  _reportedRuntime?: RuntimeEnvironment | null,
): RuntimeEnvironment {
  return isElectronDesktopRuntime() ? 'electron-desktop' : 'browser-preview';
}


