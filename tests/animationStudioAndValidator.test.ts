import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { APP_VERSION_TAG } from '../shared/workspaceCapabilities';
import { TeamCollaborationService } from '../backend/team/teamService';
import {
  DEFAULT_ART_BIBLE_RULES,
  DEFAULT_ART_BIBLE_SECTIONS,
} from '../backend/art/artDirectionCompiler';
import { ArtDirectionService } from '../backend/art/artDirectionService';
import { AnimationStudioService } from '../backend/animation/animationStudioService';
import {
  AnimationEnforcementError,
  CloudGenerationProviderRegistry,
  GeminiCloudImageProvider,
  NonProductionTestFixtureProvider,
  type CloudGenerationOutput,
  type CloudGenerationRequest,
  type ICloudGenerationProvider,
} from '../backend/animation/cloudProviderLayer';
import { renderReferenceSpritePng } from '../backend/animation/pngCodec';
import { GitService } from '../backend/git/gitService';
import { RecoveryService } from '../backend/history/recoveryService';
import type { CloudGenerationProviderDescriptor, Project } from '../shared/types';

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

function createPhase4Harness(options?: {
  withGit?: boolean;
  customProviders?: ICloudGenerationProvider[];
}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase4-'));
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
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  const project: Project = {
    id: 'proj_anim_p4',
    name: 'Chronicle 2D Unity',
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
    displayName: 'Maya Animator',
    email: 'maya@studio.local',
    role: 'developer',
    specialty: '2D Animation',
    agentName: 'Maya Gemini',
    agentModel: 'gemini-2.5-pro',
  });
  const developer = devSnap.members.find((m) => m.email === 'maya@studio.local')!;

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
    providerRegistry: options?.customProviders
      ? new CloudGenerationProviderRegistry(options.customProviders)
      : undefined,
  });

  // 1. Save & approve Project Art Bible v1 with explicit palette matching fixture renderer
  const sections = structuredClone(DEFAULT_ART_BIBLE_SECTIONS);
  sections.colorAndLighting.primaryPalette = ['#1E3A5F', '#E6B85C'];
  sections.colorAndLighting.secondaryPalette = ['#334155', '#CBD5E1'];
  sections.colorAndLighting.accentColors = ['#4DE1C1'];
  sections.technicalStandards.pixelsPerUnit = 32;

  artService.saveArtBibleDraft({
    projectId: project.id,
    actorMemberId: owner.id,
    summary: 'Approved 2D pixel-art direction v1',
    sections,
    rules: DEFAULT_ART_BIBLE_RULES,
  });
  artService.approveArtBibleVersion({
    projectId: project.id,
    versionNumber: 1,
    actorMemberId: owner.id,
    actorType: 'human',
    approvalNote: 'Locked Art Bible v1 for 2D animation production',
  });

  // 2. Write a real reference PNG on disk and register + approve it in Reference Library
  const refPngBuffer = renderReferenceSpritePng(64, 64, ['#1E3A5F', '#E6B85C', '#4DE1C1']);
  const refRelPath = 'Assets/Art/References/WardenKael_Ref.png';
  const refAbsPath = path.join(projectDir, refRelPath);
  fs.mkdirSync(path.dirname(refAbsPath), { recursive: true });
  fs.writeFileSync(refAbsPath, refPngBuffer);

  const refWs = artService.createReferenceAsset({
    projectId: project.id,
    actorMemberId: owner.id,
    name: 'Warden Kael Reference Sheet',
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

  // 3. Create 2D Animation Production Profile + Recipe + Approved Contract
  const artSnap = artService.upsertArtDirectionProfile({
    projectId: project.id,
    actorMemberId: owner.id,
    category: '2d_animation',
    name: '2D Frame-by-Frame Sprites',
    referenceIds: [reference.id],
  });
  const profile2d = artSnap.profiles.find((p) => p.category === '2d_animation')!;
  assert.ok(profile2d, 'Expected created 2D Animation production profile');

  const recipeWs = artService.saveAssetRecipe({
    projectId: project.id,
    actorMemberId: owner.id,
    name: '2D Hero Walk Cycle Recipe',
    assetCategory: '2d_animation',
    assetType: '2d_frame_by_frame',
    profileId: profile2d.id,
    supportedProviders: ['local_test_fixture_2d', 'gemini_cloud_image'],
    requiredReferenceRoles: ['character_identity'],
    generationSettings: { frameCount: 6, fps: 12, loop: true },
    promptTemplate: 'PRIVATE_SECRET_PROMPT_TOKEN_XYZ Warden Kael 2D walk cycle',
    processingPipeline: ['resize_rgba_png', 'pack_spritesheet', 'sha256_hash'],
    validationCriteria: ['tech_resolution', 'visual_color_palette', 'visual_silhouette_proportions'],
    approve: true,
    actorType: 'human',
  });
  const recipe = recipeWs.recipes[0];

  const compiled = artService.compileAssetContract({
    projectId: project.id,
    userId: owner.id,
    assetId: 'WardenKael_Walk',
    assetCategory: '2d_animation',
    assetType: '2d_frame_by_frame',
    profileId: profile2d.id,
    recipeId: recipe.id,
    referenceIds: [reference.id],
    targetProviderId: 'cloud_2d_image_standard',
    prompt: 'PRIVATE_SECRET_PROMPT_TOKEN_XYZ API_KEY_SHOULD_NEVER_LEAK Warden Kael 2D walk cycle',
    targetDirectories: ['Assets/Art/Animations/Hero'],
  });
  const approvedContract = artService.approveAssetContract({
    projectId: project.id,
    contractId: compiled.contract.id,
    actorMemberId: owner.id,
    actorType: 'human',
    authorizeUnsupportedAlternative: true,
    alternativeNote: 'Approved for Global Phase 4 2D pipeline execution',
  }).contract;

  const animProj = animService.createAnimationProject({
    projectId: project.id,
    actorMemberId: owner.id,
    name: 'Hero Locomotion Pack',
    description: '2D frame-by-frame sprites for Warden Kael',
    unityTargetDir: 'Assets/Art/Animations/Hero',
    defaultProfileId: profile2d.id,
  });

  return {
    tempDir,
    projectDir,
    storageDir,
    db,
    project,
    owner,
    developer,
    reviewer,
    artService,
    animService,
    reference,
    profile2d,
    recipe,
    approvedContract,
    animProj,
    cleanup: () => {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('Mandatory Acceptance 30.2: Complete Asset Lineage persists across multiple revisions, Unity 2D import, and Git checkpoint without leaking private prompts', async () => {
  const h = createPhase4Harness({ withGit: true });
  try {
    // Stage & explicitly approve a compliant 2D frame-by-frame task (clearly labeled non-production test fixture)
    const staged = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Warden Kael Walk Cycle',
      animationType: '2d_frame_by_frame',
      presetName: 'walk',
      contractId: h.approvedContract.id,
      providerId: 'local_test_fixture_2d',
      frameCount: 6,
      fps: 12,
      widthPx: 64,
      heightPx: 64,
      loopEnabled: true,
      fixtureScenario: 'compliant',
    });
    assert.equal(staged.job.status, 'AWAITING_APPROVAL');
    assert.equal(staged.job.isTestFixture, true);

    const execRes = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: staged.job.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });
    assert.equal(execRes.job.status, 'AWAITING_REVIEW');
    assert.ok(execRes.version, 'Expected processed revision 1');
    assert.ok(execRes.validationRun, 'Expected automatic validation run for revision 1');
    assert.equal(execRes.validationRun.canApprove, true);
    const rev1 = execRes.version;
    assert.equal(rev1.revisionNumber, 1);

    // Human approve revision 1
    const approvedRev1 = h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: rev1.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
      note: 'Rev 1 approved baseline',
    });
    assert.equal(approvedRev1.reviewStatus, 'approved');

    // Create immutable frame-level revision 2 (must preserve rev 1 untouched)
    const rev2Res = h.animService.createFrameRevision({
      projectId: h.project.id,
      sourceVersionId: rev1.id,
      actorMemberId: h.developer.id,
      frameIndex: 2,
      offsetX: 0,
      offsetY: -1,
      adjustmentNote: 'Tightened foot contact pose on frame #2',
    });
    const rev2 = rev2Res.version;
    assert.equal(rev2.revisionNumber, 2);
    assert.equal(rev2.parentVersionId, rev1.id);
    assert.equal(rev2Res.validationRun.canApprove, true);

    // Human approve revision 2
    h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: rev2.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
      note: 'Rev 2 approved for Unity export',
    });

    // Plan and execute Unity 2D import for revision 2
    const planned = h.animService.planUnityImport({
      projectId: h.project.id,
      assetVersionId: rev2.id,
      actorMemberId: h.owner.id,
      destinationDir: 'Assets/Art/Animations/Hero',
      pixelsPerUnit: 32,
      filterMode: 'Point',
      fps: 12,
      loopTime: true,
    });
    assert.equal(planned.approvalStatus, 'awaiting_approval');
    assert.ok(planned.proposedFiles.length >= 9);

    const imported = await h.animService.approveAndExecuteUnityImport({
      projectId: h.project.id,
      importId: planned.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });
    assert.equal(imported.approvalStatus, 'imported');
    assert.equal(imported.postImportValidation?.passed, true);
    assert.ok(imported.gitCheckpointRef, 'Expected non-destructive Git checkpoint ref');
    assert.ok(imported.gitCommitHash, 'Expected Git commit hash');

    // Inspect complete AssetLineageManifest for BOTH rev 2 and rev 1
    const manifestRev2 = h.animService.getAssetLineageManifest(h.project.id, rev2.id);
    const manifestRev1 = h.animService.getAssetLineageManifest(h.project.id, rev1.id);

    assert.equal(manifestRev2.asset.revisionNumber, 2);
    assert.equal(manifestRev2.asset.parentVersionId, rev1.id);
    assert.equal(manifestRev2.asset.isTestFixture, true);
    assert.equal(manifestRev2.artDirection.artBibleVersion, 1);
    assert.equal(manifestRev2.artDirection.contractId, h.approvedContract.id);
    assert.equal(manifestRev2.artDirection.recipeId, h.recipe.id);
    assert.ok(manifestRev2.artDirection.referenceIds.includes(h.reference.id));
    assert.ok(manifestRev2.artDirection.referenceHashes[h.reference.id]);
    assert.equal(manifestRev2.generation.generationJobId, staged.job.id);
    assert.equal(manifestRev2.generation.providerId, 'local_test_fixture_2d');
    assert.ok(manifestRev2.processingOperations.length >= 1);
    assert.ok(manifestRev2.validationRuns.length >= 1);
    assert.equal(manifestRev2.reviewAndApproval.reviewStatus, 'approved');
    assert.equal(manifestRev2.unityImports.length, 1);
    assert.equal(manifestRev2.unityImports[0].gitCheckpointRef, imported.gitCheckpointRef);
    assert.equal(manifestRev2.unityImports[0].postImportPassed, true);
    assert.equal(manifestRev2.revisionHistorySummary.length, 2);

    // Confirm rev 1 lineage remained intact after rev 2 creation
    assert.equal(manifestRev1.asset.revisionNumber, 1);
    assert.equal(manifestRev1.reviewAndApproval.reviewStatus, 'approved');
    assert.equal(manifestRev1.generation.generationJobId, staged.job.id);
    assert.ok(Object.keys(manifestRev1.generation.rawOutputHashes).length === 6);

    // Privacy check: private prompt & API secret token MUST NEVER appear in exported manifest
    const serialized = JSON.stringify(manifestRev2);
    assert.equal(serialized.includes('PRIVATE_SECRET_PROMPT_TOKEN_XYZ'), false);
    assert.equal(serialized.includes('API_KEY_SHOULD_NEVER_LEAK'), false);
    assert.match(manifestRev2.generation.promptSummaryRedacted, /private raw text omitted/i);
  } finally {
    h.cleanup();
  }
});

test('Mandatory Acceptance 30.3: Visual Consistency Validator evaluates all 5 controlled PNG dataset scenarios with real pixel measurements, honest UNVERIFIED subjective checks, and hard approval blocking', async () => {
  const h = createPhase4Harness();
  try {
    const runScenario = async (
      scenario: 'compliant' | 'palette_deviation' | 'silhouette_deviation' | 'frame_alignment_drift' | 'technical_defect'
    ) => {
      const staged = h.animService.createAnimationTaskAndJob({
        projectId: h.project.id,
        animationProjectId: h.animProj.id,
        actorMemberId: h.owner.id,
        title: `Validator Dataset — ${scenario}`,
        animationType: '2d_frame_by_frame',
        presetName: 'walk',
        contractId: h.approvedContract.id,
        providerId: 'local_test_fixture_2d',
        frameCount: 4,
        fps: 12,
        widthPx: 64,
        heightPx: 64,
        loopEnabled: true,
        fixtureScenario: scenario,
      });
      const res = await h.animService.approveAndExecuteJob({
        projectId: h.project.id,
        jobId: staged.job.id,
        actorMemberId: h.owner.id,
        actorType: 'human',
        decision: 'approve',
      });
      assert.ok(res.version);
      assert.ok(res.validationRun);
      return { version: res.version, run: res.validationRun };
    };

    // 1. Compliant asset
    const s1 = await runScenario('compliant');
    assert.equal(s1.run.canApprove, true);
    assert.equal(s1.run.requiresHumanReview, true, 'Subjective checks must keep human review required');
    assert.equal(
      s1.run.results.find((r) => r.criterionId === 'visual_color_palette')?.status,
      'PASS'
    );
    assert.equal(
      s1.run.results.find((r) => r.criterionId === 'visual_silhouette_proportions')?.status,
      'PASS'
    );
    assert.equal(
      s1.run.results.find((r) => r.criterionId === 'visual_lighting_mood_subjective')?.status,
      'UNVERIFIED'
    );
    assert.equal(
      s1.run.results.find((r) => r.criterionId === 'visual_artistic_style_nuance')?.status,
      'UNVERIFIED'
    );

    // 2. Intentional color palette deviation
    const s2 = await runScenario('palette_deviation');
    const paletteCheck = s2.run.results.find((r) => r.criterionId === 'visual_color_palette');
    assert.ok(paletteCheck);
    assert.ok(paletteCheck.status === 'FAIL' || paletteCheck.status === 'WARNING');
    assert.match(paletteCheck.actualMeasurement, /mean RGB delta/i);

    // 3. Intentional silhouette / proportion deviation
    const s3 = await runScenario('silhouette_deviation');
    const silCheck = s3.run.results.find((r) => r.criterionId === 'visual_silhouette_proportions');
    assert.ok(silCheck);
    assert.ok(silCheck.status === 'FAIL' || silCheck.status === 'WARNING');
    assert.match(silCheck.actualMeasurement, /IoU/i);

    // 4. Intentional frame alignment & scale inconsistency
    const s4 = await runScenario('frame_alignment_drift');
    const alignCheck = s4.run.results.find((r) => r.criterionId === 'anim_frame_alignment_ground');
    const scaleCheck = s4.run.results.find((r) => r.criterionId === 'anim_scale_consistency');
    assert.ok(alignCheck && scaleCheck);
    assert.ok(
      alignCheck.status === 'FAIL' ||
        alignCheck.status === 'WARNING' ||
        scaleCheck.status === 'FAIL' ||
        scaleCheck.status === 'WARNING',
      'Expected frame alignment or scale drift to be flagged'
    );

    // 5. Technical defect (corrupted frame + opaque background) MUST block approval on backend
    const s5 = await runScenario('technical_defect');
    assert.equal(s5.run.overallStatus, 'FAIL');
    assert.equal(s5.run.canApprove, false);
    assert.ok(s5.run.blockingReasons.length >= 1);
    assert.equal(
      s5.run.results.find((r) => r.criterionId === 'tech_file_integrity')?.status,
      'FAIL'
    );
    assert.throws(
      () =>
        h.animService.reviewAnimationVersion({
          projectId: h.project.id,
          assetVersionId: s5.version.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
          decision: 'approved',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError && err.code === 'VALIDATION_REQUIRED_OR_BLOCKED'
    );
  } finally {
    h.cleanup();
  }
});

test('Operation Replay re-processes preserved immutable raw frames with new dimensions/FPS at zero cloud cost', async () => {
  const h = createPhase4Harness();
  try {
    const staged = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Replayable Hero Idle',
      animationType: '2d_frame_by_frame',
      presetName: 'idle',
      contractId: h.approvedContract.id,
      providerId: 'local_test_fixture_2d',
      frameCount: 4,
      fps: 10,
      widthPx: 64,
      heightPx: 64,
      loopEnabled: true,
      fixtureScenario: 'compliant',
    });
    const exec = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: staged.job.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });
    const rev1 = exec.version!;
    const rawHashesBefore = Object.fromEntries(rev1.rawFiles.map((f) => [f.fileName, f.sha256]));
    const jobCountBefore = h.animService.getWorkspace(h.project.id).jobs.length;

    const replayed = h.animService.replayProcessing({
      projectId: h.project.id,
      sourceVersionId: rev1.id,
      actorMemberId: h.developer.id,
      targetWidthPx: 96,
      targetHeightPx: 96,
      fps: 15,
      loopEnabled: true,
    });

    assert.equal(replayed.version.revisionNumber, 2);
    assert.equal(replayed.version.parentVersionId, rev1.id);
    assert.equal(replayed.version.widthPx, 96);
    assert.equal(replayed.version.heightPx, 96);
    assert.equal(replayed.version.fps, 15);

    const wsAfter = h.animService.getWorkspace(h.project.id);
    assert.equal(wsAfter.jobs.length, jobCountBefore, 'Replay must NOT create a new cloud generation job');

    const replayOps = wsAfter.processingOperations.filter((op) => op.assetVersionId === replayed.version.id);
    assert.ok(replayOps.some((op) => op.replayedFromOperationId !== null), 'Expected replayedFromOperationId link');

    const rawHashesAfter = Object.fromEntries(replayed.version.rawFiles.map((f) => [f.fileName, f.sha256]));
    assert.deepEqual(rawHashesAfter, rawHashesBefore, 'Original raw outputs must remain immutable');
  } finally {
    h.cleanup();
  }
});

test('Cloud credentials, cost budgets, idempotency deduplication, cancellation semantics, planned categories, RBAC, and anti-agent-self-approval are strictly enforced', async () => {
  const expensiveRemoteProvider: ICloudGenerationProvider = {
    getDescriptor: (): CloudGenerationProviderDescriptor => ({
      providerId: 'expensive_cloud_test',
      displayName: 'Expensive Quoted Cloud Test Provider',
      modelId: 'test-model',
      modelVersion: '1.0',
      availability: 'LIMITED',
      configured: true,
      isTestFixture: false,
      credentialEnvVar: 'TEST_CLOUD_KEY',
      supportedAnimationTypes: ['2d_frame_by_frame'],
      supportedInputFormats: ['text/plain'],
      supportedOutputFormats: ['image/png'],
      maxResolutionPx: 512,
      maxFrames: 16,
      supportsTransparency: true,
      supportsReferenceInput: true,
      supportsSeed: true,
      supportsNegativePrompt: true,
      supportsRemoteCancellation: true,
      costEstimateStatus: 'provider_quoted',
      estimatedCostPerJobUsd: 5.0,
      notes: 'Test provider quoting $5.00 per job.',
    }),
    estimateCostUsd: () => ({ estimatedCostUsd: 5.0, costEstimateStatus: 'provider_quoted' }),
    submitAndDownloadRawFrames: async (_req: CloudGenerationRequest): Promise<CloudGenerationOutput> => {
      throw new Error('Should never be called when blocked by budget');
    },
    cancelRemoteJob: async (id: string) => ({ cancelledRemotely: true, detail: `Remote cancelled ${id}` }),
  };

  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const h = createPhase4Harness({
    customProviders: [
      new GeminiCloudImageProvider(),
      new NonProductionTestFixtureProvider(),
      expensiveRemoteProvider,
    ],
  });

  try {
    // 1. Planned category (VFX/Environment) returns 501 ANIMATION_TYPE_NOT_IMPLEMENTED
    assert.throws(
      () =>
        h.animService.createAnimationTaskAndJob({
          projectId: h.project.id,
          animationProjectId: h.animProj.id,
          actorMemberId: h.owner.id,
          title: 'Planned vfx_environment',
          animationType: 'vfx_environment',
          contractId: h.approvedContract.id,
          providerId: 'local_test_fixture_2d',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError &&
        err.code === 'ANIMATION_TYPE_NOT_IMPLEMENTED' &&
        err.httpStatus === 501
    );

    // 2. Gemini Cloud Image without GEMINI_API_KEY blocks honestly with PROVIDER_CREDENTIALS_MISSING
    const geminiTask = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Cloud Gemini Without Key',
      animationType: '2d_frame_by_frame',
      contractId: h.approvedContract.id,
      providerId: 'gemini_cloud_image',
    });
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: geminiTask.job.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
          decision: 'approve',
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError && err.code === 'PROVIDER_CREDENTIALS_MISSING'
    );
    const blockedJob = h.db.getAnimationGenerationJob(geminiTask.job.id)!;
    assert.equal(blockedJob.status, 'BLOCKED');

    // 3. Cost limit enforcement ($5.00 quoted vs $1.00 per-job limit -> COST_LIMIT_REACHED)
    h.animService.updateCostBudget({
      projectId: h.project.id,
      actorMemberId: h.owner.id,
      perJobLimitUsd: 1.0,
      projectBudgetLimitUsd: 10.0,
    });
    const overBudget = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Over-Budget Cloud Job',
      animationType: '2d_frame_by_frame',
      contractId: h.approvedContract.id,
      providerId: 'expensive_cloud_test',
      costLimitUsd: 1.0,
    });
    assert.equal(overBudget.job.status, 'COST_LIMIT_REACHED');
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: overBudget.job.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
          decision: 'approve',
        }),
      (err: unknown) => err instanceof AnimationEnforcementError && err.code === 'COST_LIMIT_REACHED'
    );

    // 4. Duplicate idempotencyKey deduplicates instead of creating a duplicate paid job
    const idem1 = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Idempotent Walk',
      animationType: '2d_frame_by_frame',
      contractId: h.approvedContract.id,
      providerId: 'local_test_fixture_2d',
      idempotencyKey: 'idem_key_unique_001',
    });
    const idem2 = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Idempotent Walk',
      animationType: '2d_frame_by_frame',
      contractId: h.approvedContract.id,
      providerId: 'local_test_fixture_2d',
      idempotencyKey: 'idem_key_unique_001',
    });
    assert.equal(idem1.deduplicated, false);
    assert.equal(idem2.deduplicated, true);
    assert.equal(idem2.job.id, idem1.job.id);

    // 5. Anti-agent-self-approval & Reviewer RBAC block
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteJob({
          projectId: h.project.id,
          jobId: idem1.job.id,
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
          jobId: idem1.job.id,
          actorMemberId: h.reviewer.id,
          actorType: 'human',
          decision: 'approve',
        }),
      (err: unknown) => err instanceof AnimationEnforcementError && err.code === 'ROLE_DENIED'
    );

    // 6. Local cancellation vs confirmed remote cancellation
    const localCancel = await h.animService.cancelJob({
      projectId: h.project.id,
      jobId: idem1.job.id,
      actorMemberId: h.owner.id,
      reason: 'Cancelled before remote submission',
    });
    assert.equal(localCancel.status, 'CANCELLED');
    assert.equal(localCancel.cancellationState, 'local_cancelled');

    // Simulate a job that already has a providerRequestId on a provider supporting remote cancellation
    h.db.upsertAnimationGenerationJob({
      ...overBudget.job,
      status: 'SUBMITTED',
      providerRequestId: 'remote_req_42',
    });
    const remoteCancel = await h.animService.cancelJob({
      projectId: h.project.id,
      jobId: overBudget.job.id,
      actorMemberId: h.owner.id,
      reason: 'Remote cancel test',
    });
    assert.equal(remoteCancel.status, 'CANCELLED');
    assert.equal(remoteCancel.cancellationState, 'confirmed_remote_cancelled');
  } finally {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    h.cleanup();
  }
});

test('Unity 2D Import enforces path boundaries, explicit overwrite confirmation, 4-check post-import validation, and selective rollback preserving external edits', async () => {
  const h = createPhase4Harness({ withGit: true });
  try {
    const staged = h.animService.createAnimationTaskAndJob({
      projectId: h.project.id,
      animationProjectId: h.animProj.id,
      actorMemberId: h.owner.id,
      title: 'Unity Safe Import Test',
      animationType: '2d_frame_by_frame',
      presetName: 'run',
      contractId: h.approvedContract.id,
      providerId: 'local_test_fixture_2d',
      frameCount: 4,
      fps: 12,
      widthPx: 64,
      heightPx: 64,
      loopEnabled: true,
      fixtureScenario: 'compliant',
    });
    const exec = await h.animService.approveAndExecuteJob({
      projectId: h.project.id,
      jobId: staged.job.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
    });
    const rev1 = exec.version!;
    h.animService.reviewAnimationVersion({
      projectId: h.project.id,
      assetVersionId: rev1.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approved',
    });

    // 1. Path traversal rejected
    assert.throws(
      () =>
        h.animService.planUnityImport({
          projectId: h.project.id,
          assetVersionId: rev1.id,
          actorMemberId: h.owner.id,
          destinationDir: '../outside-unity',
        }),
      (err: unknown) => err instanceof AnimationEnforcementError && err.code === 'INVALID_PATH'
    );

    // 2. Seed an existing Unity file so overwrite protection is exercised
    const existingAnimDataRel = 'Assets/Art/Animations/Hero/WardenKael_Walk_AnimationData.json';
    const existingAnimDataAbs = path.join(h.projectDir, existingAnimDataRel);
    fs.mkdirSync(path.dirname(existingAnimDataAbs), { recursive: true });
    const originalContent = '{"legacy":true,"author":"human"}';
    fs.writeFileSync(existingAnimDataAbs, originalContent, 'utf8');

    const planned = h.animService.planUnityImport({
      projectId: h.project.id,
      assetVersionId: rev1.id,
      actorMemberId: h.owner.id,
      destinationDir: 'Assets/Art/Animations/Hero',
      pixelsPerUnit: 32,
      filterMode: 'Point',
      fps: 12,
      loopTime: true,
    });
    assert.ok(planned.overwrittenFiles.includes(existingAnimDataRel));

    // Approving without allowOverwrite MUST be blocked
    await assert.rejects(
      () =>
        h.animService.approveAndExecuteUnityImport({
          projectId: h.project.id,
          importId: planned.id,
          actorMemberId: h.owner.id,
          actorType: 'human',
          decision: 'approve',
          allowOverwrite: false,
        }),
      (err: unknown) =>
        err instanceof AnimationEnforcementError && err.code === 'UNITY_OVERWRITE_CONFIRMATION_REQUIRED'
    );

    // Approving with explicit allowOverwrite succeeds and passes all 4 post-import checks
    const executed = await h.animService.approveAndExecuteUnityImport({
      projectId: h.project.id,
      importId: planned.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
      decision: 'approve',
      allowOverwrite: true,
    });
    assert.equal(executed.approvalStatus, 'imported');
    assert.equal(executed.postImportValidation?.passed, true);
    assert.equal(executed.postImportValidation?.checks.length, 4);

    const clipRel = executed.importedFiles.find((f) => f.relativePath.endsWith('_Clip.anim'))!.relativePath;
    const sheetRel = executed.importedFiles.find((f) => f.relativePath.endsWith('_spritesheet.png'))!.relativePath;
    const clipAbs = path.join(h.projectDir, clipRel);
    const sheetAbs = path.join(h.projectDir, sheetRel);
    assert.equal(fs.existsSync(clipAbs), true);
    assert.equal(fs.existsSync(sheetAbs), true);
    assert.equal(fs.existsSync(`${sheetAbs}.meta`), true);

    // 3. Simulate a human editing _Clip.anim AFTER import, then run Selective Rollback
    const customExternalEdit = `${fs.readFileSync(clipAbs, 'utf8')}\n# Hand-tuned Unity animation event\n`;
    fs.writeFileSync(clipAbs, customExternalEdit, 'utf8');

    const rollback = await h.animService.rollbackUnityImport({
      projectId: h.project.id,
      importId: executed.id,
      actorMemberId: h.owner.id,
      actorType: 'human',
    });

    assert.ok(rollback.restoredFiles.includes(existingAnimDataRel), 'Overwritten original file must be restored');
    assert.equal(fs.readFileSync(existingAnimDataAbs, 'utf8'), originalContent);
    assert.ok(rollback.deletedFiles.includes(sheetRel), 'Unedited newly created spritesheet must be removed');
    assert.equal(fs.existsSync(sheetAbs), false);
    assert.ok(rollback.preservedExternalEdits.includes(clipRel), 'Post-import externally edited file must be preserved');
    assert.equal(fs.readFileSync(clipAbs, 'utf8'), customExternalEdit);
  } finally {
    h.cleanup();
  }
});

test('Migration 008 upgrades a Phase 3 (001-007) database backward-compatibly without losing Art Direction data', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig008-'));
  try {
    const dbPath = path.join(tempDir, 'legacy-p3.sqlite');
    const raw = new DatabaseSync(dbPath);
    const migrationsDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
    raw.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);

    for (const file of fs.readdirSync(migrationsDir).sort()) {
      if (!file.endsWith('.sql') || file >= '008_') continue;
      raw.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      raw.prepare(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`).run(
        file,
        new Date().toISOString()
      );
    }

    const now = new Date().toISOString();
    raw
      .prepare(
        `INSERT INTO projects (id, name, root_path, engine_type, engine_version, git_initialized, last_accessed_at, created_at)
         VALUES ('proj_legacy_p3', 'Legacy Phase 3 Game', ?, 'unity', '6000.0', 0, ?, ?)`
      )
      .run(tempDir, now, now);
    raw
      .prepare(
        `INSERT INTO art_bibles (id, project_id, title, active_approved_version, latest_version, created_by, created_at, updated_at)
         VALUES ('bible_legacy', 'proj_legacy_p3', 'Legacy Art Bible', 1, 1, 'owner', ?, ?)`
      )
      .run(now, now);
    raw.close();

    // Opening via WorkspaceDatabase must apply Migration 008 cleanly
    const upgraded = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    try {
      const preservedProject = upgraded.getProject('proj_legacy_p3');
      assert.equal(preservedProject?.name, 'Legacy Phase 3 Game');
      const preservedBible = upgraded.getProjectArtBible('proj_legacy_p3');
      assert.equal(preservedBible?.title, 'Legacy Art Bible');

      // Verify Migration 008 tables are live
      const budget = upgraded.getOrCreateAnimationCostBudget('proj_legacy_p3');
      assert.equal(budget.projectId, 'proj_legacy_p3');
      assert.deepEqual(upgraded.listAnimationProjects('proj_legacy_p3'), []);
      assert.deepEqual(upgraded.listUnityAssetImports('proj_legacy_p3'), []);
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test(`User Guide ${APP_VERSION_TAG} accurately documents Chapters G, I, J, K, L, Tutorials 7-10 & 12, 2D Skeletal & 3D Character Active, and marks VFX as Planned / Not yet implemented`, () => {
  const guidePath = path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md');
  const content = fs.readFileSync(guidePath, 'utf8');

  assert.ok(content.includes(APP_VERSION_TAG), `Expected docs/USER_GUIDE.md to include ${APP_VERSION_TAG}`);
  assert.match(content, /## Chapter G — Animation Art Studio/);
  assert.match(content, /## Chapter I — Visual Consistency Validator/);
  assert.match(content, /## Chapter J — Complete Asset Lineage and Version History/);
  assert.match(content, /## Chapter K — Unity Integration/);
  assert.match(content, /## Chapter L — Cloud Providers, Costs, and Security/);
  assert.match(content, /### Tutorial 7:/);
  assert.match(content, /### Tutorial 8:/);
  assert.match(content, /### Tutorial 9:/);
  assert.match(content, /### Tutorial 10:/);
  assert.match(content, /### Tutorial 12:/);
  assert.match(content, /2D Skeletal Animation.*Available with limitations/i);
  assert.match(content, /3D Character Animation.*Available with limitations/i);
  assert.match(content, /VFX & Environment Animation.*Planned \/ Not yet implemented/i);
});
