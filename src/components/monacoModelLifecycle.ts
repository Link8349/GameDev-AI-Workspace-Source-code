/**
 * Pure, dependency-free Monaco model lifecycle helpers.
 * Accepts a minimal Monaco-like editor/Uri adapter so it can be unit-tested in Node
 * without loading browser globals or Monaco workers.
 */

export interface MinimalMonacoModel {
  uri: {
    scheme?: string;
    path?: string;
    toString(): string;
  };
  isDisposed(): boolean;
  dispose(): void;
}

export interface MinimalMonacoApi {
  Uri: {
    parse(value: string): { toString(): string; path?: string; scheme?: string };
  };
  editor: {
    getModel(uri: { toString(): string }): MinimalMonacoModel | null;
    getModels(): MinimalMonacoModel[];
  };
}

export const DIFF_ORIGINAL_SCHEME = 'diff-orig';
export const DIFF_MODIFIED_SCHEME = 'diff-mod';

export function buildDiffModelPaths(operationId: string): {
  originalModelPath: string;
  modifiedModelPath: string;
} {
  const safeId = encodeURIComponent(operationId || 'default');
  return {
    originalModelPath: `${DIFF_ORIGINAL_SCHEME}:///${safeId}`,
    modifiedModelPath: `${DIFF_MODIFIED_SCHEME}:///${safeId}`,
  };
}

export function isDiffModelUri(uriString: string): boolean {
  return (
    uriString.startsWith(`${DIFF_ORIGINAL_SCHEME}:`) ||
    uriString.startsWith(`${DIFF_MODIFIED_SCHEME}:`)
  );
}

function normalizeComparablePath(uri: { path?: string; toString(): string }): string {
  const raw = uri.path || uri.toString();
  return raw.replace(/^\/+/, '');
}

/**
 * Disposes only the editor model matching `relativePath`.
 * Never touches models belonging to other open tabs or DiffEditor sessions.
 */
export function disposeModelByPath(monacoApi: MinimalMonacoApi, relativePath: string): boolean {
  if (!relativePath) return false;
  const targetUri = monacoApi.Uri.parse(relativePath);
  const direct = monacoApi.editor.getModel(targetUri);
  if (direct && !direct.isDisposed() && !isDiffModelUri(direct.uri.toString())) {
    direct.dispose();
    return true;
  }

  const normalizedTarget = normalizeComparablePath(targetUri);
  for (const model of monacoApi.editor.getModels()) {
    if (model.isDisposed()) continue;
    const uriStr = model.uri.toString();
    if (isDiffModelUri(uriStr)) continue;
    if (normalizeComparablePath(model.uri) === normalizedTarget) {
      model.dispose();
      return true;
    }
  }
  return false;
}

/**
 * Disposes non-diff editor models whose normalized path is NOT in `keepPaths`.
 * Active DiffEditor models (diff-orig:/diff-mod:) are never touched.
 */
export function disposeEditorModelsExcept(
  monacoApi: MinimalMonacoApi,
  keepPaths: ReadonlySet<string>,
): number {
  const normalizedKeep = new Set<string>();
  for (const p of keepPaths) {
    if (!p) continue;
    normalizedKeep.add(normalizeComparablePath(monacoApi.Uri.parse(p)));
  }

  let disposedCount = 0;
  for (const model of monacoApi.editor.getModels()) {
    if (model.isDisposed()) continue;
    const uriStr = model.uri.toString();
    if (isDiffModelUri(uriStr)) continue;
    if (!normalizedKeep.has(normalizeComparablePath(model.uri))) {
      model.dispose();
      disposedCount += 1;
    }
  }
  return disposedCount;
}

/**
 * Disposes all non-disposed DiffEditor models created with our deterministic diff schemes.
 */
export function disposeDiffModelsForOperation(
  monacoApi: MinimalMonacoApi,
  operationId: string,
): number {
  const { originalModelPath, modifiedModelPath } = buildDiffModelPaths(operationId);
  let disposedCount = 0;
  for (const p of [originalModelPath, modifiedModelPath]) {
    const model = monacoApi.editor.getModel(monacoApi.Uri.parse(p));
    if (model && !model.isDisposed()) {
      model.dispose();
      disposedCount += 1;
    }
  }
  return disposedCount;
}
