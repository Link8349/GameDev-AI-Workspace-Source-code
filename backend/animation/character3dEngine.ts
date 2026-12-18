import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnimationFrameRecord,
  AnimationPresetName,
  AssetProcessingOperationRecord,
  Character3DBone,
  Character3DFixtureScenario,
  Character3DHumanoidBoneMap,
  Character3DKeyframe,
  Character3DMotionClipRecord,
  Character3DMotionParams,
  Character3DMotionSource,
  Character3DRetargetingReport,
  Character3DRigType,
  Character3DRootMotionMode,
  Character3DSkeletonMetadata,
  Character3DSkeletonRecord,
  Character3DVec3,
  EditCharacter3DClipRevisionInput,
  RetargetCharacter3DClipInput,
  UnityHumanoidBoneSlot,
} from '../../shared/types';
import {
  encodePngRgba,
  extractHexColors,
  packSpritesheetRgba,
  pngBufferToDataUrl,
  sha256Buffer,
  type RgbColor,
} from './pngCodec';
import { ensurePathInsideRoot } from './assetProcessingPipeline';

export const CHARACTER_3D_ENGINE_VERSION = '1.0.0-phase6';

/**
 * The 15 mandatory Unity Mecanim Humanoid bone slots required by Unity's AvatarBuilder
 * before a Humanoid rig can retarget AnimationClips safely.
 */
export const UNITY_REQUIRED_HUMANOID_BONES: readonly UnityHumanoidBoneSlot[] = [
  'Hips',
  'Spine',
  'Head',
  'LeftUpperArm',
  'LeftLowerArm',
  'LeftHand',
  'RightUpperArm',
  'RightLowerArm',
  'RightHand',
  'LeftUpperLeg',
  'LeftLowerLeg',
  'LeftFoot',
  'RightUpperLeg',
  'RightLowerLeg',
  'RightFoot',
] as const;

export const UNITY_ALL_HUMANOID_SLOTS: readonly UnityHumanoidBoneSlot[] = [
  'Hips',
  'Spine',
  'Chest',
  'Neck',
  'Head',
  'LeftUpperArm',
  'LeftLowerArm',
  'LeftHand',
  'RightUpperArm',
  'RightLowerArm',
  'RightHand',
  'LeftUpperLeg',
  'LeftLowerLeg',
  'LeftFoot',
  'RightUpperLeg',
  'RightLowerLeg',
  'RightFoot',
] as const;

export const FBX_TRUTHFULNESS_DISCLOSURE =
  'Exports verified ASCII Unity AnimationClip YAML (.anim) with 3D Euler/Position bone curves plus Skeleton3D/Avatar JSON metadata. Native binary .fbx files are NOT fabricated; binary FBX requires a verified external 3D motion provider or dedicated FBX conversion pipeline.';

export interface Character3DTopologyAnalysis {
  hasCycle: boolean;
  cycleBoneIds: string[];
  missingParentRefs: Array<{ boneId: string; missingParentId: string }>;
  rootBoneIds: string[];
  invalidBoneLengths: string[];
  missingRequiredHumanoidSlots: UnityHumanoidBoneSlot[];
  duplicateHumanoidSlots: Array<{ slot: UnityHumanoidBoneSlot; boneIds: string[] }>;
  invalidHumanoidMapTargets: Array<{ slot: UnityHumanoidBoneSlot; targetBoneId: string }>;
  unmappedAnimatedBones: string[];
  rootMotionMaxDriftXZ: number;
  rootMotionConsistent: boolean;
  rootMotionDetail: string;
}

export interface WorldBone3DTransform {
  boneId: string;
  name: string;
  parentBoneId: string | null;
  worldPos: Character3DVec3;
  tipPos: Character3DVec3;
  colorHex: string;
  humanoidSlot: UnityHumanoidBoneSlot | null;
}

export interface BuildCharacter3DOutput {
  skeleton: Character3DSkeletonRecord;
  clip: Character3DMotionClipRecord;
  rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }>;
  previewFrames: AnimationFrameRecord[];
  previewSpritesheetPath: string;
  previewSpritesheetSha256: string;
  previewSpritesheetWidth: number;
  previewSpritesheetHeight: number;
  previewSpritesheetDataUrl: string;
  metadataPath: string;
  metadataSha256: string;
  operations: AssetProcessingOperationRecord[];
}

function toRelPosix(rootAbs: string, targetAbs: string): string {
  return path.relative(rootAbs, targetAbs).replace(/\\/g, '/');
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function parseHexRgb(hex: string, fallback: RgbColor): RgbColor {
  const parsed = extractHexColors([hex]);
  return parsed[0] ?? fallback;
}

export function buildHumanoidSkeletonBones(): Character3DBone[] {
  return [
    {
      boneId: 'hips',
      name: 'Hips',
      parentBoneId: null,
      unityPath: 'Hips',
      humanoidSlot: 'Hips',
      bindPosition: { x: 0, y: 0.96, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.14,
      colorHex: '#38BDF8',
    },
    {
      boneId: 'spine',
      name: 'Spine',
      parentBoneId: 'hips',
      unityPath: 'Hips/Spine',
      humanoidSlot: 'Spine',
      bindPosition: { x: 0, y: 0.14, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.22,
      colorHex: '#6366F1',
    },
    {
      boneId: 'chest',
      name: 'Chest',
      parentBoneId: 'spine',
      unityPath: 'Hips/Spine/Chest',
      humanoidSlot: 'Chest',
      bindPosition: { x: 0, y: 0.22, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.2,
      colorHex: '#818CF8',
    },
    {
      boneId: 'neck',
      name: 'Neck',
      parentBoneId: 'chest',
      unityPath: 'Hips/Spine/Chest/Neck',
      humanoidSlot: 'Neck',
      bindPosition: { x: 0, y: 0.2, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.1,
      colorHex: '#FBBF24',
    },
    {
      boneId: 'head',
      name: 'Head',
      parentBoneId: 'neck',
      unityPath: 'Hips/Spine/Chest/Neck/Head',
      humanoidSlot: 'Head',
      bindPosition: { x: 0, y: 0.1, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.22,
      colorHex: '#F59E0B',
    },
    {
      boneId: 'left_upper_arm',
      name: 'LeftUpperArm',
      parentBoneId: 'chest',
      unityPath: 'Hips/Spine/Chest/LeftUpperArm',
      humanoidSlot: 'LeftUpperArm',
      bindPosition: { x: -0.2, y: 0.15, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.28,
      colorHex: '#10B981',
    },
    {
      boneId: 'left_lower_arm',
      name: 'LeftLowerArm',
      parentBoneId: 'left_upper_arm',
      unityPath: 'Hips/Spine/Chest/LeftUpperArm/LeftLowerArm',
      humanoidSlot: 'LeftLowerArm',
      bindPosition: { x: -0.05, y: -0.28, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.25,
      colorHex: '#34D399',
    },
    {
      boneId: 'left_hand',
      name: 'LeftHand',
      parentBoneId: 'left_lower_arm',
      unityPath: 'Hips/Spine/Chest/LeftUpperArm/LeftLowerArm/LeftHand',
      humanoidSlot: 'LeftHand',
      bindPosition: { x: 0, y: -0.25, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.12,
      colorHex: '#6EE7B7',
    },
    {
      boneId: 'right_upper_arm',
      name: 'RightUpperArm',
      parentBoneId: 'chest',
      unityPath: 'Hips/Spine/Chest/RightUpperArm',
      humanoidSlot: 'RightUpperArm',
      bindPosition: { x: 0.2, y: 0.15, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.28,
      colorHex: '#14B8A6',
    },
    {
      boneId: 'right_lower_arm',
      name: 'RightLowerArm',
      parentBoneId: 'right_upper_arm',
      unityPath: 'Hips/Spine/Chest/RightUpperArm/RightLowerArm',
      humanoidSlot: 'RightLowerArm',
      bindPosition: { x: 0.05, y: -0.28, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.25,
      colorHex: '#2DD4BF',
    },
    {
      boneId: 'right_hand',
      name: 'RightHand',
      parentBoneId: 'right_lower_arm',
      unityPath: 'Hips/Spine/Chest/RightUpperArm/RightLowerArm/RightHand',
      humanoidSlot: 'RightHand',
      bindPosition: { x: 0, y: -0.25, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.12,
      colorHex: '#5EEAD4',
    },
    {
      boneId: 'left_upper_leg',
      name: 'LeftUpperLeg',
      parentBoneId: 'hips',
      unityPath: 'Hips/LeftUpperLeg',
      humanoidSlot: 'LeftUpperLeg',
      bindPosition: { x: -0.11, y: -0.04, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.44,
      colorHex: '#FB7185',
    },
    {
      boneId: 'left_lower_leg',
      name: 'LeftLowerLeg',
      parentBoneId: 'left_upper_leg',
      unityPath: 'Hips/LeftUpperLeg/LeftLowerLeg',
      humanoidSlot: 'LeftLowerLeg',
      bindPosition: { x: 0, y: -0.44, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.42,
      colorHex: '#F43F5E',
    },
    {
      boneId: 'left_foot',
      name: 'LeftFoot',
      parentBoneId: 'left_lower_leg',
      unityPath: 'Hips/LeftUpperLeg/LeftLowerLeg/LeftFoot',
      humanoidSlot: 'LeftFoot',
      bindPosition: { x: 0, y: -0.42, z: 0.06 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.14,
      colorHex: '#FDA4AF',
    },
    {
      boneId: 'right_upper_leg',
      name: 'RightUpperLeg',
      parentBoneId: 'hips',
      unityPath: 'Hips/RightUpperLeg',
      humanoidSlot: 'RightUpperLeg',
      bindPosition: { x: 0.11, y: -0.04, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.44,
      colorHex: '#E879F9',
    },
    {
      boneId: 'right_lower_leg',
      name: 'RightLowerLeg',
      parentBoneId: 'right_upper_leg',
      unityPath: 'Hips/RightUpperLeg/RightLowerLeg',
      humanoidSlot: 'RightLowerLeg',
      bindPosition: { x: 0, y: -0.44, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.42,
      colorHex: '#C084FC',
    },
    {
      boneId: 'right_foot',
      name: 'RightFoot',
      parentBoneId: 'right_lower_leg',
      unityPath: 'Hips/RightUpperLeg/RightLowerLeg/RightFoot',
      humanoidSlot: 'RightFoot',
      bindPosition: { x: 0, y: -0.42, z: 0.06 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.14,
      colorHex: '#D8B4FE',
    },
  ];
}

export function buildGenericQuadrupedSkeletonBones(): Character3DBone[] {
  return [
    {
      boneId: 'root',
      name: 'Root',
      parentBoneId: null,
      unityPath: 'Root',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.72, z: 0 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.16,
      colorHex: '#38BDF8',
    },
    {
      boneId: 'spine',
      name: 'Spine',
      parentBoneId: 'root',
      unityPath: 'Root/Spine',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.04, z: 0.24 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.28,
      colorHex: '#6366F1',
    },
    {
      boneId: 'chest',
      name: 'Chest',
      parentBoneId: 'spine',
      unityPath: 'Root/Spine/Chest',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.05, z: 0.26 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.24,
      colorHex: '#818CF8',
    },
    {
      boneId: 'neck',
      name: 'Neck',
      parentBoneId: 'chest',
      unityPath: 'Root/Spine/Chest/Neck',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.14, z: 0.18 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.18,
      colorHex: '#FBBF24',
    },
    {
      boneId: 'head',
      name: 'Head',
      parentBoneId: 'neck',
      unityPath: 'Root/Spine/Chest/Neck/Head',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.1, z: 0.16 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.22,
      colorHex: '#F59E0B',
    },
    {
      boneId: 'tail_base',
      name: 'TailBase',
      parentBoneId: 'root',
      unityPath: 'Root/TailBase',
      humanoidSlot: null,
      bindPosition: { x: 0, y: 0.04, z: -0.24 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.26,
      colorHex: '#A78BFA',
    },
    {
      boneId: 'tail_tip',
      name: 'TailTip',
      parentBoneId: 'tail_base',
      unityPath: 'Root/TailBase/TailTip',
      humanoidSlot: null,
      bindPosition: { x: 0, y: -0.04, z: -0.26 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.22,
      colorHex: '#C4B5FD',
    },
    {
      boneId: 'front_left_leg',
      name: 'FrontLeftLeg',
      parentBoneId: 'chest',
      unityPath: 'Root/Spine/Chest/FrontLeftLeg',
      humanoidSlot: null,
      bindPosition: { x: -0.18, y: -0.34, z: 0.06 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.38,
      colorHex: '#10B981',
    },
    {
      boneId: 'front_right_leg',
      name: 'FrontRightLeg',
      parentBoneId: 'chest',
      unityPath: 'Root/Spine/Chest/FrontRightLeg',
      humanoidSlot: null,
      bindPosition: { x: 0.18, y: -0.34, z: 0.06 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.38,
      colorHex: '#14B8A6',
    },
    {
      boneId: 'back_left_leg',
      name: 'BackLeftLeg',
      parentBoneId: 'root',
      unityPath: 'Root/BackLeftLeg',
      humanoidSlot: null,
      bindPosition: { x: -0.18, y: -0.34, z: -0.12 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.38,
      colorHex: '#FB7185',
    },
    {
      boneId: 'back_right_leg',
      name: 'BackRightLeg',
      parentBoneId: 'root',
      unityPath: 'Root/BackRightLeg',
      humanoidSlot: null,
      bindPosition: { x: 0.18, y: -0.34, z: -0.12 },
      bindEulerDeg: { x: 0, y: 0, z: 0 },
      lengthMeters: 0.38,
      colorHex: '#E879F9',
    },
  ];
}

export function buildHumanoidBoneMap(bones: Character3DBone[]): Character3DHumanoidBoneMap {
  const map: Character3DHumanoidBoneMap = {};
  for (const bone of bones) {
    if (bone.humanoidSlot) {
      map[bone.humanoidSlot] = bone.boneId;
    }
  }
  return map;
}

type Mat3 = [number, number, number, number, number, number, number, number, number];

function eulerDegToMat3(rxDeg: number, ryDeg: number, rzDeg: number): Mat3 {
  const deg = Math.PI / 180;
  const cx = Math.cos(rxDeg * deg);
  const sx = Math.sin(rxDeg * deg);
  const cy = Math.cos(ryDeg * deg);
  const sy = Math.sin(ryDeg * deg);
  const cz = Math.cos(rzDeg * deg);
  const sz = Math.sin(rzDeg * deg);

  // Unity intrinsic Z-X-Y -> R = Ry * Rx * Rz
  const m00 = cy * cz + sy * sx * sz;
  const m01 = -cy * sz + sy * sx * cz;
  const m02 = sy * cx;
  const m10 = cx * sz;
  const m11 = cx * cz;
  const m12 = -sx;
  const m20 = -sy * cz + cy * sx * sz;
  const m21 = sy * sz + cy * sx * cz;
  const m22 = cy * cx;

  return [m00, m01, m02, m10, m11, m12, m20, m21, m22];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function mulMat3Vec3(m: Mat3, v: Character3DVec3): Character3DVec3 {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}

function sampleBoneKeyframe(
  boneId: string,
  keyframes: Character3DKeyframe[],
  timeSec: number,
  durationSec: number,
  loopEnabled: boolean,
): { pos: Character3DVec3; rot: Character3DVec3 } {
  const track = keyframes
    .filter((k) => k.boneId === boneId)
    .sort((a, b) => a.timeSec - b.timeSec);
  if (track.length === 0) {
    return { pos: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0, z: 0 } };
  }

  const dur = Math.max(0.05, durationSec);
  const t = loopEnabled ? ((timeSec % dur) + dur) % dur : Math.max(0, Math.min(dur, timeSec));

  if (t <= track[0].timeSec) {
    const k = track[0];
    return {
      pos: { x: k.posX, y: k.posY, z: k.posZ },
      rot: { x: k.rotX, y: k.rotY, z: k.rotZ },
    };
  }
  const last = track[track.length - 1];
  if (t >= last.timeSec) {
    return {
      pos: { x: last.posX, y: last.posY, z: last.posZ },
      rot: { x: last.rotX, y: last.rotY, z: last.rotZ },
    };
  }

  let k0 = track[0];
  let k1 = last;
  for (let i = 0; i < track.length - 1; i += 1) {
    if (t >= track[i].timeSec && t <= track[i + 1].timeSec) {
      k0 = track[i];
      k1 = track[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, k1.timeSec - k0.timeSec);
  let alpha = (t - k0.timeSec) / span;
  if (k0.easing === 'step') {
    alpha = 0;
  } else if (k0.easing === 'ease_in_out') {
    alpha = alpha * alpha * (3 - 2 * alpha);
  }

  return {
    pos: {
      x: k0.posX + (k1.posX - k0.posX) * alpha,
      y: k0.posY + (k1.posY - k0.posY) * alpha,
      z: k0.posZ + (k1.posZ - k0.posZ) * alpha,
    },
    rot: {
      x: k0.rotX + (k1.rotX - k0.rotX) * alpha,
      y: k0.rotY + (k1.rotY - k0.rotY) * alpha,
      z: k0.rotZ + (k1.rotZ - k0.rotZ) * alpha,
    },
  };
}

export function evaluate3DForwardKinematics(
  bones: Character3DBone[],
  keyframes: Character3DKeyframe[],
  timeSec: number,
  durationSec: number,
  loopEnabled: boolean,
): WorldBone3DTransform[] {
  const boneById = new Map<string, Character3DBone>();
  for (const b of bones) boneById.set(b.boneId, b);

  const worldMat = new Map<string, Mat3>();
  const worldPos = new Map<string, Character3DVec3>();

  const resolveBone = (bone: Character3DBone, stack: Set<string>): void => {
    if (worldPos.has(bone.boneId)) return;
    if (stack.has(bone.boneId)) {
      // Cycle guard: fall back to identity so preview cannot infinite-loop
      worldMat.set(bone.boneId, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
      worldPos.set(bone.boneId, { ...bone.bindPosition });
      return;
    }
    stack.add(bone.boneId);

    const sample = sampleBoneKeyframe(bone.boneId, keyframes, timeSec, durationSec, loopEnabled);
    const localRot = eulerDegToMat3(
      bone.bindEulerDeg.x + sample.rot.x,
      bone.bindEulerDeg.y + sample.rot.y,
      bone.bindEulerDeg.z + sample.rot.z,
    );
    const localOffset: Character3DVec3 = {
      x: bone.bindPosition.x + sample.pos.x,
      y: bone.bindPosition.y + sample.pos.y,
      z: bone.bindPosition.z + sample.pos.z,
    };

    const parent = bone.parentBoneId ? boneById.get(bone.parentBoneId) : undefined;
    if (parent && !stack.has(parent.boneId)) {
      resolveBone(parent, stack);
      const pMat = worldMat.get(parent.boneId) ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const pPos = worldPos.get(parent.boneId) ?? { x: 0, y: 0, z: 0 };
      const rotatedOffset = mulMat3Vec3(pMat, localOffset);
      worldPos.set(bone.boneId, {
        x: pPos.x + rotatedOffset.x,
        y: pPos.y + rotatedOffset.y,
        z: pPos.z + rotatedOffset.z,
      });
      worldMat.set(bone.boneId, mulMat3(pMat, localRot));
    } else {
      worldPos.set(bone.boneId, localOffset);
      worldMat.set(bone.boneId, localRot);
    }

    stack.delete(bone.boneId);
  };

  for (const bone of bones) {
    resolveBone(bone, new Set<string>());
  }

  return bones.map((bone) => {
    const pos = worldPos.get(bone.boneId) ?? { ...bone.bindPosition };
    const mat = worldMat.get(bone.boneId) ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const isDownwardLimb =
      bone.boneId.includes('leg') ||
      bone.boneId.includes('arm') ||
      bone.boneId.includes('hand') ||
      bone.boneId.includes('foot');
    const dir: Character3DVec3 = bone.boneId.includes('tail')
      ? { x: 0, y: -0.05, z: -bone.lengthMeters }
      : isDownwardLimb
        ? { x: 0, y: -bone.lengthMeters, z: 0 }
        : { x: 0, y: bone.lengthMeters, z: 0 };
    const tipOffset = mulMat3Vec3(mat, dir);
    return {
      boneId: bone.boneId,
      name: bone.name,
      parentBoneId: bone.parentBoneId,
      worldPos: pos,
      tipPos: {
        x: pos.x + tipOffset.x,
        y: pos.y + tipOffset.y,
        z: pos.z + tipOffset.z,
      },
      colorHex: bone.colorHex,
      humanoidSlot: bone.humanoidSlot,
    };
  });
}

export function synthesize3DPresetKeyframes(params: {
  bones: Character3DBone[];
  rigType: Character3DRigType;
  presetName: AnimationPresetName;
  durationSec: number;
  fps: number;
  rootMotionMode: Character3DRootMotionMode;
  strideLengthMeters: number;
  motionIntensity: number;
}): Character3DKeyframe[] {
  const { bones, rigType, presetName, durationSec, rootMotionMode, strideLengthMeters, motionIntensity } =
    params;
  const dur = Math.max(0.25, durationSec);
  const sampleTimes = [0, 0.25, 0.5, 0.75, 1.0].map((f) => round4(f * dur));
  const boneIds = new Set(bones.map((b) => b.boneId));
  const keyframes: Character3DKeyframe[] = [];

  const pushKf = (
    timeSec: number,
    boneId: string,
    rotX: number,
    rotY: number,
    rotZ: number,
    posX = 0,
    posY = 0,
    posZ = 0,
    easing: Character3DKeyframe['easing'] = 'ease_in_out',
  ) => {
    if (!boneIds.has(boneId)) return;
    keyframes.push({
      timeSec,
      boneId,
      posX: round4(posX),
      posY: round4(posY),
      posZ: round4(posZ),
      rotX: round4(rotX),
      rotY: round4(rotY),
      rotZ: round4(rotZ),
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      easing,
    });
  };

  const rootBoneId = rigType === 'humanoid' ? 'hips' : 'root';
  const amp = Math.max(0.3, Math.min(2.0, motionIntensity));

  for (let idx = 0; idx < sampleTimes.length; idx += 1) {
    const tNorm = idx / (sampleTimes.length - 1);
    const tSec = sampleTimes[idx];
    const phase = tNorm * Math.PI * 2;
    const sinP = Math.sin(phase);
    const cosP = Math.cos(phase);
    const sin2P = Math.sin(phase * 2);

    const forwardZ =
      rootMotionMode === 'apply_root_motion'
        ? presetName === 'run'
          ? strideLengthMeters * 1.65 * tNorm
          : presetName === 'walk' || presetName === 'jump'
            ? strideLengthMeters * tNorm
            : presetName === 'attack'
              ? strideLengthMeters * 0.45 * Math.sin(tNorm * Math.PI)
              : 0
        : 0;

    if (rigType === 'humanoid') {
      if (presetName === 'walk' || presetName === 'run') {
        const legSwing = (presetName === 'run' ? 44 : 28) * amp;
        const armSwing = (presetName === 'run' ? 38 : 22) * amp;
        const kneeBend = (presetName === 'run' ? 48 : 26) * amp;
        const bounce = (presetName === 'run' ? 0.065 : 0.035) * amp;

        pushKf(tSec, rootBoneId, presetName === 'run' ? 8 : 3, sinP * 6 * amp, 0, 0, Math.abs(sinP) * bounce, forwardZ);
        pushKf(tSec, 'spine', presetName === 'run' ? 10 : 4, -sinP * 8 * amp, 0);
        pushKf(tSec, 'chest', 3, -sinP * 6 * amp, 0);
        pushKf(tSec, 'head', -4, sinP * 4 * amp, 0);
        pushKf(tSec, 'left_upper_leg', sinP * legSwing, 0, 0);
        pushKf(tSec, 'left_lower_leg', Math.max(0, -cosP) * kneeBend, 0, 0);
        pushKf(tSec, 'right_upper_leg', -sinP * legSwing, 0, 0);
        pushKf(tSec, 'right_lower_leg', Math.max(0, cosP) * kneeBend, 0, 0);
        pushKf(tSec, 'left_upper_arm', -sinP * armSwing, 0, 6);
        pushKf(tSec, 'left_lower_arm', -18 - Math.max(0, sinP) * 16, 0, 0);
        pushKf(tSec, 'right_upper_arm', sinP * armSwing, 0, -6);
        pushKf(tSec, 'right_lower_arm', -18 - Math.max(0, -sinP) * 16, 0, 0);
      } else if (presetName === 'jump' || presetName === 'fall') {
        const arc = presetName === 'jump' ? Math.sin(tNorm * Math.PI) : 1 - tNorm;
        pushKf(tSec, rootBoneId, 6 * arc, 0, 0, 0, arc * 0.42 * amp, forwardZ);
        pushKf(tSec, 'spine', 8 * arc, 0, 0);
        pushKf(tSec, 'left_upper_leg', -32 * arc, 0, 0);
        pushKf(tSec, 'left_lower_leg', 45 * arc, 0, 0);
        pushKf(tSec, 'right_upper_leg', -24 * arc, 0, 0);
        pushKf(tSec, 'right_lower_leg', 38 * arc, 0, 0);
        pushKf(tSec, 'left_upper_arm', -55 * arc, 0, 18 * arc);
        pushKf(tSec, 'right_upper_arm', -55 * arc, 0, -18 * arc);
      } else if (presetName === 'attack' || presetName === 'interaction') {
        const strike = Math.sin(tNorm * Math.PI);
        pushKf(tSec, rootBoneId, 5 * strike, -18 * strike * amp, 0, 0, -0.03 * strike, forwardZ);
        pushKf(tSec, 'spine', 12 * strike, 22 * strike * amp, 0);
        pushKf(tSec, 'right_upper_arm', -88 * strike * amp, 14 * strike, -15 * strike);
        pushKf(tSec, 'right_lower_arm', -30 * strike, 0, 0);
        pushKf(tSec, 'left_upper_arm', 24 * strike, 0, 14);
        pushKf(tSec, 'left_upper_leg', -16 * strike, 0, 0);
        pushKf(tSec, 'right_upper_leg', 18 * strike, 0, 0);
      } else if (presetName === 'hit' || presetName === 'death') {
        const recoil = presetName === 'death' ? tNorm : Math.sin(tNorm * Math.PI);
        pushKf(
          tSec,
          rootBoneId,
          presetName === 'death' ? -72 * recoil : -18 * recoil,
          10 * recoil,
          0,
          0,
          presetName === 'death' ? -0.68 * recoil : -0.05 * recoil,
          forwardZ,
        );
        pushKf(tSec, 'spine', -22 * recoil, 0, 0);
        pushKf(tSec, 'head', -18 * recoil, 12 * recoil, 0);
        pushKf(tSec, 'left_upper_arm', -35 * recoil, 0, 28 * recoil);
        pushKf(tSec, 'right_upper_arm', -35 * recoil, 0, -28 * recoil);
      } else {
        // idle / custom
        pushKf(tSec, rootBoneId, 0, sinP * 2 * amp, 0, 0, sin2P * 0.018 * amp, forwardZ);
        pushKf(tSec, 'spine', sinP * 3 * amp, 0, 0);
        pushKf(tSec, 'chest', sinP * 2.5 * amp, 0, 0);
        pushKf(tSec, 'head', -sinP * 2 * amp, sinP * 4 * amp, 0);
        pushKf(tSec, 'left_upper_arm', sinP * 4 * amp, 0, 8 + sinP * 2);
        pushKf(tSec, 'right_upper_arm', -sinP * 4 * amp, 0, -8 - sinP * 2);
      }
    } else {
      // Generic quadruped skeleton presets
      const swing = (presetName === 'run' ? 38 : presetName === 'walk' ? 24 : 8) * amp;
      const bob = (presetName === 'jump' ? Math.sin(tNorm * Math.PI) * 0.32 : Math.abs(sinP) * 0.04) * amp;
      pushKf(tSec, rootBoneId, sinP * 4, 0, 0, 0, bob, forwardZ);
      pushKf(tSec, 'spine', -sinP * 5 * amp, sinP * 4, 0);
      pushKf(tSec, 'chest', sinP * 4 * amp, -sinP * 3, 0);
      pushKf(tSec, 'head', -sinP * 6 * amp, sinP * 8 * amp, 0);
      pushKf(tSec, 'tail_base', 10 + sinP * 10 * amp, sinP * 18 * amp, 0);
      pushKf(tSec, 'tail_tip', sin2P * 12 * amp, cosP * 22 * amp, 0);
      pushKf(tSec, 'front_left_leg', sinP * swing, 0, 0);
      pushKf(tSec, 'front_right_leg', -sinP * swing, 0, 0);
      pushKf(tSec, 'back_left_leg', -sinP * swing, 0, 0);
      pushKf(tSec, 'back_right_leg', sinP * swing, 0, 0);
    }
  }

  return keyframes;
}

export function analyzeCharacter3DTopologyAndRetargeting(
  skeleton: Character3DSkeletonRecord,
  clip: Character3DMotionClipRecord | null,
): Character3DTopologyAnalysis {
  const bonesById = new Map<string, Character3DBone>();
  for (const b of skeleton.bones) {
    bonesById.set(b.boneId, b);
  }

  const missingParentRefs: Array<{ boneId: string; missingParentId: string }> = [];
  const rootBoneIds: string[] = [];
  const invalidBoneLengths: string[] = [];

  for (const bone of skeleton.bones) {
    if (!bone.parentBoneId) {
      rootBoneIds.push(bone.boneId);
    } else if (!bonesById.has(bone.parentBoneId)) {
      missingParentRefs.push({ boneId: bone.boneId, missingParentId: bone.parentBoneId });
    }
    if (!Number.isFinite(bone.lengthMeters) || bone.lengthMeters <= 0) {
      invalidBoneLengths.push(bone.boneId);
    }
  }

  const cycleSet = new Set<string>();
  for (const bone of skeleton.bones) {
    const visited = new Set<string>();
    let cur: Character3DBone | undefined = bone;
    while (cur) {
      if (visited.has(cur.boneId)) {
        for (const id of visited) cycleSet.add(id);
        break;
      }
      visited.add(cur.boneId);
      cur = cur.parentBoneId ? bonesById.get(cur.parentBoneId) : undefined;
    }
  }

  const missingRequiredHumanoidSlots: UnityHumanoidBoneSlot[] = [];
  const duplicateHumanoidSlots: Array<{ slot: UnityHumanoidBoneSlot; boneIds: string[] }> = [];
  const invalidHumanoidMapTargets: Array<{ slot: UnityHumanoidBoneSlot; targetBoneId: string }> = [];

  if (skeleton.rigType === 'humanoid') {
    const slotToBoneIds = new Map<UnityHumanoidBoneSlot, string[]>();
    for (const bone of skeleton.bones) {
      if (bone.humanoidSlot) {
        const list = slotToBoneIds.get(bone.humanoidSlot) ?? [];
        list.push(bone.boneId);
        slotToBoneIds.set(bone.humanoidSlot, list);
      }
    }
    for (const [slot, list] of slotToBoneIds.entries()) {
      if (list.length > 1) {
        duplicateHumanoidSlots.push({ slot, boneIds: list });
      }
    }
    for (const requiredSlot of UNITY_REQUIRED_HUMANOID_BONES) {
      const mappedBoneId = skeleton.humanoidBoneMap[requiredSlot];
      if (!mappedBoneId) {
        missingRequiredHumanoidSlots.push(requiredSlot);
      } else if (!bonesById.has(mappedBoneId)) {
        invalidHumanoidMapTargets.push({ slot: requiredSlot, targetBoneId: mappedBoneId });
        missingRequiredHumanoidSlots.push(requiredSlot);
      }
    }
  }

  const unmappedSet = new Set<string>();
  let rootMotionMaxDriftXZ = 0;
  let rootMotionConsistent = true;
  let rootMotionDetail = 'No motion clip attached.';

  if (clip) {
    for (const kf of clip.keyframes) {
      if (!bonesById.has(kf.boneId)) {
        unmappedSet.add(kf.boneId);
      }
    }
    const primaryRootId = rootBoneIds[0] ?? (skeleton.rigType === 'humanoid' ? 'hips' : 'root');
    const rootKfs = clip.keyframes.filter((k) => k.boneId === primaryRootId);
    for (const kf of rootKfs) {
      const xz = Math.hypot(kf.posX, kf.posZ);
      if (xz > rootMotionMaxDriftXZ) rootMotionMaxDriftXZ = xz;
    }
    rootMotionMaxDriftXZ = round4(rootMotionMaxDriftXZ);

    if (clip.rootMotionMode === 'in_place' || clip.rootMotionMode === 'bake_into_pose') {
      if (rootMotionMaxDriftXZ > 0.05) {
        rootMotionConsistent = false;
        rootMotionDetail = `Root motion mode is '${clip.rootMotionMode}' (expected XZ drift <= 0.05m), but root bone '${primaryRootId}' drifts ${rootMotionMaxDriftXZ}m horizontally.`;
      } else {
        rootMotionDetail = `Root bone '${primaryRootId}' XZ drift is ${rootMotionMaxDriftXZ}m, consistent with '${clip.rootMotionMode}'.`;
      }
    } else if (clip.rootMotionMode === 'apply_root_motion') {
      const expectsTravel = clip.presetName === 'walk' || clip.presetName === 'run' || clip.presetName === 'jump';
      if (expectsTravel && rootMotionMaxDriftXZ < 0.05) {
        rootMotionConsistent = false;
        rootMotionDetail = `Root motion mode is 'apply_root_motion' for '${clip.presetName}', but root XZ displacement is only ${rootMotionMaxDriftXZ}m.`;
      } else {
        rootMotionDetail = `Root bone '${primaryRootId}' translates ${rootMotionMaxDriftXZ}m XZ under 'apply_root_motion'.`;
      }
    }
  }

  return {
    hasCycle: cycleSet.size > 0,
    cycleBoneIds: Array.from(cycleSet),
    missingParentRefs,
    rootBoneIds,
    invalidBoneLengths,
    missingRequiredHumanoidSlots,
    duplicateHumanoidSlots,
    invalidHumanoidMapTargets,
    unmappedAnimatedBones: Array.from(unmappedSet),
    rootMotionMaxDriftXZ,
    rootMotionConsistent,
    rootMotionDetail,
  };
}

function drawLineRgba(
  rgba: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbColor,
  thickness = 2,
): void {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const steps = Math.max(1, Math.ceil(Math.max(dx, dy)));
  for (let s = 0; s <= steps; s += 1) {
    const px = Math.round(x0 + ((x1 - x0) * s) / steps);
    const py = Math.round(y0 + ((y1 - y0) * s) / steps);
    for (let oy = -thickness; oy <= thickness; oy += 1) {
      for (let ox = -thickness; ox <= thickness; ox += 1) {
        const nx = px + ox;
        const ny = py + oy;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          const idx = (ny * w + nx) * 4;
          rgba[idx] = color.r;
          rgba[idx + 1] = color.g;
          rgba[idx + 2] = color.b;
          rgba[idx + 3] = 255;
        }
      }
    }
  }
}

function drawDiscRgba(
  rgba: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  color: RgbColor,
): void {
  const r2 = radius * radius;
  for (let oy = -radius; oy <= radius; oy += 1) {
    for (let ox = -radius; ox <= radius; ox += 1) {
      if (ox * ox + oy * oy <= r2) {
        const nx = Math.round(cx + ox);
        const ny = Math.round(cy + oy);
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          const idx = (ny * w + nx) * 4;
          rgba[idx] = color.r;
          rgba[idx + 1] = color.g;
          rgba[idx + 2] = color.b;
          rgba[idx + 3] = 255;
        }
      }
    }
  }
}

function renderTurntablePreviewFrames(params: {
  skeleton: Character3DSkeletonRecord;
  clip: Character3DMotionClipRecord;
  frameCount: number;
  widthPx: number;
  heightPx: number;
  paletteHexes: string[];
  processedDir: string;
  allowedStorageRoot: string;
}): {
  previewFrames: AnimationFrameRecord[];
  previewSpritesheetPath: string;
  previewSpritesheetSha256: string;
  previewSpritesheetWidth: number;
  previewSpritesheetHeight: number;
  previewSpritesheetDataUrl: string;
} {
  const { skeleton, clip, widthPx, heightPx, processedDir, allowedStorageRoot } = params;
  const count = Math.max(4, Math.min(12, params.frameCount));
  const w = Math.max(64, Math.min(256, widthPx));
  const h = Math.max(64, Math.min(256, heightPx));
  const safeDir = ensurePathInsideRoot(allowedStorageRoot, processedDir);
  const framesDir = ensurePathInsideRoot(allowedStorageRoot, path.join(safeDir, 'preview_frames'));
  fs.mkdirSync(framesDir, { recursive: true });

  const paletteSwatches = extractHexColors(params.paletteHexes);
  const fallbackAccent = paletteSwatches[0] ?? { r: 99, g: 102, b: 241 };

  const previewFrames: AnimationFrameRecord[] = [];
  const rawBuffers: Uint8Array[] = [];
  const hashToIndex = new Map<string, number>();

  for (let i = 0; i < count; i += 1) {
    const tSec = (i / count) * clip.durationSec;
    const yawRad = (32 * Math.PI) / 180; // Slight 3/4 orthographic angle so depth & stride read clearly
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const scalePx = h * 0.42;

    const project = (p: Character3DVec3): { x: number; y: number } => {
      const rx = p.x * cosY + p.z * sinY;
      return {
        x: w * 0.5 + rx * scalePx,
        y: h * 0.9 - p.y * scalePx,
      };
    };

    const rgba = new Uint8Array(w * h * 4);
    // Subtle ground baseline
    drawLineRgba(rgba, w, h, Math.round(w * 0.14), Math.round(h * 0.9), Math.round(w * 0.86), Math.round(h * 0.9), { r: 71, g: 85, b: 105 }, 1);

    const worldBones = evaluate3DForwardKinematics(
      skeleton.bones,
      clip.keyframes,
      tSec,
      clip.durationSec,
      clip.loopEnabled,
    );
    const byId = new Map(worldBones.map((b) => [b.boneId, b]));

    for (const wb of worldBones) {
      const col = parseHexRgb(wb.colorHex, fallbackAccent);
      const p0 = project(wb.worldPos);
      if (wb.parentBoneId && byId.has(wb.parentBoneId)) {
        const parent = byId.get(wb.parentBoneId)!;
        const pParent = project(parent.worldPos);
        drawLineRgba(rgba, w, h, pParent.x, pParent.y, p0.x, p0.y, col, 1);
      } else {
        const pTip = project(wb.tipPos);
        drawLineRgba(rgba, w, h, p0.x, p0.y, pTip.x, pTip.y, col, 1);
      }
      drawDiscRgba(rgba, w, h, p0.x, p0.y, Math.max(2, Math.round(w / 40)), col);
    }

    rawBuffers.push(rgba);
    const pngBuf = encodePngRgba(w, h, rgba);
    const sha = sha256Buffer(pngBuf);
    const fileName = `turntable_frame_${String(i).padStart(3, '0')}.png`;
    const absPath = ensurePathInsideRoot(framesDir, path.join(framesDir, fileName));
    fs.writeFileSync(absPath, pngBuf);

    const duplicateOf = hashToIndex.has(sha) ? hashToIndex.get(sha)! : null;
    if (!hashToIndex.has(sha)) hashToIndex.set(sha, i);

    previewFrames.push({
      index: i,
      fileName,
      relativePath: toRelPosix(allowedStorageRoot, absPath),
      sha256: sha,
      widthPx: w,
      heightPx: h,
      hasAlpha: true,
      isDuplicateOf: duplicateOf,
      isCorrupted: false,
      previewDataUrl: pngBufferToDataUrl(pngBuf),
    });
  }

  const packed = packSpritesheetRgba(
    rawBuffers.map((rgba) => ({ rgba, width: w, height: h })),
    w,
    h
  );
  const sheetPng = encodePngRgba(packed.width, packed.height, packed.rgba);
  const sheetAbs = ensurePathInsideRoot(safeDir, path.join(safeDir, 'turntable_spritesheet.png'));
  fs.writeFileSync(sheetAbs, sheetPng);

  return {
    previewFrames,
    previewSpritesheetPath: toRelPosix(allowedStorageRoot, sheetAbs),
    previewSpritesheetSha256: sha256Buffer(sheetPng),
    previewSpritesheetWidth: packed.width,
    previewSpritesheetHeight: packed.height,
    previewSpritesheetDataUrl: pngBufferToDataUrl(sheetPng),
  };
}

export class Character3DEngine {
  public buildInitialCharacter3DAsset(params: {
    allowedStorageRoot: string;
    rawDir: string;
    processedDir: string;
    projectId: string;
    animationTaskId: string;
    assetVersionId: string;
    assetId: string;
    presetName: AnimationPresetName;
    rigType: Character3DRigType;
    rootMotionMode: Character3DRootMotionMode;
    fps: number;
    durationSec: number;
    frameCount: number;
    widthPx: number;
    heightPx: number;
    loopEnabled: boolean;
    paletteHexes: string[];
    motionSource: Character3DMotionSource;
    promptSummary: string;
    characterReferences: string[];
    createdBy: string;
    character3dFixtureScenario?: Character3DFixtureScenario;
  }): BuildCharacter3DOutput {
    const now = new Date().toISOString();
    const scenario: Character3DFixtureScenario = params.character3dFixtureScenario ?? 'compliant';
    const rigType = params.rigType;
    let bones = rigType === 'humanoid' ? buildHumanoidSkeletonBones() : buildGenericQuadrupedSkeletonBones();

    if (scenario === 'bone_cycle_defect') {
      const root = bones[0];
      const head = bones.find((b) => b.boneId === 'head') ?? bones[bones.length - 1];
      if (root && head) {
        root.parentBoneId = head.boneId;
      }
    } else if (scenario === 'missing_humanoid_bones_defect' && rigType === 'humanoid') {
      bones = bones.filter((b) => b.humanoidSlot !== 'RightHand' && b.humanoidSlot !== 'LeftFoot');
    }

    const humanoidBoneMap = rigType === 'humanoid' ? buildHumanoidBoneMap(bones) : {};
    const skeletonId = `skel3d_${crypto.randomUUID().slice(0, 10)}`;
    const clipId = `clip3d_${crypto.randomUUID().slice(0, 10)}`;

    const skeletonMetadata: Character3DSkeletonMetadata = {
      skeletonTemplateName:
        rigType === 'humanoid' ? 'Unity_Mecanim_Humanoid_17Bone_v1' : 'Unity_Generic_Quadruped_11Bone_v1',
      unitScaleMetersPerUnit: 1,
      estimatedHeightMeters: rigType === 'humanoid' ? 1.75 : 1.05,
      unityAvatarAnimationType: rigType === 'humanoid' ? 3 : 2,
      supportedExportFormats: ['unity_anim_yaml_and_rig_json'],
      fbxDisclosure: FBX_TRUTHFULNESS_DISCLOSURE,
      referenceVideoToMotionUsed: false,
      notes:
        rigType === 'humanoid'
          ? 'Standard Unity Humanoid left-handed Y-up skeleton with 15 mandatory + 2 optional Mecanim slots.'
          : 'Generic non-Humanoid quadruped skeleton configured for Unity Generic Avatar (animationType=2).',
    };

    const skeleton: Character3DSkeletonRecord = {
      id: skeletonId,
      projectId: params.projectId,
      animationTaskId: params.animationTaskId,
      assetVersionId: params.assetVersionId,
      assetId: params.assetId,
      skeletonVersion: 1,
      dataClassification: 'structured_3d_skeleton',
      motionSource: params.motionSource,
      rigType,
      coordinateSpace: 'unity_3d_left_handed_y_up_meters',
      exportFormat: 'unity_anim_yaml_and_rig_json',
      nativeFbxFabricated: false,
      bones,
      humanoidBoneMap,
      skeletonMetadata,
      createdBy: params.createdBy,
      createdAt: now,
    };

    const effectiveRootMode: Character3DRootMotionMode =
      scenario === 'root_motion_drift_defect' ? 'in_place' : params.rootMotionMode;

    const strideLengthMeters = params.presetName === 'run' ? 1.8 : params.presetName === 'walk' ? 1.2 : 0.6;
    const keyframes = synthesize3DPresetKeyframes({
      bones,
      rigType,
      presetName: params.presetName,
      durationSec: params.durationSec,
      fps: params.fps,
      rootMotionMode: effectiveRootMode,
      strideLengthMeters,
      motionIntensity: 1.0,
    });

    if (scenario === 'retargeting_mismatch_defect') {
      keyframes.push(
        {
          timeSec: 0,
          boneId: 'mixamorig_WingLeft',
          posX: 0,
          posY: 0,
          posZ: 0,
          rotX: 12,
          rotY: 0,
          rotZ: 25,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          easing: 'ease_in_out',
        },
        {
          timeSec: round4(params.durationSec),
          boneId: 'mixamorig_TailBone',
          posX: 0,
          posY: 0,
          posZ: 0,
          rotX: -14,
          rotY: 20,
          rotZ: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          easing: 'ease_in_out',
        },
      );
    } else if (scenario === 'root_motion_drift_defect') {
      const rootId = rigType === 'humanoid' ? 'hips' : 'root';
      keyframes.push({
        timeSec: round4(params.durationSec),
        boneId: rootId,
        posX: 0.45,
        posY: 0,
        posZ: 1.85,
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        easing: 'linear',
      });
    }

    const mappedBones = bones.map((b) => ({
      sourceBoneId: b.boneId,
      targetBoneId: b.boneId,
      humanoidSlot: b.humanoidSlot,
    }));

    const motionParams: Character3DMotionParams = {
      presetName: params.presetName,
      motionIntensity: 1.0,
      strideLengthMeters,
      rootMotionMode: effectiveRootMode,
      targetRetargetRigType: rigType,
      textToMotionPromptSummary: params.promptSummary.slice(0, 180),
      referenceVideoToMotionRequested: false,
    };

    const provisionalClip: Character3DMotionClipRecord = {
      id: clipId,
      projectId: params.projectId,
      animationTaskId: params.animationTaskId,
      assetVersionId: params.assetVersionId,
      skeletonId,
      clipName: `${params.assetId}_${params.presetName}_3d`,
      presetName: params.presetName,
      rigType,
      fps: params.fps,
      durationSec: round4(params.durationSec),
      loopEnabled: params.loopEnabled,
      rootMotionMode: effectiveRootMode,
      motionParams,
      keyframes,
      retargetingReport: {
        sourceRigType: rigType,
        targetRigType: rigType,
        compatible: true,
        mappedBones,
        unmappedAnimatedBones: [],
        missingRequiredHumanoidSlots: [],
        warnings: [],
        summary: '',
      },
      characterReferences: params.characterReferences,
      revisionNote: `Initial 3D ${rigType} ${params.presetName} motion clip (${scenario}).`,
      createdBy: params.createdBy,
      createdAt: now,
    };

    const analysis = analyzeCharacter3DTopologyAndRetargeting(skeleton, provisionalClip);
    const retargetCompatible =
      !analysis.hasCycle &&
      analysis.missingParentRefs.length === 0 &&
      analysis.unmappedAnimatedBones.length === 0 &&
      analysis.missingRequiredHumanoidSlots.length === 0;

    provisionalClip.retargetingReport = {
      sourceRigType: rigType,
      targetRigType: rigType,
      compatible: retargetCompatible,
      mappedBones,
      unmappedAnimatedBones: analysis.unmappedAnimatedBones,
      missingRequiredHumanoidSlots: analysis.missingRequiredHumanoidSlots,
      warnings: retargetCompatible
        ? []
        : [
            ...(analysis.unmappedAnimatedBones.length > 0
              ? [`Unmapped animated bones: ${analysis.unmappedAnimatedBones.join(', ')}`]
              : []),
            ...(analysis.missingRequiredHumanoidSlots.length > 0
              ? [`Missing required Unity Humanoid slots: ${analysis.missingRequiredHumanoidSlots.join(', ')}`]
              : []),
          ],
      summary: retargetCompatible
        ? `Verified 1:1 bone mapping (${mappedBones.length} bones) for Unity ${rigType} rig.`
        : `Incompatible skeleton/motion mapping (${analysis.unmappedAnimatedBones.length} unmapped animated bones, ${analysis.missingRequiredHumanoidSlots.length} missing required Humanoid slots).`,
    };

    return this.writeCharacter3DArtifacts({
      allowedStorageRoot: params.allowedStorageRoot,
      rawDir: params.rawDir,
      processedDir: params.processedDir,
      skeleton,
      clip: provisionalClip,
      frameCount: params.frameCount,
      widthPx: params.widthPx,
      heightPx: params.heightPx,
      paletteHexes: params.paletteHexes,
      operationPrefix: 'initial',
    });
  }

  public applyCharacter3DMotionRevision(params: {
    allowedStorageRoot: string;
    rawDir: string;
    processedDir: string;
    sourceSkeleton: Character3DSkeletonRecord;
    sourceClip: Character3DMotionClipRecord;
    newAssetVersionId: string;
    input: EditCharacter3DClipRevisionInput;
    widthPx: number;
    heightPx: number;
    frameCount: number;
    paletteHexes: string[];
  }): BuildCharacter3DOutput {
    const now = new Date().toISOString();
    const nextSkeletonId = `skel3d_${crypto.randomUUID().slice(0, 10)}`;
    const nextClipId = `clip3d_${crypto.randomUUID().slice(0, 10)}`;

    const nextSkeleton: Character3DSkeletonRecord = {
      ...params.sourceSkeleton,
      id: nextSkeletonId,
      assetVersionId: params.newAssetVersionId,
      skeletonVersion: params.sourceSkeleton.skeletonVersion + 1,
      bones: params.sourceSkeleton.bones.map((b) => ({
        ...b,
        bindPosition: { ...b.bindPosition },
        bindEulerDeg: { ...b.bindEulerDeg },
      })),
      humanoidBoneMap: { ...params.sourceSkeleton.humanoidBoneMap },
      skeletonMetadata: { ...params.sourceSkeleton.skeletonMetadata },
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const nextFps = params.input.fps ?? params.sourceClip.fps;
    const nextLoop = params.input.loopEnabled ?? params.sourceClip.loopEnabled;
    const nextRootMotionMode = params.input.rootMotionMode ?? params.sourceClip.rootMotionMode;

    let nextKeyframes: Character3DKeyframe[] = params.sourceClip.keyframes.map((k) => ({ ...k }));

    if (params.input.rootMotionMode && params.input.rootMotionMode !== params.sourceClip.rootMotionMode) {
      const rootBoneId = nextSkeleton.rigType === 'humanoid' ? 'hips' : 'root';
      const dur = Math.max(0.25, params.sourceClip.durationSec);
      const stride = params.sourceClip.motionParams.strideLengthMeters || 1.2;
      nextKeyframes = nextKeyframes.map((k) => {
        if (k.boneId !== rootBoneId) return k;
        const tNorm = Math.max(0, Math.min(1, k.timeSec / dur));
        if (nextRootMotionMode === 'apply_root_motion') {
          return { ...k, posX: 0, posZ: round4(stride * tNorm) };
        }
        return { ...k, posX: 0, posZ: 0 };
      });
    }

    if (params.input.keyframeUpdates && params.input.keyframeUpdates.length > 0) {
      for (const patch of params.input.keyframeUpdates) {
        const existingIdx = nextKeyframes.findIndex(
          (k) => k.boneId === patch.boneId && Math.abs(k.timeSec - patch.timeSec) < 0.015,
        );
        if (existingIdx >= 0) {
          const prev = nextKeyframes[existingIdx];
          nextKeyframes[existingIdx] = {
            ...prev,
            rotX: round4(patch.rotX),
            rotY: round4(patch.rotY),
            rotZ: round4(patch.rotZ),
            posX: patch.posX !== undefined ? round4(patch.posX) : prev.posX,
            posY: patch.posY !== undefined ? round4(patch.posY) : prev.posY,
            posZ: patch.posZ !== undefined ? round4(patch.posZ) : prev.posZ,
            scaleX: patch.scaleX !== undefined ? round4(patch.scaleX) : prev.scaleX,
            scaleY: patch.scaleY !== undefined ? round4(patch.scaleY) : prev.scaleY,
            scaleZ: patch.scaleZ !== undefined ? round4(patch.scaleZ) : prev.scaleZ,
            easing: patch.easing ?? prev.easing,
          };
        } else {
          nextKeyframes.push({
            timeSec: round4(patch.timeSec),
            boneId: patch.boneId,
            posX: round4(patch.posX ?? 0),
            posY: round4(patch.posY ?? 0),
            posZ: round4(patch.posZ ?? 0),
            rotX: round4(patch.rotX),
            rotY: round4(patch.rotY),
            rotZ: round4(patch.rotZ),
            scaleX: round4(patch.scaleX ?? 1),
            scaleY: round4(patch.scaleY ?? 1),
            scaleZ: round4(patch.scaleZ ?? 1),
            easing: patch.easing ?? 'ease_in_out',
          });
        }
      }
    }

    const nextClip: Character3DMotionClipRecord = {
      ...params.sourceClip,
      id: nextClipId,
      assetVersionId: params.newAssetVersionId,
      skeletonId: nextSkeletonId,
      fps: nextFps,
      loopEnabled: nextLoop,
      rootMotionMode: nextRootMotionMode,
      motionParams: {
        ...params.sourceClip.motionParams,
        rootMotionMode: nextRootMotionMode,
      },
      keyframes: nextKeyframes,
      revisionNote: params.input.revisionNote,
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const analysis = analyzeCharacter3DTopologyAndRetargeting(nextSkeleton, nextClip);
    const compatible =
      !analysis.hasCycle &&
      analysis.missingParentRefs.length === 0 &&
      analysis.unmappedAnimatedBones.length === 0 &&
      analysis.missingRequiredHumanoidSlots.length === 0;

    nextClip.retargetingReport = {
      ...params.sourceClip.retargetingReport,
      compatible,
      unmappedAnimatedBones: analysis.unmappedAnimatedBones,
      missingRequiredHumanoidSlots: analysis.missingRequiredHumanoidSlots,
      warnings: compatible
        ? []
        : [
            ...(analysis.unmappedAnimatedBones.length > 0
              ? [`Unmapped animated bones: ${analysis.unmappedAnimatedBones.join(', ')}`]
              : []),
            ...(analysis.missingRequiredHumanoidSlots.length > 0
              ? [`Missing required Humanoid slots: ${analysis.missingRequiredHumanoidSlots.join(', ')}`]
              : []),
          ],
      summary: compatible
        ? `Motion revision validated cleanly against ${nextSkeleton.bones.length} bones (${nextSkeleton.rigType}).`
        : `Motion revision contains incompatible bone references (${analysis.unmappedAnimatedBones.join(', ')}).`,
    };

    return this.writeCharacter3DArtifacts({
      allowedStorageRoot: params.allowedStorageRoot,
      rawDir: params.rawDir,
      processedDir: params.processedDir,
      skeleton: nextSkeleton,
      clip: nextClip,
      frameCount: params.frameCount,
      widthPx: params.widthPx,
      heightPx: params.heightPx,
      paletteHexes: params.paletteHexes,
      operationPrefix: 'revision',
    });
  }

  public retargetCharacter3DClip(params: {
    allowedStorageRoot: string;
    rawDir: string;
    processedDir: string;
    sourceSkeleton: Character3DSkeletonRecord;
    sourceClip: Character3DMotionClipRecord;
    newAssetVersionId: string;
    input: RetargetCharacter3DClipInput;
    widthPx: number;
    heightPx: number;
    frameCount: number;
    paletteHexes: string[];
  }): BuildCharacter3DOutput {
    const now = new Date().toISOString();
    const targetRigType = params.input.targetRigType;
    const targetBones =
      targetRigType === 'humanoid' ? buildHumanoidSkeletonBones() : buildGenericQuadrupedSkeletonBones();
    const targetById = new Map(targetBones.map((b) => [b.boneId, b]));
    const targetByNameLower = new Map(targetBones.map((b) => [b.name.toLowerCase(), b]));
    const targetBySlot = new Map<UnityHumanoidBoneSlot, Character3DBone>();
    for (const tb of targetBones) {
      if (tb.humanoidSlot) targetBySlot.set(tb.humanoidSlot, tb);
    }

    const overrides = params.input.targetBoneMapOverrides ?? {};
    const sourceById = new Map(params.sourceSkeleton.bones.map((b) => [b.boneId, b]));
    const animatedSourceBoneIds = Array.from(new Set(params.sourceClip.keyframes.map((k) => k.boneId)));

    const mappedBones: Array<{
      sourceBoneId: string;
      targetBoneId: string;
      humanoidSlot: UnityHumanoidBoneSlot | null;
    }> = [];
    const unmappedAnimatedBones: string[] = [];
    const sourceToTarget = new Map<string, string>();

    for (const srcBoneId of animatedSourceBoneIds) {
      const srcBone = sourceById.get(srcBoneId);
      let targetBone: Character3DBone | undefined;

      if (overrides[srcBoneId] && targetById.has(overrides[srcBoneId])) {
        targetBone = targetById.get(overrides[srcBoneId]);
      } else if (srcBone?.humanoidSlot && targetBySlot.has(srcBone.humanoidSlot)) {
        targetBone = targetBySlot.get(srcBone.humanoidSlot);
      } else if (targetById.has(srcBoneId)) {
        targetBone = targetById.get(srcBoneId);
      } else if (srcBone && targetByNameLower.has(srcBone.name.toLowerCase())) {
        targetBone = targetByNameLower.get(srcBone.name.toLowerCase());
      }

      if (targetBone) {
        sourceToTarget.set(srcBoneId, targetBone.boneId);
        mappedBones.push({
          sourceBoneId: srcBoneId,
          targetBoneId: targetBone.boneId,
          humanoidSlot: targetBone.humanoidSlot,
        });
      } else {
        unmappedAnimatedBones.push(srcBoneId);
      }
    }

    const retargetedKeyframes: Character3DKeyframe[] = params.sourceClip.keyframes.map((k) => ({
      ...k,
      boneId: sourceToTarget.get(k.boneId) ?? k.boneId,
    }));

    const nextSkeletonId = `skel3d_${crypto.randomUUID().slice(0, 10)}`;
    const nextClipId = `clip3d_${crypto.randomUUID().slice(0, 10)}`;
    const targetHumanoidMap = targetRigType === 'humanoid' ? buildHumanoidBoneMap(targetBones) : {};

    const targetSkeleton: Character3DSkeletonRecord = {
      id: nextSkeletonId,
      projectId: params.sourceSkeleton.projectId,
      animationTaskId: params.sourceSkeleton.animationTaskId,
      assetVersionId: params.newAssetVersionId,
      assetId: params.sourceSkeleton.assetId,
      skeletonVersion: params.sourceSkeleton.skeletonVersion + 1,
      dataClassification: 'structured_3d_skeleton',
      motionSource: params.sourceSkeleton.motionSource,
      rigType: targetRigType,
      coordinateSpace: 'unity_3d_left_handed_y_up_meters',
      exportFormat: 'unity_anim_yaml_and_rig_json',
      nativeFbxFabricated: false,
      bones: targetBones,
      humanoidBoneMap: targetHumanoidMap,
      skeletonMetadata: {
        skeletonTemplateName:
          targetRigType === 'humanoid' ? 'Unity_Mecanim_Humanoid_17Bone_v1' : 'Unity_Generic_Quadruped_11Bone_v1',
        unitScaleMetersPerUnit: 1,
        estimatedHeightMeters: targetRigType === 'humanoid' ? 1.75 : 1.05,
        unityAvatarAnimationType: targetRigType === 'humanoid' ? 3 : 2,
        supportedExportFormats: ['unity_anim_yaml_and_rig_json'],
        fbxDisclosure: FBX_TRUTHFULNESS_DISCLOSURE,
        referenceVideoToMotionUsed: false,
        notes: `Retargeted from ${params.sourceSkeleton.rigType} (${params.sourceSkeleton.id}) to ${targetRigType}.`,
      },
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const provisionalClip: Character3DMotionClipRecord = {
      ...params.sourceClip,
      id: nextClipId,
      assetVersionId: params.newAssetVersionId,
      skeletonId: nextSkeletonId,
      rigType: targetRigType,
      motionParams: {
        ...params.sourceClip.motionParams,
        targetRetargetRigType: targetRigType,
      },
      keyframes: retargetedKeyframes,
      retargetingReport: {
        sourceRigType: params.sourceSkeleton.rigType,
        targetRigType,
        compatible: false,
        mappedBones,
        unmappedAnimatedBones,
        missingRequiredHumanoidSlots: [],
        warnings: [],
        summary: '',
      },
      revisionNote: params.input.revisionNote,
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const analysis = analyzeCharacter3DTopologyAndRetargeting(targetSkeleton, provisionalClip);
    const compatible =
      unmappedAnimatedBones.length === 0 &&
      analysis.unmappedAnimatedBones.length === 0 &&
      analysis.missingRequiredHumanoidSlots.length === 0;

    const warnings: string[] = [];
    if (params.sourceSkeleton.rigType !== targetRigType) {
      warnings.push(
        `Cross-rig retargeting (${params.sourceSkeleton.rigType} -> ${targetRigType}) requires explicit bone mapping and human review; incompatible tracks are never silently assumed valid.`,
      );
    }
    if (unmappedAnimatedBones.length > 0) {
      warnings.push(`Unmapped animated source bones: ${unmappedAnimatedBones.join(', ')}`);
    }

    provisionalClip.retargetingReport = {
      sourceRigType: params.sourceSkeleton.rigType,
      targetRigType,
      compatible,
      mappedBones,
      unmappedAnimatedBones,
      missingRequiredHumanoidSlots: analysis.missingRequiredHumanoidSlots,
      warnings,
      summary: compatible
        ? `Retargeting compatible: ${mappedBones.length}/${animatedSourceBoneIds.length} animated bones mapped cleanly to ${targetRigType} target skeleton.`
        : `Retargeting incompatible: ${unmappedAnimatedBones.length} of ${animatedSourceBoneIds.length} animated bones could not be mapped to ${targetRigType} target skeleton.`,
    };

    return this.writeCharacter3DArtifacts({
      allowedStorageRoot: params.allowedStorageRoot,
      rawDir: params.rawDir,
      processedDir: params.processedDir,
      skeleton: targetSkeleton,
      clip: provisionalClip,
      frameCount: params.frameCount,
      widthPx: params.widthPx,
      heightPx: params.heightPx,
      paletteHexes: params.paletteHexes,
      operationPrefix: 'retarget',
    });
  }

  private writeCharacter3DArtifacts(params: {
    allowedStorageRoot: string;
    rawDir: string;
    processedDir: string;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    frameCount: number;
    widthPx: number;
    heightPx: number;
    paletteHexes: string[];
    operationPrefix: 'initial' | 'revision' | 'retarget';
  }): BuildCharacter3DOutput {
    const now = new Date().toISOString();
    const safeRawDir = ensurePathInsideRoot(params.allowedStorageRoot, params.rawDir);
    const safeProcDir = ensurePathInsideRoot(params.allowedStorageRoot, params.processedDir);
    fs.mkdirSync(safeRawDir, { recursive: true });
    fs.mkdirSync(safeProcDir, { recursive: true });

    const skeletonBuf = Buffer.from(JSON.stringify(params.skeleton, null, 2), 'utf8');
    const clipBuf = Buffer.from(JSON.stringify(params.clip, null, 2), 'utf8');
    const skeletonAbs = ensurePathInsideRoot(safeProcDir, path.join(safeProcDir, 'skeleton_3d.json'));
    const clipAbs = ensurePathInsideRoot(safeProcDir, path.join(safeProcDir, 'motion_clip_3d.json'));
    fs.writeFileSync(skeletonAbs, skeletonBuf);
    fs.writeFileSync(clipAbs, clipBuf);

    const preview = renderTurntablePreviewFrames({
      skeleton: params.skeleton,
      clip: params.clip,
      frameCount: params.frameCount,
      widthPx: params.widthPx,
      heightPx: params.heightPx,
      paletteHexes: params.paletteHexes,
      processedDir: safeProcDir,
      allowedStorageRoot: params.allowedStorageRoot,
    });

    const metadataObj = {
      schemaVersion: '1.0.0-phase6',
      animationType: '3d_character',
      assetId: params.skeleton.assetId,
      assetVersionId: params.skeleton.assetVersionId,
      skeletonId: params.skeleton.id,
      clipId: params.clip.id,
      rigType: params.skeleton.rigType,
      rootMotionMode: params.clip.rootMotionMode,
      fps: params.clip.fps,
      durationSec: params.clip.durationSec,
      loopEnabled: params.clip.loopEnabled,
      exportFormat: params.skeleton.exportFormat,
      nativeFbxFabricated: false,
      fbxDisclosure: FBX_TRUTHFULNESS_DISCLOSURE,
      retargetingCompatible: params.clip.retargetingReport.compatible,
      boneCount: params.skeleton.bones.length,
      keyframeCount: params.clip.keyframes.length,
      turntablePreviewNote:
        'Turntable PNG frames and spritesheet are non-authoritative visual previews; authoritative motion data resides in skeleton_3d.json, motion_clip_3d.json, and Unity .anim export.',
      generatedAt: now,
    };
    const metaBuf = Buffer.from(JSON.stringify(metadataObj, null, 2), 'utf8');
    const metaAbs = ensurePathInsideRoot(safeProcDir, path.join(safeProcDir, 'metadata.json'));
    fs.writeFileSync(metaAbs, metaBuf);

    const rawFiles = [
      {
        fileName: 'skeleton_3d.json',
        relativePath: toRelPosix(params.allowedStorageRoot, skeletonAbs),
        sha256: sha256Buffer(skeletonBuf),
        byteSize: skeletonBuf.length,
      },
      {
        fileName: 'motion_clip_3d.json',
        relativePath: toRelPosix(params.allowedStorageRoot, clipAbs),
        sha256: sha256Buffer(clipBuf),
        byteSize: clipBuf.length,
      },
    ];

    const skeletonSha = sha256Buffer(skeletonBuf);
    const clipSha = sha256Buffer(clipBuf);
    const opPrefix = params.operationPrefix;
    const operations: AssetProcessingOperationRecord[] = [
      {
        id: `op_${crypto.randomUUID().slice(0, 10)}`,
        projectId: params.skeleton.projectId,
        animationTaskId: params.skeleton.animationTaskId,
        assetVersionId: params.skeleton.assetVersionId,
        operationType: `${opPrefix}_build_3d_skeleton`,
        toolName: 'Character3DEngine',
        toolVersion: CHARACTER_3D_ENGINE_VERSION,
        inputHashes: {},
        parameters: {
          rigType: params.skeleton.rigType,
          boneCount: params.skeleton.bones.length,
          coordinateSpace: params.skeleton.coordinateSpace,
          nativeFbxFabricated: false,
        },
        outputFiles: [toRelPosix(params.allowedStorageRoot, skeletonAbs)],
        outputHashes: { 'skeleton_3d.json': skeletonSha },
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: params.skeleton.createdBy,
        createdAt: now,
      },
      {
        id: `op_${crypto.randomUUID().slice(0, 10)}`,
        projectId: params.skeleton.projectId,
        animationTaskId: params.skeleton.animationTaskId,
        assetVersionId: params.skeleton.assetVersionId,
        operationType: `${opPrefix}_synthesize_3d_motion_clip`,
        toolName: 'Character3DEngine',
        toolVersion: CHARACTER_3D_ENGINE_VERSION,
        inputHashes: { 'skeleton_3d.json': skeletonSha },
        parameters: {
          presetName: params.clip.presetName,
          fps: params.clip.fps,
          durationSec: params.clip.durationSec,
          rootMotionMode: params.clip.rootMotionMode,
          keyframeCount: params.clip.keyframes.length,
          retargetingCompatible: params.clip.retargetingReport.compatible,
        },
        outputFiles: [toRelPosix(params.allowedStorageRoot, clipAbs)],
        outputHashes: { 'motion_clip_3d.json': clipSha },
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: params.skeleton.createdBy,
        createdAt: now,
      },
      {
        id: `op_${crypto.randomUUID().slice(0, 10)}`,
        projectId: params.skeleton.projectId,
        animationTaskId: params.skeleton.animationTaskId,
        assetVersionId: params.skeleton.assetVersionId,
        operationType: `${opPrefix}_render_3d_turntable_preview`,
        toolName: 'Character3DEngine',
        toolVersion: CHARACTER_3D_ENGINE_VERSION,
        inputHashes: {
          'skeleton_3d.json': skeletonSha,
          'motion_clip_3d.json': clipSha,
        },
        parameters: {
          previewFrameCount: preview.previewFrames.length,
          widthPx: params.widthPx,
          heightPx: params.heightPx,
        },
        outputFiles: [preview.previewSpritesheetPath, toRelPosix(params.allowedStorageRoot, metaAbs)],
        outputHashes: {
          'turntable_spritesheet.png': preview.previewSpritesheetSha256,
          'metadata.json': sha256Buffer(metaBuf),
        },
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: params.skeleton.createdBy,
        createdAt: now,
      },
    ];

    return {
      skeleton: params.skeleton,
      clip: params.clip,
      rawFiles,
      previewFrames: preview.previewFrames,
      previewSpritesheetPath: preview.previewSpritesheetPath,
      previewSpritesheetSha256: preview.previewSpritesheetSha256,
      previewSpritesheetWidth: preview.previewSpritesheetWidth,
      previewSpritesheetHeight: preview.previewSpritesheetHeight,
      previewSpritesheetDataUrl: preview.previewSpritesheetDataUrl,
      metadataPath: toRelPosix(params.allowedStorageRoot, metaAbs),
      metadataSha256: sha256Buffer(metaBuf),
      operations,
    };
  }
}
