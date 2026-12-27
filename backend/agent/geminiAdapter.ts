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

const DEFAULT_MODELS = ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview'];

export const FORBIDDEN_GEMINI_BYPASS_FLAGS = [
  '--yolo',
  '-y',
  '--auto-approve',
  '--dangerously-skip-permissions',
  '--skip-permissions',
  '--bypass-permissions',
] as const;

/**
 * Security gate: rejects any permission-bypass flag before launching Gemini CLI.
 */
export function assertSafeGeminiArgs(args: readonly string[]): void {
  for (const arg of args) {
    const lower = arg.trim().toLowerCase();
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
}

export interface LocalGeminiCliAdapterOptions {
  explicitExecutablePath?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  spawnFn?: typeof spawn;
  existsSync?: (filePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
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
  private activeModel = 'gemini-2.5-pro';
  private cachedExecutable: string | null = null;
  private activeProcesses = new Map<string, ChildProcess>();
  private readonly explicitExecutablePath?: string | null;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly execPath: string;
  private readonly spawnFn: typeof spawn;
  private readonly existsSyncFn: (filePath: string) => boolean;
  private readonly readFileSyncFn: (filePath: string, encoding: BufferEncoding) => string;
  private readonly hasCustomFs: boolean;

  constructor(options: LocalGeminiCliAdapterOptions = {}) {
    super();
    this.explicitExecutablePath = options.explicitExecutablePath;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.execPath = options.execPath ?? process.execPath;
    this.spawnFn = options.spawnFn ?? spawn;
    this.existsSyncFn = options.existsSync ?? fs.existsSync;
    this.readFileSyncFn = options.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
    this.hasCustomFs = Boolean(options.existsSync);
  }

  public setActiveModel(model: string): void {
    this.activeModel = model;
  }

  public async detectInstallation(): Promise<GeminiCliStatus> {
    const executable = await this.locateGeminiBinary();
    if (!executable) {
      return {
        runtime: 'electron-desktop',
        installed: false,
        executablePath: null,
        version: null,
        authenticated: false,
        authMessage: 'Gemini CLI executable was not found in PATH or standard npm global directories.',
        activeModel: this.activeModel,
        availableModels: DEFAULT_MODELS,
        transportMode: 'unavailable',
        activeSessionId: null,
        isRunning: this.activeProcesses.size > 0,
      };
    }

    this.cachedExecutable = executable;
    const versionRes = await this.runSimple(executable, ['--version'], 6000);
    const version = versionRes.exitCode === 0 ? versionRes.stdout.trim() : null;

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
      availableModels: DEFAULT_MODELS,
      transportMode: 'stream-json',
      activeSessionId: null,
      isRunning: this.activeProcesses.size > 0,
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
    const composedPrompt = `${activePreamble}\n\nUser request:\n${options.prompt}`;
    const startedAt = Date.now();

    // Build safe CLI args (NEVER pass --yolo, --approval-mode=yolo, or shell expansion)
    const args: string[] = [
      '--output-format',
      'stream-json',
      '--model',
      options.model || this.activeModel,
    ];
    if (options.resumeSessionId) {
      args.push('--resume', options.resumeSessionId);
    }
    args.push('-p', composedPrompt);
    assertSafeGeminiArgs(args);

    const spawnSpec = buildWindowsSpawnSpec(executable, args, {
      platform: this.platform,
      execPath: this.execPath,
      env: this.env,
      resolveScript: (cmdPath) =>
        resolveWindowsCmdEntrypoint(cmdPath, {
          readFileSync: this.readFileSyncFn,
          existsSync: this.existsSyncFn,
        }),
    });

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

      let buffer = '';
      let fullText = '';
      let discoveredSessionId: string | null = options.resumeSessionId ?? null;
      let latestUsage: ProviderUsageMetadata | null = null;
      let toolCallsCount = 0;
      let stderrText = '';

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
        this.activeProcesses.delete(options.projectId);
        this.emit('stream', {
          type: 'error',
          projectId: options.projectId,
          conversationId: options.conversationId,
          error: err.message,
        } satisfies AgentStreamEvent);
        reject(err);
      });

      child.on('close', (code) => {
        // Flush any remaining partial line that did not end with a newline
        if (buffer.trim()) {
          processLine(buffer);
          buffer = '';
        }
        this.activeProcesses.delete(options.projectId);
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
          const message = stderrText.trim() || `Gemini CLI exited with code ${code}`;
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
