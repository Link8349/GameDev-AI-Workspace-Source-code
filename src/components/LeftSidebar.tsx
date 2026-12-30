import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  History,
  Layers,
  Link2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  ExternalLink,
  Box,
  Pencil,
  Users,
  BookOpen,
  Brain,
  Cloud,
  Bot,
  Check,
} from 'lucide-react';
import type {
  ContentSearchMatch,
  Conversation,
  FileNode,
  GitRepoState,
  Project,
  TeamWorkspaceSnapshot,
} from '../../shared/types';
import type { TeamWorkspaceTab } from './TeamWorkspace';

export type LeftSidebarSection = 'projects' | 'explorer' | 'git' | 'sessions' | 'team';

export function canSubmitGitCommit(input: {
  message: string;
  changedFilesCount: number;
  isRepository: boolean;
  busy: boolean;
}): boolean {
  return (
    !input.busy &&
    input.isRepository &&
    input.changedFilesCount > 0 &&
    input.message.trim().length > 0
  );
}

interface LeftSidebarProps {
  width: number;
  activeSection: LeftSidebarSection;
  onChangeSection: (section: LeftSidebarSection) => void;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (projectId: string) => void;
  onRefreshProject: (projectId: string) => void;
  onRemoveProject: (projectId: string) => void;
  onOpenProjectFolder: (projectId: string) => void;
  onOpenRegisterProject: () => void;
  // Explorer
  fileTree: FileNode[];
  activeFilePath: string | null;
  onOpenFile: (relativePath: string) => void;
  onRequestNewFile: (kind: 'file' | 'directory') => void;
  onRequestDeleteFile: (relativePath: string) => void;
  onRequestRenameFile: (relativePath: string) => void;
  onSearchCode: (query: string) => Promise<ContentSearchMatch[]>;
  // Git
  gitState: GitRepoState | null;
  gitSyncBusy?: boolean;
  onInitGit: () => Promise<void>;
  onGitCommit: (message: string, files?: string[]) => Promise<boolean | void>;
  onGitCreateBranch: (name: string) => Promise<void>;
  onGitCheckoutBranch: (name: string) => Promise<void>;
  onGitRevertCommit: (hash: string) => Promise<void>;
  onGitSetRemote?: (remoteName: string, remoteUrl: string) => Promise<void>;
  onGitFetch?: () => Promise<void>;
  onRequestGitPull?: () => void;
  onRequestGitPush?: () => void;
  onGitMarkConflictResolved?: (relativePath: string) => Promise<void>;
  onRequestGitAbortMerge?: () => void;
  // Conversations
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (conversationId: string) => void;
  onCreateConversation: () => void;
  // Team Collaboration
  teamSnapshot?: TeamWorkspaceSnapshot | null;
  activeTeamTab?: TeamWorkspaceTab;
  onOpenTeamTab?: (tab: TeamWorkspaceTab) => void;
}

export function LeftSidebar({
  width,
  activeSection,
  onChangeSection,
  projects,
  activeProject,
  onSelectProject,
  onRefreshProject,
  onRemoveProject,
  onOpenProjectFolder,
  onOpenRegisterProject,
  fileTree,
  activeFilePath,
  onOpenFile,
  onRequestNewFile,
  onRequestDeleteFile,
  onRequestRenameFile,
  onSearchCode,
  gitState,
  gitSyncBusy = false,
  onInitGit,
  onGitCommit,
  onGitCreateBranch,
  onGitCheckoutBranch,
  onGitRevertCommit,
  onGitSetRemote,
  onGitFetch,
  onRequestGitPull,
  onRequestGitPush,
  onGitMarkConflictResolved,
  onRequestGitAbortMerge,
  conversations,
  activeConversationId,
  onSelectConversation,
  onCreateConversation,
  teamSnapshot,
  activeTeamTab,
  onOpenTeamTab,
}: LeftSidebarProps) {
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () => new Set(['Assets', 'Assets/Scripts', 'Assets/Scripts/Movement', 'Packages', 'ProjectSettings', 'Source', 'Source/ValkyrieProto']),
  );
  const [explorerMode, setExplorerMode] = useState<'tree' | 'search'>('tree');
  const [fileFilter, setFileFilter] = useState('');
  const [codeQuery, setCodeQuery] = useState('');
  const [codeMatches, setCodeMatches] = useState<ContentSearchMatch[]>([]);
  const [searchingCode, setSearchingCode] = useState(false);
  const [hasSearchedCode, setHasSearchedCode] = useState(false);
  const [codeSearchError, setCodeSearchError] = useState<string | null>(null);

  // Git local form state
  const [commitMessage, setCommitMessage] = useState('');
  const [commitError, setCommitError] = useState<string | null>(null);
  const [selectedCommitFiles, setSelectedCommitFiles] = useState<Set<string>>(() => new Set());
  const [selectionCustomized, setSelectionCustomized] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [branchError, setBranchError] = useState<string | null>(null);
  const [editingRemote, setEditingRemote] = useState(false);
  const [remoteUrlInput, setRemoteUrlInput] = useState('');
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [gitBusy, setGitBusy] = useState(false);

  const changedFilePathsKey = useMemo(
    () => (gitState?.changedFiles ?? []).map((f) => f.relativePath).join('\n'),
    [gitState?.changedFiles],
  );

  useEffect(() => {
    const paths = (gitState?.changedFiles ?? []).map((f) => f.relativePath);
    if (!selectionCustomized) {
      setSelectedCommitFiles(new Set(paths));
    } else {
      setSelectedCommitFiles((prev) => {
        const available = new Set(paths);
        const retained = new Set<string>();
        for (const p of prev) {
          if (available.has(p)) retained.add(p);
        }
        return retained;
      });
    }
    if (paths.length === 0) {
      setSelectionCustomized(false);
    }
  }, [changedFilePathsKey, selectionCustomized, gitState?.changedFiles]);

  useEffect(() => {
    setCodeQuery('');
    setCodeMatches([]);
    setHasSearchedCode(false);
    setCodeSearchError(null);
    setEditingRemote(false);
    setRemoteError(null);
    setSelectionCustomized(false);
  }, [activeProject?.id]);

  useEffect(() => {
    if (!activeFilePath) return;
    const parts = activeFilePath.split('/');
    if (parts.length <= 1) return;
    setExpandedDirs((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!next.has(dir)) {
          next.add(dir);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeFilePath]);

  const toggleDir = (relPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const filteredTree = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return fileTree;
    const filterNodes = (nodes: FileNode[]): FileNode[] => {
      const out: FileNode[] = [];
      for (const node of nodes) {
        if (node.kind === 'file') {
          if (node.name.toLowerCase().includes(q) || node.relativePath.toLowerCase().includes(q)) {
            out.push(node);
          }
        } else if (node.children) {
          const kids = filterNodes(node.children);
          if (kids.length > 0 || node.name.toLowerCase().includes(q)) {
            out.push({ ...node, children: kids });
          }
        }
      }
      return out;
    };
    return filterNodes(fileTree);
  }, [fileTree, fileFilter]);

  const handleRunCodeSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = codeQuery.trim();
    if (!trimmed) {
      setCodeMatches([]);
      setHasSearchedCode(false);
      setCodeSearchError(null);
      return;
    }
    setSearchingCode(true);
    setCodeSearchError(null);
    try {
      const results = await onSearchCode(trimmed);
      setCodeMatches(results);
      setHasSearchedCode(true);
    } catch (err) {
      setCodeMatches([]);
      setHasSearchedCode(true);
      setCodeSearchError(err instanceof Error ? err.message : 'Code search failed.');
    } finally {
      setSearchingCode(false);
    }
  };

  const handleCommitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCommitError(null);
    if (!commitMessage.trim()) {
      setCommitError('Enter a commit message before committing.');
      return;
    }
    const allPaths = (gitState?.changedFiles ?? []).map((f) => f.relativePath);
    const chosen = selectionCustomized
      ? allPaths.filter((p) => selectedCommitFiles.has(p))
      : allPaths;
    if (chosen.length === 0) {
      setCommitError('Select at least one changed file to commit.');
      return;
    }
    setGitBusy(true);
    try {
      const committed = await onGitCommit(
        commitMessage.trim(),
        chosen.length === allPaths.length ? undefined : chosen,
      );
      if (committed !== false) {
        setCommitMessage('');
        setSelectionCustomized(false);
      }
    } catch (err) {
      setCommitError(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setGitBusy(false);
    }
  };

  const handleConnectRemoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onGitSetRemote) return;
    setRemoteError(null);
    const trimmed = remoteUrlInput.trim();
    if (!trimmed) {
      setRemoteError('Enter a remote Git repository URL.');
      return;
    }
    setGitBusy(true);
    try {
      await onGitSetRemote('origin', trimmed);
      setEditingRemote(false);
      setRemoteUrlInput('');
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Failed to connect remote.');
    } finally {
      setGitBusy(false);
    }
  };

  const handleBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBranchError(null);
    if (!newBranchName.trim()) {
      setBranchError('Enter a branch name.');
      return;
    }
    setGitBusy(true);
    try {
      await onGitCreateBranch(newBranchName.trim());
      setNewBranchName('');
    } catch (err) {
      setBranchError(err instanceof Error ? err.message : 'Failed to create branch');
    } finally {
      setGitBusy(false);
    }
  };

  const renderFileIcon = (node: FileNode) => {
    if (node.isBinary) return <Box className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />;
    if (node.unityAssetKind === 'script' || node.extension === '.cpp' || node.extension === '.h' || node.extension === '.ts') {
      return <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />;
    }
    if (node.extension === '.json' || node.extension === '.asmdef' || node.extension === '.uproject') {
      return <FileJson className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />;
    }
    return <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
  };

  const renderTreeNodes = (nodes: FileNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.kind === 'directory') {
        const isOpen = fileFilter.trim().length > 0 || expandedDirs.has(node.relativePath);
        return (
          <div key={node.relativePath}>
            <button
              type="button"
              onClick={() => toggleDir(node.relativePath)}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-left text-xs text-slate-300 hover:bg-[#191f2b] hover:text-slate-100 transition-colors"
              aria-expanded={isOpen}
            >
              {isOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              )}
              {isOpen ? (
                <FolderOpen className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              ) : (
                <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {isOpen && node.children && <div>{renderTreeNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isActive = activeFilePath === node.relativePath;
      return (
        <div
          key={node.relativePath}
          className={`group flex items-center pr-1.5 transition-colors ${
            isActive ? 'bg-[#1d2638] text-slate-100' : 'text-slate-300 hover:bg-[#191f2b]'
          }`}
        >
          <button
            type="button"
            onClick={() => onOpenFile(node.relativePath)}
            style={{ paddingLeft: `${22 + depth * 14}px` }}
            className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 text-left text-xs"
          >
            {renderFileIcon(node)}
            <span className="truncate">{node.name}</span>
            {node.modifiedByAgent && (
              <span className="text-[10px] font-mono text-blue-400 shrink-0" title="Modified by Gemini">
                AI
              </span>
            )}
            {node.gitStatus && (
              <span
                className={`ml-auto font-mono text-[10px] shrink-0 ${
                  node.gitStatus === 'M'
                    ? 'text-amber-400'
                    : node.gitStatus === 'A' || node.gitStatus === '?'
                      ? 'text-emerald-400'
                      : 'text-red-400'
                }`}
              >
                {node.gitStatus}
              </span>
            )}
          </button>
          <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => onRequestRenameFile(node.relativePath)}
              aria-label={`Rename ${node.name}`}
              className="p-1 text-slate-400 hover:text-slate-100 rounded"
            >
              <Pencil className="w-3 h-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onRequestDeleteFile(node.relativePath)}
              aria-label={`Delete ${node.name}`}
              className="p-1 text-slate-400 hover:text-red-400 rounded"
            >
              <Trash2 className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      );
    });

  return (
    <aside
      aria-label="Workspace navigation"
      style={{ width }}
      className="shrink-0 flex bg-[#141821] border-r border-[#252d3d] overflow-hidden"
    >
      {/* Slim Vertical Activity Rail */}
      <div className="w-11 shrink-0 flex flex-col items-center py-2 gap-1 bg-[#10141c] border-r border-[#252d3d]">
        {(
          [
            { id: 'explorer', label: 'Project Explorer', icon: FolderOpen },
            { id: 'projects', label: 'Projects', icon: Layers },
            { id: 'git', label: 'Git Version Control', icon: GitBranch },
            { id: 'sessions', label: 'Agent Sessions', icon: MessageSquare },
            { id: 'team', label: 'Team Collaboration', icon: Users },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeSection(item.id)}
              aria-label={item.label}
              aria-pressed={active}
              title={item.label}
              className={`w-9 h-9 flex items-center justify-center rounded transition-colors ${
                active ? 'bg-[#1f293d] text-blue-400' : 'text-slate-400 hover:text-slate-200 hover:bg-[#191f2b]'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {/* Section Panel */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {activeSection === 'explorer' && (
          <>
            <div className="h-9 px-3 flex items-center justify-between border-b border-[#252d3d] shrink-0">
              <span className="text-xs font-semibold text-slate-200">Explorer</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onRequestNewFile('file')}
                  aria-label="Create new file"
                  title="New File"
                  className="p-1 text-slate-400 hover:text-slate-100 rounded"
                >
                  <FilePlus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onRequestNewFile('directory')}
                  aria-label="Create new folder"
                  title="New Folder"
                  className="p-1 text-slate-400 hover:text-slate-100 rounded"
                >
                  <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                {activeProject && (
                  <button
                    type="button"
                    onClick={() => onRefreshProject(activeProject.id)}
                    aria-label="Refresh project files"
                    title="Refresh"
                    className="p-1 text-slate-400 hover:text-slate-100 rounded"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {/* Explorer Tree / Code Search Switch */}
            <div className="p-2 border-b border-[#252d3d] space-y-2 shrink-0">
              <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#0e1116] border border-[#252d3d] rounded">
                <button
                  type="button"
                  onClick={() => setExplorerMode('tree')}
                  className={`py-1 text-[11px] font-medium rounded transition-colors ${
                    explorerMode === 'tree' ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Files
                </button>
                <button
                  type="button"
                  onClick={() => setExplorerMode('search')}
                  className={`py-1 text-[11px] font-medium rounded transition-colors ${
                    explorerMode === 'search' ? 'bg-[#1f293d] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Search Code
                </button>
              </div>

              {explorerMode === 'tree' ? (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" aria-hidden="true" />
                  <input
                    type="text"
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    placeholder="Filter files..."
                    aria-label="Filter project files"
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-200 placeholder:text-slate-500"
                  />
                </div>
              ) : (
                <form onSubmit={handleRunCodeSearch} className="flex gap-1">
                  <input
                    type="text"
                    value={codeQuery}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCodeQuery(next);
                      setHasSearchedCode(false);
                      setCodeSearchError(null);
                      if (!next.trim()) {
                        setCodeMatches([]);
                      }
                    }}
                    placeholder="Search in C#, JSON..."
                    aria-label="Search within project source code"
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-200 placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    disabled={searchingCode || !codeQuery.trim()}
                    className="px-2.5 py-1.5 text-xs font-medium bg-[#1f293d] hover:bg-[#2a3854] disabled:opacity-45 disabled:cursor-not-allowed text-slate-100 rounded shrink-0"
                  >
                    {searchingCode ? '...' : 'Find'}
                  </button>
                </form>
              )}
            </div>

            <div className="flex-1 overflow-y-auto py-1">
              {explorerMode === 'tree' ? (
                filteredTree.length > 0 ? (
                  renderTreeNodes(filteredTree)
                ) : (
                  <p className="px-3 py-6 text-xs text-slate-500 text-center">No matching files in project.</p>
                )
              ) : searchingCode ? (
                <p className="px-3 py-4 text-xs text-slate-400">Searching source files...</p>
              ) : codeSearchError ? (
                <p role="alert" className="px-3 py-4 text-xs text-red-400 text-center">
                  {codeSearchError}
                </p>
              ) : codeMatches.length > 0 ? (
                <div className="divide-y divide-[#1f2633]">
                  {codeMatches.map((m, idx) => (
                    <button
                      key={`${m.relativePath}:${m.lineNumber}:${idx}`}
                      type="button"
                      onClick={() => onOpenFile(m.relativePath)}
                      className="w-full px-3 py-2 text-left hover:bg-[#191f2b] transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-slate-200 truncate">{m.relativePath.split('/').pop()}</span>
                        <span className="font-mono text-slate-500 tabular-nums shrink-0">L{m.lineNumber}</span>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-400 truncate">{m.linePreview}</p>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-3 py-6 text-xs text-slate-500 text-center">
                  {hasSearchedCode
                    ? 'No source matches found.'
                    : codeQuery.trim()
                      ? 'Press Enter or click Find to search project scripts.'
                      : 'Search symbols or text across project scripts.'}
                </p>
              )}
            </div>
          </>
        )}

        {activeSection === 'projects' && (
          <>
            <div className="h-9 px-3 flex items-center justify-between border-b border-[#252d3d] shrink-0">
              <span className="text-xs font-semibold text-slate-200">Registered Projects</span>
              <button
                type="button"
                onClick={onOpenRegisterProject}
                aria-label="Add project"
                className="p-1 text-slate-400 hover:text-slate-100 rounded"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#252d3d]">
              {projects.map((proj) => {
                const active = activeProject?.id === proj.id;
                return (
                  <div
                    key={proj.id}
                    className={`p-3 transition-colors ${active ? 'bg-[#19202e]' : 'hover:bg-[#171c26]'}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectProject(proj.id)}
                      className="w-full text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100 truncate">{proj.name}</span>
                        {active && <span className="text-[11px] text-blue-400 shrink-0">Active</span>}
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-400 truncate">{proj.rootPath}</p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {proj.engineType === 'unity' ? 'Unity' : proj.engineType === 'unreal' ? 'Unreal' : 'Custom'} ·{' '}
                        <span className="font-mono">{proj.engineVersion}</span>
                        {proj.gitBranch ? ` · ${proj.gitBranch}` : ' · No Git'}
                      </p>
                    </button>
                    <div className="mt-2 flex items-center gap-3 text-[11px] text-slate-400">
                      <button
                        type="button"
                        onClick={() => onOpenProjectFolder(proj.id)}
                        className="inline-flex items-center gap-1 hover:text-slate-100"
                      >
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        Open Folder
                      </button>
                      <button
                        type="button"
                        onClick={() => onRefreshProject(proj.id)}
                        className="inline-flex items-center gap-1 hover:text-slate-100"
                      >
                        <RefreshCw className="w-3 h-3" aria-hidden="true" />
                        Refresh
                      </button>
                      {projects.length > 1 && (
                        <button
                          type="button"
                          onClick={() => onRemoveProject(proj.id)}
                          aria-label={`Remove ${proj.name} from workspace`}
                          className="ml-auto text-slate-500 hover:text-red-400"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {activeSection === 'git' && (
          <>
            <div className="h-9 px-3 flex items-center justify-between gap-2 border-b border-[#252d3d] shrink-0">
              <span className="text-xs font-semibold text-slate-200 whitespace-nowrap shrink-0">Git</span>
              {gitState?.currentBranch && (
                <span className="font-mono text-[11px] text-slate-400 truncate">
                  {gitState.currentBranch}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {!gitState || !gitState.isRepository ? (
                <div className="space-y-3 py-2">
                  <p className="text-xs text-slate-300 leading-relaxed">
                    This project is not initialized as a Git repository yet. Initializing Git enables non-destructive checkpoints before approved AI tasks.
                  </p>
                  <button
                    type="button"
                    onClick={onInitGit}
                    className="w-full py-2 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors"
                  >
                    Initialize Git Repository
                  </button>
                </div>
              ) : (
                <>
                  {/* Remote Sync Card */}
                  <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                        <Link2 className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                        Remote Sync
                      </span>
                      {gitState.remoteSync?.remoteUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setRemoteUrlInput(gitState.remoteSync?.remoteUrl ?? '');
                            setRemoteError(null);
                            setEditingRemote((v) => !v);
                          }}
                          className="text-[10px] text-slate-400 hover:text-slate-200"
                        >
                          {editingRemote ? 'Cancel' : 'Edit'}
                        </button>
                      )}
                    </div>

                    {!gitState.remoteSync?.remoteUrl || editingRemote ? (
                      <form onSubmit={handleConnectRemoteSubmit} className="space-y-1.5">
                        <label htmlFor="git-remote-url-input" className="block text-[10px] text-slate-400">
                          Remote URL (origin)
                        </label>
                        <input
                          id="git-remote-url-input"
                          type="text"
                          value={remoteUrlInput}
                          onChange={(e) => setRemoteUrlInput(e.target.value)}
                          placeholder="https://github.com/org/repo.git"
                          className="w-full px-2 py-1 text-[11px] font-mono bg-[#141821] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-200 placeholder:text-slate-500"
                        />
                        {remoteError && (
                          <p role="alert" className="text-[10px] text-red-400">
                            {remoteError}
                          </p>
                        )}
                        <button
                          type="submit"
                          disabled={gitBusy || gitSyncBusy || !onGitSetRemote}
                          className="w-full py-1 px-2 text-[11px] font-medium bg-[#1f293d] hover:bg-[#2a3854] text-slate-100 disabled:opacity-40 rounded transition-colors"
                        >
                          {gitBusy ? 'Saving...' : 'Connect Remote'}
                        </button>
                      </form>
                    ) : (
                      <>
                        <p className="font-mono text-[10px] text-slate-400 truncate" title={gitState.remoteSync.remoteUrl}>
                          {gitState.remoteSync.remoteName} · {gitState.remoteSync.remoteUrl}
                        </p>
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                          <span className="text-slate-300">
                            <span className="text-blue-400">{gitState.remoteSync.ahead}</span> ahead
                            <span aria-hidden="true" className="text-slate-600 mx-1">·</span>
                            <span className={gitState.remoteSync.behind > 0 ? 'text-amber-400 font-semibold' : 'text-slate-300'}>
                              {gitState.remoteSync.behind}
                            </span>{' '}
                            behind
                          </span>
                          {gitState.remoteSync.lastFetchedAt && (
                            <span className="text-[10px] text-slate-500">
                              {new Date(gitState.remoteSync.lastFetchedAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 leading-snug">
                          {gitState.remoteSync.statusMessage}
                        </p>
                        <div className="grid grid-cols-3 gap-1 pt-0.5">
                          <button
                            type="button"
                            disabled={gitSyncBusy || gitBusy || !onGitFetch}
                            onClick={() => void onGitFetch?.()}
                            title="Read-only fetch to check remote commits"
                            className="inline-flex items-center justify-center gap-1 py-1 px-1.5 text-[11px] font-medium bg-[#141821] hover:bg-[#1f293d] border border-[#252d3d] text-slate-200 disabled:opacity-40 rounded transition-colors whitespace-nowrap"
                          >
                            <RefreshCw className={`w-3 h-3 shrink-0 ${gitSyncBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                            Fetch
                          </button>
                          <button
                            type="button"
                            disabled={gitSyncBusy || gitBusy || !onRequestGitPull || gitState.hasMergeConflicts}
                            onClick={() => onRequestGitPull?.()}
                            title={
                              gitState.hasMergeConflicts
                                ? 'Resolve active merge conflicts first'
                                : 'Review and approve safe pull with pre-pull checkpoint'
                            }
                            className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 text-[11px] font-medium border disabled:opacity-40 rounded transition-colors whitespace-nowrap ${
                              gitState.remoteSync.behind > 0
                                ? 'bg-amber-950/40 hover:bg-amber-900/50 border-amber-700/70 text-amber-200'
                                : 'bg-[#141821] hover:bg-[#1f293d] border-[#252d3d] text-slate-200'
                            }`}
                          >
                            <ArrowDownToLine className="w-3 h-3 shrink-0" aria-hidden="true" />
                            Pull
                          </button>
                          <button
                            type="button"
                            disabled={
                              gitSyncBusy ||
                              gitBusy ||
                              !onRequestGitPush ||
                              gitState.hasMergeConflicts ||
                              Boolean(gitState.mergeInProgress) ||
                              gitState.remoteSync.behind > 0
                            }
                            onClick={() => onRequestGitPush?.()}
                            title={
                              gitState.remoteSync.behind > 0
                                ? 'Branch is behind remote — pull remote changes before pushing'
                                : gitState.hasMergeConflicts
                                  ? 'Resolve merge conflicts before pushing'
                                  : 'Review and approve push (no force-push)'
                            }
                            className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 text-[11px] font-medium border disabled:opacity-40 rounded transition-colors whitespace-nowrap ${
                              gitState.remoteSync.ahead > 0 && gitState.remoteSync.behind === 0
                                ? 'bg-blue-600 hover:bg-blue-500 border-blue-500 text-white'
                                : 'bg-[#141821] hover:bg-[#1f293d] border-[#252d3d] text-slate-200'
                            }`}
                          >
                            <ArrowUpFromLine className="w-3 h-3 shrink-0" aria-hidden="true" />
                            Push
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Merge Conflicts Banner */}
                  {(gitState.hasMergeConflicts || gitState.mergeInProgress) && (
                    <div role="alert" className="p-2.5 bg-red-950/35 border border-red-800/70 rounded space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-red-200 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
                          {gitState.hasMergeConflicts
                            ? `Merge Conflicts (${gitState.conflictFiles.length})`
                            : 'Merge Ready to Commit'}
                        </span>
                        {onRequestGitAbortMerge && (
                          <button
                            type="button"
                            disabled={gitSyncBusy || gitBusy}
                            onClick={onRequestGitAbortMerge}
                            className="text-[10px] font-medium text-red-300 hover:text-white underline shrink-0"
                          >
                            Abort Merge
                          </button>
                        )}
                      </div>
                      {gitState.conflictFiles.length > 0 ? (
                        <div className="space-y-1">
                          {gitState.conflictFiles.map((cf) => (
                            <div
                              key={cf}
                              className="flex items-center justify-between gap-1.5 px-2 py-1 bg-[#0e1116] border border-red-900/60 rounded text-[11px]"
                            >
                              <button
                                type="button"
                                onClick={() => onOpenFile(cf)}
                                title={`Open conflicted file ${cf}`}
                                className="font-mono text-red-200 hover:text-white truncate text-left flex-1"
                              >
                                {cf.split('/').pop()}
                              </button>
                              {onGitMarkConflictResolved && (
                                <button
                                  type="button"
                                  disabled={gitSyncBusy || gitBusy}
                                  onClick={() => void onGitMarkConflictResolved(cf)}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 border border-emerald-800/70 hover:bg-emerald-950/50 rounded shrink-0"
                                >
                                  <Check className="w-2.5 h-2.5" aria-hidden="true" />
                                  Resolved
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[10px] text-emerald-200">
                          All conflict markers resolved. Enter a commit message below to complete the merge.
                        </p>
                      )}
                    </div>
                  )}

                  {/* Commit Box */}
                  <form onSubmit={handleCommitSubmit} className="space-y-2 pt-2 border-t border-[#252d3d]">
                    <label htmlFor="git-commit-msg" className="block text-[11px] font-medium text-slate-300">
                      Commit Working Changes ({selectionCustomized ? selectedCommitFiles.size : gitState.changedFiles.length}/{gitState.changedFiles.length})
                    </label>
                    <input
                      id="git-commit-msg"
                      type="text"
                      value={commitMessage}
                      onChange={(e) => {
                        setCommitMessage(e.target.value);
                        if (commitError && e.target.value.trim().length > 0) {
                          setCommitError(null);
                        }
                      }}
                      placeholder="Describe changes to commit..."
                      className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-200 placeholder:text-slate-500"
                    />
                    {commitError && (
                      <p role="alert" className="text-[11px] text-red-400">
                        {commitError}
                      </p>
                    )}
                    {(() => {
                      const selectedCount = selectionCustomized
                        ? selectedCommitFiles.size
                        : gitState.changedFiles.length;
                      const canCommit =
                        !gitState.hasMergeConflicts &&
                        canSubmitGitCommit({
                          message: commitMessage,
                          changedFilesCount: selectedCount,
                          isRepository: gitState.isRepository,
                          busy: gitBusy || gitSyncBusy,
                        });
                      const disabledReason = gitState.hasMergeConflicts
                        ? 'Resolve merge conflicts before committing'
                        : gitBusy || gitSyncBusy
                          ? 'Git operation in progress...'
                          : gitState.changedFiles.length === 0
                            ? 'Working tree is clean — no changes to commit'
                            : selectedCount === 0
                              ? 'Select at least one changed file to commit'
                              : commitMessage.trim().length === 0
                                ? 'Enter a commit message before committing'
                                : undefined;
                      return (
                        <button
                          type="submit"
                          disabled={!canCommit}
                          title={disabledReason}
                          className="w-full py-1.5 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed rounded transition-colors"
                        >
                          {gitBusy ? 'Preparing Approval...' : 'Review & Commit'}
                        </button>
                      );
                    })()}
                  </form>

                  {/* Changed Files */}
                  <div className="space-y-1.5 pt-2 border-t border-[#252d3d]">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-medium text-slate-300">Changed Files</span>
                      <span className="font-mono tabular-nums">{gitState.changedFiles.length}</span>
                    </div>
                    {gitState.changedFiles.length === 0 ? (
                      <p className="text-[11px] text-slate-500">Working tree clean.</p>
                    ) : (
                      <div className="space-y-1">
                        {gitState.changedFiles.map((cf) => {
                          const isDeleted = cf.status === 'D';
                          const isChecked = !selectionCustomized || selectedCommitFiles.has(cf.relativePath);
                          return (
                            <div
                              key={cf.relativePath}
                              className={`w-full flex items-center gap-1.5 py-1 px-1.5 rounded text-xs ${
                                isDeleted ? 'opacity-65' : 'hover:bg-[#191f2b]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                aria-label={`Include ${cf.relativePath} in commit`}
                                onChange={(e) => {
                                  const next = new Set(
                                    selectionCustomized
                                      ? selectedCommitFiles
                                      : gitState.changedFiles.map((item) => item.relativePath),
                                  );
                                  if (e.target.checked) next.add(cf.relativePath);
                                  else next.delete(cf.relativePath);
                                  setSelectionCustomized(true);
                                  setSelectedCommitFiles(next);
                                }}
                                className="w-3 h-3 rounded border-[#252d3d] bg-[#0e1116] text-blue-500 focus:ring-blue-500 shrink-0"
                              />
                              <button
                                type="button"
                                disabled={isDeleted}
                                onClick={() => !isDeleted && onOpenFile(cf.relativePath)}
                                title={isDeleted ? `${cf.relativePath} (deleted)` : cf.relativePath}
                                className={`flex-1 min-w-0 flex items-center gap-2 text-left ${
                                  isDeleted ? 'cursor-default' : ''
                                }`}
                              >
                                <span
                                  className={`font-mono text-[11px] shrink-0 ${
                                    cf.status === 'M' || cf.status === 'R'
                                      ? 'text-amber-400'
                                      : cf.status === 'D' || cf.status === 'U'
                                        ? 'text-red-400'
                                        : 'text-emerald-400'
                                  }`}
                                >
                                  {cf.status}
                                </span>
                                <span className={`truncate flex-1 ${isDeleted ? 'line-through text-slate-400' : 'text-slate-200'}`}>
                                  {cf.relativePath.split('/').pop()}
                                </span>
                                <span className="text-[10px] text-slate-400 shrink-0">
                                  {cf.origin === 'agent' ? 'Agent' : 'User'}
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Branches */}
                  <div className="space-y-2 pt-2 border-t border-[#252d3d]">
                    <span className="block text-[11px] font-medium text-slate-300">Branches</span>
                    <div className="space-y-1">
                      {gitState.branches.map((br) => (
                        <button
                          key={br.name}
                          type="button"
                          onClick={() => !br.current && onGitCheckoutBranch(br.name)}
                          className={`w-full flex items-center justify-between px-2 py-1 text-xs rounded text-left transition-colors ${
                            br.current ? 'bg-[#1d2638] text-slate-100' : 'text-slate-400 hover:bg-[#191f2b] hover:text-slate-200'
                          }`}
                        >
                          <span className="font-mono truncate">{br.name}</span>
                          <span className="text-[10px] text-slate-500 shrink-0">{br.current ? 'Current' : 'Switch'}</span>
                        </button>
                      ))}
                    </div>
                    <form onSubmit={handleBranchSubmit} className="flex gap-1">
                      <input
                        type="text"
                        value={newBranchName}
                        onChange={(e) => setNewBranchName(e.target.value)}
                        placeholder="feat/new-branch"
                        aria-label="New branch name"
                        className="flex-1 min-w-0 px-2 py-1 text-xs font-mono bg-[#0e1116] border border-[#252d3d] focus:border-blue-500 focus:outline-none rounded text-slate-200 placeholder:text-slate-500"
                      />
                      <button
                        type="submit"
                        disabled={gitBusy}
                        className="px-2 py-1 text-xs font-medium bg-[#1f293d] hover:bg-[#2a3854] text-slate-200 rounded shrink-0"
                      >
                        Create
                      </button>
                    </form>
                    {branchError && <p className="text-[11px] text-red-400">{branchError}</p>}
                  </div>

                  {/* Commit History */}
                  <div className="space-y-2 pt-2 border-t border-[#252d3d]">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                      <History className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                      Commit History
                    </span>
                    <div className="space-y-2">
                      {gitState.commits.map((c) => (
                        <div key={c.hash} className="py-1.5 border-b border-[#1d2330] last:border-0">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 font-mono text-blue-400">
                              <GitCommitHorizontal className="w-3 h-3" aria-hidden="true" />
                              {c.shortHash}
                            </span>
                            <span className="text-slate-500 capitalize">{c.origin}</span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-200 leading-snug">{c.message}</p>
                          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                            <span>{c.author}</span>
                            <button
                              type="button"
                              onClick={() => onGitRevertCommit(c.hash)}
                              aria-label={`Safely revert commit ${c.shortHash}`}
                              className="inline-flex items-center gap-1 text-slate-400 hover:text-amber-400"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              Safe Revert
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {activeSection === 'sessions' && (
          <>
            <div className="h-9 px-3 flex items-center justify-between border-b border-[#252d3d] shrink-0">
              <span className="text-xs font-semibold text-slate-200">Agent Sessions</span>
              <button
                type="button"
                onClick={onCreateConversation}
                aria-label="Start new agent session"
                className="p-1 text-slate-400 hover:text-slate-100 rounded"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#252d3d]">
              {conversations.length === 0 ? (
                <div className="p-4 text-center space-y-2">
                  <p className="text-xs text-slate-500">No sessions for this project yet.</p>
                  <button
                    type="button"
                    onClick={onCreateConversation}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded"
                  >
                    New Session
                  </button>
                </div>
              ) : (
                conversations.map((conv) => {
                  const active = conv.id === activeConversationId;
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => onSelectConversation(conv.id)}
                      className={`w-full p-3 text-left transition-colors ${
                        active ? 'bg-[#19202e] text-slate-100' : 'text-slate-300 hover:bg-[#171c26]'
                      }`}
                    >
                      <p className="text-xs font-medium truncate">{conv.title}</p>
                      <p className="mt-1 font-mono text-[11px] text-slate-500 truncate">
                        {conv.model} · {new Date(conv.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}

        {activeSection === 'team' && (
          <>
            <div className="h-9 px-3 flex items-center justify-between border-b border-[#252d3d] shrink-0">
              <span className="text-xs font-semibold text-slate-200 truncate">
                {teamSnapshot?.team.name ?? 'Team Collaboration'}
              </span>
              {teamSnapshot && (
                <span className="font-mono text-[10px] text-slate-400 shrink-0">
                  {teamSnapshot.members.length} members
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {/* Quick Navigation into Team Workspace Views */}
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-400 mb-1.5">Team Views</span>
                {(
                  [
                    { id: 'overview', label: 'Team Workspace', icon: Users },
                    { id: 'shared-mind', label: 'Shared Project Mind', icon: Brain },
                    { id: 'members', label: 'Team Members & Agents', icon: Bot },
                    { id: 'knowledge', label: 'Shared Knowledge', icon: BookOpen },
                    { id: 'sync', label: 'Synchronization', icon: Cloud },
                  ] as const
                ).map((navItem) => {
                  const Icon = navItem.icon;
                  const active = activeTeamTab === navItem.id;
                  return (
                    <button
                      key={navItem.id}
                      type="button"
                      onClick={() => onOpenTeamTab?.(navItem.id)}
                      className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs rounded transition-colors ${
                        active ? 'bg-[#1d2638] text-slate-100' : 'text-slate-300 hover:bg-[#191f2b]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                      <span className="truncate">{navItem.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Independent Teammate Agents List */}
              <div className="space-y-2 pt-2 border-t border-[#252d3d]">
                <span className="block text-[11px] font-medium text-slate-400">Independent Agents</span>
                {!teamSnapshot ? (
                  <p className="text-[11px] text-slate-500">Loading team roster...</p>
                ) : (
                  <div className="space-y-2">
                    {teamSnapshot.members.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onOpenTeamTab?.('members')}
                        className="w-full p-2 text-left bg-[#0e1116] border border-[#252d3d] hover:border-slate-600 rounded space-y-1 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-200 truncate">{m.displayName}</span>
                          <span
                            className={`font-mono text-[10px] capitalize shrink-0 ${
                              m.agentStatus === 'proposing'
                                ? 'text-amber-400'
                                : m.agentStatus === 'offline'
                                  ? 'text-slate-500'
                                  : 'text-emerald-400'
                            }`}
                          >
                            {m.agentStatus}
                          </span>
                        </div>
                        <p className="font-mono text-[10px] text-blue-400 truncate">{m.agentName}</p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {m.activeBranch} · {m.claimedFiles.length} claim{m.claimedFiles.length === 1 ? '' : 's'}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
