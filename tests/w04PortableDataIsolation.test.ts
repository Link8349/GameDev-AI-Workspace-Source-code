import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ANIMATION_ARTIFACTS_SUBDIR,
  BACKUPS_SUBDIR,
  DEV_DATA_DIR_NAME,
  LOGS_SUBDIR,
  NSIS_PRODUCT_DIR_NAME,
  PORTABLE_DATA_SUBDIR,
  SQLITE_DB_FILENAME,
  VIRTUAL_UNITY_PROJECTS_SUBDIR,
  isUncNetworkPath,
  resolveAppDataPaths,
  resolveAppDistribution,
  validatePortableDataRoot,
  type PortableDataRootFsOps,
} from '../backend/utils/appDataPaths.ts';

const WIN_APPDATA = 'C:\\Users\\Alice\\AppData\\Roaming';
const WIN_TEMP = 'C:\\Users\\Alice\\AppData\\Local\\Temp';
const WIN_NSIS_EXEC = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\GameDev AI Workspace\\GameDev AI Workspace.exe';
const WIN_DEV_EXEC = 'C:\\dev\\gamedev-ai-workspace\\node_modules\\electron\\dist\\electron.exe';

function makeErrno(code: string, message = `Mock error ${code}`): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function makeTempWorkspace(prefix = 'qpo-w04a-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockFsOps(overrides: Partial<PortableDataRootFsOps> = {}): {
  fsOps: PortableDataRootFsOps;
  calls: string[];
} {
  const calls: string[] = [];
  let dirExists = false;
  let nextFd = 42;
  const fsOps: PortableDataRootFsOps = {
    statSync: (p) => {
      calls.push(`stat:${p}`);
      if (!dirExists) {
        throw makeErrno('ENOENT');
      }
      return { isDirectory: () => true };
    },
    mkdirSync: (p, options) => {
      calls.push(`mkdir:${p}:recursive=${options.recursive}`);
      dirExists = true;
    },
    openSync: (p, flags, mode) => {
      calls.push(`open:${p}:flags=${flags}:mode=${mode ?? ''}`);
      return nextFd++;
    },
    writeSync: (fd, buffer) => {
      calls.push(`write:${fd}:bytes=${buffer.length}`);
      return buffer.length;
    },
    fsyncSync: (fd) => {
      calls.push(`fsync:${fd}`);
    },
    closeSync: (fd) => {
      calls.push(`close:${fd}`);
    },
    unlinkSync: (p) => {
      calls.push(`unlink:${p}`);
    },
    ...overrides,
  };
  return { fsOps, calls };
}

describe('W-04A — 9.1 Distribution Detection', () => {
  it('1. classifies unpackaged development with no env vars into gamedev-ai-workspace-dev', () => {
    const res = resolveAppDistribution({
      isPackaged: false,
      platform: 'win32',
      env: {},
      appDataDir: WIN_APPDATA,
      execPath: WIN_DEV_EXEC,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'development');
      assert.equal(res.signal, 'unpackaged-dev');
      assert.equal(res.executableDir, null);
      assert.equal(res.dataRoot, `${WIN_APPDATA}\\${DEV_DATA_DIR_NAME}`);
    }
  });

  it('2. ignores stray Portable env vars when unpackaged (development mode always wins)', () => {
    const res = resolveAppDistribution({
      isPackaged: false,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'D:\\Portable\\GameDev',
        PORTABLE_EXECUTABLE_FILE: 'D:\\Portable\\GameDev\\GameDev AI Workspace.exe',
        PORTABLE_EXECUTABLE_APP_FILENAME: 'GameDev AI Workspace.exe',
      },
      appDataDir: WIN_APPDATA,
      execPath: WIN_DEV_EXEC,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'development');
      assert.equal(res.signal, 'unpackaged-dev');
      assert.equal(res.executableDir, null);
      assert.equal(res.dataRoot, `${WIN_APPDATA}\\${DEV_DATA_DIR_NAME}`);
    }
  });

  it('3. classifies packaged Portable with both valid PORTABLE_EXECUTABLE_DIR and PORTABLE_EXECUTABLE_FILE', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'D:\\Tools\\GameDevPortable',
        PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\GameDevPortable\\GameDev AI Workspace-1.0.0-portable.exe',
        PORTABLE_EXECUTABLE_APP_FILENAME: 'GameDev AI Workspace-1.0.0-portable.exe',
      },
      appDataDir: WIN_APPDATA,
      execPath: `${WIN_TEMP}\\2aB3c4D5\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.signal, 'portable-env-both');
      assert.equal(res.executableDir, 'D:\\Tools\\GameDevPortable');
      assert.equal(res.dataRoot, `D:\\Tools\\GameDevPortable\\${PORTABLE_DATA_SUBDIR}`);
    }
  });

  it('4. classifies packaged Portable with only PORTABLE_EXECUTABLE_DIR', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'E:\\USB\\GameDev\\',
      },
      appDataDir: WIN_APPDATA,
      execPath: `${WIN_TEMP}\\9988\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.signal, 'portable-env-dir');
      assert.equal(res.executableDir, 'E:\\USB\\GameDev');
      assert.equal(res.dataRoot, `E:\\USB\\GameDev\\${PORTABLE_DATA_SUBDIR}`);
    }
  });

  it('5. classifies packaged Portable with only PORTABLE_EXECUTABLE_FILE using its parent dir', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_FILE: 'F:\\Apps\\Workspace\\GameDev-Portable.exe',
      },
      appDataDir: WIN_APPDATA,
      execPath: `${WIN_TEMP}\\77aa\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.signal, 'portable-env-file');
      assert.equal(res.executableDir, 'F:\\Apps\\Workspace');
      assert.equal(res.dataRoot, `F:\\Apps\\Workspace\\${PORTABLE_DATA_SUBDIR}`);
    }
  });

  it('6. classifies packaged NSIS installation with no Portable vars into APPDATA\\GameDev AI Workspace', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { APPDATA: WIN_APPDATA },
      execPath: WIN_NSIS_EXEC,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'nsis-installed');
      assert.equal(res.signal, 'packaged-nsis');
      assert.equal(res.executableDir, null);
      assert.equal(res.dataRoot, `${WIN_APPDATA}\\${NSIS_PRODUCT_DIR_NAME}`);
    }
  });

  it('7. fails closed with CONFLICTING_PORTABLE_ENV when dir and file disagree', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'D:\\Tools\\AppA',
        PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\AppB\\GameDev.exe',
      },
      appDataDir: WIN_APPDATA,
      execPath: `${WIN_TEMP}\\extracted\\GameDev.exe`,
      tempDir: WIN_TEMP,
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.mode, 'error');
      assert.equal(res.code, 'CONFLICTING_PORTABLE_ENV');
    }
  });

  it('8. fails closed with INVALID_PORTABLE_EXECUTABLE_DIR on relative Portable dir paths', () => {
    for (const badDir of ['.\\app', 'tools\\app', 'C:relative\\dir', '..\\portable']) {
      const res = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        env: { PORTABLE_EXECUTABLE_DIR: badDir },
        appDataDir: WIN_APPDATA,
      });

      assert.equal(res.ok, false, `Expected failure for "${badDir}"`);
      if (!res.ok) {
        assert.equal(res.mode, 'error');
        assert.equal(res.code, 'INVALID_PORTABLE_EXECUTABLE_DIR');
      }
    }
  });

  it('9. fails closed with INVALID_PORTABLE_EXECUTABLE_FILE on relative or directory-like Portable file paths', () => {
    for (const badFile of ['.\\app.exe', 'GameDev.exe', 'D:relative.exe', 'D:\\Tools\\App\\', 'D:\\']) {
      const res = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        env: { PORTABLE_EXECUTABLE_FILE: badFile },
        appDataDir: WIN_APPDATA,
      });

      assert.equal(res.ok, false, `Expected failure for "${badFile}"`);
      if (!res.ok) {
        assert.equal(res.mode, 'error');
        assert.equal(res.code, 'INVALID_PORTABLE_EXECUTABLE_FILE');
      }
    }
  });

  it('10. handles empty strings vs whitespace-only and incomplete Portable signals safely', () => {
    // Whitespace-only DIR fails closed
    const wsDir = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: '   \t  ' },
      appDataDir: WIN_APPDATA,
      execPath: WIN_NSIS_EXEC,
    });
    assert.equal(wsDir.ok, false);
    if (!wsDir.ok) assert.equal(wsDir.code, 'INVALID_PORTABLE_EXECUTABLE_DIR');

    // Whitespace-only FILE fails closed
    const wsFile = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_FILE: '   ' },
      appDataDir: WIN_APPDATA,
      execPath: WIN_NSIS_EXEC,
    });
    assert.equal(wsFile.ok, false);
    if (!wsFile.ok) assert.equal(wsFile.code, 'INVALID_PORTABLE_EXECUTABLE_FILE');

    // Incomplete APP_FILENAME without DIR or FILE fails closed
    const incomplete = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_APP_FILENAME: 'GameDev.exe' },
      appDataDir: WIN_APPDATA,
      execPath: WIN_NSIS_EXEC,
    });
    assert.equal(incomplete.ok, false);
    if (!incomplete.ok) assert.equal(incomplete.code, 'INVALID_PORTABLE_EXECUTABLE_DIR');

    // Empty DIR with valid FILE resolves via portable-env-file
    const emptyDirValidFile = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: '',
        PORTABLE_EXECUTABLE_FILE: 'D:\\Portable\\GameDev.exe',
      },
      appDataDir: WIN_APPDATA,
    });
    assert.equal(emptyDirValidFile.ok, true);
    if (emptyDirValidFile.ok) {
      assert.equal(emptyDirValidFile.mode, 'portable');
      assert.equal(emptyDirValidFile.signal, 'portable-env-file');
      assert.equal(emptyDirValidFile.dataRoot, 'D:\\Portable\\data');
    }

    // Both empty strings + installed execPath -> NSIS
    const bothEmptyNsis = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: '',
        PORTABLE_EXECUTABLE_FILE: '',
      },
      appDataDir: WIN_APPDATA,
      execPath: WIN_NSIS_EXEC,
      tempDir: WIN_TEMP,
    });
    assert.equal(bothEmptyNsis.ok, true);
    if (bothEmptyNsis.ok) {
      assert.equal(bothEmptyNsis.mode, 'nsis-installed');
    }

    // Both empty strings + temp extraction execPath -> AMBIGUOUS_TEMP_EXTRACTION
    const bothEmptyTemp = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: '',
        PORTABLE_EXECUTABLE_FILE: '',
      },
      appDataDir: WIN_APPDATA,
      execPath: `${WIN_TEMP}\\2x9y\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });
    assert.equal(bothEmptyTemp.ok, false);
    if (!bothEmptyTemp.ok) {
      assert.equal(bothEmptyTemp.code, 'AMBIGUOUS_TEMP_EXTRACTION');
    }
  });

  it('11. fails closed with AMBIGUOUS_TEMP_EXTRACTION for temp execPath without Portable env and avoids false prefix matches', () => {
    // Explicit custom tempDir
    const customTemp = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {},
      appDataDir: WIN_APPDATA,
      tempDir: 'D:\\Temp',
      execPath: 'D:\\Temp\\2abc123\\GameDev AI Workspace.exe',
    });
    assert.equal(customTemp.ok, false);
    if (!customTemp.ok) assert.equal(customTemp.code, 'AMBIGUOUS_TEMP_EXTRACTION');

    // Standard \AppData\Local\Temp\ detection even if tempDir omitted
    const defaultLocalTemp = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {},
      appDataDir: WIN_APPDATA,
      execPath: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\3f8e9a\\GameDev AI Workspace.exe',
    });
    assert.equal(defaultLocalTemp.ok, false);
    if (!defaultLocalTemp.ok) assert.equal(defaultLocalTemp.code, 'AMBIGUOUS_TEMP_EXTRACTION');

    // Segment-boundary guard: D:\Temp2\... must NOT be treated as inside D:\Temp
    const siblingDir = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {},
      appDataDir: WIN_APPDATA,
      tempDir: 'D:\\Temp',
      execPath: 'D:\\Temp2\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    });
    assert.equal(siblingDir.ok, true);
    if (siblingDir.ok) {
      assert.equal(siblingDir.mode, 'nsis-installed');
    }
  });

  it('12. matches Windows path casing differences cleanly between DIR and FILE', () => {
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'd:\\Tools\\GameDevApp',
        PORTABLE_EXECUTABLE_FILE: 'D:\\TOOLS\\GAMEDEVAPP\\GameDev.exe',
      },
      appDataDir: WIN_APPDATA,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.signal, 'portable-env-both');
      assert.equal(res.dataRoot, 'd:\\Tools\\GameDevApp\\data');
    }
  });

  it('13. supports Windows paths with spaces and Unicode characters', () => {
    const unicodeDir = 'E:\\My Tools\\ゲーム開発\\Portable App (v1)';
    const res = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: unicodeDir,
        PORTABLE_EXECUTABLE_FILE: `${unicodeDir}\\GameDev AI Workspace.exe`,
      },
      appDataDir: WIN_APPDATA,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.executableDir, unicodeDir);
      assert.equal(res.dataRoot, `${unicodeDir}\\data`);
    }
  });

  it('14. supports drive-letter root and nested drive paths (D:\\, E:\\Tools, F:\\USB\\App)', () => {
    const driveRoot = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'D:\\',
        PORTABLE_EXECUTABLE_FILE: 'D:\\GameDev-Portable.exe',
      },
      appDataDir: WIN_APPDATA,
    });
    assert.equal(driveRoot.ok, true);
    if (driveRoot.ok) {
      assert.equal(driveRoot.mode, 'portable');
      assert.equal(driveRoot.executableDir, 'D:\\');
      assert.equal(driveRoot.dataRoot, 'D:\\data');
    }

    const usbNested = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'F:\\USB\\App' },
      appDataDir: WIN_APPDATA,
    });
    assert.equal(usbNested.ok, true);
    if (usbNested.ok) {
      assert.equal(usbNested.dataRoot, 'F:\\USB\\App\\data');
    }
  });

  it('15. blocks UNC network share paths with PORTABLE_NETWORK_SHARE_UNSUPPORTED', () => {
    const uncCandidates = [
      '\\\\server\\share\\GameDev',
      '//server/share/Tools/App',
      '\\\\?\\UNC\\server\\share\\App',
      '\\\\.\\UNC\\server\\share\\App',
      '\\\\fileserver01\\team',
    ];

    for (const unc of uncCandidates) {
      assert.equal(isUncNetworkPath(unc), true, `Expected isUncNetworkPath("${unc}") === true`);

      const dirRes = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        env: { PORTABLE_EXECUTABLE_DIR: unc },
        appDataDir: WIN_APPDATA,
      });
      assert.equal(dirRes.ok, false);
      if (!dirRes.ok) {
        assert.equal(dirRes.code, 'PORTABLE_NETWORK_SHARE_UNSUPPORTED');
      }

      const fileRes = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        env: { PORTABLE_EXECUTABLE_FILE: `${unc}\\GameDev.exe` },
        appDataDir: WIN_APPDATA,
      });
      assert.equal(fileRes.ok, false);
      if (!fileRes.ok) {
        assert.equal(fileRes.code, 'PORTABLE_NETWORK_SHARE_UNSUPPORTED');
      }
    }

    assert.equal(isUncNetworkPath('D:\\Tools\\GameDev'), false);
    assert.equal(isUncNetworkPath(''), false);
  });

  it('16. fails closed on malformed path characters and unavailable/invalid APPDATA', () => {
    for (const bad of ['D:\\Tools\\Bad\0Null', 'D:\\Tools\\Line\nBreak', 'D:\\Tools\\Star*Dir', 'D:\\Tools\\Pipe|Dir', 'D:\\Tools\\Quest?Mark', 'D:\\Tools\\Angle<Dir>']) {
      const res = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        env: { PORTABLE_EXECUTABLE_DIR: bad },
        appDataDir: WIN_APPDATA,
      });
      assert.equal(res.ok, false, `Expected failure for malformed path`);
      if (!res.ok) {
        assert.equal(res.code, 'INVALID_PORTABLE_EXECUTABLE_DIR');
      }
    }

    // Missing APPDATA in NSIS mode
    const missingNsis = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: {},
      execPath: WIN_NSIS_EXEC,
    });
    assert.equal(missingNsis.ok, false);
    if (!missingNsis.ok) assert.equal(missingNsis.code, 'APPDATA_UNAVAILABLE');

    // Relative APPDATA in Development mode
    const relDev = resolveAppDistribution({
      isPackaged: false,
      platform: 'win32',
      env: { APPDATA: 'relative\\appdata' },
    });
    assert.equal(relDev.ok, false);
    if (!relDev.ok) assert.equal(relDev.code, 'APPDATA_UNAVAILABLE');

    // UNC APPDATA in NSIS mode
    const uncAppData = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      env: { APPDATA: '\\\\server\\profiles\\Alice\\AppData\\Roaming' },
      execPath: WIN_NSIS_EXEC,
    });
    assert.equal(uncAppData.ok, false);
    if (!uncAppData.ok) assert.equal(uncAppData.code, 'APPDATA_UNAVAILABLE');
  });
});

describe('W-04A — 9.2 Path Isolation & Derived Subpaths', () => {
  it('isolates Dev, NSIS, Portable A, and Portable B into distinct data roots', () => {
    const dev = resolveAppDistribution({
      isPackaged: false,
      platform: 'win32',
      appDataDir: WIN_APPDATA,
      execPath: WIN_DEV_EXEC,
    });
    const nsis = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      appDataDir: WIN_APPDATA,
      execPath: WIN_NSIS_EXEC,
    });
    const portableA = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      appDataDir: WIN_APPDATA,
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\PortableA' },
      execPath: `${WIN_TEMP}\\extract1\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });
    const portableB = resolveAppDistribution({
      isPackaged: true,
      platform: 'win32',
      appDataDir: WIN_APPDATA,
      env: { PORTABLE_EXECUTABLE_DIR: 'E:\\USB\\PortableB' },
      execPath: `${WIN_TEMP}\\extract2\\GameDev AI Workspace.exe`,
      tempDir: WIN_TEMP,
    });

    assert.equal(dev.ok && nsis.ok && portableA.ok && portableB.ok, true);
    if (dev.ok && nsis.ok && portableA.ok && portableB.ok) {
      const roots = [dev.dataRoot, nsis.dataRoot, portableA.dataRoot, portableB.dataRoot];
      assert.equal(new Set(roots.map((r) => r.toLowerCase())).size, 4);
      assert.equal(dev.dataRoot, `${WIN_APPDATA}\\gamedev-ai-workspace-dev`);
      assert.equal(nsis.dataRoot, `${WIN_APPDATA}\\GameDev AI Workspace`);
      assert.equal(portableA.dataRoot, 'D:\\PortableA\\data');
      assert.equal(portableB.dataRoot, 'E:\\USB\\PortableB\\data');
    }
  });

  it('never derives Portable data root from process.cwd() or extracted temp execPath', () => {
    const originalCwd = process.cwd();
    const tmpDir = makeTempWorkspace('qpo-w04a-cwd-');
    try {
      const resBefore = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        appDataDir: WIN_APPDATA,
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\MyPortable' },
        execPath: `${WIN_TEMP}\\2deadbeef\\GameDev AI Workspace.exe`,
        tempDir: WIN_TEMP,
      });

      process.chdir(tmpDir);

      const resAfter = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        appDataDir: WIN_APPDATA,
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\MyPortable' },
        execPath: `${WIN_TEMP}\\2deadbeef\\GameDev AI Workspace.exe`,
        tempDir: WIN_TEMP,
      });

      assert.deepEqual(resAfter, resBefore);
      assert.equal(resAfter.ok, true);
      if (resAfter.ok) {
        assert.equal(resAfter.dataRoot, 'D:\\MyPortable\\data');
        assert.equal(resAfter.dataRoot.toLowerCase().includes('temp'), false);
        assert.equal(resAfter.dataRoot.includes(tmpDir), false);
      }
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolveAppDataPaths builds all expected subpaths under dataRoot without touching disk', () => {
    const res = resolveAppDataPaths({
      isPackaged: true,
      platform: 'win32',
      appDataDir: WIN_APPDATA,
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Studio\\Portable' },
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mode, 'portable');
      assert.equal(res.dataRoot, 'D:\\Studio\\Portable\\data');
      assert.equal(res.databasePath, `D:\\Studio\\Portable\\data\\${SQLITE_DB_FILENAME}`);
      assert.equal(res.animationArtifactsDir, `D:\\Studio\\Portable\\data\\${ANIMATION_ARTIFACTS_SUBDIR}`);
      assert.equal(res.virtualUnityProjectsDir, `D:\\Studio\\Portable\\data\\${VIRTUAL_UNITY_PROJECTS_SUBDIR}`);
      assert.equal(res.backupsDir, `D:\\Studio\\Portable\\data\\${BACKUPS_SUBDIR}`);
      assert.equal(res.logsDir, `D:\\Studio\\Portable\\data\\${LOGS_SUBDIR}`);
    }
  });
});

describe('W-04A — 9.3 Filesystem Validation (Real Isolated Temp Dirs & Injected OS Errors)', () => {
  it('creates missing Portable data directory, verifies write probe, and removes probe cleanly', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-create-');
    const dataRoot = path.join(sandbox, 'portable-app', 'data');
    try {
      assert.equal(fs.existsSync(dataRoot), false);
      const res = validatePortableDataRoot({ dataRoot });

      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.createdDirectory, true);
        assert.equal(res.verifiedWritable, true);
        assert.equal(res.dataRoot, path.resolve(dataRoot));
        assert.match(res.probeFileName, /^\.gamedev-write-probe-/);
      }
      assert.equal(fs.existsSync(dataRoot), true);
      assert.equal(fs.statSync(dataRoot).isDirectory(), true);
      assert.deepEqual(fs.readdirSync(dataRoot), []);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('validates an existing writable Portable data directory with createdDirectory: false', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-existing-');
    const dataRoot = path.join(sandbox, 'data');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'existing.txt'), 'keep-me', 'utf8');
    try {
      const res = validatePortableDataRoot({ dataRoot });

      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.createdDirectory, false);
        assert.equal(res.verifiedWritable, true);
      }
      assert.deepEqual(fs.readdirSync(dataRoot), ['existing.txt']);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('rejects when target dataRoot is an existing regular file (ENOTDIR)', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-file-');
    const filePath = path.join(sandbox, 'data');
    fs.writeFileSync(filePath, 'not-a-directory', 'utf8');
    try {
      const res = validatePortableDataRoot({ dataRoot: filePath });

      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'PORTABLE_DATA_ROOT_INVALID');
        assert.equal(res.osCode, 'ENOTDIR');
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('rejects when a parent component of dataRoot is a regular file (ENOTDIR)', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-parentfile-');
    const blockerFile = path.join(sandbox, 'blocker');
    fs.writeFileSync(blockerFile, 'file', 'utf8');
    const nestedDataRoot = path.join(blockerFile, 'data');
    try {
      const res = validatePortableDataRoot({ dataRoot: nestedDataRoot });

      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'PORTABLE_DATA_ROOT_INVALID');
        assert.equal(res.osCode, 'ENOTDIR');
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('rejects missing directory when createIfMissing is false', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-nocreate-');
    const missingRoot = path.join(sandbox, 'missing-data');
    try {
      const res = validatePortableDataRoot({ dataRoot: missingRoot, createIfMissing: false });

      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'PORTABLE_DATA_ROOT_UNWRITABLE');
        assert.equal(res.osCode, 'ENOENT');
      }
      assert.equal(fs.existsSync(missingRoot), false);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('handles real read-only directory on Linux when non-root and verifies read-only error via injected fsOps', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-ro-');
    const roDir = path.join(sandbox, 'readonly-data');
    fs.mkdirSync(roDir, { recursive: true });
    const isNonRootLinux =
      process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() !== 0;
    try {
      if (isNonRootLinux) {
        fs.chmodSync(roDir, 0o555);
        const res = validatePortableDataRoot({ dataRoot: roDir });
        assert.equal(res.ok, false);
        if (!res.ok) {
          assert.equal(res.code, 'PORTABLE_DATA_ROOT_UNWRITABLE');
          assert.ok(res.osCode === 'EACCES' || res.osCode === 'EPERM');
        }
      }

      // Deterministic read-only check independent of host OS and root UID
      const { fsOps } = createMockFsOps({
        statSync: () => ({ isDirectory: () => true }),
        openSync: () => {
          throw makeErrno('EACCES', 'Permission denied');
        },
      });
      const mockRes = validatePortableDataRoot({
        dataRoot: 'C:\\Program Files\\GameDev\\data',
        platform: 'win32',
        fsOps,
      });
      assert.equal(mockRes.ok, false);
      if (!mockRes.ok) {
        assert.equal(mockRes.code, 'PORTABLE_DATA_ROOT_UNWRITABLE');
        assert.equal(mockRes.osCode, 'EACCES');
      }
    } finally {
      if (isNonRootLinux) {
        fs.chmodSync(roDir, 0o755);
      }
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('rejects UNC paths in validatePortableDataRoot before making any filesystem call', () => {
    const { fsOps, calls } = createMockFsOps();
    const res = validatePortableDataRoot({
      dataRoot: '\\\\server\\share\\GameDev\\data',
      platform: 'win32',
      fsOps,
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'PORTABLE_NETWORK_SHARE_UNSUPPORTED');
    }
    assert.equal(calls.length, 0);
  });

  it('rejects relative, empty, and control-char paths with PORTABLE_DATA_ROOT_INVALID and zero FS calls', () => {
    for (const bad of ['', '   ', './data', 'relative/data', '/tmp/bad\0path']) {
      const { fsOps, calls } = createMockFsOps();
      const res = validatePortableDataRoot({ dataRoot: bad, fsOps });
      assert.equal(res.ok, false, `Expected failure for "${bad}"`);
      if (!res.ok) {
        assert.equal(res.code, 'PORTABLE_DATA_ROOT_INVALID');
      }
      assert.equal(calls.length, 0);
    }
  });

  it('reports cleanupFailed: true and fails closed when temporary probe removal fails', () => {
    const { fsOps } = createMockFsOps({
      statSync: () => ({ isDirectory: () => true }),
      unlinkSync: () => {
        throw makeErrno('EPERM', 'Antivirus lock prevented unlink');
      },
    });

    const res = validatePortableDataRoot({
      dataRoot: 'D:\\Portable\\data',
      platform: 'win32',
      fsOps,
      randomId: () => 'fixedtoken',
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'PORTABLE_DATA_ROOT_UNWRITABLE');
      assert.equal(res.osCode, 'EPERM');
      assert.equal(res.cleanupFailed, true);
    }
  });

  it('supports concurrent validations on the same directory with unique probe files and zero leftovers', async () => {
    const sandbox = makeTempWorkspace('qpo-w04a-concurrent-');
    const dataRoot = path.join(sandbox, 'data');
    fs.mkdirSync(dataRoot, { recursive: true });
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, () => Promise.resolve().then(() => validatePortableDataRoot({ dataRoot }))),
      );
      const probeNames = new Set<string>();
      for (const r of results) {
        assert.equal(r.ok, true);
        if (r.ok) {
          probeNames.add(r.probeFileName);
        }
      }
      assert.equal(probeNames.size, 8);
      assert.deepEqual(fs.readdirSync(dataRoot), []);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('returns structured non-throwing results preserving osCode for EACCES, EPERM, EROFS, ENOTDIR, ENOSPC, and EIO', () => {
    // Directory creation errors
    for (const [osCode, expectedCode] of [
      ['EACCES', 'PORTABLE_DATA_ROOT_UNWRITABLE'],
      ['EPERM', 'PORTABLE_DATA_ROOT_UNWRITABLE'],
      ['EROFS', 'PORTABLE_DATA_ROOT_UNWRITABLE'],
      ['ENOTDIR', 'PORTABLE_DATA_ROOT_INVALID'],
      ['ENOSPC', 'PORTABLE_DATA_ROOT_UNWRITABLE'],
      ['EIO', 'PORTABLE_DATA_ROOT_UNWRITABLE'],
    ] as const) {
      const { fsOps } = createMockFsOps({
        statSync: () => {
          throw makeErrno('ENOENT');
        },
        mkdirSync: () => {
          throw makeErrno(osCode);
        },
      });
      const res = validatePortableDataRoot({
        dataRoot: 'D:\\Portable\\data',
        platform: 'win32',
        fsOps,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, expectedCode);
        assert.equal(res.osCode, osCode);
      }
    }

    // Write-stage ENOSPC / EIO closes handle and attempts probe cleanup
    for (const osCode of ['ENOSPC', 'EIO'] as const) {
      const { fsOps, calls } = createMockFsOps({
        statSync: () => ({ isDirectory: () => true }),
        writeSync: () => {
          throw makeErrno(osCode);
        },
      });
      const res = validatePortableDataRoot({
        dataRoot: 'D:\\Portable\\data',
        platform: 'win32',
        fsOps,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'PORTABLE_DATA_ROOT_UNWRITABLE');
        assert.equal(res.osCode, osCode);
      }
      assert.ok(calls.some((c) => c.startsWith('close:')), 'Must close fd before unlinking');
      assert.ok(calls.some((c) => c.startsWith('unlink:')), 'Must attempt probe cleanup after write failure');
    }

    // Ensures closeSync runs BEFORE unlinkSync on happy path (critical for Windows file-lock semantics)
    const { fsOps: happyOps, calls: happyCalls } = createMockFsOps();
    const happyRes = validatePortableDataRoot({
      dataRoot: 'D:\\Portable\\data',
      platform: 'win32',
      fsOps: happyOps,
    });
    assert.equal(happyRes.ok, true);
    const closeIdx = happyCalls.findIndex((c) => c.startsWith('close:'));
    const unlinkIdx = happyCalls.findIndex((c) => c.startsWith('unlink:'));
    assert.ok(closeIdx > -1 && unlinkIdx > closeIdx, 'closeSync must occur strictly before unlinkSync');
  });
});

describe('W-04A — 9.4 Error Semantics, Pure Side-Effect Freedom & Module Isolation', () => {
  it('resolveAppDistribution and resolveAppDataPaths never create directories or touch disk', () => {
    const sandbox = makeTempWorkspace('qpo-w04a-pure-');
    const nonExistentDir = path.join(sandbox, 'never-created');
    try {
      const dist = resolveAppDistribution({
        isPackaged: false,
        platform: process.platform,
        appDataDir: nonExistentDir,
      });
      const paths = resolveAppDataPaths({
        isPackaged: false,
        platform: process.platform,
        appDataDir: nonExistentDir,
      });

      assert.equal(dist.ok, true);
      assert.equal(paths.ok, true);
      assert.equal(fs.existsSync(nonExistentDir), false);
      assert.deepEqual(fs.readdirSync(sandbox), []);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('invalid or UNC Portable signals never silently fall back to nsis-installed or APPDATA', () => {
    const failureInputs = [
      { PORTABLE_EXECUTABLE_DIR: '\\\\nas\\share\\GameDev' },
      { PORTABLE_EXECUTABLE_DIR: '.\\relative' },
      { PORTABLE_EXECUTABLE_DIR: '   ' },
      { PORTABLE_EXECUTABLE_FILE: 'D:\\Folder\\' },
      {
        PORTABLE_EXECUTABLE_DIR: 'D:\\FolderA',
        PORTABLE_EXECUTABLE_FILE: 'D:\\FolderB\\GameDev.exe',
      },
      { PORTABLE_EXECUTABLE_APP_FILENAME: 'GameDev.exe' },
    ];

    for (const env of failureInputs) {
      const res = resolveAppDistribution({
        isPackaged: true,
        platform: 'win32',
        appDataDir: WIN_APPDATA,
        env,
        execPath: WIN_NSIS_EXEC,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.mode, 'error');
        assert.notEqual((res as unknown as { mode: string }).mode, 'nsis-installed');
      }
    }
  });

  it('appDataPaths.ts has zero Electron imports and zero process.cwd() usage', () => {
    const source = fs.readFileSync(path.resolve('backend/utils/appDataPaths.ts'), 'utf8');
    assert.equal(/\bfrom\s+['"]electron['"]/.test(source), false, 'Must not import electron');
    assert.equal(/\brequire\(\s*['"]electron['"]\s*\)/.test(source), false, 'Must not require electron');
    assert.equal(/process\.cwd\s*\(/.test(source), false, 'Must never reference process.cwd()');
  });
});
