import type { AppUpdateDistribution, AppUpdateState } from '../../shared/types';

export type UpdateSafetyBlockerKind =
  | 'unsaved_files'
  | 'active_agent'
  | 'active_execution'
  | 'active_unity'
  | 'git_merge';

export interface UpdateSafetyBlocker {
  kind: UpdateSafetyBlockerKind;
  title: string;
  detail: string;
}

export interface UpdateInstallSafetyInput {
  dirtyFiles: string[];
  activeAgentRun: boolean;
  activeExecutionTaskCount: number;
  activeUnityJobCount: number;
  gitMergeInProgress: boolean;
}

export interface UpdateInstallSafetyResult {
  canRestartSafely: boolean;
  blockers: UpdateSafetyBlocker[];
}

/**
 * Evaluates whether restarting the desktop app immediately to apply a downloaded
 * update would interrupt unsaved editor buffers, active AI/Unity/Execution jobs,
 * or an unfinished Git merge conflict.
 */
export function evaluateUpdateInstallSafety(
  input: UpdateInstallSafetyInput,
): UpdateInstallSafetyResult {
  const blockers: UpdateSafetyBlocker[] = [];

  if (input.dirtyFiles.length > 0) {
    const previewList = input.dirtyFiles.slice(0, 3).join(', ');
    const extraCount = input.dirtyFiles.length - 3;
    blockers.push({
      kind: 'unsaved_files',
      title: `${input.dirtyFiles.length} unsaved file${input.dirtyFiles.length === 1 ? '' : 's'} in Editor`,
      detail: `Save or discard ${previewList}${extraCount > 0 ? ` (+${extraCount} more)` : ''} before restarting so unsaved edits are not lost.`,
    });
  }

  if (input.activeAgentRun) {
    blockers.push({
      kind: 'active_agent',
      title: 'Gemini Agent run in progress',
      detail: 'Wait for the active Gemini CLI response to finish or stop it before restarting the app.',
    });
  }

  if (input.activeExecutionTaskCount > 0) {
    blockers.push({
      kind: 'active_execution',
      title: `${input.activeExecutionTaskCount} active Execution task${input.activeExecutionTaskCount === 1 ? '' : 's'}`,
      detail: 'Wait for running Execution or Verification tasks to complete or cancel them before restarting.',
    });
  }

  if (input.activeUnityJobCount > 0) {
    blockers.push({
      kind: 'active_unity',
      title: `${input.activeUnityJobCount} active Unity CLI job${input.activeUnityJobCount === 1 ? '' : 's'}`,
      detail: 'Wait for running Unity builds or test runs to finish before restarting so build artifacts are not interrupted.',
    });
  }

  if (input.gitMergeInProgress) {
    blockers.push({
      kind: 'git_merge',
      title: 'Git merge conflict in progress',
      detail: 'Resolve or abort the active Git merge in Left Sidebar → Git before restarting for an update.',
    });
  }

  return {
    canRestartSafely: blockers.length === 0,
    blockers,
  };
}

export type TopBarUpdateTone = 'neutral' | 'info' | 'attention' | 'ready' | 'error';

export interface TopBarUpdateBadge {
  label: string;
  compactLabel: string;
  tone: TopBarUpdateTone;
  tooltip: string;
  spinning: boolean;
  highlightDot: boolean;
}

export function getTopBarUpdateBadge(state: AppUpdateState | null): TopBarUpdateBadge {
  if (!state) {
    return {
      label: 'Updates',
      compactLabel: 'Updates',
      tone: 'neutral',
      tooltip: 'Check for desktop app updates',
      spinning: false,
      highlightDot: false,
    };
  }

  switch (state.status) {
    case 'checking':
      return {
        label: 'Checking...',
        compactLabel: 'Checking',
        tone: 'info',
        tooltip: 'Checking GitHub Releases for desktop updates...',
        spinning: true,
        highlightDot: false,
      };
    case 'available': {
      const ver = state.availableVersion ? `v${state.availableVersion}` : 'Update';
      return {
        label: `Update ${ver}`,
        compactLabel: ver,
        tone: 'attention',
        tooltip: `Version ${ver} is available. Click to inspect release notes and approve download.`,
        spinning: false,
        highlightDot: true,
      };
    }
    case 'downloading': {
      const pct = Math.max(0, Math.min(100, Math.round(state.downloadProgress?.percent ?? 0)));
      return {
        label: `Downloading ${pct}%`,
        compactLabel: `${pct}%`,
        tone: 'info',
        tooltip: `Downloading desktop update (${pct}%). Click to view download progress.`,
        spinning: true,
        highlightDot: false,
      };
    }
    case 'downloaded': {
      const ver = state.availableVersion ? `v${state.availableVersion}` : 'Update';
      return {
        label: 'Restart to Update',
        compactLabel: 'Install',
        tone: 'ready',
        tooltip: `Version ${ver} is downloaded and ready to install after your approval.`,
        spinning: false,
        highlightDot: true,
      };
    }
    case 'installing':
      return {
        label: 'Installing...',
        compactLabel: 'Installing',
        tone: 'ready',
        tooltip: 'Preparing backup and installing desktop update...',
        spinning: true,
        highlightDot: false,
      };
    case 'error':
      return {
        label: 'Update Issue',
        compactLabel: 'Updates',
        tone: 'error',
        tooltip: state.errorMessage || 'Desktop update check encountered an issue. Click for details.',
        spinning: false,
        highlightDot: false,
      };
    case 'not_available':
      return {
        label: `v${state.currentVersion}`,
        compactLabel: 'Updates',
        tone: 'neutral',
        tooltip: `Up to date (v${state.currentVersion}). Click to open Desktop Updates.`,
        spinning: false,
        highlightDot: false,
      };
    case 'unsupported':
    case 'idle':
    default:
      return {
        label: 'Updates',
        compactLabel: 'Updates',
        tone: 'neutral',
        tooltip: state.statusMessage || 'Desktop update center',
        spinning: false,
        highlightDot: false,
      };
  }
}

export function formatDistributionLabel(distribution: AppUpdateDistribution): string {
  switch (distribution) {
    case 'nsis_installed':
      return 'Installed Windows 11 Setup';
    case 'windows_portable':
      return 'Windows Portable (.exe)';
    case 'browser_preview':
      return 'Browser Preview';
    case 'dev_unpacked':
    default:
      return 'Unpackaged Dev Build';
  }
}

export function formatSigningStatusLabel(status: AppUpdateState['codeSigningStatus']): string {
  switch (status) {
    case 'signed':
      return 'Authenticode Signed';
    case 'unsigned_qa':
      return 'Unsigned QA Build';
    case 'unknown':
    default:
      return 'Signing Status Unverified';
  }
}
