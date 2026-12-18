import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AnimationType,
  CloudGenerationProviderDescriptor,
  ProvenanceSourceKind,
} from '../../shared/types';
import {
  encodePngRgba,
  renderFixtureFrameRgba,
  sha256Buffer,
  type FixtureVisualScenario,
} from './pngCodec';
import { ensurePathInsideRoot } from './assetProcessingPipeline';

export type AnimationErrorCode =
  | 'ANIMATION_TYPE_NOT_IMPLEMENTED'
  | 'CONTRACT_NOT_APPROVED'
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_CREDENTIALS_MISSING'
  | 'PROVIDER_UNAVAILABLE'
  | 'COST_LIMIT_REACHED'
  | 'DUPLICATE_JOB_SUBMISSION'
  | 'APPROVAL_REQUIRED'
  | 'AGENT_SELF_APPROVAL_FORBIDDEN'
  | 'ROLE_DENIED'
  | 'VALIDATION_REQUIRED_OR_BLOCKED'
  | 'VERSION_NOT_APPROVED'
  | 'UNITY_OVERWRITE_CONFIRMATION_REQUIRED'
  | 'INVALID_PATH'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'CAPABILITY_UNSUPPORTED';

export class AnimationEnforcementError extends Error {
  public readonly code: AnimationErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: AnimationErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AnimationEnforcementError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export interface CloudGenerationRequest {
  jobId: string;
  assetId: string;
  promptInstructions: string;
  negativePromptInstructions: string | null;
  frameCount: number;
  widthPx: number;
  heightPx: number;
  seed: number | null;
  paletteHexes: string[];
  fixtureScenario?: FixtureVisualScenario;
  rawOutputDir: string;
  allowedStorageRoot: string;
}

export interface CloudGenerationOutput {
  providerRequestId: string;
  provenanceSource: ProvenanceSourceKind;
  isTestFixture: boolean;
  actualCostUsd: number | null;
  resultReferences: string[];
  outputHashes: Record<string, string>;
}

export interface ICloudGenerationProvider {
  getDescriptor(): CloudGenerationProviderDescriptor;
  estimateCostUsd(frameCount: number, widthPx: number, heightPx: number): {
    estimatedCostUsd: number | null;
    costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
  };
  submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput>;
  cancelRemoteJob(providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }>;
}

/**
 * Real server-side Gemini Cloud Image Provider adapter.
 * Reads GEMINI_API_KEY strictly from server-side process.env.
 * Never embeds credentials in frontend code, SQLite, logs, or manifests.
 */
export function extractImageBase64FromInteraction(interaction: unknown): string | null {
  if (!interaction || typeof interaction !== 'object') return null;
  const rec = interaction as Record<string, unknown>;

  // Primary v1 Interactions API image response shape: interaction.output_image
  const outputImage = rec.output_image;
  if (typeof outputImage === 'string' && outputImage.length > 0) {
    return outputImage;
  }
  if (outputImage && typeof outputImage === 'object') {
    const imgObj = outputImage as Record<string, unknown>;
    if (typeof imgObj.data === 'string' && imgObj.data.length > 0) return imgObj.data;
    if (typeof imgObj.bytes_base64 === 'string' && imgObj.bytes_base64.length > 0) return imgObj.bytes_base64;
  }

  // Secondary v1 Interactions API steps shape: steps[].type === 'model_output' -> content[].type === 'image'
  if (Array.isArray(rec.steps)) {
    for (const step of rec.steps) {
      if (!step || typeof step !== 'object') continue;
      const stepRec = step as Record<string, unknown>;
      if (stepRec.type === 'model_output' && Array.isArray(stepRec.content)) {
        for (const block of stepRec.content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'image' && typeof b.data === 'string' && b.data.length > 0) {
            return b.data;
          }
        }
      }
    }
  }

  // Legacy fallback: outputs[].type === 'image'
  if (Array.isArray(rec.outputs)) {
    for (const out of rec.outputs) {
      if (!out || typeof out !== 'object') continue;
      const o = out as Record<string, unknown>;
      if (o.type === 'image' && typeof o.data === 'string' && o.data.length > 0) {
        return o.data;
      }
    }
  }

  return null;
}

export class GeminiCloudImageProvider implements ICloudGenerationProvider {
  private readonly modelId = 'gemini-4-image';
  private readonly modelVersion = '2026-06';

  private readApiKey(): string | null {
    const raw = process.env.GEMINI_API_KEY?.trim() ?? '';
    if (!raw || raw === 'MY_GEMINI_API_KEY' || raw.length < 10) {
      return null;
    }
    return raw;
  }

  public getDescriptor(): CloudGenerationProviderDescriptor {
    const configured = this.readApiKey() !== null;
    return {
      providerId: 'gemini_cloud_image',
      displayName: 'Google Gemini Cloud Image (2D Frame Generation)',
      modelId: this.modelId,
      modelVersion: this.modelVersion,
      availability: configured ? 'LIMITED' : 'BLOCKED_BY_MISSING_CREDENTIALS',
      configured,
      isTestFixture: false,
      credentialEnvVar: 'GEMINI_API_KEY',
      supportedAnimationTypes: ['2d_frame_by_frame'],
      supportedInputFormats: ['text/plain', 'image/png'],
      supportedOutputFormats: ['image/png'],
      maxResolutionPx: 1024,
      maxFrames: 16,
      supportsTransparency: false,
      supportsReferenceInput: true,
      supportsSeed: false,
      supportsNegativePrompt: true,
      supportsRemoteCancellation: false,
      costEstimateStatus: 'unavailable',
      estimatedCostPerJobUsd: null,
      supportsStructuredSkeletalRig: false,
      skeletalDataDisclosure:
        'Raster 2D visual generation only. Cannot produce structured skeletal rigs, bone hierarchies, or keyframe data; AI images are never treated as valid skeletal animation.',
      supportsStructured3DMotion: false,
      supportsReferenceVideoToMotion: false,
      supportsNativeFbxExport: false,
      motion3dDataDisclosure:
        'Raster 2D image provider only. Does not generate 3D character skeletons, 3D motion curves, Reference-Video-to-Motion, or binary FBX files.',
      notes: configured
        ? 'Configured via server-side GEMINI_API_KEY. Generates raster 2D PNG frames via Gemini Interactions API; transparent alpha extraction runs locally in the deterministic processing pipeline.'
        : 'BLOCKED: Set server-side GEMINI_API_KEY environment variable to enable real cloud image generation. Never enter API keys in the browser UI.',
    };
  }

  public estimateCostUsd(_frameCount: number, _widthPx: number, _heightPx: number): {
    estimatedCostUsd: number | null;
    costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted';
  } {
    // Truthfulness rule: Gemini SDK does not expose a live billing price quote endpoint.
    return {
      estimatedCostUsd: null,
      costEstimateStatus: 'unavailable',
    };
  }

  public async submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput> {
    const apiKey = this.readApiKey();
    if (!apiKey) {
      throw new AnimationEnforcementError(
        'PROVIDER_CREDENTIALS_MISSING',
        'Gemini Cloud Image provider is blocked because server-side GEMINI_API_KEY is not configured. Configure GEMINI_API_KEY on the host environment or use the clearly labeled non-production test fixture for offline pipeline testing.',
        412,
        { providerId: 'gemini_cloud_image', credentialEnvVar: 'GEMINI_API_KEY' }
      );
    }

    const safeRawDir = ensurePathInsideRoot(request.allowedStorageRoot, request.rawOutputDir);
    fs.mkdirSync(safeRawDir, { recursive: true });

    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const resultReferences: string[] = [];
    const outputHashes: Record<string, string> = {};
    const interactionIds: string[] = [];

    for (let i = 0; i < request.frameCount; i += 1) {
      const framePrompt = [
        request.promptInstructions,
        request.negativePromptInstructions ? `Avoid: ${request.negativePromptInstructions}` : '',
        `2D game sprite animation frame ${i + 1} of ${request.frameCount}. Centered character, consistent proportions and ground baseline, solid flat neutral background for clean chroma removal.`,
      ]
        .filter(Boolean)
        .join('\n');

      const interaction = await ai.interactions.create({
        model: this.modelId,
        input: framePrompt,
        response_format: { type: 'image' },
        store: false,
      });

      const interactionId =
        typeof (interaction as { id?: unknown }).id === 'string'
          ? (interaction as { id: string }).id
          : `gemini_req_${crypto.randomUUID().slice(0, 10)}`;
      interactionIds.push(interactionId);

      const imageBase64 = extractImageBase64FromInteraction(interaction);
      if (!imageBase64) {
        throw new AnimationEnforcementError(
          'PROVIDER_UNAVAILABLE',
          `Gemini Cloud Image provider returned no image payload for frame ${i + 1}.`,
          502
        );
      }

      const rawBytes = Buffer.from(imageBase64, 'base64');
      const fileName = `raw_frame_${String(i).padStart(3, '0')}.png`;
      const outPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, fileName));
      fs.writeFileSync(outPath, rawBytes);
      resultReferences.push(path.relative(request.allowedStorageRoot, outPath).replace(/\\/g, '/'));
      outputHashes[fileName] = sha256Buffer(rawBytes);
    }

    return {
      providerRequestId: interactionIds.join(','),
      provenanceSource: 'confirmed_provider_data',
      isTestFixture: false,
      actualCostUsd: null,
      resultReferences,
      outputHashes,
    };
  }

  public async cancelRemoteJob(_providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }> {
    return {
      cancelledRemotely: false,
      detail: 'Gemini image generation requests cannot be cancelled remotely once dispatched; job marked local_cancelled.',
    };
  }
}

/**
 * Deterministic Local 2D Skeletal Rig & Keyframe Authoring Engine adapter.
 * Produces structured bone hierarchies, joint limits, layered character sprite parts,
 * and keyframe clips locally (zero paid cloud API calls, zero local AI inference).
 */
export class LocalSkeletalAuthoringProvider implements ICloudGenerationProvider {
  public getDescriptor(): CloudGenerationProviderDescriptor {
    return {
      providerId: 'local_skeletal_2d_authoring',
      displayName: 'Local 2D Skeletal Rig & Keyframe Authoring (Deterministic)',
      modelId: 'skeletal-2d-engine',
      modelVersion: '1.0.0-phase5',
      availability: 'LIMITED',
      configured: true,
      isTestFixture: false,
      credentialEnvVar: null,
      supportedAnimationTypes: ['2d_skeletal'],
      supportedInputFormats: ['application/json', 'image/png'],
      supportedOutputFormats: ['application/json', 'image/png'],
      maxResolutionPx: 512,
      maxFrames: 24,
      supportsTransparency: true,
      supportsReferenceInput: true,
      supportsSeed: true,
      supportsNegativePrompt: false,
      supportsRemoteCancellation: true,
      costEstimateStatus: 'provider_quoted',
      estimatedCostPerJobUsd: 0,
      supportsStructuredSkeletalRig: true,
      skeletalDataDisclosure:
        'Deterministic local structured skeletal rig & keyframe authoring (zero AI inference, zero paid cloud API calls). Layered raster PNG parts are strictly separated from structured bone/joint/keyframe data.',
      supportsStructured3DMotion: false,
      supportsReferenceVideoToMotion: false,
      supportsNativeFbxExport: false,
      motion3dDataDisclosure:
        '2D skeletal rig authoring only; does not generate 3D Humanoid/Generic motion clips or FBX assets.',
      notes:
        'Available with limitations: Authors structured 2D bone hierarchies, joint constraints, layered RGBA character parts, and keyframe clips locally for verified Unity com.unity.2d.animation export. Does not perform cloud AI motion inference.',
    };
  }

  public estimateCostUsd(
    _frameCount: number,
    _widthPx: number,
    _heightPx: number
  ): { estimatedCostUsd: number | null; costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted' } {
    return {
      estimatedCostUsd: 0,
      costEstimateStatus: 'provider_quoted',
    };
  }

  public async submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput> {
    const safeRawDir = ensurePathInsideRoot(request.allowedStorageRoot, request.rawOutputDir);
    fs.mkdirSync(safeRawDir, { recursive: true });
    const manifestBuf = Buffer.from(
      JSON.stringify(
        {
          jobId: request.jobId,
          assetId: request.assetId,
          engine: 'local_skeletal_2d_authoring',
          dataClassification: 'structured_skeletal_rig',
          recordedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
    const outPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, 'skeletal_authoring_seed.json'));
    fs.writeFileSync(outPath, manifestBuf);
    const rel = path.relative(request.allowedStorageRoot, outPath).replace(/\\/g, '/');

    return {
      providerRequestId: `local_skel_${crypto.randomUUID().slice(0, 8)}`,
      provenanceSource: 'locally_recorded_processing_data',
      isTestFixture: false,
      actualCostUsd: 0,
      resultReferences: [rel],
      outputHashes: { 'skeletal_authoring_seed.json': sha256Buffer(manifestBuf) },
    };
  }

  public async cancelRemoteJob(providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }> {
    return {
      cancelledRemotely: true,
      detail: `Confirmed local skeletal authoring job cancellation for ${providerRequestId}.`,
    };
  }
}

/**
 * Clearly labeled NON-PRODUCTION TEST FIXTURE adapter.
 * Produces deterministic RGBA PNG sprite frames and 2D skeletal test rigs/clips on disk for offline
 * pipeline verification, lineage tests (30.2), and controlled Visual Consistency Validator datasets (30.3).
 * NEVER presented as real cloud AI generation.
 */
export class NonProductionTestFixtureProvider implements ICloudGenerationProvider {
  public getDescriptor(): CloudGenerationProviderDescriptor {
    return {
      providerId: 'local_test_fixture_2d',
      displayName: 'Non-Production 2D Test Fixture (Offline Verification Only)',
      modelId: 'deterministic-png-fixture-v1',
      modelVersion: '1.1.0',
      availability: 'NON_PRODUCTION_TEST_FIXTURE',
      configured: true,
      isTestFixture: true,
      credentialEnvVar: null,
      supportedAnimationTypes: ['2d_frame_by_frame', '2d_skeletal'],
      supportedInputFormats: ['text/plain', 'image/png', 'application/json'],
      supportedOutputFormats: ['image/png', 'application/json'],
      maxResolutionPx: 512,
      maxFrames: 24,
      supportsTransparency: true,
      supportsReferenceInput: true,
      supportsSeed: true,
      supportsNegativePrompt: true,
      supportsRemoteCancellation: true,
      costEstimateStatus: 'provider_quoted',
      estimatedCostPerJobUsd: 0,
      supportsStructuredSkeletalRig: true,
      skeletalDataDisclosure:
        'NON-PRODUCTION TEST FIXTURE: Generates deterministic 2D frame sequences or structured 2D skeletal test rigs (including intentional cycle/orphan/corrupted defect fixtures) strictly for offline verification.',
      supportsStructured3DMotion: false,
      supportsReferenceVideoToMotion: false,
      supportsNativeFbxExport: false,
      motion3dDataDisclosure:
        '2D test fixture only; use local_test_fixture_3d for offline 3D character animation verification.',
      notes:
        'NON-PRODUCTION TEST FIXTURE ONLY: Generates deterministic local RGBA PNG frames and 2D skeletal test fixtures to verify local processing, Visual Consistency Validation, Asset Lineage, and Unity 2D Import without calling paid cloud APIs. Never represents real cloud AI generation.',
    };
  }

  public estimateCostUsd(
    _frameCount: number,
    _widthPx: number,
    _heightPx: number
  ): { estimatedCostUsd: number | null; costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted' } {
    return {
      estimatedCostUsd: 0,
      costEstimateStatus: 'provider_quoted',
    };
  }

  public async submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput> {
    const safeRawDir = ensurePathInsideRoot(request.allowedStorageRoot, request.rawOutputDir);
    fs.mkdirSync(safeRawDir, { recursive: true });

    const scenario: FixtureVisualScenario = request.fixtureScenario ?? 'compliant';
    const resultReferences: string[] = [];
    const outputHashes: Record<string, string> = {};

    for (let i = 0; i < request.frameCount; i += 1) {
      const fileName = `raw_frame_${String(i).padStart(3, '0')}.png`;
      const outPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, fileName));

      let fileBuf: Buffer;
      if (scenario === 'technical_defect' && i === request.frameCount - 1 && request.frameCount >= 2) {
        // Deliberately write corrupted non-PNG bytes for the last frame to verify corrupted frame detection
        fileBuf = Buffer.from('CORRUPTED_NON_PNG_FIXTURE_PAYLOAD_FOR_VALIDATION_TEST', 'utf8');
      } else {
        const rgba = renderFixtureFrameRgba(
          scenario,
          i,
          request.frameCount,
          request.widthPx,
          request.heightPx,
          request.paletteHexes
        );
        fileBuf = encodePngRgba(request.widthPx, request.heightPx, rgba);
      }

      fs.writeFileSync(outPath, fileBuf);
      resultReferences.push(path.relative(request.allowedStorageRoot, outPath).replace(/\\/g, '/'));
      outputHashes[fileName] = sha256Buffer(fileBuf);
    }

    return {
      providerRequestId: `fixture_${scenario}_${crypto.randomUUID().slice(0, 8)}`,
      provenanceSource: 'locally_recorded_processing_data',
      isTestFixture: true,
      actualCostUsd: 0,
      resultReferences,
      outputHashes,
    };
  }

  public async cancelRemoteJob(providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }> {
    return {
      cancelledRemotely: true,
      detail: `Confirmed test-fixture cancellation for ${providerRequestId}.`,
    };
  }
}

/**
 * Deterministic Local 3D Character Motion & Skeleton Authoring Provider (Global Phase 6).
 * Generates structured 3D Humanoid (17-bone Mecanim) and Generic (quadruped) skeletons,
 * Text-to-Motion preset keyframe curves (3D Euler + root translation), explicit retargeting
 * compatibility checks, and verified Unity ASCII .anim YAML + Avatar JSON export.
 * Zero paid cloud calls, zero local AI inference, NEVER fabricates binary .fbx files.
 */
export class LocalCharacter3DMotionProvider implements ICloudGenerationProvider {
  public getDescriptor(): CloudGenerationProviderDescriptor {
    return {
      providerId: 'local_motion_3d_authoring',
      displayName: 'Local 3D Character Motion & Skeleton Authoring (Deterministic)',
      modelId: 'character-3d-motion-engine',
      modelVersion: '1.0.0-phase6',
      availability: 'LIMITED',
      configured: true,
      isTestFixture: false,
      credentialEnvVar: null,
      supportedAnimationTypes: ['3d_character'],
      supportedInputFormats: ['text/plain', 'application/json'],
      supportedOutputFormats: ['application/json', 'text/yaml', 'image/png'],
      maxResolutionPx: 512,
      maxFrames: 60,
      supportsTransparency: true,
      supportsReferenceInput: true,
      supportsSeed: true,
      supportsNegativePrompt: false,
      supportsRemoteCancellation: true,
      costEstimateStatus: 'provider_quoted',
      estimatedCostPerJobUsd: 0,
      supportsStructuredSkeletalRig: false,
      skeletalDataDisclosure: '3D character motion engine only; use local_skeletal_2d_authoring for 2D skeletal rigs.',
      supportsStructured3DMotion: true,
      supportsReferenceVideoToMotion: false,
      supportsNativeFbxExport: false,
      motion3dDataDisclosure:
        'Deterministic local Text-to-Motion authoring (zero local AI inference, zero paid cloud API calls). Exports verified Unity ASCII .anim YAML curves + Skeleton3D/Avatar JSON for Humanoid & Generic rigs. Does NOT support Reference-Video-to-Motion and NEVER fabricates binary .fbx files.',
      notes:
        'Available with limitations: Authors structured 3D Humanoid and Generic skeletons, deterministic Text-to-Motion curves, explicit bone retargeting reports, and verified Unity .anim + Avatar JSON exports. Cloud AI Text-to-Motion, Reference-Video-to-Motion, and native binary FBX require an external verified provider.',
    };
  }

  public estimateCostUsd(
    _frameCount: number,
    _widthPx: number,
    _heightPx: number
  ): { estimatedCostUsd: number | null; costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted' } {
    return {
      estimatedCostUsd: 0,
      costEstimateStatus: 'provider_quoted',
    };
  }

  public async submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput> {
    const safeRawDir = ensurePathInsideRoot(request.allowedStorageRoot, request.rawOutputDir);
    fs.mkdirSync(safeRawDir, { recursive: true });
    const seedBuf = Buffer.from(
      JSON.stringify(
        {
          jobId: request.jobId,
          assetId: request.assetId,
          engine: 'local_motion_3d_authoring',
          dataClassification: 'structured_3d_skeleton',
          exportFormat: 'unity_anim_yaml_and_rig_json',
          nativeFbxFabricated: false,
          recordedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
    const outPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, 'motion_3d_authoring_seed.json'));
    fs.writeFileSync(outPath, seedBuf);
    const rel = path.relative(request.allowedStorageRoot, outPath).replace(/\\/g, '/');

    return {
      providerRequestId: `local_3d_${crypto.randomUUID().slice(0, 8)}`,
      provenanceSource: 'locally_recorded_processing_data',
      isTestFixture: false,
      actualCostUsd: 0,
      resultReferences: [rel],
      outputHashes: { 'motion_3d_authoring_seed.json': sha256Buffer(seedBuf) },
    };
  }

  public async cancelRemoteJob(providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }> {
    return {
      cancelledRemotely: true,
      detail: `Confirmed local 3D character motion job cancellation for ${providerRequestId}.`,
    };
  }
}

/**
 * Clearly labeled NON-PRODUCTION 3D TEST FIXTURE adapter (Global Phase 6).
 * Generates deterministic 3D Humanoid/Generic skeletons, clips, and controlled defect scenarios
 * (bone_cycle_defect, missing_humanoid_bones_defect, retargeting_mismatch_defect, root_motion_drift_defect)
 * strictly for offline pipeline, validator, lineage, and Unity import/rollback verification.
 */
export class NonProduction3DTestFixtureProvider implements ICloudGenerationProvider {
  public getDescriptor(): CloudGenerationProviderDescriptor {
    return {
      providerId: 'local_test_fixture_3d',
      displayName: 'Non-Production 3D Character Motion Test Fixture (Offline Verification Only)',
      modelId: 'deterministic-3d-motion-fixture-v1',
      modelVersion: '1.0.0-phase6',
      availability: 'NON_PRODUCTION_TEST_FIXTURE',
      configured: true,
      isTestFixture: true,
      credentialEnvVar: null,
      supportedAnimationTypes: ['3d_character'],
      supportedInputFormats: ['text/plain', 'application/json'],
      supportedOutputFormats: ['application/json', 'text/yaml', 'image/png'],
      maxResolutionPx: 512,
      maxFrames: 60,
      supportsTransparency: true,
      supportsReferenceInput: true,
      supportsSeed: true,
      supportsNegativePrompt: false,
      supportsRemoteCancellation: true,
      costEstimateStatus: 'provider_quoted',
      estimatedCostPerJobUsd: 0,
      supportsStructuredSkeletalRig: false,
      skeletalDataDisclosure: '3D character test fixture only.',
      supportsStructured3DMotion: true,
      supportsReferenceVideoToMotion: false,
      supportsNativeFbxExport: false,
      motion3dDataDisclosure:
        'NON-PRODUCTION TEST FIXTURE ONLY: Generates deterministic 3D Humanoid/Generic motion clips and intentional defect scenarios for offline validation, retargeting, lineage, and Unity 3D export testing. Never fabricates binary FBX or represents cloud AI motion generation.',
      notes:
        'NON-PRODUCTION TEST FIXTURE ONLY: Supports compliant and controlled 3D defect fixtures (bone_cycle_defect, missing_humanoid_bones_defect, retargeting_mismatch_defect, root_motion_drift_defect) without calling paid cloud APIs.',
    };
  }

  public estimateCostUsd(
    _frameCount: number,
    _widthPx: number,
    _heightPx: number
  ): { estimatedCostUsd: number | null; costEstimateStatus: 'unavailable' | 'approximate' | 'provider_quoted' } {
    return {
      estimatedCostUsd: 0,
      costEstimateStatus: 'provider_quoted',
    };
  }

  public async submitAndDownloadRawFrames(request: CloudGenerationRequest): Promise<CloudGenerationOutput> {
    const safeRawDir = ensurePathInsideRoot(request.allowedStorageRoot, request.rawOutputDir);
    fs.mkdirSync(safeRawDir, { recursive: true });
    const seedBuf = Buffer.from(
      JSON.stringify(
        {
          jobId: request.jobId,
          assetId: request.assetId,
          engine: 'local_test_fixture_3d',
          isTestFixture: true,
          dataClassification: 'structured_3d_skeleton',
          exportFormat: 'unity_anim_yaml_and_rig_json',
          nativeFbxFabricated: false,
          recordedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
    const outPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, 'motion_3d_fixture_seed.json'));
    fs.writeFileSync(outPath, seedBuf);
    const rel = path.relative(request.allowedStorageRoot, outPath).replace(/\\/g, '/');

    return {
      providerRequestId: `fixture_3d_${crypto.randomUUID().slice(0, 8)}`,
      provenanceSource: 'locally_recorded_processing_data',
      isTestFixture: true,
      actualCostUsd: 0,
      resultReferences: [rel],
      outputHashes: { 'motion_3d_fixture_seed.json': sha256Buffer(seedBuf) },
    };
  }

  public async cancelRemoteJob(providerRequestId: string): Promise<{ cancelledRemotely: boolean; detail: string }> {
    return {
      cancelledRemotely: true,
      detail: `Confirmed 3D test-fixture cancellation for ${providerRequestId}.`,
    };
  }
}

export class CloudGenerationProviderRegistry {
  private readonly providers = new Map<string, ICloudGenerationProvider>();

  constructor(customProviders?: ICloudGenerationProvider[]) {
    const defaults: ICloudGenerationProvider[] = [
      new GeminiCloudImageProvider(),
      new LocalSkeletalAuthoringProvider(),
      new LocalCharacter3DMotionProvider(),
      new NonProductionTestFixtureProvider(),
      new NonProduction3DTestFixtureProvider(),
    ];
    for (const p of customProviders ?? defaults) {
      this.providers.set(p.getDescriptor().providerId, p);
    }
  }

  public getProvider(providerId: string): ICloudGenerationProvider | null {
    return this.providers.get(providerId) ?? null;
  }

  public listDescriptors(): CloudGenerationProviderDescriptor[] {
    const active = Array.from(this.providers.values()).map((p) => p.getDescriptor());
    const planned: CloudGenerationProviderDescriptor[] = [
      {
        providerId: 'planned_3d_motion_cloud',
        displayName: 'External Cloud 3D Motion & FBX Provider (Blocked — No Verified Credentials/API)',
        modelId: 'unverified',
        modelVersion: 'n/a',
        availability: 'BLOCKED_BY_MISSING_CREDENTIALS',
        configured: false,
        isTestFixture: false,
        credentialEnvVar: 'MOTION_3D_PROVIDER_API_KEY',
        supportedAnimationTypes: ['3d_character'],
        supportedInputFormats: ['text/plain', 'video/mp4'],
        supportedOutputFormats: ['application/octet-stream'],
        maxResolutionPx: 0,
        maxFrames: 0,
        supportsTransparency: false,
        supportsReferenceInput: false,
        supportsSeed: false,
        supportsNegativePrompt: false,
        supportsRemoteCancellation: false,
        costEstimateStatus: 'unavailable',
        estimatedCostPerJobUsd: null,
        supportsStructuredSkeletalRig: false,
        skeletalDataDisclosure: 'External cloud 3D motion provider only.',
        supportsStructured3DMotion: false,
        supportsReferenceVideoToMotion: false,
        supportsNativeFbxExport: false,
        motion3dDataDisclosure:
          'BLOCKED: Cloud AI Text-to-Motion, Reference-Video-to-Motion, and native binary .fbx generation require a verified external 3D motion provider API and server-side credentials. Use local_motion_3d_authoring or local_test_fixture_3d for verified deterministic Unity .anim + Avatar JSON workflows.',
        notes:
          'BLOCKED BY MISSING CREDENTIALS / VERIFIED API: No external cloud 3D motion or binary FBX vendor API is configured in this environment. Never fabricates cloud motion or binary FBX output.',
      },
      {
        providerId: 'planned_vfx_cloud',
        displayName: 'VFX & Environment Flipbook Provider (Planned — Phase 7)',
        modelId: 'unverified',
        modelVersion: 'n/a',
        availability: 'UNVERIFIED',
        configured: false,
        isTestFixture: false,
        credentialEnvVar: null,
        supportedAnimationTypes: ['vfx_environment'],
        supportedInputFormats: [],
        supportedOutputFormats: [],
        maxResolutionPx: 0,
        maxFrames: 0,
        supportsTransparency: false,
        supportsReferenceInput: false,
        supportsSeed: false,
        supportsNegativePrompt: false,
        supportsRemoteCancellation: false,
        costEstimateStatus: 'unavailable',
        estimatedCostPerJobUsd: null,
        supportsStructuredSkeletalRig: false,
        skeletalDataDisclosure: 'Not implemented in Global Phase 6.',
        supportsStructured3DMotion: false,
        supportsReferenceVideoToMotion: false,
        supportsNativeFbxExport: false,
        motion3dDataDisclosure: 'Not implemented in Global Phase 6.',
        notes: 'Planned / Not yet implemented. Scheduled for Global Phase 7 (VFX Flipbooks & Unity Particle Systems).',
      },
    ];
    return [...active, ...planned];
  }

  public getModuleAvailability(): Array<{
    animationType: AnimationType;
    label: string;
    status: 'Available with limitations' | 'Planned / Not yet implemented';
    notes: string;
  }> {
    const geminiConfigured = this.providers.get('gemini_cloud_image')?.getDescriptor().configured ?? false;
    return [
      {
        animationType: '2d_frame_by_frame',
        label: '2D Frame-by-Frame Animation',
        status: 'Available with limitations',
        notes: geminiConfigured
          ? 'Local PNG processing, spritesheet packing, Visual Consistency Validator, Lineage, and Unity 2D Import are active. Gemini Cloud Image is configured via server-side GEMINI_API_KEY.'
          : 'Local PNG processing, spritesheet packing, Visual Consistency Validator, Lineage, Unity 2D Import, and offline Test Fixture verification are active. Real cloud generation requires server-side GEMINI_API_KEY.',
      },
      {
        animationType: '2d_skeletal',
        label: '2D Skeletal Animation',
        status: 'Available with limitations',
        notes:
          'Local deterministic 2D Skeletal Rig & Keyframe Authoring, layered RGBA part management, FK canvas preview, keyframe revision editor, Skeletal Topology Validator, and verified Unity com.unity.2d.animation export/rollback are active. Raster-only cloud image providers cannot generate structured rigs and are rejected honestly.',
      },
      {
        animationType: '3d_character',
        label: '3D Character Animation',
        status: 'Available with limitations',
        notes:
          'Local deterministic Text-to-Motion authoring, Humanoid (17-bone Unity Mecanim) & Generic (quadruped) skeletons, explicit bone-mapping & retargeting compatibility checks, root-motion configuration, interactive 3D viewport preview, 3D Validator, and verified Unity ASCII .anim YAML + Avatar JSON export/rollback are active. Cloud AI Text-to-Motion, Reference-Video-to-Motion, and native binary .fbx require an external verified provider and are never fabricated.',
      },
      {
        animationType: 'vfx_environment',
        label: 'VFX & Environment Animation',
        status: 'Planned / Not yet implemented',
        notes: 'Architecture represented; flipbook packing and Unity Particle System / Shader workflows are scheduled for Global Phase 7.',
      },
    ];
  }
}
