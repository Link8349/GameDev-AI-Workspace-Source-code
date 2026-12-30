import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractSessionTokenFromCookieHeader,
  formatSessionSetCookieHeader,
  IdentitySecurityError,
  TrustedIdentityService,
  validateOidcRedirectUri,
  type DesktopSecretStore,
  type OidcProviderConfig,
} from '../backend/auth/identityService';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import {
  SHARED_MIND_AUTHORITY_NOTICE,
  SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
  SharedMindSecurityError,
  SharedProjectMindService,
} from '../backend/team/sharedProjectMindService';
import { TeamCollaborationService } from '../backend/team/teamService';
import {
  computeUnityProjectStateFingerprint,
  UnityApprovalAuthority,
} from '../backend/unity/unityApprovalAuthority';
import { UnityCliSecurityError } from '../backend/unity/unityCliAdapter';
import { verifyPipelineEndpointWithOsSocketCheck } from '../backend/unity/unityEnvironmentService';
import { SHARED_MIND_CATEGORIES } from '../shared/identityAndMindTypes';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend/database/migrations');

function createTempWorkspace(): { tmpDir: string; dbPath: string; unityDir: string; db: WorkspaceDatabase } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase44-'));
  const dbPath = path.join(tmpDir, 'workspace.sqlite');
  const unityDir = path.join(tmpDir, 'UnityGame');
  fs.mkdirSync(path.join(unityDir, 'Assets'), { recursive: true });
  fs.mkdirSync(path.join(unityDir, 'ProjectSettings'), { recursive: true });
  fs.mkdirSync(path.join(unityDir, 'Packages'), { recursive: true });
  fs.writeFileSync(path.join(unityDir, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.32f1\n');
  fs.writeFileSync(path.join(unityDir, 'Packages', 'manifest.json'), JSON.stringify({ dependencies: {} }));
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  return { tmpDir, dbPath, unityDir, db };
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createSignedRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-key-1', ...headerOverrides };
  const h = base64Url(JSON.stringify(header));
  const p = base64Url(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey);
  return `${signingInput}.${base64Url(sig)}`;
}

function createTestOidcFixture(db: WorkspaceDatabase, nowRef: { current: number }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const oidcConfig: OidcProviderConfig = {
    issuer: 'https://idp.studio.example',
    clientId: 'gamedev-desktop-public-client',
    audience: 'gamedev-desktop-public-client',
    authorizationEndpoint: 'https://idp.studio.example/authorize',
    tokenEndpoint: 'https://idp.studio.example/oauth/token',
    jwksUri: 'https://idp.studio.example/.well-known/jwks.json',
    redirectUri: 'http://127.0.0.1:49210/oidc/callback',
  };

  // Simulated OS safeStorage (XOR obfuscation purely for unit-testing encryption boundary contract)
  const secretStore: DesktopSecretStore = {
    isAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`enc:${Buffer.from(plaintext, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (ciphertext: Buffer) => {
      const raw = ciphertext.toString('utf8');
      assert.ok(raw.startsWith('enc:'));
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    },
  };

  const identityService = new TrustedIdentityService({
    db,
    oidcConfig,
    keyResolver: () => publicKey,
    desktopSecretStore: secretStore,
    now: () => nowRef.current,
  });

  async function signInUser(params: {
    sub: string;
    email: string;
    name: string;
    clientType?: 'electron_desktop' | 'browser_preview';
  }) {
    const clientType = params.clientType ?? 'electron_desktop';
    const tx = identityService.createPkceAuthorizationTransaction({
      clientType,
      redirectUri:
        clientType === 'electron_desktop'
          ? 'http://127.0.0.1:49210/oidc/callback'
          : 'https://preview.studio.example/oidc/callback',
    });
    const expSec = Math.floor((nowRef.current + 60 * 60 * 1000) / 1000);
    const idToken = createSignedRs256Jwt(
      {
        iss: oidcConfig.issuer,
        aud: oidcConfig.audience,
        sub: params.sub,
        nonce: tx.nonce,
        exp: expSec,
        iat: Math.floor(nowRef.current / 1000),
        email: params.email,
        name: params.name,
      },
      privateKey,
    );
    const consumed = identityService.consumePkceCallback({
      transactionId: tx.transactionId,
      state: tx.state,
      redirectUri: tx.redirectUri,
    });
    return identityService.authenticateWithVerifiedIdToken({
      idToken,
      clientType: consumed.clientType,
      expectedNonce: consumed.nonce,
    });
  }

  return { identityService, oidcConfig, privateKey, publicKey, signInUser };
}

test('Phase 4.4 Wave 1 — Unconfigured OIDC fails closed & RFC 8252 redirect URI validation', () => {
  const { tmpDir, db } = createTempWorkspace();
  try {
    const unconfigured = new TrustedIdentityService({ db, env: {}, oidcConfig: null });
    const status = unconfigured.getAuthConfigurationStatus();
    assert.equal(status.configured, false);
    assert.equal(status.providerMode, 'unconfigured_fail_closed');
    assert.equal(status.multiMemberUnityApprovalsEnabled, false);
    assert.ok(status.missingRequirements.length >= 2);

    assert.throws(
      () => unconfigured.createPkceAuthorizationTransaction({ clientType: 'electron_desktop' }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'OIDC_PROVIDER_NOT_CONFIGURED',
    );

    // RFC 8252 Desktop redirect validation
    assert.doesNotThrow(() => validateOidcRedirectUri('http://127.0.0.1:49210/oidc/callback', 'electron_desktop'));
    assert.doesNotThrow(() => validateOidcRedirectUri('gamedev-workspace://oidc/callback', 'electron_desktop'));
    assert.throws(
      () => validateOidcRedirectUri('https://evil.attacker.example/callback', 'electron_desktop'),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'UNSAFE_DESKTOP_REDIRECT_URI',
    );

    // HttpOnly session cookie helpers
    const setCookie = formatSessionSetCookieHeader('tok_secret_123', { maxAgeSeconds: 3600, secure: true });
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Secure/);
    assert.equal(extractSessionTokenFromCookieHeader(`other=1; gamedev_ws_session=tok_secret_123`), 'tok_secret_123');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 4.4 Wave 1 — Cryptographic RS256 OIDC verification, independent accounts, sessions, revocation & private agent isolation', async () => {
  const { tmpDir, db } = createTempWorkspace();
  const nowRef = { current: Date.UTC(2026, 11, 29, 20, 0, 0) };
  try {
    const { identityService, oidcConfig, privateKey, signInUser } = createTestOidcFixture(db, nowRef);

    // Reject forged alg:none & wrong audience & expired token
    const badTx = identityService.createPkceAuthorizationTransaction({ clientType: 'electron_desktop' });
    const algNoneToken = `${base64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64Url(
      JSON.stringify({
        iss: oidcConfig.issuer,
        aud: oidcConfig.audience,
        sub: 'attacker',
        nonce: badTx.nonce,
        exp: Math.floor((nowRef.current + 60_000) / 1000),
      }),
    )}.`;
    await assert.rejects(
      () => identityService.verifyOidcIdToken(algNoneToken, { expectedNonce: badTx.nonce }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'UNSUPPORTED_JWT_ALG',
    );

    const wrongAudToken = createSignedRs256Jwt(
      {
        iss: oidcConfig.issuer,
        aud: 'wrong-audience',
        sub: 'alice',
        nonce: badTx.nonce,
        exp: Math.floor((nowRef.current + 60_000) / 1000),
      },
      privateKey,
    );
    await assert.rejects(
      () => identityService.verifyOidcIdToken(wrongAudToken, { expectedNonce: badTx.nonce }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'OIDC_AUDIENCE_MISMATCH',
    );

    const expiredToken = createSignedRs256Jwt(
      {
        iss: oidcConfig.issuer,
        aud: oidcConfig.audience,
        sub: 'alice',
        nonce: badTx.nonce,
        exp: Math.floor((nowRef.current - 5_000) / 1000),
      },
      privateKey,
    );
    await assert.rejects(
      () => identityService.verifyOidcIdToken(expiredToken, { expectedNonce: badTx.nonce }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'OIDC_TOKEN_EXPIRED',
    );

    // Sign in Alice (lead) and Bob (developer) independently
    const aliceLogin = await signInUser({ sub: 'sub-alice', email: 'alice@studio.dev', name: 'Alice Vance' });
    const bobLogin = await signInUser({ sub: 'sub-bob', email: 'bob@studio.dev', name: 'Bob Chen', clientType: 'browser_preview' });
    assert.notEqual(aliceLogin.account.id, bobLogin.account.id);
    assert.notEqual(aliceLogin.rawSessionToken, bobLogin.rawSessionToken);

    // Raw session token MUST NEVER be stored in SQLite (hash only)
    const rawRow = db
      .getConnection()
      .prepare('SELECT token_hash FROM auth_sessions WHERE id = ?')
      .get(aliceLogin.session.sessionId) as { token_hash: string };
    assert.notEqual(rawRow.token_hash, aliceLogin.rawSessionToken);
    assert.equal(rawRow.token_hash.length, 64);

    // Desktop safeStorage round-trip for Alice's desktop session
    assert.equal(
      identityService.getEncryptedDesktopSessionToken(aliceLogin.account.id),
      aliceLogin.rawSessionToken,
    );

    // Project membership lifecycle: add Alice (lead), invite & accept Bob (developer)
    const projectId = 'proj_chronostride';
    const teamId = 'team_core';
    identityService.grantOrInviteProjectMembership({
      projectId,
      teamId,
      accountId: aliceLogin.account.id,
      role: 'lead',
      status: 'active',
    });
    const bobInvite = identityService.grantOrInviteProjectMembership({
      projectId,
      teamId,
      accountId: bobLogin.account.id,
      role: 'developer',
      status: 'invited',
      invitedByAccountId: aliceLogin.account.id,
    });
    assert.equal(bobInvite.membership.status, 'invited');
    const bobActive = identityService.acceptProjectInvitation(projectId, bobLogin.account.id);
    assert.equal(bobActive.status, 'active');

    // Personal AI Agent private conversation isolation (PART B / C9)
    const alicePrincipal = identityService.verifySessionToken(aliceLogin.rawSessionToken, {
      projectId,
      requireActiveMembership: true,
    });
    const bobPrincipal = identityService.verifySessionToken(bobLogin.rawSessionToken, {
      projectId,
      requireActiveMembership: true,
    });
    assert.ok(alicePrincipal.personalAgent && bobPrincipal.personalAgent);
    assert.notEqual(alicePrincipal.personalAgent.id, bobPrincipal.personalAgent.id);

    identityService.appendPrivateConversationTurn(alicePrincipal, projectId, {
      prompt: 'My private draft idea about boss phase 3 secret mechanic',
      response: 'Private brainstorm only for Alice.',
    });
    const alicePrivate = identityService.getPrivateMemberContext(alicePrincipal, projectId);
    const bobPrivate = identityService.getPrivateMemberContext(bobPrincipal, projectId);
    assert.equal(alicePrivate.conversations.length, 1);
    assert.equal(bobPrivate.conversations.length, 0);

    // Independent session revocation: revoking Alice's session does NOT revoke Bob's
    assert.equal(identityService.revokeSessionByToken(aliceLogin.rawSessionToken, 'Logout'), true);
    assert.throws(
      () => identityService.verifySessionToken(aliceLogin.rawSessionToken, { projectId }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'SESSION_REVOKED',
    );
    assert.doesNotThrow(() => identityService.verifySessionToken(bobLogin.rawSessionToken, { projectId }));

    // Session expiry fails closed
    nowRef.current += 9 * 60 * 60 * 1000;
    assert.throws(
      () => identityService.verifySessionToken(bobLogin.rawSessionToken, { projectId }),
      (err: unknown) => err instanceof IdentitySecurityError && err.code === 'SESSION_EXPIRED',
    );
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 4.4 Wave 2 — Dedicated durable unity_approval_records table, atomic one-time consumption & fail-closed multi-member OIDC enforcement', async () => {
  const { tmpDir, unityDir, db } = createTempWorkspace();
  const nowRef = { current: Date.UTC(2026, 11, 29, 20, 0, 0) };
  try {
    const projectId = 'proj_unity_durable';
    const teamId = 'team_unity';
    const unconfiguredIdentity = new TrustedIdentityService({ db, env: {}, oidcConfig: null, now: () => nowRef.current });

    // 1. Multi-member Unity approval MUST FAIL CLOSED when OIDC is unconfigured
    const failClosedAuthority = new UnityApprovalAuthority({
      db,
      identityService: unconfiguredIdentity,
      enforceMultiMemberOidcAuth: true,
      now: () => nowRef.current,
    });
    const stagedBlocked = failClosedAuthority.requestApproval({
      projectId,
      projectRoot: unityDir,
      operationKind: 'build_player',
      title: 'Build StandaloneWindows64',
      executablePath: 'C:\\Unity\\unity.exe',
      args: ['build', '--target', 'StandaloneWindows64'],
      commandPreview: 'unity build --target StandaloneWindows64',
      rollbackNotice: 'External build',
      warnings: [],
      affectedFiles: [],
      requesterType: 'agent',
      requesterId: 'agent_gemini',
    });

    assert.throws(
      () =>
        failClosedAuthority.decideApproval({
          projectId,
          approvalId: stagedBlocked.id,
          decision: 'approve',
          approverMemberId: 'local_owner',
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'OIDC_AUTH_REQUIRED_FOR_MULTI_MEMBER_APPROVAL',
    );

    // 2. With genuine OIDC configured, test full RBAC, session verification, PART D guard, durable persistence & atomic replay block
    const { identityService, signInUser } = createTestOidcFixture(db, nowRef);
    const alice = await signInUser({ sub: 'alice-u', email: 'alice@studio.dev', name: 'Alice Lead' });
    const carol = await signInUser({ sub: 'carol-u', email: 'carol@studio.dev', name: 'Carol Reviewer' });
    identityService.grantOrInviteProjectMembership({ projectId, teamId, accountId: alice.account.id, role: 'lead', status: 'active' });
    identityService.grantOrInviteProjectMembership({ projectId, teamId, accountId: carol.account.id, role: 'reviewer', status: 'active' });

    const authority = new UnityApprovalAuthority({
      db,
      identityService,
      enforceMultiMemberOidcAuth: true,
      now: () => nowRef.current,
    });

    const staged = authority.requestApproval({
      projectId,
      projectRoot: unityDir,
      operationKind: 'build_player',
      title: 'Build Windows64 Release',
      executablePath: 'C:\\Unity\\unity.exe',
      args: ['build', '--target', 'StandaloneWindows64'],
      commandPreview: 'unity build --target StandaloneWindows64',
      rollbackNotice: 'External build',
      warnings: [],
      affectedFiles: [],
      requesterType: 'agent',
      requesterId: 'agent_bob',
    });

    // PART D: Shared Project Mind can NEVER grant Unity execution approval
    assert.throws(
      () =>
        authority.decideApproval({
          projectId,
          approvalId: staged.id,
          decision: 'approve',
          approverMemberId: alice.account.id,
          approverSessionToken: alice.rawSessionToken,
          citedAuthoritySource: 'shared_project_mind',
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'SHARED_MIND_NOT_EXECUTION_AUTHORITY',
    );

    // Missing session token rejected even with valid member ID (`Acting as` has zero authority)
    assert.throws(
      () =>
        authority.decideApproval({
          projectId,
          approvalId: staged.id,
          decision: 'approve',
          approverMemberId: alice.account.id,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'AUTHENTICATED_SESSION_REQUIRED',
    );

    // Carol (reviewer) rejected fail-closed
    assert.throws(
      () =>
        authority.decideApproval({
          projectId,
          approvalId: staged.id,
          decision: 'approve',
          approverMemberId: alice.account.id, // spoofed memberId ignored; server uses Carol's session!
          approverSessionToken: carol.rawSessionToken,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'RBAC_REVIEWER_READ_ONLY',
    );

    // Alice (lead) approves with verified session token
    const approved = authority.decideApproval({
      projectId,
      approvalId: staged.id,
      decision: 'approve',
      approverMemberId: 'ignored_client_value',
      approverSessionToken: alice.rawSessionToken,
    });
    assert.equal(approved.status, 'approved');
    assert.equal(approved.approverRole, 'lead');

    // Simulate legacy audit/approval table pruning + fresh process restart (new UnityApprovalAuthority instance)
    db.getConnection().exec('DELETE FROM approval_requests; DELETE FROM operations; DELETE FROM team_activity_events;');
    const restartedAuthority = new UnityApprovalAuthority({
      db,
      identityService,
      enforceMultiMemberOidcAuth: true,
      now: () => nowRef.current,
    });

    const binding = {
      projectId,
      canonicalProjectRoot: unityDir,
      projectStateFingerprint: computeUnityProjectStateFingerprint(unityDir),
      operationKind: 'build_player' as const,
      permissionCategory: 'build_run' as const,
      executablePath: 'C:\\Unity\\unity.exe',
      args: ['build', '--target', 'StandaloneWindows64'],
    };

    // First consumption succeeds from dedicated durable unity_approval_records table
    const consumed = restartedAuthority.verifyAndConsumeApproval(staged.id, binding);
    assert.equal(consumed.record.status, 'consumed');
    assert.equal(consumed.approverAccountId, alice.account.id);

    // Replay attempt MUST fail closed (one-time atomic consumption)
    assert.throws(
      () => restartedAuthority.verifyAndConsumeApproval(staged.id, binding),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_ALREADY_CONSUMED',
    );

    // Revoking approver session before consumption MUST fail closed
    const staged2 = restartedAuthority.requestApproval({
      projectId,
      projectRoot: unityDir,
      operationKind: 'run_tests',
      title: 'Run EditMode Tests',
      executablePath: 'C:\\Unity\\unity.exe',
      args: ['test', '--mode', 'editmode'],
      commandPreview: 'unity test --mode editmode',
      rollbackNotice: 'Read-only tests',
      warnings: [],
      affectedFiles: [],
      requesterType: 'human',
      requesterId: alice.account.id,
    });
    restartedAuthority.decideApproval({
      projectId,
      approvalId: staged2.id,
      decision: 'approve',
      approverMemberId: alice.account.id,
      approverSessionToken: alice.rawSessionToken,
    });
    identityService.revokeSessionByToken(alice.rawSessionToken, 'Compromised');
    assert.throws(
      () =>
        restartedAuthority.verifyAndConsumeApproval(staged2.id, {
          ...binding,
          operationKind: 'run_tests',
          permissionCategory: 'test_run',
          args: ['test', '--mode', 'editmode'],
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVER_SESSION_REVOKED',
    );
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 4.4 Wave 3 — OS socket PID and process-owner verification fails closed on mismatch', async () => {
  // 1. Windows netstat format: matching PID & matching user -> localhost_verified
  const winOk = await verifyPipelineEndpointWithOsSocketCheck(
    { endpoint: 'http://127.0.0.1:49222', pid: 4321 },
    {
      platform: 'win32',
      listSocketOutput: async () => '  TCP    127.0.0.1:49222        0.0.0.0:0              LISTENING       4321\r\n',
      getProcessOwner: async (pid) => ({ pid, owner: 'WORKSTATION\\Alice', executable: 'C:\\Unity\\Editor\\Unity.exe' }),
      currentUser: { username: 'alice' },
    },
  );
  assert.equal(winOk.status, 'localhost_verified');
  assert.equal(winOk.verifiedPid, 4321);

  // 2. Wrong PID on loopback port -> wrong_owner_blocked
  const wrongPid = await verifyPipelineEndpointWithOsSocketCheck(
    { endpoint: 'http://127.0.0.1:49222', pid: 4321 },
    {
      platform: 'win32',
      listSocketOutput: async () => '  TCP    127.0.0.1:49222        0.0.0.0:0              LISTENING       9999\r\n',
      getProcessOwner: async (pid) => ({ pid, owner: 'WORKSTATION\\Alice' }),
      currentUser: { username: 'alice' },
    },
  );
  assert.equal(wrongPid.status, 'wrong_owner_blocked');

  // 3. Different OS user on loopback port -> wrong_owner_blocked
  const wrongUser = await verifyPipelineEndpointWithOsSocketCheck(
    { endpoint: 'http://127.0.0.1:49222', pid: 4321 },
    {
      platform: 'linux',
      listSocketOutput: async () => 'LISTEN 0 128 127.0.0.1:49222 0.0.0.0:* users:(("unity",pid=4321,fd=8))\n',
      getProcessOwner: async (pid) => ({ pid, owner: 'other_user', uid: 2002 }),
      currentUser: { username: 'alice', uid: 1000 },
    },
  );
  assert.equal(wrongUser.status, 'wrong_owner_blocked');

  // 4. Unresolvable owner fails closed as unverified
  const unknownOwner = await verifyPipelineEndpointWithOsSocketCheck(
    { endpoint: 'http://127.0.0.1:49222', pid: 4321 },
    {
      platform: 'linux',
      listSocketOutput: async () => 'LISTEN 0 128 127.0.0.1:49222 0.0.0.0:* users:(("unity",pid=4321,fd=8))\n',
      getProcessOwner: async () => null,
      currentUser: { username: 'alice', uid: 1000 },
    },
  );
  assert.equal(unknownOwner.status, 'unverified');

  // 5. Real live Linux loopback listener owned by current process
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const { port } = srv.address() as net.AddressInfo;
  try {
    const live = await verifyPipelineEndpointWithOsSocketCheck({
      endpoint: `http://127.0.0.1:${port}`,
      pid: process.pid,
    });
    assert.ok(live.status === 'localhost_verified' || live.status === 'unverified');
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test('Phase 4.4 Wave 4 — Multi-agent Shared Project Mind sync, conflict resolution, stale detection, EOD handoff & privacy/revocation boundaries', async () => {
  const { tmpDir, db } = createTempWorkspace();
  const nowRef = { current: Date.UTC(2026, 11, 29, 20, 0, 0) };
  try {
    const { identityService, signInUser } = createTestOidcFixture(db, nowRef);
    const teamService = new TeamCollaborationService(db);
    const emittedEvents: Array<{ seq: number; eventType: string }> = [];
    const mindService = new SharedProjectMindService({
      db,
      identityService,
      teamService,
      onProjectMindChanged: (ev) => emittedEvents.push({ seq: ev.seq, eventType: ev.eventType }),
      now: () => nowRef.current,
    });

    assert.equal(mindService.getSupportedCategories().length, 15);
    assert.equal(SHARED_MIND_CATEGORIES.length, 15);
    assert.equal(SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY.length, 5);

    const projectId = 'proj_shared_mind';
    const teamId = 'team_mind';

    const alice = await signInUser({ sub: 'alice-m', email: 'alice@studio.dev', name: 'Alice Lead' });
    const bob = await signInUser({ sub: 'bob-m', email: 'bob@studio.dev', name: 'Bob Dev' });
    const carol = await signInUser({ sub: 'carol-m', email: 'carol@studio.dev', name: 'Carol Reviewer' });

    identityService.grantOrInviteProjectMembership({ projectId, teamId, accountId: alice.account.id, role: 'lead', status: 'active' });
    identityService.grantOrInviteProjectMembership({ projectId, teamId, accountId: bob.account.id, role: 'developer', status: 'active' });
    identityService.grantOrInviteProjectMembership({ projectId, teamId, accountId: carol.account.id, role: 'reviewer', status: 'active' });

    // Unauthenticated reads/writes fail closed when project has authenticated accounts
    assert.throws(
      () => mindService.getWorkspaceSnapshot(projectId),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'AUTHENTICATION_REQUIRED',
    );

    // Privacy: secrets/credentials MUST be rejected from Shared Project Mind
    assert.throws(
      () =>
        mindService.proposeOrPublishEntry({
          projectId,
          teamId,
          category: 'unity_engine_config',
          title: 'Build server key',
          content: 'Use AIzaSyDummySecretKeyValue1234567890abcd for builds',
          actor: { sessionToken: alice.rawSessionToken, actorType: 'human' },
        }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'CREDENTIAL_LEAK_BLOCKED',
    );

    // Alice's private conversation MUST stay out of Shared Project Mind
    const aliceMindPrincipal = identityService.verifySessionToken(alice.rawSessionToken, {
      projectId,
      requireActiveMembership: true,
    });
    identityService.appendPrivateConversationTurn(aliceMindPrincipal, projectId, {
      prompt: 'SUPER_PRIVATE_ALICE_THOUGHT_999',
      response: 'Private reply',
    });

    // Agent A (Alice's Personal Agent) submits a proposal -> enters as `proposed`, cannot self-verify
    const proposed = mindService.proposeOrPublishEntry({
      projectId,
      teamId,
      category: 'architecture_decisions',
      title: 'CharacterMotor counter-steer invariant',
      content: 'Counter-steer multiplier must remain >= 1.5f on grounded turns.',
      sourceRefs: [{ kind: 'file', ref: 'Assets/Scripts/Movement/CharacterMotor.cs' }],
      sourceFileHashes: { 'Assets/Scripts/Movement/CharacterMotor.cs': 'sha256_v1' },
      idempotencyKey: 'idem_proposal_1',
      actor: { sessionToken: alice.rawSessionToken, actorType: 'agent', clientId: 'agent_alice' },
    });
    assert.equal(proposed.entry.verificationStatus, 'proposed');
    assert.equal(proposed.entry.knowledgeKind, 'agent_proposal');
    assert.equal(proposed.event.seq, 1);

    // Idempotent retry does NOT duplicate
    const dupRetry = mindService.proposeOrPublishEntry({
      projectId,
      teamId,
      category: 'architecture_decisions',
      title: 'CharacterMotor counter-steer invariant',
      content: 'Counter-steer multiplier must remain >= 1.5f on grounded turns.',
      idempotencyKey: 'idem_proposal_1',
      actor: { sessionToken: alice.rawSessionToken, actorType: 'agent', clientId: 'agent_alice' },
    });
    assert.equal(dupRetry.deduplicated, true);
    assert.equal(mindService.getCanonicalSeq(projectId), 1);

    // Agent cannot verify canonical memory; Reviewer cannot verify canonical memory
    assert.throws(
      () =>
        mindService.verifyOrRejectEntry({
          projectId,
          entryId: proposed.entry.entryId,
          decision: 'verify',
          actor: { sessionToken: alice.rawSessionToken, actorType: 'agent' },
        }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'AGENT_CANNOT_VERIFY_CANONICAL_MEMORY',
    );
    assert.throws(
      () =>
        mindService.verifyOrRejectEntry({
          projectId,
          entryId: proposed.entry.entryId,
          decision: 'verify',
          actor: { sessionToken: carol.rawSessionToken, actorType: 'human' },
        }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'RBAC_REVIEWER_READ_ONLY',
    );

    // Alice (lead) verifies -> v2 canonical human-approved decision
    const verified = mindService.verifyOrRejectEntry({
      projectId,
      entryId: proposed.entry.entryId,
      decision: 'verify',
      actor: { sessionToken: alice.rawSessionToken, actorType: 'human' },
    });
    assert.equal(verified.entry.verificationStatus, 'verified');
    assert.equal(verified.entry.version, 2);
    assert.equal(verified.event.seq, 2);

    // Agent A records a Verified Project Event -> Agent B (Bob) catches up via ordered delta
    const vpe = mindService.recordVerifiedProjectEvent({
      projectId,
      teamId,
      category: 'build_test_history',
      title: 'EditMode movement suite passed',
      content: '42/42 CharacterMotor unit tests green after counter-steer adjustment.',
      sourceRefs: [{ kind: 'test_report', ref: 'Reports/EditMode-2026-12-29.xml' }],
      actor: { sessionToken: alice.rawSessionToken, actorType: 'agent', clientId: 'agent_alice' },
    });
    assert.equal(vpe.entry.verificationStatus, 'verified');
    assert.equal(vpe.event.seq, 3);

    const bobDelta = mindService.getSyncDelta({
      projectId,
      sinceSeq: 0,
      actor: { sessionToken: bob.rawSessionToken, actorType: 'agent', clientId: 'agent_bob' },
    });
    assert.equal(bobDelta.canonicalSeq, 3);
    assert.equal(bobDelta.events.length, 3);
    assert.ok(bobDelta.entries.some((e) => e.entryId === verified.entry.entryId));

    // Version-aware conflict detection: Bob updates entry using stale baseVersion=1 (server is v2)
    const conflictRes = mindService.updateEntryWithVersionCheck({
      projectId,
      entryId: verified.entry.entryId,
      baseVersion: 1,
      title: 'CharacterMotor counter-steer invariant (Bob offline edit)',
      content: 'Counter-steer multiplier should be 1.8f for ice terrain.',
      actor: { sessionToken: bob.rawSessionToken, actorType: 'human', clientId: 'agent_bob' },
    });
    assert.equal(conflictRes.conflicted, true);
    assert.ok(conflictRes.conflict && conflictRes.conflict.status === 'open');
    // Server canonical content was NOT silently overwritten!
    assert.equal(mindService.getEntryById(verified.entry.entryId)?.version, 2);

    // Reviewer cannot resolve conflict; Alice resolves with merge -> v3
    assert.throws(
      () =>
        mindService.resolveConflict({
          projectId,
          conflictId: conflictRes.conflict!.id,
          resolution: 'keep_server',
          actor: { sessionToken: carol.rawSessionToken, actorType: 'human' },
        }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'RBAC_REVIEWER_READ_ONLY',
    );
    const resolved = mindService.resolveConflict({
      projectId,
      conflictId: conflictRes.conflict!.id,
      resolution: 'merged',
      mergedTitle: 'CharacterMotor counter-steer invariant (Unified)',
      mergedContent: 'Base counter-steer >= 1.5f; ice terrain override 1.8f.',
      actor: { sessionToken: alice.rawSessionToken, actorType: 'human' },
    });
    assert.equal(resolved.conflict.status, 'resolved_merged');
    assert.equal(resolved.entry.version, 3);

    // Offline queue reconciliation
    const reconcile = mindService.reconcileOfflineQueue({
      projectId,
      lastAckedSeq: 2,
      queuedOperations: [
        {
          idempotencyKey: 'idem_proposal_1', // Already applied -> deduplicated
          operation: 'propose_entry',
          category: 'architecture_decisions',
          title: 'Dup entry',
          content: 'Already sent earlier',
          queuedAt: new Date(nowRef.current).toISOString(),
        },
        {
          idempotencyKey: 'bob_offline_note_1',
          operation: 'propose_entry',
          category: 'known_bugs_limitations',
          title: 'Slope snap jitter on stairs',
          content: 'Observed minor vertical bounce when transitioning from ramp to stairs.',
          queuedAt: new Date(nowRef.current).toISOString(),
        },
      ],
      actor: { sessionToken: bob.rawSessionToken, actorType: 'agent', clientId: 'agent_bob' },
    });
    assert.equal(reconcile.deduplicatedCount, 1);
    assert.equal(reconcile.appliedCount, 1);
    assert.ok(reconcile.missedServerEvents.length >= 2);

    // Stale knowledge detection when source file hash drifts
    const staleList = mindService.detectStaleEntries(projectId, {
      fileHashes: { 'Assets/Scripts/Movement/CharacterMotor.cs': 'sha256_v2_modified' },
    });
    assert.equal(staleList.length, 1);
    assert.equal(staleList[0].staleFlag, true);

    // End-of-Day Sync & Checkpoint Restore
    const eod = mindService.runEndOfDaySync({
      projectId,
      teamId,
      summary: 'Completed movement invariants and edit-mode test pass; stairs jitter queued for tomorrow.',
      completedWork: ['CharacterMotor counter-steer invariant verified'],
      blockers: ['Stairs slope snap jitter'],
      recommendedNextSteps: ['Profile CharacterController stepOffset on stairs'],
      actor: { sessionToken: alice.rawSessionToken, actorType: 'human' },
    });
    const restored = mindService.restoreFromCheckpoint({
      projectId,
      checkpointId: eod.checkpoint.id,
      actor: { sessionToken: bob.rawSessionToken, actorType: 'agent' },
    });
    assert.equal(restored.authorityNotice, SHARED_MIND_AUTHORITY_NOTICE);
    assert.ok(restored.snapshotEntries.length >= 1);

    // Token-budget-aware retrieval for Bob's agent: includes verified knowledge & stale warnings, NEVER Alice's private chat
    const ctx = mindService.retrieveRelevantContextForAgent({
      projectId,
      query: 'CharacterMotor counter-steer',
      tokenBudget: 1200,
      includeProposed: true,
      actor: { sessionToken: bob.rawSessionToken, actorType: 'agent' },
    });
    assert.equal(ctx.authorityNotice, SHARED_MIND_AUTHORITY_NOTICE);
    assert.ok(ctx.selectedEntries.length >= 1);
    assert.ok(ctx.staleWarnings.length >= 1);
    assert.equal(ctx.summaryText.includes('SUPER_PRIVATE_ALICE_THOUGHT_999'), false);

    // C10: Revoking Bob's membership blocks ALL future reads/writes while preserving Bob's historical attribution!
    identityService.revokeProjectMembership({
      projectId,
      targetAccountId: bob.account.id,
      actorPrincipal: aliceMindPrincipal,
    });
    mindService.recordMemberRevocation({
      projectId,
      revokedAccountId: bob.account.id,
      revokedDisplayName: 'Bob Dev',
      actor: { sessionToken: alice.rawSessionToken, actorType: 'human' },
    });
    assert.throws(
      () => mindService.getWorkspaceSnapshot(projectId, { sessionToken: bob.rawSessionToken }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'ACCESS_REVOKED',
    );
    assert.throws(
      () =>
        mindService.proposeOrPublishEntry({
          projectId,
          category: 'known_bugs_limitations',
          title: 'Unauthorized post after removal',
          content: 'Should be blocked fail-closed',
          actor: { sessionToken: bob.rawSessionToken, actorType: 'human' },
        }),
      (err: unknown) => err instanceof SharedMindSecurityError && err.code === 'ACCESS_REVOKED',
    );

    // Historical attribution of Bob's earlier entry is preserved!
    const aliceSnap = mindService.getWorkspaceSnapshot(projectId, { sessionToken: alice.rawSessionToken });
    const bobHistoricalEntry = aliceSnap.entries.find((e) => e.title === 'Slope snap jitter on stairs');
    assert.ok(bobHistoricalEntry);
    assert.equal(bobHistoricalEntry.authorAccountId, bob.account.id);
    assert.ok(emittedEvents.length >= 5);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
