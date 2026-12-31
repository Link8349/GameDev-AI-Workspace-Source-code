import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const bundledServer = path.join(rootDir, 'dist-server', 'server.mjs');

if (fs.existsSync(bundledServer)) {
  const mod = await import(pathToFileURL(bundledServer).href);
  if (typeof mod.startServer !== 'function') {
    throw new Error(`Bundled server at ${bundledServer} does not export startServer().`);
  }
  await mod.startServer();
} else {
  const tsxBin = path.join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
  );
  const child = spawn(tsxBin, [path.join(rootDir, 'server.ts')], {
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  child.on('error', (err) => {
    console.error('Failed to launch server via tsx:', err);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}
