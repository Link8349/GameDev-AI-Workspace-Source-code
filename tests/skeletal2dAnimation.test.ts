import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { TeamCollaborationService } from '../backend/team/teamService';
import {
  DEFAULT_ART_BIBLE_RULES,
  DEFAULT_ART_BIBLE_SECTIONS,
} from '../backend/art/artDirectionCompiler';
import { ArtDirectionService } from '../backend/art/artDirectionService';
import { AnimationStudioService } from '../backend/animation/animationStudioService';
import { AnimationEnforcementError } from '../backend/animation/cloudProviderLayer';
import { renderReferenceSpritePng } from '../backend/animation/pngCodec';
import { GitService } from '../backend/git/gitService';
import { RecoveryService } from '../backend/history/recoveryService';
import type { Project, SkeletalFixtureScenario } from '../shared/types';
import { APP_VERSION_TAG } from '../shared/workspaceCapabilities';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

function initTempGitRepo(rootDir: string): void {
  fs.mkdirSync(path.join(rootDir, 'Assets', 'Art', 'References'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'ProjectSettings'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.24f1\n');
  execFileSync('git', ['init'], { cwd: rootDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'qa@gamedev-ai.local'], { cwd: rootDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'GameDev QA'], { cwd: rootDir, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: rootDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial Unity project'], { cwd: rootDir, stdio: 'ignore' });
}

function createPhase5Harness(options?: { withGit?: boolean }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase5-'));
  const projectDir = path.join(tempDir, 'unity-project');
  const storageDir = path.join(tempDir, 'animation-storage');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(storageDir, { recursive: true });

  if (options?.withGit) {
    initTempGitRepo(projectDir);
  } else {
    fs.mkdirSync(path.join(projectDir, 'Assets', 'Art', 'References'), { recursive: true });
  }

  const now = new Date().toISOString();
  const dbPath = path.join(tempDir, 'workspace.sqlite');
  let db: WorkspaceDatabase | null = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    const project: Project = {
      id: 'proj_skel_p5',
      name: 'Chronicle 2D Skeletal Unity',
      rootPath: projectDir,
      engineType: 'unity',
      engineVersion: '6000.0.24f1',
      gitInitialized: Boolean(options?.withGit),
      gitBranch: options?.withGit ? 'master' : null,
      lastAccessedAt: now,
      createdAt: now,
    };
    db.upsertProject(project);

    const teamService = new TeamCollaborationService(db);
    const teamSnap = teamService.getOrInitWorkspace(project.id);
    const owner = teamSnap.members[0];

    const devSnap = teamService.addMember({
      teamId: teamSnap.team.id,
      actorMemberId: owner.id,
      displayName: 'Elena Rigger',
      email: 'elena@studio.local',
      role: 'developer',
      specialty: '2D Rigging & Skeletal Animation',
      agentName: 'Elena Gemini',
      agentModel: 'gemini-2.5-pro',
    });
    const developer = devSnap.members.find((m) => m.email === 'elena@studio.local')!;

    const revSnap = teamService.addMember({
      teamId: teamSnap.team.id,
      actorMemberId: owner.id,
      displayName: 'Sam Reviewer',
      email: 'sam@studio.local',
      role: 'reviewer',
      specialty: 'QA Review',
      agentName: 'Sam Gemini',
      agentModel: 'gemini-2.5-flash',
    });
    const reviewer = revSnap.members.find((m) => m.email === 'sam@studio.local')!;

    const artService = new ArtDirectionService({ db, teamService });
    const gitService = new GitService();
    const recoveryService = new RecoveryService(db);
    const animService = new AnimationStudioService({
      db,
      storageBaseDir: storageDir,
      gitService,
      recoveryService,
    });

    // 1. Approved Art Bible v1
    const sections = structuredClone(DEFAULT_ART_BIBLE_SECTIONS);
    sections.colorAndLighting.primaryPalette = ['#1E3A5F', '#E6B85C'];
    sections.colorAndLighting.secondaryPalette = ['#334155', '#CBD5E1'];
    sections.colorAndLighting.accentColors = ['#4DE1C1'];
    sections.technicalStandards.pixelsPerUnit = 32;

    artService.saveArtBibleDraft({
      projectId: project.id,
      actorMemberId: owner.id,
      summary: 'Approved 2D Skeletal Art Bible v1',
      sections,
      rules: DEFAULT_ART_BIBLE_RULES,
    });
    artService.approveArtBibleVersion({
      projectId: project.id,
      versionNumber: 1,
      actorMemberId: owner.id,
      actorType: 'human',
      approvalNote: 'Locked Art Bible v1 for 2D skeletal production',
    });

    // 2. Approved Reference PNG
    const refPngBuffer = renderReferenceSpritePng(64, 64, ['#1E3A5F', '#E6B85C', '#4DE1C1']);
    const refRelPath = 'Assets/Art/References/WardenKael_SkeletalRef.png';
    const refAbsPath = path.join(projectDir, refRelPath);
    fs.mkdirSync(path.dirname(refAbsPath), { recursive: true });
    fs.writeFileSync(refAbsPath, refPngBuffer);

    const refWs = artService.createReferenceAsset({
      projectId: project.id,
      actorMemberId: owner.id,
      name: 'Warden Kael Skeletal Reference',
      assetKind: 'character_sheet',
      role: 'character_identity',
      relativePath: refRelPath,
      sourceOrigin: 'project_file',
      mimeType: 'image/png',
      contentBase64OrText: refPngBuffer.toString('base64'),
    });
    const reference = refWs.references[0];
    artService.approveReferenceAsset({
      projectId: project.id,
      referenceId: reference.id,
      actorMemberId: owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    // 3. 2D Skeletal Production Profile + Approved Asset Production Contract
    const artSnap = artService.upsertArtDirectionProfile({
      projectId: project.id,
      actorMemberId: owner.id,
      category: '2d_skeletal',
      name: '2D Skeletal Humanoid Rig',
      referenceIds: [reference.id],
    });
    const profile = artSnap.profiles.find((p) => p.category === '2d_skeletal')!;
    assert.ok(profile, 'Expected created 2D Skeletal production profile');

    const compiled = artService.compileAssetContract({
      projectId: project.id,
      userId: owner.id,
      assetId: 'WardenKael_Walk_Skeletal',
      assetCategory: '2d_skeletal',
      assetType: '2d_skeletal',
      profileId: profile.id,
      referenceIds: [reference.id],
      targetProviderId: 'cloud_2d_image_standard',
      prompt: 'Layered 2D skeletal walk rig for Warden Kael with discrete limbs and armor plates (private secret: sk-secret-1234)',
      targetDirectories: ['Assets/Art/Animations/WardenKaelSkeletal'],
    });
    const approvedContract = artService.approveAssetContract({
      projectId: project.id,
      contractId: compiled.contract.id,
      actorMemberId: owner.id,
      actorType: 'human',
      authorizeUnsupportedAlternative: true,
      alternativeNote: 'Approved for Phase 5 2D Skeletal module',
    }).contract;

    const animProj = animService.createAnimationProject({
      projectId: project.id,
      actorMemberId: owner.id,
      name: 'Hero 2D Skeletal Rigs',
      description: 'Layered 2D humanoid skeletal characters',
      unityTargetDir: 'Assets/Art/Animations/WardenKaelSkeletal',
      defaultProfileId: profile.id,
    });

    const activeDb = db;
    return {
      tempDir,
      projectDir,
      storageDir,
      db: activeDb,
      project,
      owner,
      developer,
      reviewer,
      artService,
      animService,
      profile,
      approvedContract,
      animProj,
      cleanup: () => {
        const cleanupErrors: unknown[] = [];
        if (db) {
          const handle = db;
          db = null;
          try {
            handle.close();
          } catch (err) {
            cleanupErrors.push(err);
          }
        }
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (err) {
          cleanupErrors.push(err);
        }
        if (cleanupErrors.length > 0) {
          throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Harness cleanup failed');
        }
      },
    };
  } catch (setupErr) {
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close();
      } catch {
        // preserve setupErr
      }
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // preserve setupErr
    }
    throw setupErr;
  }
}

test('Phase 5 E2E: 2D Skeletal authoring -> validation -> immutable keyframe revision -> human approval -> Unity com.unity.2d.animation import -> selective rollback -> lineage', async () => {
  const h = createPhase5Harness({ withGit: true });
  try {
    // 1. Stage 2D Skeletal task using local_skeletal_2d_authoring
    const staged = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.developer.id,
      title: 'Warden Kael Skeletal Walk',
      animationType: '2d_skeletal',
      presetName: 'walk',
      contractId: h.approvedContract.id,
      providerId: 'local_skeletal_2d_authoring',
      frameCount: 6,
      fps: 12,
      widthPx: 128,
      heightPx: 128,
      loopEnabled: true,
    });

    assert.equal(staged.task.animationType, '2d_skeletal');
    assert.equal(staged.job.status, 'AWAITING_APPROVAL');
    assert.equal(staged.job.estimatedCostUsd, 0);

    // 2. Agent self-approval is blocked
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: staged.job.id,
          actorMemberId: h.owner.id,
          actorType: 'agent',
          decision: 'approve',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError && err.code === 'AGENT_SELF_APPROVAL_FORBIDDEN'
    );

    // 3. Reviewer cannot approve job
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: staged.job.id,
          actorMemberId: h.reviewer.id,
          actorType: 'human',
          decision: 'approve',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError && err.code === 'ROLE_DENIED'
    );

    // 4. Human Developer approves & executes job
    const executed = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: staged.job.id,
      actorMemberId: h.developer.id,
      actorType: 'human',
      decision: 'approve',
      note: 'Approved local 2D skeletal rig authoring',
    });

    assert.equal(executed.job.status, 'AWAITING_REVIEW');
    assert.ok(executed.version, 'Revision 1 must be created');
    assert.ok(executed.validationRun, 'Automatic skeletal validation must run');

    const rev1 = executed.version!;
    assert.equal(rev1.revisionNumber, 1);
    assert.equal(rev1.isTestFixture, false);

    // Verify structured skeletal rig & clip persisted in SQLite
    const rig1 = h.db.getSkeletal2DRigByVersion(rev1.id);
    const clip1 = h.db.getSkeletal2DClipByVersion(rev1.id);
    assert.ok(rig1, 'Skeletal2DRigRecord must be persisted');
    assert.ok(clip1, 'Skeletal2DClipRecord must be persisted');
    assert.equal(rig1!.visualAssetSource, 'local_structured_authoring');
    assert.ok(rig1!.bones.length >= 6, 'Humanoid rig must contain hierarchical bones');
    assert.ok(rig1!.layers.length >= 6, 'Humanoid rig must contain layered character PNGs');
    assert.ok(rig1!.joints.length >= 1, 'Joint rotation constraints must exist');
    assert.ok(clip1!.keyframes.length >= 6, 'Clip must contain structured keyframes');
    const projectStorageRoot = path.join(h.storageDir, h.project.id);
    for (const layer of rig1!.layers) {
      const absLayerPath = path.join(projectStorageRoot, layer.filePath);
      assert.ok(fs.existsSync(absLayerPath), `Layer PNG must exist on disk: ${absLayerPath}`);
      assert.ok(layer.previewDataUrl?.startsWith('data:image/png;base64,'));
    }

    // Verify validator ran all 6 skeletal checks and kept subjective motion UNVERIFIED
    const val1 = executed.validationRun!;
    assert.equal(val1.canApprove, true);
    assert.equal(val1.requiresHumanReview, true);
    const checkById = (id: string) => val1.results.find((c) => c.criterionId === id);
    assert.equal(checkById('skel_structured_data_present')?.status, 'PASS');
    assert.equal(checkById('skel_rig_topology_acyclic')?.status, 'PASS');
    assert.equal(checkById('skel_layer_bindings_and_png')?.status, 'PASS');
    assert.equal(checkById('skel_keyframe_bone_integrity')?.status, 'PASS');
    assert.equal(checkById('skel_unity_package_metadata')?.status, 'PASS');
    assert.equal(checkById('skel_motion_naturalness_subjective')?.status, 'UNVERIFIED');

    // 5. Edit keyframes & layer Z-order -> creates immutable Revision 2 without altering Revision 1
    const firstKeyframe = clip1!.keyframes[0];
    const firstLayer = rig1!.layers[0];
    const originalRot = firstKeyframe.rotationDeg;
    const originalZ = firstLayer.zOrder;

    const revised = h.animService.createSkeletalClipRevision({
      projectId: h.project.id,
      sourceVersionId: rev1.id,
      actorMemberId: h.developer.id,
      fps: 15,
      loopEnabled: true,
      keyframeUpdates: [
        {
          timeSec: firstKeyframe.timeSec,
          boneId: firstKeyframe.boneId,
          rotationDeg: originalRot + 12,
          x: firstKeyframe.x,
          y: firstKeyframe.y,
          scaleX: 1,
          scaleY: 1,
          easing: 'ease_in_out',
        },
      ],
      layerUpdates: [
        {
          layerId: firstLayer.layerId,
          zOrder: originalZ + 5,
          visible: true,
        },
      ],
      revisionNote: 'Boosted torso swing and foreground layer Z-order',
    });

    assert.equal(revised.version.revisionNumber, 2);
    assert.equal(revised.version.parentVersionId, rev1.id);
    assert.equal(revised.clip.fps, 15);
    assert.equal(revised.validationRun.canApprove, true);

    // Verify Revision 1 rig & clip are strictly immutable
    const rig1After = h.db.getSkeletal2DRigByVersion(rev1.id)!;
    const clip1After = h.db.getSkeletal2DClipByVersion(rev1.id)!;
    assert.equal(clip1After.keyframes[0].rotationDeg, originalRot);
    assert.equal(rig1After.layers[0].zOrder, originalZ);
    assert.notEqual(revised.clip.id, clip1After.id);
    assert.notEqual(revised.rig.id, rig1After.id);
    assert.notEqual(revised.version.metadataSha256, rev1.metadataSha256);

    // 6. Human review & approve Revision 2
    const approvedRev2 = h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: revised.version.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
      note: 'Motion naturalness and limb hierarchy verified by human animator',
    });
    assert.equal(approvedRev2.reviewStatus, 'approved');

    // 7. Plan Unity 2D Skeletal Import — verify requiredUnityPackages = ['com.unity.2d.animation']
    const plannedImport = h.animService.planUnityImport({
      projectId: h.project.id,
      assetVersionId: approvedRev2.id,
      actorMemberId: h.owner.id,
      destinationDir: 'Assets/Art/Animations/WardenKaelSkeletal',
      pixelsPerUnit: 32,
      filterMode: 'Point',
      fps: 15,
      loopTime: true,
    });

    assert.equal(plannedImport.approvalStatus, 'awaiting_approval');
    assert.deepEqual(plannedImport.unityImportConfig.requiredUnityPackages, ['com.unity.2d.animation']);
    const plannedPaths = plannedImport.proposedFiles.map((f) => f.relativePath);
    assert.ok(plannedPaths.some((p) => p.endsWith('_SkeletalRig.json')));
    assert.ok(plannedPaths.some((p) => p.endsWith('_SkeletalClip.json')));
    assert.ok(plannedPaths.some((p) => p.endsWith('_SkeletalClip.anim')));
    assert.ok(plannedPaths.some((p) => p.endsWith('_Unity2DSkeletalSetup.json')));
    assert.ok(plannedPaths.some((p) => p.endsWith('_preview_spritesheet.png')));
    assert.ok(plannedPaths.some((p) => p.includes('/layers/') && p.endsWith('.png')));
    assert.ok(plannedPaths.some((p) => p.includes('/layers/') && p.endsWith('.png.meta')));
    // Never fabricate Spine or Live2D files
    assert.ok(!plannedPaths.some((p) => /spine|live2d|\.skel|\.moc3/i.test(p)));

    // 8. Approve & Execute Unity Skeletal Import
    const executedImport = await h.animService.approveAndExecuteUnityImport({
      projectId: h.project.id,
      importId: plannedImport.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
      allowOverwrite: false,
    });

    assert.equal(executedImport.approvalStatus, 'imported');
    assert.equal(executedImport.postImportValidation?.passed, true);
    assert.equal(executedImport.postImportValidation?.checks.length, 4);
    assert.ok(executedImport.postImportValidation?.checks.every((c) => c.passed));

    // Verify actual Unity files on disk
    const animRelPath = plannedPaths.find((p) => p.endsWith('_SkeletalClip.anim'))!;
    const animYaml = fs.readFileSync(path.join(h.projectDir, animRelPath), 'utf8');
    assert.match(animYaml, /AnimationClip:/);
    assert.match(animYaml, /m_EulerCurves:/);
    assert.match(animYaml, /m_PositionCurves:/);
    assert.match(animYaml, /path: root\/pelvis/);

    const setupRelPath = plannedPaths.find((p) => p.endsWith('_Unity2DSkeletalSetup.json'))!;
    const setupJson = JSON.parse(fs.readFileSync(path.join(h.projectDir, setupRelPath), 'utf8')) as {
      requiredUnityPackages: string[];
      thirdPartyPackageClaims: string;
    };
    assert.deepEqual(setupJson.requiredUnityPackages, ['com.unity.2d.animation']);
    assert.match(setupJson.thirdPartyPackageClaims, /None.*NOT fabricated/i);

    // 9. Selective Rollback preserves external human edits while deleting untouched imported files
    const setupAbsPath = path.join(h.projectDir, setupRelPath);
    fs.appendFileSync(setupAbsPath, '\n// Human studio note preserved across rollback\n');

    const rolledBack = await h.animService.rollbackUnityImport({
      projectId: h.project.id,
      importId: executedImport.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    assert.equal(rolledBack.record.approvalStatus, 'rolled_back');
    assert.ok(rolledBack.preservedExternalEdits.includes(setupRelPath));
    assert.ok(fs.existsSync(setupAbsPath), 'Externally edited setup file must be preserved');
    assert.ok(!fs.existsSync(path.join(h.projectDir, animRelPath)), 'Untouched imported .anim must be removed');

    // 10. Asset Lineage Manifest contains skeletalData and zero private prompt/key leakage
    const manifest2 = h.animService.getAssetLineageManifest(h.project.id, approvedRev2.id);
    assert.ok(manifest2.skeletalData, 'Lineage manifest must include skeletalData');
    assert.equal(manifest2.skeletalData!.rigId, revised.rig.id);
    assert.equal(manifest2.skeletalData!.clipId, revised.clip.id);
    assert.equal(manifest2.skeletalData!.targetUnityPackage, 'com.unity.2d.animation');
    assert.equal(manifest2.revisionHistorySummary.length, 2);
    const serialized = JSON.stringify(manifest2);
    assert.ok(!serialized.includes('sk-secret-1234'), 'Private prompt secret must never leak into lineage manifest');

    const manifest1 = h.animService.getAssetLineageManifest(h.project.id, rev1.id);
    assert.equal(manifest1.skeletalData!.rigId, rig1!.id);
    assert.equal(manifest1.skeletalData!.clipId, clip1!.id);
  } finally {
    h.cleanup();
  }
});

test('Phase 5 Truthfulness: Raster-only cloud provider (gemini_cloud_image) is blocked from producing 2d_skeletal data', () => {
  const h = createPhase5Harness();
  try {
    const ws = h.animService.getWorkspace(h.project.id);
    const gemini = ws.providers.find((p) => p.providerId === 'gemini_cloud_image')!;
    const localSkel = ws.providers.find((p) => p.providerId === 'local_skeletal_2d_authoring')!;
    const fixture = ws.providers.find((p) => p.providerId === 'local_test_fixture_2d')!;

    assert.equal(gemini.supportsStructuredSkeletalRig, false);
    assert.ok(gemini.skeletalDataDisclosure && gemini.skeletalDataDisclosure.length > 20);
    assert.equal(localSkel.supportsStructuredSkeletalRig, true);
    assert.equal(localSkel.isTestFixture, false);
    assert.equal(localSkel.availability, 'LIMITED');
    assert.equal(fixture.supportsStructuredSkeletalRig, true);
    assert.equal(fixture.isTestFixture, true);

    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProj.id,
          actorMemberId: h.owner.id,
          title: 'Invalid Raster Cloud Skeletal Attempt',
          animationType: '2d_skeletal',
          contractId: h.approvedContract.id,
          providerId: 'gemini_cloud_image',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.httpStatus === 400 &&
        /structured skeletal/i.test(err.message)
    );
  } finally {
    h.cleanup();
  }
});

test('Phase 5 Skeletal Validator: bone_cycle_defect, orphan_bone_defect, and corrupted_layer_defect fail validation and block approval', async () => {
  const h = createPhase5Harness();
  try {
    const scenarios: Array<{
      scenario: SkeletalFixtureScenario;
      expectedFailedCriterion: string;
    }> = [
      { scenario: 'bone_cycle_defect', expectedFailedCriterion: 'skel_rig_topology_acyclic' },
      { scenario: 'orphan_bone_defect', expectedFailedCriterion: 'skel_rig_topology_acyclic' },
      { scenario: 'corrupted_layer_defect', expectedFailedCriterion: 'skel_layer_bindings_and_png' },
    ];

    for (const { scenario, expectedFailedCriterion } of scenarios) {
      const staged = h.animService.createAnimationTaskAndJob({
        projectId: h.project.id,
        animationProjectId: h.animProj.id,
        actorMemberId: h.owner.id,
        title: `Skeletal Defect Test — ${scenario}`,
        animationType: '2d_skeletal',
        contractId: h.approvedContract.id,
        providerId: 'local_test_fixture_2d',
        skeletalFixtureScenario: scenario,
      });

      const executed = await h.animService.approveAndExecuteJob({
        projectId: h.project.id,
        jobId: staged.job.id,
        actorMemberId: h.owner.id,
        actorType: 'human',
        decision: 'approve',
      });

      assert.ok(executed.version, `Version should exist for ${scenario}`);
      assert.ok(executed.validationRun, `Validation should exist for ${scenario}`);
      assert.equal(executed.version!.isTestFixture, true);
      assert.equal(executed.validationRun!.canApprove, false, `${scenario} must block approval`);
      const failedCheck = executed.validationRun!.results.find(
        (c) => c.criterionId === expectedFailedCriterion
      );
      assert.equal(failedCheck?.status, 'FAIL', `${expectedFailedCriterion} must FAIL for ${scenario}`);

      // Backend hard-blocks human approval when validation has critical failure
      assert.throws(
        () =>
          h.animService.reviewAnimationVersion({
            projectId: h.project.id,
            assetVersionId: executed.version!.id,
            actorMemberId: h.owner.id,
            actorType: 'human',
            decision: 'approved',
            note: 'Attempting to bypass blocked skeletal validation',
          }),
        (err: unknown) =>
          err instanceof AnimationEnforcementError && err.code === 'VALIDATION_REQUIRED_OR_BLOCKED'
      );
    }
  } finally {
    h.cleanup();
  }
});

test('Phase 5 Migration 009: upgrades a Phase 4 (001–008) SQLite DB without data loss and activates skeletal tables', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig009-'));
  let rawDb: DatabaseSync | null = null;
  let upgraded: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    const dbPath = path.join(tempDir, 'legacy-phase4.sqlite');
    rawDb = new DatabaseSync(dbPath);
    rawDb.exec('PRAGMA foreign_keys = ON;');
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const legacyFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f < '009_')
      .sort();
    assert.ok(legacyFiles.includes('008_animation_studio_and_lineage.sql'));

    for (const file of legacyFiles) {
      rawDb.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      rawDb
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(file, '2026-01-01T00:00:00.000Z');
    }

    // Seed existing Phase 4 project & animation budget row
    rawDb
      .prepare(
        `INSERT INTO projects (id, name, root_path, engine_type, engine_version, git_initialized, git_branch, last_accessed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'proj_legacy_p4',
        'Legacy Phase 4 Project',
        tempDir,
        'unity',
        '6000.0.24f1',
        0,
        null,
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z'
      );
    rawDb
      .prepare(
        `INSERT INTO animation_cost_budgets (project_id, per_job_limit_usd, project_budget_limit_usd, user_quota_limit_usd, warning_threshold_pct, total_estimated_usd, total_actual_usd, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('proj_legacy_p4', 2.0, 25.0, null, 80, 1.25, 1.25, 'owner', '2026-01-01T00:00:00.000Z');
    const rawHandle = rawDb;
    rawDb = null;
    rawHandle.close();

    // Re-open via WorkspaceDatabase -> applies 009_skeletal_2d_animation.sql
    upgraded = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    const proj = upgraded.getProject('proj_legacy_p4');
    assert.ok(proj);
    assert.equal(proj!.name, 'Legacy Phase 4 Project');
    const budget = upgraded.getOrCreateAnimationCostBudget('proj_legacy_p4');
    assert.equal(budget.totalActualUsd, 1.25);
    assert.deepEqual(upgraded.listSkeletal2DRigs('proj_legacy_p4'), []);
    assert.deepEqual(upgraded.listSkeletal2DClips('proj_legacy_p4'), []);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const closeFn of [
      () => {
        if (upgraded) {
          const handle = upgraded;
          upgraded = null;
          handle.close();
        }
      },
      () => {
        if (rawDb) {
          const handle = rawDb;
          rawDb = null;
          handle.close();
        }
      },
    ]) {
      try {
        closeFn();
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (err) {
      cleanupErrors.push(err);
    }
    if (cleanupErrors.length > 0) {
      if (testError) {
        throw new AggregateError(
          [testError, ...cleanupErrors],
          `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`,
        );
      }
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed');
    }
  }
});

test(`Phase 5 Availability & User Guide ${APP_VERSION_TAG}: 2D Skeletal & 3D Character active, VFX remains 501 Planned`, () => {
  const h = createPhase5Harness();
  try {
    const ws = h.animService.getWorkspace(h.project.id);
    const statusOf = (t: string) => ws.moduleAvailability.find((m) => m.animationType === t)?.status;
    assert.equal(statusOf('2d_frame_by_frame'), 'Available with limitations');
    assert.equal(statusOf('2d_skeletal'), 'Available with limitations');
    assert.equal(statusOf('3d_character'), 'Available with limitations');
    assert.equal(statusOf('vfx_environment'), 'Planned / Not yet implemented');

    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProj.id,
          actorMemberId: h.owner.id,
          title: 'Still Planned vfx_environment',
          animationType: 'vfx_environment',
          contractId: h.approvedContract.id,
          providerId: 'local_skeletal_2d_authoring',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'ANIMATION_TYPE_NOT_IMPLEMENTED' &&
        err.httpStatus === 501
    );

    const guide = fs.readFileSync(path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md'), 'utf8');
    assert.ok(guide.includes(APP_VERSION_TAG), `Expected docs/USER_GUIDE.md to include ${APP_VERSION_TAG}`);
    assert.match(guide, /com\.unity\.2d\.animation/);
    assert.match(guide, /local_skeletal_2d_authoring/);
    assert.match(guide, /skel_motion_naturalness_subjective/);
    assert.match(guide, /3D Character Animation.*Available with limitations/i);
    assert.match(guide, /VFX & Environment Animation.*Planned \/ Not yet implemented/i);
  } finally {
    h.cleanup();
  }
});
