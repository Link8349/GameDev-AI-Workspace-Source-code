import crypto from 'node:crypto';
import type {
  AuthClientType,
  AuthenticatedPrincipal,
  AuthSessionSummary,
  OidcProviderConfigurationStatus,
  PersonalAgentRecord,
  PkceAuthorizationTransaction,
  PrivateMemberContextPayload,
  ProjectMembershipRecord,
  UserAccountRecord,
} from '../../shared/identityAndMindTypes';
import type { TeamRole } from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';

export const SESSION_COOKIE_NAME = 'gamedev_ws_session';
export const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const DEFAULT_PKCE_TX_TTL_MS = 10 * 60 * 1000; // 10 minutes

export class IdentitySecurityError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 401) {
    super(message);
    this.name = 'IdentitySecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface OidcProviderConfig {
  issuer: string;
  clientId: string;
  audience: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  redirectUri: string;
}

export interface VerifiedOidcClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  nbf?: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
}

export interface DesktopSecretStore {
  isAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

export interface TrustedIdentityServiceOptions {
  db: WorkspaceDatabase;
  env?: NodeJS.ProcessEnv;
  oidcConfig?: OidcProviderConfig | null;
  /** Optional JWKS / public-key resolver for RS256/ES256 ID token verification (supports deterministic test keys). */
  keyResolver?: (kid: string | undefined, alg: string) => Promise<crypto.KeyObject | null> | crypto.KeyObject | null;
  desktopSecretStore?: DesktopSecretStore | null;
  sessionTtlMs?: number;
  now?: () => number;
}

interface StoredPkceTransaction extends PkceAuthorizationTransaction {
  codeVerifier: string;
  createdAtMs: number;
  expiresAtMs: number;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, '');
}

/**
 * Validates RFC 8252 native-app redirect URIs (strictly loopback 127.0.0.1 / [::1]
 * or approved custom scheme, never wildcard or remote untrusted origins).
 */
export function validateOidcRedirectUri(redirectUri: string, clientType: AuthClientType): void {
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new IdentitySecurityError('INVALID_REDIRECT_URI', `Malformed OIDC redirect_uri: "${redirectUri}".`, 400);
  }

  if (clientType === 'electron_desktop') {
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === '::1');
    const isApprovedCustomScheme = parsed.protocol === 'gamedev-workspace:';
    if (!isLoopbackHttp && !isApprovedCustomScheme) {
      throw new IdentitySecurityError(
        'UNSAFE_DESKTOP_REDIRECT_URI',
        'RFC 8252 requires Electron Desktop OIDC redirect_uri to use loopback (http://127.0.0.1:<port>/callback) or the app-owned custom scheme.',
        400,
      );
    }
    return;
  }

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) {
    throw new IdentitySecurityError(
      'UNSAFE_BROWSER_REDIRECT_URI',
      'Browser Preview OIDC redirect_uri must use HTTPS (or localhost during local development).',
      400,
    );
  }
}

export function extractSessionTokenFromCookieHeader(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = decodeURIComponent(part.slice(idx + 1).trim());
      return value || null;
    }
  }
  return null;
}

export function formatSessionSetCookieHeader(
  rawSessionToken: string,
  options: { maxAgeSeconds?: number; secure?: boolean; clear?: boolean } = {},
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${options.clear ? '' : encodeURIComponent(rawSessionToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.clear ? 0 : Math.max(0, Math.floor(options.maxAgeSeconds ?? DEFAULT_SESSION_TTL_MS / 1000))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function resolveEnvOidcConfig(env: NodeJS.ProcessEnv): OidcProviderConfig | null {
  const issuerRaw = env.GAMEDEV_OIDC_ISSUER?.trim();
  const clientId = env.GAMEDEV_OIDC_CLIENT_ID?.trim();
  if (!issuerRaw || !clientId) return null;
  const issuer = normalizeIssuer(issuerRaw);
  return {
    issuer,
    clientId,
    audience: env.GAMEDEV_OIDC_AUDIENCE?.trim() || clientId,
    authorizationEndpoint: env.GAMEDEV_OIDC_AUTH_ENDPOINT?.trim() || `${issuer}/authorize`,
    tokenEndpoint: env.GAMEDEV_OIDC_TOKEN_ENDPOINT?.trim() || `${issuer}/oauth/token`,
    jwksUri: env.GAMEDEV_OIDC_JWKS_URI?.trim() || `${issuer}/.well-known/jwks.json`,
    redirectUri: env.GAMEDEV_OIDC_REDIRECT_URI?.trim() || 'http://127.0.0.1:49210/oidc/callback',
  };
}

/**
 * Provider-Neutral Trusted Identity, OIDC/PKCE (RFC 8252 / RFC 9700) & Personal Agent Binding Service.
 *
 * Security invariants:
 * - Never implements a homemade password login system.
 * - Never stores raw session tokens in SQLite (stores SHA-256 hash only).
 * - Never stores authentication tokens in renderer state, localStorage, logs, or Shared Project Mind.
 * - Fails closed when no genuine OIDC identity provider is configured (consequential multi-member
 *   Unity approvals remain disabled until a real OIDC provider is provisioned and verified).
 * - Decouples Team Workspace `Acting as` UI selection from authenticated identity and RBAC.
 */
export class TrustedIdentityService {
  private readonly db: WorkspaceDatabase;
  private readonly oidcConfig: OidcProviderConfig | null;
  private readonly keyResolver?: TrustedIdentityServiceOptions['keyResolver'];
  private readonly desktopSecretStore?: DesktopSecretStore | null;
  private readonly sessionTtlMs: number;
  private readonly now: () => number;
  private readonly pkceTransactions = new Map<string, StoredPkceTransaction>();
  private readonly encryptedDesktopSessionBlobs = new Map<string, Buffer>();
  private activeDesktopSessionAccountId: string | null = null;
  private activeDesktopRawSessionToken: string | null = null;

  constructor(options: TrustedIdentityServiceOptions) {
    this.db = options.db;
    this.oidcConfig = options.oidcConfig !== undefined ? options.oidcConfig : resolveEnvOidcConfig(options.env ?? process.env);
    this.keyResolver = options.keyResolver;
    this.desktopSecretStore = options.desktopSecretStore ?? null;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public isOidcConfigured(): boolean {
    return Boolean(this.oidcConfig && this.oidcConfig.issuer && this.oidcConfig.clientId);
  }

  public getAuthConfigurationStatus(): OidcProviderConfigurationStatus {
    const configured = this.isOidcConfigured();
    const missingRequirements: string[] = [];
    if (!this.oidcConfig?.issuer) {
      missingRequirements.push('GAMEDEV_OIDC_ISSUER (trusted OpenID Connect provider issuer URL, e.g., Entra ID, Auth0, Keycloak, or Google OIDC)');
    }
    if (!this.oidcConfig?.clientId) {
      missingRequirements.push('GAMEDEV_OIDC_CLIENT_ID (public native-app OAuth 2.0 client ID; NO client secret embedded in Electron)');
    }

    return {
      configured,
      providerMode: configured ? 'oidc_configured' : 'unconfigured_fail_closed',
      issuer: this.oidcConfig?.issuer ?? null,
      clientIdConfigured: Boolean(this.oidcConfig?.clientId),
      audience: this.oidcConfig?.audience ?? null,
      redirectUri: this.oidcConfig?.redirectUri ?? null,
      desktopFlow: 'rfc8252_pkce_s256_loopback',
      browserFlow: 'backend_httponly_session_cookie',
      multiMemberUnityApprovalsEnabled: configured,
      missingRequirements,
      provisioningInstructions: configured
        ? [
            'OIDC provider metadata is configured. Sign in via system browser (PKCE S256) on Desktop or secure backend HttpOnly session on Browser Preview.',
          ]
        : [
            '1. Select a trusted OpenID Connect provider (e.g., Microsoft Entra ID, Auth0, Okta, Keycloak, or Google OIDC).',
            '2. Register a public native application client (PKCE S256 required, NO embedded client secret) with loopback redirect URI http://127.0.0.1:<port>/oidc/callback (RFC 8252).',
            '3. For Browser Preview, configure a backend-only OIDC callback route issuing HttpOnly/SameSite=Lax session cookies.',
            '4. Set GAMEDEV_OIDC_ISSUER and GAMEDEV_OIDC_CLIENT_ID (plus optional GAMEDEV_OIDC_AUDIENCE, GAMEDEV_OIDC_REDIRECT_URI) in server/desktop environment.',
            '5. Until configured and tested, consequential multi-member Unity approvals fail closed.',
          ],
    };
  }

  /**
   * Starts an RFC 8252 / RFC 9700 Authorization Code + PKCE S256 transaction.
   * Fails closed if no trusted OIDC provider is configured.
   */
  public createPkceAuthorizationTransaction(input: {
    clientType: AuthClientType;
    redirectUri?: string;
    scope?: string;
  }): PkceAuthorizationTransaction {
    if (!this.oidcConfig) {
      throw new IdentitySecurityError(
        'OIDC_PROVIDER_NOT_CONFIGURED',
        'No trusted OpenID Connect provider is configured. Configure GAMEDEV_OIDC_ISSUER and GAMEDEV_OIDC_CLIENT_ID before signing in.',
        503,
      );
    }

    const redirectUri = input.redirectUri?.trim() || this.oidcConfig.redirectUri;
    validateOidcRedirectUri(redirectUri, input.clientType);

    const transactionId = `pkce_${crypto.randomUUID()}`;
    const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
    const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier, 'ascii').digest());
    const state = base64UrlEncode(crypto.randomBytes(24));
    const nonce = base64UrlEncode(crypto.randomBytes(24));
    const createdAtMs = this.now();
    const expiresAtMs = createdAtMs + DEFAULT_PKCE_TX_TTL_MS;

    const url = new URL(this.oidcConfig.authorizationEndpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.oidcConfig.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', input.scope?.trim() || 'openid profile email');
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    const stored: StoredPkceTransaction = {
      transactionId,
      authorizationUrl: url.toString(),
      state,
      nonce,
      codeChallenge,
      codeChallengeMethod: 'S256',
      redirectUri,
      clientType: input.clientType,
      expiresAt: new Date(expiresAtMs).toISOString(),
      codeVerifier,
      createdAtMs,
      expiresAtMs,
    };
    this.pkceTransactions.set(transactionId, stored);

    // Return public transaction metadata only (NEVER expose codeVerifier to renderer)
    return {
      transactionId: stored.transactionId,
      authorizationUrl: stored.authorizationUrl,
      state: stored.state,
      nonce: stored.nonce,
      codeChallenge: stored.codeChallenge,
      codeChallengeMethod: stored.codeChallengeMethod,
      redirectUri: stored.redirectUri,
      clientType: stored.clientType,
      expiresAt: stored.expiresAt,
    };
  }

  /**
   * Validates callback state + redirect URI and consumes the single-use PKCE transaction.
   */
  public consumePkceCallback(input: {
    transactionId: string;
    state: string;
    redirectUri: string;
  }): { codeVerifier: string; nonce: string; clientType: AuthClientType } {
    const tx = this.pkceTransactions.get(input.transactionId);
    if (!tx) {
      throw new IdentitySecurityError('PKCE_TRANSACTION_UNKNOWN', 'Unknown or already consumed OIDC authorization transaction.', 400);
    }
    this.pkceTransactions.delete(input.transactionId);

    if (this.now() > tx.expiresAtMs) {
      throw new IdentitySecurityError('PKCE_TRANSACTION_EXPIRED', 'OIDC authorization transaction expired.', 401);
    }
    if (!crypto.timingSafeEqual(Buffer.from(tx.state), Buffer.from(input.state || ''))) {
      throw new IdentitySecurityError('OIDC_STATE_MISMATCH', 'OIDC callback state parameter mismatch (possible CSRF).', 403);
    }
    if (tx.redirectUri !== input.redirectUri) {
      throw new IdentitySecurityError('OIDC_REDIRECT_MISMATCH', 'OIDC callback redirect_uri does not match transaction.', 403);
    }
    return {
      codeVerifier: tx.codeVerifier,
      nonce: tx.nonce,
      clientType: tx.clientType,
    };
  }

  /**
   * Cryptographically verifies an OIDC ID Token (RS256 or ES256) strictly validating
   * signature, issuer, audience, expiry, not-before, subject, and nonce.
   */
  public async verifyOidcIdToken(
    idToken: string,
    options: { expectedNonce?: string } = {},
  ): Promise<VerifiedOidcClaims> {
    if (!this.oidcConfig) {
      throw new IdentitySecurityError(
        'OIDC_PROVIDER_NOT_CONFIGURED',
        'Cannot verify ID token: OIDC provider is not configured.',
        503,
      );
    }
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      throw new IdentitySecurityError('INVALID_ID_TOKEN', 'Malformed JWT ID token.', 401);
    }
    const [headerB64, payloadB64, sigB64] = parts;
    let header: { alg?: string; kid?: string; typ?: string };
    let claims: VerifiedOidcClaims;
    try {
      header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
      claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    } catch {
      throw new IdentitySecurityError('INVALID_ID_TOKEN', 'Unable to parse JWT header or payload.', 401);
    }

    if (header.alg !== 'RS256' && header.alg !== 'ES256') {
      throw new IdentitySecurityError(
        'UNSUPPORTED_JWT_ALG',
        `Unsupported or insecure JWT algorithm "${header.alg ?? 'none'}". Only RS256 and ES256 are accepted.`,
        401,
      );
    }

    if (!this.keyResolver) {
      throw new IdentitySecurityError(
        'JWKS_VERIFIER_UNAVAILABLE',
        'No JWKS key verifier is configured for live OIDC signature validation.',
        503,
      );
    }
    const publicKey = await this.keyResolver(header.kid, header.alg);
    if (!publicKey) {
      throw new IdentitySecurityError('JWKS_KEY_NOT_FOUND', `Signing key "${header.kid ?? 'default'}" not found.`, 401);
    }

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
    const signature = base64UrlDecode(sigB64);
    const verified =
      header.alg === 'ES256'
        ? crypto.verify('sha256', signingInput, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
        : crypto.verify('sha256', signingInput, publicKey, signature);

    if (!verified) {
      throw new IdentitySecurityError('INVALID_ID_TOKEN_SIGNATURE', 'OIDC ID token cryptographic signature verification failed.', 401);
    }

    const nowSec = Math.floor(this.now() / 1000);
    if (!claims.iss || normalizeIssuer(claims.iss) !== normalizeIssuer(this.oidcConfig.issuer)) {
      throw new IdentitySecurityError('OIDC_ISSUER_MISMATCH', 'OIDC token issuer does not match configured trusted issuer.', 401);
    }
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.oidcConfig.audience) && !audiences.includes(this.oidcConfig.clientId)) {
      throw new IdentitySecurityError('OIDC_AUDIENCE_MISMATCH', 'OIDC token audience does not match configured client/audience.', 401);
    }
    if (!claims.sub || typeof claims.sub !== 'string' || !claims.sub.trim()) {
      throw new IdentitySecurityError('OIDC_SUBJECT_MISSING', 'OIDC token is missing required subject (sub).', 401);
    }
    if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
      throw new IdentitySecurityError('OIDC_TOKEN_EXPIRED', 'OIDC ID token has expired.', 401);
    }
    if (typeof claims.nbf === 'number' && claims.nbf > nowSec + 30) {
      throw new IdentitySecurityError('OIDC_TOKEN_NOT_YET_VALID', 'OIDC ID token is not yet valid (nbf).', 401);
    }
    if (options.expectedNonce && claims.nonce !== options.expectedNonce) {
      throw new IdentitySecurityError('OIDC_NONCE_MISMATCH', 'OIDC ID token nonce mismatch.', 401);
    }

    return claims;
  }

  /**
   * Completes authentication from a cryptographically verified OIDC ID token,
   * upserts the individual user account, and mints a server-authoritative session.
   * Raw session token is returned ONLY to the server/main-process caller (for HttpOnly cookie
   * or OS safeStorage) and is NEVER persisted in plaintext in SQLite.
   */
  public async authenticateWithVerifiedIdToken(input: {
    idToken: string;
    clientType: AuthClientType;
    expectedNonce?: string;
    ttlMs?: number;
  }): Promise<{
    account: UserAccountRecord;
    session: AuthSessionSummary;
    rawSessionToken: string;
  }> {
    const claims = await this.verifyOidcIdToken(input.idToken, { expectedNonce: input.expectedNonce });
    const email = (claims.email || `${claims.sub}@oidc.invalid`).trim().toLowerCase();
    const displayName = (claims.name || claims.preferred_username || email.split('@')[0] || 'Team Member').trim();
    const account = this.upsertAccountFromOidc({
      oidcIssuer: normalizeIssuer(claims.iss),
      oidcSubject: claims.sub.trim(),
      email,
      displayName,
    });

    if (account.status !== 'active') {
      throw new IdentitySecurityError(
        'ACCOUNT_INACTIVE',
        `User account "${account.email}" is ${account.status} and cannot sign in.`,
        403,
      );
    }

    const rawSessionToken = base64UrlEncode(crypto.randomBytes(32));
    const tokenHash = sha256Hex(rawSessionToken);
    const issuedAtMs = this.now();
    const ttl = Math.max(60_000, input.ttlMs ?? this.sessionTtlMs);
    const expiresAtMs = issuedAtMs + ttl;
    const sessionId = `sess_${crypto.randomUUID()}`;
    const issuedAt = new Date(issuedAtMs).toISOString();
    const expiresAt = new Date(expiresAtMs).toISOString();
    const audience = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud;

    this.db.getConnection()
      .prepare(
        `INSERT INTO auth_sessions (
           id, account_id, token_hash, client_type, oidc_issuer, oidc_audience, nonce_hash,
           issued_at, expires_at, revoked_at, revocation_reason, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        sessionId,
        account.id,
        tokenHash,
        input.clientType,
        normalizeIssuer(claims.iss),
        audience,
        claims.nonce ? sha256Hex(claims.nonce) : null,
        issuedAt,
        expiresAt,
        issuedAt,
      );

    // If running in Electron Desktop, track active desktop session strictly in main-process memory / OS safeStorage
    if (input.clientType === 'electron_desktop') {
      this.activeDesktopSessionAccountId = account.id;
      if (this.desktopSecretStore?.isAvailable()) {
        this.encryptedDesktopSessionBlobs.set(account.id, this.desktopSecretStore.encryptString(rawSessionToken));
        this.activeDesktopRawSessionToken = null;
      } else {
        this.activeDesktopRawSessionToken = rawSessionToken;
      }
    }

    return {
      account,
      session: {
        sessionId,
        accountId: account.id,
        email: account.email,
        displayName: account.displayName,
        oidcIssuer: normalizeIssuer(claims.iss),
        oidcAudience: audience,
        clientType: input.clientType,
        issuedAt,
        expiresAt,
        revokedAt: null,
        lastSeenAt: issuedAt,
      },
      rawSessionToken,
    };
  }

  public getEncryptedDesktopSessionToken(accountId: string): string | null {
    if (!this.desktopSecretStore?.isAvailable()) return null;
    const blob = this.encryptedDesktopSessionBlobs.get(accountId);
    if (!blob) return null;
    return this.desktopSecretStore.decryptString(blob);
  }

  /**
   * Returns the active Electron desktop session token strictly inside the main process
   * (never exposed to renderer IPC). Returns null if no desktop user is signed in.
   */
  public getActiveDesktopSessionToken(): string | null {
    if (this.activeDesktopSessionAccountId && this.desktopSecretStore?.isAvailable()) {
      const decrypted = this.getEncryptedDesktopSessionToken(this.activeDesktopSessionAccountId);
      if (decrypted) return decrypted;
    }
    return this.activeDesktopRawSessionToken;
  }

  /**
   * Resolves and strictly validates a session token against SQLite:
   * checks existence, revocation, expiry, account active status, issuer match,
   * and optional project membership + personal Agent binding.
   */
  public verifySessionToken(
    rawSessionToken: string | null | undefined,
    options: { projectId?: string; requireActiveMembership?: boolean } = {},
  ): AuthenticatedPrincipal {
    if (!rawSessionToken || !rawSessionToken.trim()) {
      throw new IdentitySecurityError('UNAUTHENTICATED', 'Authentication required. Sign in with an individual team account.', 401);
    }

    const tokenHash = sha256Hex(rawSessionToken.trim());
    const row = this.db.getConnection()
      .prepare(
        `SELECT s.id AS session_id, s.account_id, s.client_type, s.oidc_issuer, s.oidc_audience,
                s.issued_at, s.expires_at, s.revoked_at, s.revocation_reason, s.last_seen_at,
                a.id AS acc_id, a.oidc_issuer AS acc_issuer, a.oidc_subject AS acc_sub,
                a.email, a.display_name, a.status AS acc_status, a.created_at AS acc_created, a.updated_at AS acc_updated
         FROM auth_sessions s
         JOIN user_accounts a ON a.id = s.account_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) {
      throw new IdentitySecurityError('SESSION_INVALID', 'Session token is invalid or unrecognized.', 401);
    }
    if (row.revoked_at) {
      throw new IdentitySecurityError(
        'SESSION_REVOKED',
        `Session has been revoked${row.revocation_reason ? `: ${String(row.revocation_reason)}` : ''}.`,
        401,
      );
    }
    if (Date.parse(String(row.expires_at)) <= this.now()) {
      throw new IdentitySecurityError('SESSION_EXPIRED', 'Session has expired. Please sign in again.', 401);
    }
    if (String(row.acc_status) !== 'active') {
      throw new IdentitySecurityError('ACCOUNT_REVOKED', 'User account is suspended or revoked.', 403);
    }
    if (this.oidcConfig && normalizeIssuer(String(row.oidc_issuer)) !== normalizeIssuer(this.oidcConfig.issuer)) {
      throw new IdentitySecurityError('SESSION_ISSUER_MISMATCH', 'Session issuer no longer matches configured OIDC issuer.', 401);
    }

    const nowIso = new Date(this.now()).toISOString();
    this.db.getConnection().prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?').run(nowIso, String(row.session_id));

    const account: UserAccountRecord = {
      id: String(row.acc_id),
      oidcIssuer: String(row.acc_issuer),
      oidcSubject: String(row.acc_sub),
      email: String(row.email),
      displayName: String(row.display_name),
      status: String(row.acc_status) as UserAccountRecord['status'],
      createdAt: String(row.acc_created),
      updatedAt: String(row.acc_updated),
    };

    let membership: ProjectMembershipRecord | null = null;
    let personalAgent: PersonalAgentRecord | null = null;

    if (options.projectId) {
      membership = this.getProjectMembership(options.projectId, account.id);
      if (options.requireActiveMembership && (!membership || membership.status !== 'active')) {
        throw new IdentitySecurityError(
          'PROJECT_MEMBERSHIP_REQUIRED',
          `Account "${account.email}" does not have an active membership for project "${options.projectId}".`,
          403,
        );
      }
      if (membership && membership.status === 'active') {
        personalAgent = this.getPersonalAgent(account.id, options.projectId);
      }
    }

    return {
      sessionId: String(row.session_id),
      account,
      clientType: String(row.client_type) as AuthClientType,
      oidcIssuer: String(row.oidc_issuer),
      oidcAudience: String(row.oidc_audience),
      membership,
      personalAgent,
    };
  }

  public revokeSession(sessionId: string, reason = 'user_logout'): boolean {
    const nowIso = new Date(this.now()).toISOString();
    const res = this.db.getConnection()
      .prepare('UPDATE auth_sessions SET revoked_at = ?, revocation_reason = ? WHERE id = ? AND revoked_at IS NULL')
      .run(nowIso, reason, sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  public revokeSessionByToken(rawSessionToken: string, reason = 'user_logout'): boolean {
    const tokenHash = sha256Hex(rawSessionToken.trim());
    if (this.activeDesktopRawSessionToken && sha256Hex(this.activeDesktopRawSessionToken) === tokenHash) {
      this.activeDesktopRawSessionToken = null;
      this.activeDesktopSessionAccountId = null;
    }
    const nowIso = new Date(this.now()).toISOString();
    const res = this.db.getConnection()
      .prepare('UPDATE auth_sessions SET revoked_at = ?, revocation_reason = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(nowIso, reason, tokenHash);
    return Number(res.changes ?? 0) > 0;
  }

  public revokeAllSessionsForAccount(accountId: string, reason = 'account_sessions_revoked'): number {
    const nowIso = new Date(this.now()).toISOString();
    this.encryptedDesktopSessionBlobs.delete(accountId);
    if (this.activeDesktopSessionAccountId === accountId) {
      this.activeDesktopSessionAccountId = null;
      this.activeDesktopRawSessionToken = null;
    }
    const res = this.db.getConnection()
      .prepare('UPDATE auth_sessions SET revoked_at = ?, revocation_reason = ? WHERE account_id = ? AND revoked_at IS NULL')
      .run(nowIso, reason, accountId);
    return Number(res.changes ?? 0);
  }

  // --- Project Memberships & Team Member Lifecycle (PART C10) ---

  public grantOrInviteProjectMembership(input: {
    projectId: string;
    teamId: string;
    accountId: string;
    memberId?: string | null;
    role: TeamRole;
    status?: 'invited' | 'active';
    invitedByAccountId?: string | null;
    agentName?: string;
    agentModel?: string;
  }): { membership: ProjectMembershipRecord; personalAgent: PersonalAgentRecord } {
    const account = this.getAccountById(input.accountId);
    if (!account) {
      throw new IdentitySecurityError('ACCOUNT_NOT_FOUND', `User account not found: ${input.accountId}`, 404);
    }
    const nowIso = new Date(this.now()).toISOString();
    const status = input.status ?? 'active';

    const agent = this.ensurePersonalAgent({
      accountId: account.id,
      projectId: input.projectId,
      agentName: input.agentName ?? `${account.displayName.split(/\s+/)[0]}-Gemini-CLI`,
      agentModel: input.agentModel ?? 'gemini-3.8-flash',
    });

    const existing = this.getProjectMembership(input.projectId, account.id);
    const membershipId = existing?.id ?? `pmem_${crypto.randomUUID().slice(0, 12)}`;
    this.db.getConnection()
      .prepare(
        `INSERT INTO project_memberships (
           id, project_id, team_id, account_id, member_id, role, status,
           invited_by_account_id, personal_agent_id, created_at, updated_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(project_id, account_id) DO UPDATE SET
           team_id = excluded.team_id,
           member_id = COALESCE(excluded.member_id, project_memberships.member_id),
           role = excluded.role,
           status = excluded.status,
           personal_agent_id = excluded.personal_agent_id,
           updated_at = excluded.updated_at,
           revoked_at = NULL`,
      )
      .run(
        membershipId,
        input.projectId,
        input.teamId,
        account.id,
        input.memberId ?? existing?.memberId ?? null,
        input.role,
        status,
        input.invitedByAccountId ?? existing?.invitedByAccountId ?? null,
        agent.id,
        existing?.createdAt ?? nowIso,
        nowIso,
      );

    return {
      membership: this.getProjectMembership(input.projectId, account.id)!,
      personalAgent: agent,
    };
  }

  public acceptProjectInvitation(projectId: string, accountId: string): ProjectMembershipRecord {
    const existing = this.getProjectMembership(projectId, accountId);
    if (!existing) {
      throw new IdentitySecurityError('INVITATION_NOT_FOUND', 'No project invitation found for this account.', 404);
    }
    if (existing.status === 'revoked') {
      throw new IdentitySecurityError('MEMBERSHIP_REVOKED', 'This project membership was revoked and cannot be accepted.', 403);
    }
    const nowIso = new Date(this.now()).toISOString();
    this.db.getConnection()
      .prepare('UPDATE project_memberships SET status = ?, updated_at = ? WHERE project_id = ? AND account_id = ?')
      .run('active', nowIso, projectId, accountId);
    this.db.getConnection()
      .prepare('UPDATE personal_agents SET status = ?, updated_at = ? WHERE account_id = ? AND project_id = ? AND status = ?')
      .run('idle', nowIso, accountId, projectId, 'disabled');
    return this.getProjectMembership(projectId, accountId)!;
  }

  public updateProjectMemberRole(input: {
    projectId: string;
    targetAccountId: string;
    newRole: TeamRole;
    actorPrincipal: AuthenticatedPrincipal;
  }): ProjectMembershipRecord {
    const actorMembership = this.getProjectMembership(input.projectId, input.actorPrincipal.account.id);
    if (!actorMembership || actorMembership.status !== 'active' || (actorMembership.role !== 'owner' && actorMembership.role !== 'lead')) {
      throw new IdentitySecurityError('ROLE_CHANGE_FORBIDDEN', 'Only an authenticated project Owner or Lead can change roles.', 403);
    }
    const target = this.getProjectMembership(input.projectId, input.targetAccountId);
    if (!target || target.status !== 'active') {
      throw new IdentitySecurityError('MEMBER_NOT_FOUND', 'Target project member not found or inactive.', 404);
    }
    if (target.role === 'owner' && actorMembership.role !== 'owner') {
      throw new IdentitySecurityError('OWNER_PROTECTED', 'Only an Owner can modify another Owner role.', 403);
    }
    const nowIso = new Date(this.now()).toISOString();
    this.db.getConnection()
      .prepare('UPDATE project_memberships SET role = ?, updated_at = ? WHERE project_id = ? AND account_id = ?')
      .run(input.newRole, nowIso, input.projectId, input.targetAccountId);
    return this.getProjectMembership(input.projectId, input.targetAccountId)!;
  }

  /**
   * PART C10 — Revokes a member's project access, expires their active sessions,
   * and disables their personal Agent while preserving all historical decisions and audit attribution.
   */
  public revokeProjectMembership(input: {
    projectId: string;
    targetAccountId: string;
    actorPrincipal: AuthenticatedPrincipal;
    revokeActiveSessions?: boolean;
  }): { membership: ProjectMembershipRecord; revokedSessionsCount: number } {
    const actorMembership = this.getProjectMembership(input.projectId, input.actorPrincipal.account.id);
    if (!actorMembership || actorMembership.status !== 'active' || (actorMembership.role !== 'owner' && actorMembership.role !== 'lead')) {
      throw new IdentitySecurityError('MEMBER_REVOCATION_FORBIDDEN', 'Only an authenticated project Owner or Lead can revoke memberships.', 403);
    }
    const target = this.getProjectMembership(input.projectId, input.targetAccountId);
    if (!target) {
      throw new IdentitySecurityError('MEMBER_NOT_FOUND', 'Target project member not found.', 404);
    }
    if (target.role === 'owner') {
      throw new IdentitySecurityError('OWNER_PROTECTED', 'Cannot revoke the project Owner membership.', 403);
    }
    const nowIso = new Date(this.now()).toISOString();
    this.db.getConnection()
      .prepare('UPDATE project_memberships SET status = ?, revoked_at = ?, updated_at = ? WHERE project_id = ? AND account_id = ?')
      .run('revoked', nowIso, nowIso, input.projectId, input.targetAccountId);
    this.db.getConnection()
      .prepare('UPDATE personal_agents SET status = ?, updated_at = ? WHERE account_id = ? AND project_id = ?')
      .run('disabled', nowIso, input.targetAccountId, input.projectId);

    const revokedSessionsCount =
      input.revokeActiveSessions !== false
        ? this.revokeAllSessionsForAccount(input.targetAccountId, `membership_revoked:${input.projectId}`)
        : 0;

    return {
      membership: this.getProjectMembership(input.projectId, input.targetAccountId)!,
      revokedSessionsCount,
    };
  }

  public getProjectMembership(projectId: string, accountId: string): ProjectMembershipRecord | null {
    const row = this.db.getConnection()
      .prepare(
        `SELECT pm.*, a.email, a.display_name
         FROM project_memberships pm
         JOIN user_accounts a ON a.id = pm.account_id
         WHERE pm.project_id = ? AND pm.account_id = ?`,
      )
      .get(projectId, accountId) as Record<string, unknown> | undefined;
    return row ? this.mapMembershipRow(row) : null;
  }

  public listProjectMemberships(projectId: string): ProjectMembershipRecord[] {
    const rows = this.db.getConnection()
      .prepare(
        `SELECT pm.*, a.email, a.display_name
         FROM project_memberships pm
         JOIN user_accounts a ON a.id = pm.account_id
         WHERE pm.project_id = ?
         ORDER BY pm.created_at ASC`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMembershipRow(r));
  }

  // --- Personal Agent & Private Member Context (PART B & C9) ---

  public ensurePersonalAgent(input: {
    accountId: string;
    projectId: string;
    agentName: string;
    agentModel?: string;
  }): PersonalAgentRecord {
    const existing = this.getPersonalAgent(input.accountId, input.projectId);
    if (existing) return existing;
    const nowIso = new Date(this.now()).toISOString();
    const id = `pagent_${crypto.randomUUID().slice(0, 12)}`;
    this.db.getConnection()
      .prepare(
        `INSERT INTO personal_agents (
           id, account_id, project_id, agent_name, agent_model, status, last_sync_seq, private_context_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'idle', 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.accountId,
        input.projectId,
        input.agentName.trim(),
        input.agentModel?.trim() || 'gemini-3.8-flash',
        JSON.stringify({ conversations: [], notes: [], drafts: [] }),
        nowIso,
        nowIso,
      );
    return this.getPersonalAgent(input.accountId, input.projectId)!;
  }

  public getPersonalAgent(accountId: string, projectId: string): PersonalAgentRecord | null {
    const row = this.db.getConnection()
      .prepare('SELECT * FROM personal_agents WHERE account_id = ? AND project_id = ?')
      .get(accountId, projectId) as Record<string, unknown> | undefined;
    return row ? this.mapAgentRow(row) : null;
  }

  public listPersonalAgentsForProject(projectId: string): PersonalAgentRecord[] {
    const rows = this.db.getConnection()
      .prepare('SELECT * FROM personal_agents WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAgentRow(r));
  }

  /**
   * Private member context (conversations, notes, drafts) is strictly scoped to
   * the authenticated owner's account_id. Another member can NEVER read it.
   */
  public getPrivateMemberContext(principal: AuthenticatedPrincipal, projectId: string): PrivateMemberContextPayload {
    const row = this.db.getConnection()
      .prepare('SELECT private_context_json FROM personal_agents WHERE account_id = ? AND project_id = ?')
      .get(principal.account.id, projectId) as { private_context_json?: string } | undefined;
    if (!row?.private_context_json) {
      return { conversations: [], notes: [], drafts: [] };
    }
    try {
      const parsed = JSON.parse(row.private_context_json) as Partial<PrivateMemberContextPayload>;
      return {
        conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [],
      };
    } catch {
      return { conversations: [], notes: [], drafts: [] };
    }
  }

  public appendPrivateConversationTurn(
    principal: AuthenticatedPrincipal,
    projectId: string,
    turn: { prompt: string; response: string },
  ): PrivateMemberContextPayload {
    const agent = this.getPersonalAgent(principal.account.id, projectId);
    if (!agent || agent.status === 'disabled') {
      throw new IdentitySecurityError('PERSONAL_AGENT_DISABLED', 'Personal Agent is unavailable or disabled for this project.', 403);
    }
    const ctx = this.getPrivateMemberContext(principal, projectId);
    ctx.conversations.push({
      id: `pconv_${crypto.randomUUID().slice(0, 10)}`,
      prompt: turn.prompt,
      response: turn.response,
      createdAt: new Date(this.now()).toISOString(),
    });
    this.db.getConnection()
      .prepare('UPDATE personal_agents SET private_context_json = ?, updated_at = ? WHERE account_id = ? AND project_id = ?')
      .run(JSON.stringify(ctx), new Date(this.now()).toISOString(), principal.account.id, projectId);
    return ctx;
  }

  public getAccountById(accountId: string): UserAccountRecord | null {
    const row = this.db.getConnection().prepare('SELECT * FROM user_accounts WHERE id = ?').get(accountId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      oidcIssuer: String(row.oidc_issuer),
      oidcSubject: String(row.oidc_subject),
      email: String(row.email),
      displayName: String(row.display_name),
      status: String(row.status) as UserAccountRecord['status'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private upsertAccountFromOidc(input: {
    oidcIssuer: string;
    oidcSubject: string;
    email: string;
    displayName: string;
  }): UserAccountRecord {
    const existing = this.db.getConnection()
      .prepare('SELECT * FROM user_accounts WHERE oidc_issuer = ? AND oidc_subject = ?')
      .get(input.oidcIssuer, input.oidcSubject) as Record<string, unknown> | undefined;
    const nowIso = new Date(this.now()).toISOString();

    if (existing) {
      this.db.getConnection()
        .prepare('UPDATE user_accounts SET email = ?, display_name = ?, updated_at = ? WHERE id = ?')
        .run(input.email, input.displayName, nowIso, String(existing.id));
      return this.getAccountById(String(existing.id))!;
    }

    const id = `acct_${crypto.randomUUID().slice(0, 12)}`;
    this.db.getConnection()
      .prepare(
        `INSERT INTO user_accounts (id, oidc_issuer, oidc_subject, email, display_name, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, input.oidcIssuer, input.oidcSubject, input.email, input.displayName, nowIso, nowIso);
    return this.getAccountById(id)!;
  }

  private mapMembershipRow(row: Record<string, unknown>): ProjectMembershipRecord {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      teamId: String(row.team_id),
      accountId: String(row.account_id),
      memberId: row.member_id ? String(row.member_id) : null,
      role: String(row.role) as TeamRole,
      status: String(row.status) as ProjectMembershipRecord['status'],
      invitedByAccountId: row.invited_by_account_id ? String(row.invited_by_account_id) : null,
      personalAgentId: row.personal_agent_id ? String(row.personal_agent_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      email: row.email ? String(row.email) : undefined,
      displayName: row.display_name ? String(row.display_name) : undefined,
    };
  }

  private mapAgentRow(row: Record<string, unknown>): PersonalAgentRecord {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      projectId: String(row.project_id),
      agentName: String(row.agent_name),
      agentModel: String(row.agent_model),
      status: String(row.status) as PersonalAgentRecord['status'],
      lastSyncSeq: Number(row.last_sync_seq ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
