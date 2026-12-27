import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isPathWithinRoot,
  isProtectedRelativePath,
  PathBoundaryError,
  resolveWithinProject,
} from '../backend/filesystem/pathBoundary';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ============================================================================
// W-02 [Simulated Windows path.win32]: Containment & Case-Insensitive Security
// ============================================================================

test('W-02 [Simulated Windows path.win32]: allows normal project-relative paths, spaces, and Unicode while preserving original casing', () => {
  const root = 'C:\\Users\\Dev Name\\Projects\\MyGame プロジェクト';
  const result = resolveWithinProject(root, 'Assets\\Scripts\\PlayerController.cs', {
    platform: 'win32',
    checkSymlinks: false,
  });

  assert.equal(result.absolutePath, 'C:\\Users\\Dev Name\\Projects\\MyGame プロジェクト\\Assets\\Scripts\\PlayerController.cs');
  assert.equal(result.normalizedRelative, 'Assets/Scripts/PlayerController.cs');

  // Forward slashes inside relativePath also normalize cleanly on win32
  const fwd = resolveWithinProject(root, 'Assets/Scripts/EnemyAI.cs', {
    platform: 'win32',
    checkSymlinks: false,
  });
  assert.equal(fwd.absolutePath, 'C:\\Users\\Dev Name\\Projects\\MyGame プロジェクト\\Assets\\Scripts\\EnemyAI.cs');
  assert.equal(fwd.normalizedRelative, 'Assets/Scripts/EnemyAI.cs');
});

test('W-02 [Simulated Windows path.win32]: handles Windows drive-letter and mixed-case directory differences without breaking containment', () => {
  assert.equal(isPathWithinRoot('C:\\Projects\\Game', 'c:\\Projects\\Game\\Assets\\Hero.cs', 'win32'), true);
  assert.equal(isPathWithinRoot('C:\\Users\\Dev\\MyGame', 'c:\\users\\dev\\MYGAME\\Assets\\Hero.cs', 'win32'), true);

  // Prefix collision directory (MyGame2 vs MyGame) MUST remain blocked
  assert.equal(isPathWithinRoot('C:\\Users\\Dev\\MyGame', 'c:\\users\\dev\\MYGAME2\\Assets\\Hero.cs', 'win32'), false);

  // Simulated realpathSync returning lowercase drive letter and mixed-case directory names
  const existing = new Set([
    'C:\\Users\\Dev\\MyGame',
    'C:\\Users\\Dev\\MyGame\\Assets',
    'C:\\Users\\Dev\\MyGame\\Assets\\Hero.cs',
  ]);
  const res = resolveWithinProject('C:\\Users\\Dev\\MyGame', 'Assets\\Hero.cs', {
    platform: 'win32',
    existsSync: (p) => existing.has(p),
    realpathSync: (p) =>
      p
        .replace(/^C:\\/, 'c:\\')
        .replace('\\Users\\Dev\\MyGame', '\\users\\dev\\MYGAME'),
  });

  // Original casing preserved for callers
  assert.equal(res.absolutePath, 'C:\\Users\\Dev\\MyGame\\Assets\\Hero.cs');
  assert.equal(res.normalizedRelative, 'Assets/Hero.cs');
});

test('W-02 [Simulated Windows path.win32]: blocks .git and Library case variants while allowing .gitignore and LibraryBackup/', () => {
  const root = 'C:\\Projects\\UnityGame';

  const blockedPaths = [
    '.git/config',
    '.git\\config',
    '.GIT/config',
    '.GIT\\config',
    '.Git/config',
    '.Git\\HEAD',
    '.git',
    '.GIT',
    'Library/AssetDatabase.db',
    'Library\\ArtifactDB',
    'LIBRARY/AssetDatabase.db',
    'LIBRARY\\ScriptAssemblies\\Assembly-CSharp.dll',
    'library/AssetDatabase.db',
    'library\\PackageCache\\foo.cs',
    'Library',
    'LIBRARY',
    'library',
    'Assets\\..\\.GIT\\config',
    'Assets\\..\\LIBRARY\\cache.bin',
  ];

  for (const rel of blockedPaths) {
    assert.throws(
      () => resolveWithinProject(root, rel, { platform: 'win32', checkSymlinks: false }),
      PathBoundaryError,
      `Expected Windows protected path "${rel}" to be blocked`,
    );
  }

  // Segment-aware exemptions: must NOT falsely block files/folders sharing only a prefix
  const allowedPaths = [
    '.gitignore',
    '.GITIGNORE',
    '.gitattributes',
    'LibraryBackup/Asset.db',
    'LibraryBackup\\Notes.txt',
    'library_tools/helper.cs',
    'Assets/Library/CustomScript.cs',
  ];

  for (const rel of allowedPaths) {
    const res = resolveWithinProject(root, rel, { platform: 'win32', checkSymlinks: false });
    assert.ok(res.absolutePath.startsWith(root), `Expected "${rel}" to be allowed`);
  }
});

test('W-02 [Simulated Windows path.win32]: blocks .. traversal, absolute paths, different drives, and UNC paths', () => {
  const root = 'C:\\Projects\\UnityGame';

  const escapePaths = [
    '..\\secret.txt',
    'Assets\\..\\..\\outside.cs',
    '../outside.cs',
    'C:\\Windows\\System32\\drivers\\etc\\hosts',
    'D:\\OtherProject\\file.cs',
    'D:relative-other-drive.cs',
    '\\\\fileserver\\share\\secret.txt',
    '//fileserver/share/secret.txt',
    '/etc/passwd',
    'Assets\\null\0byte.cs',
  ];

  for (const rel of escapePaths) {
    assert.throws(
      () => resolveWithinProject(root, rel, { platform: 'win32', checkSymlinks: false }),
      PathBoundaryError,
      `Expected escape path "${rel}" to be blocked`,
    );
  }

  // Internal .. that remains strictly inside project root is allowed
  const internal = resolveWithinProject(root, 'Assets\\Sub\\..\\Player.cs', {
    platform: 'win32',
    checkSymlinks: false,
  });
  assert.equal(internal.normalizedRelative, 'Assets/Player.cs');
});

test('W-02 [Simulated Windows path.win32]: blocks symlink/junction escape outside project root and handles nonexistent files with existing parent', () => {
  const root = 'C:\\Projects\\UnityGame';
  const existing = new Set([
    root,
    `${root}\\Assets`,
    `${root}\\Assets\\EscapeLink`,
    `${root}\\Assets\\SafeLink`,
  ]);

  const realpaths: Record<string, string> = {
    [root]: 'c:\\Projects\\UnityGame',
    [`${root}\\Assets`]: 'c:\\projects\\unitygame\\Assets',
    [`${root}\\Assets\\EscapeLink`]: 'D:\\SensitiveData',
    [`${root}\\Assets\\SafeLink`]: 'c:\\PROJECTS\\UnityGame\\Assets\\Shared',
  };

  // Nonexistent file under escaping symlink/junction parent MUST be blocked
  assert.throws(
    () =>
      resolveWithinProject(root, 'Assets\\EscapeLink\\new-file.cs', {
        platform: 'win32',
        existsSync: (p) => existing.has(p),
        realpathSync: (p) => realpaths[p] ?? p,
      }),
    /Symlink escape blocked/i,
  );

  // Nonexistent file under safe in-project symlink parent with mixed drive/folder case MUST be allowed
  const ok = resolveWithinProject(root, 'Assets\\SafeLink\\new-file.cs', {
    platform: 'win32',
    existsSync: (p) => existing.has(p),
    realpathSync: (p) => realpaths[p] ?? p,
  });
  assert.equal(ok.absolutePath, `${root}\\Assets\\SafeLink\\new-file.cs`);
  assert.equal(ok.normalizedRelative, 'Assets/SafeLink/new-file.cs');
});

// ============================================================================
// W-02 [Linux Native Filesystem]: Real OS FS, Real Symlinks & Case-Sensitivity
// ============================================================================

test(
  'W-02 [Linux Native Filesystem]: enforces containment, real symlink escape blocking, nonexistent parent checks, and preserves Linux case-sensitivity',
  { skip: process.platform !== 'linux' },
  () => {
  const base = createTempDir('qpo-w02-linux-');
  const projectRoot = path.join(base, 'My Game プロジェクト');
  const outsideDir = path.join(base, 'OutsideSecrets');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');

  const escapeSymlink = path.join(projectRoot, 'Assets', 'escape-link');
  const insideSymlink = path.join(projectRoot, 'Assets', 'inside-link');
  fs.symlinkSync(outsideDir, escapeSymlink, 'dir');
  fs.symlinkSync(path.join(projectRoot, 'Assets', 'Scripts'), insideSymlink, 'dir');

  try {
    // 1. Normal relative path & nonexistent file with existing parent
    const normal = resolveWithinProject(projectRoot, 'Assets/Scripts/NewScript.cs', { platform: 'linux' });
    assert.equal(normal.absolutePath, path.join(projectRoot, 'Assets', 'Scripts', 'NewScript.cs'));
    assert.equal(normal.normalizedRelative, 'Assets/Scripts/NewScript.cs');

    // 2. Protected directories on Linux (.git and Library blocked; .gitignore and LibraryBackup allowed)
    assert.throws(() => resolveWithinProject(projectRoot, '.git/config', { platform: 'linux' }), PathBoundaryError);
    assert.throws(() => resolveWithinProject(projectRoot, 'Library/Asset.db', { platform: 'linux' }), PathBoundaryError);
    assert.equal(resolveWithinProject(projectRoot, '.gitignore', { platform: 'linux' }).normalizedRelative, '.gitignore');
    assert.equal(
      resolveWithinProject(projectRoot, 'LibraryBackup/Asset.db', { platform: 'linux' }).normalizedRelative,
      'LibraryBackup/Asset.db',
    );

    // 3. Linux case-sensitive behavior preserved (POSIX treats .GIT and library as distinct from .git and Library)
    assert.equal(isProtectedRelativePath('.GIT/config', 'linux'), null);
    assert.equal(isProtectedRelativePath('library/Asset.db', 'linux'), null);
    assert.equal(isProtectedRelativePath('.GIT/config', 'win32'), '.git/');
    assert.equal(isProtectedRelativePath('library/Asset.db', 'win32'), 'Library/');

    // 4. Real OS symlink escape blocked for both existing and nonexistent target files
    assert.throws(
      () => resolveWithinProject(projectRoot, 'Assets/escape-link/secret.txt', { platform: 'linux' }),
      /Symlink escape blocked/i,
    );
    assert.throws(
      () => resolveWithinProject(projectRoot, 'Assets/escape-link/nested/new.cs', { platform: 'linux' }),
      /Symlink escape blocked/i,
    );

    // 5. Real OS symlink staying strictly inside project root is allowed
    const safeLink = resolveWithinProject(projectRoot, 'Assets/inside-link/Player.cs', { platform: 'linux' });
    assert.equal(safeLink.normalizedRelative, 'Assets/inside-link/Player.cs');

    // 6. Traversal and absolute escapes blocked on Linux
    assert.throws(
      () => resolveWithinProject(projectRoot, '../OutsideSecrets/secret.txt', { platform: 'linux' }),
      PathBoundaryError,
    );
    assert.throws(
      () => resolveWithinProject(projectRoot, '/etc/passwd', { platform: 'linux' }),
      PathBoundaryError,
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
