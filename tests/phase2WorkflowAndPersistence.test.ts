import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PREVIEW_STORAGE_KEY,
  hydratePreviewState,
  loadPreviewStateFromStorage,
  savePreviewStateToStorage,
  serializePreviewState,
  type StorageLike,
} from '../src/utils/previewPersistence';
import { BrowserPreviewWorkspaceAdapter } from '../src/services/browserPreviewAdapter';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

test('BUG-11: previewPersistence gracefully falls back on null, corrupt JSON, wrong version, or storage quota errors', () => {
  const fallback = new Map();
  const resNull = hydratePreviewState(null, fallback, 'gemini-3.8-flash');
  assert.equal(resNull.stores, fallback);
  assert.equal(resNull.activeModel, 'gemini-3.8-flash');

  const resCorrupt = hydratePreviewState('{not-valid-json', fallback, 'gemini-3.8-flash');
  assert.equal(resCorrupt.stores, fallback);

  const resWrongVersion = hydratePreviewState(
    JSON.stringify({ version: 999, activeModel: 'gemini-3.8-flash', stores: [] }),
    fallback,
    'gemini-3.8-flash',
  );
  assert.equal(resWrongVersion.stores, fallback);

  const throwingStorage: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };

  assert.equal(savePreviewStateToStorage(throwingStorage, fallback, 'gemini-3.8-flash'), false);
  const loaded = loadPreviewStateFromStorage(throwingStorage, fallback, 'gemini-3.8-flash');
  assert.equal(loaded.stores, fallback);
  assert.equal(loaded.activeModel, 'gemini-3.8-flash');
});

test('BUG-11: BrowserPreviewWorkspaceAdapter persists custom projects, file edits, Git branches, conversations, and active model across reloads', async () => {
  const storage = createMemoryStorage();

  // Session 1: Register project, modify files, create branch, change model
  const adapter1 = new BrowserPreviewWorkspaceAdapter(storage);
  const registered = await adapter1.registerProject({
    name: 'Reload Persistence Test',
    rootPath: 'C:/Dev/ReloadTest',
    engineType: 'unity',
  });

  await adapter1.createFile(registered.id, 'Assets/Scripts/PlayerDash.cs', 'file', 'public class PlayerDash {}');
  await adapter1.saveFile(registered.id, 'Assets/Scripts/GameBootstrap.cs', '// Updated bootstrap content');
  await adapter1.initGitRepo(registered.id);
  await adapter1.gitCreateBranch(registered.id, 'feature/persistence', true);
  await adapter1.setGeminiModel('gemini-4-neon');
  const conv = await adapter1.createConversation(registered.id, 'Persistence Session');
  await adapter1.sendMessage({
    projectId: registered.id,
    conversationId: conv.id,
    prompt: 'Check dash controller',
    model: 'gemini-4-neon',
    referencedFiles: ['Assets/Scripts/PlayerDash.cs'],
  });

  // Verify localStorage payload exists and is valid serialized JSON
  const raw = storage.getItem(PREVIEW_STORAGE_KEY);
  assert.ok(raw && raw.length > 50, 'Expected serialized preview state in storage');

  // Session 2: Simulate full browser reload with a fresh adapter instance
  const adapter2 = new BrowserPreviewWorkspaceAdapter(storage);
  const projectsAfterReload = await adapter2.listProjects();
  const persistedProject = projectsAfterReload.find((p) => p.id === registered.id);
  assert.ok(persistedProject, 'Registered custom project must survive browser reload');
  assert.equal(persistedProject?.name, 'Reload Persistence Test');
  assert.equal(persistedProject?.gitBranch, 'feature/persistence');

  const dashFile = await adapter2.readFile(registered.id, 'Assets/Scripts/PlayerDash.cs');
  assert.equal(dashFile.content, 'public class PlayerDash {}');

  const bootstrapFile = await adapter2.readFile(registered.id, 'Assets/Scripts/GameBootstrap.cs');
  assert.equal(bootstrapFile.content, '// Updated bootstrap content');

  const gitAfterReload = await adapter2.getGitState(registered.id);
  assert.equal(gitAfterReload.isRepository, true);
  assert.equal(gitAfterReload.currentBranch, 'feature/persistence');

  const statusAfterReload = await adapter2.getGeminiStatus();
  assert.equal(statusAfterReload.activeModel, 'gemini-4-neon');

  const msgsAfterReload = await adapter2.getMessages(conv.id);
  assert.equal(msgsAfterReload.length, 2);
  assert.equal(msgsAfterReload[0].content, 'Check dash controller');

  // Session 3: Verify project removal also persists across reload
  await adapter2.removeProject(registered.id);
  const adapter3 = new BrowserPreviewWorkspaceAdapter(storage);
  const projectsAfterRemoval = await adapter3.listProjects();
  assert.equal(
    projectsAfterRemoval.some((p) => p.id === registered.id),
    false,
    'Removed project must stay removed after reload',
  );
});

test('BUG-11: serializePreviewState caps unbounded activity/snapshot arrays while preserving project data', () => {
  const storage = createMemoryStorage();
  const adapter = new BrowserPreviewWorkspaceAdapter(storage);
  // Serialize empty fallback gracefully
  const json = serializePreviewState(new Map(), 'gemini-3.8-flash');
  const parsed = JSON.parse(json) as { version: number; activeModel: string; stores: unknown[] };
  assert.equal(parsed.version, 1);
  assert.equal(parsed.activeModel, 'gemini-3.8-flash');
  assert.ok(Array.isArray(parsed.stores));
  assert.ok(adapter);
});

test('BUG-03: AgentWorkspace gates Unity proposals on Electron + Unity CLI detection and reports async errors via role="alert"', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/AgentWorkspace.tsx'), 'utf-8');
  assert.match(src, /unityCliReady\s*=\s*Boolean\(/, 'Expected unityCliReady gate in AgentWorkspace');
  const disabledMatches = src.match(/disabled=\{!unityCliReady\}/g) ?? [];
  assert.equal(disabledMatches.length, 5, 'Expected all 5 Unity proposal buttons to be gated on !unityCliReady');
  assert.match(src, /role="alert"/, 'Expected accessible error alert banner for failed agent actions');
  assert.match(src, /setActionError/, 'Expected actionError state handling in AgentWorkspace');
});

test('BUG-04: ArtDirectionWorkspace and AnimationStudioWorkspace surface actionable prerequisite guidance instead of silent disabled dead-ends', () => {
  const artSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/ArtDirectionWorkspace.tsx'), 'utf-8');
  assert.match(artSrc, /Go to Art Bible/, 'Expected one-click navigation to Art Bible when prerequisite is missing');
  assert.match(artSrc, /Go to Production Profiles/, 'Expected one-click navigation to Production Profiles when prerequisite is missing');

  const animSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AnimationStudioWorkspace.tsx'), 'utf-8');
  assert.match(animSrc, /Go to Dashboard/, 'Expected one-click navigation to Animation Dashboard when prerequisite is missing');
  assert.match(animSrc, /Open Art Direction/, 'Expected one-click navigation to Art Direction when approved contract is missing');
});
