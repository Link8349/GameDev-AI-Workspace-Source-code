import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { SQLITE_MIGRATION_COUNT } from '../shared/migrationRegistry';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar') as {
  listPackage: (archivePath: string, options?: { isPack?: boolean }) => string[];
  statFile: (archivePath: string, filePath: string) => { files?: Record<string, unknown>; size?: number };
};

const ROOT_DIR = process.cwd();
const BUILDER_CONFIG_PATH = path.join(ROOT_DIR, 'electron', 'electron-builder.json');
const BUILDER_BIN_PATH = path.join(ROOT_DIR, 'node_modules', '.bin', 'electron-builder');
const PUBLIC_AISTUDIO_DIR = path.join(ROOT_DIR, 'public', 'assets', 'aistudio');

const EXPECTED_PUBLIC_PDFS = [
  'GameDev_AI_Workspace_Integrated_Master_Prompt_24957579.pdf',
  'Pasted_text_2026-12-18_120212_656d1c7e.pdf',
  'Pasted_text_2026-12-19_080110_e4def486.pdf',
];

const EXPECTED_PUBLIC_PROMPT_ATTACHMENTS = [
  'Paste_December_19__2026_-_7_37PM_c3f71bc5',
];

const EXPECTED_AISTUDIO_EXCLUDED_ARTIFACTS = [
  ...EXPECTED_PUBLIC_PDFS,
  ...EXPECTED_PUBLIC_PROMPT_ATTACHMENTS,
];

const EXPECTED_LAZY_WORKSPACE_PREFIXES = [
  '/dist/assets/AnimationStudioWorkspace-',
  '/dist/assets/ArtDirectionWorkspace-',
  '/dist/assets/ExecutionWorkspace-',
  '/dist/assets/HelpDocumentationWorkspace-',
  '/dist/assets/TeamWorkspace-',
  '/dist/assets/TokenBenchmarkWorkspace-',
];

interface ElectronBuilderConfig {
  appId?: string;
  productName?: string;
  asar?: boolean;
  directories?: { output?: string };
  files?: string[];
  win?: Record<string, unknown>;
  [key: string]: unknown;
}

function readBuilderConfig(): ElectronBuilderConfig {
  return JSON.parse(fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8')) as ElectronBuilderConfig;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function createFakeElectronDist(baseTempDir: string): string {
  const fakeElectronDir = path.join(baseTempDir, 'fake-electron-dist');
  fs.mkdirSync(fakeElectronDir, { recursive: true });
  const stubBinary = path.join(fakeElectronDir, 'electron');
  fs.writeFileSync(stubBinary, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(stubBinary, 0o755);
  fs.writeFileSync(path.join(fakeElectronDir, 'version'), 'v45.7.0');
  return fakeElectronDir;
}

function listAsarFiles(asarPath: string): { allNodes: string[]; files: string[] } {
  const allNodes = asar.listPackage(asarPath, { isPack: false });
  const files = allNodes.filter((entry) => {
    const normalized = entry.replace(/^\/+/, '');
    if (!normalized) return false;
    try {
      const stat = asar.statFile(asarPath, normalized);
      return !stat.files;
    } catch {
      return !entry.endsWith('/');
    }
  });
  return { allNodes, files };
}

const INSTALLED_ELECTRON_VERSION = (
  JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'node_modules', 'electron', 'package.json'), 'utf8'),
  ) as { version: string }
).version;

function packIsolatedAsar(options: {
  tempRoot: string;
  label: string;
  projectDir: string;
  baseConfig: ElectronBuilderConfig;
  filesOverride?: string[];
  fakeElectronDir: string;
}): {
  asarPath: string;
  asarBytes: number;
  gzipBytes: number;
  allNodes: string[];
  files: string[];
} {
  const outDir = path.join(options.tempRoot, `out-${options.label}`);
  const cfgPath = path.join(options.tempRoot, `cfg-${options.label}.json`);
  const isolatedNodeModules = path.join(options.projectDir, 'node_modules');
  if (options.projectDir !== ROOT_DIR && !fs.existsSync(isolatedNodeModules)) {
    fs.symlinkSync(path.join(ROOT_DIR, 'node_modules'), isolatedNodeModules, 'dir');
  }

  const isolatedCfg: Record<string, unknown> = {
    ...options.baseConfig,
    electronVersion: INSTALLED_ELECTRON_VERSION,
    electronDist: options.fakeElectronDir,
    npmRebuild: false,
    directories: { output: outDir },
    files: options.filesOverride ?? options.baseConfig.files,
  };
  fs.writeFileSync(cfgPath, JSON.stringify(isolatedCfg, null, 2));

  execFileSync(
    process.execPath,
    [BUILDER_BIN_PATH, '--config', cfgPath, '--linux', '--dir', '--publish', 'never'],
    {
      cwd: options.projectDir,
      stdio: 'pipe',
      timeout: 30000,
      env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    },
  );

  const asarPath = path.join(outDir, 'linux-unpacked', 'resources', 'app.asar');
  assert.ok(fs.existsSync(asarPath), `Expected isolated app.asar at ${asarPath}`);
  const asarBuf = fs.readFileSync(asarPath);
  const { allNodes, files } = listAsarFiles(asarPath);

  return {
    asarPath,
    asarBytes: asarBuf.length,
    gzipBytes: zlib.gzipSync(asarBuf, { level: 9 }).length,
    allNodes,
    files,
  };
}

test('Unit 6A: electron/electron-builder.json contains the approved minimal non-runtime artifact exclusions and preserves all required rules', () => {
  const config = readBuilderConfig();
  assert.equal(config.asar, true, 'ASAR packaging must remain enabled');
  assert.ok(Array.isArray(config.files), 'files must be an array');

  const files = config.files!;
  const expectedOrderedRules = [
    'dist/**/*',
    '!dist/downloads/**/*',
    '!dist/assets/aistudio/**/*.pdf',
    '!dist/assets/aistudio/Paste_December_19__2026_-_7_37PM_c3f71bc5',
    'dist-electron/**/*',
    '!dist-electron/**/*.map',
    'package.json',
    '!node_modules/**/*',
  ];

  assert.deepEqual(files, expectedOrderedRules);

  // Must NOT use the empirically ineffective public/ exclusion glob
  assert.ok(
    !files.includes('!public/assets/aistudio/*.pdf') &&
      !files.includes('!public/assets/aistudio/**/*.pdf'),
    'Must not use ineffective !public/assets/aistudio/ exclusion glob',
  );

  // Must NOT use overly broad global *.map, whole-aistudio, or runtime asset exclusions
  const forbiddenBroadExclusions = [
    '!**/*.map',
    '!dist/**/*.map',
    '!dist/assets/**/*',
    '!dist/assets/*',
    '!dist/assets/**',
    '!dist/assets/aistudio/**/*',
    '!dist/assets/aistudio/*',
    '!dist/assets/aistudio/**',
    '!public/**/*',
    '!public/*',
    '!dist-electron/**/*',
    '!dist/index.html',
  ];
  for (const rule of forbiddenBroadExclusions) {
    assert.ok(!files.includes(rule), `Broad exclusion rule must not be present: ${rule}`);
  }
});

test('Unit 6B: isolated real ASAR packaging excludes only proven non-runtime dist/assets/aistudio artifacts and preserves every runtime asset', (t) => {
  if (process.platform !== 'linux') {
    t.skip('Isolated --linux --dir ASAR test runs on Linux build hosts');
    return;
  }

  const releaseExistedBefore = fs.existsSync(path.join(ROOT_DIR, 'release'));
  const diskArtifactHashesBefore = EXPECTED_AISTUDIO_EXCLUDED_ARTIFACTS.map((name) => {
    const fp = path.join(PUBLIC_AISTUDIO_DIR, name);
    assert.ok(fs.existsSync(fp), `Expected original non-runtime artifact on disk: ${fp}`);
    return { name, size: fs.statSync(fp).size, sha256: sha256File(fp) };
  });

  const hasPrebuiltDist =
    fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html')) &&
    fs.existsSync(path.join(ROOT_DIR, 'dist-electron', 'main', 'index.cjs')) &&
    fs.existsSync(path.join(ROOT_DIR, 'dist-electron', 'preload', 'index.cjs'));

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qpo-u6-asar-'));
  try {
    const fakeElectronDir = createFakeElectronDist(tempRoot);
    const config = readBuilderConfig();
    const aistudioExclusionRules = new Set([
      '!dist/assets/aistudio/**/*.pdf',
      '!dist/assets/aistudio/Paste_December_19__2026_-_7_37PM_c3f71bc5',
    ]);
    const baselineFilesRule = config.files!.filter((r) => !aistudioExclusionRules.has(r));

    let projectDir = ROOT_DIR;
    if (!hasPrebuiltDist) {
      // Fresh CI checkout before `npm run build`: mirror real artifacts + real migrations into isolated temp project
      projectDir = path.join(tempRoot, 'ci-mirror-project');
      fs.mkdirSync(path.join(projectDir, 'dist', 'assets', 'aistudio'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist', 'downloads'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'main'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'preload'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'migrations'), { recursive: true });

      fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(projectDir, 'package.json'));
      fs.writeFileSync(path.join(projectDir, 'dist', 'index.html'), '<!doctype html><html></html>');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'index-test.js'), 'console.log("ok");');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'editor.worker-test.js'), '// worker');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'codicon-test.ttf'), 'font');
      for (const prefix of EXPECTED_LAZY_WORKSPACE_PREFIXES) {
        const fname = `${path.posix.basename(prefix)}test.js`;
        fs.writeFileSync(path.join(projectDir, 'dist', 'assets', fname), 'export default {};');
      }
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'browserPreviewAdapter-test.js'), 'export {};');
      fs.writeFileSync(path.join(projectDir, 'dist', 'downloads', 'GameDev-AI-Workspace-Windows11.zip'), 'zip');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'main', 'index.cjs'), 'module.exports = {};');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'preload', 'index.cjs'), 'module.exports = {};');

      for (const artifactName of EXPECTED_AISTUDIO_EXCLUDED_ARTIFACTS) {
        fs.copyFileSync(
          path.join(PUBLIC_AISTUDIO_DIR, artifactName),
          path.join(projectDir, 'dist', 'assets', 'aistudio', artifactName),
        );
      }
      const migSrcDir = path.join(ROOT_DIR, 'backend', 'database', 'migrations');
      for (const f of fs.readdirSync(migSrcDir)) {
        if (f.endsWith('.sql')) {
          fs.copyFileSync(path.join(migSrcDir, f), path.join(projectDir, 'dist-electron', 'migrations', f));
        }
      }
    }

    const baseline = packIsolatedAsar({
      tempRoot,
      label: 'baseline',
      projectDir,
      baseConfig: config,
      filesOverride: baselineFilesRule,
      fakeElectronDir,
    });

    const actual = packIsolatedAsar({
      tempRoot,
      label: 'actual',
      projectDir,
      baseConfig: config,
      fakeElectronDir,
    });

    const discoveredPublicPdfs = fs
      .readdirSync(PUBLIC_AISTUDIO_DIR)
      .filter((name) => name.toLowerCase().endsWith('.pdf'))
      .sort();
    for (const requiredPdf of EXPECTED_PUBLIC_PDFS) {
      assert.ok(discoveredPublicPdfs.includes(requiredPdf), `Expected PDF on disk: ${requiredPdf}`);
    }
    const expectedExcludedArtifacts = hasPrebuiltDist
      ? [...discoveredPublicPdfs, ...EXPECTED_PUBLIC_PROMPT_ATTACHMENTS]
      : EXPECTED_AISTUDIO_EXCLUDED_ARTIFACTS;

    // 1. Zero non-runtime PDFs or proven excluded prompt attachment under dist/assets/aistudio/ in actual ASAR
    const actualAistudioPdfs = actual.files.filter(
      (f) => f.startsWith('/dist/assets/aistudio/') && f.toLowerCase().endsWith('.pdf'),
    );
    assert.equal(actualAistudioPdfs.length, 0, 'Actual ASAR must contain zero PDFs under dist/assets/aistudio/');
    for (const promptName of EXPECTED_PUBLIC_PROMPT_ATTACHMENTS) {
      assert.equal(
        actual.files.includes(`/dist/assets/aistudio/${promptName}`),
        false,
        `Proven non-runtime prompt attachment ${promptName} must be excluded from ASAR`,
      );
    }

    // 2. Baseline contained all excluded non-runtime artifacts, proving the exclusion rules are active and effective
    const baselineSet = new Set(baseline.files);
    for (const name of expectedExcludedArtifacts) {
      assert.equal(
        baselineSet.has(`/dist/assets/aistudio/${name}`),
        true,
        `Baseline ASAR must contain /dist/assets/aistudio/${name}`,
      );
    }

    // 3. Exact symmetric difference: ONLY the proven non-runtime artifacts under /dist/assets/aistudio/ were excluded
    const actualSet = new Set(actual.files);
    const removed = baseline.files.filter((f) => !actualSet.has(f)).sort();
    const added = actual.files.filter((f) => !baselineSet.has(f)).sort();
    const expectedRemoved = expectedExcludedArtifacts.map((name) => `/dist/assets/aistudio/${name}`).sort();

    assert.deepEqual(
      removed,
      expectedRemoved,
      'Only the proven non-runtime dist/assets/aistudio PDFs and prompt attachment may be excluded',
    );
    assert.deepEqual(added, [], 'No unexpected files may be added to ASAR');

    // 4. All critical runtime assets remain present at their exact paths
    assert.ok(actualSet.has('/dist/index.html'), 'Vite entry point /dist/index.html must be present');
    assert.ok(actualSet.has('/package.json'), '/package.json must be present');
    assert.ok(actualSet.has('/dist-electron/main/index.cjs'), 'Electron main bundle must be present');
    assert.ok(actualSet.has('/dist-electron/preload/index.cjs'), 'Electron preload bundle must be present');

    for (const prefix of EXPECTED_LAZY_WORKSPACE_PREFIXES) {
      assert.ok(
        actual.files.some((f) => f.startsWith(prefix) && f.endsWith('.js')),
        `Lazy workspace chunk with prefix ${prefix} must remain in ASAR`,
      );
    }

    assert.ok(
      actual.files.some((f) => f.startsWith('/dist/assets/editor.worker-') && f.endsWith('.js')),
      'Monaco editor.worker chunk must remain in ASAR',
    );
    assert.ok(
      actual.files.some((f) => f.startsWith('/dist/assets/codicon-') && f.endsWith('.ttf')),
      'Monaco codicon font must remain in ASAR',
    );

    // 5. All shipped SQLite migrations (001–013) remain present
    const migFiles = actual.files.filter(
      (f) => f.startsWith('/dist-electron/migrations/') && f.endsWith('.sql'),
    );
    assert.equal(migFiles.length, SQLITE_MIGRATION_COUNT, `All ${SQLITE_MIGRATION_COUNT} SQLite migrations must remain in ASAR`);
    for (let i = 1; i <= SQLITE_MIGRATION_COUNT; i++) {
      const prefix = `/dist-electron/migrations/${String(i).padStart(3, '0')}_`;
      assert.ok(
        migFiles.some((f) => f.startsWith(prefix)),
        `Migration ${prefix}*.sql must remain in ASAR`,
      );
    }

    // 6. Downloads ZIP remains excluded
    assert.equal(
      actual.files.filter((f) => f.startsWith('/dist/downloads/')).length,
      0,
      'dist/downloads/**/* must remain excluded',
    );

    // 7. Measurable ASAR size reduction
    assert.ok(
      actual.asarBytes < baseline.asarBytes,
      `Expected actual ASAR (${actual.asarBytes}) to be smaller than baseline (${baseline.asarBytes})`,
    );
    assert.ok(
      actual.gzipBytes < baseline.gzipBytes,
      `Expected actual gzip ASAR (${actual.gzipBytes}) to be smaller than baseline (${baseline.gzipBytes})`,
    );

    // 8. Original source artifacts on disk remain byte-for-byte identical
    for (const before of diskArtifactHashesBefore) {
      const fp = path.join(PUBLIC_AISTUDIO_DIR, before.name);
      assert.ok(fs.existsSync(fp), `Original source artifact must still exist on disk: ${fp}`);
      assert.equal(fs.statSync(fp).size, before.size);
      assert.equal(sha256File(fp), before.sha256, `Original source artifact hash must be unchanged: ${before.name}`);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  // 9. Test isolation: temp dir removed & release/ not created or mutated
  assert.equal(fs.existsSync(tempRoot), false, 'Temporary packaging directory must be cleaned up');
  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'release')),
    releaseExistedBefore,
    'Production release/ directory must not be created by isolated tests',
  );
});

test('Unit 6C: exclusion scope strictly matches flat/nested PDFs and exact proven prompt attachment inside dist/assets/aistudio/ only', (t) => {
  if (process.platform !== 'linux') {
    t.skip('Isolated --linux --dir scope test runs on Linux build hosts');
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qpo-u6-scope-'));
  try {
    const fakeElectronDir = createFakeElectronDist(tempRoot);
    const synthProj = path.join(tempRoot, 'synth-project');
    fs.mkdirSync(path.join(synthProj, 'dist', 'assets', 'aistudio', 'nested', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist', 'assets', 'other'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist', 'downloads'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist-electron', 'main'), { recursive: true });

    fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(synthProj, 'package.json'));
    fs.writeFileSync(path.join(synthProj, 'dist', 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'app.js'), 'console.log(1);');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'aistudio', 'flat-doc.pdf'), '%PDF-1.7 flat');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'aistudio', 'nested', 'deep', 'nested-doc.pdf'), '%PDF-1.7 nested');
    fs.writeFileSync(
      path.join(synthProj, 'dist', 'assets', 'aistudio', 'Paste_December_19__2026_-_7_37PM_c3f71bc5'),
      '# Non-runtime pasted prompt',
    );
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'aistudio', 'keep-non-pdf.png'), 'PNGDATA');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'aistudio', 'Paste_icon.png'), 'PNGDATA');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'other', 'keep-other-dir.pdf'), '%PDF-1.7 other');
    fs.writeFileSync(path.join(synthProj, 'dist', 'downloads', 'ignored.zip'), 'ZIP');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'index.cjs'), 'module.exports = {};');

    const config = readBuilderConfig();
    const packed = packIsolatedAsar({
      tempRoot,
      label: 'scope',
      projectDir: synthProj,
      baseConfig: config,
      fakeElectronDir,
    });
    const fileSet = new Set(packed.files);

    // Excluded: flat & nested PDFs + exact proven prompt attachment under dist/assets/aistudio/, plus dist/downloads/
    assert.equal(fileSet.has('/dist/assets/aistudio/flat-doc.pdf'), false, 'Flat aistudio PDF must be excluded');
    assert.equal(
      fileSet.has('/dist/assets/aistudio/nested/deep/nested-doc.pdf'),
      false,
      'Nested aistudio PDF must be excluded',
    );
    assert.equal(
      fileSet.has('/dist/assets/aistudio/Paste_December_19__2026_-_7_37PM_c3f71bc5'),
      false,
      'Proven non-runtime prompt attachment must be excluded',
    );
    assert.equal(fileSet.has('/dist/downloads/ignored.zip'), false, 'dist/downloads must remain excluded');

    // Preserved: non-PDF assets inside dist/assets/aistudio/, PDF outside aistudio/, and all normal runtime files
    assert.equal(
      fileSet.has('/dist/assets/aistudio/keep-non-pdf.png'),
      true,
      'Non-PDF asset inside dist/assets/aistudio/ must NOT be excluded',
    );
    assert.equal(
      fileSet.has('/dist/assets/aistudio/Paste_icon.png'),
      true,
      'Unrelated asset with Paste_ prefix inside dist/assets/aistudio/ must NOT be excluded',
    );
    assert.equal(
      fileSet.has('/dist/assets/other/keep-other-dir.pdf'),
      true,
      'PDF outside dist/assets/aistudio/ must NOT be excluded',
    );
    assert.equal(fileSet.has('/dist/assets/app.js'), true);
    assert.equal(fileSet.has('/dist/index.html'), true);
    assert.equal(fileSet.has('/dist-electron/main/index.cjs'), true);
    assert.equal(fileSet.has('/package.json'), true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  assert.equal(fs.existsSync(tempRoot), false, 'Scope test temp directory must be removed');
});

test('W-03A [Source Map Exclusion & Scope Safety]: isolated real ASAR excludes dist-electron/**/*.map only and preserves all runtime assets', (t) => {
  if (process.platform !== 'linux') {
    t.skip('Isolated --linux --dir ASAR test runs on Linux build hosts');
    return;
  }

  const releaseExistedBefore = fs.existsSync(path.join(ROOT_DIR, 'release'));
  const mainMapPath = path.join(ROOT_DIR, 'dist-electron', 'main', 'index.cjs.map');
  const preloadMapPath = path.join(ROOT_DIR, 'dist-electron', 'preload', 'index.cjs.map');
  const hasPrebuiltDist =
    fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html')) &&
    fs.existsSync(path.join(ROOT_DIR, 'dist-electron', 'main', 'index.cjs')) &&
    fs.existsSync(path.join(ROOT_DIR, 'dist-electron', 'preload', 'index.cjs')) &&
    fs.existsSync(mainMapPath) &&
    fs.existsSync(preloadMapPath);

  const mainMapBefore = hasPrebuiltDist
    ? { size: fs.statSync(mainMapPath).size, sha256: sha256File(mainMapPath) }
    : null;
  const preloadMapBefore = hasPrebuiltDist
    ? { size: fs.statSync(preloadMapPath).size, sha256: sha256File(preloadMapPath) }
    : null;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qpo-w03-asar-'));
  try {
    const fakeElectronDir = createFakeElectronDist(tempRoot);
    const config = readBuilderConfig();
    const baselineWithoutMapExclusion = config.files!.filter((r) => r !== '!dist-electron/**/*.map');

    let projectDir = ROOT_DIR;
    if (!hasPrebuiltDist) {
      projectDir = path.join(tempRoot, 'ci-mirror-w03');
      fs.mkdirSync(path.join(projectDir, 'dist', 'assets'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'main'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'preload'), { recursive: true });
      fs.mkdirSync(path.join(projectDir, 'dist-electron', 'migrations'), { recursive: true });

      fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(projectDir, 'package.json'));
      fs.writeFileSync(path.join(projectDir, 'dist', 'index.html'), '<!doctype html><html></html>');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'index-test.js'), 'console.log("ok");');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'editor.worker-test.js'), '// worker');
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'codicon-test.ttf'), 'font');
      for (const prefix of EXPECTED_LAZY_WORKSPACE_PREFIXES) {
        const fname = `${path.posix.basename(prefix)}test.js`;
        fs.writeFileSync(path.join(projectDir, 'dist', 'assets', fname), 'export default {};');
      }
      fs.writeFileSync(path.join(projectDir, 'dist', 'assets', 'browserPreviewAdapter-test.js'), 'export {};');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'main', 'index.cjs'), 'module.exports = {};');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'main', 'index.cjs.map'), '{"version":3,"sources":[]}');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'preload', 'index.cjs'), 'module.exports = {};');
      fs.writeFileSync(path.join(projectDir, 'dist-electron', 'preload', 'index.cjs.map'), '{"version":3,"sources":[]}');

      const migSrcDir = path.join(ROOT_DIR, 'backend', 'database', 'migrations');
      for (const f of fs.readdirSync(migSrcDir)) {
        if (f.endsWith('.sql')) {
          fs.copyFileSync(path.join(migSrcDir, f), path.join(projectDir, 'dist-electron', 'migrations', f));
        }
      }
    }

    const baseline = packIsolatedAsar({
      tempRoot,
      label: 'w03-baseline',
      projectDir,
      baseConfig: config,
      filesOverride: baselineWithoutMapExclusion,
      fakeElectronDir,
    });

    const actual = packIsolatedAsar({
      tempRoot,
      label: 'w03-actual',
      projectDir,
      baseConfig: config,
      fakeElectronDir,
    });

    const actualSet = new Set(actual.files);
    const baselineSet = new Set(baseline.files);
    const removed = baseline.files.filter((f) => !actualSet.has(f)).sort();
    const added = actual.files.filter((f) => !baselineSet.has(f)).sort();

    // 1. Targeted source maps are absent from actual ASAR and were present in baseline
    assert.equal(baselineSet.has('/dist-electron/main/index.cjs.map'), true);
    assert.equal(baselineSet.has('/dist-electron/preload/index.cjs.map'), true);
    assert.equal(actualSet.has('/dist-electron/main/index.cjs.map'), false);
    assert.equal(actualSet.has('/dist-electron/preload/index.cjs.map'), false);
    assert.equal(
      actual.files.filter((f) => f.startsWith('/dist-electron/') && f.endsWith('.map')).length,
      0,
      'Zero .map files under /dist-electron/ may remain in packaged ASAR',
    );

    // 2. Exact symmetric diff: ONLY the two Electron source maps were removed
    assert.deepEqual(
      removed,
      ['/dist-electron/main/index.cjs.map', '/dist-electron/preload/index.cjs.map'],
      'Only dist-electron main and preload source maps may be excluded',
    );
    assert.deepEqual(added, [], 'No unexpected files may be added to ASAR');

    // 3. All required runtime assets remain present in ASAR
    assert.ok(actualSet.has('/dist/index.html'), '/dist/index.html must remain in ASAR');
    assert.ok(actualSet.has('/package.json'), '/package.json must remain in ASAR');
    assert.ok(actualSet.has('/dist-electron/main/index.cjs'), 'Electron main bundle must remain in ASAR');
    assert.ok(actualSet.has('/dist-electron/preload/index.cjs'), 'Electron preload bundle must remain in ASAR');
    assert.ok(
      actual.files.some((f) => f.startsWith('/dist/assets/browserPreviewAdapter-') && f.endsWith('.js')),
      'browserPreviewAdapter chunk must remain in ASAR',
    );
    assert.ok(
      actual.files.some((f) => f.startsWith('/dist/assets/editor.worker-') && f.endsWith('.js')),
      'Monaco editor.worker chunk must remain in ASAR',
    );
    assert.ok(
      actual.files.some((f) => f.startsWith('/dist/assets/codicon-') && f.endsWith('.ttf')),
      'Monaco codicon font must remain in ASAR',
    );
    for (const prefix of EXPECTED_LAZY_WORKSPACE_PREFIXES) {
      assert.ok(
        actual.files.some((f) => f.startsWith(prefix) && f.endsWith('.js')),
        `Lazy workspace chunk ${prefix} must remain in ASAR`,
      );
    }

    const migFiles = actual.files.filter(
      (f) => f.startsWith('/dist-electron/migrations/') && f.endsWith('.sql'),
    );
    assert.equal(migFiles.length, SQLITE_MIGRATION_COUNT, `All ${SQLITE_MIGRATION_COUNT} SQLite migrations must remain in ASAR`);

    // 4. Measurable ASAR size reduction
    assert.ok(actual.asarBytes < baseline.asarBytes, 'ASAR uncompressed size must decrease');
    assert.ok(actual.gzipBytes < baseline.gzipBytes, 'ASAR gzipped size must decrease');

    // 5. Development source maps on disk remain intact and byte-for-byte unchanged
    if (mainMapBefore && preloadMapBefore) {
      assert.equal(fs.existsSync(mainMapPath), true, 'Development main source map must remain on disk');
      assert.equal(fs.existsSync(preloadMapPath), true, 'Development preload source map must remain on disk');
      assert.equal(fs.statSync(mainMapPath).size, mainMapBefore.size);
      assert.equal(sha256File(mainMapPath), mainMapBefore.sha256);
      assert.equal(fs.statSync(preloadMapPath).size, preloadMapBefore.size);
      assert.equal(sha256File(preloadMapPath), preloadMapBefore.sha256);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  assert.equal(fs.existsSync(tempRoot), false, 'W-03 temp directory must be cleaned up');
  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'release')),
    releaseExistedBefore,
    'Production release/ directory must not be created by isolated tests',
  );
});

test('W-03B [Development Preservation]: build-electron.mjs retains sourcemap: true for both main and preload bundles', () => {
  const buildScriptPath = path.join(ROOT_DIR, 'scripts', 'build-electron.mjs');
  const source = fs.readFileSync(buildScriptPath, 'utf8');
  const matches = source.match(/sourcemap:\s*true/g) ?? [];
  assert.equal(matches.length, 2, 'Both Electron main and preload esbuild configs must retain sourcemap: true');
});

test('W-03C [Negative & Nested Scope Safety]: excludes nested dist-electron .map files only; retains non-map dist-electron files and .map files outside dist-electron/', (t) => {
  if (process.platform !== 'linux') {
    t.skip('Isolated --linux --dir scope test runs on Linux build hosts');
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qpo-w03-scope-'));
  try {
    const fakeElectronDir = createFakeElectronDist(tempRoot);
    const synthProj = path.join(tempRoot, 'synth-w03-project');
    fs.mkdirSync(path.join(synthProj, 'dist', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist-electron', 'main', 'nested', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist-electron', 'preload'), { recursive: true });
    fs.mkdirSync(path.join(synthProj, 'dist-electron', 'migrations'), { recursive: true });

    fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(synthProj, 'package.json'));
    fs.writeFileSync(path.join(synthProj, 'dist', 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'app.js'), 'console.log(1);');
    // Negative test: .map file OUTSIDE dist-electron/ must NOT be excluded by !dist-electron/**/*.map
    fs.writeFileSync(path.join(synthProj, 'dist', 'assets', 'outside-keep.js.map'), '{"version":3}');
    // Targeted .map files inside dist-electron/ (flat and nested)
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'index.cjs'), 'module.exports = {};');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'index.cjs.map'), '{"version":3}');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'nested', 'deep', 'chunk.cjs.map'), '{"version":3}');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'preload', 'index.cjs'), 'module.exports = {};');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'preload', 'index.cjs.map'), '{"version":3}');
    // Negative test: non-map files inside dist-electron/ must remain packaged
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'runtime-meta.json'), '{"ok":true}');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'main', 'nested', 'helper.cjs'), 'module.exports = 1;');
    fs.writeFileSync(path.join(synthProj, 'dist-electron', 'migrations', '001_initial_schema.sql'), 'SELECT 1;');

    const config = readBuilderConfig();
    const packed = packIsolatedAsar({
      tempRoot,
      label: 'w03-scope',
      projectDir: synthProj,
      baseConfig: config,
      fakeElectronDir,
    });
    const fileSet = new Set(packed.files);

    // Excluded: main, preload, and nested .map files under dist-electron/
    assert.equal(fileSet.has('/dist-electron/main/index.cjs.map'), false);
    assert.equal(fileSet.has('/dist-electron/preload/index.cjs.map'), false);
    assert.equal(fileSet.has('/dist-electron/main/nested/deep/chunk.cjs.map'), false);

    // Preserved: non-map files under dist-electron/
    assert.equal(fileSet.has('/dist-electron/main/index.cjs'), true);
    assert.equal(fileSet.has('/dist-electron/preload/index.cjs'), true);
    assert.equal(fileSet.has('/dist-electron/main/runtime-meta.json'), true);
    assert.equal(fileSet.has('/dist-electron/main/nested/helper.cjs'), true);
    assert.equal(fileSet.has('/dist-electron/migrations/001_initial_schema.sql'), true);

    // Preserved: .map file outside dist-electron/ is NOT accidentally excluded
    assert.equal(fileSet.has('/dist/assets/outside-keep.js.map'), true);
    assert.equal(fileSet.has('/dist/index.html'), true);
    assert.equal(fileSet.has('/dist/assets/app.js'), true);
    assert.equal(fileSet.has('/package.json'), true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  assert.equal(fs.existsSync(tempRoot), false, 'W-03 scope temp directory must be cleaned up');
});
