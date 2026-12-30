import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { TeamCollaborationService } from '../backend/team/teamService';
import { deriveSharedMindPermissions } from '../src/utils/sharedMindPermissions';
import type { OidcProviderConfigurationStatus } from '../shared/identityAndMindTypes';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend/database/migrations');

const CONFIGURED_AUTH: OidcProviderConfigurationStatus = {
  configured: true,
  providerMode: 'oidc_configured',
  issuer: 'https://securetoken.google.com/test',
  clientIdConfigured: true,
  audience: 'test-project',
  redirectUri: null,
  desktopFlow: 'rfc8252_pkce_s256_loopback',
  browserFlow: 'backend_httponly_session_cookie',
  multiMemberUnityApprovalsEnabled: true,
  missingRequirements: [],
  provisioningInstructions: [],
};

const UNCONFIGURED_AUTH: OidcProviderConfigurationStatus = {
  configured: false,
  providerMode: 'unconfigured_fail_closed',
  issuer: null,
  clientIdConfigured: false,
  audience: null,
  redirectUri: null,
  desktopFlow: 'rfc8252_pkce_s256_loopback',
  browserFlow: 'backend_httponly_session_cookie',
  multiMemberUnityApprovalsEnabled: false,
  missingRequirements: [],
  provisioningInstructions: [],
};

test('BUG-01: User-registered projects receive isolated clean teams without ChronoStride contamination, while built-in demo preserves fixtures', () => {
  const db = new WorkspaceDatabase(':memory:', MIGRATIONS_DIR);
  try {
    const svc = new TeamCollaborationService(db);

    // User-registered project should NEVER inherit ChronoStride data
    const customSnap = svc.getOrInitWorkspace('proj_casual_rpg_999', {
      projectName: 'Casual RPG Sandbox',
      engineType: 'unity',
      defaultBranch: 'main',
    });

    assert.equal(customSnap.team.name, 'Casual RPG Sandbox Team');
    assert.equal(customSnap.team.hostedRepoUrl, '');
    assert.equal(customSnap.team.defaultBranch, 'main');
    assert.equal(customSnap.members.length, 1);
    assert.equal(customSnap.members[0].role, 'owner');
    assert.equal(customSnap.members[0].displayName, 'Workspace Owner');
    assert.deepEqual(customSnap.members[0].claimedFiles, []);
    assert.equal(customSnap.knowledge.length, 0);
    assert.ok(!customSnap.team.description.toLowerCase().includes('chronostride'));
    assert.ok(!customSnap.members.some((m) => m.email.includes('chronostride')));

    // Built-in demo project still retains its rich sample workspace
    const demoSnap = svc.getOrInitWorkspace('proj_unity_chronostride');
    assert.equal(demoSnap.team.name, 'ChronoStride Studio Team');
    assert.equal(demoSnap.team.hostedRepoUrl, 'https://github.com/studio/chronostride-unity.git');
    assert.equal(demoSnap.members.length, 3);
    assert.ok(demoSnap.knowledge.length >= 3);
  } finally {
    db.close();
  }
});

test('BUG-02: deriveSharedMindPermissions blocks writes when signed out even if local preview dropdown is Owner', () => {
  const perms = deriveSharedMindPermissions({
    mindSnapshot: {
      authStatus: CONFIGURED_AUTH,
      currentUser: {
        authenticated: false,
        accountId: null,
        email: null,
        displayName: null,
        role: null,
        membershipStatus: null,
        canPropose: false,
        canVerifyCanonical: false,
        canManageMembers: false,
      },
    },
    hasSignedInClientUser: false,
    previewMemberRole: 'owner',
  });

  assert.equal(perms.isAuthenticated, false);
  assert.equal(perms.requiresSignInForWrites, true);
  assert.equal(perms.canPropose, false);
  assert.equal(perms.canVerifyCanonical, false);
  assert.equal(perms.canManageMembers, false);
  assert.equal(perms.effectiveRole, null);
});

test('BUG-02: deriveSharedMindPermissions enforces server-authoritative reviewer role over local preview Owner dropdown', () => {
  const perms = deriveSharedMindPermissions({
    mindSnapshot: {
      authStatus: CONFIGURED_AUTH,
      currentUser: {
        authenticated: true,
        accountId: 'acc_reviewer_1',
        email: 'reviewer@studio.dev',
        displayName: 'QA Reviewer',
        role: 'reviewer',
        membershipStatus: 'active',
        canPropose: true,
        canVerifyCanonical: false,
        canManageMembers: false,
      },
    },
    hasSignedInClientUser: true,
    previewMemberRole: 'owner',
  });

  assert.equal(perms.isAuthenticated, true);
  assert.equal(perms.requiresSignInForWrites, false);
  assert.equal(perms.effectiveRole, 'reviewer');
  assert.equal(perms.canPropose, true);
  assert.equal(perms.canVerifyCanonical, false);
  assert.equal(perms.canManageMembers, false);
});

test('BUG-02: deriveSharedMindPermissions grants canonical verification only when server confirms active Owner/Lead/Developer', () => {
  const ownerPerms = deriveSharedMindPermissions({
    mindSnapshot: {
      authStatus: CONFIGURED_AUTH,
      currentUser: {
        authenticated: true,
        accountId: 'acc_owner_1',
        email: 'owner@studio.dev',
        displayName: 'Studio Lead',
        role: 'owner',
        membershipStatus: 'active',
        canPropose: true,
        canVerifyCanonical: true,
        canManageMembers: true,
      },
    },
    hasSignedInClientUser: true,
    previewMemberRole: 'reviewer',
  });

  assert.equal(ownerPerms.canPropose, true);
  assert.equal(ownerPerms.canVerifyCanonical, true);
  assert.equal(ownerPerms.canManageMembers, true);
  assert.equal(ownerPerms.effectiveRole, 'owner');

  // Revoked membership blocks all writes even when authenticated
  const revokedPerms = deriveSharedMindPermissions({
    mindSnapshot: {
      authStatus: CONFIGURED_AUTH,
      currentUser: {
        authenticated: true,
        accountId: 'acc_revoked_1',
        email: 'former@studio.dev',
        displayName: 'Former Dev',
        role: 'developer',
        membershipStatus: 'revoked',
        canPropose: false,
        canVerifyCanonical: false,
        canManageMembers: false,
      },
    },
    hasSignedInClientUser: true,
    previewMemberRole: 'owner',
  });

  assert.equal(revokedPerms.canPropose, false);
  assert.equal(revokedPerms.canVerifyCanonical, false);
  assert.equal(revokedPerms.canManageMembers, false);
});

test('BUG-02: deriveSharedMindPermissions falls back gracefully in unconfigured offline mode without currentUser', () => {
  const devPerms = deriveSharedMindPermissions({
    mindSnapshot: {
      authStatus: UNCONFIGURED_AUTH,
    },
    hasSignedInClientUser: false,
    previewMemberRole: 'developer',
  });

  assert.equal(devPerms.requiresSignInForWrites, false);
  assert.equal(devPerms.canPropose, true);
  assert.equal(devPerms.canVerifyCanonical, true);
  assert.equal(devPerms.canManageMembers, false);
});
