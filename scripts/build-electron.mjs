import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist-electron');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'main'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'preload'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'migrations'), { recursive: true });

// Bundle Electron Main Process into CommonJS .cjs (safe with root "type": "module")
await build({
  entryPoints: [path.join(rootDir, 'electron/main/index.ts')],
  outfile: path.join(outDir, 'main/index.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'node:sqlite'],
});

// Bundle Sandboxed Preload Script into CommonJS .cjs
await build({
  entryPoints: [path.join(rootDir, 'electron/preload/index.ts')],
  outfile: path.join(outDir, 'preload/index.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron'],
});

// Copy SQLite migrations alongside bundled main process so packaged .exe resolves them inside asar
const srcMigrations = path.join(rootDir, 'backend/database/migrations');
const dstMigrations = path.join(outDir, 'migrations');
if (fs.existsSync(srcMigrations)) {
  for (const file of fs.readdirSync(srcMigrations)) {
    if (file.endsWith('.sql')) {
      fs.copyFileSync(path.join(srcMigrations, file), path.join(dstMigrations, file));
    }
  }
}

console.log('Built Electron main, preload (.cjs), and SQLite migrations into dist-electron/.');
