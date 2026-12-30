import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  UnityBuildInput,
  UnityBuildProfileInfo,
  UnityCompileDiagnostic,
  UnityJobRecord,
  UnityNUnitReportSummary,
  UnityNUnitTestCaseResult,
  UnityRecompileInput,
  UnityTestRunInput,
} from '../../shared/unityTypes';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import { UnityCliSecurityError } from './unityCliAdapter';
import { getUnityPermissionCategory, redactUnitySecrets } from './unityCommandRegistry';
import type { UnityEnvironmentService } from './unityEnvironmentService';
import { resolvePathInsideProject } from './unityProjectDetector';

const TARGET_TO_MODULE_MAP: Record<string, string> = {
  windows: 'windows-il2cpp',
  win64: 'windows-il2cpp',
  standalonewindows64: 'windows-il2cpp',
  android: 'android',
  ios: 'ios',
  webgl: 'webgl',
  linux: 'linux-il2cpp',
  standalonelinux64: 'linux-il2cpp',
  macos: 'mac-il2cpp',
  standaloneosx: 'mac-il2cpp',
};

export function resolveRequiredModuleForTarget(target: string): string | null {
  return TARGET_TO_MODULE_MAP[target.trim().toLowerCase()] ?? null;
}

/**
 * Parses Unity C# compiler diagnostics (`Assets/Scripts/Foo.cs(42,13): error CS1002: ; expected`)
 * from raw Unity build/compile output while preserving source paths, line/col, and severity.
 */
export function parseUnityCompileDiagnostics(rawLog: string): UnityCompileDiagnostic[] {
  const diagnostics: UnityCompileDiagnostic[] = [];
  const lines = rawLog.split(/\r?\n/);

  for (const line of lines) {
    // Standard Roslyn / Unity format: Assets/Scripts/Player.cs(42,13): error CS1002: ; expected
    const csharpMatch = line.match(
      /^\s*([^\r\n(]+?\.(?:cs|shader|hlsl|cginc|asmdef|json))\((\d+),(\d+)\):\s*(error|warning|info)\s+([A-Z0-9_-]+)?:\s*(.+)$/i,
    );
    if (csharpMatch) {
      diagnostics.push({
        filePath: csharpMatch[1].trim().replace(/\\/g, '/'),
        line: Number.parseInt(csharpMatch[2], 10),
        column: Number.parseInt(csharpMatch[3], 10),
        severity: csharpMatch[4].toLowerCase() as 'error' | 'warning' | 'info',
        code: csharpMatch[5]?.trim() || null,
        message: redactUnitySecrets(csharpMatch[6].trim()),
      });
      continue;
    }

    // Generic Unity error lines without file coords
    const genericErr = line.match(/^\s*(?:error\s+(CS\d+)|BuildFailedException):\s*(.+)$/i);
    if (genericErr) {
      diagnostics.push({
        filePath: null,
        line: null,
        column: null,
        severity: 'error',
        code: genericErr[1] || 'BUILD_ERROR',
        message: redactUnitySecrets(genericErr[2].trim()),
      });
    }
  }

  return diagnostics;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlAttr(tag: string, attrName: string): string | null {
  const match = tag.match(new RegExp(`\\b${attrName}="([^"]*)"`, 'i'));
  return match ? decodeXmlEntities(match[1]) : null;
}

function extractStackSourceLocation(stackTrace: string | null): { file: string | null; line: number | null } {
  if (!stackTrace) return { file: null, line: null };
  // Matches: in Assets/Tests/MovementTests.cs:42 or (at Assets/Tests/MovementTests.cs:42)
  const match = stackTrace.match(/(?:in|at)\s+([^\s:()]+?\.(?:cs)):(\d+)/i);
  if (!match) return { file: null, line: null };
  return {
    file: match[1].replace(/\\/g, '/'),
    line: Number.parseInt(match[2], 10),
  };
}

/**
 * Parses NUnit XML (`<test-run ...><test-case .../>`) or structured Unity JSON test output.
 * Never fabricates a passing summary if the output is malformed or incomplete.
 */
export function parseNUnitTestResults(
  rawOutput: string,
  processExitCode: number,
  cancelled: boolean,
  timedOut: boolean,
): UnityNUnitReportSummary | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;

  // 1. Structured JSON format from `unity test --format json`
  if (trimmed.startsWith('{') || trimmed.includes('"testCases"') || trimmed.includes('"cases"')) {
    try {
      const start = trimmed.indexOf('{');
      const parsed = JSON.parse(trimmed.slice(start)) as Record<string, unknown>;
      const rawCases = Array.isArray(parsed.cases)
        ? parsed.cases
        : Array.isArray(parsed.testCases)
          ? parsed.testCases
          : [];
      const cases: UnityNUnitTestCaseResult[] = rawCases
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => {
          const rawOutcome = String(c.outcome ?? c.result ?? 'Inconclusive').toLowerCase();
          const outcome: UnityNUnitTestCaseResult['outcome'] =
            rawOutcome === 'passed' || rawOutcome === 'pass'
              ? 'Passed'
              : rawOutcome === 'failed' || rawOutcome === 'fail'
                ? 'Failed'
                : rawOutcome === 'skipped' || rawOutcome === 'ignored'
                  ? 'Skipped'
                  : 'Inconclusive';
          const stackTrace = typeof c.stackTrace === 'string' ? redactUnitySecrets(c.stackTrace) : null;
          const loc = extractStackSourceLocation(stackTrace);
          return {
            name: String(c.name ?? 'UnnamedTest'),
            fullName: String(c.fullName ?? c.name ?? 'UnnamedTest'),
            outcome,
            durationSec: typeof c.duration === 'number' ? c.duration : typeof c.durationSec === 'number' ? c.durationSec : null,
            message: typeof c.message === 'string' ? redactUnitySecrets(c.message) : null,
            stackTrace,
            sourceFile: typeof c.sourceFile === 'string' ? c.sourceFile : loc.file,
            sourceLine: typeof c.sourceLine === 'number' ? c.sourceLine : loc.line,
          };
        });

      const passed = typeof parsed.passed === 'number' ? parsed.passed : cases.filter((c) => c.outcome === 'Passed').length;
      const failed = typeof parsed.failed === 'number' ? parsed.failed : cases.filter((c) => c.outcome === 'Failed').length;
      const skipped = typeof parsed.skipped === 'number' ? parsed.skipped : cases.filter((c) => c.outcome === 'Skipped').length;
      const inconclusive =
        typeof parsed.inconclusive === 'number'
          ? parsed.inconclusive
          : cases.filter((c) => c.outcome === 'Inconclusive').length;
      const total = typeof parsed.total === 'number' ? parsed.total : passed + failed + skipped + inconclusive;
      const completedNormally =
        !cancelled && !timedOut && parsed.completedNormally !== false && (processExitCode === 0 || failed > 0);

      return { total, passed, failed, skipped, inconclusive, completedNormally, cases };
    } catch {
      // Fall through to NUnit XML parsing
    }
  }

  // 2. NUnit 3 XML format
  if (!trimmed.includes('<test-run') && !trimmed.includes('<test-case')) {
    return null;
  }

  const cases: UnityNUnitTestCaseResult[] = [];
  const caseRegex = /<test-case\b([^>]*?)(?:\/>|>([\s\S]*?)<\/test-case>)/gi;
  let match: RegExpExecArray | null;
  while ((match = caseRegex.exec(trimmed)) !== null) {
    const attrs = match[1];
    const body = match[2] ?? '';
    const name = extractXmlAttr(attrs, 'name') ?? 'UnnamedTest';
    const fullName = extractXmlAttr(attrs, 'fullname') ?? name;
    const rawResult = (extractXmlAttr(attrs, 'result') ?? 'Inconclusive').toLowerCase();
    const durationRaw = extractXmlAttr(attrs, 'duration');
    const durationSec = durationRaw ? Number.parseFloat(durationRaw) : null;

    const outcome: UnityNUnitTestCaseResult['outcome'] =
      rawResult === 'passed'
        ? 'Passed'
        : rawResult === 'failed'
          ? 'Failed'
          : rawResult === 'skipped' || rawResult === 'ignored'
            ? 'Skipped'
            : 'Inconclusive';

    const msgMatch = body.match(/<message>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/message>/i);
    const stackMatch = body.match(/<stack-trace>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/stack-trace>/i);
    const message = msgMatch ? redactUnitySecrets(decodeXmlEntities((msgMatch[1] ?? msgMatch[2] ?? '').trim())) : null;
    const stackTrace = stackMatch
      ? redactUnitySecrets(decodeXmlEntities((stackMatch[1] ?? stackMatch[2] ?? '').trim()))
      : null;
    const loc = extractStackSourceLocation(stackTrace);

    cases.push({
      name,
      fullName,
      outcome,
      durationSec: durationSec !== null && !Number.isNaN(durationSec) ? durationSec : null,
      message,
      stackTrace,
      sourceFile: loc.file,
      sourceLine: loc.line,
    });
  }

  const runHeaderMatch = trimmed.match(/<test-run\b([^>]*)>/i);
  const passed = cases.filter((c) => c.outcome === 'Passed').length;
  const failed = cases.filter((c) => c.outcome === 'Failed').length;
  const skipped = cases.filter((c) => c.outcome === 'Skipped').length;
  const inconclusive = cases.filter((c) => c.outcome === 'Inconclusive').length;
  const total = cases.length > 0
    ? cases.length
    : Number.parseInt(extractXmlAttr(runHeaderMatch?.[1] ?? '', 'total') ?? '0', 10) || 0;

  const hasClosingTag = trimmed.includes('</test-run>');
  const completedNormally =
    hasClosingTag && !cancelled && !timedOut && (processExitCode === 0 || failed > 0);

  return {
    total,
    passed,
    failed,
    skipped,
    inconclusive,
    completedNormally,
    cases,
  };
}

export class UnityBuildTestService {
  private readonly envService: UnityEnvironmentService;
  private readonly db?: WorkspaceDatabase;

  constructor(envService: UnityEnvironmentService, db?: WorkspaceDatabase) {
    this.envService = envService;
    this.db = db;
  }

  /**
   * Discovers available Unity build profiles and targets for a Unity project.
   * Checks installed modules on the matching Editor to identify missing target modules.
   */
  public async discoverBuildProfiles(projectRoot: string): Promise<UnityBuildProfileInfo[]> {
    const diagnostics = await this.envService.getDiagnostics(projectRoot);
    const installedModules = new Set(
      (diagnostics.projectInspection?.matchingInstalledEditor?.modules ?? []).map((m) => m.toLowerCase()),
    );
    const hasMatchingEditor = Boolean(diagnostics.projectInspection?.matchingInstalledEditor);

    const profiles: UnityBuildProfileInfo[] = [];

    // 1. Inspect project Build Profiles under Assets/Settings/Build Profiles if present
    if (projectRoot && fs.existsSync(projectRoot)) {
      const profilesDir = path.join(path.resolve(projectRoot), 'Assets', 'Settings', 'Build Profiles');
      if (fs.existsSync(profilesDir)) {
        try {
          for (const entry of fs.readdirSync(profilesDir)) {
            if (!entry.endsWith('.asset')) continue;
            const name = entry.replace(/\.asset$/i, '');
            const lower = name.toLowerCase();
            const target = lower.includes('android')
              ? 'Android'
              : lower.includes('webgl')
                ? 'WebGL'
                : lower.includes('linux')
                  ? 'StandaloneLinux64'
                  : lower.includes('mac') || lower.includes('osx')
                    ? 'StandaloneOSX'
                    : 'StandaloneWindows64';
            const requiredModuleId = TARGET_TO_MODULE_MAP[target.toLowerCase()] ?? null;
            profiles.push({
              id: `profile_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
              name,
              target,
              isActive: profiles.length === 0,
              requiredModuleId,
              moduleInstalled: hasMatchingEditor && requiredModuleId ? installedModules.has(requiredModuleId) : null,
            });
          }
        } catch {
          // Non-fatal
        }
      }
    }

    // 2. Always include standard platform targets with honest module-availability indicators
    const standardTargets: Array<{ id: string; name: string; target: string }> = [
      { id: 'win64', name: 'Windows x64 (StandaloneWindows64)', target: 'StandaloneWindows64' },
      { id: 'linux64', name: 'Linux x64 (StandaloneLinux64)', target: 'StandaloneLinux64' },
      { id: 'webgl', name: 'WebGL', target: 'WebGL' },
      { id: 'android', name: 'Android', target: 'Android' },
    ];

    for (const std of standardTargets) {
      if (profiles.some((p) => p.target.toLowerCase() === std.target.toLowerCase())) continue;
      const requiredModuleId = TARGET_TO_MODULE_MAP[std.target.toLowerCase()] ?? null;
      profiles.push({
        id: std.id,
        name: std.name,
        target: std.target,
        isActive: profiles.length === 0,
        requiredModuleId,
        moduleInstalled: hasMatchingEditor && requiredModuleId ? installedModules.has(requiredModuleId) : null,
      });
    }

    return profiles;
  }

  /**
   * Executes an approved Unity Player build.
   *
   * Safety guarantees:
   * - Requires explicit human approval.
   * - Validates output path stays inside the project or explicitly approved build directory (no traversal/control chars).
   * - Checks for existing output collisions BEFORE building; fails closed with `BUILD_OUTPUT_EXISTS`
   *   unless `confirmOverwrite: true` is explicitly passed after user confirmation.
   * - Verifies required target module if known.
   * - Never enables Unity Pipeline runtime server inside production Player builds.
   */
  public async runBuild(projectRoot: string, input: UnityBuildInput): Promise<UnityJobRecord> {
    const diagnostics = await this.envService.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.envService.assertCommandSupported(diagnostics.commandManifest, ['build'], 'building a Unity Player');
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
    }

    const target = input.target.trim();
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(target)) {
      throw new UnityCliSecurityError('INVALID_BUILD_TARGET', `Invalid Unity build target "${target}".`);
    }

    // Check module availability if the matching Editor reported its modules list
    const matchingEditor = inspection.matchingInstalledEditor;
    const requiredModule = TARGET_TO_MODULE_MAP[target.toLowerCase()];
    if (
      matchingEditor &&
      matchingEditor.modules.length > 0 &&
      requiredModule &&
      !matchingEditor.modules.map((m) => m.toLowerCase()).includes(requiredModule) &&
      target.toLowerCase() !== 'standalonewindows64' &&
      target.toLowerCase() !== 'win64'
    ) {
      throw new UnityCliSecurityError(
        'MISSING_BUILD_MODULE',
        `Unity Editor ${matchingEditor.version} is missing required build module "${requiredModule}" for target "${target}". Install the module first.`,
      );
    }

    // Validate output path inside project root and detect overwrite collisions
    const resolvedOutput = resolvePathInsideProject(inspection.projectRoot, input.outputPath);
    if (fs.existsSync(resolvedOutput)) {
      const isNonEmptyDir =
        fs.statSync(resolvedOutput).isDirectory() && fs.readdirSync(resolvedOutput).length > 0;
      const isFile = fs.statSync(resolvedOutput).isFile();
      if ((isNonEmptyDir || isFile) && !input.confirmOverwrite) {
        throw new UnityCliSecurityError(
          'BUILD_OUTPUT_EXISTS',
          `Build output path "${input.outputPath}" already exists and contains files. Confirm overwrite explicitly before replacing existing builds.`,
        );
      }
    }

    const args = [
      'build',
      '--project',
      inspection.projectRoot,
      '--target',
      target,
      '--output',
      resolvedOutput,
    ];
    if (input.buildProfile?.trim()) {
      const profile = input.buildProfile.trim();
      if (!/^[A-Za-z0-9 ._/-]{1,120}$/.test(profile) || profile.includes('..')) {
        throw new UnityCliSecurityError('INVALID_BUILD_PROFILE', `Invalid Unity build profile "${profile}".`);
      }
      args.push('--profile', profile);
    }

    // Authoritative main-process persisted approval verification & atomic consumption BEFORE spawn
    const verified = this.envService.getApprovalAuthority().verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: inspection.projectRoot,
      projectStateFingerprint: '',
      operationKind: 'build_player',
      permissionCategory: getUnityPermissionCategory('build_player'),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_build_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.envService.registerJobOwnership(jobId, input.projectId, inspection.projectRoot);
    let res;
    try {
      res = await this.envService.getAdapter().runCommand(diagnostics.executablePath, args, {
        cwd: inspection.projectRoot,
        jobId,
        timeoutMs: input.timeoutMs ?? 600_000,
      });
    } finally {
      this.envService.unregisterJobOwnership(jobId);
    }

    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    const compileDiagnostics = parseUnityCompileDiagnostics(combinedLog);
    const hasCompileErrors = compileDiagnostics.some((d) => d.severity === 'error');
    const succeeded = !res.cancelled && !res.timedOut && res.exitCode === 0 && !hasCompileErrors;

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'build_player',
      permissionCategory: getUnityPermissionCategory('build_player'),
      title: `Unity Build (${target}${input.buildProfile ? ` · ${input.buildProfile}` : ''})`,
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.timedOut ? 'timed_out' : succeeded ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: resolvedOutput,
      canRollbackFiles: false,
      rollbackLimitationNotice:
        'Compiled Player artifacts in the build output folder are preserved on disk and are not tracked by single-file source snapshots.',
      snapshotId: null,
      compileDiagnostics,
      testReport: null,
      sanitizedLog: combinedLog,
      errorMessage: succeeded
        ? null
        : res.cancelled
          ? 'Unity build was cancelled.'
          : res.timedOut
            ? 'Unity build timed out.'
            : hasCompileErrors
              ? `Unity build failed with ${compileDiagnostics.filter((d) => d.severity === 'error').length} compilation error(s).`
              : res.stderr.trim() || `Unity build exited with code ${res.exitCode}`,
    };
    this.envService.recordJob(job);
    this.logAudit(input.projectId, job);
    return job;
  }

  /**
   * Executes Unity Edit Mode or Play Mode tests and parses NUnit results.
   * Never reports tests as passed if the Unity process crashed, timed out, was cancelled,
   * or exited without producing a complete NUnit report.
   */
  public async runTests(projectRoot: string, input: UnityTestRunInput): Promise<UnityJobRecord> {
    const diagnostics = await this.envService.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    this.envService.assertCommandSupported(diagnostics.commandManifest, ['test', 'tests'], 'running Unity NUnit tests');
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error(inspection?.compatibilitySummary || 'Target directory is not an accessible Unity project.');
    }

    const testCmd = diagnostics.commandManifest?.commands.some((c) => c.name === 'tests') ? 'tests' : 'test';
    const args = [
      testCmd,
      'run',
      '--project',
      inspection.projectRoot,
      '--mode',
      input.mode,
      '--format',
      'json',
    ];
    if (input.testFilter?.trim()) {
      const filter = input.testFilter.trim();
      if (!/^[A-Za-z0-9_.*+-]{1,160}$/.test(filter)) {
        throw new UnityCliSecurityError('INVALID_TEST_FILTER', `Invalid Unity test filter "${filter}".`);
      }
      args.push('--filter', filter);
    }

    const verified = this.envService.getApprovalAuthority().verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: inspection.projectRoot,
      projectStateFingerprint: '',
      operationKind: 'run_tests',
      permissionCategory: getUnityPermissionCategory('run_tests'),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_test_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.envService.registerJobOwnership(jobId, input.projectId, inspection.projectRoot);
    let res;
    try {
      res = await this.envService.getAdapter().runCommand(diagnostics.executablePath, args, {
        cwd: inspection.projectRoot,
        jobId,
        timeoutMs: input.timeoutMs ?? 300_000,
      });
    } finally {
      this.envService.unregisterJobOwnership(jobId);
    }

    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    const compileDiagnostics = parseUnityCompileDiagnostics(combinedLog);
    const testReport = parseNUnitTestResults(res.stdout, res.exitCode, res.cancelled, res.timedOut);

    // Truthful completion rule: NEVER claim tests passed if the report is missing/incomplete or process aborted!
    const completedNormally = Boolean(testReport?.completedNormally);
    const testsPassed =
      completedNormally &&
      !res.cancelled &&
      !res.timedOut &&
      res.exitCode === 0 &&
      (testReport?.failed ?? 1) === 0;

    let status: UnityJobRecord['status'] = 'failed';
    if (res.cancelled) status = 'cancelled';
    else if (res.timedOut) status = 'timed_out';
    else if (testsPassed) status = 'completed';

    let errorMessage: string | null = null;
    if (!testsPassed) {
      if (res.cancelled) {
        errorMessage = 'Unity test run was cancelled before completion.';
      } else if (res.timedOut) {
        errorMessage = 'Unity test run timed out before completion.';
      } else if (!testReport || !testReport.completedNormally) {
        errorMessage =
          res.stderr.trim() ||
          `Unity Editor exited (code ${res.exitCode}) before completing the test run. Tests are NOT marked as passed.`;
      } else if (testReport.failed > 0) {
        errorMessage = `${testReport.failed} of ${testReport.total} Unity ${input.mode} test(s) failed.`;
      } else {
        errorMessage = `Unity test runner exited with code ${res.exitCode}.`;
      }
    }

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'run_tests',
      permissionCategory: getUnityPermissionCategory('run_tests'),
      title: `Unity ${input.mode === 'editmode' ? 'Edit Mode' : 'Play Mode'} Tests${input.testFilter ? ` (${input.testFilter})` : ''}`,
      commandPreview: `unity ${args.join(' ')}`,
      status,
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: null,
      canRollbackFiles: false,
      rollbackLimitationNotice: 'Unity Test Runner captures NUnit reports without mutating project scripts.',
      snapshotId: null,
      compileDiagnostics,
      testReport,
      sanitizedLog: combinedLog,
      errorMessage,
    };
    this.envService.recordJob(job);
    this.logAudit(input.projectId, job);
    return job;
  }

  /**
   * Triggers script recompilation / compilation diagnostics check without destructive actions.
   */
  public async recompileScripts(projectRoot: string, input: UnityRecompileInput): Promise<UnityJobRecord> {
    const diagnostics = await this.envService.getDiagnostics(projectRoot);
    if (!diagnostics.detected || !diagnostics.executablePath) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Official Unity CLI (`unity`) was not detected.');
    }
    const inspection = diagnostics.projectInspection;
    if (!inspection?.isUnityProject || !inspection.accessible) {
      throw new Error('Target directory is not an accessible Unity project.');
    }

    // `unity command script compile` runs through Unity Pipeline; enforce 6.0+, >= 0.8.0, and OS-verified localhost
    this.envService.assertPipelineReadyForExecution(diagnostics);

    const args = ['command', 'script', 'compile', '--project', inspection.projectRoot, '--format', 'json'];
    const verified = this.envService.getApprovalAuthority().verifyAndConsumeApproval(input.approvalId, {
      projectId: input.projectId,
      canonicalProjectRoot: inspection.projectRoot,
      projectStateFingerprint: '',
      operationKind: 'recompile_scripts',
      permissionCategory: getUnityPermissionCategory('recompile_scripts'),
      executablePath: diagnostics.executablePath,
      args,
    });

    const jobId = `unity_compile_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = new Date().toISOString();
    this.envService.registerJobOwnership(jobId, input.projectId, inspection.projectRoot);
    let res;
    try {
      res = await this.envService.getAdapter().runCommand(diagnostics.executablePath, args, {
        cwd: inspection.projectRoot,
        jobId,
        timeoutMs: 120_000,
      });
    } finally {
      this.envService.unregisterJobOwnership(jobId);
    }

    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    const compileDiagnostics = parseUnityCompileDiagnostics(combinedLog);
    const errorCount = compileDiagnostics.filter((d) => d.severity === 'error').length;
    const succeeded = !res.cancelled && !res.timedOut && res.exitCode === 0 && errorCount === 0;

    const job: UnityJobRecord = {
      id: jobId,
      projectId: input.projectId,
      kind: 'recompile_scripts',
      permissionCategory: getUnityPermissionCategory('recompile_scripts'),
      title: 'Unity Script Recompilation & Diagnostics',
      commandPreview: `unity ${args.join(' ')}`,
      status: res.cancelled ? 'cancelled' : res.timedOut ? 'timed_out' : succeeded ? 'completed' : 'failed',
      approvalRequired: true,
      approvedBy: verified.approverDisplayName,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: res.exitCode,
      outputPath: null,
      canRollbackFiles: false,
      rollbackLimitationNotice: 'Recompilation refreshes compiled Unity assemblies and reports warnings/errors without modifying source files.',
      snapshotId: null,
      compileDiagnostics,
      testReport: null,
      sanitizedLog: combinedLog,
      errorMessage: succeeded
        ? null
        : errorCount > 0
          ? `Script compilation reported ${errorCount} error(s).`
          : res.stderr.trim() || `Script compile exited with code ${res.exitCode}`,
    };
    this.envService.recordJob(job);
    this.logAudit(input.projectId, job);
    return job;
  }

  public cancelJob(projectId: string, jobId: string, expectedProjectRoot?: string | null): boolean {
    return this.envService.cancelJobOwnedByProject(projectId, jobId, expectedProjectRoot);
  }

  private logAudit(projectId: string, job: UnityJobRecord): void {
    if (!this.db) return;
    try {
      this.db.insertActivityLog({
        id: `act_${crypto.randomUUID().slice(0, 12)}`,
        projectId,
        taskId: null,
        actor: 'user',
        eventType: job.status === 'completed' ? 'tool_call' : 'error',
        summary: job.title,
        result: job.status === 'completed' ? 'success' : 'error',
        details: JSON.stringify({
          jobId: job.id,
          kind: job.kind,
          permissionCategory: job.permissionCategory,
          exitCode: job.exitCode,
          approvedBy: job.approvedBy,
          compileErrorCount: job.compileDiagnostics.filter((d) => d.severity === 'error').length,
          testSummary: job.testReport
            ? {
                total: job.testReport.total,
                passed: job.testReport.passed,
                failed: job.testReport.failed,
                completedNormally: job.testReport.completedNormally,
              }
            : null,
        }),
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Non-fatal in isolated tests
    }
  }
}
