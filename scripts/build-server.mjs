import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const outDir = path.join(rootDir, 'dist-server');
const outFile = path.join(outDir, 'server.mjs');

fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(rootDir, 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  outfile: outFile,
  sourcemap: false,
  logLevel: 'info',
});

console.log(`Built production server bundle at ${outFile}`);
