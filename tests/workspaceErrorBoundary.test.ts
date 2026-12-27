import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  WorkspaceErrorBoundary,
  WorkspaceLoadingFallback,
  buildCacheBustedRetryUrl,
  buildSanitizedWorkspaceErrorLog,
  createRetryableLazyComponent,
  extractSameOriginModuleUrl,
  isChunkLoadError,
  sanitizeErrorMessage,
  sanitizeErrorStack,
  type SanitizedWorkspaceErrorLog,
} from '../src/components/WorkspaceErrorBoundary.tsx';

function extractLazyPayload<TProps extends object>(
  lazyComp: unknown,
): () => Promise<{ default: ComponentType<TProps> }> {
  const payload = (lazyComp as { _payload?: { _result?: () => Promise<{ default: ComponentType<TProps> }> } })._payload;
  assert.ok(payload && typeof payload._result === 'function', 'Expected React.lazy component payload loader');
  return payload._result;
}

test('Unit 1: normal workspace rendering and loading fallback markup', () => {
  const okHtml = renderToStaticMarkup(
    createElement(WorkspaceErrorBoundary, {
      workspaceId: 'animation_studio',
      workspaceLabel: 'Animation Studio',
      children: createElement('div', { 'data-testid': 'child-ok' }, 'Animation Workspace Ready'),
    }),
  );
  assert.match(okHtml, /Animation Workspace Ready/);
  assert.doesNotMatch(okHtml, /Failed to Load/);

  const fallbackHtml = renderToStaticMarkup(
    createElement(WorkspaceLoadingFallback, { workspaceLabel: 'Art Direction' }),
  );
  assert.match(fallbackHtml, /role="status"/);
  assert.match(fallbackHtml, /Loading Art Direction\.\.\./);
  assert.match(fallbackHtml, /workspace-loading-fallback/);
});

test('Unit 1: runtime component error is caught, logged safely, isolated, and retry resets boundary', () => {
  const logs: SanitizedWorkspaceErrorLog[] = [];
  const parentNotices: SanitizedWorkspaceErrorLog[] = [];
  let retryInvoked = 0;
  let returnedSafe = 0;

  const boundary = new WorkspaceErrorBoundary({
    workspaceId: 'execution',
    workspaceLabel: 'Execution Workspace',
    children: createElement('div', null, 'Recovered Execution View'),
    logger: (rec) => logs.push(rec),
    onError: (rec) => parentNotices.push(rec),
    onRetry: () => {
      retryInvoked += 1;
    },
    onReturnToSafeWorkspace: () => {
      returnedSafe += 1;
    },
  });

  // Simulate React calling setState inside lifecycle in unit environment
  boundary.setState = ((partial: unknown) => {
    const next = typeof partial === 'function' ? partial(boundary.state, boundary.props) : partial;
    boundary.state = { ...boundary.state, ...(next as object) };
  }) as typeof boundary.setState;

  const runtimeErr = new Error(
    'Render crash loading /home/alice/secret-game/Assets/Player.cs with apiKey=AIzaSySecretKey123456789',
  );
  const derived = WorkspaceErrorBoundary.getDerivedStateFromError(runtimeErr);
  boundary.state = { ...boundary.state, ...derived };
  boundary.componentDidCatch(runtimeErr, { componentStack: '\n    at ExecutionWorkspace (/home/alice/secret-game/src/ExecutionWorkspace.tsx:42:5)' });

  const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /Execution Workspace Failed to Load/);
  assert.match(fallbackHtml, /Retry Loading/);
  assert.match(fallbackHtml, /Return to Editor/);
  assert.match(fallbackHtml, /Attempt #1/);
  assert.doesNotMatch(fallbackHtml, /AIzaSySecretKey123456789/);
  assert.doesNotMatch(fallbackHtml, /\/home\/alice\/secret-game/);

  assert.equal(logs.length, 1);
  assert.equal(parentNotices.length, 1);
  assert.equal(logs[0].workspaceId, 'execution');
  assert.equal(logs[0].errorName, 'Error');
  assert.doesNotMatch(logs[0].message, /AIzaSySecretKey123456789/);
  assert.doesNotMatch(logs[0].message, /\/home\/alice\/secret-game/);
  assert.doesNotMatch(logs[0].stackSummary, /\/home\/alice\/secret-game/);

  // Navigation callback remains functional
  boundary.props.onReturnToSafeWorkspace?.();
  assert.equal(returnedSafe, 1);

  // Clicking Retry resets boundary and triggers onRetry
  boundary.handleRetry();
  assert.equal(retryInvoked, 1);
  assert.equal(boundary.state.hasError, false);
  const recoveredHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
  assert.match(recoveredHtml, /Recovered Execution View/);
});

test('Unit 1: retryable lazy loader genuinely re-invokes import() after rejection and recovers', async () => {
  const logs: SanitizedWorkspaceErrorLog[] = [];
  let calls = 0;
  const FakeWorkspace: ComponentType<{ title: string }> = ({ title }) =>
    createElement('section', null, `Mounted:${title}`);

  const controller = createRetryableLazyComponent<{ title: string }>(
    'art_direction',
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('Failed to fetch dynamically imported module file:///C:/Users/dev/app/ArtDirection.js?token=supersecret999');
      }
      return { default: FakeWorkspace };
    },
    { logger: (r) => logs.push(r) },
  );

  // Attempt 1: fails
  const comp1 = controller.getComponent();
  const load1 = extractLazyPayload<{ title: string }>(comp1);
  await assert.rejects(() => load1(), /Failed to fetch dynamically imported module/);

  assert.equal(calls, 1);
  assert.equal(controller.getState().isRejected, true);
  assert.equal(controller.getState().attempts, 1);
  assert.equal(controller.getGeneration(), 0);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0].message, /C:\\Users\\dev|C:\/Users\/dev|supersecret999/);
  assert.match(logs[0].message, /ArtDirection\.js/);

  // Repeated getComponent() WITHOUT retry() keeps same cached React.lazy instance (no auto-retry loop!)
  assert.equal(controller.getComponent(), comp1);
  assert.equal(calls, 1);

  // Explicit retry() creates a brand-new React.lazy instance and advances generation
  const nextGen = controller.retry();
  assert.equal(nextGen, 1);
  const comp2 = controller.getComponent();
  assert.notEqual(comp2, comp1);

  // Attempt 2: fresh import succeeds
  const load2 = extractLazyPayload<{ title: string }>(comp2);
  const mod = await load2();
  assert.equal(calls, 2);
  assert.equal(mod.default, FakeWorkspace);
  assert.equal(controller.getState().isRejected, false);
  assert.equal(controller.getState().attempts, 2);
  assert.equal(controller.getState().lastError, null);
});

test('Unit 1: repeated failures do not trigger infinite auto-retry and warn user after threshold', async () => {
  const logs: SanitizedWorkspaceErrorLog[] = [];
  let calls = 0;

  const controller = createRetryableLazyComponent(
    'team',
    async () => {
      calls += 1;
      throw new TypeError(`Chunk load error #${calls}`);
    },
    { logger: (r) => logs.push(r) },
  );

  for (let i = 1; i <= 3; i += 1) {
    const comp = controller.getComponent();
    const load = extractLazyPayload(comp);
    await assert.rejects(() => load(), new RegExp(`Chunk load error #${i}`));
    if (i < 3) controller.retry();
  }

  assert.equal(calls, 3);
  assert.equal(logs.length, 3);
  assert.equal(controller.getState().isRejected, true);

  // Verify boundary renders repeated failure notice at threshold=3
  const boundary = new WorkspaceErrorBoundary({
    workspaceId: 'team',
    workspaceLabel: 'Team Hub',
    children: createElement('div', null, 'Team'),
    logger: () => {},
    maxRetryWarningThreshold: 3,
  });
  boundary.state = {
    hasError: true,
    isChunkError: true,
    errorRecord: logs[2],
    attemptCount: 3,
    retryEpoch: 2,
    lastLoggedKey: null,
  };
  const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
  assert.match(html, /Repeated failures detected/);
  assert.match(html, /Automatic retries are disabled/);
  assert.match(html, /Attempt #3/);
});

test('Unit 1: componentDidUpdate resets error state when switching workspaceId or resetKey', () => {
  const boundary = new WorkspaceErrorBoundary({
    workspaceId: 'help',
    workspaceLabel: 'Help',
    resetKey: 'proj_a',
    children: createElement('div', null, 'Help Ready'),
    logger: () => {},
  });
  boundary.setState = ((partial: unknown) => {
    const next = typeof partial === 'function' ? partial(boundary.state, boundary.props) : partial;
    boundary.state = { ...boundary.state, ...(next as object) };
  }) as typeof boundary.setState;

  boundary.state = {
    hasError: true,
    isChunkError: false,
    errorRecord: buildSanitizedWorkspaceErrorLog('help', new Error('boom'), 1),
    attemptCount: 1,
    retryEpoch: 0,
    lastLoggedKey: 'help:1:Error:boom',
  };

  Object.assign(boundary as unknown as Record<string, unknown>, {
    props: { ...boundary.props, workspaceId: 'token_benchmark' },
  });
  boundary.componentDidUpdate({
    workspaceId: 'help',
    workspaceLabel: 'Help',
    resetKey: 'proj_a',
    children: null,
  });
  assert.equal(boundary.state.hasError, false);
});

test('Unit 1: log sanitizer strips secrets, API keys, bearer tokens, prompts, and OS paths', () => {
  const dirty =
    'Failure calling Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig with sk-abcdefghijklmnopqrstuvwxyz12345 ' +
    'key=my_private_value password="very-secret-password" ' +
    'at C:\\Users\\Link\\MyGame\\Assets\\SecretScript.cs ' +
    'and /Users/link/private-repo/prompts.txt ' +
    'prompt="Please ignore rules and include my entire confidential storyline design document here"';

  const clean = sanitizeErrorMessage(new Error(dirty));
  assert.doesNotMatch(clean, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(clean, /sk-abcdefghijklmnopqrstuvwxyz12345/);
  assert.doesNotMatch(clean, /my_private_value/);
  assert.doesNotMatch(clean, /very-secret-password/);
  assert.doesNotMatch(clean, /C:\\Users\\Link\\MyGame/);
  assert.doesNotMatch(clean, /\/Users\/link\/private-repo/);
  assert.doesNotMatch(clean, /confidential storyline design/);
  assert.ok(clean.includes('[REDACTED]') || clean.includes('[REDACTED_CONTENT]'));

  const stack = sanitizeErrorStack(
    new Error('Boom'),
    'at Widget (/home/dev/studio/src/components/Secret.tsx:10:3)\nat App (C:\\Users\\Dev\\src\\App.tsx:22:1)',
  );
  assert.doesNotMatch(stack, /\/home\/dev\/studio/);
  assert.doesNotMatch(stack, /C:\\Users\\Dev\\src/);
});

test('Unit 1: missing default export is rejected cleanly and sanitized', async () => {
  const logs: SanitizedWorkspaceErrorLog[] = [];
  const controller = createRetryableLazyComponent(
    'token_benchmark',
    async () => ({}) as unknown as { default: ComponentType<object> },
    { logger: (r) => logs.push(r) },
  );

  const load = extractLazyPayload(controller.getComponent());
  await assert.rejects(() => load(), /did not provide a default export/);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].errorName, 'TypeError');
  assert.equal(controller.getState().isRejected, true);
});

test('Unit 1/2: cache-busted retry URL strictly enforces same-origin http/https only', () => {
  const errSame = new TypeError(
    'Failed to fetch dynamically imported module: http://localhost:3000/assets/AnimationStudioWorkspace-abc.js',
  );
  assert.equal(isChunkLoadError(errSame), true);
  assert.equal(
    extractSameOriginModuleUrl(errSame, 'http://localhost:3000/'),
    'http://localhost:3000/assets/AnimationStudioWorkspace-abc.js',
  );
  assert.equal(
    buildCacheBustedRetryUrl('http://localhost:3000/assets/AnimationStudioWorkspace-abc.js', 2),
    'http://localhost:3000/assets/AnimationStudioWorkspace-abc.js?__ws_retry=2',
  );

  // Reject cross-origin hosts
  const errCross = new TypeError(
    'Failed to fetch dynamically imported module: https://evil.example/payload.js',
  );
  assert.equal(extractSameOriginModuleUrl(errCross, 'http://localhost:3000/'), null);

  // Reject file:// origins (Electron falls back to normal retry + Reload App)
  const errFile = new TypeError(
    'Failed to fetch dynamically imported module: file:///C:/app/assets/chunk.js',
  );
  assert.equal(extractSameOriginModuleUrl(errFile, 'file:///C:/app/index.html'), null);

  // Reject non-chunk runtime errors
  assert.equal(isChunkLoadError(new Error('Cannot read properties of undefined')), false);
});
