import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import {
  assertTrustedIpcSender,
  attachWindowNavigationGuards,
  isTrustedRendererOrigin,
  normalizeFilePathForComparison,
  resolveDefaultRendererIndexPath,
  UntrustedIpcSenderError,
  type NavigationGuardEventLike,
  type NavigationGuardWebContentsLike,
} from '../electron/main/ipcSecurity';
import { GITHUB_UPDATE_REPO } from '../shared/updateConfig';

class FakeGuardedWebContents implements NavigationGuardWebContentsLike {
  public willNavigateHandlers: Array<(event: NavigationGuardEventLike, url: string) => void> = [];
  public willRedirectHandlers: Array<(event: NavigationGuardEventLike, url: string) => void> = [];
  public willAttachWebviewHandlers: Array<(event: NavigationGuardEventLike) => void> = [];
  public windowOpenHandler: ((details: { url: string }) => { action: 'deny' }) | null = null;

  public on(
    event: 'will-navigate' | 'will-redirect' | 'will-attach-webview',
    listener:
      | ((event: NavigationGuardEventLike, url: string) => void)
      | ((event: NavigationGuardEventLike) => void),
  ): this {
    if (event === 'will-navigate') {
      this.willNavigateHandlers.push(listener as (event: NavigationGuardEventLike, url: string) => void);
    } else if (event === 'will-redirect') {
      this.willRedirectHandlers.push(listener as (event: NavigationGuardEventLike, url: string) => void);
    } else if (event === 'will-attach-webview') {
      this.willAttachWebviewHandlers.push(listener as (event: NavigationGuardEventLike) => void);
    }
    return this;
  }

  public setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void {
    this.windowOpenHandler = handler;
  }

  public emitWillNavigate(url: string): boolean {
    let prevented = false;
    const event: NavigationGuardEventLike = {
      preventDefault: () => {
        prevented = true;
      },
    };
    for (const handler of this.willNavigateHandlers) {
      handler(event, url);
    }
    return prevented;
  }

  public emitWillRedirect(url: string): boolean {
    let prevented = false;
    const event: NavigationGuardEventLike = {
      preventDefault: () => {
        prevented = true;
      },
    };
    for (const handler of this.willRedirectHandlers) {
      handler(event, url);
    }
    return prevented;
  }

  public emitWillAttachWebview(): boolean {
    let prevented = false;
    const event: NavigationGuardEventLike = {
      preventDefault: () => {
        prevented = true;
      },
    };
    for (const handler of this.willAttachWebviewHandlers) {
      handler(event);
    }
    return prevented;
  }
}

describe('Electron Window Navigation Guard & Exact Renderer Origin Security (Pass 3)', () => {
  it('1. isTrustedRendererOrigin matches ONLY the exact resolved dist/index.html path (POSIX and Windows)', () => {
    // Default resolved path in this workspace
    const defaultIndexPath = resolveDefaultRendererIndexPath();
    assert.equal(defaultIndexPath.endsWith(path.join('dist', 'index.html')), true);
    const defaultIndexFileUrl = pathToFileURL(defaultIndexPath).href;

    assert.equal(isTrustedRendererOrigin(defaultIndexFileUrl), true);
    assert.equal(isTrustedRendererOrigin(`${defaultIndexFileUrl}#execution-hub`), true);
    assert.equal(isTrustedRendererOrigin(`${defaultIndexFileUrl}?view=team`), true);

    // Foreign local index.html files MUST be rejected (suffix bypass closed)
    for (const foreignUrl of [
      'file:///tmp/downloaded-docs/index.html',
      'file:///tmp/fake-app/dist/index.html',
      'file:///etc/passwd',
      'file://attacker-host/share/dist/index.html',
      'file:///app/applet/dist/%2e%2e/evil/index.html',
      'file:///app/applet/dist/%5c..%5cevil/index.html',
      'https://evil.example/dist/index.html',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      assert.equal(
        isTrustedRendererOrigin(foreignUrl),
        false,
        `Foreign or unsafe URL must be rejected: ${foreignUrl}`,
      );
    }

    // Windows packaged path (including spaces, drive letter casing, and app.asar)
    const winAsarPath = 'C:\\Program Files\\GameDev AI Workspace\\resources\\app.asar\\dist\\index.html';
    assert.equal(
      isTrustedRendererOrigin(
        'file:///C:/Program%20Files/GameDev%20AI%20Workspace/resources/app.asar/dist/index.html',
        { allowedRendererFilePath: winAsarPath },
      ),
      true,
    );
    assert.equal(
      isTrustedRendererOrigin(
        'file:///c:/program%20files/gamedev%20ai%20workspace/resources/app.asar/dist/index.html#help',
        { allowedRendererFilePath: winAsarPath },
      ),
      true,
    );
    assert.equal(
      isTrustedRendererOrigin(
        'file:///C:/Users/victim/Downloads/project/dist/index.html',
        { allowedRendererFilePath: winAsarPath },
      ),
      false,
    );
    assert.equal(
      isTrustedRendererOrigin(
        'file://evil-server/Program%20Files/GameDev%20AI%20Workspace/resources/app.asar/dist/index.html',
        { allowedRendererFilePath: winAsarPath },
      ),
      false,
    );

    // UNC normalization fails closed
    assert.equal(normalizeFilePathForComparison('\\\\evil\\share\\dist\\index.html'), null);
    assert.equal(normalizeFilePathForComparison('//evil/share/dist/index.html'), null);
  });

  it('2. Clicking a file:// or external link inside the Electron window does NOT navigate the main window', () => {
    const wc = new FakeGuardedWebContents();
    const packagedPath = '/opt/gamedev-workspace/resources/app.asar/dist/index.html';
    attachWindowNavigationGuards(wc, {
      allowedRendererFilePath: packagedPath,
      allowedDevUrl: null,
    });

    // Clicking a file:// link to another local HTML file or system file is blocked
    assert.equal(wc.emitWillNavigate('file:///tmp/downloaded-project/index.html'), true);
    assert.equal(wc.emitWillNavigate('file:///tmp/downloaded-project/dist/index.html'), true);
    assert.equal(wc.emitWillNavigate('file:///C:/Windows/win.ini'), true);
    assert.equal(wc.emitWillNavigate('https://evil.example/phish'), true);
    assert.equal(wc.emitWillNavigate(GITHUB_UPDATE_REPO.latestReleaseUrl), true);
    assert.equal(wc.emitWillNavigate('javascript:alert(1)'), true);
    assert.equal(wc.emitWillNavigate('data:text/html,<h1>hijack</h1>'), true);

    // Redirects to untrusted destinations are also blocked
    assert.equal(wc.emitWillRedirect('https://evil.example/redirect'), true);
    assert.equal(wc.emitWillRedirect('file:///tmp/other/index.html'), true);

    // Reloading or navigating within the exact packaged app URL remains allowed
    assert.equal(
      wc.emitWillNavigate('file:///opt/gamedev-workspace/resources/app.asar/dist/index.html'),
      false,
    );
    assert.equal(
      wc.emitWillNavigate('file:///opt/gamedev-workspace/resources/app.asar/dist/index.html#team'),
      false,
    );

    // Attaching a <webview> is always blocked
    assert.equal(wc.emitWillAttachWebview(), true);
  });

  it('3. setWindowOpenHandler always denies child windows and routes ONLY allow-listed release URLs to openExternal', () => {
    const wc = new FakeGuardedWebContents();
    const openedUrls: string[] = [];

    attachWindowNavigationGuards(wc, {
      allowedRendererFilePath: '/opt/gamedev-workspace/dist/index.html',
      allowedDevUrl: 'http://localhost:3000',
      openExternalUrl: (url) => {
        openedUrls.push(url);
      },
    });

    assert.ok(wc.windowOpenHandler, 'setWindowOpenHandler must be registered');

    // Allow-listed GitHub release link -> denied in-app, routed to openExternal
    const releaseUrl = `${GITHUB_UPDATE_REPO.releasesUrl}/tag/v1.9.0`;
    assert.deepEqual(wc.windowOpenHandler!({ url: releaseUrl }), { action: 'deny' });
    assert.deepEqual(openedUrls, [releaseUrl]);

    // Untrusted URLs -> denied in-app AND NEVER sent to openExternal
    for (const blockedUrl of [
      'file:///tmp/evil/index.html',
      'file:///C:/Windows/System32/calc.exe',
      'https://evil.example/releases/latest',
      'https://github.com/other-owner/other-repo/releases/latest',
      'http://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases/latest',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '',
    ]) {
      assert.deepEqual(wc.windowOpenHandler!({ url: blockedUrl }), { action: 'deny' });
    }
    assert.deepEqual(openedUrls, [releaseUrl], 'Only the allow-listed release URL may invoke openExternal');

    // Localhost dev navigation stays allowed when configured, while non-local HTTP is blocked
    assert.equal(wc.emitWillNavigate('http://localhost:3000/'), false);
    assert.equal(wc.emitWillNavigate('http://192.168.1.50:3000/'), true);
  });

  it('4. assertTrustedIpcSender enforces exact dist/index.html match and rejects foreign local index.html pages', () => {
    const expectedPath = '/app/workspace/dist/index.html';
    const trustedFrame = { url: 'file:///app/workspace/dist/index.html' };
    const trustedWc = { id: 1, mainFrame: trustedFrame, getURL: () => trustedFrame.url };

    assert.doesNotThrow(() =>
      assertTrustedIpcSender(
        { sender: trustedWc, senderFrame: trustedFrame },
        () => ({ isDestroyed: () => false, webContents: trustedWc }),
        { allowedRendererFilePath: expectedPath },
      ),
    );

    const foreignFrame = { url: 'file:///home/user/Downloads/agent-output/index.html' };
    const foreignWc = { id: 2, mainFrame: foreignFrame, getURL: () => foreignFrame.url };
    assert.throws(
      () =>
        assertTrustedIpcSender(
          { sender: foreignWc, senderFrame: foreignFrame },
          () => ({ isDestroyed: () => false, webContents: foreignWc }),
          { allowedRendererFilePath: expectedPath },
        ),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_ORIGIN',
    );
  });

  it('5. electron/main/index.ts wires attachWindowNavigationGuards inside createMainWindow before loading the window', () => {
    const mainIndexSource = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/main/index.ts'),
      'utf-8',
    );
    const guardCallIndex = mainIndexSource.indexOf('attachWindowNavigationGuards(win.webContents');
    const loadUrlIndex = mainIndexSource.indexOf('win.loadURL(');
    const loadFileIndex = mainIndexSource.indexOf('win.loadFile(');

    assert.ok(guardCallIndex > 0, 'createMainWindow must call attachWindowNavigationGuards(win.webContents, ...)');
    assert.ok(loadUrlIndex > guardCallIndex, 'navigation guards must be registered before win.loadURL');
    assert.ok(loadFileIndex > guardCallIndex, 'navigation guards must be registered before win.loadFile');
    assert.match(mainIndexSource, /contextIsolation:\s*true/);
    assert.match(mainIndexSource, /nodeIntegration:\s*false/);
    assert.match(mainIndexSource, /sandbox:\s*true/);
    assert.match(mainIndexSource, /webSecurity:\s*true/);
  });
});
