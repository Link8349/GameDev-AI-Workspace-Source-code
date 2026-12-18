import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const uuidv4 = (): string => crypto.randomUUID();
import type {
  AnimationAssetVersionRecord,
  AnimationTaskRecord,
  Character3DMotionClipRecord,
  Character3DSkeletonRecord,
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  UnityAssetImportRecord,
  UnityImportConfig,
} from '../../shared/types';
import type { GitService } from '../git/gitService';
import type { RecoveryService } from '../history/recoveryService';
import { decodePngRgba, sha256Buffer } from './pngCodec';
import { ensurePathInsideRoot } from './assetProcessingPipeline';
import { AnimationEnforcementError } from './cloudProviderLayer';
import { buildBoneHierarchyPath, UNITY_2D_ANIMATION_PACKAGE } from './skeletal2dEngine';
import { FBX_TRUTHFULNESS_DISCLOSURE } from './character3dEngine';

const FORBIDDEN_SEGMENTS = new Set(['..', '.git', 'Library', 'node_modules', '.env', 'Temp', 'Logs']);

export interface PlanImportParams {
  projectId: string;
  targetProjectRoot: string;
  task: AnimationTaskRecord;
  version: AnimationAssetVersionRecord;
  skeletalRig?: Skeletal2DRigRecord | null;
  skeletalClip?: Skeletal2DClipRecord | null;
  character3dSkeleton?: Character3DSkeletonRecord | null;
  character3dClip?: Character3DMotionClipRecord | null;
  destinationDir: string;
  pixelsPerUnit: number;
  filterMode: 'Point' | 'Bilinear' | 'Trilinear';
  fps: number;
  loopTime: boolean;
  createdBy: string;
}

export interface ExecuteImportParams {
  importRecord: UnityAssetImportRecord;
  targetProjectRoot: string;
  allowedStorageRoot: string;
  version: AnimationAssetVersionRecord;
  skeletalRig?: Skeletal2DRigRecord | null;
  skeletalClip?: Skeletal2DClipRecord | null;
  character3dSkeleton?: Character3DSkeletonRecord | null;
  character3dClip?: Character3DMotionClipRecord | null;
  approvedBy: string;
  allowOverwrite: boolean;
}

export interface RollbackImportParams {
  importRecord: UnityAssetImportRecord;
  targetProjectRoot: string;
  allowedStorageRoot: string;
  actorMemberId: string;
}

interface BackupManifestEntry {
  relativePath: string;
  existedBefore: boolean;
  beforeSha256: string | null;
  importedSha256: string;
  backupFileName: string | null;
}

interface BackupManifest {
  importId: string;
  createdAt: string;
  entries: BackupManifestEntry[];
}

/**
 * Engine-agnostic asset importer interface (Unity-first per Section 1.3; Unreal can be added later).
 */
export interface IEngineAssetImporter {
  readonly targetEngine: 'unity';
  planImport(params: PlanImportParams): UnityAssetImportRecord;
  executeApprovedImport(params: ExecuteImportParams): Promise<UnityAssetImportRecord>;
  rollbackImport(params: RollbackImportParams): Promise<{
    record: UnityAssetImportRecord;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
  }>;
}

export function sanitizeUnityDestinationDir(inputDir: string): string {
  const trimmed = inputDir.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new AnimationEnforcementError('INVALID_PATH', 'Destination directory must be non-empty.', 400);
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    throw new AnimationEnforcementError(
      'INVALID_PATH',
      `Destination path "${trimmed}" must be relative to the Unity project root (e.g., Assets/Art/Animations/Hero).`,
      400
    );
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new AnimationEnforcementError('INVALID_PATH', 'Destination directory cannot be empty.', 400);
  }
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg)) {
      throw new AnimationEnforcementError(
        'INVALID_PATH',
        `Destination path "${trimmed}" contains a forbidden path segment ("${seg}").`,
        400
      );
    }
  }
  return segments.join('/');
}

function deterministicUnityGuid(seed: string): string {
  return crypto.createHash('md5').update(seed).digest('hex');
}

function filterModeToUnityInt(mode: UnityImportConfig['filterMode']): number {
  if (mode === 'Point') return 0;
  if (mode === 'Bilinear') return 1;
  return 2;
}

function buildUnitySpritesheetMetaYaml(
  assetGuid: string,
  config: UnityImportConfig
): string {
  const spriteBlocks = config.slices
    .map((slice, idx) => {
      const internalId = 21300000 + idx * 2;
      return [
        `      - serializedVersion: 2`,
        `        name: ${slice.name}`,
        `        rect:`,
        `          serializedVersion: 2`,
        `          x: ${slice.x}`,
        `          y: ${slice.y}`,
        `          width: ${slice.width}`,
        `          height: ${slice.height}`,
        `        alignment: 7`,
        `        pivot: {x: ${config.pivotX}, y: ${config.pivotY}}`,
        `        border: {x: 0, y: 0, z: 0, w: 0}`,
        `        internalID: ${internalId}`,
      ].join('\n');
    })
    .join('\n');

  return [
    `fileFormatVersion: 2`,
    `guid: ${assetGuid}`,
    `TextureImporter:`,
    `  internalIDToNameTable: []`,
    `  serializedVersion: 12`,
    `  textureType: 8`,
    `  spriteMode: ${config.spriteMode === 'Multiple' ? 2 : 1}`,
    `  spritePixelsToUnits: ${config.pixelsPerUnit}`,
    `  spritePivot: {x: ${config.pivotX}, y: ${config.pivotY}}`,
    `  alphaIsTransparency: 1`,
    `  textureSettings:`,
    `    filterMode: ${filterModeToUnityInt(config.filterMode)}`,
    `  spriteSheet:`,
    `    serializedVersion: 2`,
    `    sprites:`,
    spriteBlocks || '      []',
    `  userData: Generated by GameDev AI Workspace Animation Art Studio`,
    '',
  ].join('\n');
}

function buildUnityAnimationClipYaml(
  assetId: string,
  assetVersionId: string,
  spritesheetGuid: string,
  config: UnityImportConfig
): string {
  const frameDuration = 1 / Math.max(1, config.fps);
  const keyframes = config.slices
    .map((slice, idx) => {
      const timeSec = Number((idx * frameDuration).toFixed(4));
      const fileId = 21300000 + idx * 2;
      return [
        `      - time: ${timeSec}`,
        `        value: {fileID: ${fileId}, guid: ${spritesheetGuid}, type: 3} # ${slice.name}`,
      ].join('\n');
    })
    .join('\n');

  const stopTime = Number((Math.max(1, config.slices.length) * frameDuration).toFixed(4));

  return [
    `%YAML 1.1`,
    `%TAG !u! tag:unity3d.com,2011:`,
    `--- !u!74 &7400000`,
    `AnimationClip:`,
    `  m_ObjectHideFlags: 0`,
    `  m_Name: ${assetId}_Clip`,
    `  m_Legacy: 0`,
    `  m_Compressed: 0`,
    `  m_SampleRate: ${config.fps}`,
    `  m_WrapMode: ${config.loopTime ? 2 : 1}`,
    `  m_AnimationClipSettings:`,
    `    m_StartTime: 0`,
    `    m_StopTime: ${stopTime}`,
    `    m_LoopTime: ${config.loopTime ? 1 : 0}`,
    `  m_PPtrCurves:`,
    `  - curve:`,
    keyframes || '      []',
    `    attribute: m_Sprite`,
    `    path: `,
    `    classID: 212`,
    `  m_EditorUserData: assetVersionId=${assetVersionId}`,
    '',
  ].join('\n');
}

function buildUnitySingleSpriteMetaYaml(
  assetGuid: string,
  pixelsPerUnit: number,
  pivotX: number,
  pivotY: number,
  filterMode: UnityImportConfig['filterMode']
): string {
  return [
    `fileFormatVersion: 2`,
    `guid: ${assetGuid}`,
    `TextureImporter:`,
    `  internalIDToNameTable: []`,
    `  serializedVersion: 12`,
    `  textureType: 8`,
    `  spriteMode: 1`,
    `  spritePixelsToUnits: ${pixelsPerUnit}`,
    `  spritePivot: {x: ${pivotX}, y: ${pivotY}}`,
    `  alphaIsTransparency: 1`,
    `  textureSettings:`,
    `    filterMode: ${filterModeToUnityInt(filterMode)}`,
    `  userData: Generated by GameDev AI Workspace 2D Skeletal Module (${UNITY_2D_ANIMATION_PACKAGE})`,
    '',
  ].join('\n');
}

function buildUnitySkeletalAnimationClipYaml(
  assetId: string,
  assetVersionId: string,
  rig: Skeletal2DRigRecord,
  clip: Skeletal2DClipRecord
): string {
  const bonesById = new Map(rig.bones.map((b) => [b.boneId, b]));
  const grouped = new Map<string, typeof clip.keyframes>();
  for (const kf of clip.keyframes) {
    const arr = grouped.get(kf.boneId) ?? [];
    arr.push(kf);
    grouped.set(kf.boneId, arr);
  }

  const eulerCurveBlocks: string[] = [];
  const positionCurveBlocks: string[] = [];

  for (const [boneId, kfs] of grouped.entries()) {
    const bone = bonesById.get(boneId);
    if (!bone) continue;
    const bonePath = buildBoneHierarchyPath(boneId, bonesById);
    const sorted = [...kfs].sort((a, b) => a.timeSec - b.timeSec);
    const rotKeys = sorted
      .map(
        (k) =>
          [
            `      - serializedVersion: 3`,
            `        time: ${Number(k.timeSec.toFixed(4))}`,
            `        value: {x: 0, y: 0, z: ${Number((bone.restRotationDeg + k.rotationDeg).toFixed(3))}}`,
            `        inSlope: {x: 0, y: 0, z: 0}`,
            `        outSlope: {x: 0, y: 0, z: 0}`,
          ].join('\n')
      )
      .join('\n');

    eulerCurveBlocks.push(
      [
        `  - curve:`,
        `      serializedVersion: 2`,
        `      m_Curve:`,
        rotKeys,
        `    path: ${bonePath}`,
      ].join('\n')
    );

    const hasPosOffset = sorted.some((k) => Math.abs(k.x) > 0.0001 || Math.abs(k.y) > 0.0001);
    if (hasPosOffset) {
      const ppu = Math.max(1, rig.pixelsPerUnit);
      const posKeys = sorted
        .map(
          (k) =>
            [
              `      - serializedVersion: 3`,
              `        time: ${Number(k.timeSec.toFixed(4))}`,
              `        value: {x: ${Number(((bone.restX + k.x) / ppu).toFixed(4))}, y: ${Number(
                (-(bone.restY + k.y) / ppu).toFixed(4)
              )}, z: 0}`,
              `        inSlope: {x: 0, y: 0, z: 0}`,
              `        outSlope: {x: 0, y: 0, z: 0}`,
            ].join('\n')
        )
        .join('\n');

      positionCurveBlocks.push(
        [
          `  - curve:`,
          `      serializedVersion: 2`,
          `      m_Curve:`,
          posKeys,
          `    path: ${bonePath}`,
        ].join('\n')
      );
    }
  }

  return [
    `%YAML 1.1`,
    `%TAG !u! tag:unity3d.com,2011:`,
    `--- !u!74 &7400000`,
    `AnimationClip:`,
    `  m_ObjectHideFlags: 0`,
    `  m_Name: ${assetId}_SkeletalClip`,
    `  m_Legacy: 0`,
    `  m_Compressed: 0`,
    `  m_SampleRate: ${clip.fps}`,
    `  m_WrapMode: ${clip.loopEnabled ? 2 : 1}`,
    `  m_AnimationClipSettings:`,
    `    m_StartTime: 0`,
    `    m_StopTime: ${Number(clip.durationSec.toFixed(4))}`,
    `    m_LoopTime: ${clip.loopEnabled ? 1 : 0}`,
    `  m_EulerCurves:`,
    eulerCurveBlocks.length > 0 ? eulerCurveBlocks.join('\n') : '  []',
    `  m_PositionCurves:`,
    positionCurveBlocks.length > 0 ? positionCurveBlocks.join('\n') : '  []',
    `  m_EditorUserData: assetVersionId=${assetVersionId};targetUnityPackage=${UNITY_2D_ANIMATION_PACKAGE}`,
    '',
  ].join('\n');
}

function buildUnity3DAnimationClipYaml(
  assetId: string,
  assetVersionId: string,
  skeleton: Character3DSkeletonRecord,
  clip: Character3DMotionClipRecord
): string {
  const bonesById = new Map(skeleton.bones.map((b) => [b.boneId, b]));
  const grouped = new Map<string, typeof clip.keyframes>();
  for (const kf of clip.keyframes) {
    const arr = grouped.get(kf.boneId) ?? [];
    arr.push(kf);
    grouped.set(kf.boneId, arr);
  }

  const eulerCurveBlocks: string[] = [];
  const positionCurveBlocks: string[] = [];

  for (const [boneId, kfs] of grouped.entries()) {
    const bone = bonesById.get(boneId);
    if (!bone) continue;
    const sorted = [...kfs].sort((a, b) => a.timeSec - b.timeSec);
    const rotKeys = sorted
      .map(
        (k) =>
          [
            `      - serializedVersion: 3`,
            `        time: ${Number(k.timeSec.toFixed(4))}`,
            `        value: {x: ${Number((bone.bindEulerDeg.x + k.rotX).toFixed(3))}, y: ${Number(
              (bone.bindEulerDeg.y + k.rotY).toFixed(3)
            )}, z: ${Number((bone.bindEulerDeg.z + k.rotZ).toFixed(3))}}`,
            `        inSlope: {x: 0, y: 0, z: 0}`,
            `        outSlope: {x: 0, y: 0, z: 0}`,
          ].join('\n')
      )
      .join('\n');

    eulerCurveBlocks.push(
      [
        `  - curve:`,
        `      serializedVersion: 2`,
        `      m_Curve:`,
        rotKeys,
        `    path: ${bone.unityPath}`,
      ].join('\n')
    );

    const hasPos = sorted.some(
      (k) =>
        Math.abs(k.posX) > 0.0001 ||
        Math.abs(k.posY) > 0.0001 ||
        Math.abs(k.posZ) > 0.0001
    );
    if (hasPos) {
      const posKeys = sorted
        .map((k) => {
          const dx = k.posX;
          const dy = k.posY;
          const dz = k.posZ;
          return [
            `      - serializedVersion: 3`,
            `        time: ${Number(k.timeSec.toFixed(4))}`,
            `        value: {x: ${Number((bone.bindPosition.x + dx).toFixed(4))}, y: ${Number(
              (bone.bindPosition.y + dy).toFixed(4)
            )}, z: ${Number((bone.bindPosition.z + dz).toFixed(4))}}`,
            `        inSlope: {x: 0, y: 0, z: 0}`,
            `        outSlope: {x: 0, y: 0, z: 0}`,
          ].join('\n');
        })
        .join('\n');

      positionCurveBlocks.push(
        [
          `  - curve:`,
          `      serializedVersion: 2`,
          `      m_Curve:`,
          posKeys,
          `    path: ${bone.unityPath}`,
        ].join('\n')
      );
    }
  }

  const bakePosXZ = clip.rootMotionMode === 'apply_root_motion' ? 0 : 1;
  const bakePosY = clip.rootMotionMode === 'apply_root_motion' ? 0 : 1;

  return [
    `%YAML 1.1`,
    `%TAG !u! tag:unity3d.com,2011:`,
    `--- !u!74 &7400000`,
    `AnimationClip:`,
    `  m_ObjectHideFlags: 0`,
    `  m_Name: ${assetId}_Motion3D`,
    `  m_Legacy: 0`,
    `  m_Compressed: 0`,
    `  m_SampleRate: ${clip.fps}`,
    `  m_WrapMode: ${clip.loopEnabled ? 2 : 1}`,
    `  m_AnimationClipSettings:`,
    `    m_StartTime: 0`,
    `    m_StopTime: ${Number(clip.durationSec.toFixed(4))}`,
    `    m_LoopTime: ${clip.loopEnabled ? 1 : 0}`,
    `    m_LoopBlendOrientation: 1`,
    `    m_LoopBlendPositionY: ${bakePosY}`,
    `    m_LoopBlendPositionXZ: ${bakePosXZ}`,
    `  m_EulerCurves:`,
    eulerCurveBlocks.length > 0 ? eulerCurveBlocks.join('\n') : '  []',
    `  m_PositionCurves:`,
    positionCurveBlocks.length > 0 ? positionCurveBlocks.join('\n') : '  []',
    `  m_EditorUserData: assetVersionId=${assetVersionId};rigType=${skeleton.rigType};rootMotionMode=${clip.rootMotionMode};nativeFbxFabricated=false`,
    '',
  ].join('\n');
}

export class Unity2DAssetImporter implements IEngineAssetImporter {
  public readonly targetEngine = 'unity' as const;
  private readonly gitService?: GitService;
  private readonly recoveryService?: RecoveryService;

  constructor(options?: { gitService?: GitService; recoveryService?: RecoveryService }) {
    this.gitService = options?.gitService;
    this.recoveryService = options?.recoveryService;
  }

  public planImport(params: PlanImportParams): UnityAssetImportRecord {
    const safeDestRel = sanitizeUnityDestinationDir(params.destinationDir);
    const destRootAbs = ensurePathInsideRoot(
      params.targetProjectRoot,
      path.resolve(params.targetProjectRoot, safeDestRel)
    );

    const isSkeletal = params.task.animationType === '2d_skeletal';
    const is3DCharacter = params.task.animationType === '3d_character';

    if (isSkeletal && (!params.skeletalRig || !params.skeletalClip)) {
      throw new AnimationEnforcementError(
        'VALIDATION_REQUIRED_OR_BLOCKED',
        'Cannot plan Unity 2D Skeletal import: structured skeletal rig or clip data is missing for this version.',
        409
      );
    }

    if (is3DCharacter && (!params.character3dSkeleton || !params.character3dClip)) {
      throw new AnimationEnforcementError(
        'VALIDATION_REQUIRED_OR_BLOCKED',
        'Cannot plan Unity 3D Character import: structured 3D skeleton or motion clip data is missing for this version.',
        409
      );
    }

    const validFrames = params.version.frames.filter((f) => !f.isCorrupted);
    if (!isSkeletal && !is3DCharacter && (validFrames.length === 0 || !params.version.spritesheetPath)) {
      throw new AnimationEnforcementError(
        'VALIDATION_REQUIRED_OR_BLOCKED',
        'Cannot plan Unity 2D import: asset version has no valid spritesheet or frames.',
        409
      );
    }

    const slices = validFrames.map((frame, idx) => ({
      name: `${params.version.assetId}_${idx}`,
      x: idx * params.version.widthPx,
      y: 0,
      width: params.version.widthPx,
      height: params.version.heightPx,
    }));

    const unityImportConfig: UnityImportConfig = {
      spriteMode: isSkeletal || is3DCharacter ? 'Single' : slices.length > 1 ? 'Multiple' : 'Single',
      pixelsPerUnit: params.pixelsPerUnit,
      pivotX: params.version.pivotX,
      pivotY: params.version.pivotY,
      filterMode: params.filterMode,
      fps: params.fps,
      loopTime: params.loopTime,
      generateAnimationClipMetadata: true,
      requiredUnityPackages: isSkeletal ? [UNITY_2D_ANIMATION_PACKAGE] : undefined,
      rigType3d: is3DCharacter ? params.character3dSkeleton?.rigType : undefined,
      rootMotionMode3d: is3DCharacter ? params.character3dClip?.rootMotionMode : undefined,
      exportFormat3d: is3DCharacter ? params.character3dSkeleton?.exportFormat : undefined,
      fbxDisclosure: is3DCharacter ? FBX_TRUTHFULNESS_DISCLOSURE : undefined,
      slices,
    };

    const candidateSpecs: Array<{ rel: string; description: string }> = is3DCharacter
      ? [
          {
            rel: `${safeDestRel}/${params.version.assetId}_Skeleton3D.json`,
            description: `Structured 3D Skeleton JSON (${params.character3dSkeleton?.rigType ?? 'humanoid'}, ${params.character3dSkeleton?.bones.length ?? 0} bones, Unity animationType=${params.character3dSkeleton?.skeletonMetadata.unityAvatarAnimationType ?? 3})`,
          },
          {
            rel: `${safeDestRel}/${params.version.assetId}_MotionClip3D.json`,
            description: `Structured 3D Motion Clip JSON (${params.character3dClip?.keyframes.length ?? 0} keyframes, ${params.fps} FPS, rootMotion=${params.character3dClip?.rootMotionMode ?? 'in_place'})`,
          },
          {
            rel: `${safeDestRel}/${params.version.assetId}_Motion3D.anim`,
            description: `Unity ASCII 3D AnimationClip YAML with 3D Euler/Position bone curves (${params.fps} FPS, loop=${params.loopTime ? 'true' : 'false'}, no fabricated .fbx)`,
          },
          {
            rel: `${safeDestRel}/${params.version.assetId}_Unity3DAvatarSetup.json`,
            description: `Unity ${params.character3dSkeleton?.rigType === 'humanoid' ? 'Humanoid Mecanim Avatar' : 'Generic Rig'} setup manifest with explicit FBX non-fabrication disclosure`,
          },
          ...(params.version.spritesheetPath
            ? [
                {
                  rel: `${safeDestRel}/${params.version.assetId}_preview_turntable.png`,
                  description: 'Orthographic 3D turntable reference preview PNG (non-authoritative visual preview)',
                },
              ]
            : []),
        ]
      : isSkeletal
        ? [
            ...(params.skeletalRig?.layers ?? []).flatMap((layer) => [
              {
                rel: `${safeDestRel}/layers/${layer.fileName}`,
                description: `Layered 2D Skeletal character part PNG (${layer.name}, bound to bone "${layer.boneId}", z=${layer.zOrder})`,
              },
              {
                rel: `${safeDestRel}/layers/${layer.fileName}.meta`,
                description: `Unity Single-Sprite TextureImporter metadata (PPU ${params.pixelsPerUnit}, pivot ${layer.pivotX},${layer.pivotY})`,
              },
            ]),
            {
              rel: `${safeDestRel}/${params.version.assetId}_SkeletalRig.json`,
              description: `Structured 2D Skeletal Rig JSON (${params.skeletalRig?.bones.length ?? 0} bones, ${params.skeletalRig?.joints.length ?? 0} joints, target ${UNITY_2D_ANIMATION_PACKAGE})`,
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_SkeletalClip.json`,
              description: `Structured 2D Skeletal Keyframe Clip JSON (${params.skeletalClip?.keyframes.length ?? 0} keyframes, ${params.fps} FPS)`,
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_SkeletalClip.anim`,
              description: `Unity AnimationClip YAML with bone transform curves (${params.fps} FPS, loop=${params.loopTime ? 'true' : 'false'})`,
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_Unity2DSkeletalSetup.json`,
              description: `Unity dependency manifest declaring required package ${UNITY_2D_ANIMATION_PACKAGE} and setup checklist`,
            },
            ...(params.version.spritesheetPath
              ? [
                  {
                    rel: `${safeDestRel}/${params.version.assetId}_preview_spritesheet.png`,
                    description: 'Baked FK reference preview spritesheet PNG (non-authoritative visual preview)',
                  },
                ]
              : []),
          ]
        : [
            {
              rel: `${safeDestRel}/${params.version.assetId}_spritesheet.png`,
              description: 'Packed 2D Sprite Sheet PNG',
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_spritesheet.png.meta`,
              description: `Unity TextureImporter metadata (${unityImportConfig.spriteMode}, ${slices.length} slices, PPU ${params.pixelsPerUnit})`,
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_AnimationData.json`,
              description: 'Animation lineage & Unity clip timing metadata JSON',
            },
            {
              rel: `${safeDestRel}/${params.version.assetId}_Clip.anim`,
              description: `Unity 2D Sprite AnimationClip (${params.fps} FPS, loop=${params.loopTime ? 'true' : 'false'})`,
            },
            ...validFrames.map((f) => ({
              rel: `${safeDestRel}/frames/${f.fileName}`,
              description: `Individual processed PNG frame #${f.index}`,
            })),
          ];

    const proposedFiles: UnityAssetImportRecord['proposedFiles'] = [];
    const overwrittenFiles: string[] = [];

    for (const spec of candidateSpecs) {
      const targetAbs = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, spec.rel)
      );
      if (!targetAbs.startsWith(`${destRootAbs}${path.sep}`)) {
        throw new AnimationEnforcementError('INVALID_PATH', `File "${spec.rel}" escapes destination directory.`, 400);
      }
      const exists = fs.existsSync(targetAbs);
      proposedFiles.push({
        relativePath: spec.rel,
        action: exists ? 'overwrite' : 'create',
        description: spec.description,
      });
      if (exists) {
        overwrittenFiles.push(spec.rel);
      }
    }

    const now = new Date().toISOString();
    return {
      id: `uimp_${uuidv4().slice(0, 12)}`,
      projectId: params.projectId,
      animationTaskId: params.task.id,
      assetVersionId: params.version.id,
      targetEngine: 'unity',
      destinationDir: safeDestRel,
      proposedFiles,
      overwrittenFiles,
      unityImportConfig,
      approvalStatus: 'awaiting_approval',
      approvedBy: null,
      approvedAt: null,
      recoveryTaskId: null,
      gitCheckpointRef: null,
      gitCommitHash: null,
      postImportValidation: null,
      importedFiles: [],
      errorMessage: null,
      createdBy: params.createdBy,
      createdAt: now,
      updatedAt: now,
    };
  }

  public async executeApprovedImport(params: ExecuteImportParams): Promise<UnityAssetImportRecord> {
    const rec = { ...params.importRecord };
    const safeDestRel = sanitizeUnityDestinationDir(rec.destinationDir);
    const now = new Date().toISOString();

    // Re-check disk right before writing so silent overwrites can NEVER happen
    const currentOverwrites: string[] = [];
    for (const fileSpec of rec.proposedFiles) {
      const absTarget = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, fileSpec.relativePath)
      );
      if (fs.existsSync(absTarget)) {
        currentOverwrites.push(fileSpec.relativePath);
      }
    }

    if (currentOverwrites.length > 0 && !params.allowOverwrite) {
      throw new AnimationEnforcementError(
        'UNITY_OVERWRITE_CONFIRMATION_REQUIRED',
        `Import would overwrite ${currentOverwrites.length} existing Unity asset(s) (${currentOverwrites.slice(0, 3).join(', ')}). Explicit overwrite confirmation is required.`,
        409,
        { overwrittenFiles: currentOverwrites }
      );
    }

    const recoveryTaskId = `unity_import_${rec.id}`;
    let gitCheckpointRef: string | null = null;
    let gitCommitHash: string | null = null;

    if (this.gitService && fs.existsSync(params.targetProjectRoot)) {
      try {
        const ckpt = await this.gitService.createNonDestructiveCheckpoint(
          rec.projectId,
          params.targetProjectRoot,
          recoveryTaskId,
          rec.proposedFiles.map((f) => f.relativePath),
          `Unity 2D import checkpoint for ${params.version.assetId} rev ${params.version.revisionNumber}`
        );
        if (ckpt) {
          gitCheckpointRef = ckpt.checkpointRef;
          gitCommitHash = ckpt.headCommit;
        }
      } catch {
        // Non-Git project or empty repo: binary pre-import backup directory still guarantees full rollback
      }
    }

    const backupDir = ensurePathInsideRoot(
      params.allowedStorageRoot,
      path.join(params.allowedStorageRoot, 'import-backups', rec.id)
    );
    fs.mkdirSync(backupDir, { recursive: true });

    const isSkeletal = Boolean(params.skeletalRig && params.skeletalClip);
    const is3DCharacter = Boolean(params.character3dSkeleton && params.character3dClip);
    const filesToWrite: Array<{ relativePath: string; buffer: Buffer }> = [];
    const spritesheetGuid = deterministicUnityGuid(`${rec.projectId}:${safeDestRel}:${params.version.assetId}`);

    if (is3DCharacter && params.character3dSkeleton && params.character3dClip) {
      const skeleton = params.character3dSkeleton;
      const clip3d = params.character3dClip;
      const humanDescription = Object.entries(skeleton.humanoidBoneMap).map(([humanName, boneId]) => {
        const bone = skeleton.bones.find((b) => b.boneId === boneId);
        return {
          humanName,
          boneName: bone?.name ?? boneId,
          unityPath: bone?.unityPath ?? boneId,
        };
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_Skeleton3D.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              skeletonId: skeleton.id,
              skeletonVersion: skeleton.skeletonVersion,
              assetId: skeleton.assetId,
              assetVersionId: params.version.id,
              rigType: skeleton.rigType,
              unityAvatarAnimationType: skeleton.skeletonMetadata.unityAvatarAnimationType,
              coordinateSpace: skeleton.coordinateSpace,
              exportFormat: skeleton.exportFormat,
              nativeFbxFabricated: false,
              fbxDisclosure: FBX_TRUTHFULNESS_DISCLOSURE,
              bones: skeleton.bones,
              humanoidBoneMap: skeleton.humanoidBoneMap,
              skeletonMetadata: skeleton.skeletonMetadata,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_MotionClip3D.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              clipId: clip3d.id,
              skeletonId: skeleton.id,
              clipName: clip3d.clipName,
              presetName: clip3d.presetName,
              motionSource: skeleton.motionSource,
              fps: rec.unityImportConfig.fps,
              durationSec: clip3d.durationSec,
              loopEnabled: rec.unityImportConfig.loopTime,
              rootMotionMode: clip3d.rootMotionMode,
              motionParams: clip3d.motionParams,
              retargetingReport: clip3d.retargetingReport,
              keyframes: clip3d.keyframes,
              revisionNote: clip3d.revisionNote,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_Motion3D.anim`,
        buffer: Buffer.from(
          buildUnity3DAnimationClipYaml(params.version.assetId, params.version.id, skeleton, {
            ...clip3d,
            fps: rec.unityImportConfig.fps,
            loopEnabled: rec.unityImportConfig.loopTime,
          }),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_Unity3DAvatarSetup.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              importId: rec.id,
              projectId: rec.projectId,
              assetId: params.version.assetId,
              assetVersionId: params.version.id,
              revisionNumber: params.version.revisionNumber,
              rigType: skeleton.rigType,
              animationType: skeleton.rigType === 'humanoid' ? 3 : 2,
              humanDescription,
              rootMotionMode: clip3d.rootMotionMode,
              retargetingCompatible: clip3d.retargetingReport.compatible,
              exportFormat: 'unity_anim_yaml_and_rig_json',
              nativeFbxFabricated: false,
              fbxDisclosure: FBX_TRUTHFULNESS_DISCLOSURE,
              setupSteps:
                skeleton.rigType === 'humanoid'
                  ? [
                      `1. Configure your 3D character ModelImporter Rig tab to Animation Type = Humanoid (animationType=3) in Unity.`,
                      `2. Verify the ${humanDescription.length} Mecanim bone mappings against "${params.version.assetId}_Skeleton3D.json".`,
                      `3. Assign "${params.version.assetId}_Motion3D.anim" to an Animator Controller and verify Root Transform Position settings (${clip3d.rootMotionMode}).`,
                    ]
                  : [
                      `1. Configure your 3D character ModelImporter Rig tab to Animation Type = Generic (animationType=2) in Unity.`,
                      `2. Match the bone hierarchy paths in "${params.version.assetId}_Skeleton3D.json" to your character root GameObject.`,
                      `3. Assign "${params.version.assetId}_Motion3D.anim" to the Animator Controller (${clip3d.rootMotionMode}).`,
                    ],
              importedAt: now,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      if (params.version.spritesheetPath) {
        const previewSrc = ensurePathInsideRoot(
          params.allowedStorageRoot,
          path.resolve(params.allowedStorageRoot, params.version.spritesheetPath)
        );
        if (fs.existsSync(previewSrc)) {
          filesToWrite.push({
            relativePath: `${safeDestRel}/${params.version.assetId}_preview_turntable.png`,
            buffer: fs.readFileSync(previewSrc),
          });
        }
      }
    } else if (isSkeletal && params.skeletalRig && params.skeletalClip) {
      const rig = params.skeletalRig;
      const clip = params.skeletalClip;

      for (const layer of rig.layers) {
        const srcLayerAbs = ensurePathInsideRoot(
          params.allowedStorageRoot,
          path.resolve(params.allowedStorageRoot, layer.filePath)
        );
        const layerBuf = fs.readFileSync(srcLayerAbs);
        const layerGuid = deterministicUnityGuid(
          `${rec.projectId}:${safeDestRel}:layer:${layer.layerId}:${layer.fileName}`
        );
        filesToWrite.push({
          relativePath: `${safeDestRel}/layers/${layer.fileName}`,
          buffer: layerBuf,
        });
        filesToWrite.push({
          relativePath: `${safeDestRel}/layers/${layer.fileName}.meta`,
          buffer: Buffer.from(
            buildUnitySingleSpriteMetaYaml(
              layerGuid,
              rec.unityImportConfig.pixelsPerUnit,
              layer.pivotX,
              layer.pivotY,
              rec.unityImportConfig.filterMode
            ),
            'utf8'
          ),
        });
      }

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_SkeletalRig.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              schemaVersion: rig.rigMetadata.schemaVersion,
              rigId: rig.id,
              rigVersion: rig.rigVersion,
              assetId: rig.assetId,
              assetVersionId: params.version.id,
              dataClassification: rig.dataClassification,
              visualAssetSource: rig.visualAssetSource,
              targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
              pixelsPerUnit: rec.unityImportConfig.pixelsPerUnit,
              coordinateSpace: rig.coordinateSpace,
              bones: rig.bones,
              joints: rig.joints,
              layers: rig.layers.map((l) => ({
                layerId: l.layerId,
                name: l.name,
                partType: l.partType,
                zOrder: l.zOrder,
                visible: l.visible,
                boneId: l.boneId,
                pivotX: l.pivotX,
                pivotY: l.pivotY,
                widthPx: l.widthPx,
                heightPx: l.heightPx,
                offsetX: l.offsetX,
                offsetY: l.offsetY,
                relativePath: `layers/${l.fileName}`,
                sha256: l.sha256,
              })),
              rigMetadata: rig.rigMetadata,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_SkeletalClip.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              clipId: clip.id,
              rigId: rig.id,
              clipName: clip.clipName,
              presetName: clip.presetName,
              fps: rec.unityImportConfig.fps,
              durationSec: clip.durationSec,
              loopEnabled: rec.unityImportConfig.loopTime,
              motionParams: clip.motionParams,
              keyframes: clip.keyframes,
              revisionNote: clip.revisionNote,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_SkeletalClip.anim`,
        buffer: Buffer.from(
          buildUnitySkeletalAnimationClipYaml(params.version.assetId, params.version.id, rig, {
            ...clip,
            fps: rec.unityImportConfig.fps,
            loopEnabled: rec.unityImportConfig.loopTime,
          }),
          'utf8'
        ),
      });

      filesToWrite.push({
        relativePath: `${safeDestRel}/${params.version.assetId}_Unity2DSkeletalSetup.json`,
        buffer: Buffer.from(
          JSON.stringify(
            {
              importId: rec.id,
              projectId: rec.projectId,
              assetId: params.version.assetId,
              assetVersionId: params.version.id,
              revisionNumber: params.version.revisionNumber,
              requiredUnityPackages: [UNITY_2D_ANIMATION_PACKAGE],
              thirdPartyPackageClaims: 'None — Spine and Live2D formats are NOT fabricated.',
              setupSteps: [
                `1. Install official Unity package "${UNITY_2D_ANIMATION_PACKAGE}" via Unity Package Manager.`,
                `2. Import layered PNG parts from "${safeDestRel}/layers/" (configured as Single Sprite with PPU=${rec.unityImportConfig.pixelsPerUnit}).`,
                `3. Bind bone hierarchy from "${params.version.assetId}_SkeletalRig.json" and attach "${params.version.assetId}_SkeletalClip.anim" to the root Animator.`,
              ],
              importedAt: now,
            },
            null,
            2
          ),
          'utf8'
        ),
      });

      if (params.version.spritesheetPath) {
        const previewSheetSrc = ensurePathInsideRoot(
          params.allowedStorageRoot,
          path.resolve(params.allowedStorageRoot, params.version.spritesheetPath)
        );
        if (fs.existsSync(previewSheetSrc)) {
          filesToWrite.push({
            relativePath: `${safeDestRel}/${params.version.assetId}_preview_spritesheet.png`,
            buffer: fs.readFileSync(previewSheetSrc),
          });
        }
      }
    } else {
      const spritesheetSrc = ensurePathInsideRoot(
        params.allowedStorageRoot,
        path.resolve(params.allowedStorageRoot, params.version.spritesheetPath ?? '')
      );
      const spritesheetBuf = fs.readFileSync(spritesheetSrc);
      const metaYamlBuf = Buffer.from(
        buildUnitySpritesheetMetaYaml(spritesheetGuid, rec.unityImportConfig),
        'utf8'
      );
      const clipYamlBuf = Buffer.from(
        buildUnityAnimationClipYaml(params.version.assetId, params.version.id, spritesheetGuid, rec.unityImportConfig),
        'utf8'
      );
      const animDataBuf = Buffer.from(
        JSON.stringify(
          {
            importId: rec.id,
            projectId: rec.projectId,
            assetId: params.version.assetId,
            assetVersionId: params.version.id,
            revisionNumber: params.version.revisionNumber,
            artBibleVersion: params.version.artBibleVersion,
            contractId: params.version.contractId,
            spritesheetGuid,
            unityImportConfig: rec.unityImportConfig,
            importedAt: now,
          },
          null,
          2
        ),
        'utf8'
      );

      filesToWrite.push(
        { relativePath: `${safeDestRel}/${params.version.assetId}_spritesheet.png`, buffer: spritesheetBuf },
        { relativePath: `${safeDestRel}/${params.version.assetId}_spritesheet.png.meta`, buffer: metaYamlBuf },
        { relativePath: `${safeDestRel}/${params.version.assetId}_AnimationData.json`, buffer: animDataBuf },
        { relativePath: `${safeDestRel}/${params.version.assetId}_Clip.anim`, buffer: clipYamlBuf }
      );

      for (const frame of params.version.frames.filter((f) => !f.isCorrupted)) {
        const srcFrameAbs = ensurePathInsideRoot(
          params.allowedStorageRoot,
          path.resolve(params.allowedStorageRoot, frame.relativePath)
        );
        filesToWrite.push({
          relativePath: `${safeDestRel}/frames/${frame.fileName}`,
          buffer: fs.readFileSync(srcFrameAbs),
        });
      }
    }

    const backupEntries: BackupManifestEntry[] = [];
    const importedFiles: UnityAssetImportRecord['importedFiles'] = [];

    for (let i = 0; i < filesToWrite.length; i += 1) {
      const item = filesToWrite[i];
      const absTarget = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, item.relativePath)
      );
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });

      const existedBefore = fs.existsSync(absTarget);
      let beforeSha256: string | null = null;
      let backupFileName: string | null = null;
      if (existedBefore) {
        const beforeBuf = fs.readFileSync(absTarget);
        beforeSha256 = sha256Buffer(beforeBuf);
        backupFileName = `before_${i}_${path.basename(absTarget)}.bak`;
        fs.writeFileSync(path.join(backupDir, backupFileName), beforeBuf);
      }

      fs.writeFileSync(absTarget, item.buffer);
      const importedSha256 = sha256Buffer(item.buffer);

      backupEntries.push({
        relativePath: item.relativePath,
        existedBefore,
        beforeSha256,
        importedSha256,
        backupFileName,
      });
      importedFiles.push({
        relativePath: item.relativePath,
        sha256: importedSha256,
        byteSize: item.buffer.length,
      });
    }

    const manifest: BackupManifest = {
      importId: rec.id,
      createdAt: now,
      entries: backupEntries,
    };
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    // Run real Post-Import Compatibility Validation on the actual files written inside the Unity project
    const checks: Array<{ check: string; passed: boolean; detail: string }> = [];

    // 1. All imported files exist & SHA-256 match
    let allHashesMatch = true;
    for (const f of importedFiles) {
      const absTarget = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, f.relativePath)
      );
      if (!fs.existsSync(absTarget) || sha256Buffer(fs.readFileSync(absTarget)) !== f.sha256) {
        allHashesMatch = false;
      }
    }
    checks.push({
      check: 'imported_files_sha256_integrity',
      passed: allHashesMatch && importedFiles.length > 0,
      detail: allHashesMatch
        ? `Verified ${importedFiles.length} imported file(s) exist on disk with matching SHA-256 hashes.`
        : 'One or more imported files failed disk existence or SHA-256 verification.',
    });

    if (is3DCharacter && params.character3dSkeleton && params.character3dClip) {
      const skeleton = params.character3dSkeleton;
      const clip3d = params.character3dClip;

      // 2. Verify Skeleton3D.json and Unity3DAvatarSetup.json on disk
      let avatarOk = false;
      let avatarDetail = 'Failed to parse Skeleton3D.json or Unity3DAvatarSetup.json.';
      try {
        const skelPath = ensurePathInsideRoot(
          params.targetProjectRoot,
          path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_Skeleton3D.json`)
        );
        const avatarPath = ensurePathInsideRoot(
          params.targetProjectRoot,
          path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_Unity3DAvatarSetup.json`)
        );
        const parsedSkel = JSON.parse(fs.readFileSync(skelPath, 'utf8')) as {
          rigType?: string;
          bones?: unknown[];
          nativeFbxFabricated?: boolean;
        };
        const parsedAvatar = JSON.parse(fs.readFileSync(avatarPath, 'utf8')) as {
          animationType?: number;
          humanDescription?: unknown[];
          nativeFbxFabricated?: boolean;
          fbxDisclosure?: string;
        };
        const expectedAnimType = skeleton.rigType === 'humanoid' ? 3 : 2;
        const humanDescOk =
          skeleton.rigType === 'humanoid'
            ? Array.isArray(parsedAvatar.humanDescription) && parsedAvatar.humanDescription.length >= 15
            : true;
        avatarOk =
          parsedSkel.rigType === skeleton.rigType &&
          Array.isArray(parsedSkel.bones) &&
          parsedSkel.bones.length === skeleton.bones.length &&
          parsedSkel.nativeFbxFabricated === false &&
          parsedAvatar.animationType === expectedAnimType &&
          parsedAvatar.nativeFbxFabricated === false &&
          humanDescOk;
        avatarDetail = `Verified Skeleton3D.json (${parsedSkel.bones?.length ?? 0} bones, rigType=${parsedSkel.rigType ?? 'missing'}) and Unity3DAvatarSetup.json (animationType=${parsedAvatar.animationType ?? -1}, humanDescription=${parsedAvatar.humanDescription?.length ?? 0}).`;
      } catch (err) {
        avatarDetail = err instanceof Error ? err.message : String(err);
      }
      checks.push({
        check: 'unity_3d_skeleton_and_avatar_json',
        passed: avatarOk,
        detail: avatarDetail,
      });

      // 3. Verify Motion3D.anim YAML
      const anim3dPath = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_Motion3D.anim`)
      );
      const anim3dText = fs.existsSync(anim3dPath) ? fs.readFileSync(anim3dPath, 'utf8') : '';
      const anim3dOk =
        anim3dText.includes(`m_SampleRate: ${rec.unityImportConfig.fps}`) &&
        anim3dText.includes('m_EulerCurves:') &&
        anim3dText.includes('m_LoopBlendPositionXZ:') &&
        anim3dText.includes(`rigType=${skeleton.rigType}`) &&
        anim3dText.includes(`rootMotionMode=${clip3d.rootMotionMode}`) &&
        anim3dText.includes('nativeFbxFabricated=false');
      checks.push({
        check: 'unity_3d_animation_clip_yaml',
        passed: anim3dOk,
        detail: anim3dOk
          ? `Verified Motion3D.anim ASCII YAML (${rec.unityImportConfig.fps} FPS, rigType=${skeleton.rigType}, rootMotionMode=${clip3d.rootMotionMode}, 3D Euler curves).`
          : 'Motion3D.anim YAML missing expected sample rate, 3D curves, root-motion flag, or rig metadata.',
      });

      // 4. Verify zero fabricated .fbx files & explicit FBX disclosure
      const hasFabricatedFbx = importedFiles.some((f) => f.relativePath.toLowerCase().endsWith('.fbx'));
      let disclosurePresent = false;
      try {
        const avatarPath = ensurePathInsideRoot(
          params.targetProjectRoot,
          path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_Unity3DAvatarSetup.json`)
        );
        const parsedAvatar = JSON.parse(fs.readFileSync(avatarPath, 'utf8')) as {
          fbxDisclosure?: string;
          nativeFbxFabricated?: boolean;
        };
        disclosurePresent =
          parsedAvatar.nativeFbxFabricated === false &&
          typeof parsedAvatar.fbxDisclosure === 'string' &&
          parsedAvatar.fbxDisclosure.includes('.fbx');
      } catch {
        disclosurePresent = false;
      }
      checks.push({
        check: 'unity_3d_fbx_truthfulness_no_fabrication',
        passed: !hasFabricatedFbx && disclosurePresent,
        detail:
          !hasFabricatedFbx && disclosurePresent
            ? 'Verified zero fabricated .fbx files written and explicit FBX non-fabrication disclosure present in Unity3DAvatarSetup.json.'
            : 'FBX truthfulness verification failed (unexpected .fbx file or missing disclosure).',
      });
    } else if (isSkeletal && params.skeletalRig && params.skeletalClip) {
      // 2. Every imported layer PNG decodes cleanly & .meta contains PPU
      let layersOk = true;
      let decodedLayers = 0;
      for (const layer of params.skeletalRig.layers) {
        try {
          const absLayer = ensurePathInsideRoot(
            params.targetProjectRoot,
            path.resolve(params.targetProjectRoot, `${safeDestRel}/layers/${layer.fileName}`)
          );
          const decoded = decodePngRgba(fs.readFileSync(absLayer));
          if (decoded.width <= 0 || decoded.height <= 0) layersOk = false;
          const metaText = fs.readFileSync(`${absLayer}.meta`, 'utf8');
          if (!metaText.includes(`spritePixelsToUnits: ${rec.unityImportConfig.pixelsPerUnit}`)) {
            layersOk = false;
          }
          decodedLayers += 1;
        } catch {
          layersOk = false;
        }
      }
      checks.push({
        check: 'unity_skeletal_layer_png_and_meta',
        passed: layersOk && decodedLayers === params.skeletalRig.layers.length,
        detail: layersOk
          ? `Verified ${decodedLayers} layered RGBA PNG sprite(s) and Unity Single-Sprite .meta files (PPU=${rec.unityImportConfig.pixelsPerUnit}).`
          : 'One or more layered skeletal PNGs or .meta files failed decode or PPU verification.',
      });

      // 3. Structured SkeletalRig.json parses with matching bone/layer counts & com.unity.2d.animation
      let rigJsonOk = false;
      let rigJsonDetail = 'Failed to parse SkeletalRig.json.';
      try {
        const rigPath = ensurePathInsideRoot(
          params.targetProjectRoot,
          path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_SkeletalRig.json`)
        );
        const parsedRig = JSON.parse(fs.readFileSync(rigPath, 'utf8')) as {
          targetUnityPackage?: string;
          bones?: unknown[];
          layers?: unknown[];
        };
        rigJsonOk =
          parsedRig.targetUnityPackage === UNITY_2D_ANIMATION_PACKAGE &&
          Array.isArray(parsedRig.bones) &&
          parsedRig.bones.length === params.skeletalRig.bones.length &&
          Array.isArray(parsedRig.layers) &&
          parsedRig.layers.length === params.skeletalRig.layers.length;
        rigJsonDetail = `Verified SkeletalRig.json (${parsedRig.bones?.length ?? 0} bones, ${parsedRig.layers?.length ?? 0} layers, package=${parsedRig.targetUnityPackage ?? 'missing'}).`;
      } catch (err) {
        rigJsonDetail = err instanceof Error ? err.message : String(err);
      }
      checks.push({
        check: 'unity_skeletal_rig_json_schema',
        passed: rigJsonOk,
        detail: rigJsonDetail,
      });

      // 4. Unity SkeletalClip.anim contains m_SampleRate, m_EulerCurves, and bone hierarchy paths
      const clipPath = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_SkeletalClip.anim`)
      );
      const clipText = fs.existsSync(clipPath) ? fs.readFileSync(clipPath, 'utf8') : '';
      const clipOk =
        clipText.includes(`m_SampleRate: ${rec.unityImportConfig.fps}`) &&
        clipText.includes('m_EulerCurves:') &&
        clipText.includes(`targetUnityPackage=${UNITY_2D_ANIMATION_PACKAGE}`);
      checks.push({
        check: 'unity_skeletal_animation_clip_yaml',
        passed: clipOk,
        detail: clipOk
          ? `Verified SkeletalClip.anim YAML (${rec.unityImportConfig.fps} FPS bone Euler/Position curves targeting ${UNITY_2D_ANIMATION_PACKAGE}).`
          : 'SkeletalClip.anim YAML missing expected sample rate, bone curves, or package annotation.',
      });
    } else {
      // 2. Imported spritesheet decodes as valid RGBA PNG matching slice geometry
      const importedSheetPath = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_spritesheet.png`)
      );
      let sheetOk = false;
      let sheetMsg = 'Failed to decode imported spritesheet.';
      try {
        const decoded = decodePngRgba(fs.readFileSync(importedSheetPath));
        const expectedW = params.version.widthPx * rec.unityImportConfig.slices.length;
        sheetOk = decoded.width === expectedW && decoded.height === params.version.heightPx;
        sheetMsg = `Decoded ${decoded.width}x${decoded.height}px RGBA PNG (expected ${expectedW}x${params.version.heightPx}px).`;
      } catch (err) {
        sheetMsg = err instanceof Error ? err.message : String(err);
      }
      checks.push({
        check: 'unity_spritesheet_png_decode',
        passed: sheetOk,
        detail: sheetMsg,
      });

      // 3. Unity .meta YAML contains exact slice count & PPU
      const metaPath = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_spritesheet.png.meta`)
      );
      const metaText = fs.existsSync(metaPath) ? fs.readFileSync(metaPath, 'utf8') : '';
      const sliceMatches = metaText.match(/internalID:\s*213\d+/g) ?? [];
      const metaOk =
        metaText.includes(`spritePixelsToUnits: ${rec.unityImportConfig.pixelsPerUnit}`) &&
        sliceMatches.length === rec.unityImportConfig.slices.length;
      checks.push({
        check: 'unity_texture_importer_meta',
        passed: metaOk,
        detail: metaOk
          ? `Verified .meta YAML with PPU=${rec.unityImportConfig.pixelsPerUnit} and ${sliceMatches.length} sprite slice(s).`
          : `Unity .meta slice count (${sliceMatches.length}) or PPU mismatch.`,
      });

      // 4. Unity .anim clip references spritesheet GUID & FPS
      const clipPath = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, `${safeDestRel}/${params.version.assetId}_Clip.anim`)
      );
      const clipText = fs.existsSync(clipPath) ? fs.readFileSync(clipPath, 'utf8') : '';
      const clipOk =
        clipText.includes(`m_SampleRate: ${rec.unityImportConfig.fps}`) &&
        clipText.includes(`guid: ${spritesheetGuid}`);
      checks.push({
        check: 'unity_animation_clip_yaml',
        passed: clipOk,
        detail: clipOk
          ? `Verified AnimationClip YAML (${rec.unityImportConfig.fps} FPS, linked to spritesheet GUID ${spritesheetGuid.slice(0, 10)}...).`
          : 'AnimationClip YAML missing expected sample rate or spritesheet GUID reference.',
      });
    }

    const passed = checks.every((c) => c.passed);

    if (this.recoveryService) {
      try {
        this.recoveryService.logActivity({
          projectId: rec.projectId,
          taskId: recoveryTaskId,
          eventType: 'file_modified',
          actor: 'user',
          summary: `Imported ${params.version.assetId} rev ${params.version.revisionNumber} to ${safeDestRel} (${importedFiles.length} files, validation=${passed ? 'PASS' : 'FAIL'})`,
          targetPath: safeDestRel,
          result: passed ? 'success' : 'error',
        });
      } catch {
        // Non-fatal
      }
    }

    return {
      ...rec,
      overwrittenFiles: currentOverwrites,
      approvalStatus: passed ? 'imported' : 'failed',
      approvedBy: params.approvedBy,
      approvedAt: now,
      recoveryTaskId,
      gitCheckpointRef,
      gitCommitHash,
      postImportValidation: { passed, checks },
      importedFiles,
      errorMessage: passed ? null : 'Post-import Unity compatibility validation failed.',
      updatedAt: new Date().toISOString(),
    };
  }

  public async rollbackImport(params: RollbackImportParams): Promise<{
    record: UnityAssetImportRecord;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
  }> {
    const rec = params.importRecord;
    const backupDir = ensurePathInsideRoot(
      params.allowedStorageRoot,
      path.join(params.allowedStorageRoot, 'import-backups', rec.id)
    );
    const manifestPath = path.join(backupDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new AnimationEnforcementError(
        'NOT_FOUND',
        `Recovery backup manifest for import "${rec.id}" was not found.`,
        404
      );
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const preservedExternalEdits: string[] = [];

    for (const entry of manifest.entries) {
      const absTarget = ensurePathInsideRoot(
        params.targetProjectRoot,
        path.resolve(params.targetProjectRoot, entry.relativePath)
      );

      // Protect unrelated / post-import external user or team edits
      if (fs.existsSync(absTarget)) {
        const currentSha = sha256Buffer(fs.readFileSync(absTarget));
        if (currentSha !== entry.importedSha256) {
          preservedExternalEdits.push(entry.relativePath);
          continue;
        }
      }

      if (entry.existedBefore && entry.backupFileName) {
        const backupAbs = path.join(backupDir, entry.backupFileName);
        if (fs.existsSync(backupAbs)) {
          fs.mkdirSync(path.dirname(absTarget), { recursive: true });
          fs.writeFileSync(absTarget, fs.readFileSync(backupAbs));
          restoredFiles.push(entry.relativePath);
        }
      } else if (fs.existsSync(absTarget)) {
        fs.unlinkSync(absTarget);
        deletedFiles.push(entry.relativePath);
      }
    }

    if (this.recoveryService) {
      try {
        this.recoveryService.logActivity({
          projectId: rec.projectId,
          taskId: rec.recoveryTaskId ?? `unity_import_${rec.id}`,
          eventType: 'restore_executed',
          actor: 'user',
          summary: `Rolled back Unity import ${rec.id}: restored ${restoredFiles.length}, deleted ${deletedFiles.length}, preserved external edits ${preservedExternalEdits.length}`,
          targetPath: rec.destinationDir,
          result: 'success',
        });
      } catch {
        // Non-fatal
      }
    }

    return {
      record: {
        ...rec,
        approvalStatus: 'rolled_back',
        updatedAt: new Date().toISOString(),
      },
      restoredFiles,
      deletedFiles,
      preservedExternalEdits,
    };
  }
}
