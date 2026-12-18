import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChangeOrigin,
  GitBranchInfo,
  GitChangedFile,
  GitCheckpointRecord,
  GitCommitInfo,
  GitRepoState,
  GitWorktreeInfo,
} from '../../shared/types';
import { resolveWithinProject } from '../filesystem/pathBoundary';

interface GitExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export class GitService {
  /**
   * Executes Git strictly via spawn(..., { shell: false }) to prevent command injection.
   */
  private runGit(args: string[], cwd?: string): Promise<GitExecResult> {
    return new Promise((resolve) => {
      const child = spawn('git', args, {
        cwd,
        shell: false,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', (err) => {
        resolve({ exitCode: -1, stdout, stderr: err.message });
      });
      child.on('close', (code) => {
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  }

  public async detectGitInstallation(): Promise<{ installed: boolean; version: string | null }> {
    const res = await this.runGit(['--version']);
    if (res.exitCode !== 0) {
      return { installed: false, version: null };
    }
    return { installed: true, version: res.stdout.trim() };
  }

  public async isGitRepository(projectRoot: string): Promise<boolean> {
    if (!fs.existsSync(projectRoot)) return false;
    const res = await this.runGit(['rev-parse', '--is-inside-work-tree'], projectRoot);
    return res.exitCode === 0 && res.stdout.trim() === 'true';
  }

  public async initRepository(projectRoot: string): Promise<void> {
    const res = await this.runGit(['init', '-b', 'main'], projectRoot);
    if (res.exitCode !== 0) {
      // Fallback for older Git versions without -b
      const fallback = await this.runGit(['init'], projectRoot);
      if (fallback.exitCode !== 0) {
        throw new Error(`Failed to initialize Git repository: ${fallback.stderr || res.stderr}`);
      }
    }
  }

  public async getRepoState(projectRoot: string, agentModifiedPaths: Set<string> = new Set()): Promise<GitRepoState> {
    const install = await this.detectGitInstallation();
    if (!install.installed) {
      return {
        gitInstalled: false,
        gitVersion: null,
        isRepository: false,
        currentBranch: null,
        remotes: [],
        changedFiles: [],
        commits: [],
        branches: [],
        hasMergeConflicts: false,
        conflictFiles: [],
      };
    }

    const isRepo = await this.isGitRepository(projectRoot);
    if (!isRepo) {
      return {
        gitInstalled: true,
        gitVersion: install.version,
        isRepository: false,
        currentBranch: null,
        remotes: [],
        changedFiles: [],
        commits: [],
        branches: [],
        hasMergeConflicts: false,
        conflictFiles: [],
      };
    }

    const [branchRes, statusRes, logRes, branchesRes, remoteRes] = await Promise.all([
      this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], projectRoot),
      this.runGit(['status', '--porcelain=v1'], projectRoot),
      this.runGit(['log', '-n', '30', '--pretty=format:%H|%h|%an|%aI|%s'], projectRoot),
      this.runGit(['branch', '--format=%(HEAD)|%(refname:short)|%(objectname:short)'], projectRoot),
      this.runGit(['remote', '-v'], projectRoot),
    ]);

    const currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : null;
    const changedFiles: GitChangedFile[] = [];
    const conflictFiles: string[] = [];

    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      const rawPath = line.slice(3).trim();
      const relativePath = rawPath.includes(' -> ') ? rawPath.split(' -> ')[1] : rawPath;

      const isConflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
      if (isConflict) {
        conflictFiles.push(relativePath);
      }

      const statusChar = isConflict ? 'U' : x !== ' ' && x !== '?' ? x : y;
      const mappedStatus: GitChangedFile['status'] =
        statusChar === 'M' || statusChar === 'A' || statusChar === 'D' || statusChar === '?' || statusChar === 'U' || statusChar === 'R'
          ? statusChar
          : 'M';

      const origin: ChangeOrigin = agentModifiedPaths.has(relativePath) ? 'agent' : 'user';
      changedFiles.push({
        relativePath,
        status: mappedStatus,
        staged: x !== ' ' && x !== '?',
        origin,
      });
    }

    const commits: GitCommitInfo[] = [];
    if (logRes.exitCode === 0) {
      for (const line of logRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [hash, shortHash, author, date, ...msgParts] = line.split('|');
        const message = msgParts.join('|');
        const origin: ChangeOrigin = message.startsWith('[checkpoint]')
          ? 'snapshot'
          : message.startsWith('[gemini]')
            ? 'agent'
            : 'user';
        commits.push({ hash, shortHash, author, date, message, origin });
      }
    }

    const branches: GitBranchInfo[] = [];
    if (branchesRes.exitCode === 0) {
      for (const line of branchesRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [headFlag, name, lastCommitHash] = line.split('|');
        branches.push({
          name,
          current: headFlag === '*',
          lastCommitHash: lastCommitHash ?? '',
        });
      }
    }

    const remotesMap = new Map<string, string>();
    if (remoteRes.exitCode === 0) {
      for (const line of remoteRes.stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          remotesMap.set(parts[0], parts[1]);
        }
      }
    }

    return {
      gitInstalled: true,
      gitVersion: install.version,
      isRepository: true,
      currentBranch,
      remotes: Array.from(remotesMap.entries()).map(([name, url]) => ({ name, url })),
      changedFiles,
      commits,
      branches,
      hasMergeConflicts: conflictFiles.length > 0,
      conflictFiles,
    };
  }

  /**
   * Creates a NON-DESTRUCTIVE recoverable Git checkpoint before an approved AI task runs.
   * Uses `git stash create` (which builds a dangling stash commit without modifying the working
   * tree or index) and pins it under `refs/gamedev-ai/checkpoints/<taskId>`.
   * Never discards or stages unrelated user changes.
   */
  public async createNonDestructiveCheckpoint(
    projectId: string,
    projectRoot: string,
    taskId: string,
    affectedFiles: string[],
    summary: string,
  ): Promise<GitCheckpointRecord | null> {
    if (!(await this.isGitRepository(projectRoot))) {
      return null;
    }

    const headRes = await this.runGit(['rev-parse', 'HEAD'], projectRoot);
    if (headRes.exitCode !== 0) {
      // Repository has no initial commit yet; standalone file snapshots remain active
      return null;
    }

    const headCommit = headRes.stdout.trim();
    const branchRes = await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], projectRoot);
    const branchName = branchRes.exitCode === 0 ? branchRes.stdout.trim() : 'HEAD';

    const statusRes = await this.runGit(['status', '--porcelain=v1'], projectRoot);
    const hadUncommittedUserChanges = statusRes.stdout.trim().length > 0;

    // `git stash create` captures the exact current working tree + index into a commit object
    // WITHOUT touching the user's working tree or staging area.
    let targetOid = headCommit;
    if (hadUncommittedUserChanges) {
      const stashCreate = await this.runGit(['stash', 'create', `gamedev-ai-checkpoint-${taskId}`], projectRoot);
      if (stashCreate.exitCode === 0 && stashCreate.stdout.trim()) {
        targetOid = stashCreate.stdout.trim();
      }
    }

    const safeTaskId = taskId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const checkpointRef = `refs/gamedev-ai/checkpoints/${safeTaskId}`;
    const pinRes = await this.runGit(['update-ref', checkpointRef, targetOid], projectRoot);
    if (pinRes.exitCode !== 0) {
      throw new Error(`Failed to pin Git checkpoint ref ${checkpointRef}: ${pinRes.stderr}`);
    }

    return {
      id: `ckpt_${crypto.randomUUID()}`,
      taskId,
      projectId,
      branchName,
      headCommit,
      checkpointRef,
      hadUncommittedUserChanges,
      affectedFiles,
      summary,
      createdAt: new Date().toISOString(),
      restoredAt: null,
    };
  }

  public async commitFiles(projectRoot: string, message: string, relativePaths?: string[]): Promise<void> {
    const trimmedMessage = message.trim();
    if (!trimmedMessage) {
      throw new Error('Commit message cannot be empty.');
    }

    if (relativePaths && relativePaths.length > 0) {
      const validated = relativePaths.map((p) => resolveWithinProject(projectRoot, p).normalizedRelative);
      const addRes = await this.runGit(['add', '--', ...validated], projectRoot);
      if (addRes.exitCode !== 0) {
        throw new Error(`git add failed: ${addRes.stderr}`);
      }
    } else {
      const addAllRes = await this.runGit(['add', '-A'], projectRoot);
      if (addAllRes.exitCode !== 0) {
        throw new Error(`git add -A failed: ${addAllRes.stderr}`);
      }
    }

    const commitRes = await this.runGit(['commit', '-m', trimmedMessage], projectRoot);
    if (commitRes.exitCode !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr || commitRes.stdout}`);
    }
  }

  public async createBranch(projectRoot: string, branchName: string, checkout: boolean): Promise<void> {
    this.assertValidBranchName(branchName);
    const args = checkout ? ['checkout', '-b', branchName] : ['branch', branchName];
    const res = await this.runGit(args, projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to create branch "${branchName}": ${res.stderr}`);
    }
  }

  public async checkoutBranch(projectRoot: string, branchName: string): Promise<void> {
    this.assertValidBranchName(branchName);
    const res = await this.runGit(['checkout', branchName], projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to switch to branch "${branchName}": ${res.stderr}`);
    }
  }

  public async compareBranches(projectRoot: string, baseBranch: string, compareBranch: string): Promise<string> {
    this.assertValidBranchName(baseBranch);
    this.assertValidBranchName(compareBranch);
    const res = await this.runGit(['diff', '--stat', `${baseBranch}...${compareBranch}`], projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Branch comparison failed: ${res.stderr}`);
    }
    return res.stdout;
  }

  /**
   * Safely reverts a commit by creating a new inverse commit (never force-pushes or rewrites shared history).
   */
  public async revertCommitSafely(projectRoot: string, commitHash: string): Promise<void> {
    if (!/^[0-9a-f]{7,40}$/i.test(commitHash)) {
      throw new Error('Invalid commit hash format.');
    }
    const res = await this.runGit(['revert', '--no-edit', commitHash], projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Safe revert failed (possible conflict): ${res.stderr}`);
    }
  }

  public async getFileDiff(projectRoot: string, relativePath: string): Promise<string> {
    const { normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    const res = await this.runGit(['diff', '--', normalizedRelative], projectRoot);
    return res.stdout;
  }

  /**
   * Configures or updates the centralized remote repository URL (never exposes credentials).
   */
  public async setRemoteUrl(projectRoot: string, remoteName: string, remoteUrl: string): Promise<void> {
    if (!/^[a-zA-Z0-9._-]+$/.test(remoteName)) {
      throw new Error(`Invalid Git remote name: "${remoteName}"`);
    }
    if (!remoteUrl.trim() || remoteUrl.trim().startsWith('-')) {
      throw new Error('Invalid remote repository URL.');
    }
    const existing = await this.runGit(['remote', 'get-url', remoteName], projectRoot);
    const args =
      existing.exitCode === 0
        ? ['remote', 'set-url', remoteName, remoteUrl.trim()]
        : ['remote', 'add', remoteName, remoteUrl.trim()];
    const res = await this.runGit(args, projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to configure Git remote "${remoteName}": ${res.stderr}`);
    }
  }

  /**
   * Non-destructively fetches remote refs and computes ahead/behind commit counts
   * relative to the tracking branch (or origin/<branch>).
   */
  public async getRemoteSyncCounts(
    projectRoot: string,
    branchName: string,
    remoteName = 'origin',
  ): Promise<{ reachable: boolean; commitsAhead: number; commitsBehind: number; message: string }> {
    this.assertValidBranchName(branchName);
    const remoteCheck = await this.runGit(['remote', 'get-url', remoteName], projectRoot);
    if (remoteCheck.exitCode !== 0 || !remoteCheck.stdout.trim()) {
      return {
        reachable: false,
        commitsAhead: 0,
        commitsBehind: 0,
        message: 'No Git remote configured yet; synced team metadata and knowledge locally.',
      };
    }

    const fetchRes = await this.runGit(['fetch', '--prune', remoteName], projectRoot);
    if (fetchRes.exitCode !== 0) {
      return {
        reachable: false,
        commitsAhead: 0,
        commitsBehind: 0,
        message: `Remote fetch unavailable (${fetchRes.stderr.trim() || 'offline'}); synced team metadata locally.`,
      };
    }

    const revRes = await this.runGit(
      ['rev-list', '--left-right', '--count', `${remoteName}/${branchName}...HEAD`],
      projectRoot,
    );
    if (revRes.exitCode !== 0) {
      return {
        reachable: true,
        commitsAhead: 0,
        commitsBehind: 0,
        message: `Fetched ${remoteName}; remote branch ${remoteName}/${branchName} not published yet.`,
      };
    }

    const parts = revRes.stdout.trim().split(/\s+/);
    const commitsBehind = Number(parts[0] ?? 0) || 0;
    const commitsAhead = Number(parts[1] ?? 0) || 0;
    return {
      reachable: true,
      commitsAhead,
      commitsBehind,
      message: `Synced with ${remoteName}/${branchName} (${commitsAhead} ahead, ${commitsBehind} behind).`,
    };
  }

  /**
   * Lists all Git worktrees associated with a repository and checks each
   * worktree's uncommitted change state without modifying anything on disk.
   */
  public async listWorktrees(projectRoot: string): Promise<GitWorktreeInfo[]> {
    if (!(await this.isGitRepository(projectRoot))) {
      return [];
    }

    const res = await this.runGit(['worktree', 'list', '--porcelain'], projectRoot);
    if (res.exitCode !== 0) {
      return [];
    }

    const blocks = res.stdout
      .trim()
      .split(/\r?\n\r?\n/)
      .map((b) => b.trim())
      .filter(Boolean);

    const normalizedRoot = path.resolve(projectRoot);
    const results: GitWorktreeInfo[] = [];

    for (let i = 0; i < blocks.length; i++) {
      const lines = blocks[i].split(/\r?\n/);
      let worktreePath = '';
      let headCommit = '';
      let branchName: string | null = null;
      let isBare = false;
      let isDetached = false;
      let isPrunable = false;

      for (const line of lines) {
        if (line.startsWith('worktree ')) {
          worktreePath = line.slice('worktree '.length).trim();
        } else if (line.startsWith('HEAD ')) {
          headCommit = line.slice('HEAD '.length).trim();
        } else if (line.startsWith('branch ')) {
          const ref = line.slice('branch '.length).trim();
          branchName = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
        } else if (line === 'bare') {
          isBare = true;
        } else if (line === 'detached') {
          isDetached = true;
        } else if (line.startsWith('prunable')) {
          isPrunable = true;
        }
      }

      if (!worktreePath) continue;
      const resolvedWtPath = path.resolve(worktreePath);
      const isMain = i === 0 || resolvedWtPath === normalizedRoot;

      let uncommittedFiles: string[] = [];
      let isDirty = false;
      if (!isBare && fs.existsSync(resolvedWtPath)) {
        const statusRes = await this.runGit(['status', '--porcelain=v1'], resolvedWtPath);
        if (statusRes.exitCode === 0) {
          uncommittedFiles = statusRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trimEnd())
            .filter((l) => l.length >= 4)
            .map((l) => {
              const raw = l.slice(3).trim();
              return raw.includes(' -> ') ? raw.split(' -> ')[1] : raw;
            });
          isDirty = uncommittedFiles.length > 0;
        }
      }

      results.push({
        worktreePath: resolvedWtPath,
        headCommit,
        branchName,
        isMain,
        isBare,
        isDetached,
        isPrunable,
        isDirty,
        uncommittedFiles,
      });
    }

    return results;
  }

  /**
   * Inspects a single Git worktree directory for branch, commit, and uncommitted changes.
   */
  public async inspectWorktree(worktreePath: string): Promise<GitWorktreeInfo | null> {
    const resolved = path.resolve(worktreePath);
    if (!fs.existsSync(resolved)) {
      return null;
    }
    const all = await this.listWorktrees(resolved);
    return all.find((w) => path.resolve(w.worktreePath) === resolved) ?? null;
  }

  /**
   * Creates an isolated Git worktree for a task/branch without disturbing the main working tree.
   * Worktrees are development isolation mechanisms, not security sandboxes.
   */
  public async createWorktree(
    projectRoot: string,
    options: {
      worktreePath: string;
      branchName: string;
      baseCommit?: string;
      createBranch?: boolean;
    },
  ): Promise<GitWorktreeInfo> {
    if (!(await this.isGitRepository(projectRoot))) {
      throw new Error('Cannot create Git worktree: target project is not a Git repository.');
    }

    this.assertValidBranchName(options.branchName);
    const resolvedPath = path.resolve(options.worktreePath);
    if (fs.existsSync(resolvedPath)) {
      throw new Error(`Worktree path already exists: ${resolvedPath}`);
    }

    if (options.baseCommit && !/^[0-9a-f]{7,40}$/i.test(options.baseCommit)) {
      throw new Error(`Invalid base commit hash: "${options.baseCommit}"`);
    }

    // Ensure repository has at least one commit
    const headCheck = await this.runGit(['rev-parse', 'HEAD'], projectRoot);
    if (headCheck.exitCode !== 0) {
      throw new Error('Cannot create Git worktree before the repository has at least one commit.');
    }

    // Check if the branch already exists
    const branchExists =
      (await this.runGit(['show-ref', '--verify', '--quiet', `refs/heads/${options.branchName}`], projectRoot))
        .exitCode === 0;

    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

    let args: string[];
    if (branchExists) {
      args = ['worktree', 'add', resolvedPath, options.branchName];
    } else if (options.createBranch !== false) {
      args = options.baseCommit
        ? ['worktree', 'add', '-b', options.branchName, resolvedPath, options.baseCommit]
        : ['worktree', 'add', '-b', options.branchName, resolvedPath];
    } else {
      args = ['worktree', 'add', resolvedPath, options.branchName];
    }

    const res = await this.runGit(args, projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to create Git worktree "${options.branchName}": ${res.stderr || res.stdout}`);
    }

    const info = await this.inspectWorktree(resolvedPath);
    if (!info) {
      throw new Error(`Git worktree created at ${resolvedPath} but could not be verified.`);
    }
    return info;
  }

  /**
   * Safely removes a linked Git worktree.
   * NEVER uses --force and ALWAYS blocks removal if the worktree has uncommitted or untracked changes,
   * or if it is the main repository working tree.
   */
  public async removeWorktreeSafely(projectRoot: string, worktreePath: string): Promise<void> {
    if (!(await this.isGitRepository(projectRoot))) {
      throw new Error('Target project is not a Git repository.');
    }

    const resolvedTarget = path.resolve(worktreePath);
    const resolvedRoot = path.resolve(projectRoot);
    if (resolvedTarget === resolvedRoot) {
      throw new Error('Cannot remove the main Git repository working tree.');
    }

    const all = await this.listWorktrees(projectRoot);
    const target = all.find((w) => path.resolve(w.worktreePath) === resolvedTarget);
    if (!target) {
      throw new Error(`Git worktree not found: ${resolvedTarget}`);
    }
    if (target.isMain) {
      throw new Error('Cannot remove the main Git repository working tree.');
    }
    if (target.isDirty || target.uncommittedFiles.length > 0) {
      throw new Error(
        `Refusing to remove dirty Git worktree "${target.branchName ?? resolvedTarget}": ${target.uncommittedFiles.length} uncommitted or untracked file(s) would be lost (${target.uncommittedFiles.slice(0, 5).join(', ')}). Commit, stash, or recover changes first.`,
      );
    }

    const res = await this.runGit(['worktree', 'remove', resolvedTarget], projectRoot);
    if (res.exitCode !== 0) {
      throw new Error(`Safe Git worktree removal failed: ${res.stderr || res.stdout}`);
    }
  }

  private assertValidBranchName(branchName: string): void {
    if (!branchName || branchName.startsWith('-') || /\s|\.\.|~|\^|:|\?|\*|\[|\\/.test(branchName)) {
      throw new Error(`Invalid Git branch name: "${branchName}"`);
    }
  }
}
