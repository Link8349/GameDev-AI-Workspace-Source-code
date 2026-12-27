import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { WorkspaceBridgeApi } from '../shared/types';
import {
  createLazyAdapterProxy,
  getWorkspaceClient,
  isElectronDesktopRuntime,
} from '../src/services/workspaceClient';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function withFakeWindow<T>(fakeWindow: { gamedevBridge?: WorkspaceBridgeApi } | undefined, fn: () => T): T {
  const globalRef = globalThis as unknown as { window?: { gamedevBridge?: WorkspaceBridgeApi } };
  const hadWindow = 'window' in globalRef;
  const previous = globalRef.window;
  if (fakeWindow === undefined) {
    delete globalRef.window;
  } else {
    globalRef.window = fakeWindow;
  }
  try {
    return fn();
  } finally {
    if (hadWindow) {
      globalRef.window = previous;
    } else {
      delete globalRef.window;
    }
  }
}

test('Strategy A source contract: no static browserPreviewAdapter import and diff import untouched', () => {
  const wsClient = stripComments(readProjectFile('src/services/workspaceClient.ts'));
  assert.doesNotMatch(wsClient, /^\s*import\s+.*from\s+['"]\.\/browserPreviewAdapter['"]/m);
  assert.match(wsClient, /import\(\s*['"]\.\/browserPreviewAdapter['"]\s*\)/);

  // Strategy D must NOT be applied
  const bpAdapter = readProjectFile('src/services/browserPreviewAdapter.ts');
  assert.match(bpAdapter, /import\s+\{\s*createTwoFilesPatch\s*\}\s+from\s+['"]diff['"];/);
  assert.doesNotMatch(bpAdapter, /diff\/lib\/patch\/create\.js/);

  // No separate factory module or entry point introduced
  assert.equal(fs.existsSync(path.join(process.cwd(), 'src/services/workspaceAdapterFactory.ts')), false);
});

test('Electron runtime: returns window.gamedevBridge synchronously and preserves pickLocalDirectory & method behavior', async () => {
  const calls: string[] = [];
  const fakeBridge = {
    async getRuntimeInfo() {
      calls.push('getRuntimeInfo');
      return { runtime: 'electron-desktop' as const, platform: 'win32', appVersion: '1.2.0' };
    },
    async pickLocalDirectory() {
      calls.push('pickLocalDirectory');
      return 'C:\\Dev\\UnityProjects\\Demo';
    },
  } as unknown as WorkspaceBridgeApi;

  await withFakeWindow({ gamedevBridge: fakeBridge }, async () => {
    assert.equal(isElectronDesktopRuntime(), true);
    const client = getWorkspaceClient();
    assert.equal(client, fakeBridge);
    assert.equal(typeof client.pickLocalDirectory, 'function');
    assert.equal(client.pickLocalDirectory, fakeBridge.pickLocalDirectory);
    const rt = await client.getRuntimeInfo();
    assert.equal(rt.runtime, 'electron-desktop');
    const dir = await client.pickLocalDirectory!();
    assert.equal(dir, 'C:\\Dev\\UnityProjects\\Demo');
    assert.deepEqual(calls, ['getRuntimeInfo', 'pickLocalDirectory']);
  });
});

test('Browser Preview Proxy: does not load adapter until a method is invoked, guards pickLocalDirectory & then', async () => {
  let loadCount = 0;
  const proxy = createLazyAdapterProxy(async () => {
    loadCount += 1;
    return {
      async getRuntimeInfo() {
        return { runtime: 'browser-preview' as const, platform: 'web-sandbox', appVersion: '1.2.0' };
      },
    } as unknown as WorkspaceBridgeApi;
  });

  // Reading capability flags or thenable check must NOT trigger dynamic import
  assert.equal(proxy.pickLocalDirectory, undefined);
  assert.equal((proxy as unknown as { then?: unknown }).then, undefined);
  assert.equal(loadCount, 0);

  // Resolving the proxy itself through Promise.resolve must NOT hang or invoke loader
  const resolvedSelf = await Promise.resolve(proxy);
  assert.equal(resolvedSelf, proxy);
  assert.equal(loadCount, 0);

  // First actual async call triggers dynamic import
  const rt = await proxy.getRuntimeInfo();
  assert.equal(rt.runtime, 'browser-preview');
  assert.equal(loadCount, 1);
});

test('Browser Preview Proxy: concurrent calls share one import Promise and create exactly one instance', async () => {
  let loadCount = 0;
  let instanceCount = 0;
  let releaseLoader!: () => void;
  const loaderGate = new Promise<void>((resolve) => {
    releaseLoader = resolve;
  });

  class FakeAdapter {
    public readonly id: number;
    public constructor() {
      instanceCount += 1;
      this.id = instanceCount;
    }
    public async getRuntimeInfo() {
      return { runtime: 'browser-preview' as const, platform: `web-${this.id}`, appVersion: '1.2.0' };
    }
    public async listProjects() {
      return [{ id: `p-${this.id}`, name: 'Test' }];
    }
    public async getGeminiStatus() {
      return { runtime: 'browser-preview' as const, installed: false, activeModel: `m-${this.id}` };
    }
    public async getOrcaDiagnostics() {
      return { available: false, id: this.id };
    }
    public async getFileTree(projectId: string) {
      return [{ name: projectId, relativePath: projectId, kind: 'directory' as const }];
    }
  }

  const proxy = createLazyAdapterProxy(async () => {
    loadCount += 1;
    await loaderGate;
    return new FakeAdapter() as unknown as WorkspaceBridgeApi;
  });

  const p1 = proxy.getRuntimeInfo();
  const p2 = proxy.listProjects();
  const p3 = proxy.getGeminiStatus();
  const p4 = proxy.getOrcaDiagnostics();

  assert.equal(loadCount, 1);
  assert.equal(instanceCount, 0);

  releaseLoader();
  const [rt, projects, gemini, orca] = await Promise.all([p1, p2, p3, p4]);
  assert.equal(loadCount, 1);
  assert.equal(instanceCount, 1);
  assert.equal(rt.platform, 'web-1');
  assert.equal((projects[0] as { id: string }).id, 'p-1');
  assert.equal(gemini.activeModel, 'm-1');
  assert.equal((orca as unknown as { id: number }).id, 1);

  // Repeated calls and project switching reuse the cached singleton
  await proxy.listProjects();
  await proxy.getFileTree('proj_a');
  assert.equal(loadCount, 1);
  assert.equal(instanceCount, 1);
});

test('Browser Preview Proxy: preserves argument forwarding, receiver (this) binding, and error propagation', async () => {
  class StatefulAdapter {
    private secretTag = 'ctx-ok';
    public async readFile(projectId: string, relativePath: string) {
      if (relativePath === 'missing.cs') {
        throw new Error(`File not found: ${relativePath}`);
      }
      return {
        projectId,
        relativePath,
        content: `${this.secretTag}:${projectId}:${relativePath}`,
      };
    }
    public async saveFile(projectId: string, relativePath: string, content: string, expectedSha256?: string) {
      return { projectId, relativePath, content, sha256: `${this.secretTag}:${expectedSha256 ?? 'none'}` };
    }
  }

  const proxy = createLazyAdapterProxy(async () => new StatefulAdapter() as unknown as WorkspaceBridgeApi);

  const readRes = await proxy.readFile('proj_1', 'Assets/Motor.cs');
  assert.equal(readRes.content, 'ctx-ok:proj_1:Assets/Motor.cs');

  const saveRes = await proxy.saveFile('proj_1', 'Assets/Motor.cs', 'code', 'sha-abc');
  assert.equal(saveRes.sha256, 'ctx-ok:sha-abc');

  await assert.rejects(() => proxy.readFile('proj_1', 'missing.cs'), /File not found: missing\.cs/);

  // Non-existent method throws clear TypeError instead of crashing synchronously
  await assert.rejects(
    () => (proxy as unknown as Record<string, () => Promise<unknown>>).nonExistentMethod(),
    /is not available/i,
  );
});

test('Browser Preview Proxy: failed import resets cached Promise so manual retry succeeds with no auto-retry loop', async () => {
  let attempt = 0;
  const proxy = createLazyAdapterProxy(async () => {
    attempt += 1;
    if (attempt === 1) {
      throw new Error('Failed to fetch dynamically imported module: browserPreviewAdapter.js');
    }
    return {
      async getRuntimeInfo() {
        return { runtime: 'browser-preview' as const, platform: 'web-retry-ok', appVersion: '1.2.0' };
      },
    } as unknown as WorkspaceBridgeApi;
  });

  // First user-triggered call fails cleanly (no automatic retry!)
  await assert.rejects(() => proxy.getRuntimeInfo(), /Failed to fetch dynamically imported module/);
  assert.equal(attempt, 1);

  // Subsequent explicit call retries cleanly and succeeds
  const rt = await proxy.getRuntimeInfo();
  assert.equal(rt.platform, 'web-retry-ok');
  assert.equal(attempt, 2);

  // Cached thereafter
  const rt2 = await proxy.getRuntimeInfo();
  assert.equal(rt2.platform, 'web-retry-ok');
  assert.equal(attempt, 2);
});

test('Browser Preview Proxy: project switching does not create duplicate adapter instances', async () => {
  let created = 0;
  class ProjectAdapter {
    public readonly instanceId = ++created;
    public async getFileTree(projectId: string) {
      return [{ name: `${projectId}-${this.instanceId}`, relativePath: projectId, kind: 'directory' as const }];
    }
    public async readFile(projectId: string, rel: string) {
      return { projectId, relativePath: rel, content: `inst:${this.instanceId}` };
    }
  }

  const proxy = createLazyAdapterProxy(async () => new ProjectAdapter() as unknown as WorkspaceBridgeApi);
  const treeA = await proxy.getFileTree('proj_unity_chronostride');
  const treeB = await proxy.getFileTree('proj_unreal_valkyrie');
  const docB = await proxy.readFile('proj_unreal_valkyrie', 'ValkyrieProto.uproject');

  assert.equal(created, 1);
  assert.equal(treeA[0].name, 'proj_unity_chronostride-1');
  assert.equal(treeB[0].name, 'proj_unreal_valkyrie-1');
  assert.equal(docB.content, 'inst:1');
});

test('App.tsx boot error handling contract: wraps initial boot in try/catch using sanitized reportError with no auto-retry', () => {
  const appSrc = readProjectFile('src/App.tsx');
  const bootStart = appSrc.indexOf('// Initial workspace boot');
  assert.ok(bootStart !== -1, 'Expected initial workspace boot comment in src/App.tsx');
  const bootSection = appSrc.slice(bootStart, bootStart + 1500);

  assert.match(bootSection, /try\s*\{/);
  assert.match(bootSection, /catch\s*\(\s*err\s*\)/);
  assert.match(bootSection, /sanitizeErrorMessage\(err\)/);
  assert.match(bootSection, /reportError\(/);
  // Preserves exact concurrent Category A Promise.all boot ordering (Orca diagnostics deferred to ExecutionWorkspace in Unit 5)
  assert.match(bootSection, /Promise\.all\(\[\s*client\.getRuntimeInfo\(\),\s*client\.listProjects\(\),\s*client\.getGeminiStatus\(\),\s*\]\)/);
  assert.doesNotMatch(bootSection, /getOrcaDiagnostics/);
  // Ensures no automatic retry loop in boot effect
  assert.doesNotMatch(bootSection, /while\s*\(|setInterval\(|setTimeout\(/);
  // Ensures synchronous Electron capability check stays intact
  assert.match(appSrc, /canPickLocalDir=\{Boolean\(client\.pickLocalDirectory\)\}/);
  assert.match(appSrc, /onPickDirectory=\{client\.pickLocalDirectory\}/);
});
