import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  createAuthMiddleware,
  extractBearerToken,
  verifySameOrigin,
  type AuthenticatedRequest,
  type VerifiedFirebasePrincipal,
} from '../src/middleware/auth.ts';
import { CloudSqlSharedMindService } from '../src/db/cloudSqlSharedMindService.ts';
import { db, isCloudSqlConfigured } from '../src/db/index.ts';
import {
  personalAgents,
  projectMemberships,
  projectSequences,
  sharedMindCheckpoints,
  sharedMindConflicts,
  sharedMindEntries,
  sharedMindEvents,
  sharedMindSyncCursors,
  userAccounts,
} from '../src/db/schema.ts';

function createMockRes() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

test('Auth middleware rejects malformed or invalid tokens and accepts verified Firebase principals', async () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken('Basic abc'), null);
  assert.equal(extractBearerToken('Bearer short'), null);
  assert.equal(
    extractBearerToken('Bearer valid_token_with_more_than_twenty_characters'),
    'valid_token_with_more_than_twenty_characters',
  );

  const validDecoded = {
    uid: 'uid_alice_01',
    email: 'alice@studio.dev',
    email_verified: true,
    name: 'Alice Vance',
    auth_time: Math.floor(Date.now() / 1000),
    iss: 'https://securetoken.google.com/test-proj',
    aud: 'test-proj',
  } as unknown as DecodedIdToken;

  const { requireAuth, verifyOptionalAuth } = createAuthMiddleware(async (token) => {
    if (token === 'valid_token_with_more_than_twenty_characters') return validDecoded;
    throw new Error('Invalid token');
  });

  // 1. Missing token fails closed on requireAuth
  {
    const req = { headers: {} } as AuthenticatedRequest;
    const mock = createMockRes();
    let called = false;
    await requireAuth(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, false);
    assert.equal(mock.getStatus(), 401);
  }

  // 2. Invalid token fails closed even on verifyOptionalAuth
  {
    const req = {
      headers: { authorization: 'Bearer invalid_token_with_more_than_twenty_characters' },
    } as AuthenticatedRequest;
    const mock = createMockRes();
    let called = false;
    await verifyOptionalAuth(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, false);
    assert.equal(mock.getStatus(), 401);
  }

  // 3. Valid token attaches VerifiedFirebasePrincipal
  {
    const req = {
      headers: { authorization: 'Bearer valid_token_with_more_than_twenty_characters' },
    } as AuthenticatedRequest;
    const mock = createMockRes();
    let called = false;
    await requireAuth(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, true);
    assert.equal(req.firebaseUser?.uid, 'uid_alice_01');
    assert.equal(req.firebaseUser?.email, 'alice@studio.dev');
  }
});

test('Same-origin CSRF middleware rejects cross-origin POST and allows matching host', () => {
  // Cross-origin POST rejected
  {
    const req = {
      method: 'POST',
      headers: { origin: 'https://evil.example.com' },
      get: (name: string) => (name.toLowerCase() === 'host' ? 'workspace.run.app' : undefined),
    } as unknown as Request;
    const mock = createMockRes();
    let called = false;
    verifySameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, false);
    assert.equal(mock.getStatus(), 403);
  }

  // Matching host POST allowed
  {
    const req = {
      method: 'POST',
      headers: { origin: 'https://workspace.run.app' },
      get: (name: string) => (name.toLowerCase() === 'host' ? 'workspace.run.app' : undefined),
    } as unknown as Request;
    const mock = createMockRes();
    let called = false;
    verifySameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, true);
  }
});

test('Cloud SQL Shared Project Mind enforces multi-user accounts, atomic seq, optimistic conflicts, private agent isolation, and revocation', async (t) => {
  if (!isCloudSqlConfigured()) {
    t.skip('Cloud SQL environment variables not set in this shell');
    return;
  }

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const projectId = `proj_cloudsql_test_${suffix}`;
  const nowMs = Date.now();
  const aliceUid = `uid_alice_${suffix}`;
  const bobUid = `uid_bob_${suffix}`;

  const alice: VerifiedFirebasePrincipal = {
    uid: aliceUid,
    email: `alice.${suffix}@studio.dev`,
    emailVerified: true,
    displayName: 'Alice Lead',
    photoUrl: null,
    authTimeMs: nowMs,
    issuer: 'https://securetoken.google.com/pioneering-gauge-g4flp',
    audience: 'pioneering-gauge-g4flp',
  };

  const bob: VerifiedFirebasePrincipal = {
    uid: bobUid,
    email: `bob.${suffix}@studio.dev`,
    emailVerified: true,
    displayName: 'Bob Dev',
    photoUrl: null,
    authTimeMs: nowMs,
    issuer: 'https://securetoken.google.com/pioneering-gauge-g4flp',
    audience: 'pioneering-gauge-g4flp',
  };

  const service = new CloudSqlSharedMindService();

  try {
    // 1. Alice (first user) publishes canonical entry -> atomic seq #1
    const first = await service.proposeOrPublishEntry({
      projectId,
      category: 'architecture_decisions',
      title: 'Fixed-step physics invariant',
      content: 'All gameplay movement runs in FixedUpdate at 60Hz.',
      sourceRefs: [{ kind: 'file', ref: 'Assets/Scripts/Movement/CharacterMotor.cs' }],
      publishAsCanonical: true,
      idempotencyKey: `idem_first_${suffix}`,
      actor: { firebaseUser: alice, actorType: 'human' },
    });
    assert.equal(first.entry.verificationStatus, 'verified');
    assert.equal(first.entry.version, 1);
    assert.equal(first.event.seq, 1);

    // 2. Idempotent retry returns same event without duplicating
    const retry = await service.proposeOrPublishEntry({
      projectId,
      category: 'architecture_decisions',
      title: 'Fixed-step physics invariant',
      content: 'All gameplay movement runs in FixedUpdate at 60Hz.',
      publishAsCanonical: true,
      idempotencyKey: `idem_first_${suffix}`,
      actor: { firebaseUser: alice, actorType: 'human' },
    });
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.event.seq, 1);

    // 3. Secret leak blocked before DB write
    await assert.rejects(
      () =>
        service.proposeOrPublishEntry({
          projectId,
          category: 'development_standards',
          title: 'Do not leak keys',
          content: 'API key is AIzaSyD1234567890ABCDEFGHIJKLMNO',
          actor: { firebaseUser: alice, actorType: 'human' },
        }),
      /CREDENTIAL_LEAK_BLOCKED|potential Google API key/i,
    );

    // 4. Bob updates v1 -> v2, then Alice tries stale update from baseVersion=1 -> explicit conflict!
    const bobUpdate = await service.updateEntryWithVersionCheck({
      projectId,
      entryId: first.entry.entryId,
      baseVersion: 1,
      title: 'Fixed-step physics invariant (60Hz + substeps)',
      content: 'Movement runs in FixedUpdate at 60Hz with 2 solver substeps.',
      actor: { firebaseUser: bob, actorType: 'human' },
    });
    assert.equal(bobUpdate.conflicted, false);
    assert.equal(bobUpdate.entry.version, 2);

    const staleConflict = await service.updateEntryWithVersionCheck({
      projectId,
      entryId: first.entry.entryId,
      baseVersion: 1,
      title: 'Stale edit from offline client',
      content: 'Attempted overwrite based on v1.',
      actor: { firebaseUser: alice, actorType: 'human' },
    });
    assert.equal(staleConflict.conflicted, true);
    assert.ok(staleConflict.conflict);
    assert.equal(staleConflict.conflict.baseVersion, 1);
    assert.equal(staleConflict.conflict.serverVersion, 2);

    // 5. Alice resolves conflict explicitly
    const resolved = await service.resolveConflict({
      projectId,
      conflictId: staleConflict.conflict.id,
      resolution: 'keep_server',
      actor: { firebaseUser: alice, actorType: 'human' },
    });
    assert.equal(resolved.conflict.status, 'resolved_keep_server');
    assert.equal(resolved.entry.version, 3);

    // 6. Private Personal AI Agent isolation
    await service.appendPersonalAgentPrivateTurn({
      projectId,
      firebaseUser: alice,
      prompt: 'Private draft notes for Alice only',
      response: 'Kept strictly private to Alice.',
    });
    const bobPrivate = await service.getPersonalAgentPrivateContext(projectId, bob);
    assert.equal(bobPrivate.privateContext.conversations.length, 0);

    // 7. Delta sync returns ordered events since seq 1
    const delta = await service.getSyncDelta({
      projectId,
      sinceSeq: 1,
      actor: { firebaseUser: bob },
    });
    assert.ok(delta.canonicalSeq >= 4);
    assert.ok(delta.events.every((e) => e.seq > 1));

    // 8. Owner revokes Bob's membership -> Bob blocked immediately, historical entries intact
    const memberships = await service.listProjectMemberships(projectId);
    const bobMem = memberships.find((m) => m.email === bob.email);
    assert.ok(bobMem);
    await service.updateOrRevokeMembership({
      projectId,
      targetAccountId: bobMem.accountId,
      revoke: true,
      actor: { firebaseUser: alice, actorType: 'human' },
    });

    await assert.rejects(
      () =>
        service.proposeOrPublishEntry({
          projectId,
          category: 'current_project_state',
          title: 'Revoked user write attempt',
          content: 'Should be rejected fail-closed.',
          actor: { firebaseUser: bob, actorType: 'human' },
        }),
      /revoked/i,
    );

    // 9. Session revocation via revoked_after blocks stale token immediately
    await service.revokeUserSessions(alice);
    await assert.rejects(
      () =>
        service.syncFirebaseUserAccount({
          ...alice,
          authTimeMs: nowMs - 60_000,
        }),
      /revoked/i,
    );
  } finally {
    await db.delete(sharedMindConflicts).where(eq(sharedMindConflicts.projectId, projectId));
    await db.delete(sharedMindCheckpoints).where(eq(sharedMindCheckpoints.projectId, projectId));
    await db.delete(sharedMindSyncCursors).where(eq(sharedMindSyncCursors.projectId, projectId));
    await db.delete(sharedMindEvents).where(eq(sharedMindEvents.projectId, projectId));
    await db.delete(sharedMindEntries).where(eq(sharedMindEntries.projectId, projectId));
    await db.delete(projectSequences).where(eq(projectSequences.projectId, projectId));
    await db.delete(personalAgents).where(eq(personalAgents.projectId, projectId));
    await db.delete(projectMemberships).where(eq(projectMemberships.projectId, projectId));
    await db.delete(userAccounts).where(eq(userAccounts.firebaseUid, aliceUid));
    await db.delete(userAccounts).where(eq(userAccounts.firebaseUid, bobUid));
  }
});
