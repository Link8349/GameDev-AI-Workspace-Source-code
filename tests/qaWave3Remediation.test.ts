import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  SQLITE_MIGRATION_COUNT,
  SQLITE_MIGRATION_FILES,
  SQLITE_MIGRATION_RANGE_LABEL,
} from '../shared/migrationRegistry';
import { GitCommitSchema } from '../shared/ipcSchemas';
import { canSubmitGitCommit } from '../src/components/LeftSidebar';
import {
  BROWSER_SHA256_UNAVAILABLE,
  computeBrowserSha256,
  isValidSha256Hex,
} from '../src/utils/webCryptoSha256';
import { BrowserPreviewWorkspaceAdapter } from '../src/services/browserPreviewAdapter';

test('QA-011: Authoritative migration registry matches every .sql file in backend/database/migrations/ (001-012)', () => {
  const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
  const diskFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  assert.deepEqual([...SQLITE_MIGRATION_FILES], diskFiles);
  assert.equal(SQLITE_MIGRATION_COUNT, 12);
  assert.equal(SQLITE_MIGRATION_RANGE_LABEL, 'Migrations 001–012');

  const modalsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Modals.tsx'), 'utf-8');
  assert.doesNotMatch(modalsSrc, /Migrations 001–010/);
  assert.match(modalsSrc, /SQLITE_MIGRATION_RANGE_LABEL/);
});

test('QA-012: Git Commit button validation disables empty/whitespace messages and backend IPC schema rejects blank commits', async () => {
  assert.equal(
    canSubmitGitCommit({ message: '', changedFilesCount: 2, isRepository: true, busy: false }),
    false,
  );
  assert.equal(
    canSubmitGitCommit({ message: '   \t\n ', changedFilesCount: 2, isRepository: true, busy: false }),
    false,
  );
  assert.equal(
    canSubmitGitCommit({ message: 'feat: tune dash', changedFilesCount: 0, isRepository: true, busy: false }),
    false,
  );
  assert.equal(
    canSubmitGitCommit({ message: 'feat: tune dash', changedFilesCount: 2, isRepository: false, busy: false }),
    false,
  );
  assert.equal(
    canSubmitGitCommit({ message: 'feat: tune dash', changedFilesCount: 2, isRepository: true, busy: true }),
    false,
  );
  assert.equal(
    canSubmitGitCommit({ message: 'feat: tune dash', changedFilesCount: 2, isRepository: true, busy: false }),
    true,
  );

  // Backend Zod IPC schema safeguard
  assert.equal(GitCommitSchema.safeParse({ projectId: 'proj_1', message: '' }).success, false);
  assert.equal(GitCommitSchema.safeParse({ projectId: 'proj_1', message: '   ' }).success, false);
  assert.equal(GitCommitSchema.safeParse({ projectId: 'proj_1', message: 'valid commit' }).success, true);

  // Browser preview adapter backend safeguard
  const adapter = new BrowserPreviewWorkspaceAdapter();
  const projects = await adapter.listProjects();
  await assert.rejects(
    () => adapter.gitCommit(projects[0].id, '   '),
    /Commit message is required/i,
  );
});

test('QA-013: Visual polish fixes remove banner truncation and enforce nowrap provenance/toolbar controls', () => {
  const agentSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AgentWorkspace.tsx'), 'utf-8');
  assert.doesNotMatch(
    agentSrc,
    /<span className="truncate">\s*Browser Preview Mode:/,
    'Browser Preview runtime notice must wrap cleanly rather than truncating mid-sentence',
  );

  const tokenSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TokenBenchmarkWorkspace.tsx'), 'utf-8');
  assert.match(tokenSrc, /whitespace-nowrap shrink-0[\s\S]{0,120}Run Optimized Suite/);
  assert.match(tokenSrc, /whitespace-nowrap \$\{prov\.cls\}/);
});

test('QA-014: Browser Preview computes real 64-char Web Crypto SHA-256 matching Node crypto, and falls back honestly if Web Crypto is unavailable', async () => {
  const sample = 'using UnityEngine;\npublic class Dash { float speed = 12f; }\n';
  const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');

  const computed = await computeBrowserSha256(sample);
  assert.equal(computed, expected);
  assert.equal(isValidSha256Hex(computed), true);
  // Ensure it is never a repeated 16-char pattern
  assert.notEqual(computed.slice(0, 16), computed.slice(16, 32));

  // BrowserPreviewWorkspaceAdapter readFile returns real SHA-256
  const adapter = new BrowserPreviewWorkspaceAdapter();
  const projects = await adapter.listProjects();
  const tree = await adapter.getFileTree(projects[0].id);
  const findFirstFile = (nodes: typeof tree): string | null => {
    for (const n of nodes) {
      if (n.kind === 'file' && !n.isBinary) return n.relativePath;
      if (n.children) {
        const found = findFirstFile(n.children);
        if (found) return found;
      }
    }
    return null;
  };
  const firstFile = findFirstFile(tree);
  assert.ok(firstFile, 'Expected a sample file in Browser Preview project');
  const doc = await adapter.readFile(projects[0].id, firstFile);
  const expectedDocSha = crypto.createHash('sha256').update(doc.content, 'utf8').digest('hex');
  assert.equal(doc.sha256, expectedDocSha);
  assert.equal(isValidSha256Hex(doc.sha256), true);

  // Honest unavailable fallback when crypto.subtle is unavailable
  const fallback = await computeBrowserSha256(sample, null);
  assert.equal(fallback, BROWSER_SHA256_UNAVAILABLE);
  assert.equal(isValidSha256Hex(fallback), false);
});
