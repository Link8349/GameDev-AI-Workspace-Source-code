import type { FileDocument } from '../../shared/types';

export interface EditorTabState {
  doc: FileDocument;
  draftContent: string;
  isDirty: boolean;
}

export interface SaveFileTarget {
  relativePath: string;
  content: string;
  expectedSha256: string;
}

/**
 * Updates draft content for a single tab without mutating other open tabs.
 */
export function applyDraftChangeToTabs(
  tabs: readonly EditorTabState[],
  relativePath: string,
  value: string,
): EditorTabState[] {
  return tabs.map((tab) =>
    tab.doc.relativePath === relativePath
      ? { ...tab, draftContent: value, isDirty: value !== tab.doc.content }
      : tab,
  );
}

/**
 * Resolves the exact payload to persist for an active editor save request.
 * Uses the latest content override (e.g. from Monaco's live model) when provided
 * so keyboard saves never read stale React closure state.
 */
export function resolveSaveTarget(
  tabs: readonly EditorTabState[],
  relativePath: string | null,
  contentOverride?: string,
): SaveFileTarget | null {
  if (!relativePath) return null;
  const tab = tabs.find((t) => t.doc.relativePath === relativePath);
  if (!tab || tab.doc.isBinary) return null;
  return {
    relativePath: tab.doc.relativePath,
    content: contentOverride !== undefined ? contentOverride : tab.draftContent,
    expectedSha256: tab.doc.sha256,
  };
}

/**
 * Applies a confirmed save result ONLY to the saved tab.
 * - Never alters dirty state of any other tab.
 * - If the user typed more edits while saveFile() was in flight, preserves the newer
 *   draftContent and keeps isDirty = true while updating the persisted base doc.
 */
export function applySaveSuccessToTabs(
  tabs: readonly EditorTabState[],
  relativePath: string,
  savedDoc: FileDocument,
  savedContent: string,
): EditorTabState[] {
  return tabs.map((tab) => {
    if (tab.doc.relativePath !== relativePath) return tab;
    const editedWhileSaving = tab.draftContent !== savedContent;
    if (editedWhileSaving) {
      return {
        doc: savedDoc,
        draftContent: tab.draftContent,
        isDirty: tab.draftContent !== savedDoc.content,
      };
    }
    return {
      doc: savedDoc,
      draftContent: savedDoc.content,
      isDirty: false,
    };
  });
}

/**
 * Prevents overlapping duplicate save invocations for the same file path
 * (e.g. rapid repeated Ctrl+S presses while an IPC save is still in flight).
 */
export class ScopedSaveCoordinator {
  private inFlightPaths = new Set<string>();

  public isSaving(relativePath: string): boolean {
    return this.inFlightPaths.has(relativePath);
  }

  public async runSave(
    relativePath: string,
    executor: () => Promise<void>,
  ): Promise<'executed' | 'skipped-in-flight'> {
    if (this.inFlightPaths.has(relativePath)) {
      return 'skipped-in-flight';
    }
    this.inFlightPaths.add(relativePath);
    try {
      await executor();
      return 'executed';
    } finally {
      this.inFlightPaths.delete(relativePath);
    }
  }
}
