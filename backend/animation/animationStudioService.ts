import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const uuidv4 = (): string => crypto.randomUUID();
import type {
  AnimationAssetVersionRecord,
  AnimationCostBudgetRecord,
  AnimationGenerationJobRecord,
  AnimationProjectRecord,
  AnimationStudioWorkspaceSnapshot,
  AnimationTaskRecord,
  ApproveAnimationJobInput,
  ApproveUnityImportInput,
  AssetLineageManifest,
  CancelAnimationJobInput,
  Character3DFixtureScenario,
  Character3DMotionClipRecord,
  Character3DRetargetingReport,
  Character3DRigType,
  Character3DRootMotionMode,
  Character3DSkeletonRecord,
  CreateAnimationProjectInput,
  CreateAnimationTaskInput,
  CreateFrameRevisionInput,
  EditCharacter3DClipRevisionInput,
  EditSkeletalClipRevisionInput,
  PlanUnityImportInput,
  ReplayAnimationProcessingInput,
  RetargetCharacter3DClipInput,
  ReviewAnimationVersionInput,
  RollbackUnityImportInput,
  RunVisualConsistencyInput,
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  SkeletalFixtureScenario,
  UnityAssetImportRecord,
  UpdateAnimationBudgetInput,
  VisualConsistencyCheckStatus,
  VisualConsistencyRunRecord,
} from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { GitService } from '../git/gitService';
import type { RecoveryService } from '../history/recoveryService';
import { AssetProcessingPipeline, ensurePathInsideRoot } from './assetProcessingPipeline';
import { Character3DEngine } from './character3dEngine';
import {
  AnimationEnforcementError,
  CloudGenerationProviderRegistry,
} from './cloudProviderLayer';
import { Unity2DAssetImporter, sanitizeUnityDestinationDir } from './unityAssetImporter';
import { VisualConsistencyValidator } from './visualConsistencyValidator';
import { Skeletal2DEngine } from './skeletal2dEngine';
import type { FixtureVisualScenario } from './pngCodec';

export interface AnimationStudioServiceOptions {
  db: WorkspaceDatabase;
  storageBaseDir: string;
  virtualUnityBaseDir?: string;
  gitService?: GitService;
  recoveryService?: RecoveryService;
  providerRegistry?: CloudGenerationProviderRegistry;
}

export class AnimationStudioService {
  private readonly db: WorkspaceDatabase;
  private readonly storageBaseDir: string;
  private readonly virtualUnityBaseDir: string;
  private readonly providerRegistry: CloudGenerationProviderRegistry;
  private readonly pipeline: AssetProcessingPipeline;
  private readonly character3dEngine: Character3DEngine;
  private readonly validator: VisualConsistencyValidator;
  private readonly unityImporter: Unity2DAssetImporter;

  constructor(options: AnimationStudioServiceOptions) {
    this.db = options.db;
    this.storageBaseDir = path.resolve(options.storageBaseDir);
    this.virtualUnityBaseDir = path.resolve(
      options.virtualUnityBaseDir ?? path.join(this.storageBaseDir, 'virtual-unity-projects')
    );
    fs.mkdirSync(this.storageBaseDir, { recursive: true });
    fs.mkdirSync(this.virtualUnityBaseDir, { recursive: true });

    this.providerRegistry = options.providerRegistry ?? new CloudGenerationProviderRegistry();
    this.pipeline = new AssetProcessingPipeline();
    this.character3dEngine = new Character3DEngine();
    this.validator = new VisualConsistencyValidator();
    this.unityImporter = new Unity2DAssetImporter({
      gitService: options.gitService,
      recoveryService: options.recoveryService,
    });
  }

  public getWorkspace(projectId: string): AnimationStudioWorkspaceSnapshot {
    return {
      projectId,
      animationProjects: this.db.listAnimationProjects(projectId),
      tasks: this.db.listAnimationTasks(projectId),
      jobs: this.db.listAnimationGenerationJobs(projectId),
      versions: this.db.listAnimationAssetVersions(projectId),
      processingOperations: this.db.listAssetProcessingOperations(projectId),
      validationRuns: this.db.listVisualConsistencyRuns(projectId),
      unityImports: this.db.listUnityAssetImports(projectId),
      skeletalRigs: this.db.listSkeletal2DRigs(projectId),
      skeletalClips: this.db.listSkeletal2DClips(projectId),
      skeletons3d: this.db.listCharacter3DSkeletons(projectId),
      motionClips3d: this.db.listCharacter3DMotionClips(projectId),
      budget: this.db.getOrCreateAnimationCostBudget(projectId),
      providers: this.providerRegistry.listDescriptors(),
      moduleAvailability: this.providerRegistry.getModuleAvailability(),
    };
  }

  public createAnimationProject(input: CreateAnimationProjectInput): AnimationProjectRecord {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const artBible = this.db.getProjectArtBible(input.projectId);
    const safeUnityDir = sanitizeUnityDestinationDir(input.unityTargetDir ?? 'Assets/Art/Animations');
    const now = new Date().toISOString();

    const record: AnimationProjectRecord = {
      id: `aproj_${uuidv4().slice(0, 12)}`,
      projectId: input.projectId,
      teamId: actor.teamId,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      unityTargetDir: safeUnityDir,
      defaultArtBibleVersion: artBible?.activeApprovedVersion ?? null,
      defaultProfileId: input.defaultProfileId ?? null,
      ownerId: actor.memberId,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertAnimationProject(record);
    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_project_created',
      `Created Animation Project "${record.name}" targeting ${safeUnityDir}`,
      'info',
      safeUnityDir
    );
    return record;
  }

  public createAnimationTaskAndJob(input: CreateAnimationTaskInput): {
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    deduplicated: boolean;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    // Phase 6 Scope Gate: 2D Frame-by-Frame, 2D Skeletal, and 3D Character are active; VFX & Environment fails closed honestly
    if (
      input.animationType !== '2d_frame_by_frame' &&
      input.animationType !== '2d_skeletal' &&
      input.animationType !== '3d_character'
    ) {
      throw new AnimationEnforcementError(
        'ANIMATION_TYPE_NOT_IMPLEMENTED',
        `Animation category "${input.animationType}" is Planned / Not yet implemented in Global Phase 6. Only "2d_frame_by_frame", "2d_skeletal", and "3d_character" are executable in this release.`,
        501,
        { animationType: input.animationType }
      );
    }

    const animProject = this.db.getAnimationProject(input.animationProjectId);
    if (!animProject || animProject.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation project not found for this workspace project.', 404);
    }

    // Must bind to an APPROVED Asset Production Contract (Art Bible enforcement!)
    const contract = this.db.getAssetProductionContract(input.contractId);
    if (!contract || contract.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Bound Asset Production Contract not found.', 404);
    }
    if (contract.approvalStatus !== 'approved') {
      throw new AnimationEnforcementError(
        'CONTRACT_NOT_APPROVED',
        `Asset Production Contract "${contract.assetId}" is "${contract.approvalStatus}" (must be "approved" before creating an Animation Task).`,
        409,
        { contractId: contract.id, approvalStatus: contract.approvalStatus }
      );
    }

    const provider = this.providerRegistry.getProvider(input.providerId);
    if (!provider) {
      throw new AnimationEnforcementError(
        'PROVIDER_NOT_FOUND',
        `Generation provider "${input.providerId}" is not available or not implemented in Global Phase 6.`,
        400,
        { providerId: input.providerId }
      );
    }

    const descriptor = provider.getDescriptor();
    if (input.animationType === '2d_skeletal' && !descriptor.supportsStructuredSkeletalRig) {
      throw new AnimationEnforcementError(
        'ANIMATION_TYPE_NOT_IMPLEMENTED',
        `Provider "${descriptor.displayName}" generates raster 2D images only and cannot produce structured skeletal rigs, bone hierarchies, or keyframe data. Select "local_skeletal_2d_authoring" or the offline test fixture.`,
        400,
        {
          providerId: descriptor.providerId,
          supportsStructuredSkeletalRig: false,
          skeletalDataDisclosure: descriptor.skeletalDataDisclosure ?? null,
        }
      );
    }
    if (input.animationType === '3d_character' && !descriptor.supportsStructured3DMotion) {
      throw new AnimationEnforcementError(
        'CAPABILITY_UNSUPPORTED',
        `Provider "${descriptor.displayName}" does not support structured 3D character skeleton or motion-clip authoring. Select "local_motion_3d_authoring" or the offline 3D test fixture.`,
        400,
        {
          providerId: descriptor.providerId,
          supportsStructured3DMotion: false,
          motion3dDataDisclosure: descriptor.motion3dDataDisclosure ?? null,
        }
      );
    }
    if (input.requestReferenceVideoToMotion === true && !descriptor.supportsReferenceVideoToMotion) {
      throw new AnimationEnforcementError(
        'CAPABILITY_UNSUPPORTED',
        `Reference-Video-to-Motion is not supported by provider "${descriptor.displayName}". No verified video-to-3D-motion provider is configured in this release.`,
        400,
        {
          providerId: descriptor.providerId,
          supportsReferenceVideoToMotion: false,
          motion3dDataDisclosure: descriptor.motion3dDataDisclosure ?? null,
        }
      );
    }
    if (!descriptor.supportedAnimationTypes.includes(input.animationType)) {
      throw new AnimationEnforcementError(
        'ANIMATION_TYPE_NOT_IMPLEMENTED',
        `Provider "${descriptor.displayName}" does not support "${input.animationType}".`,
        400
      );
    }

    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `idem_${crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            projectId: input.projectId,
            contractId: contract.id,
            title: input.title.trim(),
            providerId: input.providerId,
            frameCount: input.frameCount ?? 6,
            fps: input.fps ?? 12,
            widthPx: input.widthPx ?? 64,
            heightPx: input.heightPx ?? 64,
            seed: input.seed ?? null,
            fixtureScenario: input.fixtureScenario ?? 'compliant',
            rigType3d: input.rigType3d ?? 'humanoid',
            rootMotionMode3d: input.rootMotionMode3d ?? 'in_place',
            durationSec3d: input.durationSec3d ?? null,
            character3dFixtureScenario: input.character3dFixtureScenario ?? 'compliant',
            nonce: uuidv4(),
          })
        )
        .digest('hex')
        .slice(0, 20)}`;

    // Duplicate submission prevention via idempotencyKey
    const existingJob = this.db.getAnimationJobByIdempotencyKey(idempotencyKey);
    if (existingJob) {
      const existingTask = this.db.getAnimationTask(existingJob.animationTaskId);
      if (existingTask) {
        return { task: existingTask, job: existingJob, deduplicated: true };
      }
      throw new AnimationEnforcementError(
        'DUPLICATE_JOB_SUBMISSION',
        `A generation job with idempotency key "${idempotencyKey}" already exists.`,
        409
      );
    }

    const frameCount = input.frameCount ?? 6;
    const fps = input.fps ?? 12;
    const widthPx = input.widthPx ?? 64;
    const heightPx = input.heightPx ?? 64;
    const loopEnabled = input.loopEnabled ?? true;
    const costQuote = provider.estimateCostUsd(frameCount, widthPx, heightPx);
    const budget = this.db.getOrCreateAnimationCostBudget(input.projectId);
    const effectiveJobLimit = input.costLimitUsd ?? contract.costLimitUsd ?? budget.perJobLimitUsd;

    const estimatedCost = costQuote.estimatedCostUsd;
    let initialStatus: AnimationTaskRecord['status'] = 'AWAITING_APPROVAL';
    let blockReason: string | null = null;

    if (!descriptor.configured) {
      initialStatus = 'BLOCKED';
      blockReason = `Provider "${descriptor.displayName}" is blocked by missing credentials (${descriptor.credentialEnvVar ?? 'provider config'}).`;
    } else if (estimatedCost !== null && estimatedCost > effectiveJobLimit) {
      initialStatus = 'COST_LIMIT_REACHED';
      blockReason = `Estimated job cost $${estimatedCost.toFixed(2)} exceeds per-job limit $${effectiveJobLimit.toFixed(2)}.`;
    } else if (
      estimatedCost !== null &&
      budget.totalEstimatedUsd + estimatedCost > budget.projectBudgetLimitUsd
    ) {
      initialStatus = 'COST_LIMIT_REACHED';
      blockReason = `Estimated job cost $${estimatedCost.toFixed(2)} would exceed project budget limit $${budget.projectBudgetLimitUsd.toFixed(2)}.`;
    }

    const now = new Date().toISOString();
    const task: AnimationTaskRecord = {
      id: `atask_${uuidv4().slice(0, 12)}`,
      projectId: input.projectId,
      animationProjectId: animProject.id,
      teamId: actor.teamId,
      userId: actor.memberId,
      agentId: input.agentId ?? null,
      assetId: contract.assetId,
      title: input.title.trim(),
      animationType: input.animationType,
      presetName: input.presetName ?? 'walk',
      contractId: contract.id,
      artBibleVersion: contract.artBibleVersion,
      profileId: contract.profileId,
      profileVersion: contract.profileVersion,
      recipeId: contract.recipeId,
      recipeVersion: contract.recipeVersion,
      characterId: contract.characterId,
      referenceIds: contract.referenceIds,
      referenceHashes: contract.referenceHashes,
      targetProviderId: descriptor.providerId,
      modelId: descriptor.modelId,
      frameCount,
      fps,
      widthPx,
      heightPx,
      loopEnabled,
      seed: input.seed ?? null,
      status: initialStatus,
      blockReason,
      createdAt: now,
      updatedAt: now,
    };

    const job: AnimationGenerationJobRecord = {
      id: `ajob_${uuidv4().slice(0, 12)}`,
      animationTaskId: task.id,
      projectId: input.projectId,
      teamId: actor.teamId,
      userId: actor.memberId,
      agentId: input.agentId ?? null,
      providerId: descriptor.providerId,
      modelId: descriptor.modelId,
      modelVersion: descriptor.modelVersion,
      idempotencyKey,
      requestParams: {
        presetName: task.presetName,
        frameCount,
        fps,
        widthPx,
        heightPx,
        loopEnabled,
        seed: task.seed,
        fixtureScenario:
          descriptor.isTestFixture && input.animationType === '2d_frame_by_frame'
            ? (input.fixtureScenario ?? 'compliant')
            : undefined,
        skeletalFixtureScenario:
          descriptor.isTestFixture && input.animationType === '2d_skeletal'
            ? (input.skeletalFixtureScenario ?? 'compliant')
            : undefined,
        rigType3d: input.animationType === '3d_character' ? (input.rigType3d ?? 'humanoid') : undefined,
        rootMotionMode3d:
          input.animationType === '3d_character' ? (input.rootMotionMode3d ?? 'in_place') : undefined,
        durationSec3d:
          input.animationType === '3d_character'
            ? (input.durationSec3d ?? Number((frameCount / Math.max(1, fps)).toFixed(3)))
            : undefined,
        character3dFixtureScenario:
          descriptor.isTestFixture && input.animationType === '3d_character'
            ? (input.character3dFixtureScenario ?? 'compliant')
            : undefined,
      },
      inputReferenceHashes: contract.referenceHashes,
      estimatedCostUsd: estimatedCost,
      actualCostUsd: null,
      costLimitUsd: effectiveJobLimit,
      costEstimateStatus: costQuote.costEstimateStatus,
      status: initialStatus,
      approvalStatus: 'awaiting_approval',
      approvedBy: null,
      approvedAt: null,
      providerRequestId: null,
      resultReferences: [],
      outputHashes: {},
      errorDetails: blockReason,
      retryHistory: [],
      cancellationState: 'none',
      isTestFixture: descriptor.isTestFixture,
      provenanceSource: descriptor.isTestFixture
        ? 'locally_recorded_processing_data'
        : 'confirmed_provider_data',
      submittedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertAnimationTask(task);
    this.db.upsertAnimationGenerationJob(job);

    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_task_created',
      `Created ${task.animationType} Animation Task "${task.title}" (${task.assetId}, provider=${descriptor.providerId}, status=${initialStatus})`,
      initialStatus === 'AWAITING_APPROVAL' ? 'info' : 'warning'
    );

    return { task, job, deduplicated: false };
  }

  public async approveAndExecuteJob(input: ApproveAnimationJobInput): Promise<{
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    version: AnimationAssetVersionRecord | null;
    validationRun: VisualConsistencyRunRecord | null;
  }> {
    this.assertHumanApproval(input.actorType, 'Animation Generation Job');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const job = this.db.getAnimationGenerationJob(input.jobId);
    if (!job || job.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation generation job not found.', 404);
    }
    const task = this.db.getAnimationTask(job.animationTaskId);
    if (!task) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Associated animation task not found.', 404);
    }

    if (input.decision === 'reject') {
      const now = new Date().toISOString();
      const rejectedJob: AnimationGenerationJobRecord = {
        ...job,
        approvalStatus: 'rejected',
        status: 'CANCELLED',
        approvedBy: actor.memberId,
        approvedAt: now,
        errorDetails: input.note?.trim() || 'Rejected by human reviewer.',
        updatedAt: now,
      };
      const rejectedTask: AnimationTaskRecord = {
        ...task,
        status: 'CANCELLED',
        blockReason: rejectedJob.errorDetails,
        updatedAt: now,
      };
      this.db.upsertAnimationGenerationJob(rejectedJob);
      this.db.upsertAnimationTask(rejectedTask);
      this.logTeamActivity(
        input.projectId,
        actor,
        'animation_job_rejected',
        `Rejected Animation Job ${job.id} (${task.assetId})`,
        'warning'
      );
      return { task: rejectedTask, job: rejectedJob, version: null, validationRun: null };
    }

    // Re-check contract validity right before execution (Art Bible change invalidation!)
    const contract = this.db.getAssetProductionContract(task.contractId);
    if (!contract || contract.approvalStatus !== 'approved') {
      const now = new Date().toISOString();
      const blockedJob: AnimationGenerationJobRecord = {
        ...job,
        status: 'BLOCKED',
        errorDetails: `Bound contract "${task.contractId}" is no longer approved (${contract?.approvalStatus ?? 'missing'}). Re-compile and re-approve before executing.`,
        updatedAt: now,
      };
      this.db.upsertAnimationGenerationJob(blockedJob);
      throw new AnimationEnforcementError('CONTRACT_NOT_APPROVED', blockedJob.errorDetails!, 409);
    }

    const provider = this.providerRegistry.getProvider(job.providerId);
    if (!provider) {
      throw new AnimationEnforcementError('PROVIDER_NOT_FOUND', `Provider "${job.providerId}" not found.`, 400);
    }
    const descriptor = provider.getDescriptor();
    if (!descriptor.configured) {
      const now = new Date().toISOString();
      const blockedJob: AnimationGenerationJobRecord = {
        ...job,
        status: 'BLOCKED',
        errorDetails: `Provider "${descriptor.displayName}" requires server-side ${descriptor.credentialEnvVar ?? 'credentials'}.`,
        updatedAt: now,
      };
      this.db.upsertAnimationGenerationJob(blockedJob);
      this.db.upsertAnimationTask({ ...task, status: 'BLOCKED', blockReason: blockedJob.errorDetails, updatedAt: now });
      throw new AnimationEnforcementError('PROVIDER_CREDENTIALS_MISSING', blockedJob.errorDetails!, 412);
    }

    // Re-verify per-job & project cost budget BEFORE submitting
    const budget = this.db.getOrCreateAnimationCostBudget(input.projectId);
    const estCost = job.estimatedCostUsd ?? 0;
    const perJobLimit = Math.min(job.costLimitUsd ?? budget.perJobLimitUsd, budget.perJobLimitUsd);
    if (estCost > perJobLimit || budget.totalEstimatedUsd + estCost > budget.projectBudgetLimitUsd) {
      const now = new Date().toISOString();
      const msg =
        estCost > perJobLimit
          ? `Job estimated cost $${estCost.toFixed(2)} exceeds per-job limit $${perJobLimit.toFixed(2)}.`
          : `Job estimated cost $${estCost.toFixed(2)} would exceed project budget $${budget.projectBudgetLimitUsd.toFixed(2)}.`;
      const limitedJob: AnimationGenerationJobRecord = {
        ...job,
        status: 'COST_LIMIT_REACHED',
        errorDetails: msg,
        updatedAt: now,
      };
      this.db.upsertAnimationGenerationJob(limitedJob);
      this.db.upsertAnimationTask({ ...task, status: 'COST_LIMIT_REACHED', blockReason: msg, updatedAt: now });
      throw new AnimationEnforcementError('COST_LIMIT_REACHED', msg, 402);
    }

    const approvedAt = new Date().toISOString();
    let workingJob: AnimationGenerationJobRecord = {
      ...job,
      approvalStatus: 'approved',
      approvedBy: actor.memberId,
      approvedAt,
      status: 'SUBMITTING',
      submittedAt: approvedAt,
      errorDetails: null,
      updatedAt: approvedAt,
    };
    this.db.upsertAnimationGenerationJob(workingJob);
    this.db.upsertAnimationTask({ ...task, status: 'SUBMITTING', blockReason: null, updatedAt: approvedAt });

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const rawDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', task.id, 'raw', job.id)
    );

    // Resolve Art Bible & character palette hexes for provider / fixture
    const artBibleVersion = this.getRequiredArtBibleVersion(input.projectId, task.artBibleVersion);
    const character = task.characterId ? this.db.getCharacterProfile(task.characterId) : null;
    const paletteHexes = [
      ...artBibleVersion.sections.colorAndLighting.primaryPalette,
      ...artBibleVersion.sections.colorAndLighting.secondaryPalette,
      ...artBibleVersion.sections.colorAndLighting.accentColors,
      ...(character?.colorPalette ?? []),
    ];

    try {
      const providerOutput = await provider.submitAndDownloadRawFrames({
        jobId: job.id,
        assetId: task.assetId,
        promptInstructions: contract.compiledPackage.promptInstructions,
        negativePromptInstructions: contract.compiledPackage.negativePromptInstructions,
        frameCount: task.frameCount,
        widthPx: task.widthPx,
        heightPx: task.heightPx,
        seed: task.seed,
        paletteHexes,
        fixtureScenario: (job.requestParams.fixtureScenario as FixtureVisualScenario | undefined) ?? 'compliant',
        rawOutputDir: rawDir,
        allowedStorageRoot: projectStorageRoot,
      });

      // Update cost budget tracking
      this.db.upsertAnimationCostBudget({
        ...budget,
        totalEstimatedUsd: Number((budget.totalEstimatedUsd + (job.estimatedCostUsd ?? 0)).toFixed(4)),
        totalActualUsd: Number((budget.totalActualUsd + (providerOutput.actualCostUsd ?? 0)).toFixed(4)),
        updatedBy: actor.memberId,
        updatedAt: new Date().toISOString(),
      });

      workingJob = {
        ...workingJob,
        status: 'POST_PROCESSING',
        providerRequestId: providerOutput.providerRequestId,
        resultReferences: providerOutput.resultReferences,
        outputHashes: providerOutput.outputHashes,
        actualCostUsd: providerOutput.actualCostUsd,
        provenanceSource: providerOutput.provenanceSource,
        updatedAt: new Date().toISOString(),
      };
      this.db.upsertAnimationGenerationJob(workingJob);

      // Local Deterministic Asset Processing Pipeline (2D Frame-by-Frame vs 2D Skeletal)
      const existingVersions = this.db.listVersionsForAnimationTask(task.id);
      const nextRev = existingVersions.length + 1;
      const versionId = `aver_${uuidv4().slice(0, 12)}`;
      const processedDir = ensurePathInsideRoot(
        projectStorageRoot,
        path.join(projectStorageRoot, 'tasks', task.id, 'versions', `rev_${nextRev}_${versionId}`)
      );

      let version: AnimationAssetVersionRecord;

      if (task.animationType === '2d_skeletal') {
        const skelOut = Skeletal2DEngine.buildInitialSkeletalAsset({
          allowedStorageRoot: projectStorageRoot,
          processedDir,
          projectId: input.projectId,
          animationTaskId: task.id,
          assetVersionId: versionId,
          assetId: task.assetId,
          presetName: task.presetName,
          fps: task.fps,
          frameCount: task.frameCount,
          widthPx: task.widthPx,
          heightPx: task.heightPx,
          loopEnabled: task.loopEnabled,
          paletteHexes,
          visualAssetSource: providerOutput.isTestFixture
            ? 'non_production_test_fixture'
            : 'local_structured_authoring',
          createdBy: actor.memberId,
          poseReferences: task.referenceIds,
          skeletalFixtureScenario:
            (job.requestParams.skeletalFixtureScenario as SkeletalFixtureScenario | undefined) ?? 'compliant',
        });

        version = {
          id: versionId,
          animationTaskId: task.id,
          generationJobId: job.id,
          projectId: input.projectId,
          teamId: actor.teamId,
          assetId: task.assetId,
          revisionNumber: nextRev,
          parentVersionId: existingVersions.length > 0 ? existingVersions[existingVersions.length - 1].id : null,
          artBibleVersion: task.artBibleVersion,
          profileId: task.profileId,
          profileVersion: task.profileVersion,
          recipeId: task.recipeId,
          recipeVersion: task.recipeVersion,
          contractId: task.contractId,
          providerId: job.providerId,
          modelId: job.modelId,
          rawOutputDir: path.relative(projectStorageRoot, rawDir).replace(/\\/g, '/'),
          processedOutputDir: path.relative(projectStorageRoot, processedDir).replace(/\\/g, '/'),
          rawFiles: skelOut.rawFiles,
          frames: skelOut.previewFrames,
          spritesheetPath: skelOut.previewSpritesheetPath,
          spritesheetSha256: skelOut.previewSpritesheetSha256,
          metadataPath: skelOut.metadataPath,
          metadataSha256: skelOut.metadataSha256,
          widthPx: task.widthPx,
          heightPx: task.heightPx,
          frameCount: skelOut.previewFrames.length,
          fps: task.fps,
          loopEnabled: task.loopEnabled,
          pivotX: 0.5,
          pivotY: 0,
          reviewStatus: 'pending_review',
          reviewedBy: null,
          reviewNote: null,
          reviewedAt: null,
          isTestFixture: providerOutput.isTestFixture,
          createdBy: actor.memberId,
          createdAt: new Date().toISOString(),
        };

        this.db.upsertAnimationAssetVersion(version);
        this.db.upsertSkeletal2DRig(skelOut.rig);
        this.db.upsertSkeletal2DClip(skelOut.clip);
        for (const op of skelOut.operations) {
          this.db.insertAssetProcessingOperation(op);
        }
      } else if (task.animationType === '3d_character') {
        const rigType3d = (job.requestParams.rigType3d as Character3DRigType | undefined) ?? 'humanoid';
        const rootMotionMode3d =
          (job.requestParams.rootMotionMode3d as Character3DRootMotionMode | undefined) ?? 'in_place';
        const durationSec3d =
          typeof job.requestParams.durationSec3d === 'number' && job.requestParams.durationSec3d > 0
            ? job.requestParams.durationSec3d
            : Math.max(0.5, Number((task.frameCount / Math.max(1, task.fps)).toFixed(3)));
        const char3dOut = this.character3dEngine.buildInitialCharacter3DAsset({
          allowedStorageRoot: projectStorageRoot,
          rawDir,
          processedDir,
          projectId: input.projectId,
          animationTaskId: task.id,
          assetVersionId: versionId,
          assetId: task.assetId,
          presetName: task.presetName,
          rigType: rigType3d,
          rootMotionMode: rootMotionMode3d,
          fps: task.fps,
          durationSec: durationSec3d,
          frameCount: task.frameCount,
          widthPx: task.widthPx,
          heightPx: task.heightPx,
          loopEnabled: task.loopEnabled,
          paletteHexes,
          motionSource: providerOutput.isTestFixture
            ? 'non_production_test_fixture'
            : 'local_structured_text_to_motion',
          promptSummary: `${task.title} (${task.presetName}, ${rigType3d})`,
          characterReferences: task.referenceIds,
          createdBy: actor.memberId,
          character3dFixtureScenario:
            (job.requestParams.character3dFixtureScenario as Character3DFixtureScenario | undefined) ?? 'compliant',
        });

        version = {
          id: versionId,
          animationTaskId: task.id,
          generationJobId: job.id,
          projectId: input.projectId,
          teamId: actor.teamId,
          assetId: task.assetId,
          revisionNumber: nextRev,
          parentVersionId: existingVersions.length > 0 ? existingVersions[existingVersions.length - 1].id : null,
          artBibleVersion: task.artBibleVersion,
          profileId: task.profileId,
          profileVersion: task.profileVersion,
          recipeId: task.recipeId,
          recipeVersion: task.recipeVersion,
          contractId: task.contractId,
          providerId: job.providerId,
          modelId: job.modelId,
          rawOutputDir: path.relative(projectStorageRoot, rawDir).replace(/\\/g, '/'),
          processedOutputDir: path.relative(projectStorageRoot, processedDir).replace(/\\/g, '/'),
          rawFiles: char3dOut.rawFiles,
          frames: char3dOut.previewFrames,
          spritesheetPath: char3dOut.previewSpritesheetPath,
          spritesheetSha256: char3dOut.previewSpritesheetSha256,
          metadataPath: char3dOut.metadataPath,
          metadataSha256: char3dOut.metadataSha256,
          widthPx: task.widthPx,
          heightPx: task.heightPx,
          frameCount: char3dOut.previewFrames.length,
          fps: task.fps,
          loopEnabled: task.loopEnabled,
          pivotX: 0.5,
          pivotY: 0,
          reviewStatus: 'pending_review',
          reviewedBy: null,
          reviewNote: null,
          reviewedAt: null,
          isTestFixture: providerOutput.isTestFixture,
          createdBy: actor.memberId,
          createdAt: new Date().toISOString(),
        };

        this.db.upsertAnimationAssetVersion(version);
        this.db.upsertCharacter3DSkeleton(char3dOut.skeleton);
        this.db.upsertCharacter3DMotionClip(char3dOut.clip);
        for (const op of char3dOut.operations) {
          this.db.insertAssetProcessingOperation(op);
        }
      } else {
        const processed = this.pipeline.processRawFrames({
          projectId: input.projectId,
          animationTaskId: task.id,
          assetVersionId: versionId,
          assetId: task.assetId,
          allowedStorageRoot: projectStorageRoot,
          rawDir,
          processedDir,
          targetWidthPx: task.widthPx,
          targetHeightPx: task.heightPx,
          fps: task.fps,
          loopEnabled: task.loopEnabled,
          pivotX: 0.5,
          pivotY: 0,
          executedBy: actor.memberId,
        });

        version = {
          id: versionId,
          animationTaskId: task.id,
          generationJobId: job.id,
          projectId: input.projectId,
          teamId: actor.teamId,
          assetId: task.assetId,
          revisionNumber: nextRev,
          parentVersionId: existingVersions.length > 0 ? existingVersions[existingVersions.length - 1].id : null,
          artBibleVersion: task.artBibleVersion,
          profileId: task.profileId,
          profileVersion: task.profileVersion,
          recipeId: task.recipeId,
          recipeVersion: task.recipeVersion,
          contractId: task.contractId,
          providerId: job.providerId,
          modelId: job.modelId,
          rawOutputDir: path.relative(projectStorageRoot, rawDir).replace(/\\/g, '/'),
          processedOutputDir: path.relative(projectStorageRoot, processedDir).replace(/\\/g, '/'),
          rawFiles: processed.rawFiles,
          frames: processed.frames,
          spritesheetPath: processed.spritesheetPath,
          spritesheetSha256: processed.spritesheetSha256,
          metadataPath: processed.metadataPath,
          metadataSha256: processed.metadataSha256,
          widthPx: task.widthPx,
          heightPx: task.heightPx,
          frameCount: processed.frames.length,
          fps: task.fps,
          loopEnabled: task.loopEnabled,
          pivotX: 0.5,
          pivotY: 0,
          reviewStatus: 'pending_review',
          reviewedBy: null,
          reviewNote: null,
          reviewedAt: null,
          isTestFixture: providerOutput.isTestFixture,
          createdBy: actor.memberId,
          createdAt: new Date().toISOString(),
        };

        this.db.upsertAnimationAssetVersion(version);
        for (const op of processed.operations) {
          this.db.insertAssetProcessingOperation(op);
        }
      }

      // Automatically run real Visual Consistency Validation on the generated files
      const validationRun = this.runVisualConsistencyValidation({
        projectId: input.projectId,
        assetVersionId: version.id,
        actorMemberId: actor.memberId,
      });

      const finalStatus: AnimationGenerationJobRecord['status'] = validationRun.canApprove
        ? 'AWAITING_REVIEW'
        : 'BLOCKED';
      const finalBlockReason = validationRun.canApprove
        ? null
        : `Visual consistency validation blocked approval: ${validationRun.blockingReasons.join('; ')}`;

      workingJob = {
        ...workingJob,
        status: finalStatus,
        errorDetails: finalBlockReason,
        updatedAt: new Date().toISOString(),
      };
      const updatedTask: AnimationTaskRecord = {
        ...task,
        status: finalStatus,
        blockReason: finalBlockReason,
        updatedAt: new Date().toISOString(),
      };
      this.db.upsertAnimationGenerationJob(workingJob);
      this.db.upsertAnimationTask(updatedTask);

      this.logTeamActivity(
        input.projectId,
        actor,
        'animation_generation_processed',
        `Processed ${task.assetId} rev ${version.revisionNumber} via ${job.providerId}${job.isTestFixture ? ' (test fixture)' : ''}; validation=${validationRun.overallStatus}`,
        validationRun.canApprove ? 'success' : 'warning'
      );

      return { task: updatedTask, job: workingJob, version, validationRun };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failedAt = new Date().toISOString();
      workingJob = {
        ...workingJob,
        status: 'FAILED',
        errorDetails: msg,
        retryHistory: [
          ...workingJob.retryHistory,
          { attempt: workingJob.retryHistory.length + 1, timestamp: failedAt, reason: msg },
        ],
        updatedAt: failedAt,
      };
      this.db.upsertAnimationGenerationJob(workingJob);
      this.db.upsertAnimationTask({ ...task, status: 'FAILED', blockReason: msg, updatedAt: failedAt });
      throw err;
    }
  }

  public async cancelJob(input: CancelAnimationJobInput): Promise<AnimationGenerationJobRecord> {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const job = this.db.getAnimationGenerationJob(input.jobId);
    if (!job || job.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation generation job not found.', 404);
    }

    const provider = this.providerRegistry.getProvider(job.providerId);
    let cancellationState: AnimationGenerationJobRecord['cancellationState'] = 'local_cancelled';
    let detail = input.reason?.trim() || 'Cancelled locally by user.';

    if (provider && job.providerRequestId) {
      const remoteResult = await provider.cancelRemoteJob(job.providerRequestId);
      cancellationState = remoteResult.cancelledRemotely ? 'confirmed_remote_cancelled' : 'local_cancelled';
      detail = `${detail} (${remoteResult.detail})`;
    }

    const now = new Date().toISOString();
    const updated: AnimationGenerationJobRecord = {
      ...job,
      status: 'CANCELLED',
      cancellationState,
      errorDetails: detail,
      updatedAt: now,
    };
    this.db.upsertAnimationGenerationJob(updated);
    const task = this.db.getAnimationTask(job.animationTaskId);
    if (task) {
      this.db.upsertAnimationTask({ ...task, status: 'CANCELLED', blockReason: detail, updatedAt: now });
    }
    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_job_cancelled',
      `Cancelled Animation Job ${job.id} (${cancellationState})`,
      'warning'
    );
    return updated;
  }

  /**
   * Operation Replay (Section 20.4): Re-runs deterministic local processing from preserved raw source files
   * into a new immutable asset revision WITHOUT calling any cloud generation provider.
   */
  public replayProcessing(input: ReplayAnimationProcessingInput): {
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const sourceVersion = this.db.getAnimationAssetVersion(input.sourceVersionId);
    if (!sourceVersion || sourceVersion.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Source animation asset version not found.', 404);
    }
    const task = this.db.getAnimationTask(sourceVersion.animationTaskId);
    if (!task) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Associated animation task not found.', 404);
    }

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const rawDirAbs = ensurePathInsideRoot(
      projectStorageRoot,
      path.resolve(projectStorageRoot, sourceVersion.rawOutputDir)
    );
    if (!fs.existsSync(rawDirAbs)) {
      throw new AnimationEnforcementError(
        'NOT_FOUND',
        'Preserved immutable raw source directory is missing; Operation Replay cannot proceed.',
        404
      );
    }

    const existingOps = this.db.listAssetProcessingOperations(input.projectId, sourceVersion.id);
    const sourceOpId = existingOps[0]?.id ?? null;

    const existingVersions = this.db.listVersionsForAnimationTask(task.id);
    const nextRev = existingVersions.length + 1;
    const newVersionId = `aver_${uuidv4().slice(0, 12)}`;
    const newProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', task.id, 'versions', `rev_${nextRev}_${newVersionId}`)
    );

    const widthPx = input.targetWidthPx ?? sourceVersion.widthPx;
    const heightPx = input.targetHeightPx ?? sourceVersion.heightPx;
    const fps = input.fps ?? sourceVersion.fps;
    const loopEnabled = input.loopEnabled ?? sourceVersion.loopEnabled;
    const pivotX = input.pivotX ?? sourceVersion.pivotX;
    const pivotY = input.pivotY ?? sourceVersion.pivotY;

    const processed = this.pipeline.processRawFrames({
      projectId: input.projectId,
      animationTaskId: task.id,
      assetVersionId: newVersionId,
      assetId: sourceVersion.assetId,
      allowedStorageRoot: projectStorageRoot,
      rawDir: rawDirAbs,
      processedDir: newProcessedDir,
      targetWidthPx: widthPx,
      targetHeightPx: heightPx,
      fps,
      loopEnabled,
      pivotX,
      pivotY,
      removeBackgroundColorHex: input.removeBackgroundColorHex ?? null,
      executedBy: actor.memberId,
      replayedFromOperationId: sourceOpId,
    });

    const newVersion: AnimationAssetVersionRecord = {
      ...sourceVersion,
      id: newVersionId,
      revisionNumber: nextRev,
      parentVersionId: sourceVersion.id,
      processedOutputDir: path.relative(projectStorageRoot, newProcessedDir).replace(/\\/g, '/'),
      rawFiles: processed.rawFiles,
      frames: processed.frames,
      spritesheetPath: processed.spritesheetPath,
      spritesheetSha256: processed.spritesheetSha256,
      metadataPath: processed.metadataPath,
      metadataSha256: processed.metadataSha256,
      widthPx,
      heightPx,
      frameCount: processed.frames.length,
      fps,
      loopEnabled,
      pivotX,
      pivotY,
      reviewStatus: 'pending_review',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdBy: actor.memberId,
      createdAt: new Date().toISOString(),
    };

    this.db.upsertAnimationAssetVersion(newVersion);
    for (const op of processed.operations) {
      this.db.insertAssetProcessingOperation(op);
    }

    const validationRun = this.runVisualConsistencyValidation({
      projectId: input.projectId,
      assetVersionId: newVersion.id,
      actorMemberId: actor.memberId,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_processing_replayed',
      `Replayed local processing for ${newVersion.assetId} into rev ${newVersion.revisionNumber} (zero cloud calls)`,
      'info'
    );

    return { version: newVersion, validationRun };
  }

  /**
   * Frame-Level Revision (Section 13.1): Adjusts a selected frame into a NEW immutable revision,
   * never silently overwriting any existing or approved revision.
   */
  public createFrameRevision(input: CreateFrameRevisionInput): {
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const sourceVersion = this.db.getAnimationAssetVersion(input.sourceVersionId);
    if (!sourceVersion || sourceVersion.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Source animation asset version not found.', 404);
    }

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const sourceProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.resolve(projectStorageRoot, sourceVersion.processedOutputDir)
    );

    const existingVersions = this.db.listVersionsForAnimationTask(sourceVersion.animationTaskId);
    const nextRev = existingVersions.length + 1;
    const newVersionId = `aver_${uuidv4().slice(0, 12)}`;
    const newProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', sourceVersion.animationTaskId, 'versions', `rev_${nextRev}_${newVersionId}`)
    );

    const revised = this.pipeline.applyFrameRevision({
      projectId: input.projectId,
      animationTaskId: sourceVersion.animationTaskId,
      sourceAssetVersionId: sourceVersion.id,
      newAssetVersionId: newVersionId,
      assetId: sourceVersion.assetId,
      allowedStorageRoot: projectStorageRoot,
      sourceProcessedDir,
      sourceFrames: sourceVersion.frames,
      newProcessedDir,
      frameIndex: input.frameIndex,
      offsetX: input.offsetX ?? 0,
      offsetY: input.offsetY ?? 0,
      tintHex: input.tintHex ?? null,
      widthPx: sourceVersion.widthPx,
      heightPx: sourceVersion.heightPx,
      fps: sourceVersion.fps,
      loopEnabled: sourceVersion.loopEnabled,
      pivotX: sourceVersion.pivotX,
      pivotY: sourceVersion.pivotY,
      adjustmentNote: input.adjustmentNote,
      executedBy: actor.memberId,
    });

    const newVersion: AnimationAssetVersionRecord = {
      ...sourceVersion,
      id: newVersionId,
      revisionNumber: nextRev,
      parentVersionId: sourceVersion.id,
      processedOutputDir: path.relative(projectStorageRoot, newProcessedDir).replace(/\\/g, '/'),
      frames: revised.frames,
      spritesheetPath: revised.spritesheetPath,
      spritesheetSha256: revised.spritesheetSha256,
      metadataPath: revised.metadataPath,
      metadataSha256: revised.metadataSha256,
      reviewStatus: 'pending_review',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdBy: actor.memberId,
      createdAt: new Date().toISOString(),
    };

    this.db.upsertAnimationAssetVersion(newVersion);
    for (const op of revised.operations) {
      this.db.insertAssetProcessingOperation(op);
    }

    const validationRun = this.runVisualConsistencyValidation({
      projectId: input.projectId,
      assetVersionId: newVersion.id,
      actorMemberId: actor.memberId,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_frame_revision_created',
      `Created rev ${newVersion.revisionNumber} of ${newVersion.assetId} (frame #${input.frameIndex} revised; prior rev ${sourceVersion.revisionNumber} preserved)`,
      'info'
    );

    return { version: newVersion, validationRun };
  }

  /**
   * 2D Skeletal Motion / Layer Revision (Module B — Phase 5):
   * Applies keyframe and/or character-layer edits into a NEW immutable version + rig + clip,
   * preserving all prior versions and triggering fresh Visual Consistency + Topology validation.
   */
  public createSkeletalClipRevision(input: EditSkeletalClipRevisionInput): {
    version: AnimationAssetVersionRecord;
    rig: Skeletal2DRigRecord;
    clip: Skeletal2DClipRecord;
    validationRun: VisualConsistencyRunRecord;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const sourceVersion = this.db.getAnimationAssetVersion(input.sourceVersionId);
    if (!sourceVersion || sourceVersion.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Source animation asset version not found.', 404);
    }
    const sourceRig = this.db.getSkeletal2DRigByVersion(sourceVersion.id);
    const sourceClip = this.db.getSkeletal2DClipByVersion(sourceVersion.id);
    if (!sourceRig || !sourceClip) {
      throw new AnimationEnforcementError(
        'INVALID_INPUT',
        `Asset version "${sourceVersion.id}" does not have structured 2D skeletal rig/clip data.`,
        400
      );
    }

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const existingVersions = this.db.listVersionsForAnimationTask(sourceVersion.animationTaskId);
    const nextRev = existingVersions.length + 1;
    const newVersionId = `aver_${uuidv4().slice(0, 12)}`;
    const newProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', sourceVersion.animationTaskId, 'versions', `rev_${nextRev}_${newVersionId}`)
    );

    const revised = Skeletal2DEngine.applySkeletalClipRevision({
      allowedStorageRoot: projectStorageRoot,
      processedDir: newProcessedDir,
      sourceRig,
      sourceClip,
      newAssetVersionId: newVersionId,
      newRigVersion: sourceRig.rigVersion + 1,
      frameCount: sourceVersion.frameCount,
      input,
    });

    const newVersion: AnimationAssetVersionRecord = {
      ...sourceVersion,
      id: newVersionId,
      revisionNumber: nextRev,
      parentVersionId: sourceVersion.id,
      processedOutputDir: path.relative(projectStorageRoot, newProcessedDir).replace(/\\/g, '/'),
      rawFiles: revised.rawFiles,
      frames: revised.previewFrames,
      spritesheetPath: revised.previewSpritesheetPath,
      spritesheetSha256: revised.previewSpritesheetSha256,
      metadataPath: revised.metadataPath,
      metadataSha256: revised.metadataSha256,
      fps: revised.clip.fps,
      loopEnabled: revised.clip.loopEnabled,
      frameCount: revised.previewFrames.length,
      reviewStatus: 'pending_review',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdBy: actor.memberId,
      createdAt: new Date().toISOString(),
    };

    this.db.upsertAnimationAssetVersion(newVersion);
    this.db.upsertSkeletal2DRig(revised.rig);
    this.db.upsertSkeletal2DClip(revised.clip);
    for (const op of revised.operations) {
      this.db.insertAssetProcessingOperation(op);
    }

    const validationRun = this.runVisualConsistencyValidation({
      projectId: input.projectId,
      assetVersionId: newVersion.id,
      actorMemberId: actor.memberId,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      'skeletal_2d_revision_created',
      `Created 2D skeletal rev ${newVersion.revisionNumber} of ${newVersion.assetId} (rig v${revised.rig.rigVersion}; prior rev ${sourceVersion.revisionNumber} preserved)`,
      validationRun.canApprove ? 'info' : 'warning'
    );

    return {
      version: newVersion,
      rig: revised.rig,
      clip: revised.clip,
      validationRun,
    };
  }

  /**
   * 3D Character Motion Revision (Module C — Phase 6):
   * Applies 3D keyframe rotation/position/root-motion edits into a NEW immutable asset revision,
   * preserving all prior revisions and triggering fresh 3D validation.
   */
  public createCharacter3DClipRevision(input: EditCharacter3DClipRevisionInput): {
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    validationRun: VisualConsistencyRunRecord;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const sourceVersion = this.db.getAnimationAssetVersion(input.sourceVersionId);
    if (!sourceVersion || sourceVersion.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Source animation asset version not found.', 404);
    }
    const sourceSkeleton = this.db.getCharacter3DSkeletonByVersion(sourceVersion.id);
    const sourceClip = this.db.getCharacter3DMotionClipByVersion(sourceVersion.id);
    if (!sourceSkeleton || !sourceClip) {
      throw new AnimationEnforcementError(
        'INVALID_INPUT',
        `Asset version "${sourceVersion.id}" does not have structured 3D character skeleton/motion clip data.`,
        400
      );
    }

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const rawDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.resolve(projectStorageRoot, sourceVersion.rawOutputDir)
    );
    const existingVersions = this.db.listVersionsForAnimationTask(sourceVersion.animationTaskId);
    const nextRev = existingVersions.length + 1;
    const newVersionId = `aver_${uuidv4().slice(0, 12)}`;
    const newProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', sourceVersion.animationTaskId, 'versions', `rev_${nextRev}_${newVersionId}`)
    );

    const artBibleVersion = this.getRequiredArtBibleVersion(input.projectId, sourceVersion.artBibleVersion);
    const paletteHexes = [
      ...artBibleVersion.sections.colorAndLighting.primaryPalette,
      ...artBibleVersion.sections.colorAndLighting.secondaryPalette,
      ...artBibleVersion.sections.colorAndLighting.accentColors,
    ];

    const revised = this.character3dEngine.applyCharacter3DMotionRevision({
      allowedStorageRoot: projectStorageRoot,
      rawDir,
      processedDir: newProcessedDir,
      sourceSkeleton,
      sourceClip,
      newAssetVersionId: newVersionId,
      input,
      widthPx: sourceVersion.widthPx,
      heightPx: sourceVersion.heightPx,
      frameCount: sourceVersion.frameCount,
      paletteHexes,
    });

    const newVersion: AnimationAssetVersionRecord = {
      ...sourceVersion,
      id: newVersionId,
      revisionNumber: nextRev,
      parentVersionId: sourceVersion.id,
      processedOutputDir: path.relative(projectStorageRoot, newProcessedDir).replace(/\\/g, '/'),
      rawFiles: revised.rawFiles,
      frames: revised.previewFrames,
      spritesheetPath: revised.previewSpritesheetPath,
      spritesheetSha256: revised.previewSpritesheetSha256,
      metadataPath: revised.metadataPath,
      metadataSha256: revised.metadataSha256,
      fps: revised.clip.fps,
      loopEnabled: revised.clip.loopEnabled,
      frameCount: revised.previewFrames.length,
      reviewStatus: 'pending_review',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdBy: actor.memberId,
      createdAt: new Date().toISOString(),
    };

    this.db.upsertAnimationAssetVersion(newVersion);
    this.db.upsertCharacter3DSkeleton(revised.skeleton);
    this.db.upsertCharacter3DMotionClip(revised.clip);
    for (const op of revised.operations) {
      this.db.insertAssetProcessingOperation(op);
    }

    const validationRun = this.runVisualConsistencyValidation({
      projectId: input.projectId,
      assetVersionId: newVersion.id,
      actorMemberId: actor.memberId,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      'character_3d_revision_created',
      `Created 3D character rev ${newVersion.revisionNumber} of ${newVersion.assetId} (skeleton v${revised.skeleton.skeletonVersion}, rootMotion=${revised.clip.rootMotionMode}; prior rev ${sourceVersion.revisionNumber} preserved)`,
      validationRun.canApprove ? 'info' : 'warning'
    );

    return {
      version: newVersion,
      skeleton: revised.skeleton,
      clip: revised.clip,
      validationRun,
    };
  }

  /**
   * 3D Character Motion Retargeting (Module C — Phase 6):
   * Maps animated tracks from a source skeleton onto a target rig ('humanoid' or 'generic')
   * into a NEW immutable asset revision with an explicit RetargetingReport. Never assumes arbitrary compatibility.
   */
  public retargetCharacter3DClip(input: RetargetCharacter3DClipInput): {
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    retargetingReport: Character3DRetargetingReport;
    validationRun: VisualConsistencyRunRecord;
  } {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const sourceVersion = this.db.getAnimationAssetVersion(input.sourceVersionId);
    if (!sourceVersion || sourceVersion.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Source animation asset version not found.', 404);
    }
    const sourceSkeleton = this.db.getCharacter3DSkeletonByVersion(sourceVersion.id);
    const sourceClip = this.db.getCharacter3DMotionClipByVersion(sourceVersion.id);
    if (!sourceSkeleton || !sourceClip) {
      throw new AnimationEnforcementError(
        'INVALID_INPUT',
        `Asset version "${sourceVersion.id}" does not have structured 3D character skeleton/motion clip data.`,
        400
      );
    }

    const projectStorageRoot = this.getProjectArtifactRoot(input.projectId);
    const rawDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.resolve(projectStorageRoot, sourceVersion.rawOutputDir)
    );
    const existingVersions = this.db.listVersionsForAnimationTask(sourceVersion.animationTaskId);
    const nextRev = existingVersions.length + 1;
    const newVersionId = `aver_${uuidv4().slice(0, 12)}`;
    const newProcessedDir = ensurePathInsideRoot(
      projectStorageRoot,
      path.join(projectStorageRoot, 'tasks', sourceVersion.animationTaskId, 'versions', `rev_${nextRev}_${newVersionId}`)
    );

    const artBibleVersion = this.getRequiredArtBibleVersion(input.projectId, sourceVersion.artBibleVersion);
    const paletteHexes = [
      ...artBibleVersion.sections.colorAndLighting.primaryPalette,
      ...artBibleVersion.sections.colorAndLighting.secondaryPalette,
      ...artBibleVersion.sections.colorAndLighting.accentColors,
    ];

    const retargeted = this.character3dEngine.retargetCharacter3DClip({
      allowedStorageRoot: projectStorageRoot,
      rawDir,
      processedDir: newProcessedDir,
      sourceSkeleton,
      sourceClip,
      newAssetVersionId: newVersionId,
      input,
      widthPx: sourceVersion.widthPx,
      heightPx: sourceVersion.heightPx,
      frameCount: sourceVersion.frameCount,
      paletteHexes,
    });

    const newVersion: AnimationAssetVersionRecord = {
      ...sourceVersion,
      id: newVersionId,
      revisionNumber: nextRev,
      parentVersionId: sourceVersion.id,
      processedOutputDir: path.relative(projectStorageRoot, newProcessedDir).replace(/\\/g, '/'),
      rawFiles: retargeted.rawFiles,
      frames: retargeted.previewFrames,
      spritesheetPath: retargeted.previewSpritesheetPath,
      spritesheetSha256: retargeted.previewSpritesheetSha256,
      metadataPath: retargeted.metadataPath,
      metadataSha256: retargeted.metadataSha256,
      fps: retargeted.clip.fps,
      loopEnabled: retargeted.clip.loopEnabled,
      frameCount: retargeted.previewFrames.length,
      reviewStatus: 'pending_review',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdBy: actor.memberId,
      createdAt: new Date().toISOString(),
    };

    this.db.upsertAnimationAssetVersion(newVersion);
    this.db.upsertCharacter3DSkeleton(retargeted.skeleton);
    this.db.upsertCharacter3DMotionClip(retargeted.clip);
    for (const op of retargeted.operations) {
      this.db.insertAssetProcessingOperation(op);
    }

    const validationRun = this.runVisualConsistencyValidation({
      projectId: input.projectId,
      assetVersionId: newVersion.id,
      actorMemberId: actor.memberId,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      'character_3d_retargeted',
      `Retargeted ${newVersion.assetId} (${sourceSkeleton.rigType} -> ${retargeted.skeleton.rigType}) into rev ${newVersion.revisionNumber}: compatible=${String(retargeted.clip.retargetingReport.compatible)}`,
      retargeted.clip.retargetingReport.compatible ? 'info' : 'warning'
    );

    return {
      version: newVersion,
      skeleton: retargeted.skeleton,
      clip: retargeted.clip,
      retargetingReport: retargeted.clip.retargetingReport,
      validationRun,
    };
  }

  public runVisualConsistencyValidation(input: RunVisualConsistencyInput): VisualConsistencyRunRecord {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const version = this.db.getAnimationAssetVersion(input.assetVersionId);
    if (!version || version.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation asset version not found.', 404);
    }
    const task = this.db.getAnimationTask(version.animationTaskId);
    if (!task) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Associated animation task not found.', 404);
    }
    const artBibleVersion = this.getRequiredArtBibleVersion(input.projectId, version.artBibleVersion);
    const profile = this.db.getArtDirectionProfile(version.profileId);
    if (!profile) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Bound Art Direction Production Profile not found.', 404);
    }

    const character = task.characterId ? this.db.getCharacterProfile(task.characterId) : null;
    const allRefs = this.db.listReferenceAssets(input.projectId);
    const boundRefs =
      task.referenceIds.length > 0
        ? allRefs.filter((r) => task.referenceIds.includes(r.id))
        : allRefs.filter((r) => r.approvalStatus === 'approved');

    const skeletalRig = this.db.getSkeletal2DRigByVersion(version.id);
    const skeletalClip = this.db.getSkeletal2DClipByVersion(version.id);
    const character3dSkeleton = this.db.getCharacter3DSkeletonByVersion(version.id);
    const character3dClip = this.db.getCharacter3DMotionClipByVersion(version.id);

    const run = this.validator.validate({
      projectId: input.projectId,
      projectRootPath: this.resolveUnityProjectRoot(input.projectId),
      allowedStorageRoot: this.getProjectArtifactRoot(input.projectId),
      task,
      version,
      artBibleVersion,
      profile,
      character,
      references: boundRefs,
      referencePngOverridePath: input.referenceVersionPathOverride ?? null,
      skeletalRig,
      skeletalClip,
      character3dSkeleton,
      character3dClip,
      executedBy: actor.memberId,
    });

    this.db.insertVisualConsistencyRun(run);
    this.logTeamActivity(
      input.projectId,
      actor,
      'visual_consistency_validated',
      `Validated ${version.assetId} rev ${version.revisionNumber}: ${run.overallStatus} (canApprove=${String(run.canApprove)})`,
      run.canApprove ? 'info' : 'warning'
    );
    return run;
  }

  public reviewAnimationVersion(input: ReviewAnimationVersionInput): AnimationAssetVersionRecord {
    this.assertHumanApproval(input.actorType, 'Animation Asset Version');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const version = this.db.getAnimationAssetVersion(input.assetVersionId);
    if (!version || version.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation asset version not found.', 404);
    }

    if (input.decision === 'approved') {
      const runs = this.db.listVisualConsistencyRuns(input.projectId, version.id);
      const latestRun = runs[0];
      if (!latestRun) {
        throw new AnimationEnforcementError(
          'VALIDATION_REQUIRED_OR_BLOCKED',
          'Cannot approve asset version before Visual Consistency Validation has been executed.',
          409
        );
      }
      if (!latestRun.canApprove) {
        throw new AnimationEnforcementError(
          'VALIDATION_REQUIRED_OR_BLOCKED',
          `Approval blocked by critical validation failure(s): ${latestRun.blockingReasons.join('; ')}`,
          409,
          { blockingReasons: latestRun.blockingReasons, runId: latestRun.id }
        );
      }
    }

    const now = new Date().toISOString();
    const updated: AnimationAssetVersionRecord = {
      ...version,
      reviewStatus: input.decision,
      reviewedBy: actor.memberId,
      reviewNote: input.note?.trim() || null,
      reviewedAt: now,
    };
    this.db.upsertAnimationAssetVersion(updated);

    const task = this.db.getAnimationTask(version.animationTaskId);
    if (task && input.decision === 'approved') {
      this.db.upsertAnimationTask({ ...task, status: 'COMPLETED', blockReason: null, updatedAt: now });
      const job = this.db.getAnimationGenerationJob(version.generationJobId);
      if (job) {
        this.db.upsertAnimationGenerationJob({ ...job, status: 'COMPLETED', updatedAt: now });
      }
    }

    this.logTeamActivity(
      input.projectId,
      actor,
      input.decision === 'approved' ? 'animation_asset_approved' : 'animation_asset_rejected',
      `${input.decision === 'approved' ? 'Approved' : 'Rejected'} ${version.assetId} rev ${version.revisionNumber}`,
      input.decision === 'approved' ? 'success' : 'warning'
    );

    return updated;
  }

  public planUnityImport(input: PlanUnityImportInput): UnityAssetImportRecord {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const version = this.db.getAnimationAssetVersion(input.assetVersionId);
    if (!version || version.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation asset version not found.', 404);
    }
    if (version.reviewStatus !== 'approved') {
      throw new AnimationEnforcementError(
        'VERSION_NOT_APPROVED',
        `Only human-approved animation versions may be imported into Unity (current status: "${version.reviewStatus}").`,
        409
      );
    }
    const task = this.db.getAnimationTask(version.animationTaskId);
    if (!task) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Associated animation task not found.', 404);
    }

    const targetRoot = this.resolveUnityProjectRoot(input.projectId);
    const skeletalRig = this.db.getSkeletal2DRigByVersion(version.id);
    const skeletalClip = this.db.getSkeletal2DClipByVersion(version.id);
    const character3dSkeleton = this.db.getCharacter3DSkeletonByVersion(version.id);
    const character3dClip = this.db.getCharacter3DMotionClipByVersion(version.id);
    const record = this.unityImporter.planImport({
      projectId: input.projectId,
      targetProjectRoot: targetRoot,
      task,
      version,
      skeletalRig,
      skeletalClip,
      character3dSkeleton,
      character3dClip,
      destinationDir: input.destinationDir,
      pixelsPerUnit: input.pixelsPerUnit ?? (skeletalRig?.pixelsPerUnit ?? 64),
      filterMode: input.filterMode ?? 'Point',
      fps: input.fps ?? version.fps,
      loopTime: input.loopTime ?? version.loopEnabled,
      createdBy: actor.memberId,
    });

    this.db.upsertUnityAssetImport(record);
    return record;
  }

  public async approveAndExecuteUnityImport(input: ApproveUnityImportInput): Promise<UnityAssetImportRecord> {
    this.assertHumanApproval(input.actorType, 'Unity Asset Import');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const record = this.db.getUnityAssetImport(input.importId);
    if (!record || record.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Unity import plan not found.', 404);
    }

    if (input.decision === 'reject') {
      const rejected: UnityAssetImportRecord = {
        ...record,
        approvalStatus: 'rejected',
        approvedBy: actor.memberId,
        approvedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.db.upsertUnityAssetImport(rejected);
      return rejected;
    }

    const version = this.db.getAnimationAssetVersion(record.assetVersionId);
    if (!version || version.reviewStatus !== 'approved') {
      throw new AnimationEnforcementError(
        'VERSION_NOT_APPROVED',
        'Bound animation version is no longer approved for Unity import.',
        409
      );
    }

    const skeletalRig = this.db.getSkeletal2DRigByVersion(version.id);
    const skeletalClip = this.db.getSkeletal2DClipByVersion(version.id);
    const character3dSkeleton = this.db.getCharacter3DSkeletonByVersion(version.id);
    const character3dClip = this.db.getCharacter3DMotionClipByVersion(version.id);

    const completed = await this.unityImporter.executeApprovedImport({
      importRecord: record,
      targetProjectRoot: this.resolveUnityProjectRoot(input.projectId),
      allowedStorageRoot: this.getProjectArtifactRoot(input.projectId),
      version,
      skeletalRig,
      skeletalClip,
      character3dSkeleton,
      character3dClip,
      approvedBy: actor.memberId,
      allowOverwrite: Boolean(input.allowOverwrite),
    });

    this.db.upsertUnityAssetImport(completed);
    this.logTeamActivity(
      input.projectId,
      actor,
      character3dSkeleton ? 'unity_3d_import_completed' : 'unity_2d_import_completed',
      `Imported ${version.assetId} rev ${version.revisionNumber} into ${completed.destinationDir} (${completed.importedFiles.length} files)`,
      completed.approvalStatus === 'imported' ? 'success' : 'error',
      completed.destinationDir
    );
    return completed;
  }

  public async rollbackUnityImport(input: RollbackUnityImportInput): Promise<{
    record: UnityAssetImportRecord;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
  }> {
    this.assertHumanApproval(input.actorType, 'Unity 2D Import Rollback');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const record = this.db.getUnityAssetImport(input.importId);
    if (!record || record.projectId !== input.projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Unity import record not found.', 404);
    }

    const result = await this.unityImporter.rollbackImport({
      importRecord: record,
      targetProjectRoot: this.resolveUnityProjectRoot(input.projectId),
      allowedStorageRoot: this.getProjectArtifactRoot(input.projectId),
      actorMemberId: actor.memberId,
    });

    this.db.upsertUnityAssetImport(result.record);
    this.logTeamActivity(
      input.projectId,
      actor,
      'unity_2d_import_rolled_back',
      `Rolled back Unity import ${record.id} (restored ${result.restoredFiles.length}, deleted ${result.deletedFiles.length}, preserved ${result.preservedExternalEdits.length} external edit(s))`,
      'warning',
      record.destinationDir
    );
    return result;
  }

  public updateCostBudget(input: UpdateAnimationBudgetInput): AnimationCostBudgetRecord {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const existing = this.db.getOrCreateAnimationCostBudget(input.projectId);
    const updated: AnimationCostBudgetRecord = {
      ...existing,
      perJobLimitUsd: input.perJobLimitUsd,
      projectBudgetLimitUsd: input.projectBudgetLimitUsd,
      userQuotaLimitUsd: input.userQuotaLimitUsd ?? null,
      warningThresholdPct: input.warningThresholdPct ?? existing.warningThresholdPct,
      updatedBy: actor.memberId,
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertAnimationCostBudget(updated);
    this.logTeamActivity(
      input.projectId,
      actor,
      'animation_budget_updated',
      `Updated animation cost controls: per-job $${updated.perJobLimitUsd.toFixed(2)}, project budget $${updated.projectBudgetLimitUsd.toFixed(2)}`,
      'info'
    );
    return updated;
  }

  /**
   * Complete Asset Lineage & Production History Manifest (Section 22 & Demonstration 30.2).
   * Privacy-safe: redacts raw private prompts & never exposes credentials or personal Agent memory.
   */
  public getAssetLineageManifest(projectId: string, assetVersionId: string): AssetLineageManifest {
    const version = this.db.getAnimationAssetVersion(assetVersionId);
    if (!version || version.projectId !== projectId) {
      throw new AnimationEnforcementError('NOT_FOUND', 'Animation asset version not found.', 404);
    }
    const project = this.db.getProject(projectId);
    const task = this.db.getAnimationTask(version.animationTaskId);
    const job = this.db.getAnimationGenerationJob(version.generationJobId);
    const contract = this.db.getAssetProductionContract(version.contractId);
    const ops = this.db.listAssetProcessingOperations(projectId, version.id);
    const runs = this.db.listVisualConsistencyRuns(projectId, version.id);
    const imports = this.db.listUnityAssetImports(projectId, version.id);
    const allRevisions = this.db.listVersionsForAnimationTask(version.animationTaskId);

    const promptHash = contract
      ? crypto.createHash('sha256').update(contract.prompt).digest('hex').slice(0, 12)
      : 'unavailable';

    const skeletalRig = this.db.getSkeletal2DRigByVersion(version.id);
    const skeletalClip = this.db.getSkeletal2DClipByVersion(version.id);
    const character3dSkeleton = this.db.getCharacter3DSkeletonByVersion(version.id);
    const character3dClip = this.db.getCharacter3DMotionClipByVersion(version.id);

    return {
      manifestVersion: '1.2.0-phase6',
      exportedAt: new Date().toISOString(),
      privacyNotice:
        'Shared lineage manifest excludes API credentials, raw private prompts, and personal Agent memory. Prompt integrity is recorded via hash and structured Art Direction references.',
      project: {
        id: projectId,
        name: project?.name ?? projectId,
        engineType: project?.engineType ?? 'unity',
      },
      asset: {
        assetId: version.assetId,
        assetVersionId: version.id,
        revisionNumber: version.revisionNumber,
        parentVersionId: version.parentVersionId,
        isTestFixture: version.isTestFixture,
        createdBy: version.createdBy,
        createdAt: version.createdAt,
      },
      artDirection: {
        artBibleVersion: version.artBibleVersion,
        profileId: version.profileId,
        profileVersion: version.profileVersion,
        recipeId: version.recipeId,
        recipeVersion: version.recipeVersion,
        contractId: version.contractId,
        contractHash: contract?.contractHash ?? null,
        referenceIds: task?.referenceIds ?? [],
        referenceHashes: task?.referenceHashes ?? {},
      },
      generation: {
        animationTaskId: version.animationTaskId,
        generationJobId: version.generationJobId,
        providerId: version.providerId,
        modelId: version.modelId,
        modelVersion: job?.modelVersion ?? 'unavailable',
        providerRequestId: job?.providerRequestId ?? null,
        provenanceSource: job?.provenanceSource ?? 'locally_recorded_processing_data',
        estimatedCostUsd: job?.estimatedCostUsd ?? null,
        actualCostUsd: job?.actualCostUsd ?? null,
        costEstimateStatus: job?.costEstimateStatus ?? 'unavailable',
        approvedBy: job?.approvedBy ?? null,
        approvedAt: job?.approvedAt ?? null,
        rawOutputHashes: job?.outputHashes ?? {},
        promptSummaryRedacted: `Art Bible v${version.artBibleVersion} compiled prompt (sha256:${promptHash}; private raw text omitted from shared lineage)`,
      },
      processingOperations: ops.map((op) => ({
        id: op.id,
        operationType: op.operationType,
        toolName: op.toolName,
        toolVersion: op.toolVersion,
        inputHashes: op.inputHashes,
        parameters: op.parameters,
        outputHashes: op.outputHashes,
        replayedFromOperationId: op.replayedFromOperationId,
        createdAt: op.createdAt,
      })),
      validationRuns: runs.map((run) => {
        const resultCounts: Record<VisualConsistencyCheckStatus, number> = {
          PASS: 0,
          WARNING: 0,
          FAIL: 0,
          NOT_APPLICABLE: 0,
          UNVERIFIED: 0,
        };
        for (const r of run.results) {
          resultCounts[r.status] += 1;
        }
        return {
          runId: run.id,
          validatorVersion: run.validatorVersion,
          overallStatus: run.overallStatus,
          canApprove: run.canApprove,
          requiresHumanReview: run.requiresHumanReview,
          summary: run.summary,
          createdAt: run.createdAt,
          resultCounts,
        };
      }),
      reviewAndApproval: {
        reviewStatus: version.reviewStatus,
        reviewedBy: version.reviewedBy,
        reviewNote: version.reviewNote,
        reviewedAt: version.reviewedAt,
      },
      unityImports: imports.map((imp) => ({
        importId: imp.id,
        destinationDir: imp.destinationDir,
        approvalStatus: imp.approvalStatus,
        approvedBy: imp.approvedBy,
        gitCheckpointRef: imp.gitCheckpointRef,
        gitCommitHash: imp.gitCommitHash,
        postImportPassed: imp.postImportValidation?.passed ?? null,
        importedFiles: imp.importedFiles.map((f) => ({ relativePath: f.relativePath, sha256: f.sha256 })),
      })),
      revisionHistorySummary: allRevisions.map((rev) => ({
        assetVersionId: rev.id,
        revisionNumber: rev.revisionNumber,
        parentVersionId: rev.parentVersionId,
        reviewStatus: rev.reviewStatus,
        spritesheetSha256: rev.spritesheetSha256,
        createdAt: rev.createdAt,
      })),
      skeletalData:
        skeletalRig && skeletalClip
          ? {
              rigId: skeletalRig.id,
              clipId: skeletalClip.id,
              rigVersion: skeletalRig.rigVersion,
              dataClassification: skeletalRig.dataClassification,
              visualAssetSource: skeletalRig.visualAssetSource,
              targetUnityPackage: skeletalRig.targetUnityPackage,
              boneCount: skeletalRig.bones.length,
              layerCount: skeletalRig.layers.length,
              keyframeCount: skeletalClip.keyframes.length,
              layerHashes: Object.fromEntries(skeletalRig.layers.map((l) => [l.fileName, l.sha256])),
            }
          : null,
      motion3dData:
        character3dSkeleton && character3dClip
          ? {
              skeletonId: character3dSkeleton.id,
              clipId: character3dClip.id,
              skeletonVersion: character3dSkeleton.skeletonVersion,
              rigType: character3dSkeleton.rigType,
              motionSource: character3dSkeleton.motionSource,
              exportFormat: character3dSkeleton.exportFormat,
              nativeFbxFabricated: character3dSkeleton.nativeFbxFabricated,
              rootMotionMode: character3dClip.rootMotionMode,
              boneCount: character3dSkeleton.bones.length,
              mappedHumanoidBoneCount: Object.keys(character3dSkeleton.humanoidBoneMap).length,
              keyframeCount: character3dClip.keyframes.length,
              retargetingCompatible: character3dClip.retargetingReport.compatible,
              retargetingTargetRigType: character3dClip.retargetingReport.targetRigType,
            }
          : null,
    };
  }

  private getProjectArtifactRoot(projectId: string): string {
    const safeProject = projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const root = ensurePathInsideRoot(this.storageBaseDir, path.join(this.storageBaseDir, safeProject));
    fs.mkdirSync(root, { recursive: true });
    return root;
  }

  private resolveUnityProjectRoot(projectId: string): string {
    const project = this.db.getProject(projectId);
    if (project && project.rootPath && fs.existsSync(project.rootPath)) {
      return path.resolve(project.rootPath);
    }
    const safeProject = projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const virtualRoot = ensurePathInsideRoot(
      this.virtualUnityBaseDir,
      path.join(this.virtualUnityBaseDir, safeProject)
    );
    fs.mkdirSync(path.join(virtualRoot, 'Assets'), { recursive: true });
    return virtualRoot;
  }

  private getRequiredArtBibleVersion(projectId: string, versionNumber: number) {
    const version = this.db
      .listArtBibleVersions(projectId)
      .find((v) => v.versionNumber === versionNumber);
    if (!version) {
      throw new AnimationEnforcementError(
        'NOT_FOUND',
        `Art Bible version v${versionNumber} not found for project "${projectId}".`,
        404
      );
    }
    return version;
  }

  private assertHumanApproval(actorType: 'human' | 'agent' | undefined, targetName: string): void {
    if (actorType === 'agent') {
      throw new AnimationEnforcementError(
        'AGENT_SELF_APPROVAL_FORBIDDEN',
        `Agents are forbidden from approving ${targetName}. Explicit human approval is required.`,
        403
      );
    }
  }

  private assertWriteActor(
    projectId: string,
    actorMemberId: string
  ): { memberId: string; displayName: string; agentName: string | null; teamId: string | null } {
    const trimmed = actorMemberId.trim();
    if (!trimmed) {
      throw new AnimationEnforcementError('ROLE_DENIED', 'An identified user/member ID is required.', 403);
    }
    const teams = this.db.listTeamsForProject(projectId);
    if (teams.length === 0) {
      return { memberId: trimmed, displayName: trimmed, agentName: null, teamId: null };
    }
    const primaryTeam = teams[0];
    const members = this.db.listTeamMembers(primaryTeam.id);
    const member = members.find((m) => m.id === trimmed);
    if (member) {
      if (member.role === 'reviewer') {
        throw new AnimationEnforcementError(
          'ROLE_DENIED',
          `Team member "${member.displayName}" has role "reviewer" and cannot mutate or approve Animation Studio resources.`,
          403
        );
      }
      return {
        memberId: member.id,
        displayName: member.displayName,
        agentName: member.agentName,
        teamId: primaryTeam.id,
      };
    }
    return { memberId: trimmed, displayName: trimmed, agentName: null, teamId: primaryTeam.id };
  }

  private logTeamActivity(
    projectId: string,
    actor: { memberId: string; displayName: string; agentName: string | null; teamId: string | null },
    eventType: string,
    summary: string,
    severity: 'info' | 'success' | 'warning' | 'error',
    targetPath?: string
  ): void {
    if (!actor.teamId) return;
    try {
      this.db.insertTeamActivity({
        id: `tact_${crypto.randomUUID().slice(0, 12)}`,
        teamId: actor.teamId,
        projectId,
        memberId: actor.memberId,
        memberName: actor.displayName,
        agentName: actor.agentName,
        eventType,
        summary,
        targetPath,
        severity,
        createdAt: new Date().toISOString(),
      });
    } catch {
      // Never block Animation Studio workflows if activity insert fails
    }
  }
}
