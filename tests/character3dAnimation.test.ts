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
import type { Character3DFixtureScenario, Project } from '../shared/types';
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
  execFileSync('git', ['commit', '-m', 'Initial Unity 3D project'], { cwd: rootDir, stdio: 'ignore' });
}

function createPhase6Harness(options?: { withGit?: boolean }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase6-'));
  const projectDir = path.join(tempDir, 'unity-3d-project');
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
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  const project: Project = {
    id: 'proj_char3d_p6',
    name: 'Chronicle 3D Character Unity',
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
    displayName: 'Marcus 3D Animator',
    email: 'marcus@studio.local',
    role: 'developer',
    specialty: '3D Character Rigging & Motion',
    agentName: 'Marcus Gemini',
    agentModel: 'gemini-2.5-pro',
  });
  const developer = devSnap.members.find((m) => m.email === 'marcus@studio.local')!;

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
  sections.technicalStandards.pixelsPerUnit = 64;

  artService.saveArtBibleDraft({
    projectId: project.id,
    actorMemberId: owner.id,
    summary: 'Approved 3D Character Art Bible v1',
    sections,
    rules: DEFAULT_ART_BIBLE_RULES,
  });
  artService.approveArtBibleVersion({
    projectId: project.id,
    versionNumber: 1,
    actorMemberId: owner.id,
    actorType: 'human',
    approvalNote: 'Locked Art Bible v1 for 3D character motion production',
  });

  // 2. Approved Reference PNG
  const refPngBuffer = renderReferenceSpritePng(64, 64, ['#1E3A5F', '#E6B85C', '#4DE1C1']);
  const refRelPath = 'Assets/Art/References/WardenKael_3DRef.png';
  const refAbsPath = path.join(projectDir, refRelPath);
  fs.mkdirSync(path.dirname(refAbsPath), { recursive: true });
  fs.writeFileSync(refAbsPath, refPngBuffer);

  const refWs = artService.createReferenceAsset({
    projectId: project.id,
    actorMemberId: owner.id,
    name: 'Warden Kael 3D Motion Reference',
    assetKind: 'character_turnaround',
    role: 'character_identity',
    relativePath: refRelPath,
    sourceOrigin: 'project_file',
    mimeType: 'image/png',
    contentBase64OrText: refPngBuffer.toString('base64'),
  });
  const refAsset = refWs.references[0];
  artService.approveReferenceAsset({
    projectId: project.id,
    referenceId: refAsset.id,
    actorMemberId: owner.id,
    actorType: 'human',
    decision: 'approved',
  });

  // 3. Persistent Character Identity
  const charWs = artService.upsertCharacterProfile({
    projectId: project.id,
    actorMemberId: owner.id,
    name: 'Warden Kael 3D',
    description: 'Armored humanoid warden for 3D locomotion',
    proportions: '1.80m heroic humanoid, balanced bipedal stance',
    clothingEquipment: 'Navy brigandine, gold trim, cloak',
    distinctiveFeatures: 'Cyan visor crest and asymmetrical pauldron',
    colorPalette: ['#1E3A5F', '#E6B85C', '#4DE1C1'],
    referenceIds: [refAsset.id],
    frontRefId: refAsset.id,
  });
  const character = charWs.characters[0];

  // 4. 3D Animation Production Profile
  const profWs = artService.upsertArtDirectionProfile({
    projectId: project.id,
    actorMemberId: owner.id,
    category: '3d_animation',
    name: '3D Character Humanoid/Generic Standard',
    referenceIds: [refAsset.id],
  });
  const profile3d = profWs.profiles.find((p) => p.category === '3d_animation')!;
  assert.ok(profile3d, 'Expected created 3D Animation production profile');

  // 5. Compiled & Approved Asset Production Contract
  const compiled = artService.compileAssetContract({
    projectId: project.id,
    userId: owner.id,
    assetId: 'asset_kael_walk_3d',
    assetCategory: '3d_animation',
    assetType: '3d_character',
    profileId: profile3d.id,
    characterId: character.id,
    referenceIds: [refAsset.id],
    targetProviderId: 'cloud_2d_image_standard',
    prompt: 'Warden Kael steady armored patrol walk cycle with forward root motion (privatePrompt: sk-secret-9999)',
    targetDirectories: ['Assets/Art/Animations/3D'],
  });
  const contract = artService.approveAssetContract({
    projectId: project.id,
    contractId: compiled.contract.id,
    actorMemberId: owner.id,
    actorType: 'human',
    authorizeUnsupportedAlternative: true,
    alternativeNote: 'Approved for Phase 6 3D Character Motion module',
  }).contract;

  // 6. Animation Project
  const animProject = animService.createAnimationProject({
    projectId: project.id,
    actorMemberId: owner.id,
    name: 'Warden 3D Locomotion Pack',
    description: 'Phase 6 3D Humanoid and Generic motion authoring',
    unityTargetDir: 'Assets/Art/Animations/3D',
    defaultProfileId: profile3d.id,
  });

  return {
    tempDir,
    projectDir,
    storageDir,
    dbPath,
    db,
    project,
    owner,
    developer,
    reviewer,
    artService,
    animService,
    character,
    profile3d,
    contract,
    animProject,
    cleanup: () => {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('Phase 6 E2E (Humanoid): Author 3D motion -> Enforce approvals -> Validate 7 char3d_* checks -> Revise -> Retarget -> Unity 3D Export -> Selective Rollback -> Lineage Manifest', async () => {
  const h = createPhase6Harness({ withGit: true });
  try {
    // 1. Stage 3D Character Humanoid task
    const staged = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProject.id,
      actorMemberId: h.developer.id,
      title: 'Kael 3D Patrol Walk (Humanoid)',
      animationType: '3d_character',
      presetName: 'walk',
      contractId: h.contract.id,
      providerId: 'local_motion_3d_authoring',
      frameCount: 8,
      fps: 24,
      widthPx: 64,
      heightPx: 64,
      loopEnabled: true,
      rigType3d: 'humanoid',
      rootMotionMode3d: 'apply_root_motion',
      durationSec3d: 1.5,
      idempotencyKey: 'phase6-kael-walk-humanoid-1',
    });

    assert.equal(staged.task.animationType, '3d_character');
    assert.equal(staged.job.status, 'AWAITING_APPROVAL');
    assert.equal(staged.job.isTestFixture, false);

    // 2. Approval & RBAC enforcement: agent self-approval blocked; reviewer role blocked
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

    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: staged.job.id,
          actorMemberId: h.reviewer.id,
          actorType: 'human',
          decision: 'approve',
        }),
      (err: unknown) => err instanceof AnimationEnforcementError && err.code === 'ROLE_DENIED'
    );

    // 3. Human owner approves & executes 3D motion authoring
    const executed = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: staged.job.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
      note: 'Approved Humanoid 3D patrol walk authoring',
    });

    assert.ok(executed.version);
    assert.ok(executed.validationRun);
    assert.equal(executed.version!.revisionNumber, 1);
    assert.equal(executed.version!.isTestFixture, false);
    assert.equal(executed.job.status, 'AWAITING_REVIEW');

    // Verify structured 3D skeleton + motion clip persisted in SQLite
    const skel1 = h.db.getCharacter3DSkeletonByVersion(executed.version!.id);
    const clip1 = h.db.getCharacter3DMotionClipByVersion(executed.version!.id);
    assert.ok(skel1);
    assert.ok(clip1);
    assert.equal(skel1!.dataClassification, 'structured_3d_skeleton');
    assert.equal(skel1!.rigType, 'humanoid');
    assert.equal(skel1!.coordinateSpace, 'unity_3d_left_handed_y_up_meters');
    assert.equal(skel1!.exportFormat, 'unity_anim_yaml_and_rig_json');
    assert.equal(skel1!.nativeFbxFabricated, false);
    assert.ok(skel1!.bones.length >= 15);
    assert.equal(skel1!.skeletonMetadata.unityAvatarAnimationType, 3);
    assert.equal(clip1!.rootMotionMode, 'apply_root_motion');
    assert.equal(clip1!.retargetingReport.compatible, true);
    assert.equal(clip1!.retargetingReport.missingRequiredHumanoidSlots.length, 0);
    assert.ok(clip1!.keyframes.length > 0);

    // Verify all 7 char3d_* checks and NOT_APPLICABLE for 2D sprite checks
    const checkById = (run: NonNullable<typeof executed.validationRun>, id: string) =>
      run.results.find((c) => c.criterionId === id);

    assert.equal(checkById(executed.validationRun!, 'char3d_structured_data_present')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_skeleton_topology_acyclic')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_unity_rig_and_humanoid_mapping')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_retargeting_compatibility')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_root_motion_consistency')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_export_format_truthfulness')?.status, 'PASS');
    assert.equal(checkById(executed.validationRun!, 'char3d_motion_naturalness_subjective')?.status, 'UNVERIFIED');
    assert.equal(checkById(executed.validationRun!, 'anim_frame_alignment_ground')?.status, 'NOT_APPLICABLE');
    assert.equal(checkById(executed.validationRun!, 'anim_scale_consistency')?.status, 'NOT_APPLICABLE');
    assert.equal(executed.validationRun!.canApprove, true);
    assert.equal(executed.validationRun!.requiresHumanReview, true);

    // 4. Create immutable Revision 2 with edited 3D keyframes, FPS, and rootMotionMode
    const revised = h.animService.createCharacter3DClipRevision({
      projectId: h.project.id,
      sourceVersionId: executed.version!.id,
      actorMemberId: h.developer.id,
      fps: 30,
      loopEnabled: true,
      rootMotionMode: 'bake_into_pose',
      keyframeUpdates: [
        { timeSec: 0, boneId: 'left_upper_arm', rotX: 22, rotY: 4, rotZ: -12 },
        { timeSec: 0, boneId: 'right_upper_arm', rotX: -22, rotY: -4, rotZ: 12 },
      ],
      revisionNote: 'Baked root motion into pose and widened arm swing at 30 FPS',
    });

    assert.equal(revised.version.revisionNumber, 2);
    assert.equal(revised.version.parentVersionId, executed.version!.id);
    assert.equal(revised.clip.fps, 30);
    assert.equal(revised.clip.rootMotionMode, 'bake_into_pose');
    assert.equal(revised.validationRun.canApprove, true);

    // Confirm Revision 1 remained completely immutable
    const skel1After = h.db.getCharacter3DSkeletonByVersion(executed.version!.id);
    const clip1After = h.db.getCharacter3DMotionClipByVersion(executed.version!.id);
    assert.equal(clip1After?.fps, 24);
    assert.equal(clip1After?.rootMotionMode, 'apply_root_motion');
    assert.equal(skel1After?.skeletonVersion, 1);

    // 5. Explicit Retargeting into Revision 3 (Humanoid -> Humanoid with explicit bone map report)
    const retargeted = h.animService.retargetCharacter3DClip({
      projectId: h.project.id,
      sourceVersionId: revised.version.id,
      actorMemberId: h.developer.id,
      targetRigType: 'humanoid',
      revisionNote: 'Explicit Humanoid Avatar retargeting verification pass',
    });

    assert.equal(retargeted.version.revisionNumber, 3);
    assert.equal(retargeted.version.parentVersionId, revised.version.id);
    assert.equal(retargeted.skeleton.rigType, 'humanoid');
    assert.equal(retargeted.skeleton.nativeFbxFabricated, false);
    assert.equal(retargeted.retargetingReport.compatible, true);
    assert.equal(retargeted.clip.retargetingReport.compatible, true);
    assert.ok(retargeted.clip.retargetingReport.mappedBones.length >= 10);
    assert.equal(retargeted.clip.retargetingReport.missingRequiredHumanoidSlots.length, 0);
    assert.equal(retargeted.validationRun.canApprove, true);

    // 6. Human review & approve Revision 3
    const approvedV3 = h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: retargeted.version.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
      note: 'Humanoid 3D motion verified in interactive 3D viewport',
    });
    assert.equal(approvedV3.reviewStatus, 'approved');

    // 7. Plan & Execute Unity 3D Export
    const importPlan = h.animService.planUnityImport({
      projectId: h.project.id,
      assetVersionId: retargeted.version.id,
      actorMemberId: h.developer.id,
      destinationDir: 'Assets/Art/Animations/3D/KaelWalk',
      fps: 30,
      loopTime: true,
    });

    assert.equal(importPlan.approvalStatus, 'awaiting_approval');
    assert.equal(importPlan.unityImportConfig.rigType3d, 'humanoid');
    assert.equal(importPlan.unityImportConfig.rootMotionMode3d, 'bake_into_pose');
    assert.equal(importPlan.unityImportConfig.exportFormat3d, 'unity_anim_yaml_and_rig_json');
    assert.ok(
      importPlan.proposedFiles.every((f) => !f.relativePath.toLowerCase().endsWith('.fbx')),
      'No .fbx files may ever be planned or fabricated'
    );

    const executedImport = await h.animService.approveAndExecuteUnityImport({
      projectId: h.project.id,
      importId: importPlan.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });

    assert.equal(executedImport.approvalStatus, 'imported');
    assert.ok(executedImport.postImportValidation);
    assert.equal(executedImport.postImportValidation!.passed, true);
    assert.equal(executedImport.postImportValidation!.checks.length, 4);
    assert.ok(executedImport.postImportValidation!.checks.every((c) => c.passed));

    const destAbs = path.join(h.projectDir, 'Assets/Art/Animations/3D/KaelWalk');
    const exportedFiles = fs.readdirSync(destAbs);
    assert.ok(exportedFiles.some((f) => f.endsWith('_Skeleton3D.json')));
    assert.ok(exportedFiles.some((f) => f.endsWith('_MotionClip3D.json')));
    assert.ok(exportedFiles.some((f) => f.endsWith('_Motion3D.anim')));
    assert.ok(exportedFiles.some((f) => f.endsWith('_Unity3DAvatarSetup.json')));
    assert.ok(
      exportedFiles.every((f) => !f.toLowerCase().endsWith('.fbx')),
      'Zero .fbx files may be written to disk'
    );

    const animFileName = exportedFiles.find((f) => f.endsWith('_Motion3D.anim'))!;
    const animYaml = fs.readFileSync(path.join(destAbs, animFileName), 'utf8');
    assert.match(animYaml, /AnimationClip:/);
    assert.match(animYaml, /m_EulerCurves:/);
    assert.match(animYaml, /rigType=humanoid/);
    assert.match(animYaml, /rootMotionMode=bake_into_pose/);
    assert.match(animYaml, /nativeFbxFabricated=false/);

    const avatarFileName = exportedFiles.find((f) => f.endsWith('_Unity3DAvatarSetup.json'))!;
    const avatarSetup = JSON.parse(fs.readFileSync(path.join(destAbs, avatarFileName), 'utf8')) as {
      animationType: number;
      rigType: string;
      nativeFbxFabricated: boolean;
      humanDescription: Array<{ boneName: string; humanName: string }>;
    };
    assert.equal(avatarSetup.animationType, 3);
    assert.equal(avatarSetup.rigType, 'humanoid');
    assert.equal(avatarSetup.nativeFbxFabricated, false);
    assert.ok(avatarSetup.humanDescription.length >= 15);

    // 8. Selective Rollback: simulate external human edit to AvatarSetup JSON; untouched .anim must be removed while human edit is preserved
    const avatarAbs = path.join(destAbs, avatarFileName);
    const animAbs = path.join(destAbs, animFileName);
    fs.appendFileSync(avatarAbs, '\n// manual studio override note\n', 'utf8');

    const rollbackResult = await h.animService.rollbackUnityImport({
      projectId: h.project.id,
      importId: executedImport.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    assert.equal(rollbackResult.record.approvalStatus, 'rolled_back');
    assert.ok(
      rollbackResult.preservedExternalEdits.some((p) => p.endsWith('_Unity3DAvatarSetup.json')),
      'Externally modified Avatar setup JSON must be preserved on rollback'
    );
    assert.ok(fs.existsSync(avatarAbs));
    assert.ok(
      rollbackResult.deletedFiles.some((p) => p.endsWith('_Motion3D.anim')),
      'Untouched exported _Motion3D.anim must be rolled back'
    );
    assert.equal(fs.existsSync(animAbs), false);

    // 9. Complete Asset Lineage Manifest (v1.2.0-phase6)
    const manifest = h.animService.getAssetLineageManifest(h.project.id, retargeted.version.id);
    assert.equal(manifest.manifestVersion, '1.2.0-phase6');
    assert.equal(manifest.asset.assetVersionId, retargeted.version.id);
    assert.equal(manifest.asset.parentVersionId, revised.version.id);
    assert.ok(manifest.motion3dData);
    assert.equal(manifest.motion3dData!.rigType, 'humanoid');
    assert.equal(manifest.motion3dData!.nativeFbxFabricated, false);
    assert.equal(manifest.motion3dData!.retargetingCompatible, true);
    assert.equal(manifest.motion3dData!.retargetingTargetRigType, 'humanoid');
    assert.ok(manifest.motion3dData!.boneCount >= 15);
    assert.equal(manifest.unityImports.length, 1);

    const manifestJson = JSON.stringify(manifest);
    assert.ok(!manifestJson.includes('GEMINI_API_KEY'));
    assert.ok(!manifestJson.includes('sk-secret-9999'));
    assert.ok(!manifestJson.includes('personalAgentMemory'));
  } finally {
    h.cleanup();
  }
});

test('Phase 6 Generic Rig & Capability Truthfulness: Generic quadruped uses Unity animationType=2; cloud image & ref-video-to-motion rejected truthfully', async () => {
  const h = createPhase6Harness();
  try {
    // 1. Generic quadruped rig workflow
    const stagedGeneric = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProject.id,
      actorMemberId: h.developer.id,
      title: 'Dire Wolf Patrol Trot (Generic)',
      animationType: '3d_character',
      presetName: 'run',
      contractId: h.contract.id,
      providerId: 'local_motion_3d_authoring',
      frameCount: 8,
      fps: 24,
      loopEnabled: true,
      rigType3d: 'generic',
      rootMotionMode3d: 'in_place',
      durationSec3d: 1.2,
    });

    const execGeneric = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: stagedGeneric.job.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });

    const skel = h.db.getCharacter3DSkeletonByVersion(execGeneric.version!.id)!;
    const clip = h.db.getCharacter3DMotionClipByVersion(execGeneric.version!.id)!;
    assert.equal(skel.rigType, 'generic');
    assert.equal(skel.skeletonMetadata.unityAvatarAnimationType, 2);
    assert.equal(skel.nativeFbxFabricated, false);
    assert.equal(clip.rootMotionMode, 'in_place');
    assert.equal(execGeneric.validationRun!.canApprove, true);
    assert.equal(
      execGeneric.validationRun!.results.find((c) => c.criterionId === 'char3d_motion_naturalness_subjective')?.status,
      'UNVERIFIED'
    );

    h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: execGeneric.version!.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    const genericImportPlan = h.animService.planUnityImport({
      projectId: h.project.id,
      assetVersionId: execGeneric.version!.id,
      actorMemberId: h.developer.id,
      destinationDir: 'Assets/Art/Animations/3D/DireWolf',
    });
    assert.equal(genericImportPlan.unityImportConfig.rigType3d, 'generic');
    assert.equal(genericImportPlan.unityImportConfig.rootMotionMode3d, 'in_place');
    assert.equal(genericImportPlan.unityImportConfig.exportFormat3d, 'unity_anim_yaml_and_rig_json');

    // 2. Capability truthfulness: gemini_cloud_image must be rejected for 3d_character
    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProject.id,
          actorMemberId: h.developer.id,
          title: 'Invalid Cloud Image as 3D Motion',
          animationType: '3d_character',
          presetName: 'walk',
          contractId: h.contract.id,
          providerId: 'gemini_cloud_image',
          rigType3d: 'humanoid',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'CAPABILITY_UNSUPPORTED' &&
        err.httpStatus === 400
    );

    // 3. Capability truthfulness: reference-video-to-motion must be rejected when unsupported
    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProject.id,
          actorMemberId: h.developer.id,
          title: 'Unsupported Reference Video to Motion',
          animationType: '3d_character',
          presetName: 'walk',
          contractId: h.contract.id,
          providerId: 'local_motion_3d_authoring',
          rigType3d: 'humanoid',
          requestReferenceVideoToMotion: true,
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'CAPABILITY_UNSUPPORTED' &&
        err.httpStatus === 400
    );

    // 4. Planned cloud 3D motion provider must honestly report BLOCKED_BY_MISSING_CREDENTIALS
    const ws = h.animService.getWorkspace(h.project.id);
    const plannedCloud = ws.providers.find((p) => p.providerId === 'planned_3d_motion_cloud');
    assert.ok(plannedCloud);
    assert.equal(plannedCloud!.availability, 'BLOCKED_BY_MISSING_CREDENTIALS');
    assert.equal(plannedCloud!.supportsNativeFbxExport, false);
    assert.equal(plannedCloud!.supportsReferenceVideoToMotion, false);

    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProject.id,
          actorMemberId: h.developer.id,
          title: 'Blocked Cloud 3D Provider Attempt',
          animationType: '3d_character',
          presetName: 'walk',
          contractId: h.contract.id,
          providerId: 'planned_3d_motion_cloud',
          rigType3d: 'humanoid',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'PROVIDER_NOT_FOUND' &&
        err.httpStatus === 400
    );
  } finally {
    h.cleanup();
  }
});

test('Phase 6 Controlled 3D Defect Dataset (local_test_fixture_3d): all 4 defects FAIL their target criterion and hard-block approval', async () => {
  const h = createPhase6Harness();
  try {
    const scenarios: Array<{ scenario: Character3DFixtureScenario; expectedFailCriterion: string }> = [
      { scenario: 'bone_cycle_defect', expectedFailCriterion: 'char3d_skeleton_topology_acyclic' },
      { scenario: 'missing_humanoid_bones_defect', expectedFailCriterion: 'char3d_unity_rig_and_humanoid_mapping' },
      { scenario: 'retargeting_mismatch_defect', expectedFailCriterion: 'char3d_retargeting_compatibility' },
      { scenario: 'root_motion_drift_defect', expectedFailCriterion: 'char3d_root_motion_consistency' },
    ];

    for (const entry of scenarios) {
      const staged = h.animService.createAnimationTaskAndJob({
        projectId: h.project.id,
        animationProjectId: h.animProject.id,
        actorMemberId: h.developer.id,
        title: `Controlled 3D Defect — ${entry.scenario}`,
        animationType: '3d_character',
        presetName: 'walk',
        contractId: h.contract.id,
        providerId: 'local_test_fixture_3d',
        rigType3d: 'humanoid',
        rootMotionMode3d: 'in_place',
        character3dFixtureScenario: entry.scenario,
      });

      const executed = await h.animService.approveAndExecuteJob({
        projectId: h.project.id,
        jobId: staged.job.id,
        actorMemberId: h.owner.id,
        actorType: 'human',
        decision: 'approve',
      });

      assert.ok(executed.version);
      assert.ok(executed.validationRun);
      assert.equal(executed.version!.isTestFixture, true);
      assert.equal(executed.validationRun!.canApprove, false);
      assert.equal(executed.job.status, 'BLOCKED');

      const targetCheck = executed.validationRun!.results.find(
        (c) => c.criterionId === entry.expectedFailCriterion
      );
      assert.ok(targetCheck, `Missing expected check ${entry.expectedFailCriterion}`);
      assert.equal(
        targetCheck!.status,
        'FAIL',
        `Expected ${entry.expectedFailCriterion} to FAIL for ${entry.scenario}, got ${targetCheck!.status}`
      );

      const subjectiveCheck = executed.validationRun!.results.find(
        (c) => c.criterionId === 'char3d_motion_naturalness_subjective'
      );
      assert.equal(subjectiveCheck?.status, 'UNVERIFIED');

      // Backend hard-blocks human approval on failed validation
      assert.throws(
        () =>
          h.animService.reviewAnimationVersion({
            projectId: h.project.id,
            assetVersionId: executed.version!.id,
            actorMemberId: h.owner.id,
            actorType: 'human',
            decision: 'approved',
            note: 'Attempting to bypass blocked 3D validation',
          }),
        (err: unknown) =>
          err instanceof AnimationEnforcementError && err.code === 'VALIDATION_REQUIRED_OR_BLOCKED'
      );
    }
  } finally {
    h.cleanup();
  }
});

test('Phase 6 Migration 010: upgrades a Phase 5 (001–009) SQLite DB without data loss and activates 3D character tables', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig010-'));
  try {
    const dbPath = path.join(tempDir, 'legacy-phase5.sqlite');
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec('PRAGMA foreign_keys = ON;');
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const legacyFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f < '010_')
      .sort();
    assert.ok(legacyFiles.includes('009_skeletal_2d_animation.sql'));

    for (const file of legacyFiles) {
      rawDb.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      rawDb
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(file, '2026-01-01T00:00:00.000Z');
    }

    // Seed existing Phase 5 project & animation budget row
    rawDb
      .prepare(
        `INSERT INTO projects (id, name, root_path, engine_type, engine_version, git_initialized, git_branch, last_accessed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'proj_legacy_p5',
        'Legacy Phase 5 Project',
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
      .run('proj_legacy_p5', 2.0, 25.0, null, 80, 3.5, 3.5, 'owner', '2026-01-01T00:00:00.000Z');
    rawDb.close();

    // Re-open via WorkspaceDatabase -> applies 010_character_3d_animation.sql cleanly
    const upgraded = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    try {
      const proj = upgraded.getProject('proj_legacy_p5');
      assert.ok(proj);
      assert.equal(proj!.name, 'Legacy Phase 5 Project');
      const budget = upgraded.getOrCreateAnimationCostBudget('proj_legacy_p5');
      assert.equal(budget.totalActualUsd, 3.5);
      assert.deepEqual(upgraded.listSkeletal2DRigs('proj_legacy_p5'), []);
      assert.deepEqual(upgraded.listCharacter3DSkeletons('proj_legacy_p5'), []);
      assert.deepEqual(upgraded.listCharacter3DMotionClips('proj_legacy_p5'), []);
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test(`Phase 6 Availability & User Guide ${APP_VERSION_TAG}: 3D Character active, VFX remains 501 Planned`, () => {
  const h = createPhase6Harness();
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
          animationProjectId: h.animProject.id,
          actorMemberId: h.owner.id,
          title: 'VFX Fireball Blocked Test',
          animationType: 'vfx_environment',
          presetName: 'custom',
          contractId: h.contract.id,
          providerId: 'local_motion_3d_authoring',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'ANIMATION_TYPE_NOT_IMPLEMENTED' &&
        err.httpStatus === 501
    );

    const guide = fs.readFileSync(path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md'), 'utf8');
    assert.ok(guide.includes(APP_VERSION_TAG), `Expected docs/USER_GUIDE.md to include ${APP_VERSION_TAG}`);
    assert.match(guide, /local_motion_3d_authoring/);
    assert.match(guide, /char3d_motion_naturalness_subjective/);
    assert.match(guide, /_Unity3DAvatarSetup\.json/);
    assert.match(guide, /3D Character Animation.*Available with limitations/);
    assert.match(guide, /VFX.*Planned \/ Not yet implemented/);
  } finally {
    h.cleanup();
  }
});
