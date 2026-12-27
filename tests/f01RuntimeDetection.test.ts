import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { RuntimeEnvironment, WorkspaceBridgeApi } from '../shared/types';
import {
  getWorkspaceClient,
  isElectronDesktopRuntime,
  resolveRuntimeEnvironment,
} from '../src/services/workspaceClient';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function withFakeGlobals<T>(
  overrides: {
    window?: { gamedevBridge?: WorkspaceBridgeApi } | undefined;
    EventSource?: unknown;
  },
  fn: () => T,
): T {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadWindow = 'window' in g;
  const prevWindow = g.window;
  const hadES = 'EventSource' in g;
  const prevES = g.EventSource;

  if ('window' in overrides) {
    if (overrides.window === undefined) delete g.window;
    else g.window = overrides.window;
  }
  if ('EventSource' in overrides) {
    if (overrides.EventSource === undefined) delete g.EventSource;
    else g.EventSource = overrides.EventSource;
  }

  const restore = () => {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadES) g.EventSource = prevES;
    else delete g.EventSource;
  };

  try {
    const result = fn();
    if (result && typeof (result as unknown as Promise<unknown>).finally === 'function') {
      return (result as unknown as Promise<unknown>).finally(restore) as unknown as T;
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

function makeFakeElectronBridge(overrides?: {
  runtimeResponse?: RuntimeEnvironment;
  failProjectList?: boolean;
}): {
  bridge: WorkspaceBridgeApi;
  ipcCalls: string[];
} {
  const ipcCalls: string[] = [];
  const bridge = {
    async getRuntimeInfo() {
      ipcCalls.push('workspace:runtime-info');
      return {
        runtime: overrides?.runtimeResponse ?? ('electron-desktop' as const),
        platform: 'win32',
        appVersion: '1.2.0',
      };
    },
    async listProjects() {
      ipcCalls.push('projects:list');
      if (overrides?.failProjectList) {
        throw new Error('IPC error: SQLite database unavailable');
      }
      return [
        { id: 'proj_unity_chronostride', name: 'ChronoStride', engineType: 'unity' },
        { id: 'proj_unreal_valkyrie', name: 'Valkyrie', engineType: 'unreal' },
      ];
    },
    async getFileTree(projectId: string) {
      ipcCalls.push(`fs:tree:${projectId}`);
      return [];
    },
    async pickLocalDirectory() {
      ipcCalls.push('projects:pick-directory');
      return 'C:\\Games\\UnityProject';
    },
  } as unknown as WorkspaceBridgeApi;

  return { bridge, ipcCalls };
}

test('F-01 Electron: window.gamedevBridge before mount yields synchronous electron-desktop initial runtime', () => {
  const { bridge } = makeFakeElectronBridge();
  withFakeGlobals({ window: { gamedevBridge: bridge } }, () => {
    assert.equal(isElectronDesktopRuntime(), true);
    const initialRuntime: RuntimeEnvironment = isElectronDesktopRuntime()
      ? 'electron-desktop'
      : 'browser-preview';
    assert.equal(initialRuntime, 'electron-desktop');
    assert.equal(resolveRuntimeEnvironment(), 'electron-desktop');
  });
});

test('F-01 Initialization ordering: runtime detection executes before SSE gate and creates zero transient EventSource in Electron', async () => {
  const { bridge, ipcCalls } = makeFakeElectronBridge();
  const events: string[] = [];
  const createdEventSources: string[] = [];

  class SpyEventSource {
    public readonly url: string;
    public constructor(url: string) {
      this.url = url;
      createdEventSources.push(url);
      events.push(`EventSource:${url}`);
    }
    public close() {}
  }

  await withFakeGlobals({ window: { gamedevBridge: bridge }, EventSource: SpyEventSource }, async () => {
    // Step 1: Synchronous initial render state (mirrors App.tsx lazy useState initializer)
    const runtime: RuntimeEnvironment = (() => {
      const detected: RuntimeEnvironment = isElectronDesktopRuntime()
        ? 'electron-desktop'
        : 'browser-preview';
      events.push(`initRuntime:${detected}`);
      return detected;
    })();

    // Step 2: Immediate first-commit SSE effect before async getRuntimeInfo resolves
    const maybeOpenSse = (currentRuntime: RuntimeEnvironment) => {
      events.push(`sseGate:${currentRuntime}`);
      if (
        currentRuntime === 'electron-desktop' ||
        isElectronDesktopRuntime() ||
        typeof EventSource === 'undefined'
      ) {
        return null;
      }
      return new EventSource('/api/team/stream');
    };

    const esOnMount = maybeOpenSse(runtime);
    assert.equal(esOnMount, null);
    assert.equal(createdEventSources.length, 0);

    // Step 3: Async getRuntimeInfo resolves (consistency check)
    const client = getWorkspaceClient();
    const rt = await client.getRuntimeInfo();
    const reconciled = resolveRuntimeEnvironment(rt.runtime);
    events.push(`asyncReconcile:${reconciled}`);
    const esAfterBoot = maybeOpenSse(reconciled);

    assert.equal(esAfterBoot, null);
    assert.equal(createdEventSources.length, 0);
    assert.deepEqual(events, [
      'initRuntime:electron-desktop',
      'sseGate:electron-desktop',
      'asyncReconcile:electron-desktop',
      'sseGate:electron-desktop',
    ]);
    assert.deepEqual(ipcCalls, ['workspace:runtime-info']);
  });
});

test('F-01 Async guard: inconsistent async getRuntimeInfo cannot temporarily or permanently flip Electron to browser-preview', async () => {
  const { bridge } = makeFakeElectronBridge({ runtimeResponse: 'browser-preview' });
  const createdEventSources: string[] = [];

  class SpyEventSource {
    public constructor(url: string) {
      createdEventSources.push(url);
    }
    public close() {}
  }

  await withFakeGlobals({ window: { gamedevBridge: bridge }, EventSource: SpyEventSource }, async () => {
    const initial = isElectronDesktopRuntime() ? 'electron-desktop' : 'browser-preview';
    assert.equal(initial, 'electron-desktop');

    const rt = await getWorkspaceClient().getRuntimeInfo();
    assert.equal(rt.runtime, 'browser-preview');

    // Reconciled runtime stays electron-desktop because preload bridge is active
    const reconciled = resolveRuntimeEnvironment(rt.runtime);
    assert.equal(reconciled, 'electron-desktop');

    if (reconciled !== 'electron-desktop' && !isElectronDesktopRuntime()) {
      new EventSource('/api/team/stream');
    }
    assert.equal(createdEventSources.length, 0);
  });
});

test('F-01 Electron IPC & stability: bridge methods, error propagation, and project switching stay stable without browserPreviewAdapter', async () => {
  const { bridge, ipcCalls } = makeFakeElectronBridge();
  await withFakeGlobals({ window: { gamedevBridge: bridge } }, async () => {
    const client = getWorkspaceClient();
    assert.equal(client, bridge);
    assert.equal(typeof client.pickLocalDirectory, 'function');

    // Project switch & navigation sequence keeps Electron runtime intact
    await client.listProjects();
    await client.getFileTree('proj_unity_chronostride');
    assert.equal(isElectronDesktopRuntime(), true);
    assert.equal(resolveRuntimeEnvironment('electron-desktop'), 'electron-desktop');

    await client.getFileTree('proj_unreal_valkyrie');
    assert.equal(isElectronDesktopRuntime(), true);
    assert.equal(resolveRuntimeEnvironment('electron-desktop'), 'electron-desktop');

    const dir = await client.pickLocalDirectory!();
    assert.equal(dir, 'C:\\Games\\UnityProject');
    assert.deepEqual(ipcCalls, [
      'projects:list',
      'fs:tree:proj_unity_chronostride',
      'fs:tree:proj_unreal_valkyrie',
      'projects:pick-directory',
    ]);
  });

  // IPC error propagation remains intact
  const { bridge: failingBridge } = makeFakeElectronBridge({ failProjectList: true });
  await withFakeGlobals({ window: { gamedevBridge: failingBridge } }, async () => {
    const client = getWorkspaceClient();
    await assert.rejects(() => client.listProjects(), /IPC error: SQLite database unavailable/);
    assert.equal(isElectronDesktopRuntime(), true);
  });
});

test('F-01 Browser Preview: never misclassified as Electron and initializes EventSource normally', () => {
  const createdEventSources: string[] = [];
  class SpyEventSource {
    public readonly url: string;
    public constructor(url: string) {
      this.url = url;
      createdEventSources.push(url);
    }
    public close() {}
  }

  // No window.gamedevBridge
  withFakeGlobals({ window: {}, EventSource: SpyEventSource }, () => {
    assert.equal(isElectronDesktopRuntime(), false);
    const initial: RuntimeEnvironment = isElectronDesktopRuntime()
      ? 'electron-desktop'
      : 'browser-preview';
    assert.equal(initial, 'browser-preview');

    // Even if an unexpected report claims electron-desktop, Browser Preview without bridge stays browser-preview
    assert.equal(resolveRuntimeEnvironment('electron-desktop'), 'browser-preview');
    assert.equal(resolveRuntimeEnvironment('browser-preview'), 'browser-preview');

    const shouldOpenBrowserSse = (rt: RuntimeEnvironment): boolean =>
      rt !== 'electron-desktop' && !isElectronDesktopRuntime() && typeof EventSource !== 'undefined';

    if (shouldOpenBrowserSse(initial)) {
      new EventSource('/api/team/stream');
    }
    assert.deepEqual(createdEventSources, ['/api/team/stream']);
  });

  // Node / SSR environment (window === undefined) is also never misclassified as Electron
  withFakeGlobals({ window: undefined }, () => {
    assert.equal(isElectronDesktopRuntime(), false);
    assert.equal(resolveRuntimeEnvironment('electron-desktop'), 'browser-preview');
  });
});

test('F-01 Source contract: App.tsx uses synchronous lazy runtime initializer, safe async reconciliation, and pre-EventSource Electron guard', () => {
  const appSrc = readProjectFile('src/App.tsx');
  const preloadSrc = readProjectFile('electron/preload/index.ts');

  // Preload exposes window.gamedevBridge synchronously via contextBridge
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\(\s*['"]gamedevBridge['"]\s*,\s*Object\.freeze\(api\)\s*\)/);

  // App.tsx initializes runtime synchronously via isElectronDesktopRuntime(), NOT hardcoded 'browser-preview'
  assert.doesNotMatch(appSrc, /useState<RuntimeEnvironment>\(\s*['"]browser-preview['"]\s*\)/);
  assert.match(
    appSrc,
    /useState<RuntimeEnvironment>\(\(\)\s*=>\s*isElectronDesktopRuntime\(\)\s*\?\s*['"]electron-desktop['"]\s*:\s*['"]browser-preview['"],?\s*\)/,
  );

  // Async boot reconciles via resolveRuntimeEnvironment rather than raw setRuntime(rt.runtime)
  assert.match(appSrc, /resolveRuntimeEnvironment\(rt\.runtime\)/);
  assert.doesNotMatch(appSrc, /setRuntime\(rt\.runtime\)/);

  // SSE effect guards both runtime === 'electron-desktop' and isElectronDesktopRuntime() BEFORE new EventSource
  const sseIdx = appSrc.indexOf("new EventSource('/api/team/stream')");
  assert.ok(sseIdx > 0, 'Expected EventSource instantiation in src/App.tsx');
  const sseHeader = appSrc.slice(Math.max(0, sseIdx - 220), sseIdx);
  assert.match(sseHeader, /runtime === ['"]electron-desktop['"]/);
  assert.match(sseHeader, /isElectronDesktopRuntime\(\)/);
});
