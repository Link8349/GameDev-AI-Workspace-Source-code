import type {
  ActivityLogEntry,
  ApprovalBatch,
  ChatMessage,
  Conversation,
  FileSnapshotRecord,
  GitCheckpointRecord,
  GitRepoState,
  Project,
} from '../../shared/types';

export const PREVIEW_STORAGE_KEY = 'gamedev_ai_workspace_preview_v1';
const SCHEMA_VERSION = 1;

export interface PreviewVirtualFile {
  content: string;
  isBinary: boolean;
  sizeBytes: number;
  modifiedAt: string;
  modifiedByAgent: boolean;
}

export interface PreviewProjectStoreShape {
  project: Project;
  files: Map<string, PreviewVirtualFile>;
  conversations: Conversation[];
  messages: Map<string, ChatMessage[]>;
  approvalBatches: ApprovalBatch[];
  gitState: GitRepoState;
  activityLogs: ActivityLogEntry[];
  snapshots: FileSnapshotRecord[];
  gitCheckpoints: GitCheckpointRecord[];
}

interface SerializedPreviewProjectStore {
  project: Project;
  files: Array<[string, PreviewVirtualFile]>;
  conversations: Conversation[];
  messages: Array<[string, ChatMessage[]]>;
  approvalBatches: ApprovalBatch[];
  gitState: GitRepoState;
  activityLogs: ActivityLogEntry[];
  snapshots: FileSnapshotRecord[];
  gitCheckpoints: GitCheckpointRecord[];
}

interface SerializedPreviewState {
  version: number;
  activeModel: string;
  stores: SerializedPreviewProjectStore[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function serializePreviewState(
  stores: Map<string, PreviewProjectStoreShape>,
  activeModel: string,
): string {
  const payload: SerializedPreviewState = {
    version: SCHEMA_VERSION,
    activeModel,
    stores: Array.from(stores.values()).map((store) => ({
      project: store.project,
      files: Array.from(store.files.entries()),
      conversations: store.conversations,
      messages: Array.from(store.messages.entries()),
      approvalBatches: store.approvalBatches,
      gitState: store.gitState,
      activityLogs: store.activityLogs.slice(0, 150),
      snapshots: store.snapshots.slice(0, 100),
      gitCheckpoints: store.gitCheckpoints.slice(0, 100),
    })),
  };
  return JSON.stringify(payload);
}

export function hydratePreviewState(
  rawJson: string | null,
  fallbackSeeded: Map<string, PreviewProjectStoreShape>,
  fallbackModel: string,
): { stores: Map<string, PreviewProjectStoreShape>; activeModel: string } {
  if (!rawJson) {
    return { stores: fallbackSeeded, activeModel: fallbackModel };
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<SerializedPreviewState>;
    if (
      !parsed ||
      parsed.version !== SCHEMA_VERSION ||
      !Array.isArray(parsed.stores) ||
      parsed.stores.length === 0
    ) {
      return { stores: fallbackSeeded, activeModel: fallbackModel };
    }

    const hydrated = new Map<string, PreviewProjectStoreShape>();
    for (const item of parsed.stores) {
      if (!item?.project?.id || !Array.isArray(item.files)) continue;
      hydrated.set(item.project.id, {
        project: item.project,
        files: new Map<string, PreviewVirtualFile>(item.files),
        conversations: Array.isArray(item.conversations) ? item.conversations : [],
        messages: new Map<string, ChatMessage[]>(Array.isArray(item.messages) ? item.messages : []),
        approvalBatches: Array.isArray(item.approvalBatches) ? item.approvalBatches : [],
        gitState: item.gitState,
        activityLogs: Array.isArray(item.activityLogs) ? item.activityLogs : [],
        snapshots: Array.isArray(item.snapshots) ? item.snapshots : [],
        gitCheckpoints: Array.isArray(item.gitCheckpoints) ? item.gitCheckpoints : [],
      });
    }

    if (hydrated.size === 0) {
      return { stores: fallbackSeeded, activeModel: fallbackModel };
    }

    return {
      stores: hydrated,
      activeModel: typeof parsed.activeModel === 'string' && parsed.activeModel.trim()
        ? parsed.activeModel
        : fallbackModel,
    };
  } catch {
    return { stores: fallbackSeeded, activeModel: fallbackModel };
  }
}

export function loadPreviewStateFromStorage(
  storage: StorageLike | null | undefined,
  fallbackSeeded: Map<string, PreviewProjectStoreShape>,
  fallbackModel: string,
): { stores: Map<string, PreviewProjectStoreShape>; activeModel: string } {
  if (!storage) {
    return { stores: fallbackSeeded, activeModel: fallbackModel };
  }
  try {
    return hydratePreviewState(storage.getItem(PREVIEW_STORAGE_KEY), fallbackSeeded, fallbackModel);
  } catch {
    return { stores: fallbackSeeded, activeModel: fallbackModel };
  }
}

export function savePreviewStateToStorage(
  storage: StorageLike | null | undefined,
  stores: Map<string, PreviewProjectStoreShape>,
  activeModel: string,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PREVIEW_STORAGE_KEY, serializePreviewState(stores, activeModel));
    return true;
  } catch {
    // Ignore storage quota or private-browsing security errors cleanly
    return false;
  }
}
