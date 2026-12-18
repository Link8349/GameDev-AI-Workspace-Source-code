import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnimationFrameRecord,
  AnimationPresetName,
  AssetProcessingOperationRecord,
  EditSkeletalClipRevisionInput,
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  SkeletalBone,
  SkeletalCharacterLayer,
  SkeletalFixtureScenario,
  SkeletalJointConstraint,
  SkeletalKeyframe,
  SkeletalMotionParams,
  SkeletalRigMetadata,
  SkeletalVisualAssetSource,
} from '../../shared/types';
import {
  decodePngRgba,
  encodePngRgba,
  extractHexColors,
  packSpritesheetRgba,
  pngBufferToDataUrl,
  sha256Buffer,
  type RgbColor,
} from './pngCodec';
import { ensurePathInsideRoot } from './assetProcessingPipeline';

export const SKELETAL_2D_ENGINE_VERSION = '1.0.0-phase5';
export const UNITY_2D_ANIMATION_PACKAGE = 'com.unity.2d.animation';

interface LocalRgbaImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface SkeletalTopologyReport {
  hasCycle: boolean;
  cycleBoneIds: string[];
  missingParentRefs: Array<{ boneId: string; missingParentId: string }>;
  invalidBoneLengths: string[];
  invalidJointBounds: Array<{ jointId: string; boneId: string; minAngleDeg: number; maxAngleDeg: number }>;
  orphanLayerBindings: Array<{ layerId: string; missingBoneId: string }>;
  invalidKeyframeBoneRefs: Array<{ timeSec: number; missingBoneId: string }>;
  jointLimitViolations: Array<{
    timeSec: number;
    boneId: string;
    rotationDeg: number;
    minAngleDeg: number;
    maxAngleDeg: number;
  }>;
}

export interface WorldBoneTransform {
  boneId: string;
  worldX: number;
  worldY: number;
  worldRotationDeg: number;
  scaleX: number;
  scaleY: number;
  tipX: number;
  tipY: number;
}

export interface BuildSkeletal2DOutput {
  rig: Skeletal2DRigRecord;
  clip: Skeletal2DClipRecord;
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

function parseSingleHexRgb(hex: string, fallback: RgbColor): RgbColor {
  const parsed = extractHexColors([hex]);
  return parsed[0] ?? fallback;
}

export function buildBoneHierarchyPath(boneId: string, bonesById: Map<string, SkeletalBone>): string {
  const parts: string[] = [];
  const visited = new Set<string>();
  let current: SkeletalBone | undefined = bonesById.get(boneId);
  while (current && !visited.has(current.boneId)) {
    visited.add(current.boneId);
    parts.unshift(current.name);
    current = current.parentBoneId ? bonesById.get(current.parentBoneId) : undefined;
  }
  return parts.join('/');
}

/**
 * Deterministic graph & constraint validator for 2D skeletal rigs and clips.
 */
export function analyzeSkeletalRigTopology(
  rig: Skeletal2DRigRecord,
  clip: Skeletal2DClipRecord | null
): SkeletalTopologyReport {
  const bonesById = new Map<string, SkeletalBone>();
  for (const bone of rig.bones) {
    bonesById.set(bone.boneId, bone);
  }

  const missingParentRefs: Array<{ boneId: string; missingParentId: string }> = [];
  const invalidBoneLengths: string[] = [];

  for (const bone of rig.bones) {
    if (bone.parentBoneId && !bonesById.has(bone.parentBoneId)) {
      missingParentRefs.push({ boneId: bone.boneId, missingParentId: bone.parentBoneId });
    }
    if (bone.boneId !== 'root' && (!Number.isFinite(bone.lengthPx) || bone.lengthPx <= 0)) {
      invalidBoneLengths.push(bone.boneId);
    }
  }

  const cycleSet = new Set<string>();
  for (const bone of rig.bones) {
    const pathVisited = new Set<string>();
    let cur: SkeletalBone | undefined = bone;
    while (cur) {
      if (pathVisited.has(cur.boneId)) {
        for (const id of pathVisited) cycleSet.add(id);
        break;
      }
      pathVisited.add(cur.boneId);
      cur = cur.parentBoneId ? bonesById.get(cur.parentBoneId) : undefined;
    }
  }

  const invalidJointBounds: Array<{ jointId: string; boneId: string; minAngleDeg: number; maxAngleDeg: number }> = [];
  const jointByBone = new Map<string, SkeletalJointConstraint>();
  for (const joint of rig.joints) {
    jointByBone.set(joint.boneId, joint);
    if (joint.minAngleDeg > joint.maxAngleDeg) {
      invalidJointBounds.push({
        jointId: joint.jointId,
        boneId: joint.boneId,
        minAngleDeg: joint.minAngleDeg,
        maxAngleDeg: joint.maxAngleDeg,
      });
    }
  }

  const orphanLayerBindings: Array<{ layerId: string; missingBoneId: string }> = [];
  for (const layer of rig.layers) {
    if (!bonesById.has(layer.boneId)) {
      orphanLayerBindings.push({ layerId: layer.layerId, missingBoneId: layer.boneId });
    }
  }

  const invalidKeyframeBoneRefs: Array<{ timeSec: number; missingBoneId: string }> = [];
  const jointLimitViolations: SkeletalTopologyReport['jointLimitViolations'] = [];

  if (clip) {
    for (const kf of clip.keyframes) {
      if (!bonesById.has(kf.boneId)) {
        invalidKeyframeBoneRefs.push({ timeSec: kf.timeSec, missingBoneId: kf.boneId });
        continue;
      }
      const joint = jointByBone.get(kf.boneId);
      if (joint && (kf.rotationDeg < joint.minAngleDeg - 0.001 || kf.rotationDeg > joint.maxAngleDeg + 0.001)) {
        jointLimitViolations.push({
          timeSec: kf.timeSec,
          boneId: kf.boneId,
          rotationDeg: kf.rotationDeg,
          minAngleDeg: joint.minAngleDeg,
          maxAngleDeg: joint.maxAngleDeg,
        });
      }
    }
  }

  return {
    hasCycle: cycleSet.size > 0,
    cycleBoneIds: Array.from(cycleSet),
    missingParentRefs,
    invalidBoneLengths,
    invalidJointBounds,
    orphanLayerBindings,
    invalidKeyframeBoneRefs,
    jointLimitViolations,
  };
}

function interpolateBonePose(
  bone: SkeletalBone,
  keyframes: SkeletalKeyframe[],
  timeSec: number
): { x: number; y: number; rotationDeg: number; scaleX: number; scaleY: number } {
  const boneKfs = keyframes
    .filter((k) => k.boneId === bone.boneId)
    .sort((a, b) => a.timeSec - b.timeSec);

  if (boneKfs.length === 0) {
    return {
      x: bone.restX,
      y: bone.restY,
      rotationDeg: bone.restRotationDeg,
      scaleX: 1,
      scaleY: 1,
    };
  }

  if (timeSec <= boneKfs[0].timeSec) {
    const first = boneKfs[0];
    return {
      x: bone.restX + first.x,
      y: bone.restY + first.y,
      rotationDeg: bone.restRotationDeg + first.rotationDeg,
      scaleX: first.scaleX,
      scaleY: first.scaleY,
    };
  }

  const last = boneKfs[boneKfs.length - 1];
  if (timeSec >= last.timeSec) {
    return {
      x: bone.restX + last.x,
      y: bone.restY + last.y,
      rotationDeg: bone.restRotationDeg + last.rotationDeg,
      scaleX: last.scaleX,
      scaleY: last.scaleY,
    };
  }

  for (let i = 0; i < boneKfs.length - 1; i += 1) {
    const a = boneKfs[i];
    const b = boneKfs[i + 1];
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(0.0001, b.timeSec - a.timeSec);
      let t = (timeSec - a.timeSec) / span;
      if (a.easing === 'step') {
        t = 0;
      } else if (a.easing === 'ease_in_out') {
        t = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      }
      return {
        x: bone.restX + a.x + (b.x - a.x) * t,
        y: bone.restY + a.y + (b.y - a.y) * t,
        rotationDeg: bone.restRotationDeg + a.rotationDeg + (b.rotationDeg - a.rotationDeg) * t,
        scaleX: a.scaleX + (b.scaleX - a.scaleX) * t,
        scaleY: a.scaleY + (b.scaleY - a.scaleY) * t,
      };
    }
  }

  return {
    x: bone.restX,
    y: bone.restY,
    rotationDeg: bone.restRotationDeg,
    scaleX: 1,
    scaleY: 1,
  };
}

/**
 * Forward kinematics evaluation in 2D pixel space.
 */
export function evaluateForwardKinematics(
  bones: SkeletalBone[],
  keyframes: SkeletalKeyframe[],
  timeSec: number
): Map<string, WorldBoneTransform> {
  const bonesById = new Map<string, SkeletalBone>();
  for (const b of bones) bonesById.set(b.boneId, b);

  const result = new Map<string, WorldBoneTransform>();
  const evaluating = new Set<string>();

  const evalBone = (boneId: string): WorldBoneTransform => {
    const existing = result.get(boneId);
    if (existing) return existing;

    const bone = bonesById.get(boneId);
    if (!bone || evaluating.has(boneId)) {
      return { boneId, worldX: 0, worldY: 0, worldRotationDeg: 0, scaleX: 1, scaleY: 1, tipX: 0, tipY: 0 };
    }

    evaluating.add(boneId);
    const local = interpolateBonePose(bone, keyframes, timeSec);
    let worldX = local.x;
    let worldY = local.y;
    let worldRotationDeg = local.rotationDeg;
    let scaleX = local.scaleX;
    let scaleY = local.scaleY;

    if (bone.parentBoneId && bonesById.has(bone.parentBoneId) && !evaluating.has(bone.parentBoneId)) {
      const parent = evalBone(bone.parentBoneId);
      const rad = (parent.worldRotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const lx = local.x * parent.scaleX;
      const ly = local.y * parent.scaleY;
      worldX = parent.worldX + lx * cos - ly * sin;
      worldY = parent.worldY + lx * sin + ly * cos;
      worldRotationDeg = parent.worldRotationDeg + local.rotationDeg;
      scaleX = parent.scaleX * local.scaleX;
      scaleY = parent.scaleY * local.scaleY;
    }

    const tipRad = ((worldRotationDeg - 90) * Math.PI) / 180;
    const tipX = worldX + Math.cos(tipRad) * bone.lengthPx * scaleX;
    const tipY = worldY + Math.sin(tipRad) * bone.lengthPx * scaleY;

    const transform: WorldBoneTransform = {
      boneId,
      worldX,
      worldY,
      worldRotationDeg,
      scaleX,
      scaleY,
      tipX,
      tipY,
    };
    evaluating.delete(boneId);
    result.set(boneId, transform);
    return transform;
  };

  for (const b of bones) {
    evalBone(b.boneId);
  }
  return result;
}

function createRoundedPartImage(
  width: number,
  height: number,
  fillHex: string,
  outlineHex: string,
  accentHex?: string
): LocalRgbaImage {
  const rgba = new Uint8Array(width * height * 4);
  const fill = parseSingleHexRgb(fillHex, { r: 30, g: 58, b: 95 });
  const outline = parseSingleHexRgb(outlineHex, { r: 15, g: 23, b: 42 });
  const accent = accentHex ? parseSingleHexRgb(accentHex, { r: 245, g: 158, b: 11 }) : null;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isCorner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
      if (isCorner && width >= 6 && height >= 6) continue;

      const isBorder = x === 0 || x === width - 1 || y === 0 || y === height - 1;
      const isAccentBand = accent !== null && y === Math.floor(height * 0.35) && !isBorder;

      const color = isBorder ? outline : isAccentBand ? accent : fill;
      const idx = (y * width + x) * 4;
      rgba[idx] = color.r;
      rgba[idx + 1] = color.g;
      rgba[idx + 2] = color.b;
      rgba[idx + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function compositeLayerIntoCanvas(
  canvas: LocalRgbaImage,
  layerImg: LocalRgbaImage,
  worldX: number,
  worldY: number,
  rotationDeg: number,
  scaleX: number,
  scaleY: number,
  pivotX: number,
  pivotY: number,
  offsetX: number,
  offsetY: number
): void {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const px = pivotX * layerImg.width;
  const py = pivotY * layerImg.height;

  for (let sy = 0; sy < layerImg.height; sy += 1) {
    for (let sx = 0; sx < layerImg.width; sx += 1) {
      const sIdx = (sy * layerImg.width + sx) * 4;
      const a = layerImg.rgba[sIdx + 3];
      if (a === 0) continue;

      const lx = (sx - px + offsetX) * scaleX;
      const ly = (sy - py + offsetY) * scaleY;
      const rx = lx * cos - ly * sin;
      const ry = lx * sin + ly * cos;
      const dx = Math.round(worldX + rx);
      const dy = Math.round(worldY + ry);

      if (dx < 0 || dx >= canvas.width || dy < 0 || dy >= canvas.height) continue;
      const dIdx = (dy * canvas.width + dx) * 4;
      canvas.rgba[dIdx] = layerImg.rgba[sIdx];
      canvas.rgba[dIdx + 1] = layerImg.rgba[sIdx + 1];
      canvas.rgba[dIdx + 2] = layerImg.rgba[sIdx + 2];
      canvas.rgba[dIdx + 3] = a;
    }
  }
}

export class Skeletal2DEngine {
  /**
   * Builds a structured 2D humanoid skeletal rig (bones, joint limits, layered character PNGs),
   * preset keyframes, composite preview PNG frames, preview spritesheet, and metadata.json
   * confined strictly inside allowedStorageRoot / processedDir.
   */
  public static buildInitialSkeletalAsset(params: {
    allowedStorageRoot: string;
    processedDir: string;
    projectId: string;
    animationTaskId: string;
    assetVersionId: string;
    assetId: string;
    presetName: AnimationPresetName;
    fps: number;
    frameCount: number;
    widthPx: number;
    heightPx: number;
    loopEnabled: boolean;
    paletteHexes: string[];
    visualAssetSource: SkeletalVisualAssetSource;
    createdBy: string;
    poseReferences: string[];
    skeletalFixtureScenario?: SkeletalFixtureScenario;
  }): BuildSkeletal2DOutput {
    const now = new Date().toISOString();
    const scenario: SkeletalFixtureScenario = params.skeletalFixtureScenario ?? 'compliant';
    const w = Math.max(32, Math.min(512, params.widthPx));
    const h = Math.max(32, Math.min(512, params.heightPx));
    const cx = Math.round(w / 2);
    const scale = Math.max(0.5, Math.min(4, w / 64));

    const parsedSwatches = extractHexColors(params.paletteHexes);
    const toHex = (c: RgbColor): string =>
      `#${c.r.toString(16).padStart(2, '0')}${c.g.toString(16).padStart(2, '0')}${c.b.toString(16).padStart(2, '0')}`.toUpperCase();

    const palette =
      scenario === 'palette_deviation'
        ? ['#FF00FF', '#00FF00', '#FFFF00', '#FF1493']
        : parsedSwatches.length >= 2
          ? parsedSwatches.map(toHex)
          : ['#1E3A5F', '#4F8EF7', '#F59E0B', '#0F172A'];

    const primaryHex = palette[0] ?? '#1E3A5F';
    const secondaryHex = palette[1] ?? primaryHex;
    const accentHex = palette[2] ?? secondaryHex;
    const outlineHex = palette[3] ?? primaryHex;

    const bones: SkeletalBone[] = [
      {
        boneId: 'root',
        name: 'root',
        parentBoneId: null,
        restX: cx,
        restY: Math.round(h * 0.88),
        restRotationDeg: 0,
        lengthPx: Math.round(6 * scale),
        colorHex: '#94A3B8',
      },
      {
        boneId: 'pelvis',
        name: 'pelvis',
        parentBoneId: 'root',
        restX: 0,
        restY: -Math.round(18 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(8 * scale),
        colorHex: '#38BDF8',
      },
      {
        boneId: 'torso',
        name: 'torso',
        parentBoneId: 'pelvis',
        restX: 0,
        restY: -Math.round(6 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(16 * scale),
        colorHex: '#6366F1',
      },
      {
        boneId: 'head',
        name: 'head',
        parentBoneId: 'torso',
        restX: 0,
        restY: -Math.round(15 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(12 * scale),
        colorHex: '#F59E0B',
      },
      {
        boneId: 'left_arm',
        name: 'left_arm',
        parentBoneId: 'torso',
        restX: -Math.round(9 * scale),
        restY: -Math.round(11 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(13 * scale),
        colorHex: '#10B981',
      },
      {
        boneId: 'right_arm',
        name: 'right_arm',
        parentBoneId: 'torso',
        restX: Math.round(9 * scale),
        restY: -Math.round(11 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(13 * scale),
        colorHex: '#34D399',
      },
      {
        boneId: 'left_leg',
        name: 'left_leg',
        parentBoneId: 'pelvis',
        restX: -Math.round(5 * scale),
        restY: Math.round(2 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(14 * scale),
        colorHex: '#FB7185',
      },
      {
        boneId: 'right_leg',
        name: 'right_leg',
        parentBoneId: 'pelvis',
        restX: Math.round(5 * scale),
        restY: Math.round(2 * scale),
        restRotationDeg: 0,
        lengthPx: Math.round(14 * scale),
        colorHex: '#F43F5E',
      },
    ];

    if (scenario === 'bone_cycle_defect') {
      const pelvis = bones.find((b) => b.boneId === 'pelvis');
      if (pelvis) pelvis.parentBoneId = 'head';
    } else if (scenario === 'orphan_bone_defect') {
      const rightArm = bones.find((b) => b.boneId === 'right_arm');
      if (rightArm) rightArm.parentBoneId = 'nonexistent_shoulder_bone';
    }

    const joints: SkeletalJointConstraint[] = [
      { jointId: 'j_pelvis', boneId: 'pelvis', parentBoneId: 'root', minAngleDeg: -35, maxAngleDeg: 35, allowTranslation: true },
      { jointId: 'j_torso', boneId: 'torso', parentBoneId: 'pelvis', minAngleDeg: -45, maxAngleDeg: 45, allowTranslation: false },
      { jointId: 'j_head', boneId: 'head', parentBoneId: 'torso', minAngleDeg: -50, maxAngleDeg: 50, allowTranslation: false },
      { jointId: 'j_left_arm', boneId: 'left_arm', parentBoneId: 'torso', minAngleDeg: -140, maxAngleDeg: 140, allowTranslation: false },
      { jointId: 'j_right_arm', boneId: 'right_arm', parentBoneId: 'torso', minAngleDeg: -140, maxAngleDeg: 140, allowTranslation: false },
      { jointId: 'j_left_leg', boneId: 'left_leg', parentBoneId: 'pelvis', minAngleDeg: -95, maxAngleDeg: 95, allowTranslation: false },
      { jointId: 'j_right_leg', boneId: 'right_leg', parentBoneId: 'pelvis', minAngleDeg: -95, maxAngleDeg: 95, allowTranslation: false },
    ];

    const safeProcessedDir = ensurePathInsideRoot(params.allowedStorageRoot, params.processedDir);
    const layersDir = ensurePathInsideRoot(params.allowedStorageRoot, path.join(safeProcessedDir, 'layers'));
    fs.mkdirSync(layersDir, { recursive: true });

    const layerSpecs: Array<{
      layerId: string;
      name: string;
      partType: SkeletalCharacterLayer['partType'];
      zOrder: number;
      boneId: string;
      widthPx: number;
      heightPx: number;
      pivotX: number;
      pivotY: number;
      fillHex: string;
      accentHex?: string;
    }> = [
      {
        layerId: 'layer_left_arm',
        name: 'Left Arm',
        partType: 'left_arm',
        zOrder: 1,
        boneId: 'left_arm',
        widthPx: Math.max(6, Math.round(7 * scale)),
        heightPx: Math.max(10, Math.round(14 * scale)),
        pivotX: 0.5,
        pivotY: 0.15,
        fillHex: secondaryHex,
      },
      {
        layerId: 'layer_left_leg',
        name: 'Left Leg',
        partType: 'left_leg',
        zOrder: 2,
        boneId: 'left_leg',
        widthPx: Math.max(6, Math.round(7 * scale)),
        heightPx: Math.max(12, Math.round(16 * scale)),
        pivotX: 0.5,
        pivotY: 0.12,
        fillHex: primaryHex,
      },
      {
        layerId: 'layer_right_leg',
        name: 'Right Leg',
        partType: 'right_leg',
        zOrder: 3,
        boneId: 'right_leg',
        widthPx: Math.max(6, Math.round(7 * scale)),
        heightPx: Math.max(12, Math.round(16 * scale)),
        pivotX: 0.5,
        pivotY: 0.12,
        fillHex: primaryHex,
      },
      {
        layerId: 'layer_torso',
        name: 'Torso',
        partType: 'torso',
        zOrder: 4,
        boneId: 'torso',
        widthPx: Math.max(12, Math.round(16 * scale)),
        heightPx: Math.max(14, Math.round(18 * scale)),
        pivotX: 0.5,
        pivotY: 0.8,
        fillHex: primaryHex,
        accentHex,
      },
      {
        layerId: 'layer_head',
        name: 'Head',
        partType: 'head',
        zOrder: 5,
        boneId: 'head',
        widthPx: Math.max(10, Math.round(14 * scale)),
        heightPx: Math.max(10, Math.round(14 * scale)),
        pivotX: 0.5,
        pivotY: 0.85,
        fillHex: secondaryHex,
        accentHex,
      },
      {
        layerId: 'layer_right_arm',
        name: 'Right Arm',
        partType: 'right_arm',
        zOrder: 6,
        boneId: 'right_arm',
        widthPx: Math.max(6, Math.round(7 * scale)),
        heightPx: Math.max(10, Math.round(14 * scale)),
        pivotX: 0.5,
        pivotY: 0.15,
        fillHex: accentHex,
      },
    ];

    const layers: SkeletalCharacterLayer[] = [];
    const layerImages = new Map<string, LocalRgbaImage>();
    const layerOutputHashes: Record<string, string> = {};
    const rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }> = [];

    for (const spec of layerSpecs) {
      const fileName = `${spec.partType}.png`;
      const absPath = ensurePathInsideRoot(params.allowedStorageRoot, path.join(layersDir, fileName));
      const relPath = toRelPosix(params.allowedStorageRoot, absPath);
      const img = createRoundedPartImage(spec.widthPx, spec.heightPx, spec.fillHex, outlineHex, spec.accentHex);
      layerImages.set(spec.layerId, img);

      let buf: Buffer;
      if (scenario === 'corrupted_layer_defect' && spec.partType === 'head') {
        buf = Buffer.from('CORRUPTED_SKELETAL_LAYER_PNG_BYTES', 'utf8');
      } else {
        buf = encodePngRgba(img.width, img.height, img.rgba);
      }

      fs.writeFileSync(absPath, buf);
      const sha = sha256Buffer(buf);
      layerOutputHashes[fileName] = sha;
      rawFiles.push({
        fileName,
        relativePath: relPath,
        sha256: sha,
        byteSize: buf.length,
      });

      layers.push({
        layerId: spec.layerId,
        name: spec.name,
        partType: spec.partType,
        zOrder: spec.zOrder,
        visible: true,
        boneId: spec.boneId,
        pivotX: spec.pivotX,
        pivotY: spec.pivotY,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        offsetX: 0,
        offsetY: 0,
        fileName,
        filePath: relPath,
        sha256: sha,
        visualSourceKind: 'raster_layer_png',
        previewDataUrl:
          scenario === 'corrupted_layer_defect' && spec.partType === 'head'
            ? undefined
            : pngBufferToDataUrl(buf),
      });
    }

    const totalFrames = Math.max(2, Math.min(24, params.frameCount));
    const durationSec = Number((totalFrames / Math.max(1, params.fps)).toFixed(3));
    const motionParams: SkeletalMotionParams = {
      presetName: params.presetName,
      fps: params.fps,
      durationSec,
      loopEnabled: params.loopEnabled,
      swingAmplitudeDeg:
        params.presetName === 'run'
          ? 36
          : params.presetName === 'walk'
            ? 24
            : params.presetName === 'attack'
              ? 60
              : params.presetName === 'jump'
                ? 28
                : 8,
      bounceAmplitudePx:
        params.presetName === 'run'
          ? 2
          : params.presetName === 'walk'
            ? 1
            : params.presetName === 'jump'
              ? 4
              : 1,
      interpolationMode: 'linear_fk',
    };

    const keyframes = this.buildPresetKeyframes(params.presetName, durationSec, motionParams);

    const rigMetadata: SkeletalRigMetadata = {
      schemaVersion: '1.0.0',
      rigType: '2d_humanoid_layered',
      canvasWidthPx: w,
      canvasHeightPx: h,
      pixelsPerUnit: 100,
      coordinateSpace: 'unity_2d_xy_ccw_deg',
      targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
      verifiedCompatibilityNote:
        'Exports Unity 2D layered PNG sprites + .meta + structured rig JSON + Unity AnimationClip (.anim) bone curves targeting com.unity.2d.animation. Third-party Spine/Live2D formats are NOT fabricated.',
      thirdPartyPackageClaim: 'none_verified_unity_2d_animation_only',
      aiVisualVsRigDisclosure:
        'Visual layer sprites (raster PNGs) are explicitly separated from structured skeletal bone/joint/keyframe animation data. AI-generated images/videos are never treated as structured rig data.',
    };

    const rig: Skeletal2DRigRecord = {
      id: `rig_${crypto.randomUUID().slice(0, 10)}`,
      projectId: params.projectId,
      animationTaskId: params.animationTaskId,
      assetVersionId: params.assetVersionId,
      assetId: params.assetId,
      rigVersion: 1,
      dataClassification: 'structured_skeletal_rig',
      visualAssetSource: params.visualAssetSource,
      coordinateSpace: 'unity_2d_xy_ccw_deg',
      pixelsPerUnit: 100,
      targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
      layers,
      bones,
      joints,
      rigMetadata,
      createdBy: params.createdBy,
      createdAt: now,
    };

    const clip: Skeletal2DClipRecord = {
      id: `sclip_${crypto.randomUUID().slice(0, 10)}`,
      projectId: params.projectId,
      animationTaskId: params.animationTaskId,
      assetVersionId: params.assetVersionId,
      rigId: rig.id,
      clipName: `${params.assetId}_${params.presetName}`,
      presetName: params.presetName,
      fps: params.fps,
      durationSec,
      loopEnabled: params.loopEnabled,
      motionParams,
      keyframes,
      poseReferences: params.poseReferences,
      revisionNote: `Initial structured 2D skeletal rig & ${params.presetName} keyframe clip.`,
      createdBy: params.createdBy,
      createdAt: now,
    };

    const rendered = this.renderCompositePreviewFrames({
      allowedStorageRoot: params.allowedStorageRoot,
      processedDir: safeProcessedDir,
      rig,
      clip,
      frameCount: totalFrames,
      layerImages,
    });

    const metaObj = {
      schemaVersion: '1.0.0',
      animationType: '2d_skeletal',
      assetId: params.assetId,
      assetVersionId: params.assetVersionId,
      rigId: rig.id,
      clipId: clip.id,
      targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
      fps: clip.fps,
      durationSec: clip.durationSec,
      loopEnabled: clip.loopEnabled,
      boneCount: rig.bones.length,
      layerCount: rig.layers.length,
      keyframeCount: clip.keyframes.length,
      generatedAt: now,
    };
    const metaBuf = Buffer.from(JSON.stringify(metaObj, null, 2), 'utf8');
    const metaAbs = ensurePathInsideRoot(params.allowedStorageRoot, path.join(safeProcessedDir, 'metadata.json'));
    fs.writeFileSync(metaAbs, metaBuf);
    const metadataPath = toRelPosix(params.allowedStorageRoot, metaAbs);
    const metadataSha256 = sha256Buffer(metaBuf);

    const operations: AssetProcessingOperationRecord[] = [
      {
        id: `op_${crypto.randomUUID().slice(0, 10)}`,
        projectId: params.projectId,
        animationTaskId: params.animationTaskId,
        assetVersionId: params.assetVersionId,
        operationType: 'skeletal_2d_rig_and_layers_build',
        toolName: 'skeletal-2d-engine',
        toolVersion: SKELETAL_2D_ENGINE_VERSION,
        inputHashes: { preset: sha256Buffer(Buffer.from(`${params.presetName}:${params.fps}:${w}x${h}`)) },
        parameters: {
          boneCount: bones.length,
          layerCount: layers.length,
          keyframeCount: keyframes.length,
          targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
          visualAssetSource: params.visualAssetSource,
          scenario,
        },
        outputHashes: {
          ...layerOutputHashes,
          preview_spritesheet: rendered.previewSpritesheetSha256,
          metadata: metadataSha256,
        },
        outputFiles: [
          ...layers.map((l) => l.filePath),
          rendered.previewSpritesheetPath,
          metadataPath,
        ],
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: params.createdBy,
        createdAt: now,
      },
    ];

    return {
      rig,
      clip,
      rawFiles,
      ...rendered,
      metadataPath,
      metadataSha256,
      operations,
    };
  }

  /**
   * Creates a new immutable revision of a 2D skeletal rig + clip after keyframe or layer edits.
   */
  public static applySkeletalClipRevision(params: {
    allowedStorageRoot: string;
    processedDir: string;
    sourceRig: Skeletal2DRigRecord;
    sourceClip: Skeletal2DClipRecord;
    newAssetVersionId: string;
    newRigVersion: number;
    frameCount: number;
    input: EditSkeletalClipRevisionInput;
  }): BuildSkeletal2DOutput {
    const now = new Date().toISOString();
    const safeProcessedDir = ensurePathInsideRoot(params.allowedStorageRoot, params.processedDir);
    const layersDir = ensurePathInsideRoot(params.allowedStorageRoot, path.join(safeProcessedDir, 'layers'));
    fs.mkdirSync(layersDir, { recursive: true });

    const layerPatchMap = new Map(
      (params.input.layerUpdates ?? []).map((u) => [u.layerId, u])
    );

    const newLayers: SkeletalCharacterLayer[] = [];
    const layerImages = new Map<string, LocalRgbaImage>();
    const inputHashes: Record<string, string> = {};
    const outputHashes: Record<string, string> = {};
    const rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }> = [];

    for (const srcLayer of params.sourceRig.layers) {
      inputHashes[srcLayer.fileName] = srcLayer.sha256;
      const patch = layerPatchMap.get(srcLayer.layerId);
      const srcAbs = ensurePathInsideRoot(
        params.allowedStorageRoot,
        path.resolve(params.allowedStorageRoot, srcLayer.filePath)
      );
      const destAbs = ensurePathInsideRoot(params.allowedStorageRoot, path.join(layersDir, srcLayer.fileName));
      const destRel = toRelPosix(params.allowedStorageRoot, destAbs);
      const rawBytes = fs.readFileSync(srcAbs);
      fs.writeFileSync(destAbs, rawBytes);
      const sha = sha256Buffer(rawBytes);
      outputHashes[srcLayer.fileName] = sha;
      rawFiles.push({
        fileName: srcLayer.fileName,
        relativePath: destRel,
        sha256: sha,
        byteSize: rawBytes.length,
      });

      try {
        const decoded = decodePngRgba(rawBytes);
        layerImages.set(srcLayer.layerId, {
          width: decoded.width,
          height: decoded.height,
          rgba: decoded.rgba,
        });
      } catch {
        // Preserve corrupted layer bytes un-decoded so validator can detect it faithfully.
      }

      newLayers.push({
        ...srcLayer,
        zOrder: patch?.zOrder ?? srcLayer.zOrder,
        visible: patch?.visible ?? srcLayer.visible,
        boneId: patch?.boneId ?? srcLayer.boneId,
        offsetX: patch?.offsetX ?? srcLayer.offsetX,
        offsetY: patch?.offsetY ?? srcLayer.offsetY,
        filePath: destRel,
        sha256: sha,
        previewDataUrl: srcLayer.previewDataUrl,
      });
    }

    const updatedKeyframes: SkeletalKeyframe[] = params.sourceClip.keyframes.map((k) => ({ ...k }));
    for (const patch of params.input.keyframeUpdates ?? []) {
      const matchIdx = updatedKeyframes.findIndex(
        (k) => k.boneId === patch.boneId && Math.abs(k.timeSec - patch.timeSec) < 0.005
      );
      if (matchIdx >= 0) {
        const cur = updatedKeyframes[matchIdx];
        updatedKeyframes[matchIdx] = {
          ...cur,
          rotationDeg: patch.rotationDeg,
          x: patch.x ?? cur.x,
          y: patch.y ?? cur.y,
          scaleX: patch.scaleX ?? cur.scaleX,
          scaleY: patch.scaleY ?? cur.scaleY,
          easing: patch.easing ?? cur.easing,
        };
      } else {
        updatedKeyframes.push({
          timeSec: Number(patch.timeSec.toFixed(3)),
          boneId: patch.boneId,
          rotationDeg: patch.rotationDeg,
          x: patch.x ?? 0,
          y: patch.y ?? 0,
          scaleX: patch.scaleX ?? 1,
          scaleY: patch.scaleY ?? 1,
          easing: patch.easing ?? 'linear',
        });
      }
    }
    updatedKeyframes.sort((a, b) => a.timeSec - b.timeSec || a.boneId.localeCompare(b.boneId));

    const newFps = params.input.fps ?? params.sourceClip.fps;
    const newLoop = params.input.loopEnabled ?? params.sourceClip.loopEnabled;
    const newDurationSec = Number(
      Math.max(params.sourceClip.durationSec, ...updatedKeyframes.map((k) => k.timeSec)).toFixed(3)
    );

    const newRig: Skeletal2DRigRecord = {
      ...params.sourceRig,
      id: `rig_${crypto.randomUUID().slice(0, 10)}`,
      assetVersionId: params.newAssetVersionId,
      rigVersion: params.newRigVersion,
      layers: newLayers,
      bones: params.sourceRig.bones.map((b) => ({ ...b })),
      joints: params.sourceRig.joints.map((j) => ({ ...j })),
      rigMetadata: { ...params.sourceRig.rigMetadata },
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const newClip: Skeletal2DClipRecord = {
      ...params.sourceClip,
      id: `sclip_${crypto.randomUUID().slice(0, 10)}`,
      assetVersionId: params.newAssetVersionId,
      rigId: newRig.id,
      fps: newFps,
      durationSec: newDurationSec,
      loopEnabled: newLoop,
      motionParams: {
        ...params.sourceClip.motionParams,
        fps: newFps,
        durationSec: newDurationSec,
        loopEnabled: newLoop,
      },
      keyframes: updatedKeyframes,
      revisionNote: params.input.revisionNote,
      createdBy: params.input.actorMemberId,
      createdAt: now,
    };

    const rendered = this.renderCompositePreviewFrames({
      allowedStorageRoot: params.allowedStorageRoot,
      processedDir: safeProcessedDir,
      rig: newRig,
      clip: newClip,
      frameCount: params.frameCount,
      layerImages,
    });

    const metaObj = {
      schemaVersion: '1.0.0',
      animationType: '2d_skeletal',
      assetId: newRig.assetId,
      assetVersionId: params.newAssetVersionId,
      sourceVersionId: params.input.sourceVersionId,
      rigId: newRig.id,
      clipId: newClip.id,
      rigVersion: newRig.rigVersion,
      targetUnityPackage: UNITY_2D_ANIMATION_PACKAGE,
      fps: newClip.fps,
      durationSec: newClip.durationSec,
      loopEnabled: newClip.loopEnabled,
      boneCount: newRig.bones.length,
      layerCount: newRig.layers.length,
      keyframeCount: newClip.keyframes.length,
      revisionNote: params.input.revisionNote,
      generatedAt: now,
    };
    const metaBuf = Buffer.from(JSON.stringify(metaObj, null, 2), 'utf8');
    const metaAbs = ensurePathInsideRoot(params.allowedStorageRoot, path.join(safeProcessedDir, 'metadata.json'));
    fs.writeFileSync(metaAbs, metaBuf);
    const metadataPath = toRelPosix(params.allowedStorageRoot, metaAbs);
    const metadataSha256 = sha256Buffer(metaBuf);

    const operations: AssetProcessingOperationRecord[] = [
      {
        id: `op_${crypto.randomUUID().slice(0, 10)}`,
        projectId: newRig.projectId,
        animationTaskId: newRig.animationTaskId,
        assetVersionId: params.newAssetVersionId,
        operationType: 'skeletal_2d_motion_revision',
        toolName: 'skeletal-2d-engine',
        toolVersion: SKELETAL_2D_ENGINE_VERSION,
        inputHashes,
        parameters: {
          sourceVersionId: params.input.sourceVersionId,
          keyframePatchCount: params.input.keyframeUpdates?.length ?? 0,
          layerPatchCount: params.input.layerUpdates?.length ?? 0,
          fps: newFps,
          loopEnabled: newLoop,
          revisionNote: params.input.revisionNote,
        },
        outputHashes: {
          ...outputHashes,
          preview_spritesheet: rendered.previewSpritesheetSha256,
          metadata: metadataSha256,
        },
        outputFiles: [
          ...newLayers.map((l) => l.filePath),
          rendered.previewSpritesheetPath,
          metadataPath,
        ],
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: params.input.actorMemberId,
        createdAt: now,
      },
    ];

    return {
      rig: newRig,
      clip: newClip,
      rawFiles,
      ...rendered,
      metadataPath,
      metadataSha256,
      operations,
    };
  }

  private static buildPresetKeyframes(
    preset: AnimationPresetName,
    durationSec: number,
    motionParams: SkeletalMotionParams
  ): SkeletalKeyframe[] {
    const t0 = 0;
    const t25 = Number((durationSec * 0.25).toFixed(3));
    const t50 = Number((durationSec * 0.5).toFixed(3));
    const t75 = Number((durationSec * 0.75).toFixed(3));
    const t100 = Number(durationSec.toFixed(3));
    const swing = motionParams.swingAmplitudeDeg;
    const bounce = motionParams.bounceAmplitudePx;

    const kf = (
      timeSec: number,
      boneId: string,
      rotationDeg: number,
      x = 0,
      y = 0
    ): SkeletalKeyframe => ({
      timeSec,
      boneId,
      x,
      y,
      rotationDeg,
      scaleX: 1,
      scaleY: 1,
      easing: 'ease_in_out',
    });

    if (preset === 'walk' || preset === 'run') {
      return [
        kf(t0, 'pelvis', 0, 0, 0),
        kf(t25, 'pelvis', 0, 0, -bounce),
        kf(t50, 'pelvis', 0, 0, 0),
        kf(t75, 'pelvis', 0, 0, -bounce),
        kf(t100, 'pelvis', 0, 0, 0),
        kf(t0, 'torso', 3),
        kf(t50, 'torso', -2),
        kf(t100, 'torso', 3),
        kf(t0, 'left_arm', swing),
        kf(t50, 'left_arm', -swing),
        kf(t100, 'left_arm', swing),
        kf(t0, 'right_arm', -swing),
        kf(t50, 'right_arm', swing),
        kf(t100, 'right_arm', -swing),
        kf(t0, 'left_leg', -swing * 0.75),
        kf(t50, 'left_leg', swing * 0.75),
        kf(t100, 'left_leg', -swing * 0.75),
        kf(t0, 'right_leg', swing * 0.75),
        kf(t50, 'right_leg', -swing * 0.75),
        kf(t100, 'right_leg', swing * 0.75),
      ];
    }

    if (preset === 'attack') {
      return [
        kf(t0, 'torso', -8),
        kf(t50, 'torso', 14),
        kf(t100, 'torso', -8),
        kf(t0, 'right_arm', -35),
        kf(t50, 'right_arm', swing),
        kf(t100, 'right_arm', -35),
        kf(t0, 'left_arm', 14),
        kf(t50, 'left_arm', -18),
        kf(t100, 'left_arm', 14),
      ];
    }

    if (preset === 'jump') {
      return [
        kf(t0, 'pelvis', 0, 0, 1),
        kf(t50, 'pelvis', 0, 0, -bounce),
        kf(t100, 'pelvis', 0, 0, 0),
        kf(t0, 'left_arm', 18),
        kf(t50, 'left_arm', -42),
        kf(t100, 'left_arm', 18),
        kf(t0, 'right_arm', -18),
        kf(t50, 'right_arm', 42),
        kf(t100, 'right_arm', -18),
      ];
    }

    return [
      kf(t0, 'pelvis', 0, 0, 0),
      kf(t50, 'pelvis', 0, 0, -bounce),
      kf(t100, 'pelvis', 0, 0, 0),
      kf(t0, 'torso', 0),
      kf(t50, 'torso', 3),
      kf(t100, 'torso', 0),
      kf(t0, 'head', 0),
      kf(t50, 'head', -4),
      kf(t100, 'head', 0),
      kf(t0, 'left_arm', 4),
      kf(t50, 'left_arm', 10),
      kf(t100, 'left_arm', 4),
      kf(t0, 'right_arm', -4),
      kf(t50, 'right_arm', -10),
      kf(t100, 'right_arm', -4),
    ];
  }

  private static renderCompositePreviewFrames(params: {
    allowedStorageRoot: string;
    processedDir: string;
    rig: Skeletal2DRigRecord;
    clip: Skeletal2DClipRecord;
    frameCount: number;
    layerImages: Map<string, LocalRgbaImage>;
  }): {
    previewFrames: AnimationFrameRecord[];
    previewSpritesheetPath: string;
    previewSpritesheetSha256: string;
    previewSpritesheetWidth: number;
    previewSpritesheetHeight: number;
    previewSpritesheetDataUrl: string;
  } {
    const framesDir = ensurePathInsideRoot(
      params.allowedStorageRoot,
      path.join(params.processedDir, 'preview_frames')
    );
    fs.mkdirSync(framesDir, { recursive: true });

    const w = params.rig.rigMetadata.canvasWidthPx;
    const h = params.rig.rigMetadata.canvasHeightPx;
    const sortedLayers = [...params.rig.layers].sort((a, b) => a.zOrder - b.zOrder);
    const totalFrames = Math.max(2, Math.min(24, params.frameCount));

    const previewFrames: AnimationFrameRecord[] = [];
    const rgbaFrames: Array<{ rgba: Uint8Array; width: number; height: number }> = [];
    const seenShaToIndex = new Map<string, number>();

    for (let i = 0; i < totalFrames; i += 1) {
      const t = totalFrames > 1 ? (i / (totalFrames - 1)) * params.clip.durationSec : 0;
      const worldTransforms = evaluateForwardKinematics(params.rig.bones, params.clip.keyframes, t);
      const canvas: LocalRgbaImage = { width: w, height: h, rgba: new Uint8Array(w * h * 4) };

      for (const layer of sortedLayers) {
        if (!layer.visible) continue;
        const img = params.layerImages.get(layer.layerId);
        const tf = worldTransforms.get(layer.boneId);
        if (!img || !tf) continue;
        compositeLayerIntoCanvas(
          canvas,
          img,
          tf.worldX,
          tf.worldY,
          tf.worldRotationDeg,
          tf.scaleX,
          tf.scaleY,
          layer.pivotX,
          layer.pivotY,
          layer.offsetX,
          layer.offsetY
        );
      }

      const buf = encodePngRgba(w, h, canvas.rgba);
      const fileName = `preview_${String(i).padStart(3, '0')}.png`;
      const frameAbs = ensurePathInsideRoot(params.allowedStorageRoot, path.join(framesDir, fileName));
      fs.writeFileSync(frameAbs, buf);
      rgbaFrames.push({ rgba: canvas.rgba, width: w, height: h });

      const sha = sha256Buffer(buf);
      const dupOf = seenShaToIndex.has(sha) ? seenShaToIndex.get(sha)! : null;
      if (!seenShaToIndex.has(sha)) seenShaToIndex.set(sha, i);

      previewFrames.push({
        index: i,
        fileName,
        relativePath: toRelPosix(params.allowedStorageRoot, frameAbs),
        sha256: sha,
        widthPx: w,
        heightPx: h,
        hasAlpha: true,
        isDuplicateOf: dupOf,
        isCorrupted: false,
        previewDataUrl: pngBufferToDataUrl(buf),
      });
    }

    const packed = packSpritesheetRgba(rgbaFrames, w, h);
    const sheetBuf = encodePngRgba(packed.width, packed.height, packed.rgba);
    const sheetAbs = ensurePathInsideRoot(
      params.allowedStorageRoot,
      path.join(params.processedDir, `${params.rig.assetId}_skeletal_preview_sheet.png`)
    );
    fs.writeFileSync(sheetAbs, sheetBuf);

    return {
      previewFrames,
      previewSpritesheetPath: toRelPosix(params.allowedStorageRoot, sheetAbs),
      previewSpritesheetSha256: sha256Buffer(sheetBuf),
      previewSpritesheetWidth: packed.width,
      previewSpritesheetHeight: packed.height,
      previewSpritesheetDataUrl: pngBufferToDataUrl(sheetBuf),
    };
  }
}
