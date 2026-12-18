import type {
  AgentLaunchRequest,
  AgentSessionSnapshot,
  ApprovalEnforcementLevel,
  ExecutionMode,
  ExecutionProviderId,
  ExecutionTrustLevel,
  NormalizedExecutionEvent,
  ProviderCapabilities,
  ProviderHealthReport,
} from '../../shared/types';

export interface ProviderDetectionResult {
  available: boolean;
  connected: boolean;
  version: string | null;
  executablePath: string | null;
  capabilities: ProviderCapabilities;
  approvalEnforcementLevel: ApprovalEnforcementLevel;
  executionTrustLevel: ExecutionTrustLevel;
  warnings: string[];
  unavailableReason: string | null;
}

/**
 * Common provider-independent contract for all AI agent execution providers
 * operating under GameDev AI Workspace's single Deterministic Control Plane.
 *
 * Neither provider is authorized to bypass task contracts, plan-bound approvals,
 * path boundaries, verification, replay, or recovery.
 */
export interface AgentExecutionProvider {
  readonly id: ExecutionProviderId;
  readonly displayName: string;
  readonly configVersion: string;
  readonly capabilities: ProviderCapabilities;

  detect(): Promise<ProviderDetectionResult>;
  connect(): Promise<ProviderHealthReport>;
  disconnect(): Promise<void>;
  launch(input: AgentLaunchRequest): Promise<AgentSessionSnapshot>;
  inspect(sessionId: string): Promise<AgentSessionSnapshot>;
  read(sessionId: string): Promise<string[]>;
  send(sessionId: string, message: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  getEvents(sessionId: string): Promise<NormalizedExecutionEvent[]>;
}

export class ProviderSelectionError extends Error {
  public readonly code:
    | 'PROVIDER_NOT_FOUND'
    | 'PROVIDER_UNAVAILABLE'
    | 'PROVIDER_ENFORCEMENT_INSUFFICIENT'
    | 'PROVIDER_SWITCH_BLOCKED';

  constructor(code: ProviderSelectionError['code'], message: string) {
    super(message);
    this.name = 'ProviderSelectionError';
    this.code = code;
  }
}

/**
 * Central registry managing execution providers, live capability discovery,
 * health reporting, and fail-closed provider selection checks.
 * Never silently falls back to another provider when the selected provider is unavailable.
 */
export class ExecutionProviderRegistry {
  private readonly providers = new Map<ExecutionProviderId, AgentExecutionProvider>();
  private readonly latestHealth = new Map<ExecutionProviderId, ProviderHealthReport>();

  public register(provider: AgentExecutionProvider): void {
    this.providers.set(provider.id, provider);
  }

  public get(providerId: ExecutionProviderId): AgentExecutionProvider | undefined {
    return this.providers.get(providerId);
  }

  public list(): AgentExecutionProvider[] {
    return Array.from(this.providers.values());
  }

  public async checkProviderHealth(providerId: ExecutionProviderId): Promise<ProviderHealthReport> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new ProviderSelectionError('PROVIDER_NOT_FOUND', `Unknown execution provider: ${providerId}`);
    }

    const detected = await provider.detect();
    const report: ProviderHealthReport = {
      id: provider.id,
      displayName: provider.displayName,
      configVersion: provider.configVersion,
      available: detected.available,
      connected: detected.connected,
      version: detected.version,
      executablePath: detected.executablePath,
      capabilities: detected.capabilities,
      approvalEnforcementLevel: detected.approvalEnforcementLevel,
      executionTrustLevel: detected.executionTrustLevel,
      warnings: detected.warnings,
      unavailableReason: detected.unavailableReason,
      checkedAt: new Date().toISOString(),
    };
    this.latestHealth.set(provider.id, report);
    return report;
  }

  public async discoverAllHealth(): Promise<ProviderHealthReport[]> {
    const results: ProviderHealthReport[] = [];
    for (const provider of this.providers.values()) {
      results.push(await this.checkProviderHealth(provider.id));
    }
    return results;
  }

  public getCachedHealthReports(): ProviderHealthReport[] {
    return Array.from(this.providers.values()).map((provider) => {
      const cached = this.latestHealth.get(provider.id);
      if (cached) return cached;
      return {
        id: provider.id,
        displayName: provider.displayName,
        configVersion: provider.configVersion,
        available: provider.id === 'native_gemini',
        connected: provider.id === 'native_gemini',
        version: null,
        executablePath: null,
        capabilities: provider.capabilities,
        approvalEnforcementLevel: provider.id === 'native_gemini' ? 'FULL' : 'INSUFFICIENT',
        executionTrustLevel: provider.id === 'native_gemini' ? 'VERIFIED' : 'UNVERIFIED',
        warnings:
          provider.id === 'native_gemini'
            ? []
            : ['Provider has not been health-checked yet; fail-closed until verified.'],
        unavailableReason:
          provider.id === 'native_gemini'
            ? null
            : 'Orca-managed provider is not yet connected or verified.',
        checkedAt: new Date().toISOString(),
      };
    });
  }

  /**
   * Validates that a requested provider is genuinely available and satisfies
   * the security/enforcement level required for the chosen ExecutionMode.
   * Never silently falls back to another provider.
   */
  public async assertProviderSelectable(
    providerId: ExecutionProviderId,
    executionMode: ExecutionMode,
  ): Promise<ProviderHealthReport> {
    const report = await this.checkProviderHealth(providerId);

    if (!report.available) {
      throw new ProviderSelectionError(
        'PROVIDER_UNAVAILABLE',
        `Execution provider "${report.displayName}" (${providerId}) is unavailable: ${
          report.unavailableReason || 'not installed or not connected'
        }. Select an available provider explicitly; silent fallback is disabled.`,
      );
    }

    if (
      executionMode === 'strict_deterministic' &&
      (report.approvalEnforcementLevel !== 'FULL' || report.executionTrustLevel !== 'VERIFIED')
    ) {
      throw new ProviderSelectionError(
        'PROVIDER_ENFORCEMENT_INSUFFICIENT',
        `Strict Deterministic Mode is disabled for provider "${report.displayName}" because approvalEnforcementLevel=${report.approvalEnforcementLevel} and executionTrustLevel=${report.executionTrustLevel}. Use Native Agent Bridge for controlled mutations.`,
      );
    }

    return report;
  }
}
