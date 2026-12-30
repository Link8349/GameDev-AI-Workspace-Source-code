import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildReleaseNotesMarkdown,
  extractChangelogSection,
  parseLatestYml,
  validateReleaseTagAgainstPackage,
  verifyWindowsReleaseArtifacts,
} from '../scripts/releaseVerifyLib.mjs';

test('Phase D: validateReleaseTagAgainstPackage enforces strict v<version> match and detects prereleases', () => {
  const ok = validateReleaseTagAgainstPackage({
    gitRef: 'refs/tags/v1.2.1',
    packageVersion: '1.2.1',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.isTagBuild, true);
  assert.equal(ok.isPrerelease, false);

  const pre = validateReleaseTagAgainstPackage({
    gitRef: 'refs/tags/v1.3.0-rc.1',
    packageVersion: '1.3.0-rc.1',
  });
  assert.equal(pre.ok, true);
  assert.equal(pre.isPrerelease, true);

  const mismatch = validateReleaseTagAgainstPackage({
    gitRef: 'refs/tags/v1.3.0',
    packageVersion: '1.2.0',
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error ?? '', /does not match package\.json version/);

  const dispatch = validateReleaseTagAgainstPackage({
    gitRef: 'refs/heads/main',
    packageVersion: '1.2.0',
  });
  assert.equal(dispatch.ok, true);
  assert.equal(dispatch.isTagBuild, false);

  const badSemver = validateReleaseTagAgainstPackage({
    gitRef: 'refs/tags/vlatest',
    packageVersion: 'not-semver',
  });
  assert.equal(badSemver.ok, false);
});

test('Phase D: verifyWindowsReleaseArtifacts validates latest.yml, blockmap, Portable EXE, and SHA-512 integrity', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-release-verify-'));
  try {
    const version = '1.2.1';
    const setupName = `GameDev-AI-Workspace-Setup-${version}.exe`;
    const blockmapName = `${setupName}.blockmap`;
    const portableName = `GameDev-AI-Workspace-Portable-${version}.exe`;

    const setupBytes = Buffer.from('deterministic-nsis-installer-payload-v1.2.1');
    const expectedSha512 = crypto.createHash('sha512').update(setupBytes).digest('base64');

    fs.writeFileSync(path.join(tmpDir, setupName), setupBytes);
    fs.writeFileSync(path.join(tmpDir, blockmapName), Buffer.from('blockmap-data'));
    fs.writeFileSync(path.join(tmpDir, portableName), Buffer.from('portable-payload'));
    fs.writeFileSync(
      path.join(tmpDir, 'latest.yml'),
      [
        `version: ${version}`,
        'files:',
        `  - url: ${setupName}`,
        `    sha512: ${expectedSha512}`,
        `    size: ${setupBytes.length}`,
        `path: ${setupName}`,
        `sha512: ${expectedSha512}`,
        'releaseDate: \'2026-12-30T10:00:00.000Z\'',
      ].join('\n'),
      'utf-8',
    );

    const parsed = parseLatestYml(fs.readFileSync(path.join(tmpDir, 'latest.yml'), 'utf-8'));
    assert.equal(parsed.version, version);
    assert.equal(parsed.installerPath, setupName);
    assert.equal(parsed.sha512, expectedSha512);

    const verified = verifyWindowsReleaseArtifacts({ releaseDir: tmpDir, expectedVersion: version });
    assert.equal(verified.ok, true);
    assert.equal(verified.errors.length, 0);
    assert.equal(verified.checksumLines.length, 4);

    // Tamper with Setup EXE and verify SHA-512 mismatch fails closed
    fs.writeFileSync(path.join(tmpDir, setupName), Buffer.from('tampered-binary'));
    const tampered = verifyWindowsReleaseArtifacts({ releaseDir: tmpDir, expectedVersion: version });
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e: string) => e.includes('SHA-512 mismatch')));

    // Remove .blockmap and verify missing artifact fails closed
    fs.unlinkSync(path.join(tmpDir, blockmapName));
    const missingBlockmap = verifyWindowsReleaseArtifacts({ releaseDir: tmpDir, expectedVersion: version });
    assert.equal(missingBlockmap.ok, false);
    assert.ok(missingBlockmap.errors.some((e: string) => e.includes(blockmapName)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase D: extractChangelogSection and buildReleaseNotesMarkdown produce honest signing notices', () => {
  const changelog = fs.readFileSync(path.join(process.cwd(), 'CHANGELOG.md'), 'utf-8');
  const section = extractChangelogSection(changelog, '1.2.0');
  assert.ok(section && section.includes('Deterministic Agent Execution Framework'));
  assert.equal(extractChangelogSection(changelog, '9.9.9'), null);

  const unsignedNotes = buildReleaseNotesMarkdown({
    version: '1.2.1',
    changelogBody: '- Fixed jump buffer timing.',
    signed: false,
    setupFileName: 'GameDev-AI-Workspace-Setup-1.2.1.exe',
    portableFileName: 'GameDev-AI-Workspace-Portable-1.2.1.exe',
  });
  assert.match(unsignedNotes, /Unsigned QA release/);
  assert.match(unsignedNotes, /Fixed jump buffer timing/);

  const signedNotes = buildReleaseNotesMarkdown({
    version: '1.2.1',
    changelogBody: null,
    signed: true,
    setupFileName: 'GameDev-AI-Workspace-Setup-1.2.1.exe',
    portableFileName: 'GameDev-AI-Workspace-Portable-1.2.1.exe',
  });
  assert.match(signedNotes, /Windows Authenticode signed/);
});

test('Phase D: release.yml workflow, CLI scripts, and operator docs are wired cleanly and run natively on Node', () => {
  const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/release.yml'), 'utf-8');
  assert.match(workflow, /tags:\s*\n\s*-\s*'v\*'/);
  assert.match(workflow, /runs-on:\s*windows-latest/);
  assert.match(workflow, /npm run verify:release-tag/);
  assert.match(workflow, /npm run verify:release-artifacts/);
  assert.match(workflow, /--publish never/);
  assert.match(workflow, /release\/latest\.yml/);
  assert.match(workflow, /release\/\*\.blockmap/);
  assert.match(workflow, /release\/SHA256SUMS\.txt/);
  assert.match(workflow, /release\/RELEASE_NOTES\.md/);
  assert.match(workflow, /secrets\.WIN_CSC_LINK/);
  assert.match(workflow, /secrets\.WIN_CSC_KEY_PASSWORD/);
  assert.match(workflow, /fail_on_unmatched_files:\s*true/);

  // Verify release tag script executes cleanly under plain Node (no tsx required in CI)
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8'));
  const stdout = execFileSync(process.execPath, ['scripts/verify-release-tag.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, GITHUB_REF: `refs/tags/v${pkg.version}`, GITHUB_OUTPUT: '' },
    encoding: 'utf-8',
  });
  assert.match(stdout, /\[release-tag-check\] OK/);

  const doc = fs.readFileSync(path.join(process.cwd(), 'docs/RELEASE_AND_AUTO_UPDATE.md'), 'utf-8');
  assert.match(doc, /WIN_CSC_LINK/);
  assert.match(doc, /latest\.yml/);
  assert.match(doc, /Rollback Procedure/);
});
