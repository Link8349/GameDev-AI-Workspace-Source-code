import crypto from 'node:crypto';
import type { AuthenticatedPrincipal } from '../../shared/identityAndMindTypes';
import type { TeamMember } from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { TrustedIdentityService } from './identityService';

export const WORKSPACE_SESSION_HEADER = 'x-workspace-session';
export const DEFAULT_WORKSPACE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const MAX_WORKSPACE_SESSIONS = 256;
export const MAX_SSE_CLIENTS = 100;
export const MAX_SSE_CLIENTS_PER_IP = 20;

export class ApiSecurityError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 403) {
    super(message);
    this.name = 'ApiSecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface RequestAddressLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | null;
  ip?: string | undefined;
}

export interface VerifiedActorFirebaseUser {
  uid: string;
  email: string;
  displayName?: string;
}

export interface WorkspaceSessionRecord {
  sessionId: string;
  mode: 'local_preview';
  boundMemberId: string | null;
  boundEmail: string | null;
  createdAtMs: number;
  expiresAtMs: number;
}

export type ServerApiAuthContext =
  | { kind: 'firebase'; firebaseUser: VerifiedActorFirebaseUser }
  | { kind: 'oidc'; oidcPrincipal: AuthenticatedPrincipal }
  | { kind: 'local_preview'; workspaceSession: WorkspaceSessionRecord };

/**
 * Resolves the HTTP server bind address safely:
 * - Explicit `HOST` env var always wins (e.g. `HOST=0.0.0.0` for cloud/container deployments).
 * - Cloud Run / AI Studio hosted containers set `K_SERVICE`, which requires `0.0.0.0`.
 * - Local machines default strictly to loopback (`127.0.0.1`) so the API is never exposed on LAN.
 */
export function resolveServerBindHost(env: NodeJS.ProcessEnv = process.env): string {
  const explicitHost = env['HOST']?.trim();
  if (explicitHost) return explicitHost;
  if (env['K_SERVICE']?.trim() || env['K_REVISION']?.trim() || env['K_CONFIGURATION']?.trim()) {
    return '0.0.0.0';
  }
  return '127.0.0.1';
}

export function isLoopbackAddress(address: string | undefined | null): boolean {
  if (!address || typeof address !== 'string') return false;
  const normalized = address.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

/**
 * Returns true ONLY when the direct socket peer is loopback AND any forwarded client IP
 * (`x-forwarded-for`) is absent or also loopback.
 */
export function isLoopbackRequest(req: RequestAddressLike): boolean {
  const forwardedRaw = req.headers?.['x-forwarded-for'];
  const forwardedHeader = Array.isArray(forwardedRaw) ? forwardedRaw[0] : forwardedRaw;
  if (forwardedHeader && forwardedHeader.trim()) {
    const firstClientIp = forwardedHeader.split(',')[0]?.trim();
    if (!isLoopbackAddress(firstClientIp)) {
      return false;
    }
  }

  const socketAddr = req.socket?.remoteAddress;
  if (socketAddr !== undefined) {
    return isLoopbackAddress(socketAddr);
  }
  return isLoopbackAddress(req.ip);
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * Ephemeral in-memory session token manager for local/preview browser sessions.
 * Stores SHA-256 hashes only, bounds active sessions, and enforces expiration.
 */
export class WorkspaceSessionManager {
  private readonly sessions = new Map<string, WorkspaceSessionRecord>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; maxSessions?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_WORKSPACE_SESSION_TTL_MS;
    this.maxSessions = options.maxSessions ?? MAX_WORKSPACE_SESSIONS;
    this.now = options.now ?? (() => Date.now());
  }

  public issueSession(options: { boundMemberId?: string | null; boundEmail?: string | null } = {}): {
    sessionToken: string;
    session: WorkspaceSessionRecord;
  } {
    this.pruneExpired();
    if (this.sessions.size >= this.maxSessions) {
      // Evict oldest session to keep memory bounded
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }

    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(sessionToken);
    const createdAtMs = this.now();
    const session: WorkspaceSessionRecord = {
      sessionId: `wsess_${crypto.randomUUID().slice(0, 12)}`,
      mode: 'local_preview',
      boundMemberId: options.boundMemberId?.trim() || null,
      boundEmail: options.boundEmail?.trim().toLowerCase() || null,
      createdAtMs,
      expiresAtMs: createdAtMs + this.ttlMs,
    };
    this.sessions.set(tokenHash, session);
    return { sessionToken, session };
  }

  public verifySession(rawToken: string | undefined | null): WorkspaceSessionRecord | null {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const trimmed = rawToken.trim();
    if (trimmed.length < 24) return null;
    const tokenHash = sha256Hex(trimmed);
    const record = this.sessions.get(tokenHash);
    if (!record) return null;
    if (this.now() >= record.expiresAtMs) {
      this.sessions.delete(tokenHash);
      return null;
    }
    return record;
  }

  public revokeSession(rawToken: string | undefined | null): boolean {
    if (!rawToken || typeof rawToken !== 'string') return false;
    return this.sessions.delete(sha256Hex(rawToken.trim()));
  }

  public size(): number {
    this.pruneExpired();
    return this.sessions.size;
  }

  private pruneExpired(): void {
    const nowMs = this.now();
    for (const [key, record] of this.sessions.entries()) {
      if (nowMs >= record.expiresAtMs) {
        this.sessions.delete(key);
      }
    }
  }
}

export interface SseClientWriter {
  write(chunk: string): boolean | void;
  end(): void;
}

export interface SseClientMeta {
  projectId: string | null;
  clientIp: string;
}

/**
 * Bounded Server-Sent Events client registry enforcing global and per-IP connection limits.
 */
export class SseConnectionRegistry<TClient extends SseClientWriter = SseClientWriter> {
  private readonly clients = new Map<TClient, SseClientMeta>();
  private readonly ipCounts = new Map<string, number>();
  public readonly maxClients: number;
  public readonly maxPerIp: number;

  constructor(options: { maxClients?: number; maxPerIp?: number } = {}) {
    this.maxClients = options.maxClients ?? MAX_SSE_CLIENTS;
    this.maxPerIp = options.maxPerIp ?? MAX_SSE_CLIENTS_PER_IP;
  }

  public tryRegister(
    client: TClient,
    projectId: string | null,
    rawClientIp: string | undefined,
  ): { ok: true } | { ok: false; status: number; code: string; error: string } {
    const clientIp = (rawClientIp || 'unknown').trim().toLowerCase();
    if (this.clients.size >= this.maxClients) {
      return {
        ok: false,
        status: 503,
        code: 'SSE_LIMIT_REACHED',
        error: `Event stream connection limit reached (${this.maxClients} active connections).`,
      };
    }
    const perIpCount = this.ipCounts.get(clientIp) ?? 0;
    if (perIpCount >= this.maxPerIp) {
      return {
        ok: false,
        status: 429,
        code: 'SSE_PER_IP_LIMIT_REACHED',
        error: `Too many active event stream connections from this client (${this.maxPerIp} max).`,
      };
    }

    this.clients.set(client, { projectId, clientIp });
    this.ipCounts.set(clientIp, perIpCount + 1);
    return { ok: true };
  }

  public unregister(client: TClient): void {
    const meta = this.clients.get(client);
    if (!meta) return;
    this.clients.delete(client);
    const nextCount = (this.ipCounts.get(meta.clientIp) ?? 1) - 1;
    if (nextCount <= 0) {
      this.ipCounts.delete(meta.clientIp);
    } else {
      this.ipCounts.set(meta.clientIp, nextCount);
    }
  }

  public broadcast(projectId: string, payload: string): void {
    for (const [client, meta] of Array.from(this.clients.entries())) {
      if (meta.projectId && meta.projectId !== projectId) continue;
      try {
        client.write(payload);
      } catch {
        this.unregister(client);
      }
    }
  }

  public closeAll(): void {
    for (const client of Array.from(this.clients.keys())) {
      try {
        client.end();
      } catch {
        // Ignore already-closed client
      }
    }
    this.clients.clear();
    this.ipCounts.clear();
  }

  public size(): number {
    return this.clients.size;
  }
}

function findTeamForScope(
  db: WorkspaceDatabase,
  scope: { teamId?: string; projectId?: string },
) {
  if (scope.teamId) {
    return db.getTeam(scope.teamId);
  }
  if (scope.projectId) {
    return db.listTeamsForProject(scope.projectId)[0] ?? null;
  }
  return null;
}

function matchMemberForEmailOrId(
  members: TeamMember[],
  options: { memberId?: string | null; email?: string | null },
): TeamMember | null {
  if (options.memberId) {
    const byId = members.find((m) => m.id === options.memberId);
    if (byId) return byId;
  }
  if (options.email) {
    const normalized = options.email.trim().toLowerCase();
    const byEmail = members.find((m) => m.email.trim().toLowerCase() === normalized);
    if (byEmail) return byEmail;
  }
  return null;
}

/**
 * Resolves the authoritative TeamMember for an HTTP API mutation strictly from the
 * verified server auth context (Firebase ID token, OIDC session, or bound workspace session).
 * Never trusts a client-supplied `actorMemberId` to escalate roles; rejects mismatches with 403.
 */
export function resolveAuthoritativeActorMember(params: {
  apiAuth: ServerApiAuthContext | undefined;
  db: WorkspaceDatabase;
  identityService?: TrustedIdentityService;
  teamId?: string;
  projectId?: string;
  claimedMemberId?: string | null;
  required?: boolean;
}): TeamMember | null {
  if (!params.apiAuth) {
    throw new ApiSecurityError(
      'AUTHENTICATION_REQUIRED',
      'Authentication required before performing workspace mutations.',
      401,
    );
  }

  const team = findTeamForScope(params.db, { teamId: params.teamId, projectId: params.projectId });
  if (!team) {
    if (params.required) {
      throw new ApiSecurityError('TEAM_NOT_FOUND', 'Team workspace not found for this request.', 404);
    }
    return null;
  }

  const members = params.db.listTeamMembers(team.id);
  const claimed = params.claimedMemberId?.trim() || null;

  if (params.apiAuth.kind === 'firebase') {
    const email = params.apiAuth.firebaseUser.email.trim().toLowerCase();
    const resolved = matchMemberForEmailOrId(members, { email });
    if (!resolved) {
      throw new ApiSecurityError(
        'ACTOR_NOT_TEAM_MEMBER',
        `Authenticated account "${email}" is not a member of team "${team.name}".`,
        403,
      );
    }
    if (claimed && claimed !== resolved.id) {
      throw new ApiSecurityError(
        'ACTOR_IDENTITY_MISMATCH',
        'Requested actorMemberId does not match the authenticated session identity.',
        403,
      );
    }
    return resolved;
  }

  if (params.apiAuth.kind === 'oidc') {
    const principal = params.apiAuth.oidcPrincipal;
    const membership =
      principal.membership?.projectId === team.projectId
        ? principal.membership
        : params.identityService?.getProjectMembership(team.projectId, principal.account.id) ?? null;

    if (membership && membership.status !== 'active') {
      throw new ApiSecurityError(
        'MEMBERSHIP_INACTIVE',
        'Authenticated project membership is no longer active.',
        403,
      );
    }

    const resolved = matchMemberForEmailOrId(members, {
      memberId: membership?.memberId ?? null,
      email: principal.account.email,
    });
    if (!resolved) {
      throw new ApiSecurityError(
        'ACTOR_NOT_TEAM_MEMBER',
        `Authenticated account "${principal.account.email}" is not a member of team "${team.name}".`,
        403,
      );
    }
    if (claimed && claimed !== resolved.id) {
      throw new ApiSecurityError(
        'ACTOR_IDENTITY_MISMATCH',
        'Requested actorMemberId does not match the authenticated session identity.',
        403,
      );
    }
    return resolved;
  }

  // Local preview workspace session (only issued in non-production local/preview mode)
  const session = params.apiAuth.workspaceSession;
  if (session.boundMemberId || session.boundEmail) {
    const bound = matchMemberForEmailOrId(members, {
      memberId: session.boundMemberId,
      email: session.boundEmail,
    });
    if (!bound) {
      throw new ApiSecurityError(
        'ACTOR_NOT_TEAM_MEMBER',
        'Workspace session identity is not a member of this team.',
        403,
      );
    }
    if (claimed && claimed !== bound.id) {
      throw new ApiSecurityError(
        'ACTOR_IDENTITY_MISMATCH',
        'Requested actorMemberId does not match the active workspace session identity.',
        403,
      );
    }
    return bound;
  }

  // Unbound single-user local preview session: derive strictly from the team's local owner in SQLite,
  // never from client-supplied actorMemberId.
  const localOwner = members.find((m) => m.role === 'owner') ?? members[0] ?? null;
  if (!localOwner && params.required) {
    throw new ApiSecurityError('ACTOR_NOT_FOUND', 'No local workspace owner member found for this team.', 403);
  }
  return localOwner;
}

/**
 * Resolves the authoritative actor inside Electron main process strictly from the
 * local TrustedIdentityService desktop session (when configured/active) or the local
 * single-user SQLite workspace owner — NEVER trusting renderer-supplied `actorMemberId`.
 */
export function resolveTrustedDesktopActorMember(params: {
  db: WorkspaceDatabase;
  identityService: TrustedIdentityService;
  teamId?: string;
  projectId?: string;
  rendererClaimedMemberId?: string | null;
  required?: boolean;
}): TeamMember | null {
  const team = findTeamForScope(params.db, { teamId: params.teamId, projectId: params.projectId });
  if (!team) {
    if (params.required) {
      throw new ApiSecurityError('TEAM_NOT_FOUND', 'Team workspace not found for this request.', 404);
    }
    return null;
  }

  const members = params.db.listTeamMembers(team.id);
  const claimed = params.rendererClaimedMemberId?.trim() || null;

  const activeDesktopToken = params.identityService.getActiveDesktopSessionToken();
  if (activeDesktopToken) {
    const principal = params.identityService.verifySessionToken(activeDesktopToken, {
      projectId: team.projectId,
    });
    if (principal.membership && principal.membership.status !== 'active') {
      throw new ApiSecurityError('MEMBERSHIP_INACTIVE', 'Desktop session membership is not active.', 403);
    }
    const resolved = matchMemberForEmailOrId(members, {
      memberId: principal.membership?.memberId ?? null,
      email: principal.account.email,
    });
    if (!resolved) {
      throw new ApiSecurityError(
        'ACTOR_NOT_TEAM_MEMBER',
        `Desktop signed-in account "${principal.account.email}" is not a member of team "${team.name}".`,
        403,
      );
    }
    if (claimed && claimed !== resolved.id) {
      throw new ApiSecurityError(
        'ACTOR_IDENTITY_MISMATCH',
        'Renderer actorMemberId does not match the trusted Electron main-process identity.',
        403,
      );
    }
    return resolved;
  }

  if (params.identityService.isOidcConfigured()) {
    throw new ApiSecurityError(
      'UNAUTHENTICATED',
      'OIDC authentication is configured. Sign in with your desktop account before performing team actions.',
      401,
    );
  }

  // Single-user local desktop workspace without OIDC: derive strictly from local owner in SQLite,
  // ignoring renderer-supplied actorMemberId.
  const localOwner = members.find((m) => m.role === 'owner') ?? members[0] ?? null;
  if (!localOwner && params.required) {
    throw new ApiSecurityError('ACTOR_NOT_FOUND', 'No local workspace owner member found for this team.', 403);
  }
  return localOwner;
}
