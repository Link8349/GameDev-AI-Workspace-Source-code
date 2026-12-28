import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { TeamCollaborationService } from '../backend/team/teamService';
import {
  ArtDirectionEnforcementError,
  DEFAULT_ART_BIBLE_RULES,
  DEFAULT_ART_BIBLE_SECTIONS,
} from '../backend/art/artDirectionCompiler';
import { ArtDirectionService } from '../backend/art/artDirectionService';
import type { Project } from '../shared/types';
import { APP_VERSION_TAG } from '../shared/workspaceCapabilities';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

function createHarness() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-art-direction-'));
  const dbPath = path.join(tempDir, 'workspace.sqlite');
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  const teamService = new TeamCollaborationService(db);
  const artService = new ArtDirectionService({ db, teamService });

  const now = new Date().toISOString();
  const project: Project = {
    id: 'proj_art_test',
    name: 'Sunlit Ruins 2D',
    rootPath: path.join(tempDir, 'project'),
    engineType: 'unity',
    engineVersion: '2022.3.42f1',
    gitInitialized: true,
    gitBranch: 'main',
    lastAccessedAt: now,
    createdAt: now,
  };
  fs.mkdirSync(project.rootPath, { recursive: true });
  db.upsertProject(project);

  const teamSnapshot = teamService.getOrInitWorkspace(project.id);
  const owner = teamSnapshot.members.find((m) => m.role === 'owner') ?? teamSnapshot.members[0];
  assert.ok(owner, 'Expected default owner team member');

  const reviewerSnapshot = teamService.addMember({
    teamId: teamSnapshot.team.id,
    actorMemberId: owner.id,
    displayName: 'Sam Reviewer',
    email: 'sam.reviewer@studio.local',
    role: 'reviewer',
    specialty: 'Art QA',
    agentName: 'Sam Gemini Agent',
    agentModel: 'gemini-2.5-pro',
  });
  const reviewer = reviewerSnapshot.members.find((m) => m.email === 'sam.reviewer@studio.local');
  assert.ok(reviewer, 'Expected reviewer team member');

  return {
    tempDir,
    dbPath,
    db,
    teamService,
    artService,
    project,
    teamId: teamSnapshot.team.id,
    owner,
    reviewer,
    cleanup: () => {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('Mandatory Acceptance Demonstration 30.1 — Art Bible Enforcement End-to-End', () => {
  const h = createHarness();
  try {
    // Step 1: Compiling a contract before any approved Art Bible exists MUST fail.
    const draftWs = h.artService.saveArtBibleDraft({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      title: 'Sunlit Ruins Official Art Bible',
      summary: 'Initial v1 baseline with mandatory transparency and palette constraints',
      sections: DEFAULT_ART_BIBLE_SECTIONS,
      rules: DEFAULT_ART_BIBLE_RULES,
    });
    assert.equal(draftWs.versions.length, 1);
    assert.equal(draftWs.versions[0].status, 'draft');
    assert.equal(draftWs.activeApprovedVersion, null);

    // Attempting to create a profile before Art Bible approval is also blocked.
    assert.throws(
      () =>
        h.artService.upsertArtDirectionProfile({
          projectId: h.project.id,
          actorMemberId: h.owner.id,
          category: '2d_animation',
          name: '2D Character Sprites',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError && err.code === 'NO_APPROVED_ART_BIBLE',
    );

    // Step 2: Approve Art Bible v1.
    const approvedV1 = h.artService.approveArtBibleVersion({
      projectId: h.project.id,
      versionNumber: 1,
      actorMemberId: h.owner.id,
      actorType: 'human',
      approvalNote: 'Art Director sign-off for Milestone 1',
    });
    assert.equal(approvedV1.workspace.activeApprovedVersion?.versionNumber, 1);
    assert.equal(approvedV1.workspace.activeApprovedVersion?.status, 'approved');
    assert.equal(approvedV1.impactReport.toArtBibleVersion, 1);

    // Step 3: Register and approve a Character Identity reference with known content.
    const refContent = 'PNG_MOCK_BYTES_WARDEN_KAEL_FRONT_V1';
    const expectedSha = crypto.createHash('sha256').update(refContent).digest('hex');

    const refWs = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Warden Kael Front Sheet',
      assetKind: 'character_sheet',
      role: 'character_identity',
      relativePath: 'Assets/Art/References/WardenKael_Front.png',
      sourceOrigin: 'user_upload',
      contentBase64OrText: refContent,
      mimeType: 'image/png',
    });
    const refAsset = refWs.references[0];
    assert.ok(refAsset);
    assert.equal(refAsset.fileHash, expectedSha);
    assert.equal(refAsset.role, 'character_identity');
    assert.equal(refAsset.approvalStatus, 'pending');

    const approvedRefWs = h.artService.approveReferenceAsset({
      projectId: h.project.id,
      referenceId: refAsset.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });
    assert.equal(approvedRefWs.references[0].approvalStatus, 'approved');

    // Step 4: Create a 2D Animation Production Profile.
    // First prove backend rejects overriding a mandatory Art Bible rule (`palette_adherence`).
    assert.throws(
      () =>
        h.artService.upsertArtDirectionProfile({
          projectId: h.project.id,
          actorMemberId: h.owner.id,
          category: '2d_animation',
          name: 'Illegal Override Profile',
          categoryOverrides: [
            {
              ruleKey: 'palette_adherence',
              value: 'Use neon magenta everywhere',
              rationale: 'Attempt to silently bypass mandatory rule',
            },
          ],
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'MANDATORY_RULE_OVERRIDE_FORBIDDEN',
    );

    const profileWs = h.artService.upsertArtDirectionProfile({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      category: '2d_animation',
      name: '2D Character Frame-by-Frame Profile',
      referenceIds: [refAsset.id],
      technicalRequirements: { resolution: '256x256', fps: 12, format: 'PNG', alpha: true },
      generationRequirements: { frameCount: 8, loop: true },
      processingRules: ['extract_frames', 'normalize_256x256', 'pack_spritesheet'],
      validationCriteria: ['Verify 256x256 PNG alpha frames', 'Verify 12 FPS loop alignment'],
      exportRequirements: { unityPixelsPerUnit: 100, pivot: 'bottom_center' },
      approve: true,
      actorType: 'human',
    });
    const profile = profileWs.profiles[0];
    assert.ok(profile);
    assert.equal(profile.artBibleVersion, 1);

    // Also prove contract-level requestedOverrides cannot override a mandatory rule.
    assert.throws(
      () =>
        h.artService.compileAssetContract({
          projectId: h.project.id,
          userId: h.owner.id,
          assetId: 'WardenKael_IllegalOverride',
          assetCategory: '2d_animation',
          assetType: '2d_frame_by_frame',
          profileId: profile.id,
          referenceIds: [refAsset.id],
          targetProviderId: 'cloud_2d_image_standard',
          prompt: 'Walk cycle',
          targetDirectories: ['Assets/Art/Animations/WardenKael'],
          requestedOverrides: [
            {
              ruleKey: 'transparent_background',
              value: 'Solid white background',
              rationale: 'Attempt to drop mandatory alpha rule',
            },
          ],
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'MANDATORY_RULE_OVERRIDE_FORBIDDEN',
    );

    // Step 5: Compile a compliant contract against cloud_2d_image_standard and inspect compiled request package.
    const compiledStandard = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'WardenKael_Walk_01',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      referenceIds: [refAsset.id],
      targetProviderId: 'cloud_2d_image_standard',
      prompt: 'Warden Kael 8-frame walk cycle facing right',
      negativePrompt: 'blurry, photorealistic, neon magenta',
      targetDirectories: ['Assets/Art/Animations/WardenKael'],
    });

    const contractV1 = compiledStandard.contract;
    assert.equal(contractV1.artBibleVersion, 1);
    assert.equal(contractV1.approvalStatus, 'awaiting_approval');
    assert.equal(contractV1.costEstimateStatus, 'unavailable');
    assert.equal(contractV1.estimatedCostUsd, null);
    assert.equal(contractV1.compiledPackage.blockingUnsupportedMandatory, false);
    assert.equal(contractV1.compiledPackage.unsupportedRequirements.length, 0);
    assert.ok(contractV1.compiledPackage.mandatoryConstraints.length >= 3);
    assert.deepEqual(contractV1.compiledPackage.referenceIds, [refAsset.id]);
    assert.equal(contractV1.compiledPackage.referenceHashes[refAsset.id], expectedSha);
    assert.match(contractV1.compiledPackage.promptInstructions, /transparent_background/i);
    assert.match(contractV1.compiledPackage.promptInstructions, /palette_adherence/i);
    assert.match(contractV1.compiledPackage.promptInstructions, new RegExp(expectedSha.slice(0, 12)));

    // Approve the compliant v1 contract.
    const approvedContractV1 = h.artService.approveAssetContract({
      projectId: h.project.id,
      contractId: contractV1.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });
    assert.equal(approvedContractV1.contract.approvalStatus, 'approved');
    assert.equal(approvedContractV1.contract.approvedBy, h.owner.id);

    // Step 6: Introduce an UNSUPPORTED mandatory constraint by targeting `cloud_basic_prompt_only`
    // (which does NOT support transparent_alpha, 2d_animation, or character_identity reference input).
    const compiledBlocked = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'WardenKael_Walk_BasicProvider',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      referenceIds: [refAsset.id],
      targetProviderId: 'cloud_basic_prompt_only',
      prompt: 'Warden Kael 8-frame walk cycle facing right',
      targetDirectories: ['Assets/Art/Animations/WardenKael'],
    });

    const blockedContract = compiledBlocked.contract;
    assert.equal(blockedContract.compiledPackage.blockingUnsupportedMandatory, true);
    assert.equal(blockedContract.approvalStatus, 'blocked');
    assert.ok(
      blockedContract.compiledPackage.unsupportedRequirements.some(
        (u) =>
          u.severity === 'mandatory' &&
          u.requirementKey === 'capability:transparent_alpha' &&
          /transparent_background/i.test(u.reason),
      ),
      'Expected transparent_background / capability:transparent_alpha to be flagged as unsupported mandatory constraint',
    );

    // Attempting standard approval without authorized alternative MUST be rejected by backend.
    assert.throws(
      () =>
        h.artService.approveAssetContract({
          projectId: h.project.id,
          contractId: blockedContract.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'UNSUPPORTED_MANDATORY_CONSTRAINT',
    );

    // Approving with an explicit authorized alternative note succeeds and records the override justification.
    const approvedAlt = h.artService.approveAssetContract({
      projectId: h.project.id,
      contractId: blockedContract.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      authorizeUnsupportedAlternative: true,
      alternativeNote: 'Approved manual post-process chroma key alpha extraction in local pipeline',
    });
    assert.equal(approvedAlt.contract.approvalStatus, 'approved');
    assert.match(approvedAlt.contract.invalidationReason ?? '', /Authorized alternative:/i);

    // Step 7: Modify Art Bible to v2 and approve -> MUST invalidate v1 contracts and persist Change Impact Report
    // while preserving v1 contract's immutable artBibleVersion and contractHash.
    h.artService.saveArtBibleDraft({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      title: 'Sunlit Ruins Official Art Bible',
      summary: 'v2 lighting and outline refinement',
      sections: {
        ...DEFAULT_ART_BIBLE_SECTIONS,
        colorAndLighting: {
          ...DEFAULT_ART_BIBLE_SECTIONS.colorAndLighting,
          lightingRules: 'High-contrast twilight rim lighting from top-right.',
        },
      },
      rules: DEFAULT_ART_BIBLE_RULES,
    });

    const approvedV2 = h.artService.approveArtBibleVersion({
      projectId: h.project.id,
      versionNumber: 2,
      actorMemberId: h.owner.id,
      actorType: 'human',
      approvalNote: 'Art direction update for Act 2 lighting shift',
    });

    assert.equal(approvedV2.workspace.activeApprovedVersion?.versionNumber, 2);
    const v1Version = approvedV2.workspace.versions.find((v) => v.versionNumber === 1);
    assert.equal(v1Version?.status, 'superseded');
    assert.equal(approvedV2.impactReport.fromArtBibleVersion, 1);
    assert.equal(approvedV2.impactReport.toArtBibleVersion, 2);
    assert.ok(approvedV2.impactReport.affectedProfileIds.includes(profile.id));
    assert.ok(approvedV2.impactReport.invalidatedContractIds.includes(contractV1.id));
    assert.ok(approvedV2.workspace.impactReports.some((r) => r.id === approvedV2.impactReport.id));

    const reloadedContractV1 = approvedV2.workspace.contracts.find((c) => c.id === contractV1.id);
    assert.ok(reloadedContractV1);
    assert.equal(reloadedContractV1.approvalStatus, 'invalidated');
    assert.match(reloadedContractV1.invalidationReason ?? '', /Art Bible updated from v1 to v2/i);
    // Original contract metadata remains preserved (never silently mutated/regenerated).
    assert.equal(reloadedContractV1.artBibleVersion, 1);
    assert.equal(reloadedContractV1.contractHash, contractV1.contractHash);

    // Re-approving an invalidated contract is forbidden.
    assert.throws(
      () =>
        h.artService.approveAssetContract({
          projectId: h.project.id,
          contractId: contractV1.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError && err.code === 'CONTRACT_INVALIDATED',
    );
  } finally {
    h.cleanup();
  }
});

test('Reference Asset Library enforces explicit roles, SHA-256 hashing, path confinement, and safe preview validation', () => {
  const h = createHarness();
  try {
    const unsafePaths = [
      '../outside-secret.png',
      'Assets/../../etc/passwd',
      '/etc/passwd',
      'C:\\Windows\\System32\\cmd.exe',
      '.git/config',
      'Library/ArtifactDB',
      'Assets/Art/ref\0.png',
    ];

    for (const badPath of unsafePaths) {
      assert.throws(
        () =>
          h.artService.createReferenceAsset({
            projectId: h.project.id,
            actorMemberId: h.owner.id,
            name: 'Malicious Path Ref',
            assetKind: 'user_reference',
            role: 'art_style',
            relativePath: badPath,
            sourceOrigin: 'project_file',
          }),
        (err: unknown) =>
          err instanceof ArtDirectionEnforcementError && err.code === 'INVALID_REFERENCE_PATH',
        `Expected path traversal / forbidden path rejection for: ${badPath}`,
      );
    }

    const unsafePreviews = [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==',
      'https://evil.example/tracker.png',
    ];
    for (const badPreview of unsafePreviews) {
      assert.throws(
        () =>
          h.artService.createReferenceAsset({
            projectId: h.project.id,
            actorMemberId: h.owner.id,
            name: 'Unsafe Preview Ref',
            assetKind: 'user_reference',
            role: 'color',
            relativePath: 'Assets/Art/References/palette.png',
            sourceOrigin: 'user_upload',
            previewDataUrl: badPreview,
          }),
        (err: unknown) =>
          err instanceof ArtDirectionEnforcementError && err.code === 'INVALID_INPUT',
        `Expected unsafe preview rejection for: ${badPreview}`,
      );
    }

    // Valid PNG data URL preview + valid project-relative path succeeds.
    const validPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    const ws = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Primary Palette Reference',
      assetKind: 'color_palette',
      role: 'color',
      relativePath: 'Assets/Art/References/Palette_v1.png',
      sourceOrigin: 'user_upload',
      previewDataUrl: validPng,
      mimeType: 'image/png',
    });

    assert.equal(ws.references.length, 1);
    assert.equal(ws.references[0].role, 'color');
    assert.equal(ws.references[0].relativePath, 'Assets/Art/References/Palette_v1.png');
    assert.equal(ws.references[0].fileHash.length, 64);
    assert.equal(ws.references[0].previewDataUrl, validPng);
  } finally {
    h.cleanup();
  }
});

test('Persistent Character Identity reuses identical character attributes and reference SHA-256 hashes across multiple animations', () => {
  const h = createHarness();
  try {
    h.artService.saveArtBibleDraft({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      summary: 'v1',
      sections: DEFAULT_ART_BIBLE_SECTIONS,
      rules: DEFAULT_ART_BIBLE_RULES,
    });
    h.artService.approveArtBibleVersion({
      projectId: h.project.id,
      versionNumber: 1,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    const frontWs = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Kael Front',
      assetKind: 'character_turnaround',
      role: 'character_identity',
      relativePath: 'Assets/Art/Characters/Kael/front.png',
      sourceOrigin: 'user_upload',
      contentBase64OrText: 'KAEL_FRONT_V1',
    });
    const frontRef = frontWs.references[0];

    const sideWs = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Kael Side',
      assetKind: 'character_turnaround',
      role: 'character_identity',
      relativePath: 'Assets/Art/Characters/Kael/side.png',
      sourceOrigin: 'user_upload',
      contentBase64OrText: 'KAEL_SIDE_V1',
    });
    const sideRef = sideWs.references.find((r) => r.name === 'Kael Side')!;

    h.artService.approveReferenceAsset({
      projectId: h.project.id,
      referenceId: frontRef.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });
    h.artService.approveReferenceAsset({
      projectId: h.project.id,
      referenceId: sideRef.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    const charWs = h.artService.upsertCharacterProfile({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Warden Kael',
      description: 'Cloaked sentinel carrying a lantern halberd',
      frontRefId: frontRef.id,
      sideRefId: sideRef.id,
      referenceIds: [frontRef.id, sideRef.id],
      colorPalette: ['#1E3A5F', '#E6B85C', '#4DE1C1'],
      clothingEquipment: 'Indigo cloak, brass pauldron, teal lantern clasp',
      proportions: '1:5.5 heroic 2D',
      distinctiveFeatures: 'Asymmetric hood and glowing teal clasp',
      approve: true,
      actorType: 'human',
    });
    const character = charWs.characters[0];
    assert.ok(character);

    const profileWs = h.artService.upsertArtDirectionProfile({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      category: '2d_animation',
      name: '2D Animation Profile',
      approve: true,
      actorType: 'human',
    });
    const profile = profileWs.profiles[0];

    const idleCompiled = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'WardenKael_Idle',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      characterId: character.id,
      targetProviderId: 'cloud_2d_image_standard',
      prompt: 'Subtle breathing idle loop',
      targetDirectories: ['Assets/Art/Animations/Kael/Idle'],
    });

    const walkCompiled = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'WardenKael_Walk',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      characterId: character.id,
      targetProviderId: 'cloud_2d_image_standard',
      prompt: '8-frame determined walk cycle',
      targetDirectories: ['Assets/Art/Animations/Kael/Walk'],
    });

    assert.equal(idleCompiled.contract.characterId, character.id);
    assert.equal(walkCompiled.contract.characterId, character.id);
    assert.deepEqual(idleCompiled.contract.referenceIds, walkCompiled.contract.referenceIds);
    assert.deepEqual(idleCompiled.contract.referenceHashes, walkCompiled.contract.referenceHashes);
    assert.ok(idleCompiled.contract.referenceIds.includes(frontRef.id));
    assert.ok(idleCompiled.contract.referenceIds.includes(sideRef.id));
    assert.match(idleCompiled.contract.compiledPackage.promptInstructions, /Warden Kael/);
    assert.match(walkCompiled.contract.compiledPackage.promptInstructions, /Asymmetric hood/);
  } finally {
    h.cleanup();
  }
});

test('Basic Recipe System supports creation, versioning, reuse, non-mutation of prior contracts, and fresh approval per reuse', () => {
  const h = createHarness();
  try {
    h.artService.saveArtBibleDraft({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      summary: 'v1',
      sections: DEFAULT_ART_BIBLE_SECTIONS,
      rules: DEFAULT_ART_BIBLE_RULES,
    });
    h.artService.approveArtBibleVersion({
      projectId: h.project.id,
      versionNumber: 1,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    const refWs = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Hero Sheet',
      assetKind: 'character_sheet',
      role: 'character_identity',
      relativePath: 'Assets/Art/Refs/hero.png',
      sourceOrigin: 'user_upload',
      contentBase64OrText: 'HERO_SHEET_BYTES',
    });
    const refId = refWs.references[0].id;
    h.artService.approveReferenceAsset({
      projectId: h.project.id,
      referenceId: refId,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    const profile = h.artService.upsertArtDirectionProfile({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      category: '2d_animation',
      name: '2D Walk Profile',
      approve: true,
      actorType: 'human',
    }).profiles[0];

    // Create Recipe v1.
    const recipeV1Ws = h.artService.saveAssetRecipe({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: '2D Character Walk Cycle',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      supportedProviders: ['cloud_2d_image_standard'],
      requiredCapabilities: ['transparent_alpha', 'sprite_frame_generation'],
      requiredReferenceRoles: ['character_identity'],
      generationSettings: { frameCount: 8, fps: 12, loop: true },
      promptTemplate: '2D stylized walk cycle preserving silhouette and grounded contact shadow',
      negativePromptTemplate: 'blurry limbs, inconsistent height',
      processingPipeline: ['extract_frames', 'normalize_256', 'pack_spritesheet'],
      validationCriteria: ['Check 8 unique frames', 'Verify alpha background'],
      exportConfig: { format: 'PNG', sheetLayout: 'horizontal_strip' },
      unityImportSettings: { pixelsPerUnit: 100, filterMode: 'Bilinear' },
      approve: true,
      actorType: 'human',
    });
    const recipeV1 = recipeV1Ws.recipes[0];
    assert.equal(recipeV1.version, 1);

    // Compile & approve Contract A with Recipe v1.
    const contractA = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'Hero_Walk_v1',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      recipeId: recipeV1.id,
      referenceIds: [refId],
      targetProviderId: 'cloud_2d_image_standard',
      prompt: 'Hero walking forward',
      targetDirectories: ['Assets/Art/Animations/Hero'],
    }).contract;
    assert.equal(contractA.recipeId, recipeV1.id);
    assert.equal(contractA.recipeVersion, 1);

    const approvedA = h.artService.approveAssetContract({
      projectId: h.project.id,
      contractId: contractA.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
    }).contract;
    assert.equal(approvedA.approvalStatus, 'approved');

    // Update Recipe to v2.
    const recipeV2Ws = h.artService.saveAssetRecipe({
      id: recipeV1.id,
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: '2D Character Walk Cycle',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      supportedProviders: ['cloud_2d_image_standard'],
      requiredCapabilities: ['transparent_alpha', 'sprite_frame_generation'],
      requiredReferenceRoles: ['character_identity'],
      generationSettings: { frameCount: 10, fps: 15, loop: true },
      promptTemplate: '2D stylized 10-frame walk cycle with enhanced cloak follow-through',
      processingPipeline: ['extract_frames', 'normalize_256', 'pack_spritesheet'],
      validationCriteria: ['Check 10 unique frames', 'Verify alpha background'],
      approve: true,
      actorType: 'human',
    });
    const recipeV2 = recipeV2Ws.recipes.find((r) => r.id === recipeV1.id)!;
    assert.equal(recipeV2.version, 2);

    // Reuse Recipe v2 for Contract B -> must start in awaiting_approval and leave Contract A untouched on v1.
    const contractB = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'Hero_Run_v1',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      recipeId: recipeV2.id,
      referenceIds: [refId],
      targetProviderId: 'cloud_2d_image_standard',
      prompt: 'Hero running cycle',
      targetDirectories: ['Assets/Art/Animations/Hero'],
    }).contract;

    assert.equal(contractB.recipeVersion, 2);
    assert.equal(contractB.approvalStatus, 'awaiting_approval');

    const latestA = h.db.getAssetProductionContract(contractA.id)!;
    assert.equal(latestA.recipeVersion, 1);
    assert.equal(latestA.approvalStatus, 'approved');
    assert.equal(latestA.contractHash, contractA.contractHash);
  } finally {
    h.cleanup();
  }
});

test('RBAC blocks reviewers, blocks agent self-approval, and keeps private prompts out of team activity', () => {
  const h = createHarness();
  try {
    // Reviewer cannot author Art Bible drafts.
    assert.throws(
      () =>
        h.artService.saveArtBibleDraft({
          projectId: h.project.id,
          actorMemberId: h.reviewer.id,
          summary: 'Unauthorized reviewer edit',
          sections: DEFAULT_ART_BIBLE_SECTIONS,
          rules: DEFAULT_ART_BIBLE_RULES,
        }),
      (err: unknown) => err instanceof ArtDirectionEnforcementError && err.code === 'ROLE_DENIED',
    );

    // Owner creates draft v1.
    h.artService.saveArtBibleDraft({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      summary: 'v1',
      sections: DEFAULT_ART_BIBLE_SECTIONS,
      rules: DEFAULT_ART_BIBLE_RULES,
    });

    // Agent CANNOT self-approve Art Bible version.
    assert.throws(
      () =>
        h.artService.approveArtBibleVersion({
          projectId: h.project.id,
          versionNumber: 1,
          actorMemberId: h.owner.id,
          actorType: 'agent',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'AGENT_SELF_APPROVAL_FORBIDDEN',
    );

    // Reviewer CANNOT approve Art Bible version.
    assert.throws(
      () =>
        h.artService.approveArtBibleVersion({
          projectId: h.project.id,
          versionNumber: 1,
          actorMemberId: h.reviewer.id,
          actorType: 'human',
        }),
      (err: unknown) => err instanceof ArtDirectionEnforcementError && err.code === 'ROLE_DENIED',
    );

    // Human owner approves v1.
    h.artService.approveArtBibleVersion({
      projectId: h.project.id,
      versionNumber: 1,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    const ref = h.artService.createReferenceAsset({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      name: 'Ref 1',
      assetKind: 'character_sheet',
      role: 'character_identity',
      relativePath: 'Assets/Art/Refs/r1.png',
      sourceOrigin: 'user_upload',
      contentBase64OrText: 'REF_1',
    }).references[0];

    // Agent CANNOT self-approve a Reference.
    assert.throws(
      () =>
        h.artService.approveReferenceAsset({
          projectId: h.project.id,
          referenceId: ref.id,
          actorMemberId: h.owner.id,
          actorType: 'agent',
          decision: 'approved',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'AGENT_SELF_APPROVAL_FORBIDDEN',
    );

    h.artService.approveReferenceAsset({
      projectId: h.project.id,
      referenceId: ref.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    const profile = h.artService.upsertArtDirectionProfile({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      category: '2d_animation',
      name: '2D Profile',
      approve: true,
      actorType: 'human',
    }).profiles[0];

    const privateSecretPrompt = 'SUPER_PRIVATE_UNANNOUNCED_BOSS_TWIST_PROMPT_99482';
    const compiled = h.artService.compileAssetContract({
      projectId: h.project.id,
      userId: h.owner.id,
      assetId: 'Boss_Intro',
      assetCategory: '2d_animation',
      assetType: '2d_frame_by_frame',
      profileId: profile.id,
      referenceIds: [ref.id],
      targetProviderId: 'cloud_2d_image_standard',
      prompt: privateSecretPrompt,
      targetDirectories: ['Assets/Art/Animations/Boss'],
    });

    // Agent CANNOT self-approve a Contract.
    assert.throws(
      () =>
        h.artService.approveAssetContract({
          projectId: h.project.id,
          contractId: compiled.contract.id,
          actorMemberId: h.owner.id,
          actorType: 'agent',
        }),
      (err: unknown) =>
        err instanceof ArtDirectionEnforcementError &&
        err.code === 'AGENT_SELF_APPROVAL_FORBIDDEN',
    );

    // Reviewer CANNOT approve a Contract.
    assert.throws(
      () =>
        h.artService.approveAssetContract({
          projectId: h.project.id,
          contractId: compiled.contract.id,
          actorMemberId: h.reviewer.id,
          actorType: 'human',
        }),
      (err: unknown) => err instanceof ArtDirectionEnforcementError && err.code === 'ROLE_DENIED',
    );

    // Team activity MUST NOT leak the private prompt string.
    const teamActivity = h.db.listTeamActivity(h.teamId, 100);
    assert.ok(teamActivity.length > 0);
    for (const event of teamActivity) {
      assert.equal(
        event.summary.includes(privateSecretPrompt),
        false,
        'Team activity must never leak private prompt content',
      );
    }
  } finally {
    h.cleanup();
  }
});

test('Migration 007 upgrades a real Phase-2 (001–006) SQLite database cleanly without losing existing records', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-m007-upgrade-'));
  const dbPath = path.join(tempDir, 'legacy-phase2.sqlite');
  try {
    // 1. Apply migrations 001–006 directly to simulate an existing Phase 2 user database.
    const raw = new DatabaseSync(dbPath);
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    raw.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const phase2Migrations = [
      '001_initial_schema.sql',
      '002_team_collaboration.sql',
      '003_deterministic_execution.sql',
      '004_execution_hardening.sql',
      '005_hybrid_execution_providers.sql',
      '006_orca_provider_sessions_and_switching.sql',
    ];

    for (const file of phase2Migrations) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      raw.exec(sql);
      raw
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(file, '2026-12-01T00:00:00.000Z');
    }

    // Seed pre-existing Phase 2 data (a project).
    raw
      .prepare(
        `INSERT INTO projects (id, name, root_path, engine_type, engine_version, git_initialized, git_branch, last_accessed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'proj_legacy_p2',
        'Legacy Phase 2 Project',
        path.join(tempDir, 'legacy'),
        'unity',
        '2022.3.10f1',
        1,
        'main',
        '2026-12-01T00:00:00.000Z',
        '2026-12-01T00:00:00.000Z',
      );
    raw.close();

    // 2. Reopen using WorkspaceDatabase -> automatically applies 007_project_art_direction.sql.
    const upgraded = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    try {
      const legacyProject = upgraded.getProject('proj_legacy_p2');
      assert.ok(legacyProject, 'Pre-existing Phase 2 project must remain intact after Migration 007');
      assert.equal(legacyProject.name, 'Legacy Phase 2 Project');

      const artService = new ArtDirectionService({ db: upgraded });
      const ws = artService.getWorkspace('proj_legacy_p2');
      assert.equal(ws.projectId, 'proj_legacy_p2');
      assert.equal(ws.artBible, null);
      assert.equal(ws.targetProviderSpecs.length, 3);
      assert.ok(
        ws.targetProviderSpecs.every((s) => s.availability === 'UNCONFIGURED_CLOUD_SPEC'),
        'Target provider specs must honestly report UNCONFIGURED_CLOUD_SPEC in Phase 3',
      );

      // Verify newly upgraded database can persist Art Bible & approve cleanly.
      const saved = artService.saveArtBibleDraft({
        projectId: 'proj_legacy_p2',
        actorMemberId: 'local_owner',
        summary: 'Post-migration Art Bible v1',
        sections: DEFAULT_ART_BIBLE_SECTIONS,
        rules: DEFAULT_ART_BIBLE_RULES,
      });
      assert.equal(saved.versions.length, 1);
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test(`User Guide ${APP_VERSION_TAG} documents implemented Chapters F, G, H, I, J, K, L, Tutorials 6-12, 2D Skeletal & 3D Character Active, and keeps VFX Planned`, () => {
  const guidePath = path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md');
  const content = fs.readFileSync(guidePath, 'utf8');

  assert.ok(content.includes(APP_VERSION_TAG), `Expected docs/USER_GUIDE.md to include ${APP_VERSION_TAG}`);
  assert.match(content, /## Chapter F — Project Art Direction System/);
  assert.match(content, /## Chapter G — Animation Art Studio/);
  assert.match(content, /## Chapter H — Asset Production Recipes \(Basic Version\)/);
  assert.match(content, /### Tutorial 6: Creating a Project Art Bible and Adding Character References/);
  assert.match(content, /### Tutorial 11: Reusing an Existing Recipe for a New Asset/);
  assert.match(content, /2D Skeletal Animation.*Available with limitations/i);
  assert.match(content, /3D Character Animation.*Available with limitations/i);
  assert.match(content, /VFX & Environment Animation.*Planned \/ Not yet implemented/i);
});
