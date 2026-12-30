import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GeminiCliStatus } from '../../shared/types';
import type { ProviderUsageMetadata } from '../../shared/tokenTypes';
import {
  buildWindowsSpawnSpec,
  resolveWindowsCmdEntrypoint,
  selectPreferredWindowsExecutable,
} from '../utils/windowsCommandShim';

export interface AgentStreamEvent {
  type: 'status' | 'delta' | 'tool_event' | 'proposal' | 'session' | 'usage' | 'done' | 'error';
  projectId: string;
  conversationId: string;
  text?: string;
  sessionId?: string;
  toolName?: string;
  targetPath?: string;
  usageMetadata?: ProviderUsageMetadata;
  error?: string;
  raw?: unknown;
}

export interface AgentRunOptions {
  projectId: string;
  projectRoot: string;
  conversationId: string;
  prompt: string;
  contextPreamble: string;
  /** Optional compact delta preamble used when resumeSessionId is already active */
  deltaContextPreamble?: string | null;
  model: string;
  resumeSessionId?: string | null;
  /** Optional per-turn timeout in milliseconds. */
  timeoutMs?: number;
}

export interface AgentTurnResult {
  fullText: string;
  sessionId: string | null;
  usageMetadata: ProviderUsageMetadata | null;
  toolCallsCount: number;
  latencyMs: number;
  composedPromptChars: number;
  usedDeltaContext: boolean;
}

/**
 * Replaceable abstraction over local Gemini CLI communication protocols.
 * Keeps frontend and orchestrator decoupled from whether Gemini CLI communicates
 * via ACP (Agent Communication Protocol) or streaming JSON (`--output-format stream-json`).
 */
export interface GeminiAgentAdapter {
  detectInstallation(): Promise<GeminiCliStatus>;
  setActiveModel(model: string): void;
  sendTurn(options: AgentRunOptions): Promise<AgentTurnResult>;
  cancel(projectId: string): boolean;
  on(event: 'stream', listener: (ev: AgentStreamEvent) => void): this;
  off(event: 'stream', listener: (ev: AgentStreamEvent) => void): this;
}

export const DEFAULT_GEMINI_CLI_MODEL = 'gemini-3.8-flash';

export const DEFAULT_GEMINI_CLI_MODELS: readonly string[] = [
  'gemini-3.8-flash',
  'auto',
  'gemini-helium',
  'gemini-4-neon',
  'gemini-3.5-flash-lite',
];

/**
 * Retired or unavailable Gemini API models that trigger 404 ModelNotFoundError for new/current
 * Gemini CLI users. Automatically mapped to DEFAULT_GEMINI_CLI_MODEL so saved SQLite settings
 * or older conversation records never break live turns.
 */
export const RETIRED_GEMINI_CLI_MODEL_ALIASES: Readonly<Record<string, string>> = {
  'gemini-2.5-pro': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-2.5-flash': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-2.5-flash-lite': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-3-pro-preview': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-2.0-flash': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-2.0-pro': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-2.0-flash-thinking': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-1.5-pro': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-1.5-flash': DEFAULT_GEMINI_CLI_MODEL,
  'gemini-pro': DEFAULT_GEMINI_CLI_MODEL,
};

export function normalizeGeminiCliModel(model?: string | null): string {
  const trimmed = (model ?? '').trim();
  if (!trimmed) {
    return DEFAULT_GEMINI_CLI_MODEL;
  }
  const stripped = trimmed.replace(/^models\//i, '');
  const lower = stripped.toLowerCase();
  if (lower === 'auto') {
    return 'auto';
  }
  if (RETIRED_GEMINI_CLI_MODEL_ALIASES[lower]) {
    return RETIRED_GEMINI_CLI_MODEL_ALIASES[lower];
  }
  if (/^gemini-(?:1\.5|2\.0|2\.5)-/.test(lower)) {
    return DEFAULT_GEMINI_CLI_MODEL;
  }
  return stripped;
}

/**
 * Conservative inline prompt threshold to stay well below Windows CreateProcessW's
 * 32,767-character command-line ceiling (accounting for paths, flags, and quoting).
 */
export const WINDOWS_SAFE_INLINE_PROMPT_MAX_CHARS = 16_000;
export const POSIX_SAFE_INLINE_PROMPT_MAX_CHARS = 32_000;
export const GEMINI_STDIN_PROMPT_DIRECTIVE =
  'Process the full context and user request provided on standard input.';

export const FORBIDDEN_GEMINI_BYPASS_FLAGS = [
  '--yolo',
  '-y',
  '--auto-approve',
  '--dangerously-skip-permissions',
  '--skip-permissions',
  '--bypass-permissions',
] as const;

const GEMINI_VALUE_FLAGS = new Set([
  '--output-format',
  '-o',
  '--model',
  '-m',
  '--resume',
  '-r',
  '--prompt',
  '-p',
]);

/**
 * Security & correctness gate:
 * 1. Rejects any permission-bypass flag before launching Gemini CLI.
 * 2. Prevents combining a positional prompt with `--prompt` / `-p` (which newer Gemini CLI
 *    versions reject with "Cannot use both a positional prompt and the --prompt (-p) flag together").
 */
export function assertSafeGeminiArgs(args: readonly string[]): void {
  let hasPromptFlag = false;
  let hasPositionalArg = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.includes('\0')) {
      throw new Error('Security violation blocked: NUL byte is prohibited in Gemini CLI arguments.');
    }

    const trimmed = arg.trim();
    const lower = trimmed.toLowerCase();

    // Separate `--flag=value` into flag name vs value so normal prompt text inside `--prompt=<text>`
    // is never confused with a CLI flag, while `--approval-mode=yolo` is still strictly rejected.
    const eqIdx = lower.indexOf('=');
    const flagName = eqIdx >= 0 ? lower.slice(0, eqIdx) : lower;
    const isPromptFlagWithValue = flagName === '--prompt' || flagName === '-p';

    if (!isPromptFlagWithValue) {
      for (const forbidden of FORBIDDEN_GEMINI_BYPASS_FLAGS) {
        if (lower === forbidden || lower.startsWith(`${forbidden}=`)) {
          throw new Error(
            `Security violation blocked: forbidden permission-bypass flag "${arg}" is prohibited for Gemini CLI.`,
          );
        }
      }
      if (lower.includes('yolo') && (lower.startsWith('--') || lower.startsWith('-'))) {
        throw new Error(
          `Security violation blocked: permission-bypass flag "${arg}" is prohibited for Gemini CLI.`,
        );
      }
    }

    if (flagName === '--prompt' || flagName === '-p') {
      hasPromptFlag = true;
      if (eqIdx < 0) {
        // Consume next token as the prompt value
        if (i + 1 < args.length) {
          if (args[i + 1].includes('\0')) {
            throw new Error('Security violation blocked: NUL byte is prohibited in Gemini CLI arguments.');
          }
          i += 1;
        }
      }
      continue;
    }

    if (GEMINI_VALUE_FLAGS.has(flagName)) {
      if (eqIdx < 0 && i + 1 < args.length) {
        const val = args[i + 1];
        if (val.includes('\0')) {
          throw new Error('Security violation blocked: NUL byte is prohibited in Gemini CLI arguments.');
        }
        i += 1;
      }
      continue;
    }

    if (trimmed === '--') {
      if (i + 1 < args.length) {
        hasPositionalArg = true;
      }
      break;
    }

    if (!trimmed.startsWith('-')) {
      hasPositionalArg = true;
    }
  }

  if (hasPromptFlag && hasPositionalArg) {
    throw new Error(
      'Invalid Gemini CLI invocation blocked: cannot combine a positional prompt argument with --prompt (-p).',
    );
  }
}

export type GeminiPromptTransport = 'prompt-flag' | 'stdin-with-directive';

export interface BuildGeminiTurnInvocationInput {
  model: string;
  resumeSessionId?: string | null;
  composedPrompt: string;
  platform?: NodeJS.Platform;
  cliVersion?: string | null;
  maxInlinePromptChars?: number;
}

export interface GeminiTurnInvocation {
  args: string[];
  stdinPayload: string | null;
  promptTransport: GeminiPromptTransport;
}

/**
 * Builds deterministic, single-mode headless invocation arguments for `@google/gemini-cli`.
 *
 * Design rationale (verified against `@google/gemini-cli` yargs parser and Issue #14180):
 * - Always uses `--prompt=<value>` (`=` assignment form) rather than `['-p', value]` so prompts
 *   beginning with `-` or `--` are never misparsed by yargs as separate flags.
 * - Never emits a positional prompt alongside `--prompt`, preventing the mutual-exclusion error
 *   "Cannot use both a positional prompt and the --prompt (-p) flag together".
 * - Preserves `--resume <sessionId>` compatibility on both new and resumed turns (pure stdin or
 *   positional prompts fail with `--resume` in affected Gemini CLI versions per Issue #14180).
 * - Automatically switches long prompts exceeding the safe inline CLI threshold to `stdin`
 *   piping paired with a short `--prompt=<directive>` so Windows CreateProcessW's 32,767-char
 *   command-line limit is never exceeded.
 */
export function buildGeminiTurnInvocation(
  input: BuildGeminiTurnInvocationInput,
): GeminiTurnInvocation {
  const rawModel = input.model.trim();
  if (!rawModel) {
    throw new Error('Gemini CLI model identifier must be a non-empty string.');
  }
  if (rawModel.includes('\0')) {
    throw new Error('Security violation blocked: NUL byte is prohibited in Gemini model identifier.');
  }
  const model = normalizeGeminiCliModel(rawModel);

  const resumeSessionId = input.resumeSessionId?.trim() || null;
  if (resumeSessionId && resumeSessionId.includes('\0')) {
    throw new Error('Security violation blocked: NUL byte is prohibited in Gemini session ID.');
  }
  if (input.composedPrompt.includes('\0')) {
    throw new Error('Security violation blocked: NUL byte is prohibited in Gemini prompt.');
  }

  const platform = input.platform ?? process.platform;
  const maxInlineChars =
    input.maxInlinePromptChars ??
    (platform === 'win32' ? WINDOWS_SAFE_INLINE_PROMPT_MAX_CHARS : POSIX_SAFE_INLINE_PROMPT_MAX_CHARS);

  const args: string[] = ['--output-format', 'stream-json'];
  if (model !== 'auto') {
    args.push('--model', model);
  }
  if (resumeSessionId) {
    args.push('--resume', resumeSessionId);
  }

  let stdinPayload: string | null = null;
  let promptTransport: GeminiPromptTransport = 'prompt-flag';

  if (input.composedPrompt.length > maxInlineChars) {
    args.push(`--prompt=${GEMINI_STDIN_PROMPT_DIRECTIVE}`);
    stdinPayload = input.composedPrompt;
    promptTransport = 'stdin-with-directive';
  } else {
    args.push(`--prompt=${input.composedPrompt}`);
  }

  assertSafeGeminiArgs(args);

  return {
    args,
    stdinPayload,
    promptTransport,
  };
}

export interface LocalGeminiCliAdapterOptions {
  explicitExecutablePath?: string | null;
  /** Optional explicit standalone `node.exe` path for Windows JS entrypoints. */
  nodeExecutablePath?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  spawnFn?: typeof spawn;
  existsSync?: (filePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  /** Optional override for inline prompt length threshold before switching to stdin transport. */
  maxInlinePromptChars?: number;
  /** Optional default per-turn timeout in milliseconds. */
  defaultTimeoutMs?: number;
}

export interface ParsedGeminiStreamLine {
  sessionId?: string;
  deltaText?: string;
  toolEvent?: { toolName: string; raw: Record<string, unknown> };
  usageMetadata?: ProviderUsageMetadata;
}

function extractUsageFromRecord(raw: Record<string, unknown>): ProviderUsageMetadata | undefined {
  const candidate = (raw.usageMetadata ?? raw.usage ?? raw.stats ?? raw) as Record<string, unknown>;
  if (!candidate || typeof candidate !== 'object') return undefined;

  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

  const inputTokens = num(
    candidate.input_tokens ?? candidate.promptTokenCount ?? candidate.inputTokens ?? candidate.prompt_tokens,
  );
  const outputTokens = num(
    candidate.output_tokens ?? candidate.candidatesTokenCount ?? candidate.outputTokens ?? candidate.completion_tokens,
  );
  const totalTokens = num(candidate.total_tokens ?? candidate.totalTokenCount ?? candidate.totalTokens);
  const cachedInputTokens = num(
    candidate.cached_tokens ?? candidate.cachedContentTokenCount ?? candidate.cachedInputTokens ?? candidate.cached,
  );
  const cacheReadTokens = num(candidate.cache_read_tokens ?? candidate.cacheReadTokens ?? cachedInputTokens);
  const cacheWriteTokens = num(candidate.cache_write_tokens ?? candidate.cacheWriteTokens);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cachedInputTokens === undefined
  ) {
    return undefined;
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    providerPromptCacheActive: Boolean((cachedInputTokens ?? 0) > 0 || (cacheReadTokens ?? 0) > 0),
  };
}

export function parseGeminiStreamLine(line: string): ParsedGeminiStreamLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const out: ParsedGeminiStreamLine = {};
    if (typeof parsed.session_id === 'string') {
      out.sessionId = parsed.session_id;
    }
    if (parsed.type === 'message' && parsed.role === 'assistant' && typeof parsed.content === 'string') {
      out.deltaText = parsed.content;
    } else if (parsed.type === 'tool_use' && typeof parsed.tool_name === 'string') {
      out.toolEvent = { toolName: parsed.tool_name, raw: parsed };
    }
    const usage = extractUsageFromRecord(parsed);
    if (usage) {
      out.usageMetadata = usage;
    }
    return out;
  } catch {
    return { deltaText: trimmed + '\n' };
  }
}

export class LocalGeminiCliAdapter extends EventEmitter implements GeminiAgentAdapter {
  private activeModel: string = DEFAULT_GEMINI_CLI_MODEL;
  private cachedExecutable: string | null = null;
  private cachedVersion: string | null = null;
  private activeProcesses = new Map<string, ChildProcess>();
  private readonly explicitExecutablePath?: string | null;
  private readonly nodeExecutablePath?: string | null;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly execPath: string;
  private readonly spawnFn: typeof spawn;
  private readonly existsSyncFn: (filePath: string) => boolean;
  private readonly readFileSyncFn: (filePath: string, encoding: BufferEncoding) => string;
  private readonly hasCustomFs: boolean;
  private readonly maxInlinePromptChars?: number;
  private readonly defaultTimeoutMs?: number;

  constructor(options: LocalGeminiCliAdapterOptions = {}) {
    super();
    this.explicitExecutablePath = options.explicitExecutablePath;
    this.nodeExecutablePath = options.nodeExecutablePath;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.execPath = options.execPath ?? process.execPath;
    this.spawnFn = options.spawnFn ?? spawn;
    this.existsSyncFn = options.existsSync ?? fs.existsSync;
    this.readFileSyncFn = options.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
    this.hasCustomFs = Boolean(options.existsSync);
    this.maxInlinePromptChars = options.maxInlinePromptChars;
    this.defaultTimeoutMs = options.defaultTimeoutMs;
  }

  public setActiveModel(model: string): void {
    this.activeModel = normalizeGeminiCliModel(model);
  }

  public getDetectedVersion(): string | null {
    return this.cachedVersion;
  }

  /**
   * Evaluates whether Gemini CLI is restricted from invoking arbitrary local shell/Unity CLI
   * commands outside Workspace approvals.
   *
   * Security rules:
   * - NEVER reads or mutates `~/.gemini/settings.json`.
   * - Only trusts an explicit Workspace-managed isolated policy file (`GAMEDEV_GEMINI_ISOLATED_SETTINGS`)
   *   that explicitly disables shell execution (`disableShellTool: true` or `tools.shell === false`).
   * - Fails closed (`shellRestrictionVerified: false`, `pipelineAgentAllowed: false`) whenever
   *   shell restriction cannot be independently verified.
   */
  public inspectShellRestrictionBoundary(): {
    shellRestrictionVerified: boolean;
    pipelineAgentAllowed: boolean;
    isolatedSettingsPath: string | null;
    securityBoundaryNote: string;
  } {
    const candidate = (this.env.GAMEDEV_GEMINI_ISOLATED_SETTINGS ?? '').trim();
    if (!candidate) {
      return {
        shellRestrictionVerified: false,
        pipelineAgentAllowed: false,
        isolatedSettingsPath: null,
        securityBoundaryNote:
          'Unverified Gemini CLI shell boundary: direct Editor-connected Unity Pipeline agent delegation is disabled (fail-closed) because an Agent with local shell access could invoke `unity` outside Workspace approval gates. GameDev AI Workspace never modifies ~/.gemini/settings.json.',
      };
    }

    const resolvedCandidate = path.resolve(candidate);
    const userHomeSettings = path.resolve(os.homedir(), '.gemini', 'settings.json');
    const isSameAsHomeSettings =
      this.platform === 'win32'
        ? resolvedCandidate.toLowerCase() === userHomeSettings.toLowerCase()
        : resolvedCandidate === userHomeSettings;

    if (isSameAsHomeSettings) {
      return {
        shellRestrictionVerified: false,
        pipelineAgentAllowed: false,
        isolatedSettingsPath: null,
        securityBoundaryNote:
          'Blocked: GAMEDEV_GEMINI_ISOLATED_SETTINGS must point to an isolated Workspace-managed policy file, never ~/.gemini/settings.json.',
      };
    }

    try {
      if (!this.existsSyncFn(resolvedCandidate)) {
        return {
          shellRestrictionVerified: false,
          pipelineAgentAllowed: false,
          isolatedSettingsPath: resolvedCandidate,
          securityBoundaryNote:
            'Isolated Gemini CLI policy file does not exist; shell restriction is UNVERIFIED and direct Pipeline agent delegation remains disabled.',
        };
      }
      const parsed = JSON.parse(this.readFileSyncFn(resolvedCandidate, 'utf8')) as Record<string, unknown>;
      const tools = parsed.tools && typeof parsed.tools === 'object' ? (parsed.tools as Record<string, unknown>) : null;
      const shellDisabled =
        parsed.disableShellTool === true ||
        (tools !== null && (tools.shell === false || tools.run_shell_command === false));
      const yoloDisabled = parsed.approvalMode !== 'yolo' && parsed.yolo !== true;

      if (shellDisabled && yoloDisabled) {
        return {
          shellRestrictionVerified: true,
          pipelineAgentAllowed: true,
          isolatedSettingsPath: resolvedCandidate,
          securityBoundaryNote:
            'Isolated Workspace-managed Gemini CLI policy verified with shell execution disabled and non-yolo approval posture.',
        };
      }

      return {
        shellRestrictionVerified: false,
        pipelineAgentAllowed: false,
        isolatedSettingsPath: resolvedCandidate,
        securityBoundaryNote:
          'Isolated Gemini CLI policy does not disable shell execution; direct Pipeline agent delegation remains blocked (fail-closed).',
      };
    } catch {
      return {
        shellRestrictionVerified: false,
        pipelineAgentAllowed: false,
        isolatedSettingsPath: resolvedCandidate,
        securityBoundaryNote:
          'Failed to parse isolated Gemini CLI policy file; failing closed with direct Pipeline agent delegation disabled.',
      };
    }
  }

  public async detectInstallation(): Promise<GeminiCliStatus> {
    const boundary = this.inspectShellRestrictionBoundary();
    const executable = await this.locateGeminiBinary();
    if (!executable) {
      this.cachedExecutable = null;
      this.cachedVersion = null;
      return {
        runtime: 'electron-desktop',
        installed: false,
        executablePath: null,
        version: null,
        authenticated: false,
        authMessage: 'Gemini CLI executable was not found in PATH or standard npm global directories.',
        activeModel: this.activeModel,
        availableModels: [...DEFAULT_GEMINI_CLI_MODELS],
        transportMode: 'unavailable',
        activeSessionId: null,
        isRunning: this.activeProcesses.size > 0,
        ...boundary,
      };
    }

    this.cachedExecutable = executable;
    const versionRes = await this.runSimple(executable, ['--version'], 6000);
    const version = versionRes.exitCode === 0 ? versionRes.stdout.trim() : null;
    this.cachedVersion = version;

    // Inspect local Gemini CLI auth state (~/.gemini/oauth_creds.json or GEMINI_API_KEY in user shell)
    // without reading or storing any credential contents in our app database.
    const authCheck = this.detectLocalAuthPresence();

    return {
      runtime: 'electron-desktop',
      installed: true,
      executablePath: executable,
      version,
      authenticated: authCheck.authenticated,
      authMessage: authCheck.message,
      activeModel: this.activeModel,
      availableModels: [...DEFAULT_GEMINI_CLI_MODELS],
      transportMode: 'stream-json',
      activeSessionId: null,
      isRunning: this.activeProcesses.size > 0,
      ...boundary,
    };
  }

  /**
   * Executes a persistent conversational turn against the user's locally installed Gemini CLI.
   * Strictly prohibits `--yolo` or auto-approve flags: Gemini operates in read/propose mode
   * and returns structured change proposals that must pass the workspace Approval Gate.
   */
  public async sendTurn(options: AgentRunOptions): Promise<AgentTurnResult> {
    const executable = this.cachedExecutable ?? (await this.locateGeminiBinary());
    if (!executable) {
      throw new Error(
        'Local Gemini CLI was not found. Install @google/gemini-cli and sign in with `gemini` in Windows Terminal.',
      );
    }

    if (this.activeProcesses.has(options.projectId)) {
      throw new Error('An agent task is already running for this project. Cancel it before starting a new turn.');
    }

    const usedDeltaContext = Boolean(options.resumeSessionId && options.deltaContextPreamble);
    const activePreamble = usedDeltaContext ? String(options.deltaContextPreamble) : options.contextPreamble;
    const composedPrompt = activePreamble
      ? `${activePreamble}\n\nUser request:\n${options.prompt}`
      : options.prompt;
    const startedAt = Date.now();

    // Build safe single-mode CLI args (NEVER pass --yolo, --approval-mode=yolo, or combine positional + -p)
    const invocation = buildGeminiTurnInvocation({
      model: normalizeGeminiCliModel(options.model || this.activeModel),
      resumeSessionId: options.resumeSessionId,
      composedPrompt,
      platform: this.platform,
      cliVersion: this.cachedVersion,
      maxInlinePromptChars: this.maxInlinePromptChars,
    });

    const spawnSpec = buildWindowsSpawnSpec(executable, invocation.args, {
      platform: this.platform,
      execPath: this.execPath,
      env: this.env,
      existsSync: this.existsSyncFn,
      nodeExecutablePath: this.nodeExecutablePath,
      preferStandaloneNode: true,
      guardElectronRunAsNodeArgv: true,
      resolveScript: (cmdPath) =>
        resolveWindowsCmdEntrypoint(cmdPath, {
          readFileSync: this.readFileSyncFn,
          existsSync: this.existsSyncFn,
        }),
    });

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise((resolve, reject) => {
      const child = this.spawnFn(spawnSpec.command, spawnSpec.args, {
        cwd: options.projectRoot,
        shell: false,
        windowsHide: true,
        env: spawnSpec.env,
        ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });

      this.activeProcesses.set(options.projectId, child);
      this.emit('stream', {
        type: 'status',
        projectId: options.projectId,
        conversationId: options.conversationId,
        text: 'Running local Gemini CLI session...',
      } satisfies AgentStreamEvent);

      // Deliver stdin payload for long prompts or close stdin immediately so non-TTY
      // Gemini CLI never hangs waiting for stdin EOF.
      if (child.stdin) {
        child.stdin.on('error', () => {
          // Child may exit before consuming stdin (EPIPE); handled by close/error handlers.
        });
        if (invocation.stdinPayload !== null) {
          child.stdin.write(invocation.stdinPayload, 'utf8');
        }
        child.stdin.end();
      }

      let buffer = '';
      let fullText = '';
      let discoveredSessionId: string | null = options.resumeSessionId?.trim() || null;
      let latestUsage: ProviderUsageMetadata | null = null;
      let toolCallsCount = 0;
      let stderrText = '';
      let settled = false;
      let timedOut = false;

      const timer =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? setTimeout(() => {
              if (settled) return;
              timedOut = true;
              settled = true;
              try {
                child.kill('SIGTERM');
              } catch {
                // Process may already have exited
              }
              this.activeProcesses.delete(options.projectId);
              const message = `Gemini CLI timed out after ${timeoutMs}ms`;
              this.emit('stream', {
                type: 'error',
                projectId: options.projectId,
                conversationId: options.conversationId,
                error: message,
              } satisfies AgentStreamEvent);
              reject(new Error(message));
            }, timeoutMs)
          : null;

      const clearTurnTimer = () => {
        if (timer) clearTimeout(timer);
      };

      const processLine = (line: string) => {
        const parsedLine = parseGeminiStreamLine(line);
        if (!parsedLine) return;

        if (parsedLine.sessionId) {
          discoveredSessionId = parsedLine.sessionId;
          this.emit('stream', {
            type: 'session',
            projectId: options.projectId,
            conversationId: options.conversationId,
            sessionId: discoveredSessionId,
          } satisfies AgentStreamEvent);
        }
        if (parsedLine.deltaText) {
          fullText += parsedLine.deltaText;
          this.emit('stream', {
            type: 'delta',
            projectId: options.projectId,
            conversationId: options.conversationId,
            text: parsedLine.deltaText,
          } satisfies AgentStreamEvent);
        }
        if (parsedLine.toolEvent) {
          toolCallsCount += 1;
          this.emit('stream', {
            type: 'tool_event',
            projectId: options.projectId,
            conversationId: options.conversationId,
            toolName: parsedLine.toolEvent.toolName,
            raw: parsedLine.toolEvent.raw,
          } satisfies AgentStreamEvent);
        }
        if (parsedLine.usageMetadata) {
          latestUsage = parsedLine.usageMetadata;
          this.emit('stream', {
            type: 'usage',
            projectId: options.projectId,
            conversationId: options.conversationId,
            usageMetadata: parsedLine.usageMetadata,
          } satisfies AgentStreamEvent);
        }
      };

      child.stdout.on('data', (chunk) => {
        buffer += String(chunk);
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrText += String(chunk);
      });

      child.on('error', (err) => {
        clearTurnTimer();
        this.activeProcesses.delete(options.projectId);
        if (settled) return;
        settled = true;
        this.emit('stream', {
          type: 'error',
          projectId: options.projectId,
          conversationId: options.conversationId,
          error: err.message,
        } satisfies AgentStreamEvent);
        reject(err);
      });

      child.on('close', (code) => {
        clearTurnTimer();
        this.activeProcesses.delete(options.projectId);
        if (settled || timedOut) return;
        settled = true;
        // Flush any remaining partial line that did not end with a newline
        if (buffer.trim()) {
          processLine(buffer);
          buffer = '';
        }
        const latencyMs = Math.max(1, Date.now() - startedAt);
        if (code === 0) {
          this.emit('stream', {
            type: 'done',
            projectId: options.projectId,
            conversationId: options.conversationId,
            sessionId: discoveredSessionId ?? undefined,
            usageMetadata: latestUsage ?? undefined,
          } satisfies AgentStreamEvent);
          resolve({
            fullText: fullText.trim(),
            sessionId: discoveredSessionId,
            usageMetadata: latestUsage,
            toolCallsCount,
            latencyMs,
            composedPromptChars: composedPrompt.length,
            usedDeltaContext,
          });
        } else {
          const rawMessage = stderrText.trim() || `Gemini CLI exited with code ${code}`;
          const message =
            /ModelNotFoundError|is no longer available/i.test(rawMessage)
              ? `${rawMessage}\n\nTip: Select "${DEFAULT_GEMINI_CLI_MODEL}" or "auto" in the Gemini Agent model dropdown.`
              : rawMessage;
          this.emit('stream', {
            type: 'error',
            projectId: options.projectId,
            conversationId: options.conversationId,
            error: message,
          } satisfies AgentStreamEvent);
          reject(new Error(message));
        }
      });
    });
  }

  public cancel(projectId: string): boolean {
    const proc = this.activeProcesses.get(projectId);
    if (!proc) return false;
    proc.kill('SIGTERM');
    this.activeProcesses.delete(projectId);
    return true;
  }

  public cancelAll(): number {
    let cancelled = 0;
    for (const [projectId, proc] of this.activeProcesses.entries()) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Process may already have exited
      }
      this.activeProcesses.delete(projectId);
      cancelled++;
    }
    return cancelled;
  }

  private async locateGeminiBinary(): Promise<string | null> {
    const configured = this.explicitExecutablePath?.trim() || this.env.GAMEDEV_GEMINI_BIN?.trim();
    if (configured) {
      if (!this.hasCustomFs && this.platform !== process.platform) {
        return configured;
      }
      if (this.existsSyncFn(configured)) {
        return configured;
      }
      return null;
    }

    const isWindows = this.platform === 'win32';
    const lookupCmd = isWindows ? 'where' : 'which';
    const res = await this.runSimple(lookupCmd, ['gemini'], 4000);
    if (res.exitCode === 0 && res.stdout.trim()) {
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const requireExists = this.hasCustomFs || this.platform === process.platform;
      const selected = selectPreferredWindowsExecutable(lines, {
        platform: this.platform,
        existsSync: this.existsSyncFn,
        requireExists,
        rejectExtensionlessOnWindows: true,
      });
      if (selected) return selected;
    }

    if (isWindows) {
      const pathApi = path.win32;
      const fallbackCandidates: string[] = [];
      if (this.env.APPDATA) {
        fallbackCandidates.push(pathApi.join(this.env.APPDATA, 'npm', 'gemini.exe'));
        fallbackCandidates.push(pathApi.join(this.env.APPDATA, 'npm', 'gemini.cmd'));
      }
      if (this.env.LOCALAPPDATA) {
        fallbackCandidates.push(pathApi.join(this.env.LOCALAPPDATA, 'npm', 'gemini.exe'));
        fallbackCandidates.push(pathApi.join(this.env.LOCALAPPDATA, 'npm', 'gemini.cmd'));
      }
      if (this.env.USERPROFILE) {
        fallbackCandidates.push(pathApi.join(this.env.USERPROFILE, '.local', 'bin', 'gemini.exe'));
      }
      const selectedFallback = selectPreferredWindowsExecutable(fallbackCandidates, {
        platform: 'win32',
        existsSync: this.existsSyncFn,
        requireExists: true,
        rejectExtensionlessOnWindows: true,
      });
      if (selectedFallback) return selectedFallback;
    }
    return null;
  }

  private detectLocalAuthPresence(): { authenticated: boolean; message: string } {
    const home = os.homedir();
    const oauthCreds = path.join(home, '.gemini', 'oauth_creds.json');
    const settingsJson = path.join(home, '.gemini', 'settings.json');

    if (fs.existsSync(oauthCreds)) {
      return {
        authenticated: true,
        message: 'Authenticated via existing local Gemini CLI OAuth session (~/.gemini).',
      };
    }
    if (this.env.GEMINI_API_KEY || this.env.GOOGLE_CLOUD_PROJECT) {
      return {
        authenticated: true,
        message: 'Authenticated via local environment configuration.',
      };
    }
    if (fs.existsSync(settingsJson)) {
      return {
        authenticated: true,
        message: 'Local Gemini CLI configuration detected (~/.gemini/settings.json).',
      };
    }
    return {
      authenticated: false,
      message: 'Gemini CLI detected, but no active local login was found. Run `gemini` once in your terminal to sign in.',
    };
  }

  private runSimple(command: string, args: string[], timeoutMs: number): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let spawnSpec;
      try {
        spawnSpec = buildWindowsSpawnSpec(command, args, {
          platform: this.platform,
          execPath: this.execPath,
          env: this.env,
          existsSync: this.existsSyncFn,
          nodeExecutablePath: this.nodeExecutablePath,
          preferStandaloneNode: true,
          guardElectronRunAsNodeArgv: true,
          resolveScript: (cmdPath) =>
            resolveWindowsCmdEntrypoint(cmdPath, {
              readFileSync: this.readFileSyncFn,
              existsSync: this.existsSyncFn,
            }),
        });
      } catch (err) {
        resolve({
          exitCode: -1,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const child = this.spawnFn(spawnSpec.command, spawnSpec.args, {
        shell: false,
        windowsHide: true,
        env: spawnSpec.env,
        ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      child.stdin?.end();
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        resolve({ exitCode: -1, stdout, stderr: 'Timed out' });
      }, timeoutMs);

      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ exitCode: -1, stdout, stderr: err.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  }
}
