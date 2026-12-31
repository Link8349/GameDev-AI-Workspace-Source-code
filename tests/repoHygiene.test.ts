import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT_DIR = process.cwd();

function collectFilesRecursively(dir: string, results: string[] = []): string[] {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(fullPath, results);
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Repository Hygiene & Ignore Rules (Pass 4 — Finding 7)', () => {
  it('1. .gitignore excludes saved-versions/, *.sqlite*, .data/, and .env* while preserving .env.example', () => {
    const gitignorePath = path.join(ROOT_DIR, '.gitignore');
    assert.equal(fs.existsSync(gitignorePath), true, '.gitignore must exist');

    const lines = fs
      .readFileSync(gitignorePath, 'utf-8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    assert.equal(lines.includes('saved-versions/'), true, '.gitignore must ignore saved-versions/');
    assert.equal(lines.includes('*.sqlite*'), true, '.gitignore must ignore *.sqlite*');
    assert.equal(lines.includes('.data/'), true, '.gitignore must ignore .data/');
    assert.equal(lines.includes('.env*'), true, '.gitignore must ignore .env*');
    assert.equal(lines.includes('!.env.example'), true, '.gitignore must allow .env.example');
  });

  it('2. No SQLite database or WAL/SHM files exist inside tracked source or documentation directories', () => {
    const checkedDirs = ['src', 'backend', 'electron', 'shared', 'docs', 'scripts', 'tests'];
    const sqliteFiles: string[] = [];

    for (const relDir of checkedDirs) {
      const files = collectFilesRecursively(path.join(ROOT_DIR, relDir));
      for (const filePath of files) {
        const base = path.basename(filePath).toLowerCase();
        if (base.includes('.sqlite')) {
          sqliteFiles.push(path.relative(ROOT_DIR, filePath));
        }
      }
    }

    assert.deepEqual(
      sqliteFiles,
      [],
      `Unexpected SQLite files found in source directories: ${sqliteFiles.join(', ')}`,
    );
  });

  it('3. Windows ZIP packaging script excludes saved-versions and .sqlite files', () => {
    const zipScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'build-windows-zip.mjs'), 'utf-8');
    assert.match(zipScript, /'saved-versions'/);
    assert.match(zipScript, /\.sqlite/);
  });
});
