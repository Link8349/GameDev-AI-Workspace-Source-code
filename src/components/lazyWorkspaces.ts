import type { ComponentProps } from 'react';
import {
  createRetryableLazyComponent,
  type RetryableLazyController,
} from './WorkspaceErrorBoundary';
import type { AnimationStudioWorkspace } from './AnimationStudioWorkspace';
import type { ArtDirectionWorkspace } from './ArtDirectionWorkspace';
import type { ExecutionWorkspace } from './ExecutionWorkspace';
import type { HelpDocumentationWorkspace } from './HelpDocumentationWorkspace';
import type { TeamWorkspace } from './TeamWorkspace';
import type { TokenBenchmarkWorkspace } from './TokenBenchmarkWorkspace';

export type LazyWorkspaceId =
  | 'animation_studio'
  | 'art_direction'
  | 'execution'
  | 'team'
  | 'token_benchmark'
  | 'help';

export const LAZY_WORKSPACE_LABELS: Record<LazyWorkspaceId, string> = {
  animation_studio: 'Animation Studio',
  art_direction: 'Art Direction',
  execution: 'Execution Workspace',
  team: 'Team Hub',
  token_benchmark: 'Token Benchmark',
  help: 'Help & Documentation',
};

/**
 * Six heavy non-default workspaces loaded on demand via local ES dynamic imports.
 * Core shell, Editor, Approvals/DiffEditor, AgentWorkspace, tab routing, IPC, and
 * SSE subscriptions intentionally remain eager-loaded.
 */
export const animationStudioLazy = createRetryableLazyComponent<
  ComponentProps<typeof AnimationStudioWorkspace>
>(
  'animation_studio',
  () => import('./AnimationStudioWorkspace').then((m) => ({ default: m.AnimationStudioWorkspace })),
  { exportName: 'AnimationStudioWorkspace' },
);

export const artDirectionLazy = createRetryableLazyComponent<
  ComponentProps<typeof ArtDirectionWorkspace>
>(
  'art_direction',
  () => import('./ArtDirectionWorkspace').then((m) => ({ default: m.ArtDirectionWorkspace })),
  { exportName: 'ArtDirectionWorkspace' },
);

export const executionLazy = createRetryableLazyComponent<
  ComponentProps<typeof ExecutionWorkspace>
>(
  'execution',
  () => import('./ExecutionWorkspace').then((m) => ({ default: m.ExecutionWorkspace })),
  { exportName: 'ExecutionWorkspace' },
);

export const teamLazy = createRetryableLazyComponent<
  ComponentProps<typeof TeamWorkspace>
>(
  'team',
  () => import('./TeamWorkspace').then((m) => ({ default: m.TeamWorkspace })),
  { exportName: 'TeamWorkspace' },
);

export const tokenBenchmarkLazy = createRetryableLazyComponent<
  ComponentProps<typeof TokenBenchmarkWorkspace>
>(
  'token_benchmark',
  () => import('./TokenBenchmarkWorkspace').then((m) => ({ default: m.TokenBenchmarkWorkspace })),
  { exportName: 'TokenBenchmarkWorkspace' },
);

export const helpDocumentationLazy = createRetryableLazyComponent<
  ComponentProps<typeof HelpDocumentationWorkspace>
>(
  'help',
  () => import('./HelpDocumentationWorkspace').then((m) => ({ default: m.HelpDocumentationWorkspace })),
  { exportName: 'HelpDocumentationWorkspace' },
);

export const LAZY_WORKSPACE_CONTROLLERS: Record<
  LazyWorkspaceId,
  RetryableLazyController<Record<string, unknown>>
> = {
  animation_studio: animationStudioLazy as unknown as RetryableLazyController<Record<string, unknown>>,
  art_direction: artDirectionLazy as unknown as RetryableLazyController<Record<string, unknown>>,
  execution: executionLazy as unknown as RetryableLazyController<Record<string, unknown>>,
  team: teamLazy as unknown as RetryableLazyController<Record<string, unknown>>,
  token_benchmark: tokenBenchmarkLazy as unknown as RetryableLazyController<Record<string, unknown>>,
  help: helpDocumentationLazy as unknown as RetryableLazyController<Record<string, unknown>>,
};
