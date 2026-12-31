import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  ApiSecurityError,
  SseConnectionRegistry,
  WORKSPACE_SESSION_HEADER,
  isLoopbackRequest,
  resolveServerBindHost,
  resolveTrustedDesktopActorMember,
} from '../backend/auth/apiSecurity';
import { TrustedIdentityService } from '../backend/auth/identityService';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { TeamCollaborationService } from '../backend/team/teamService';
import { verifySameOrigin } from '../src/middleware/auth.ts';
import { createWorkspaceApp } from '../server';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeDecodedToken(uid: string, email: string, name: string): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    aud: 'gamedev-test-project',
    auth_time: nowSec,
    exp: nowSec + 3600,
    firebase: { identities: { email: [email] }, sign_in_provider: 'google.com' },
    iat: nowSec,
    iss: 'https://securetoken.google.com/gamedev-test-project',
    sub: uid,
    uid,
    email,
    email_verified: true,
    name,
  };
}

function createMockExpressResponse() {
  const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      state.body = payload;
      return this;
    },
  };
  return { res, state };
}

test('resolveServerBindHost defaults to 127.0.0.1, honors HOST, and uses 0.0.0.0 only on Cloud Run (K_SERVICE)', () => {
  assert.equal(resolveServerBindHost({}), '127.0.0.1');
  assert.equal(resolveServerBindHost({ NODE_ENV: 'production' }), '127.0.0.1');
  assert.equal(resolveServerBindHost({ HOST: '0.0.0.0' }), '0.0.0.0');
  assert.equal(resolveServerBindHost({ HOST: '127.0.0.1', K_SERVICE: 'svc' }), '127.0.0.1');
  assert.equal(resolveServerBindHost({ K_SERVICE: 'gamedev-preview' }), '0.0.0.0');
});

test('verifySameOrigin rejects state-changing requests lacking Origin from non-loopback sockets with 403', () => {
  // Direct non-loopback LAN peer without Origin -> 403
  {
    let nextCalled = false;
    const { res, state } = createMockExpressResponse();
    verifySameOrigin(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '192.168.1.50' },
        get: () => '192.168.1.10:3000',
      } as never,
      res as never,
      () => {
        nextCalled = true;
      },
    );
    assert.equal(nextCalled, false);
    assert.equal(state.statusCode, 403);
    assert.equal((state.body as { code?: string }).code, 'MISSING_ORIGIN');
  }

  // Forwarded external IP without Origin -> 403
  {
    let nextCalled = false;
    const { res, state } = createMockExpressResponse();
    verifySameOrigin(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.42' },
        socket: { remoteAddress: '127.0.0.1' },
        get: () => 'localhost:3000',
      } as never,
      res as never,
      () => {
        nextCalled = true;
      },
    );
    assert.equal(nextCalled, false);
    assert.equal(state.statusCode, 403);
    assert.equal((state.body as { code?: string }).code, 'MISSING_ORIGIN');
  }

  // Loopback without Origin -> passes verifySameOrigin (then gated by requireApiAuth)
  {
    let nextCalled = false;
    const { res } = createMockExpressResponse();
    verifySameOrigin(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        get: () => '127.0.0.1:3000',
      } as never,
      res as never,
      () => {
        nextCalled = true;
      },
    );
    assert.equal(nextCalled, true);
  }

  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '::1' } }), true);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), true);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '10.0.0.12' } }), false);
});

test('SseConnectionRegistry enforces per-IP and global connection limits and cleans up on unregister', () => {
  const registry = new SseConnectionRegistry({ maxClients: 3, maxPerIp: 2 });
  const makeClient = () => ({ writes: [] as string[], ended: false, write(c: string) { this.writes.push(c); }, end() { this.ended = true; } });

  const c1 = makeClient();
  const c2 = makeClient();
  const c3 = makeClient();
  const c4 = makeClient();
  const c5 = makeClient();

  assert.equal(registry.tryRegister(c1, 'p1', '127.0.0.1').ok, true);
  assert.equal(registry.tryRegister(c2, 'p1', '127.0.0.1').ok, true);

  const perIpBlocked = registry.tryRegister(c3, 'p1', '127.0.0.1');
  assert.equal(perIpBlocked.ok, false);
  if (!perIpBlocked.ok) {
    assert.equal(perIpBlocked.status, 429);
    assert.equal(perIpBlocked.code, 'SSE_PER_IP_LIMIT_REACHED');
  }

  assert.equal(registry.tryRegister(c4, 'p1', '127.0.0.2').ok, true);
  const globalBlocked = registry.tryRegister(c5, 'p1', '127.0.0.3');
  assert.equal(globalBlocked.ok, false);
  if (!globalBlocked.ok) {
    assert.equal(globalBlocked.status, 503);
    assert.equal(globalBlocked.code, 'SSE_LIMIT_REACHED');
  }

  registry.unregister(c1);
  assert.equal(registry.size(), 2);
  assert.equal(registry.tryRegister(c3, 'p1', '127.0.0.1').ok, true);
  registry.closeAll();
  assert.equal(registry.size(), 0);
  assert.equal(c2.ended, true);
});

test('Electron main-process trusted actor derivation refuses spoofed Owner actorMemberId from non-owner session', async () => {
  const tmpDir = makeTempDir('gamedev-electron-actor-');
  const dbPath = path.join(tmpDir, 'workspace.sqlite');
  const migrationsDir = path.join(process.cwd(), 'backend', 'database', 'migrations');
  const db = new WorkspaceDatabase(dbPath, migrationsDir);

  try {
    const teamService = new TeamCollaborationService(db);
    const snapshot = teamService.getOrInitWorkspace('proj_unity_chronostride');
    const owner = snapshot.members.find((m) => m.role === 'owner');
    const dev = snapshot.members.find((m) => m.role === 'developer');
    assert.ok(owner && dev);

    // 1. Single-user local mode (OIDC not configured): ignores spoofed renderer ID and resolves to local owner
    const identityNoOidc = new TrustedIdentityService({ db, env: {} });
    const localActor = resolveTrustedDesktopActorMember({
      db,
      identityService: identityNoOidc,
      teamId: snapshot.team.id,
      rendererClaimedMemberId: dev.id,
      required: true,
    });
    assert.equal(localActor?.id, owner.id);

    // 2. OIDC configured without active desktop session -> fails closed with 401
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const issuer = 'https://accounts.example.com';
    const clientId = 'client_123';
    const identityWithOidc = new TrustedIdentityService({
      db,
      env: {
        GAMEDEV_OIDC_ISSUER: issuer,
        GAMEDEV_OIDC_CLIENT_ID: clientId,
        GAMEDEV_OIDC_REDIRECT_URI: 'http://127.0.0.1:43111/oidc/callback',
      },
      keyResolver: async () => publicKey,
    });
    assert.throws(
      () =>
        resolveTrustedDesktopActorMember({
          db,
          identityService: identityWithOidc,
          teamId: snapshot.team.id,
          rendererClaimedMemberId: owner.id,
          required: true,
        }),
      (err: unknown) => err instanceof ApiSecurityError && err.httpStatus === 401 && err.code === 'UNAUTHENTICATED',
    );

    // 3. Active desktop OIDC session as Developer -> passing Owner's ID is refused with 403 ACTOR_IDENTITY_MISMATCH
    const nowSec = Math.floor(Date.now() / 1000);
    const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' })).toString('base64url');
    const payloadB64 = Buffer.from(
      JSON.stringify({
        iss: issuer,
        sub: 'sub_devon_1',
        aud: clientId,
        exp: nowSec + 3600,
        iat: nowSec,
        email: dev.email,
        email_verified: true,
        name: dev.displayName,
      }),
    ).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${headerB64}.${payloadB64}`);
    const sigB64 = signer.sign(privateKey).toString('base64url');
    const idToken = `${headerB64}.${payloadB64}.${sigB64}`;

    const signInResult = await identityWithOidc.authenticateWithVerifiedIdToken({
      idToken,
      clientType: 'electron_desktop',
    });
    identityWithOidc.grantOrInviteProjectMembership({
      projectId: snapshot.team.projectId,
      teamId: snapshot.team.id,
      accountId: signInResult.account.id,
      memberId: dev.id,
      role: 'developer',
      status: 'active',
      invitedByAccountId: null,
    });

    assert.throws(
      () =>
        resolveTrustedDesktopActorMember({
          db,
          identityService: identityWithOidc,
          teamId: snapshot.team.id,
          rendererClaimedMemberId: owner.id,
          required: true,
        }),
      (err: unknown) =>
        err instanceof ApiSecurityError && err.httpStatus === 403 && err.code === 'ACTOR_IDENTITY_MISMATCH',
    );

    // Omitting renderer ID derives Developer strictly from main-process session
    const resolvedDev = resolveTrustedDesktopActorMember({
      db,
      identityService: identityWithOidc,
      teamId: snapshot.team.id,
      required: true,
    });
    assert.equal(resolvedDev?.id, dev.id);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP API hardening: non-loopback no-Origin -> 403, unauthenticated mutations -> 401, spoofed Owner actorMemberId -> 403, read-only GET workspace, and SSE cap', async () => {
  const tmpDir = makeTempDir('gamedev-http-sec-');
  const dbPath = path.join(tmpDir, 'hub.sqlite');
  const OWNER_TOKEN = 'valid-owner-firebase-id-token-000001';
  const DEV_TOKEN = 'valid-devon-firebase-id-token-000002';

  let ownerEmail = 'alex@chronostride.studio';
  let devEmail = 'devon@chronostride.studio';

  const workspace = await createWorkspaceApp({
    dbPath,
    storageBaseDir: path.join(tmpDir, 'artifacts'),
    virtualUnityBaseDir: path.join(tmpDir, 'unity'),
    skipStaticAndVite: true,
    disableCloudSql: true,
    maxSseClients: 4,
    maxSseClientsPerIp: 2,
    verifyIdToken: async (token: string) => {
      if (token === OWNER_TOKEN) {
        return makeFakeDecodedToken('uid_owner', ownerEmail, 'Workspace Owner');
      }
      if (token === DEV_TOKEN) {
        return makeFakeDecodedToken('uid_dev', devEmail, 'Developer Member');
      }
      throw new Error('Invalid test token');
    },
  });

  const server = http.createServer(workspace.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Checklist item: POST to /api/execution/tasks/approve from another machine with no Origin returns 403
    {
      const res = await fetch(`${baseUrl}/api/execution/tasks/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '192.168.1.77',
        },
        body: JSON.stringify({ taskId: 'task_fake', actorMemberId: 'mem_1', decision: 'approve' }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'MISSING_ORIGIN');
    }

    // 2. Unauthenticated mutating calls across ALL API groups return 401
    const unauthRoutes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [
      { method: 'POST', path: '/api/execution/tasks/approve', body: { taskId: 'task_1', actorMemberId: 'm1', decision: 'approve' } },
      { method: 'POST', path: '/api/execution/orca/open', body: {} },
      { method: 'DELETE', path: '/api/team/members', body: { teamId: 't1', memberId: 'm1', actorMemberId: 'm2' } },
      { method: 'POST', path: '/api/team/knowledge/pin', body: { teamId: 't1', entryId: 'e1', actorMemberId: 'm1' } },
      { method: 'POST', path: '/api/team/shared-mind/entries', body: { projectId: 'p1', category: 'architecture_decisions', title: 'T', content: 'C' } },
      { method: 'POST', path: '/api/art-direction/bible/draft', body: { projectId: 'p1', styleDirection: 'Stylized' } },
      { method: 'POST', path: '/api/animation/projects', body: { projectId: 'p1', name: 'Anim' } },
      { method: 'POST', path: '/api/tokens/benchmark/run', body: { projectId: 'p1', mode: 'optimized' } },
    ];
    for (const route of unauthRoutes) {
      const res = await fetch(`${baseUrl}${route.path}`, {
        method: route.method,
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify(route.body),
      });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${route.method} ${route.path}, got ${res.status}`);
    }

    // 3. Read-only GET /api/team/workspace/:projectId must NOT create DB rows on GET
    const uninitProjectId = 'proj_readonly_check';
    {
      const getBefore = await fetch(`${baseUrl}/api/team/workspace/${uninitProjectId}`);
      assert.equal(getBefore.status, 404);
      const getBody = (await getBefore.json()) as { code?: string };
      assert.equal(getBody.code, 'TEAM_WORKSPACE_NOT_INITIALIZED');
      assert.equal(workspace.teamDb.listTeamsForProject(uninitProjectId).length, 0);

      // Unauthenticated POST init -> 401
      const initUnauth = await fetch(`${baseUrl}/api/team/workspace/${uninitProjectId}/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ projectName: 'Read-Only Check' }),
      });
      assert.equal(initUnauth.status, 401);

      // Bootstrap ephemeral loopback workspace session -> initialize via POST -> GET now 200
      const sessionRes = await fetch(`${baseUrl}/api/auth/workspace-session`, {
        method: 'POST',
        headers: { Origin: baseUrl },
      });
      assert.equal(sessionRes.status, 201);
      const { sessionToken } = (await sessionRes.json()) as { sessionToken: string };
      assert.ok(sessionToken.length >= 24);

      const initAuth = await fetch(`${baseUrl}/api/team/workspace/${uninitProjectId}/init`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          [WORKSPACE_SESSION_HEADER]: sessionToken,
        },
        body: JSON.stringify({ projectName: 'Read-Only Check' }),
      });
      assert.equal(initAuth.status, 201);

      const getAfter = await fetch(`${baseUrl}/api/team/workspace/${uninitProjectId}`);
      assert.equal(getAfter.status, 200);
    }

    // 4. Checklist item: A request carrying the Owner's actorMemberId from a non-owner session is refused
    const projectId = 'proj_unity_chronostride';
    const seeded = workspace.teamService.getOrInitWorkspace(projectId);
    const owner = seeded.members.find((m) => m.role === 'owner');
    const dev = seeded.members.find((m) => m.role === 'developer');
    const otherMember = seeded.members.find((m) => m.id !== owner?.id && m.id !== dev?.id && m.role !== 'owner');
    const knowledgeEntry = seeded.knowledge[0];
    assert.ok(owner && dev && otherMember && knowledgeEntry);
    ownerEmail = owner.email;
    devEmail = dev.email;

    // 4a. Non-owner sending Owner's actorMemberId to DELETE /api/team/members -> 403 ACTOR_IDENTITY_MISMATCH
    {
      const res = await fetch(`${baseUrl}/api/team/members`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          teamId: seeded.team.id,
          memberId: otherMember.id,
          actorMemberId: owner.id,
        }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'ACTOR_IDENTITY_MISMATCH');
      // Target member must still exist
      assert.ok(workspace.teamDb.listTeamMembers(seeded.team.id).some((m) => m.id === otherMember.id));
    }

    // 4b. Non-owner sending own ID to DELETE /api/team/members -> 403 (role check rejects developer)
    {
      const res = await fetch(`${baseUrl}/api/team/members`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          teamId: seeded.team.id,
          memberId: otherMember.id,
          actorMemberId: dev.id,
        }),
      });
      assert.equal(res.status, 403);
    }

    // 4c. Non-owner sending Owner's actorMemberId to pin/delete knowledge -> 403 ACTOR_IDENTITY_MISMATCH
    {
      const pinRes = await fetch(`${baseUrl}/api/team/knowledge/pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          teamId: seeded.team.id,
          entryId: knowledgeEntry.id,
          actorMemberId: owner.id,
        }),
      });
      assert.equal(pinRes.status, 403);
      assert.equal(((await pinRes.json()) as { code?: string }).code, 'ACTOR_IDENTITY_MISMATCH');

      const delRes = await fetch(`${baseUrl}/api/team/knowledge`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          teamId: seeded.team.id,
          entryId: knowledgeEntry.id,
          actorMemberId: owner.id,
        }),
      });
      assert.equal(delRes.status, 403);
      assert.equal(((await delRes.json()) as { code?: string }).code, 'ACTOR_IDENTITY_MISMATCH');
    }

    // 4d. Non-owner sending Owner's actorMemberId to approve an execution task -> 403 ACTOR_IDENTITY_MISMATCH
    {
      const createRes = await fetch(`${baseUrl}/api/execution/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${OWNER_TOKEN}`,
        },
        body: JSON.stringify({
          projectId,
          agentId: 'agent_gameplay_01',
          userId: owner.id,
          memberId: owner.id,
          objective: 'Update dash tuning constant safely',
          targetFiles: ['Assets/Scripts/PlayerController.cs'],
          steps: [
            {
              title: 'Adjust dash speed constant',
              description: 'Update PlayerController dash speed from 14 to 15',
              operationType: 'file_modify',
              targetPath: 'Assets/Scripts/PlayerController.cs',
              proposedContent: 'public class PlayerController { public float dashSpeed = 15f; }',
            },
          ],
          virtualFiles: {
            'Assets/Scripts/PlayerController.cs': 'public class PlayerController { public float dashSpeed = 14f; }',
          },
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { task: { id: string; state: string } };

      const spoofApproveRes = await fetch(`${baseUrl}/api/execution/tasks/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          taskId: created.task.id,
          decision: 'approve',
          actorMemberId: owner.id,
        }),
      });
      assert.equal(spoofApproveRes.status, 403);
      assert.equal(((await spoofApproveRes.json()) as { code?: string }).code, 'ACTOR_IDENTITY_MISMATCH');
      assert.equal(workspace.teamDb.getExecutionTask(created.task.id)?.state, 'AWAITING_APPROVAL');

      // Real Owner approves cleanly
      const ownerApproveRes = await fetch(`${baseUrl}/api/execution/tasks/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${OWNER_TOKEN}`,
        },
        body: JSON.stringify({
          taskId: created.task.id,
          actorMemberId: owner.id,
          decision: 'approve',
        }),
      });
      assert.equal(ownerApproveRes.status, 200);
      assert.equal(workspace.teamDb.getExecutionTask(created.task.id)?.state, 'EXECUTING');
    }

    // 4e. Non-owner sending Owner's actorMemberId to Shared Project Mind -> 403 ACTOR_IDENTITY_MISMATCH
    {
      const res = await fetch(`${baseUrl}/api/team/shared-mind/entries`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${DEV_TOKEN}`,
        },
        body: JSON.stringify({
          projectId,
          category: 'architecture_decisions',
          title: 'Spoofed entry attempt',
          content: 'Must be rejected because actorMemberId belongs to Owner.',
          actorMemberId: owner.id,
        }),
      });
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { code?: string }).code, 'ACTOR_IDENTITY_MISMATCH');
    }

    // 4f. Real Owner removing a member succeeds
    {
      const res = await fetch(`${baseUrl}/api/team/members`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${OWNER_TOKEN}`,
        },
        body: JSON.stringify({
          teamId: seeded.team.id,
          memberId: otherMember.id,
          actorMemberId: owner.id,
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(workspace.teamDb.listTeamMembers(seeded.team.id).some((m) => m.id === otherMember.id), false);
    }

    // 5. SSE connection cap enforced on GET /api/team/stream (maxPerIp = 2)
    {
      const openStream = () =>
        new Promise<{ req: http.ClientRequest; res: http.IncomingMessage }>((resolve, reject) => {
          const req = http.get(`${baseUrl}/api/team/stream?projectId=${projectId}`, (res) => {
            resolve({ req, res });
          });
          req.on('error', reject);
        });

      const s1 = await openStream();
      const s2 = await openStream();
      assert.equal(s1.res.statusCode, 200);
      assert.equal(s2.res.statusCode, 200);

      // 3rd concurrent stream from same IP must get 429
      const s3Res = await fetch(`${baseUrl}/api/team/stream?projectId=${projectId}`);
      assert.equal(s3Res.status, 429);
      assert.equal(((await s3Res.json()) as { code?: string }).code, 'SSE_PER_IP_LIMIT_REACHED');

      // Close one stream and verify slot is released
      s1.req.destroy();
      s1.res.destroy();
      await new Promise((r) => setTimeout(r, 80));

      const s4 = await openStream();
      assert.equal(s4.res.statusCode, 200);

      s2.req.destroy();
      s2.res.destroy();
      s4.req.destroy();
      s4.res.destroy();
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    workspace.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
