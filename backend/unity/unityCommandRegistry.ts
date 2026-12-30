import type {
  UnityCliOutputFormat,
  UnityCommandManifest,
  UnityDiscoveredCommand,
  UnityOperationKind,
  UnityPermissionCategory,
} from '../../shared/unityTypes';

export const UNITY_CLI_EXPERIMENTAL_NOTICE =
  'Official Unity CLI (`unity`) is marked experimental by Unity. Available commands and flags are discovered dynamically from your installed CLI version.';

export const UNITY_CLI_INSTALL_GUIDANCE: readonly string[] = [
  'Install the official standalone Unity CLI (`unity`) via Unity Hub or Unity\'s official Unity CLI documentation: https://docs.unity.com/en-us/unity-cli/unity-cli',
  'Verify the `unity` binary is on your Windows PATH (or set `GAMEDEV_UNITY_CLI_BIN`, preferred, or legacy `UNITY_CLI_PATH` to the full `unity.exe` path) by running `unity --version` in PowerShell.',
  'Legacy Unity Hub CLI (`Unity Hub.exe -- --headless`) is deprecated and is intentionally not used by this integration.',
  'GameDev AI Workspace never installs, updates, or authenticates Unity CLI automatically without your explicit approval.',
];

/**
 * Top-level subcommands allowed to be invoked via the standalone `unity` CLI.
 * Any unrecognized or unallowlisted subcommand is rejected fail-closed.
 */
export const ALLOWED_UNITY_TOP_LEVEL_COMMANDS = new Set<string>([
  'help',
  'version',
  'editors',
  'editor',
  'install',
  'modules',
  'projects',
  'project',
  'open',
  'close',
  'templates',
  'build',
  'test',
  'tests',
  'pipeline',
  'command',
  'auth',
  'license',
  'licenses',
  'status',
  'info',
  'doctor',
  'diagnostics',
]);

/**
 * Flags that must NEVER be passed silently by automated callers.
 */
export const MINIMUM_SAFE_PIPELINE_VERSION = '0.8.0';

export const FORBIDDEN_UNITY_FLAGS = [
  '--yolo',
  '--skip-approval',
  '--enable-lan',
  '--allow-remote',
  '--bind-all',
  '--expose-network',
  '--enable-player-pipeline',
  '--pipeline-in-player',
  '--force-cloud',
  '--listen-all',
] as const;

const NETWORK_BIND_VALUE_FLAGS = new Set([
  '--bind',
  '-b',
  '--bind-address',
  '--host',
  '--listen',
  '--endpoint',
  '--url',
  '--address',
]);

/**
 * Maps a Unity operation kind to its explicit permission category for Agent/Approval gating.
 */
export function getUnityPermissionCategory(kind: UnityOperationKind): UnityPermissionCategory {
  switch (kind) {
    case 'inspect_environment':
    case 'inspect_project':
      return 'read_only';
    case 'open_project':
      return 'editor_launch';
    case 'build_player':
    case 'recompile_scripts':
      return 'build_run';
    case 'run_tests':
      return 'test_run';
    case 'install_editor':
    case 'install_modules':
      return 'editor_install';
    case 'create_project':
      return 'dependency_mutation';
    case 'install_pipeline':
      return 'pipeline_install';
    case 'invoke_pipeline_command':
      return 'pipeline_command';
    case 'pipeline_script_eval':
      return 'editor_code_execution';
  }
}

export function classifyUnitySubcommandPermission(commandName: string): UnityPermissionCategory {
  const lower = commandName.trim().toLowerCase();
  if (['editors', 'editor', 'modules', 'templates', 'auth', 'license', 'licenses', 'status', 'info', 'doctor', 'diagnostics', 'help', 'version'].includes(lower)) {
    return 'read_only';
  }
  if (lower === 'open' || lower === 'close') return 'editor_launch';
  if (lower === 'build') return 'build_run';
  if (lower === 'test' || lower === 'tests') return 'test_run';
  if (lower === 'install') return 'editor_install';
  if (lower === 'projects' || lower === 'project') return 'dependency_mutation';
  if (lower === 'pipeline') return 'pipeline_install';
  if (lower === 'command') return 'pipeline_command';
  return 'dependency_mutation';
}

/**
 * Parses `unity --help` output dynamically into a structured capability manifest.
 * Never invents commands that are not reported in the help output.
 */
export function parseUnityHelpOutput(
  helpText: string,
  cliVersion: string | null,
): UnityCommandManifest {
  const lines = helpText.split(/\r?\n/);
  const discovered: UnityDiscoveredCommand[] = [];
  const seen = new Set<string>();

  const supportsJson = /--format\b|json/i.test(helpText);
  const supportsTsv = /\btsv\b/i.test(helpText);
  const supportedFormats: UnityCliOutputFormat[] = ['text'];
  if (supportsJson) supportedFormats.unshift('json');
  if (supportsTsv) supportedFormats.push('tsv');

  let inCommandsSection = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(commands|available commands|subcommands)\s*:?\s*$/i.test(trimmed)) {
      inCommandsSection = true;
      continue;
    }
    if (inCommandsSection && /^(options|flags|global options|examples|usage)\s*:?\s*$/i.test(trimmed)) {
      inCommandsSection = false;
      continue;
    }
    if (!inCommandsSection && !/^\s{2,}[a-z][a-z0-9_-]*\s{2,}/.test(rawLine)) {
      continue;
    }

    const match = rawLine.match(/^\s{1,8}([a-z][a-z0-9_-]{1,30})(?:\s+<[^>]+>|\s+\[[^\]]+\])?\s{2,}(.+)$/);
    if (!match) continue;
    const name = match[1].toLowerCase();
    const description = match[2].trim();
    if (seen.has(name) || name === 'usage' || name === 'options') continue;
    seen.add(name);

    discovered.push({
      name,
      description,
      subcommands: [],
      supportsJsonFormat: supportsJson,
      permissionCategory: classifyUnitySubcommandPermission(name),
    });
  }

  const hasCmd = (names: string[]) => discovered.some((c) => names.includes(c.name));

  return {
    discoveredAt: new Date().toISOString(),
    cliVersion,
    rawHelpExcerpt: redactUnitySecrets(helpText).slice(0, 4000),
    supportedFormats,
    commands: discovered,
    supportsNoCloudFlag: /--no-cloud\b/i.test(helpText),
    supportsBareFlag: /--bare\b/i.test(helpText),
    supportsNoSkillsFlag: /--no-skills?\b|--skip-skills?\b/i.test(helpText),
    subcommandHelpProbed: [],
    supportsPipelineSubcommand: hasCmd(['pipeline', 'command']),
    supportsBuildSubcommand: hasCmd(['build']),
    supportsTestSubcommand: hasCmd(['test', 'tests']),
    experimentalWarning: UNITY_CLI_EXPERIMENTAL_NOTICE,
  };
}

/**
 * Extracts child subcommand names from a subcommand `--help` output (e.g. `unity projects --help`).
 */
export function extractSubcommandNamesFromHelp(helpText: string): string[] {
  const lines = helpText.split(/\r?\n/);
  const found: string[] = [];
  const seen = new Set<string>();
  let inSection = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(commands|available commands|subcommands)\s*:?\s*$/i.test(trimmed)) {
      inSection = true;
      continue;
    }
    if (inSection && /^(options|flags|global options|examples|usage)\s*:?\s*$/i.test(trimmed)) {
      inSection = false;
      continue;
    }
    if (!inSection && !/^\s{2,}[a-z][a-z0-9_-]*\s{2,}/.test(rawLine)) {
      continue;
    }
    const match = rawLine.match(/^\s{1,8}([a-z][a-z0-9_-]{1,30})(?:\s+<[^>]+>|\s+\[[^\]]+\])?\s{2,}(.+)$/);
    if (!match) continue;
    const name = match[1].toLowerCase();
    if (seen.has(name) || name === 'usage' || name === 'options' || name === 'help') continue;
    seen.add(name);
    found.push(name);
  }
  return found;
}

/**
 * Validates an argument array before invoking the standalone `unity` CLI.
 * Prevents shell metacharacters/NUL/newlines, unallowlisted top-level commands,
 * forbidden flags, and accidental network exposure.
 */
export function validateUnityCliArgs(args: readonly string[]): { ok: true } | { ok: false; reason: string } {
  if (!Array.isArray(args) || args.length === 0) {
    return { ok: false, reason: 'Unity CLI argument array must not be empty.' };
  }

  const first = args[0].trim().toLowerCase();
  const second = args[1]?.trim().toLowerCase() ?? '';
  const third = args[2]?.trim().toLowerCase() ?? '';

  if (first === 'command' && second === 'script' && third === 'eval') {
    return {
      ok: false,
      reason:
        'Arbitrary C# execution via `unity command script eval` is permanently disabled by GameDev AI Workspace security policy.',
    };
  }

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') {
      return { ok: false, reason: 'All Unity CLI arguments must be strings.' };
    }
    if (arg.includes('\0') || arg.includes('\r') || arg.includes('\n')) {
      return { ok: false, reason: 'Unity CLI arguments must not contain NUL or newline characters.' };
    }
    if (/(?:&&|\|\||[;`|]|\$\()/.test(arg)) {
      return { ok: false, reason: `Unity CLI argument contains forbidden shell metacharacters: "${arg}".` };
    }
    const trimmed = arg.trim();
    const lower = trimmed.toLowerCase();
    for (const forbidden of FORBIDDEN_UNITY_FLAGS) {
      if (lower === forbidden || lower.startsWith(`${forbidden}=`)) {
        return { ok: false, reason: `Flag "${arg}" is blocked by workspace security policy.` };
      }
    }

    // Two-token and `=` network bind/host/endpoint/url flag inspection: strictly localhost only
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex > 0) {
      const flagPart = trimmed.slice(0, eqIndex).toLowerCase();
      const valuePart = trimmed.slice(eqIndex + 1).trim();
      if (NETWORK_BIND_VALUE_FLAGS.has(flagPart)) {
        if (!isLocalhostPipelineAddress(valuePart)) {
          return {
            ok: false,
            reason: `Non-loopback network binding/endpoint "${arg}" is blocked. Only localhost (127.0.0.1 / ::1) is permitted.`,
          };
        }
      }
    } else if (NETWORK_BIND_VALUE_FLAGS.has(lower)) {
      const nextVal = args[i + 1];
      if (typeof nextVal !== 'string' || !nextVal.trim() || !isLocalhostPipelineAddress(nextVal)) {
        return {
          ok: false,
          reason: `Non-loopback or missing network binding value for "${arg} ${nextVal ?? ''}" is blocked. Only localhost (127.0.0.1 / ::1) is permitted.`,
        };
      }
    }
  }

  if (first !== '--version' && first !== '--help' && first !== '-h' && first !== '-v') {
    if (!ALLOWED_UNITY_TOP_LEVEL_COMMANDS.has(first)) {
      return {
        ok: false,
        reason: `Unity CLI subcommand "${args[0]}" is not on the approved command allowlist.`,
      };
    }
  }

  return { ok: true };
}

/**
 * Validates that a Unity Pipeline bind address / endpoint is strictly localhost/loopback.
 */
export function isLocalhostPipelineAddress(address: string | null | undefined): boolean {
  if (!address || !address.trim()) return false;
  const trimmed = address.trim();
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Scrubs Unity auth tokens, Pipeline local API tokens, bearer headers, license serials,
 * and API keys from logs, diagnostics, and error strings before storing or displaying.
 */
export function redactUnitySecrets(rawText: string): string {
  if (!rawText) return '';
  let text = rawText;
  // Bearer / Authorization headers (plain header or JSON value)
  text = text.replace(/(["']?Authorization["']?\s*[:=]\s*["']?Bearer\s+)[^\s"',`}]+/gi, '$1[REDACTED]');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1[REDACTED]');
  // JWT tokens (header.payload.signature)
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');
  // Sensitive environment dumps (UNITY_* / GAMEDEV_* secrets/tokens/keys/passwords/serials)
  text = text.replace(
    /\b((?:UNITY|GAMEDEV)_[A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASS|PASSWORD|SERIAL|LICENSE|AUTH)\s*=\s*["']?)[^\s"',}]+/gi,
    '$1[REDACTED]',
  );
  // Query-string credentials (?token=..., &access_token=..., &api_key=..., &secret=...)
  text = text.replace(
    /([?&](?:token|access_token|refresh_token|id_token|pipeline_token|api_key|key|secret|password|auth)=)[^&\s"'`]+/gi,
    '$1[REDACTED]',
  );
  // Pipeline / Unity auth tokens, passwords, secrets & serials in key=value or JSON (camelCase & snake_case)
  text = text.replace(
    /((?:unity[_-]?(?:token|auth|serial|password|license[_-]?key|api[_-]?key)|pipeline[_-]?token|pipelineToken|access[_-]?token|accessToken|refresh[_-]?token|refreshToken|id[_-]?token|idToken|auth[_-]?token|authToken|client[_-]?secret|clientSecret|license[_-]?key|licenseKey|api[_-]?key|apiKey|x-api-key|x-pipeline-token|authorization|password|secret|serial|token)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
    '$1[REDACTED]',
  );
  // Unity license serial pattern (e.g., XX-XXXX-XXXX-XXXX-XXXX-XXXX)
  text = text.replace(/\b[A-Z0-9]{2,4}(?:-[A-Z0-9]{4}){4,5}\b/g, '[REDACTED_LICENSE]');
  // Common API keys (Google / OpenAI / GitHub)
  text = text.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_KEY]');
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED_TOKEN]');
  text = text.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_KEY]');
  return text;
}

/**
 * Checks whether a Unity Editor version string represents Unity 6.0 or later (`6000.0+`).
 */
export function isUnity6OrLater(version: string | null | undefined): boolean {
  if (!version) return false;
  const match = version.trim().match(/^(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number.parseInt(match[1], 10);
  if (Number.isNaN(major)) return false;
  // Unity 6 uses major version 6000 (e.g., 6000.0.23f1, 6000.1.0f1)
  return major >= 6000;
}

/**
 * Strictly parses a semantic version string (major.minor.patch with optional prerelease).
 * Rejects URLs, git refs, file: paths, and malformed strings (fail-closed).
 */
export function parseStrictSemver(
  version: string | null | undefined,
): { major: number; minor: number; patch: number; prerelease: string | null } | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (/^(?:https?:|git\+|file:|ssh:|git@)/i.test(trimmed)) return null;
  const match = trimmed.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
  };
}

/**
 * Enforces Unity's localhost-only security baseline: `com.unity.pipeline` MUST be `>= 0.8.0`.
 * Earlier versions (< 0.8.0), prereleases below 0.8.0, git/file URLs, or unknown versions fail closed.
 */
export function isPipelineVersionSafe(version: string | null | undefined): boolean {
  const parsed = parseStrictSemver(version);
  if (!parsed) return false;
  if (parsed.major > 0) return true;
  if (parsed.minor > 8) return true;
  if (parsed.minor < 8) return false;
  // minor === 8: 0.8.0+ without prerelease on 0.8.0 itself (0.8.0-exp.1 < 0.8.0 in semver)
  if (parsed.patch > 0) return true;
  return parsed.prerelease === null;
}

/**
 * Checks whether a Unity CLI version string is at least `minMajor.minMinor.minPatch`.
 * Returns `null` when CLI version cannot be parsed so callers can fail closed conservatively.
 */
export function isUnityCliVersionAtLeast(
  version: string | null | undefined,
  minMajor: number,
  minMinor: number,
  minPatch = 0,
): boolean | null {
  if (!version) return null;
  const match = version.trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (major !== minMajor) return major > minMajor;
  if (minor !== minMinor) return minor > minMinor;
  return patch >= minPatch;
}
