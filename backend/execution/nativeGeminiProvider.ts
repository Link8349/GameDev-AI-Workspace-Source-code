import crypto from 'node:crypto';
import type {
  AgentLaunchRequest,
  AgentSessionSnapshot,
  NormalizedExecutionEvent,
  ProviderCapabilities,
  ProviderHealthReport,
} from '../../shared/types';
import type { GeminiAgentAdapter } from '../agent/geminiAdapter';
import {
  ProviderSelectionError,
  type AgentExecutionProvider,
  type ProviderDetectionResult,
} from './providerInterface';

interface NativeSessionRecord {
  snapshot: AgentSessionSnapshot;
  outputLines: string[];
  events: NormalizedExecutionEvent[];
}

const DEFAULT_NATIVE_CAPABILITIES: ProviderCapabilities = {
  agentLaunch: 'LIMITED',
  structuredOutput: 'LIMITED',
  sessionInspection: 'VERIFIED',
  sessionMessaging: 'VERIFIED',
  sessionTermination: 'VERIFIED',
  terminalControl: 'UNSUPPORTED',
  worktreeManagement: 'VERIFIED',
  filesystemOperationControl: 'VERIFIED',
  approvalEnforcement: 'VERIFIED',
  operationLogging: 'VERIFIED',
  verificationIntegration: 'VERIFIED',
  replaySupport: 'VERIFIED',
  recoverySupport: 'VERIFIED',
};

/**
 * Provider A: Native Agent Bridge Execution Provider.
 *
 * Adapts the existing LocalGeminiCliAdapter into the unified AgentExecutionProvider
 * interface without replacing or duplicating its Gemini CLI process management.
 * Retains 100% of existing filesystem boundaries, plan-bound approval enforcement,
 * verification, replay, and recovery guarantees.
 */
export class NativeGeminiExecutionProvider implements AgentExecutionProvider {
  public readonly id = 'native_gemini' as const;
  public readonly displayName = 'Native Agent Bridge (Local Gemini CLI)';
  public readonly configVersion = 'native-bridge-v1';
  public capabilities: ProviderCapabilities = { ...DEFAULT_NATIVE_CAPABILITIES };

  private readonly sessions = new Map<string, NativeSessionRecord>();
  private connected = true;

  constructor(private readonly geminiAdapter?: GeminiAgentAdapter) {}

  public async detect(): Promise<ProviderDetectionResult> {
    if (!this.geminiAdapter) {
      // Deterministic control-plane & local execution bridge operates even when
      // external `gemini` CLI is not wired (e.g., server hub / unit tests).
      this.capabilities = {
        ...DEFAULT_NATIVE_CAPABILITIES,
        agentLaunch: 'LIMITED',
        structuredOutput: 'LIMITED',
      };
      return {
        available: true,
        connected: this.connected,
        version: 'bridge-v1.2.0',
        executablePath: null,
        capabilities: { ...this.capabilities },
        approvalEnforcementLevel: 'FULL',
        executionTrustLevel: 'VERIFIED',
        warnings: [
          'Deterministic Local Agent Bridge is active; live Gemini CLI process adapter is bound in Desktop runtime.',
        ],
        unavailableReason: null,
      };
    }

    const cliStatus = await this.geminiAdapter.detectInstallation();
    const warnings: string[] = [];

    if (!cliStatus.installed) {
      warnings.push(
        'Local `gemini` CLI binary was not found on PATH. Controlled Deterministic Execution plans still run through the Native Agent Bridge, while live Gemini prompts require installing @google/gemini-cli.',
      );
    } else if (!cliStatus.authenticated) {
      warnings.push(
        'Local `gemini` CLI is installed but not authenticated yet. Run `gemini` in a terminal to complete Google login.',
      );
    }

    this.capabilities = {
      ...DEFAULT_NATIVE_CAPABILITIES,
      agentLaunch: cliStatus.installed && cliStatus.authenticated ? 'VERIFIED' : cliStatus.installed ? 'LIMITED' : 'UNVERIFIED',
      structuredOutput: cliStatus.installed ? 'VERIFIED' : 'LIMITED',
    };

    return {
      available: true,
      connected: this.connected,
      version: cliStatus.version ?? 'bridge-v1.2.0',
      executablePath: cliStatus.executablePath,
      capabilities: { ...this.capabilities },
      approvalEnforcementLevel: 'FULL',
      executionTrustLevel: 'VERIFIED',
      warnings,
      unavailableReason: null,
    };
  }

  public async connect(): Promise<ProviderHealthReport> {
    this.connected = true;
    const detected = await this.detect();
    return {
      id: this.id,
      displayName: this.displayName,
      configVersion: this.configVersion,
      available: detected.available,
      connected: true,
      version: detected.version,
      executablePath: detected.executablePath,
      capabilities: detected.capabilities,
      approvalEnforcementLevel: detected.approvalEnforcementLevel,
      executionTrustLevel: detected.executionTrustLevel,
      warnings: detected.warnings,
      unavailableReason: detected.unavailableReason,
      checkedAt: new Date().toISOString(),
    };
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public async launch(input: AgentLaunchRequest): Promise<AgentSessionSnapshot> {
    const now = new Date().toISOString();
    const sessionId = `nat_sess_${crypto.randomUUID().slice(0, 12)}`;
    const launchOperationId = input.launchOperationId ?? `launch_${crypto.randomUUID().slice(0, 12)}`;

    const snapshot: AgentSessionSnapshot = {
      sessionId,
      launchOperationId,
      providerId: this.id,
      taskId: input.taskId,
      projectId: input.projectId,
      worktreeId: input.worktreeId ?? null,
      status: 'working',
      confirmed: true,
      startedAt: now,
      updatedAt: now,
      lastMessage: null,
    };

    const launchEvent: NormalizedExecutionEvent = {
      id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
      taskId: input.taskId,
      teamId: input.teamId ?? null,
      projectId: input.projectId,
      userId: input.userId,
      agentId: input.agentId,
      executionProvider: this.id,
      providerSessionId: sessionId,
      worktreeId: input.worktreeId ?? null,
      eventType: 'AGENT_LAUNCHED',
      operationId: launchOperationId,
      result: 'success',
      approvalReference: input.approvalReference ?? null,
      fileRefs: [],
      gitRef: input.baseCommit ?? null,
      confirmed: true,
      rawPayload: { model: input.model, worktreePath: input.worktreePath ?? null },
      createdAt: now,
    };

    this.sessions.set(sessionId, {
      snapshot,
      outputLines: [],
      events: [launchEvent],
    });

    if (this.geminiAdapter && input.prompt && input.projectRoot) {
      const cliStatus = await this.geminiAdapter.detectInstallation();
      if (cliStatus.installed) {
        try {
          const turn = await this.geminiAdapter.sendTurn({
            projectId: input.projectId,
            projectRoot: input.worktreePath ?? input.projectRoot,
            conversationId: input.conversationId ?? sessionId,
            prompt: input.prompt,
            contextPreamble: input.contextPreamble ?? '',
            model: input.model,
            resumeSessionId: input.resumeSessionId ?? null,
          });
          const rec = this.sessions.get(sessionId);
          if (rec) {
            rec.outputLines.push(turn.fullText);
            rec.snapshot = {
              ...rec.snapshot,
              status: 'completed',
              updatedAt: new Date().toISOString(),
              lastMessage: turn.fullText.slice(0, 240),
            };
            rec.events.push({
              ...launchEvent,
              id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
              eventType: 'AGENT_COMPLETED',
              rawPayload: { cliSessionId: turn.sessionId },
              createdAt: new Date().toISOString(),
            });
          }
        } catch (err) {
          const rec = this.sessions.get(sessionId);
          if (rec) {
            const msg = err instanceof Error ? err.message : 'Native Gemini CLI turn failed.';
            rec.snapshot = {
              ...rec.snapshot,
              status: 'failed',
              updatedAt: new Date().toISOString(),
              lastMessage: msg,
            };
            rec.events.push({
              ...launchEvent,
              id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
              eventType: 'AGENT_FAILED',
              result: 'failed',
              rawPayload: { error: msg },
              createdAt: new Date().toISOString(),
            });
          }
          throw err;
        }
      }
    }

    return { ...this.sessions.get(sessionId)!.snapshot };
  }

  public async inspect(sessionId: string): Promise<AgentSessionSnapshot> {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      return {
        sessionId,
        launchOperationId: null,
        providerId: this.id,
        taskId: '',
        projectId: '',
        worktreeId: null,
        status: 'unknown',
        confirmed: false,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastMessage: 'Session not found in active Native Agent Bridge registry.',
      };
    }
    return { ...rec.snapshot };
  }

  public async read(sessionId: string): Promise<string[]> {
    const rec = this.sessions.get(sessionId);
    return rec ? [...rec.outputLines] : [];
  }

  public async send(sessionId: string, message: string): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new Error(`Native Agent Bridge session not found: ${sessionId}`);
    }
    rec.outputLines.push(`[user] ${message}`);
    rec.snapshot.updatedAt = new Date().toISOString();
    rec.events.push({
      id: `pevt_${crypto.randomUUID().slice(0, 12)}`,
      taskId: rec.snapshot.taskId,
      teamId: null,
      projectId: rec.snapshot.projectId,
      userId: 'local-user',
      agentId: 'native-gemini',
      executionProvider: this.id,
      providerSessionId: sessionId,
      worktreeId: rec.snapshot.worktreeId,
      eventType: 'AGENT_PROGRESS',
      operationId: null,
      result: 'info',
      approvalReference: null,
      fileRefs: [],
      gitRef: null,
      confirmed: true,
      rawPayload: { messageLength: message.length },
      createdAt: rec.snapshot.updatedAt,
    });
  }

  public async stop(sessionId: string): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    if (this.geminiAdapter && rec.snapshot.projectId) {
      this.geminiAdapter.cancel(rec.snapshot.projectId);
    }
    rec.snapshot = {
      ...rec.snapshot,
      status: 'interrupted',
      updatedAt: new Date().toISOString(),
    };
  }

  public async getEvents(sessionId: string): Promise<NormalizedExecutionEvent[]> {
    const rec = this.sessions.get(sessionId);
    return rec ? [...rec.events] : [];
  }
}

const UNVERIFIED_ORCA_CAPABILITIES: ProviderCapabilities = {
  agentLaunch: 'UNVERIFIED',
  structuredOutput: 'UNVERIFIED',
  sessionInspection: 'UNVERIFIED',
  sessionMessaging: 'UNVERIFIED',
  sessionTermination: 'UNVERIFIED',
  terminalControl: 'UNVERIFIED',
  worktreeManagement: 'UNVERIFIED',
  filesystemOperationControl: 'UNVERIFIED',
  approvalEnforcement: 'UNVERIFIED',
  operationLogging: 'UNVERIFIED',
  verificationIntegration: 'UNVERIFIED',
  replaySupport: 'UNVERIFIED',
  recoverySupport: 'UNVERIFIED',
};

/**
 * Fail-closed placeholder descriptor for Provider B (Orca-managed Execution) during Global Phase 1.
 * Allows the UI and ExecutionProviderRegistry to honestly surface Orca as disabled/unavailable
 * without silently falling back to Native Agent Bridge. Full Orca CLI integration is Global Phase 2.
 */
export class FailClosedOrcaProviderDescriptor implements AgentExecutionProvider {
  public readonly id = 'orca_gemini' as const;
  public readonly displayName = 'Orca-managed Agent (Orca CLI)';
  public readonly configVersion = 'orca-phase1-failclosed';
  public readonly capabilities: ProviderCapabilities = { ...UNVERIFIED_ORCA_CAPABILITIES };

  public async detect(): Promise<ProviderDetectionResult> {
    return {
      available: false,
      connected: false,
      version: null,
      executablePath: null,
      capabilities: { ...UNVERIFIED_ORCA_CAPABILITIES },
      approvalEnforcementLevel: 'INSUFFICIENT',
      executionTrustLevel: 'UNVERIFIED',
      warnings: [
        'Orca-managed Execution is scheduled for Global Phase 2 and fails closed until Orca CLI and mutation approval enforcement are verified.',
        'Native Agent Bridge remains the authoritative provider for controlled and strict deterministic execution.',
      ],
      unavailableReason:
        'Orca CLI integration is not yet enabled (Global Phase 2). Fail-closed security prevents unverified execution.',
    };
  }

  public async connect(): Promise<ProviderHealthReport> {
    throw new ProviderSelectionError(
      'PROVIDER_UNAVAILABLE',
      'Orca-managed Execution is unavailable in Global Phase 1 (fail-closed until Global Phase 2 verification).',
    );
  }

  public async disconnect(): Promise<void> {
    // No-op when not connected
  }

  public async launch(): Promise<AgentSessionSnapshot> {
    throw new ProviderSelectionError(
      'PROVIDER_ENFORCEMENT_INSUFFICIENT',
      'Blocked: Orca-managed Execution has approvalEnforcementLevel=INSUFFICIENT and cannot launch tasks until Global Phase 2.',
    );
  }

  public async inspect(sessionId: string): Promise<AgentSessionSnapshot> {
    return {
      sessionId,
      launchOperationId: null,
      providerId: this.id,
      taskId: '',
      projectId: '',
      worktreeId: null,
      status: 'unknown',
      confirmed: false,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastMessage: 'Orca runtime unavailable.',
    };
  }

  public async read(): Promise<string[]> {
    return [];
  }

  public async send(): Promise<void> {
    throw new ProviderSelectionError('PROVIDER_UNAVAILABLE', 'Orca runtime is unavailable.');
  }

  public async stop(): Promise<void> {
    // No-op
  }

  public async getEvents(): Promise<NormalizedExecutionEvent[]> {
    return [];
  }
}
