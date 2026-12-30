import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TeamRole } from '../../shared/types';
import type {
  UnityApprovalRequestRecord,
  UnityApprovalStatus,
  UnityOperationKind,
  UnityPermissionCategory,
  UnityRequesterType,
} from '../../shared/unityTypes';
import type { TrustedIdentityService } from '../auth/identityService';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { TeamCollaborationService } from '../team/teamService';
import { UnityCliSecurityError } from './unityCliAdapter';
import { getUnityPermissionCategory, redactUnitySecrets } from './unityCommandRegistry';

export const DEFAULT_UNITY_APPROVAL_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const AUTHORIZED_UNITY_APPROVER_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>([
  'owner',
  'lead',
  'developer',
]);

export interface UnityApprovalBindingInput {
  projectId: string;
  canonicalProjectRoot: string;
  projectStateFingerprint: string;
  operationKind: UnityOperationKind;
  permissionCategory: UnityPermissionCategory;
  executablePath: string;
  args: string[];
  pipelineGroup?: string | null;
  pipelineCommand?: string | null;
  pipelineArgs?: Record<string, string | number | boolean> | null;
  allowAgentSkillInstall?: boolean;
}

export interface UnityStageApprovalParams {
  projectId: string;
  projectRoot: string;
  operationKind: UnityOperationKind;
  title: string;
  executablePath: string;
  args: string[];
  commandPreview: string;
  rollbackNotice: string;
  warnings: string[];
  affectedFiles: string[];
  requesterType: UnityRequesterType;
  requesterId: string;
  requesterAccountId?: string | null;
  pipelineGroup?: string | null;
  pipelineCommand?: string | null;
  pipelineArgs?: Record<string, string | number | boolean> | null;
  allowAgentSkillInstall?: boolean;
  ttlMs?: number;
}

export interface UnityDecideApprovalParams {
  projectId: string;
  approvalId: string;
  decision: 'approve' | 'reject';
  approverMemberId: string;
  /** Verified server session token (cookie or desktop secure store) when TrustedIdentityService is active. */
  approverSessionToken?: string | null;
  /** Explicitly blocks any attempt to cite Shared Project Mind as execution/approval authority (PART D). */
  citedAuthoritySource?: 'human_session' | 'shared_project_mind';
  /** Caller-supplied type used only to reject non-human invocations explicitly. */
  actorType?: 'human' | 'agent' | 'external_provider';
  /** Optional explicit human consent for Agent Skill side effects during pipeline install. */
  approveAgentSkillInstall?: boolean;
  reason?: string;
}

export interface VerifiedUnityApprovalResult {
  record: UnityApprovalRequestRecord;
  approverDisplayName: string;
  approverMemberId: string;
  approverAccountId?: string | null;
  approverSessionId?: string | null;
  approverRole: TeamRole;
}

export interface UnityApprovalAuthorityOptions {
  db?: WorkspaceDatabase;
  teamService?: TeamCollaborationService;
  identityService?: TrustedIdentityService;
  /**
   * When true (or whenever multi-member context is detected with `identityService` wired),
   * consequential Unity approvals fail closed unless a genuine OIDC provider is configured
   * and an authenticated server session token is supplied.
   */
  enforceMultiMemberOidcAuth?: boolean;
  defaultTtlMs?: number;
  now?: () => number;
}

interface PersistedApprovalPayloadEnvelope {
  kind: 'unity_approval_binding_v1';
  record: UnityApprovalRequestRecord;
  binding: UnityApprovalBindingInput;
  requesterAccountId?: string | null;
  approverAccountId?: string | null;
  approverSessionId?: string | null;
}

interface DurableApprovalDbRow {
  approval_id: string;
  project_id: string;
  status: UnityApprovalStatus;
  plan_hash: string;
  approver_account_id: string | null;
  approver_member_id: string | null;
  approver_session_id: string | null;
  approver_role: string | null;
  payload_json: string;
  decided_at: string | null;
  consumed_at: string | null;
  revocation_reason: string | null;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function readFileShaOrMarker(filePath: string): string {
  try {
    if (!fs.existsSync(filePath)) return 'missing';
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile()) return 'not_file';
    const content = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(content).digest('hex');
  } catch {
    return 'unreadable';
  }
}

function resolveGitHeadState(canonicalRoot: string): string {
  try {
    const gitHeadPath = path.join(canonicalRoot, '.git', 'HEAD');
    if (!fs.existsSync(gitHeadPath)) return 'no-git';
    const headRaw = fs.readFileSync(gitHeadPath, 'utf8').trim();
    if (headRaw.startsWith('ref:')) {
      const refRel = headRaw.slice(4).trim();
      const refPath = path.join(canonicalRoot, '.git', refRel);
      const refCommit = fs.existsSync(refPath) ? fs.readFileSync(refPath, 'utf8').trim() : 'unborn';
      return `${headRaw}|${refCommit}`;
    }
    return headRaw;
  } catch {
    return 'git-unreadable';
  }
}

/**
 * Resolves a project root canonically (resolving symlinks when the directory exists).
 */
export function canonicalizeProjectRoot(projectRoot: string): string {
  const resolved = path.resolve(projectRoot);
  try {
    if (fs.existsSync(resolved)) {
      return fs.realpathSync(resolved);
    }
  } catch {
    // Fall back to path.resolve if realpath fails on non-existent target (e.g. create_project)
  }
  return resolved;
}

/**
 * Computes a deterministic project-state fingerprint for Unity operations.
 * Any change to canonical project root, ProjectVersion.txt, Packages/manifest.json,
 * Packages/packages-lock.json, or Git HEAD invalidates pending/approved Unity authorizations.
 */
export function computeUnityProjectStateFingerprint(projectRoot: string): string {
  const canonicalRoot = canonicalizeProjectRoot(projectRoot);
  const components = {
    canonicalRoot: process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot,
    projectVersionHash: readFileShaOrMarker(path.join(canonicalRoot, 'ProjectSettings', 'ProjectVersion.txt')),
    packagesManifestHash: readFileShaOrMarker(path.join(canonicalRoot, 'Packages', 'manifest.json')),
    packagesLockHash: readFileShaOrMarker(path.join(canonicalRoot, 'Packages', 'packages-lock.json')),
    gitHead: resolveGitHeadState(canonicalRoot),
  };
  return sha256(JSON.stringify(components));
}

function canonicalizeArgsMap(
  map: Record<string, string | number | boolean> | null | undefined,
): Record<string, string | number | boolean> | null {
  if (!map) return null;
  const sorted: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(map).sort()) {
    sorted[key] = map[key];
  }
  return sorted;
}

/**
 * Computes an immutable SHA-256 plan hash binding a Unity approval strictly to:
 * project identity, canonical root, project state fingerprint, operation kind,
 * executable identity, exact args[], and Pipeline parameters.
 */
export function computeUnityOperationPlanHash(binding: UnityApprovalBindingInput): string {
  const canonical = {
    projectId: binding.projectId,
    canonicalProjectRoot:
      process.platform === 'win32'
        ? binding.canonicalProjectRoot.toLowerCase()
        : binding.canonicalProjectRoot,
    projectStateFingerprint: binding.projectStateFingerprint,
    operationKind: binding.operationKind,
    permissionCategory: binding.permissionCategory,
    executablePath:
      process.platform === 'win32' ? binding.executablePath.toLowerCase() : binding.executablePath,
    args: [...binding.args],
    pipelineGroup: binding.pipelineGroup ?? null,
    pipelineCommand: binding.pipelineCommand ?? null,
    pipelineArgs: canonicalizeArgsMap(binding.pipelineArgs),
    allowAgentSkillInstall: Boolean(binding.allowAgentSkillInstall),
  };
  return sha256(JSON.stringify(canonical));
}

function isAgentLikeIdentifier(value: string | null | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^(agent|gemini|ai|orca|bot|system|assistant|automation)\b/i.test(trimmed);
}

/**
 * Main-process authoritative approval controller for Native Unity CLI and Unity Pipeline.
 *
 * Wave 2 & PART A/B/D Security Invariants:
 * - Persists all approval records into the dedicated durable `unity_approval_records` table
 *   (Migration 013), completely independent of `audit_logs` rotation or pruning.
 * - Atomically consumes approvals via conditional SQLite `UPDATE ... WHERE status = 'approved'
 *   AND consumed_at IS NULL` BEFORE process spawn, preventing concurrent replay.
 * - When `TrustedIdentityService` is active in multi-member mode, consequential Unity approvals
 *   FAIL CLOSED unless a genuine OIDC provider is configured and a valid server session is verified.
 * - Shared Project Mind is strictly informational and NEVER grants execution or approval authority.
 * - `Acting as` UI selection is NEVER trusted for approval identity or RBAC.
 * - `Reviewer` role is strictly read-only and rejected fail-closed.
 */
export class UnityApprovalAuthority {
  private readonly db?: WorkspaceDatabase;
  private readonly teamService?: TeamCollaborationService;
  private readonly identityService?: TrustedIdentityService;
  private readonly enforceMultiMemberOidcAuth: boolean;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;
  private readonly records = new Map<string, PersistedApprovalPayloadEnvelope>();

  constructor(options: UnityApprovalAuthorityOptions = {}) {
    this.db = options.db;
    this.teamService = options.teamService;
    this.identityService = options.identityService;
    this.enforceMultiMemberOidcAuth = Boolean(options.enforceMultiMemberOidcAuth);
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_UNITY_APPROVAL_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Stages a pending Unity approval record bound to exact command parameters and live project state.
   * Staging NEVER grants approval or spawns any process.
   */
  public requestApproval(params: UnityStageApprovalParams): UnityApprovalRequestRecord {
    const permissionCategory = getUnityPermissionCategory(params.operationKind);
    if (params.operationKind === 'pipeline_script_eval' || permissionCategory === 'editor_code_execution') {
      throw new UnityCliSecurityError(
        'SCRIPT_EVAL_PERMANENTLY_BLOCKED',
        'Arbitrary C# execution via `unity command script eval` is permanently disabled in GameDev AI Workspace and cannot be approved.',
      );
    }

    const canonicalProjectRoot = canonicalizeProjectRoot(params.projectRoot);
    const projectStateFingerprint = computeUnityProjectStateFingerprint(canonicalProjectRoot);
    const binding: UnityApprovalBindingInput = {
      projectId: params.projectId,
      canonicalProjectRoot,
      projectStateFingerprint,
      operationKind: params.operationKind,
      permissionCategory,
      executablePath: params.executablePath,
      args: [...params.args],
      pipelineGroup: params.pipelineGroup ?? null,
      pipelineCommand: params.pipelineCommand ?? null,
      pipelineArgs: canonicalizeArgsMap(params.pipelineArgs),
      allowAgentSkillInstall: Boolean(params.allowAgentSkillInstall),
    };
    const planHash = computeUnityOperationPlanHash(binding);

    const nowMs = this.now();
    const createdAt = new Date(nowMs).toISOString();
    const ttlMs = params.ttlMs ?? this.defaultTtlMs;
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const approvalId = `uap_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const authorizationNonce = crypto.randomBytes(16).toString('hex');

    const record: UnityApprovalRequestRecord = {
      id: approvalId,
      projectId: params.projectId,
      canonicalProjectRoot,
      projectStateFingerprint,
      operationKind: params.operationKind,
      permissionCategory,
      title: params.title,
      executablePath: params.executablePath,
      args: [...params.args],
      commandPreview: redactUnitySecrets(params.commandPreview),
      planHash,
      authorizationNonce,
      requesterType: params.requesterType,
      requesterId: params.requesterId,
      status: 'pending',
      approverMemberId: null,
      approverDisplayName: null,
      approverRole: null,
      allowAgentSkillInstall: Boolean(params.allowAgentSkillInstall),
      separateAgentSkillApproved: false,
      rollbackNotice: params.rollbackNotice,
      warnings: [...params.warnings],
      affectedFiles: [...params.affectedFiles],
      createdAt,
      expiresAt,
      decidedAt: null,
      consumedAt: null,
      rejectionReason: null,
    };

    const envelope: PersistedApprovalPayloadEnvelope = {
      kind: 'unity_approval_binding_v1',
      record,
      binding,
      requesterAccountId: params.requesterAccountId ?? null,
      approverAccountId: null,
      approverSessionId: null,
    };
    this.records.set(approvalId, envelope);
    this.persistNewRecordToDb(envelope);

    return { ...record };
  }

  /**
   * Records an authoritative human approval or rejection decision in the main process.
   * Enforces:
   * - PART D: Shared Project Mind can never grant approval authority.
   * - PART A: Fail-closed multi-member OIDC enforcement when TrustedIdentityService is active.
   * - Persisted RBAC (`owner` | `lead` | `developer` only; `reviewer` rejected).
   * - Blocks agent/external self-approval and verifies live project state has not drifted.
   */
  public decideApproval(input: UnityDecideApprovalParams): UnityApprovalRequestRecord {
    if (input.citedAuthoritySource === 'shared_project_mind') {
      throw new UnityCliSecurityError(
        'SHARED_MIND_NOT_EXECUTION_AUTHORITY',
        'Shared Project Mind is informational project intelligence only and cannot grant or substitute for human Unity execution approval.',
      );
    }

    if (input.actorType && input.actorType !== 'human') {
      throw new UnityCliSecurityError(
        'AGENT_SELF_APPROVAL_BLOCKED',
        'Agents and external providers are prohibited from approving or deciding Unity authorization requests.',
      );
    }

    const envelope = this.loadEnvelope(input.approvalId);
    if (!envelope) {
      throw new UnityCliSecurityError(
        'APPROVAL_NOT_FOUND',
        `Unity approval record "${input.approvalId}" does not exist.`,
      );
    }
    const { record } = envelope;

    if (record.projectId !== input.projectId) {
      throw new UnityCliSecurityError(
        'APPROVAL_PROJECT_MISMATCH',
        `Approval "${input.approvalId}" belongs to a different project and cannot be decided for "${input.projectId}".`,
      );
    }

    if (record.status !== 'pending') {
      throw new UnityCliSecurityError(
        'APPROVAL_NOT_PENDING',
        `Approval "${input.approvalId}" is in state "${record.status}" and cannot be decided again.`,
      );
    }

    const nowMs = this.now();
    if (nowMs > Date.parse(record.expiresAt)) {
      record.status = 'expired';
      record.rejectionReason = 'Approval request expired before human decision.';
      this.persistStatusToDb(envelope, 'rejected');
      throw new UnityCliSecurityError(
        'APPROVAL_EXPIRED',
        `Approval "${input.approvalId}" has expired. Stage a fresh request before approving.`,
      );
    }

    // Authenticate human approver against TrustedIdentityService (when active) or persisted team RBAC
    const approver = this.resolveAndAuthorizeHumanApprover({
      projectId: record.projectId,
      approverMemberId: input.approverMemberId,
      approverSessionToken: input.approverSessionToken ?? null,
      requesterType: record.requesterType,
      requesterId: record.requesterId,
      requesterAccountId: envelope.requesterAccountId ?? null,
      decision: input.decision,
    });

    const decidedAt = new Date(nowMs).toISOString();

    if (input.decision === 'reject') {
      record.status = 'rejected';
      record.approverMemberId = approver.memberId;
      record.approverDisplayName = approver.displayName;
      record.approverRole = approver.role;
      record.decidedAt = decidedAt;
      record.rejectionReason = input.reason?.trim() || 'Rejected by user.';
      envelope.approverAccountId = approver.accountId ?? null;
      envelope.approverSessionId = approver.sessionId ?? null;
      this.persistStatusToDb(envelope, 'rejected');
      this.logApprovalAudit(record, 'rejected', `Rejected Unity approval: ${record.title}`);
      return { ...record };
    }

    // Before granting approval, verify project state fingerprint has not drifted since staging
    const liveFingerprint = computeUnityProjectStateFingerprint(record.canonicalProjectRoot);
    if (liveFingerprint !== record.projectStateFingerprint) {
      record.status = 'revoked';
      record.decidedAt = decidedAt;
      record.rejectionReason = 'Project state changed after approval request was staged.';
      this.persistStatusToDb(envelope, 'rejected');
      throw new UnityCliSecurityError(
        'APPROVAL_STATE_DRIFT',
        'Project files or Unity metadata changed after this operation was staged. Refresh and review a new approval request.',
      );
    }

    if (record.allowAgentSkillInstall && !input.approveAgentSkillInstall) {
      throw new UnityCliSecurityError(
        'AGENT_SKILL_CONSENT_REQUIRED',
        'Installing Unity Pipeline with Agent Skill side effects requires separate explicit human Agent Skill consent (`approveAgentSkillInstall: true`).',
      );
    }

    record.status = 'approved';
    record.approverMemberId = approver.memberId;
    record.approverDisplayName = approver.displayName;
    record.approverRole = approver.role;
    record.decidedAt = decidedAt;
    record.separateAgentSkillApproved = Boolean(
      record.allowAgentSkillInstall && input.approveAgentSkillInstall,
    );
    envelope.approverAccountId = approver.accountId ?? null;
    envelope.approverSessionId = approver.sessionId ?? null;
    this.persistStatusToDb(envelope, 'approved');
    this.logApprovalAudit(record, 'success', `Approved Unity operation: ${record.title}`);
    return { ...record };
  }

  /**
   * Verifies a persisted approval record against the exact execution binding and live project
   * state, re-checks RBAC and authenticated session validity, and ATOMICALLY consumes it
   * (one-time use) via conditional SQLite UPDATE BEFORE process spawn.
   */
  public verifyAndConsumeApproval(
    approvalId: string | null | undefined,
    expected: UnityApprovalBindingInput,
  ): VerifiedUnityApprovalResult {
    if (!approvalId || !approvalId.trim()) {
      throw new UnityCliSecurityError(
        'APPROVAL_REQUIRED',
        'A verified main-process approvalId is required before executing any consequential Unity operation.',
      );
    }

    const envelope = this.loadEnvelope(approvalId.trim());
    if (!envelope) {
      throw new UnityCliSecurityError(
        'APPROVAL_NOT_FOUND',
        `Unknown or forged Unity approvalId "${approvalId}". Execution blocked fail-closed.`,
      );
    }

    const { record } = envelope;

    // 1. Status must be strictly 'approved' (one-time use prevents replay of 'consumed')
    if (record.status === 'consumed') {
      throw new UnityCliSecurityError(
        'APPROVAL_ALREADY_CONSUMED',
        `Approval "${approvalId}" has already been consumed and cannot be replayed.`,
      );
    }
    if (record.status === 'revoked') {
      throw new UnityCliSecurityError(
        'APPROVAL_REVOKED',
        `Approval "${approvalId}" was revoked (${record.rejectionReason ?? 'invalidated'}).`,
      );
    }
    if (record.status === 'rejected') {
      throw new UnityCliSecurityError(
        'APPROVAL_REJECTED',
        `Approval "${approvalId}" was explicitly rejected and cannot execute.`,
      );
    }
    if (record.status === 'expired') {
      throw new UnityCliSecurityError(
        'APPROVAL_EXPIRED',
        `Approval "${approvalId}" has expired and cannot execute.`,
      );
    }
    if (record.status !== 'approved') {
      throw new UnityCliSecurityError(
        'APPROVAL_NOT_GRANTED',
        `Approval "${approvalId}" has status "${record.status}" and has not been explicitly approved by an authorized human.`,
      );
    }

    // 2. Check expiration
    const nowMs = this.now();
    if (nowMs > Date.parse(record.expiresAt)) {
      record.status = 'expired';
      record.rejectionReason = 'Approval expired before execution.';
      this.persistStatusToDb(envelope, 'rejected');
      throw new UnityCliSecurityError(
        'APPROVAL_EXPIRED',
        `Approval "${approvalId}" expired at ${record.expiresAt}. Request a new approval.`,
      );
    }

    // 3. Check project identity & canonical root
    const expectedCanonicalRoot = canonicalizeProjectRoot(expected.canonicalProjectRoot);
    const rootsMatch =
      process.platform === 'win32'
        ? record.canonicalProjectRoot.toLowerCase() === expectedCanonicalRoot.toLowerCase()
        : record.canonicalProjectRoot === expectedCanonicalRoot;

    if (record.projectId !== expected.projectId || !rootsMatch) {
      throw new UnityCliSecurityError(
        'APPROVAL_PROJECT_MISMATCH',
        `Approval "${approvalId}" is bound to a different project or directory and cannot be reused here.`,
      );
    }

    // 4. Revalidate live project state fingerprint (detects drift between approval and execution)
    const liveFingerprint = computeUnityProjectStateFingerprint(expectedCanonicalRoot);
    if (liveFingerprint !== record.projectStateFingerprint) {
      record.status = 'revoked';
      record.rejectionReason = 'Project state drifted between approval and execution.';
      this.persistStatusToDb(envelope, 'rejected');
      throw new UnityCliSecurityError(
        'APPROVAL_STATE_DRIFT',
        'Project state changed after approval was granted. Approval invalidated fail-closed.',
      );
    }

    // 5. Verify exact planHash binding (executable, args[], operationKind, Pipeline params)
    const expectedPlanHash = computeUnityOperationPlanHash({
      ...expected,
      canonicalProjectRoot: expectedCanonicalRoot,
      projectStateFingerprint: liveFingerprint,
    });
    if (expectedPlanHash !== record.planHash) {
      throw new UnityCliSecurityError(
        'APPROVAL_PLAN_MISMATCH',
        `Execution arguments or operation target do not match approved plan hash for "${approvalId}". Execution blocked fail-closed.`,
      );
    }

    // 5b. If Agent Skill installation side effects were requested, require explicit separate human consent
    if (record.allowAgentSkillInstall && !record.separateAgentSkillApproved) {
      throw new UnityCliSecurityError(
        'AGENT_SKILL_CONSENT_REQUIRED',
        'Installing Unity Pipeline with Agent Skill side effects requires separate explicit human consent (`approveAgentSkillInstall: true`).',
      );
    }

    // 6. Re-verify approver RBAC (and active account/session when TrustedIdentityService is active)
    if (!record.approverMemberId && !envelope.approverAccountId) {
      throw new UnityCliSecurityError(
        'HUMAN_APPROVAL_REQUIRED',
        `Approval "${approvalId}" lacks a verified human approver record.`,
      );
    }

    let approver: {
      memberId: string;
      displayName: string;
      role: TeamRole;
      accountId?: string | null;
      sessionId?: string | null;
    };

    if (this.identityService && envelope.approverAccountId) {
      approver = this.revalidateAuthenticatedApproverAtConsumption(
        record.projectId,
        envelope.approverAccountId,
        envelope.approverSessionId ?? null,
      );
    } else {
      approver = this.resolveAndAuthorizeHumanApprover({
        projectId: record.projectId,
        approverMemberId: record.approverMemberId ?? '',
        approverSessionToken: null,
        requesterType: record.requesterType,
        requesterId: record.requesterId,
        requesterAccountId: envelope.requesterAccountId ?? null,
        decision: 'approve',
        isConsumptionRevalidation: true,
      });
    }

    // 7. Atomically consume BEFORE spawning child process in dedicated durable table
    const consumedAt = new Date(nowMs).toISOString();
    const updatedRecord: UnityApprovalRequestRecord = {
      ...record,
      status: 'consumed',
      consumedAt,
    };
    const updatedEnvelope: PersistedApprovalPayloadEnvelope = {
      ...envelope,
      record: updatedRecord,
    };

    if (this.db && this.hasDurableApprovalTable()) {
      const conn = this.db.getConnection();
      const res = conn
        .prepare(
          `UPDATE unity_approval_records
           SET status = 'consumed',
               consumed_at = ?,
               payload_json = ?
           WHERE approval_id = ?
             AND project_id = ?
             AND plan_hash = ?
             AND status = 'approved'
             AND consumed_at IS NULL`,
        )
        .run(consumedAt, JSON.stringify(updatedEnvelope), record.id, record.projectId, record.planHash);

      if (Number(res.changes) !== 1) {
        record.status = 'consumed';
        throw new UnityCliSecurityError(
          'APPROVAL_ALREADY_CONSUMED',
          `Approval "${approvalId}" could not be atomically consumed in durable store (already used, revoked, or modified).`,
        );
      }
    } else if (this.db && this.db.getApprovalOperation(record.id)) {
      const consumedInDb = this.db.consumeApprovedOperationAtomically(
        record.id,
        record.planHash,
        consumedAt,
      );
      if (!consumedInDb) {
        record.status = 'consumed';
        throw new UnityCliSecurityError(
          'APPROVAL_ALREADY_CONSUMED',
          `Approval "${approvalId}" could not be atomically consumed (already used or modified).`,
        );
      }
    }

    // Mirror to legacy approval_operations row when present
    if (this.db && this.db.getApprovalOperation(record.id)) {
      try {
        this.db.consumeApprovedOperationAtomically(record.id, record.planHash, consumedAt);
      } catch {
        // Primary durable table already enforced atomic consumption
      }
    }

    record.status = 'consumed';
    record.consumedAt = consumedAt;
    this.records.set(record.id, updatedEnvelope);
    this.syncLegacyApprovalRow(updatedEnvelope);
    this.logApprovalAudit(record, 'success', `Consumed one-time Unity approval: ${record.title}`);

    return {
      record: { ...record },
      approverDisplayName: approver.displayName,
      approverMemberId: approver.memberId,
      approverAccountId: approver.accountId ?? envelope.approverAccountId ?? null,
      approverSessionId: approver.sessionId ?? envelope.approverSessionId ?? null,
      approverRole: approver.role,
    };
  }

  public revokeApproval(projectId: string, approvalId: string, reason = 'Revoked by user.'): boolean {
    const envelope = this.loadEnvelope(approvalId);
    if (!envelope || envelope.record.projectId !== projectId) return false;
    if (envelope.record.status === 'pending' || envelope.record.status === 'approved') {
      envelope.record.status = 'revoked';
      envelope.record.rejectionReason = reason;
      envelope.record.decidedAt = new Date(this.now()).toISOString();
      this.persistStatusToDb(envelope, 'rejected');
      return true;
    }
    return false;
  }

  public revokePendingApprovalsForProject(projectId: string, reason = 'Project switched or invalidated.'): number {
    // Hydrate any durable DB records for this project first so nothing is missed across restarts
    this.hydrateProjectApprovalsFromDb(projectId);
    let count = 0;
    for (const envelope of this.records.values()) {
      if (
        envelope.record.projectId === projectId &&
        (envelope.record.status === 'pending' || envelope.record.status === 'approved')
      ) {
        envelope.record.status = 'revoked';
        envelope.record.rejectionReason = reason;
        envelope.record.decidedAt = new Date(this.now()).toISOString();
        this.persistStatusToDb(envelope, 'rejected');
        count += 1;
      }
    }
    return count;
  }

  public getApproval(approvalId: string): UnityApprovalRequestRecord | null {
    const env = this.loadEnvelope(approvalId);
    return env ? { ...env.record } : null;
  }

  public listApprovals(projectId: string): UnityApprovalRequestRecord[] {
    this.hydrateProjectApprovalsFromDb(projectId);
    const nowMs = this.now();
    const out: UnityApprovalRequestRecord[] = [];
    for (const env of this.records.values()) {
      if (env.record.projectId !== projectId) continue;
      if (
        (env.record.status === 'pending' || env.record.status === 'approved') &&
        nowMs > Date.parse(env.record.expiresAt)
      ) {
        env.record.status = 'expired';
      }
      out.push({ ...env.record });
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
  }

  private requiresMultiMemberOidcAuth(projectId: string): boolean {
    if (!this.identityService) return false;
    if (this.enforceMultiMemberOidcAuth) return true;
    const memberships = this.identityService.listProjectMemberships(projectId);
    if (memberships.filter((m) => m.status === 'active').length > 1) return true;
    if (this.db) {
      const teams = this.db.listTeamsForProject(projectId);
      let memberCount = 0;
      for (const t of teams) {
        memberCount += this.db.listTeamMembers(t.id).length;
      }
      if (memberCount > 1) return true;
    }
    return false;
  }

  private revalidateAuthenticatedApproverAtConsumption(
    projectId: string,
    accountId: string,
    sessionId: string | null,
  ): {
    memberId: string;
    displayName: string;
    role: TeamRole;
    accountId: string;
    sessionId: string | null;
  } {
    if (!this.identityService) {
      throw new UnityCliSecurityError(
        'IDENTITY_SERVICE_UNAVAILABLE',
        'TrustedIdentityService is unavailable to re-verify authenticated approver.',
      );
    }
    if (!this.identityService.isOidcConfigured()) {
      throw new UnityCliSecurityError(
        'OIDC_AUTH_REQUIRED_FOR_MULTI_MEMBER_APPROVAL',
        'Consequential multi-member Unity approvals fail closed because no trusted OIDC provider is configured.',
      );
    }

    const account = this.identityService.getAccountById(accountId);
    if (!account || account.status !== 'active') {
      throw new UnityCliSecurityError(
        'APPROVER_ACCOUNT_REVOKED',
        'Approving user account is no longer active. Execution blocked fail-closed.',
      );
    }

    if (sessionId) {
      const conn = this.db?.getConnection();
      const sRow = conn
        ?.prepare('SELECT revoked_at, expires_at FROM auth_sessions WHERE id = ?')
        .get(sessionId) as { revoked_at: string | null; expires_at: string } | undefined;
      if (!sRow || sRow.revoked_at || this.now() > Date.parse(sRow.expires_at)) {
        throw new UnityCliSecurityError(
          'APPROVER_SESSION_REVOKED',
          'Approver session was revoked or expired before Unity execution. Execution blocked fail-closed.',
        );
      }
    }

    const membership = this.identityService.getProjectMembership(projectId, accountId);
    if (!membership || membership.status !== 'active') {
      throw new UnityCliSecurityError(
        'APPROVER_MEMBERSHIP_REVOKED',
        'Approver is no longer an active member of this project. Execution blocked fail-closed.',
      );
    }

    if (!AUTHORIZED_UNITY_APPROVER_ROLES.has(membership.role)) {
      throw new UnityCliSecurityError(
        'RBAC_REVIEWER_READ_ONLY',
        `Role "${membership.role}" (${account.displayName}) is read-only and cannot authorize Unity mutations.`,
      );
    }

    return {
      memberId: membership.memberId ?? account.id,
      displayName: account.displayName,
      role: membership.role,
      accountId: account.id,
      sessionId,
    };
  }

  private resolveAndAuthorizeHumanApprover(params: {
    projectId: string;
    approverMemberId: string;
    approverSessionToken: string | null;
    requesterType: UnityRequesterType;
    requesterId: string;
    requesterAccountId: string | null;
    decision: 'approve' | 'reject';
    isConsumptionRevalidation?: boolean;
  }): {
    memberId: string;
    displayName: string;
    role: TeamRole;
    accountId?: string | null;
    sessionId?: string | null;
  } {
    const {
      projectId,
      approverMemberId,
      approverSessionToken,
      requesterType,
      requesterId,
      requesterAccountId,
      isConsumptionRevalidation,
    } = params;

    // PART A: When TrustedIdentityService is wired & multi-member OIDC enforcement applies:
    // FAIL CLOSED whenever OIDC is not configured, and ALWAYS derive identity/RBAC strictly
    // from the verified server session (never from client-supplied `approverMemberId` or `Acting as`).
    if (this.identityService && (this.requiresMultiMemberOidcAuth(projectId) || approverSessionToken)) {
      if (!this.identityService.isOidcConfigured()) {
        throw new UnityCliSecurityError(
          'OIDC_AUTH_REQUIRED_FOR_MULTI_MEMBER_APPROVAL',
          'Consequential multi-member Unity approvals are disabled fail-closed until a trusted OpenID Connect (OIDC) provider is configured and verified. The Team Workspace "Acting as" selector does not grant approval authority.',
        );
      }

      if (!isConsumptionRevalidation) {
        if (!approverSessionToken || !approverSessionToken.trim()) {
          throw new UnityCliSecurityError(
            'AUTHENTICATED_SESSION_REQUIRED',
            'A verified authenticated user session is required to approve or reject multi-member Unity operations. Client-supplied member IDs and "Acting as" selections are not trusted.',
          );
        }

        let principal;
        try {
          principal = this.identityService.verifySessionToken(approverSessionToken, {
            projectId,
            requireActiveMembership: true,
          });
        } catch (err) {
          throw new UnityCliSecurityError(
            'INVALID_APPROVER_SESSION',
            err instanceof Error ? err.message : 'Authenticated session verification failed.',
          );
        }

        const membership = principal.membership;
        if (!membership || membership.status !== 'active') {
          throw new UnityCliSecurityError(
            'UNKNOWN_APPROVER',
            `Authenticated account "${principal.account.email}" does not hold active membership in project "${projectId}".`,
          );
        }

        if (
          requesterType !== 'human' &&
          (principal.account.id === requesterId ||
            (requesterAccountId && principal.account.id === requesterAccountId && isAgentLikeIdentifier(requesterId)))
        ) {
          throw new UnityCliSecurityError(
            'AGENT_SELF_APPROVAL_BLOCKED',
            'An Agent or external provider cannot approve its own proposal.',
          );
        }

        if (!AUTHORIZED_UNITY_APPROVER_ROLES.has(membership.role)) {
          throw new UnityCliSecurityError(
            'RBAC_REVIEWER_READ_ONLY',
            `Role "${membership.role}" (${principal.account.displayName}) is read-only and cannot approve consequential Unity operations. Owner, Lead, or Developer role is required.`,
          );
        }

        return {
          memberId: membership.memberId ?? principal.account.id,
          displayName: principal.account.displayName,
          role: membership.role,
          accountId: principal.account.id,
          sessionId: principal.sessionId,
        };
      }
    }

    const cleanMemberId = approverMemberId?.trim() || '';
    if (!cleanMemberId || isAgentLikeIdentifier(cleanMemberId)) {
      throw new UnityCliSecurityError(
        'HUMAN_APPROVAL_REQUIRED',
        'A verified human team member ID is required to approve Unity operations. Agents cannot approve operations.',
      );
    }

    // Block agent/external self-approval where requester === approver
    if (requesterType !== 'human' && cleanMemberId.toLowerCase() === requesterId.trim().toLowerCase()) {
      throw new UnityCliSecurityError(
        'AGENT_SELF_APPROVAL_BLOCKED',
        'An Agent or external provider cannot approve its own proposal.',
      );
    }

    // Authoritative RBAC lookup via TeamCollaborationService or SQLite database
    if (this.teamService || this.db) {
      let members: Array<{ id: string; displayName: string; role: TeamRole; agentName: string }> = [];
      if (this.teamService && this.db?.getProject(projectId)) {
        const snapshot = this.teamService.getOrInitWorkspace(projectId);
        members = snapshot.members;
      } else if (this.db) {
        const teams = this.db.listTeamsForProject(projectId);
        for (const team of teams) {
          members.push(...this.db.listTeamMembers(team.id));
        }
      }

      if (members.length === 0) {
        throw new UnityCliSecurityError(
          'RBAC_TEAM_UNAVAILABLE',
          `Cannot verify approver "${cleanMemberId}": no authoritative team membership exists for project "${projectId}".`,
        );
      }

      const member = members.find((m) => m.id === cleanMemberId);
      if (!member) {
        throw new UnityCliSecurityError(
          'UNKNOWN_APPROVER',
          `Approver "${cleanMemberId}" is not a registered member of project "${projectId}". Execution blocked fail-closed.`,
        );
      }

      if (isAgentLikeIdentifier(member.displayName)) {
        throw new UnityCliSecurityError(
          'AGENT_SELF_APPROVAL_BLOCKED',
          `Member "${member.displayName}" is not a valid human approver.`,
        );
      }

      if (!AUTHORIZED_UNITY_APPROVER_ROLES.has(member.role)) {
        throw new UnityCliSecurityError(
          'RBAC_REVIEWER_READ_ONLY',
          `Role "${member.role}" (${member.displayName}) is read-only and cannot approve consequential Unity operations. Owner, Lead, or Developer role is required.`,
        );
      }

      return {
        memberId: member.id,
        displayName: member.displayName,
        role: member.role,
      };
    }

    // Isolated unit-test fallback ONLY when neither db nor teamService is provided:
    // Still rejects agent-like identifiers and explicit reviewer/unauthorized IDs fail-closed.
    if (/reviewer|readonly|guest|untrusted/i.test(cleanMemberId)) {
      throw new UnityCliSecurityError(
        'RBAC_REVIEWER_READ_ONLY',
        `Approver "${cleanMemberId}" does not hold an authorized human role for Unity mutations.`,
      );
    }
    return {
      memberId: cleanMemberId,
      displayName: cleanMemberId,
      role: 'developer',
    };
  }

  private hasDurableApprovalTable(): boolean {
    if (!this.db) return false;
    try {
      const row = this.db
        .getConnection()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'unity_approval_records'")
        .get() as { name: string } | undefined;
      return Boolean(row?.name);
    } catch {
      return false;
    }
  }

  private hydrateProjectApprovalsFromDb(projectId: string): void {
    if (!this.db || !this.hasDurableApprovalTable()) return;
    try {
      const rows = this.db
        .getConnection()
        .prepare(
          `SELECT approval_id, project_id, status, plan_hash, approver_account_id, approver_member_id,
                  approver_session_id, approver_role, payload_json, decided_at, consumed_at, revocation_reason
           FROM unity_approval_records
           WHERE project_id = ?
           ORDER BY created_at DESC
           LIMIT 50`,
        )
        .all(projectId) as unknown as DurableApprovalDbRow[];

      for (const row of rows) {
        if (this.records.has(row.approval_id)) continue;
        const parsed = this.parseDurableRow(row);
        if (parsed) {
          this.records.set(row.approval_id, parsed);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  private parseDurableRow(row: DurableApprovalDbRow): PersistedApprovalPayloadEnvelope | null {
    try {
      const parsed = JSON.parse(row.payload_json) as PersistedApprovalPayloadEnvelope;
      if (parsed?.kind !== 'unity_approval_binding_v1' || !parsed.record || !parsed.binding) {
        return null;
      }
      // Synchronize authoritative SQLite columns back onto hydrated record
      parsed.record.status = row.status;
      parsed.record.decidedAt = row.decided_at ?? parsed.record.decidedAt;
      parsed.record.consumedAt = row.consumed_at ?? parsed.record.consumedAt;
      if (row.revocation_reason) {
        parsed.record.rejectionReason = row.revocation_reason;
      }
      if (row.approver_member_id) {
        parsed.record.approverMemberId = row.approver_member_id;
      }
      if (row.approver_role) {
        parsed.record.approverRole = row.approver_role as TeamRole;
      }
      parsed.approverAccountId = row.approver_account_id ?? parsed.approverAccountId ?? null;
      parsed.approverSessionId = row.approver_session_id ?? parsed.approverSessionId ?? null;
      return parsed;
    } catch {
      return null;
    }
  }

  private loadEnvelope(approvalId: string): PersistedApprovalPayloadEnvelope | null {
    // Always consult dedicated durable table first if available so cross-instance state stays authoritative
    if (this.db && this.hasDurableApprovalTable()) {
      try {
        const row = this.db
          .getConnection()
          .prepare(
            `SELECT approval_id, project_id, status, plan_hash, approver_account_id, approver_member_id,
                    approver_session_id, approver_role, payload_json, decided_at, consumed_at, revocation_reason
             FROM unity_approval_records
             WHERE approval_id = ?`,
          )
          .get(approvalId) as unknown as DurableApprovalDbRow | undefined;
        if (row) {
          const parsed = this.parseDurableRow(row);
          if (parsed) {
            this.records.set(approvalId, parsed);
            return parsed;
          }
        }
      } catch {
        // Fall through to cache / legacy table
      }
    }

    const cached = this.records.get(approvalId);
    if (cached) return cached;

    if (!this.db) return null;
    const legacyRow = this.db.getApprovalOperation(approvalId);
    if (!legacyRow || !legacyRow.afterContent) return null;

    try {
      const parsed = JSON.parse(legacyRow.afterContent) as PersistedApprovalPayloadEnvelope;
      if (parsed?.kind !== 'unity_approval_binding_v1' || !parsed.record || !parsed.binding) {
        return null;
      }
      if (legacyRow.status === 'applied') {
        parsed.record.status = 'consumed';
      } else if (legacyRow.status === 'approved' && parsed.record.status === 'pending') {
        parsed.record.status = 'approved';
      } else if (
        legacyRow.status === 'rejected' &&
        (parsed.record.status === 'pending' || parsed.record.status === 'approved')
      ) {
        parsed.record.status = 'rejected';
      }
      this.records.set(approvalId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  private persistNewRecordToDb(envelope: PersistedApprovalPayloadEnvelope): void {
    if (!this.db) return;
    const { record } = envelope;

    // 1. Primary durable store: dedicated `unity_approval_records` table (Migration 013)
    if (this.hasDurableApprovalTable()) {
      try {
        this.db
          .getConnection()
          .prepare(
            `INSERT INTO unity_approval_records (
              approval_id, project_id, operation_kind, permission_category, status,
              plan_hash, project_state_fingerprint, requester_account_id, requester_member_id,
              requester_type, approver_account_id, approver_member_id, approver_session_id,
              approver_role, allow_agent_skill_install, approve_agent_skill_install,
              payload_json, created_at, expires_at, decided_at, consumed_at, revoked_at, revocation_reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            record.id,
            record.projectId,
            record.operationKind,
            record.permissionCategory,
            record.status,
            record.planHash,
            record.projectStateFingerprint,
            envelope.requesterAccountId ?? null,
            record.requesterId,
            record.requesterType,
            envelope.approverAccountId ?? null,
            record.approverMemberId,
            envelope.approverSessionId ?? null,
            record.approverRole,
            record.allowAgentSkillInstall ? 1 : 0,
            record.separateAgentSkillApproved ? 1 : 0,
            JSON.stringify(envelope),
            record.createdAt,
            record.expiresAt,
            record.decidedAt,
            record.consumedAt,
            null,
            record.rejectionReason,
          );
      } catch {
        // Non-fatal in minimal test schemas
      }
    }

    // 2. Legacy mirror into `approval_operations` when project FK exists (backward compatibility)
    if (!this.db.getProject(record.projectId)) return;
    try {
      const taskId = `unity_auth_task_${record.id}`;
      this.db.createTask({
        id: taskId,
        projectId: record.projectId,
        title: `Unity Approval: ${record.title}`,
        status: 'awaiting_approval',
        createdAt: record.createdAt,
      });
      this.db.insertApprovalOperation({
        id: record.id,
        batchId: `unity_batch_${record.id}`,
        taskId,
        projectId: record.projectId,
        batchTitle: record.title,
        batchSummary: record.commandPreview,
        operationType: 'unity_automation',
        targetPath: record.canonicalProjectRoot,
        description: `${record.operationKind} (${record.permissionCategory})`,
        consequences: record.rollbackNotice,
        beforeContent: record.projectStateFingerprint,
        afterContent: JSON.stringify(envelope),
        unifiedDiff: record.commandPreview,
        payloadHash: record.planHash,
        status: 'pending',
        createdAt: record.createdAt,
      });
    } catch {
      // Non-fatal if DB project FK is absent in isolated tests
    }
  }

  private persistStatusToDb(
    envelope: PersistedApprovalPayloadEnvelope,
    legacyDbStatus: 'approved' | 'rejected' | 'applied' | 'failed',
  ): void {
    if (!this.db) return;
    const { record } = envelope;
    const nowIso = new Date(this.now()).toISOString();

    if (this.hasDurableApprovalTable()) {
      try {
        this.db
          .getConnection()
          .prepare(
            `UPDATE unity_approval_records
             SET status = ?,
                 approver_account_id = ?,
                 approver_member_id = ?,
                 approver_session_id = ?,
                 approver_role = ?,
                 approve_agent_skill_install = ?,
                 payload_json = ?,
                 decided_at = ?,
                 revoked_at = CASE WHEN ? = 'revoked' THEN ? ELSE revoked_at END,
                 revocation_reason = ?
             WHERE approval_id = ?`,
          )
          .run(
            record.status,
            envelope.approverAccountId ?? null,
            record.approverMemberId,
            envelope.approverSessionId ?? null,
            record.approverRole,
            record.separateAgentSkillApproved ? 1 : 0,
            JSON.stringify(envelope),
            record.decidedAt ?? nowIso,
            record.status,
            nowIso,
            record.rejectionReason,
            record.id,
          );
      } catch {
        // Non-fatal
      }
    }

    try {
      const existing = this.db.getApprovalOperation(record.id);
      if (!existing) return;
      this.db.updateApprovalStatus(record.id, legacyDbStatus, record.decidedAt ?? nowIso);
      this.syncLegacyApprovalRow(envelope);
      if (legacyDbStatus === 'rejected') {
        this.db.updateTaskStatus(existing.taskId, 'rejected', nowIso);
      }
    } catch {
      // Non-fatal
    }
  }

  private syncLegacyApprovalRow(envelope: PersistedApprovalPayloadEnvelope): void {
    if (!this.db) return;
    const { record } = envelope;
    try {
      const existing = this.db.getApprovalOperation(record.id);
      if (!existing) return;
      this.db.updateApprovalAfterContent(record.id, JSON.stringify(envelope));
      if (record.status === 'consumed') {
        this.db.updateTaskStatus(
          existing.taskId,
          'completed',
          record.consumedAt ?? new Date(this.now()).toISOString(),
        );
      }
    } catch {
      // Non-fatal
    }
  }

  private logApprovalAudit(
    record: UnityApprovalRequestRecord,
    result: 'success' | 'rejected' | 'error' | 'info',
    summary: string,
  ): void {
    if (!this.db) return;
    if (!this.db.getProject(record.projectId)) return;
    try {
      this.db.insertActivityLog({
        id: `act_${crypto.randomUUID().slice(0, 12)}`,
        projectId: record.projectId,
        taskId: null,
        actor: 'user',
        eventType: result === 'rejected' ? 'approval_rejected' : 'approval_approved',
        summary,
        targetPath: record.canonicalProjectRoot,
        result,
        details: JSON.stringify({
          approvalId: record.id,
          operationKind: record.operationKind,
          permissionCategory: record.permissionCategory,
          planHash: record.planHash,
          projectStateFingerprint: record.projectStateFingerprint,
          approverMemberId: record.approverMemberId,
          approverDisplayName: record.approverDisplayName,
          approverRole: record.approverRole,
          status: record.status,
        }),
        timestamp: new Date(this.now()).toISOString(),
      });
    } catch {
      // Non-fatal
    }
  }
}
