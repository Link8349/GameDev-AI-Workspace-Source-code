import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ALLOWED_ROOT_FILES = [
  'README.md',
  'README_UPDATE_v1.2.0.md',
  'README_UPDATE_v1.1.0.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'package.json',
  'package-lock.json',
  'index.html',
  'metadata.json',
  'tsconfig.json',
  'tsconfig.electron.json',
  'vite.config.ts',
  'server.ts',
  '.env.example',
  '.gitignore',
  'build-windows-exe.bat',
  'publish-to-github.bat',
];

const ALLOWED_ROOT_DIRS = [
  'src',
  'electron',
  'backend',
  'integrations',
  'shared',
  'scripts',
  'tests',
  'docs',
  '.github',
];

const FORBIDDEN_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'dist-server',
  'release',
  'public',
  '.playwright-cli',
  '.aistudio',
  '.data',
  'saved-versions',
  '.env',
  '.env.local',
]);

// Precomputed IEEE 802.3 CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.zipPath, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data, { level: 6 });
    const checksum = crc32(entry.data);
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}

export function createWindowsPackageZipBuffer(rootDir = process.cwd()) {
  const entries = [];
  const rootPrefix = 'GameDev-AI-Workspace';

  const addFile = (absPath, relPosix) => {
    const stat = fs.lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    entries.push({
      zipPath: `${rootPrefix}/${relPosix}`,
      data: fs.readFileSync(absPath),
      mtime: stat.mtime,
    });
  };

  for (const relFile of ALLOWED_ROOT_FILES) {
    const absPath = path.join(rootDir, relFile);
    if (fs.existsSync(absPath)) {
      addFile(absPath, relFile);
    }
  }

  const walkDir = (absDir, relDirPosix) => {
    const dirEntries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const dirent of dirEntries) {
      if (FORBIDDEN_SEGMENTS.has(dirent.name)) continue;
      if (dirent.name.endsWith('.sqlite') || dirent.name.endsWith('.db') || dirent.name.endsWith('.zip')) continue;
      if (dirent.isSymbolicLink()) continue;

      const absChild = path.join(absDir, dirent.name);
      const relChildPosix = `${relDirPosix}/${dirent.name}`;
      if (dirent.isDirectory()) {
        walkDir(absChild, relChildPosix);
      } else if (dirent.isFile()) {
        addFile(absChild, relChildPosix);
      }
    }
  };

  for (const relDir of ALLOWED_ROOT_DIRS) {
    const absDir = path.join(rootDir, relDir);
    if (fs.existsSync(absDir) && fs.lstatSync(absDir).isDirectory()) {
      walkDir(absDir, relDir);
    }
  }

  return {
    buffer: buildZipArchive(entries),
    fileCount: entries.length,
  };
}

// When invoked directly via `node scripts/build-windows-zip.mjs`, write static asset to public/downloads/
const currentFile = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  path.basename(process.argv[1]) === 'build-windows-zip.mjs' &&
  path.resolve(process.argv[1]) === path.resolve(currentFile)
) {
  const rootDir = path.resolve(path.dirname(currentFile), '..');
  const outDir = path.join(rootDir, 'public', 'downloads');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'GameDev-AI-Workspace-Windows11.zip');
  const { buffer, fileCount } = createWindowsPackageZipBuffer(rootDir);
  fs.writeFileSync(outPath, buffer);
  console.log(`Built ${outPath} (${buffer.length} bytes, ${fileCount} files).`);
}
