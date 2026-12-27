import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildDiffModelPaths,
  disposeDiffModelsForOperation,
  disposeEditorModelsExcept,
  disposeModelByPath,
  isDiffModelUri,
  type MinimalMonacoApi,
  type MinimalMonacoModel,
} from '../src/components/monacoModelLifecycle';

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createFakeMonacoApi(initialUris: string[]): {
  api: MinimalMonacoApi;
  models: Map<string, MinimalMonacoModel & { disposedCount: number }>;
  aliveCount(): number;
} {
  const models = new Map<string, MinimalMonacoModel & { disposedCount: number }>();

  const parse = (value: string) => {
    const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(value);
    const scheme = schemeMatch ? schemeMatch[1] : 'file';
    const stripped = schemeMatch ? value.slice(schemeMatch[0].length) : value;
    const normPath = stripped.startsWith('///')
      ? stripped.slice(2)
      : stripped.startsWith('/')
        ? stripped
        : `/${stripped}`;
    const toString = () => `${scheme}://${normPath}`;
    return { scheme, path: normPath, toString };
  };

  for (const raw of initialUris) {
    const parsed = parse(raw);
    const uriStr = parsed.toString();
    const record: MinimalMonacoModel & { disposedCount: number } = {
      uri: parsed,
      disposedCount: 0,
      isDisposed() {
        return record.disposedCount > 0;
      },
      dispose() {
        record.disposedCount += 1;
      },
    };
    models.set(uriStr, record);
  }

  const api: MinimalMonacoApi = {
    Uri: { parse },
    editor: {
      getModel(uri) {
        const m = models.get(uri.toString());
        return m && !m.isDisposed() ? m : null;
      },
      getModels() {
        return Array.from(models.values()).filter((m) => !m.isDisposed());
      },
    },
  };

  return {
    api,
    models,
    aliveCount: () => api.editor.getModels().length,
  };
}

test('Strategy E: monacoSetup uses selective imports, real editor.worker, no Blob URLs, and no dead workers', () => {
  const rawSrc = readWorkspaceFile('src/components/monacoSetup.ts');
  const src = rawSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  // Must NOT use broad monaco-editor barrel import
  assert.equal(/from\s+['"]monaco-editor['"]/.test(src), false, 'Broad monaco-editor import must be removed');
  assert.match(src, /monaco-editor\/editor\/editor\.api\.js/);

  // Must use real Vite-bundled editor.worker.js, NOT inert Blob worker
  assert.match(src, /monaco-editor\/editor\/editor\.worker\.js\?worker/);
  assert.equal(src.includes('URL.createObjectURL'), false, 'No Blob URL worker fallback allowed');
  assert.equal(src.includes('self.onmessage = function() {}'), false, 'Inert Blob worker must be removed');

  // Strategy E only: no rich language-service workers or modes
  for (const forbidden of [
    'ts.worker',
    'css.worker',
    'html.worker',
    'json.worker',
    'tsMode',
    'cssMode',
    'htmlMode',
    'jsonMode',
    'features/json/register',
    'features/css/register',
    'features/html/register',
    'features/typescript/register',
    'cdn.jsdelivr.net',
  ]) {
    assert.equal(src.includes(forbidden), false, `Forbidden Strategy E import/reference found: ${forbidden}`);
  }

  // Lightweight JSON tokenizer preserved
  assert.match(src, /monaco-editor\/languages\/features\/json\/tokenization\.js/);
  assert.match(src, /createJsonTokenizationSupport\(true\)/);

  // Idempotent config guard + theme + local loader config
  assert.match(src, /if \(configured\) return;/);
  assert.match(src, /defineTheme\('gamedev-dark'/);
  assert.match(src, /loader\.config\(\{\s*monaco\s*\}\)/);
});

test('Strategy E: all required language definitions are registered', () => {
  const src = readWorkspaceFile('src/components/monacoSetup.ts');
  for (const lang of [
    'csharp',
    'cpp',
    'javascript',
    'typescript',
    'yaml',
    'xml',
    'markdown',
    'html',
    'css',
    'python',
    'shell',
    'ini',
  ]) {
    assert.match(
      src,
      new RegExp(`monaco-editor/languages/definitions/${lang}/register\\.js`),
      `Missing required language registration: ${lang}`,
    );
  }
  // JSON is registered via lightweight tokenizer, plaintext is built-in
  assert.match(src, /id:\s*'json'/);
  assert.match(src, /'plaintext'/);
});

test('CodeEditorPane initializes Monaco synchronously and fixes DiffEditor model retention', () => {
  const src = readWorkspaceFile('src/components/CodeEditorPane.tsx');

  // Synchronous top-level call BEFORE component mounts <Editor> or <DiffEditor>
  assert.match(src, /^ensureMonacoConfigured\(\);/m);
  assert.equal(/useEffect\(\s*\(\)\s*=>\s*\{\s*ensureMonacoConfigured\(\);/.test(src), false);

  // DiffEditor must NOT retain unnamed leaked models and must detach before disposal
  assert.equal(src.includes('keepCurrentOriginalModel'), false);
  assert.equal(src.includes('keepCurrentModifiedModel'), false);
  assert.match(src, /<ManagedDiffEditor[\s\S]*key=\{op\.id\}/);
  assert.match(src, /buildDiffModelPaths\(operationId\)/);
  assert.match(src, /diffEditor\.setModel\(null\)/);
  assert.match(src, /diffEditor\.dispose\(\)/);

  // Editor preserves open-tab models (undo stack & view state) across workspace navigation
  assert.match(src, /<Editor[\s\S]*keepCurrentModel/);

  // Shader fallback stays mapped to cpp
  assert.match(src, /\.shader/);
  assert.match(src, /\.hlsl/);
  assert.equal(src.includes('cdn.jsdelivr.net'), false);
});

test('App.tsx cleans up Monaco models on tab close, rename, project switch, and project removal', () => {
  const src = readWorkspaceFile('src/App.tsx');
  assert.match(src, /disposeEditorModelByPath\(relativePath\)/);
  assert.match(src, /disposeEditorModelByPath\(oldPath\)/);
  assert.match(src, /disposeEditorModelsExcept\(new Set\(\)\)/);
});

test('Electron security settings and Vite base/alias remain preserved', () => {
  const viteCfg = readWorkspaceFile('vite.config.ts');
  assert.match(viteCfg, /base:\s*'\.\/'/);
  assert.match(viteCfg, /'@monaco-esm':/);

  const electronMain = readWorkspaceFile('electron/main/index.ts');
  assert.match(electronMain, /contextIsolation:\s*true/);
  assert.match(electronMain, /nodeIntegration:\s*false/);
  assert.match(electronMain, /sandbox:\s*true/);
  assert.match(electronMain, /webSecurity:\s*true/);
});

test('Model lifecycle helper: tab close disposes only target tab and never affects other tabs or diff models', () => {
  const diff = buildDiffModelPaths('op-123');
  assert.equal(isDiffModelUri(diff.originalModelPath), true);
  assert.equal(isDiffModelUri(diff.modifiedModelPath), true);

  const fake = createFakeMonacoApi([
    'Assets/Scripts/CharacterMotor.cs',
    'Assets/Scripts/PlayerInputBridge.cs',
    'Packages/manifest.json',
    diff.originalModelPath,
    diff.modifiedModelPath,
  ]);
  assert.equal(fake.aliveCount(), 5);

  const closed = disposeModelByPath(fake.api, 'Assets/Scripts/PlayerInputBridge.cs');
  assert.equal(closed, true);
  assert.equal(fake.aliveCount(), 4);

  // Attempting to close a diff model URI via tab cleanup must be ignored
  const diffIgnored = disposeModelByPath(fake.api, diff.originalModelPath);
  assert.equal(diffIgnored, false);
  assert.equal(fake.aliveCount(), 4);

  // Remaining open tabs stay alive
  assert.ok(fake.api.editor.getModel(fake.api.Uri.parse('Assets/Scripts/CharacterMotor.cs')));
  assert.ok(fake.api.editor.getModel(fake.api.Uri.parse('Packages/manifest.json')));
});

test('Model lifecycle helper: project switch clears old project models while sparing active DiffEditor models', () => {
  const diff = buildDiffModelPaths('op-999');
  const fake = createFakeMonacoApi([
    'Assets/Scripts/OldA.cs',
    'Assets/Scripts/OldB.cs',
    diff.originalModelPath,
    diff.modifiedModelPath,
  ]);

  const disposed = disposeEditorModelsExcept(fake.api, new Set());
  assert.equal(disposed, 2);
  assert.equal(fake.aliveCount(), 2);

  // Diff models remain untouched until their own DiffEditor unmounts
  assert.ok(fake.api.editor.getModel(fake.api.Uri.parse(diff.originalModelPath)));
  assert.ok(fake.api.editor.getModel(fake.api.Uri.parse(diff.modifiedModelPath)));

  // Repeated DiffEditor open/close cycles keep count at 0 after cleanup
  const diffDisposed = disposeDiffModelsForOperation(fake.api, 'op-999');
  assert.equal(diffDisposed, 2);
  assert.equal(fake.aliveCount(), 0);
});
