import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PathBoundaryError,
  isBinaryFilePath,
  resolveWithinProject,
} from '../backend/filesystem/pathBoundary';
import {
  ExternalModificationConflictError,
  ProjectFileService,
} from '../backend/filesystem/fileService';

test('resolveWithinProject blocks traversal, absolute paths, null bytes, and protected .git/Library directories', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-boundary-'));
  try {
    const valid = resolveWithinProject(tmpDir, 'Assets/Scripts/Motor.cs');
    assert.equal(valid.normalizedRelative, 'Assets/Scripts/Motor.cs');
    const canonicalTmpDir = fs.realpathSync.native(tmpDir);
    if (process.platform === 'win32') {
      assert.ok(valid.absolutePath.toLowerCase().startsWith(canonicalTmpDir.toLowerCase()));
    } else {
      assert.ok(valid.absolutePath.startsWith(canonicalTmpDir));
    }

    assert.throws(() => resolveWithinProject(tmpDir, '../escape.txt'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, 'Assets/../../etc/passwd'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, '/etc/passwd'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, 'C:\\Windows\\System32\\cmd.exe'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, 'Assets/foo\0.cs'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, '.git/config'), PathBoundaryError);
    assert.throws(() => resolveWithinProject(tmpDir, 'Library/ArtifactDB'), PathBoundaryError);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveWithinProject blocks symlink escape outside project root', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-sym-proj-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-sym-out-'));
  try {
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');
    fs.symlinkSync(
      outsideDir,
      path.join(tmpDir, 'AssetsLink'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assert.throws(() => resolveWithinProject(tmpDir, 'AssetsLink/secret.txt'), PathBoundaryError);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('ProjectFileService prevents silent overwrite of external edits and guards binary assets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-fs-'));
  const fileService = new ProjectFileService();
  try {
    fileService.createEntry(tmpDir, 'Assets/Scripts/Test.cs', 'file', 'class Test {}');
    const doc = fileService.readFile('p1', tmpDir, 'Assets/Scripts/Test.cs');
    assert.equal(doc.language, 'csharp');
    assert.equal(doc.isBinary, false);

    // Simulate external tool editing the file on disk
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Test.cs'), 'class Test { int external = 1; }');

    // Attempt to save with stale expectedSha256 must fail instead of silently overwriting
    assert.throws(
      () =>
        fileService.writeFile('p1', tmpDir, 'Assets/Scripts/Test.cs', 'class Test { int mine = 2; }', {
          expectedSha256: doc.sha256,
        }),
      ExternalModificationConflictError,
    );

    assert.equal(isBinaryFilePath('Assets/Art/Hero.fbx'), true);
    assert.throws(
      () => fileService.writeFile('p1', tmpDir, 'Assets/Art/Hero.fbx', 'corrupt text'),
      /binary asset/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
