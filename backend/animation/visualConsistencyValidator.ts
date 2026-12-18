import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const uuidv4 = (): string => crypto.randomUUID();
import type {
  AnimationAssetVersionRecord,
  AnimationTaskRecord,
  ArtBibleVersionRecord,
  ArtDirectionProfileRecord,
  Character3DMotionClipRecord,
  Character3DSkeletonRecord,
  CharacterProfileRecord,
  ReferenceAssetRecord,
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  VisualConsistencyCheckStatus,
  VisualConsistencyResultRecord,
  VisualConsistencyRunRecord,
} from '../../shared/types';
import {
  colorDistanceRgb,
  computeFrameMetrics,
  computeSilhouetteIoU,
  decodeDataUrlToBuffer,
  decodePngRgba,
  extractHexColors,
  sha256Buffer,
  type FramePixelMetrics,
  type RgbColor,
} from './pngCodec';
import { ensurePathInsideRoot } from './assetProcessingPipeline';
import { analyzeSkeletalRigTopology, UNITY_2D_ANIMATION_PACKAGE } from './skeletal2dEngine';
import {
  analyzeCharacter3DTopologyAndRetargeting,
  UNITY_REQUIRED_HUMANOID_BONES,
} from './character3dEngine';

export const VISUAL_VALIDATOR_VERSION = '1.2.0-phase6';

export interface ValidateAnimationAssetInput {
  projectId: string;
  projectRootPath: string;
  allowedStorageRoot: string;
  task: AnimationTaskRecord;
  version: AnimationAssetVersionRecord;
  artBibleVersion: ArtBibleVersionRecord;
  profile: ArtDirectionProfileRecord;
  character: CharacterProfileRecord | null;
  references: ReferenceAssetRecord[];
  referencePngOverridePath?: string | null;
  skeletalRig?: Skeletal2DRigRecord | null;
  skeletalClip?: Skeletal2DClipRecord | null;
  character3dSkeleton?: Character3DSkeletonRecord | null;
  character3dClip?: Character3DMotionClipRecord | null;
  executedBy: string;
}

export class VisualConsistencyValidator {
  public validate(input: ValidateAnimationAssetInput): VisualConsistencyRunRecord {
    const runId = `vrun_${uuidv4().slice(0, 12)}`;
    const now = new Date().toISOString();
    const results: VisualConsistencyResultRecord[] = [];

    const addResult = (
      criterionId: string,
      category: 'technical' | 'visual' | 'animation',
      expectedRuleOrRef: string,
      actualMeasurement: string,
      status: VisualConsistencyCheckStatus,
      severity: 'critical' | 'major' | 'minor' | 'info',
      confidence: number | null,
      supportingEvidence: string
    ): void => {
      results.push({
        id: `vres_${uuidv4().slice(0, 12)}`,
        runId,
        criterionId,
        category,
        expectedRuleOrRef,
        actualMeasurement,
        status,
        severity,
        confidence,
        supportingEvidence,
        validatorVersion: VISUAL_VALIDATOR_VERSION,
        createdAt: now,
      });
    };

    // Decode actual PNG frame files from disk
    const frameMetrics: Array<{ index: number; metrics: FramePixelMetrics }> = [];
    const corruptedIndices: number[] = [];
    const dimensionMismatches: string[] = [];

    for (const frame of input.version.frames) {
      if (frame.isCorrupted) {
        corruptedIndices.push(frame.index);
        continue;
      }
      try {
        const fullPath = ensurePathInsideRoot(
          input.allowedStorageRoot,
          path.resolve(input.allowedStorageRoot, frame.relativePath)
        );
        if (!fs.existsSync(fullPath)) {
          corruptedIndices.push(frame.index);
          continue;
        }
        const buf = fs.readFileSync(fullPath);
        const decoded = decodePngRgba(buf);
        if (decoded.width !== input.task.widthPx || decoded.height !== input.task.heightPx) {
          dimensionMismatches.push(
            `frame ${frame.index}: ${decoded.width}x${decoded.height} != ${input.task.widthPx}x${input.task.heightPx}`
          );
        }
        frameMetrics.push({
          index: frame.index,
          metrics: computeFrameMetrics(decoded.rgba, decoded.width, decoded.height),
        });
      } catch {
        corruptedIndices.push(frame.index);
      }
    }

    const is3DCharacter = input.task.animationType === '3d_character';
    const note3DPreviewOnly =
      '3D Character Animation validates authoritative 3D skeleton topology, Humanoid/Generic bone mapping, retargeting compatibility, and root motion via char3d_* checks; orthographic turntable preview PNGs are non-authoritative.';

    // 1. TECHNICAL CHECKS
    addResult(
      'tech_file_integrity',
      'technical',
      is3DCharacter
        ? 'All generated 3D turntable preview PNG frames must exist on disk and decode cleanly without corruption.'
        : 'All processed PNG frames must exist on disk and decode cleanly without corruption.',
      `${frameMetrics.length}/${input.version.frames.length} valid PNG frames; ${corruptedIndices.length} corrupted/missing.`,
      corruptedIndices.length === 0 && frameMetrics.length > 0 ? 'PASS' : 'FAIL',
      'critical',
      1.0,
      corruptedIndices.length === 0
        ? 'Every PNG passed signature, CRC32, IHDR, and IDAT decompression validation.'
        : `Corrupted or missing frame indices: [${corruptedIndices.join(', ')}].`
    );

    if (is3DCharacter) {
      addResult(
        'tech_resolution',
        'technical',
        '2D sprite resolution check (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation; turntable preview resolution is non-authoritative.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'tech_alpha_transparency',
        'technical',
        '2D sprite alpha transparency check (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'tech_frame_count',
        'technical',
        '2D raster frame-count check (not applicable to continuous 3D keyframe clips).',
        `3D motion clip evaluated by duration/FPS/keyframes; ${frameMetrics.length} orthographic turntable preview frames stored.`,
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'tech_spritesheet_integrity',
        'technical',
        '2D packed spritesheet check (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation; Unity export uses .anim YAML + Skeleton3D/Avatar JSON.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
    } else {
      addResult(
        'tech_resolution',
        'technical',
        `Target frame resolution ${input.task.widthPx}x${input.task.heightPx}px from task contract and profile.`,
        dimensionMismatches.length === 0 && frameMetrics.length > 0
          ? `All ${frameMetrics.length} decoded frames match ${input.task.widthPx}x${input.task.heightPx}px.`
          : dimensionMismatches.join('; ') || 'No valid frames available to inspect dimensions.',
        dimensionMismatches.length === 0 && frameMetrics.length > 0 ? 'PASS' : 'FAIL',
        'critical',
        1.0,
        `Checked against AnimationTask (${input.task.widthPx}x${input.task.heightPx}) and Profile "${input.profile.name}".`
      );

      const requiresTransparency =
        input.profile.technicalRequirements.transparentBackground !== false &&
        input.profile.technicalRequirements.alphaRequired !== false;
      if (!requiresTransparency) {
        addResult(
          'tech_alpha_transparency',
          'technical',
          'Transparency not required by active Production Profile.',
          'Skipped (profile does not require alpha transparency).',
          'NOT_APPLICABLE',
          'info',
          null,
          `Profile ${input.profile.name} v${input.profile.version} does not require transparent background.`
        );
      } else if (frameMetrics.length === 0) {
        addResult(
          'tech_alpha_transparency',
          'technical',
          'Transparent RGBA background required for 2D sprite frames.',
          'Unable to inspect alpha channel because zero valid PNG frames decoded.',
          'FAIL',
          'critical',
          1.0,
          'No decoded PNG frames available.'
        );
      } else {
        const avgBorderTrans =
          frameMetrics.reduce((acc, item) => acc + item.metrics.borderTransparentRatio, 0) / frameMetrics.length;
        const transparentOk = avgBorderTrans >= 0.25;
        addResult(
          'tech_alpha_transparency',
          'technical',
          'Transparent RGBA background required (border transparency ratio >= 25%).',
          `Measured average border transparency: ${(avgBorderTrans * 100).toFixed(1)}%.`,
          transparentOk ? 'PASS' : 'FAIL',
          'critical',
          0.98,
          transparentOk
            ? `Sprite borders are cleanly transparent across ${frameMetrics.length} frames.`
            : `Opaque background detected on sprite borders (${(avgBorderTrans * 100).toFixed(1)}% transparent).`
        );
      }

      addResult(
        'tech_frame_count',
        'technical',
        `Expected ${input.task.frameCount} frame(s) per Animation Task.`,
        `Found ${frameMetrics.length} valid frame(s) out of ${input.version.frames.length} total.`,
        frameMetrics.length === input.task.frameCount ? 'PASS' : 'FAIL',
        frameMetrics.length === 0 ? 'critical' : 'major',
        1.0,
        `Task frameCount=${input.task.frameCount}, processed valid frames=${frameMetrics.length}.`
      );

      let spritesheetValid = false;
      let spritesheetDetail = 'Spritesheet file missing.';
      if (input.version.spritesheetPath) {
        try {
          const sheetFull = ensurePathInsideRoot(
            input.allowedStorageRoot,
            path.resolve(input.allowedStorageRoot, input.version.spritesheetPath)
          );
          if (fs.existsSync(sheetFull)) {
            const sheetBuf = fs.readFileSync(sheetFull);
            const actualHash = sha256Buffer(sheetBuf);
            const decodedSheet = decodePngRgba(sheetBuf);
            const expectedW = input.task.widthPx * frameMetrics.length;
            spritesheetValid =
              actualHash === input.version.spritesheetSha256 &&
              decodedSheet.width === expectedW &&
              decodedSheet.height === input.task.heightPx &&
              frameMetrics.length > 0;
            spritesheetDetail = `Spritesheet ${decodedSheet.width}x${decodedSheet.height}px (expected ${expectedW}x${input.task.heightPx}px), SHA-256 ${actualHash === input.version.spritesheetSha256 ? 'matches' : 'MISMATCH'}.`;
          }
        } catch (err) {
          spritesheetDetail = `Failed to decode spritesheet PNG: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      addResult(
        'tech_spritesheet_integrity',
        'technical',
        'Packed Sprite Sheet PNG must exist, decode cleanly, and match recorded SHA-256 and expected cell dimensions.',
        spritesheetDetail,
        spritesheetValid ? 'PASS' : 'FAIL',
        'critical',
        1.0,
        `Spritesheet path: ${input.version.spritesheetPath ?? 'none'}`
      );
    }

    const metadataValid =
      Boolean(input.version.metadataPath) &&
      input.version.fps > 0 &&
      fs.existsSync(
        ensurePathInsideRoot(
          input.allowedStorageRoot,
          path.resolve(input.allowedStorageRoot, input.version.metadataPath ?? '')
        )
      );
    addResult(
      'tech_fps_metadata',
      'technical',
      `Valid animation metadata JSON with FPS > 0 (configured ${input.version.fps} FPS).`,
      metadataValid ? `Metadata JSON verified at ${input.version.fps} FPS.` : 'Metadata JSON missing or invalid FPS.',
      metadataValid ? 'PASS' : 'FAIL',
      'minor',
      1.0,
      `Metadata path: ${input.version.metadataPath ?? 'none'}`
    );

    const namingValid = /^[a-zA-Z0-9_-]{2,80}$/.test(input.version.assetId);
    addResult(
      'tech_naming_convention',
      'technical',
      `Asset identifier must follow safe project naming convention (${input.artBibleVersion.sections.technicalStandards.namingConventions || 'alphanumeric/underscore/dash'}).`,
      `assetId="${input.version.assetId}"`,
      namingValid ? 'PASS' : 'WARNING',
      'minor',
      1.0,
      'Verified against safe Unity-compatible identifier pattern.'
    );

    // 2. VISUAL CONSISTENCY CHECKS (Measured pixel analysis + honest UNVERIFIED for subjective criteria)
    if (is3DCharacter) {
      addResult(
        'visual_color_palette',
        'visual',
        '2D raster pixel palette check (not applicable to untextured 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation (structured 3D bone curves carry no raster surface textures).',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'visual_silhouette_proportions',
        'visual',
        '2D sprite silhouette IoU check (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation; skeleton proportions and bone hierarchy are checked via char3d_skeleton_topology_acyclic.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
    } else {
      const paletteStrings: string[] = [
        ...input.artBibleVersion.sections.colorAndLighting.primaryPalette,
        ...input.artBibleVersion.sections.colorAndLighting.secondaryPalette,
        ...input.artBibleVersion.sections.colorAndLighting.accentColors,
        ...(input.character?.colorPalette ?? []),
      ];
      const targetPalette: RgbColor[] = extractHexColors(paletteStrings);
      const hasMandatoryColorRule = input.artBibleVersion.rules.some(
        (r) => r.classification === 'mandatory' && /palette|color/i.test(`${r.key} ${r.statement}`)
      );

      if (targetPalette.length === 0) {
        addResult(
          'visual_color_palette',
          'visual',
          'Art Bible color palette hex definitions.',
          'No structured hex colors defined in Art Bible or Character Profile; automated palette check cannot run.',
          'UNVERIFIED',
          'info',
          null,
          'Add hex colors (e.g., #2E7AC4) to Art Bible Color & Lighting to enable automated palette verification.'
        );
      } else if (frameMetrics.length === 0) {
        addResult(
          'visual_color_palette',
          'visual',
          `Opaque sprite pixels should align with Art Bible v${input.artBibleVersion.versionNumber} palette (${paletteStrings.join(', ')}).`,
          'Cannot measure palette deviation: zero valid frames decoded.',
          'FAIL',
          'critical',
          1.0,
          'No valid frames available for color sampling.'
        );
      } else {
        const distances: number[] = [];
        for (const fm of frameMetrics) {
          for (const px of fm.metrics.sampledOpaqueColors) {
            let best = Infinity;
            for (const target of targetPalette) {
              const d = colorDistanceRgb(px, target);
              if (d < best) best = d;
            }
            distances.push(best);
          }
        }
        distances.sort((a, b) => a - b);
        const meanDist =
          distances.length > 0 ? distances.reduce((a, b) => a + b, 0) / distances.length : 0;
        const p90Dist = distances.length > 0 ? distances[Math.floor(distances.length * 0.9)] : 0;

        let status: VisualConsistencyCheckStatus = 'PASS';
        if (distances.length === 0 || meanDist > 68 || p90Dist > 110) {
          status = 'FAIL';
        } else if (meanDist > 42 || p90Dist > 75) {
          status = 'WARNING';
        }
        addResult(
          'visual_color_palette',
          'visual',
          `Art Bible v${input.artBibleVersion.versionNumber} palette (${targetPalette.length} hex swatches; mean RGB delta <= 42 PASS, > 68 FAIL).`,
          `Sampled ${distances.length} opaque pixels: mean RGB delta = ${meanDist.toFixed(1)}, p90 RGB delta = ${p90Dist.toFixed(1)}.`,
          status,
          hasMandatoryColorRule ? 'critical' : 'major',
          0.9,
          `Compared opaque pixels against approved Art Bible + Character hex swatches (${paletteStrings.slice(0, 6).join(', ')}).`
        );
      }

      // Silhouette & Proportions check against approved Character Identity Reference PNG (or Art Bible baseline)
      const refMetrics = this.loadReferencePngMetrics(input);
      const validBboxes = frameMetrics
        .map((f) => f.metrics)
        .filter((m) => m.bbox !== null);

      if (validBboxes.length === 0) {
        addResult(
          'visual_silhouette_proportions',
          'visual',
          'Character silhouette proportions compared against approved reference.',
          'No opaque character pixels detected in any frame.',
          'FAIL',
          'major',
          1.0,
          'Bounding box was empty across all frames.'
        );
      } else if (refMetrics && refMetrics.metrics.bbox) {
        const refAspect = refMetrics.metrics.bbox.width / Math.max(1, refMetrics.metrics.bbox.height);
        const avgAspect =
          validBboxes.reduce((acc, m) => acc + m.bbox!.width / Math.max(1, m.bbox!.height), 0) /
          validBboxes.length;
        const aspectDeviationPct = Math.abs(avgAspect - refAspect) / Math.max(0.01, refAspect);
        const avgIoU =
          validBboxes.reduce(
            (acc, m) => acc + computeSilhouetteIoU(m.silhouette32x32, refMetrics.metrics.silhouette32x32),
            0
          ) / validBboxes.length;

        let status: VisualConsistencyCheckStatus = 'PASS';
        if (avgIoU < 0.45 || aspectDeviationPct > 0.35) {
          status = 'FAIL';
        } else if (avgIoU < 0.65 || aspectDeviationPct > 0.2) {
          status = 'WARNING';
        }

        addResult(
          'visual_silhouette_proportions',
          'visual',
          `Match approved Reference "${refMetrics.label}" silhouette (aspect ${refAspect.toFixed(2)}, IoU >= 0.65 PASS, < 0.45 FAIL).`,
          `Measured avg aspect=${avgAspect.toFixed(2)} (${(aspectDeviationPct * 100).toFixed(1)}% delta), normalized 32x32 silhouette IoU=${avgIoU.toFixed(3)}.`,
          status,
          'major',
          0.82,
          `Pixel-level silhouette comparison against ${refMetrics.sourceDescription}.`
        );
      } else {
        // Fallback measurable proportion check using Art Bible upright aspect ratio expectations when no PNG reference is stored
        const avgAspect =
          validBboxes.reduce((acc, m) => acc + m.bbox!.width / Math.max(1, m.bbox!.height), 0) /
          validBboxes.length;
        const isExtremeFlatOrNeedle = avgAspect > 1.8 || avgAspect < 0.15;
        addResult(
          'visual_silhouette_proportions',
          'visual',
          `Character bounding-box aspect ratio within upright humanoid range (0.25..1.40) per Art Bible v${input.artBibleVersion.versionNumber}.`,
          `Measured avg bounding-box aspect ratio = ${avgAspect.toFixed(2)} (no approved PNG reference file on disk for pixel IoU).`,
          isExtremeFlatOrNeedle ? 'FAIL' : 'WARNING',
          'major',
          0.55,
          isExtremeFlatOrNeedle
            ? `Bounding-box aspect ratio ${avgAspect.toFixed(2)} sharply violates expected upright character proportions.`
            : 'Upload an approved PNG Character Identity Reference to enable full silhouette IoU comparison.'
        );
      }
    }

    // Honest UNVERIFIED subjective artistic checks — NEVER fake automated PASS for artistic nuance
    addResult(
      'visual_lighting_mood_subjective',
      'visual',
      `Art Bible lighting & mood conventions: "${input.artBibleVersion.sections.colorAndLighting.lightingRules || 'Project lighting direction'}".`,
      'Cannot be reliably automated from raw pixel heuristics; requires human artistic review.',
      'UNVERIFIED',
      'info',
      null,
      'Subjective artistic mood and lighting aesthetics require explicit human review in the Review & Timeline tab.'
    );

    addResult(
      'visual_artistic_style_nuance',
      'visual',
      `Art Bible rendering & style identity: "${input.artBibleVersion.sections.globalArtDirection.artStyle || 'Project art style'}".`,
      'Cannot be reliably automated without false confidence; requires human artistic review.',
      'UNVERIFIED',
      'info',
      null,
      'Per Deterministic Governance Section 15.4, automated confidence scores are never treated as objective proof of artistic correctness.'
    );

    // 3. ANIMATION CONSISTENCY CHECKS
    if (is3DCharacter) {
      addResult(
        'anim_frame_alignment_ground',
        'animation',
        '2D raster bottom-anchor alignment (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation; root motion grounding is checked via char3d_root_motion_consistency.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'anim_scale_consistency',
        'animation',
        '2D raster silhouette height consistency (not applicable to 3D skeleton/motion assets).',
        'Skipped for 3D Character Animation.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'anim_corrupted_or_missing_frames',
        'animation',
        '2D sprite frame deduplication check (not applicable to 3D keyframe motion curves).',
        'Skipped for 3D Character Animation; turntable preview PNG integrity is checked in tech_file_integrity.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
      addResult(
        'anim_loop_continuity',
        'animation',
        '2D sprite silhouette loop continuity (not applicable to 3D keyframe motion curves).',
        'Skipped for 3D Character Animation.',
        'NOT_APPLICABLE',
        'info',
        null,
        note3DPreviewOnly
      );
    } else {
      const validBboxes = frameMetrics
        .map((f) => f.metrics)
        .filter((m) => m.bbox !== null);

      if (validBboxes.length < 2) {
        addResult(
          'anim_frame_alignment_ground',
          'animation',
          'Ground contact / bottom-anchor consistency across animation frames.',
          validBboxes.length === 1 ? 'Single-frame asset (multi-frame alignment not applicable).' : 'Zero valid frames.',
          validBboxes.length === 1 ? 'NOT_APPLICABLE' : 'FAIL',
          validBboxes.length === 1 ? 'info' : 'major',
          validBboxes.length === 1 ? null : 1.0,
          'Requires >= 2 valid frames to compare cross-frame alignment.'
        );
        addResult(
          'anim_scale_consistency',
          'animation',
          'Character scale consistency across animation frames.',
          validBboxes.length === 1 ? 'Single-frame asset.' : 'Zero valid frames.',
          validBboxes.length === 1 ? 'NOT_APPLICABLE' : 'FAIL',
          validBboxes.length === 1 ? 'info' : 'major',
          validBboxes.length === 1 ? null : 1.0,
          'Requires >= 2 valid frames to measure scale variance.'
        );
      } else {
        const bottomAnchors = validBboxes.map((m) => m.bottomAnchorY!);
        const minAnchor = Math.min(...bottomAnchors);
        const maxAnchor = Math.max(...bottomAnchors);
        const anchorDriftPx = maxAnchor - minAnchor;
        const anchorDriftPct = anchorDriftPx / Math.max(1, input.task.heightPx);
        const failDriftThreshold = Math.max(4, Math.round(input.task.heightPx * 0.08));
        const warnDriftThreshold = Math.max(2, Math.round(input.task.heightPx * 0.04));

        let alignStatus: VisualConsistencyCheckStatus = 'PASS';
        if (anchorDriftPx > failDriftThreshold) alignStatus = 'FAIL';
        else if (anchorDriftPx > warnDriftThreshold) alignStatus = 'WARNING';

        addResult(
          'anim_frame_alignment_ground',
          'animation',
          `Bottom-anchor Y drift across frames <= ${warnDriftThreshold}px PASS, > ${failDriftThreshold}px FAIL.`,
          `Measured bottom-anchor Y range [${minAnchor}..${maxAnchor}] (max drift = ${anchorDriftPx}px / ${(anchorDriftPct * 100).toFixed(1)}% of frame height).`,
          alignStatus,
          'major',
          0.95,
          `Measured bottommost opaque pixel across ${validBboxes.length} decoded frames.`
        );

        const heights = validBboxes.map((m) => m.bbox!.height);
        const minH = Math.min(...heights);
        const maxH = Math.max(...heights);
        const avgH = heights.reduce((a, b) => a + b, 0) / heights.length;
        const scaleVariancePct = (maxH - minH) / Math.max(1, avgH);

        let scaleStatus: VisualConsistencyCheckStatus = 'PASS';
        if (scaleVariancePct > 0.22) scaleStatus = 'FAIL';
        else if (scaleVariancePct > 0.12) scaleStatus = 'WARNING';

        addResult(
          'anim_scale_consistency',
          'animation',
          'Character bounding-box height variance across frames <= 12% PASS, > 22% FAIL.',
          `Measured character heights [${minH}..${maxH}px] (avg ${avgH.toFixed(1)}px, variance ${(scaleVariancePct * 100).toFixed(1)}%).`,
          scaleStatus,
          'major',
          0.95,
          `Compared opaque silhouette height across ${validBboxes.length} frames.`
        );
      }

      const duplicateCount = input.version.frames.filter((f) => f.isDuplicateOf !== null).length;
      addResult(
        'anim_corrupted_or_missing_frames',
        'animation',
        'Zero corrupted frames and no excessive accidental duplicate frames.',
        `Corrupted: ${corruptedIndices.length}; identical duplicate frames: ${duplicateCount}/${input.version.frames.length}.`,
        corruptedIndices.length > 0
          ? 'FAIL'
          : duplicateCount > Math.floor(input.version.frames.length / 2) && input.version.frames.length > 2
            ? 'WARNING'
            : 'PASS',
        corruptedIndices.length > 0 ? 'critical' : 'minor',
        1.0,
        'Computed via PNG decode check and exact frame SHA-256 comparison.'
      );

      if (!input.version.loopEnabled || validBboxes.length < 2) {
        addResult(
          'anim_loop_continuity',
          'animation',
          'Loop continuity between first and last frame (only applicable for looping animations).',
          input.version.loopEnabled ? 'Insufficient frames to check loop continuity.' : 'Loop disabled on animation.',
          'NOT_APPLICABLE',
          'info',
          null,
          `loopEnabled=${String(input.version.loopEnabled)}`
        );
      } else {
        const first = validBboxes[0];
        const last = validBboxes[validBboxes.length - 1];
        const loopIoU = computeSilhouetteIoU(first.silhouette32x32, last.silhouette32x32);
        const anchorDelta = Math.abs((first.bottomAnchorY ?? 0) - (last.bottomAnchorY ?? 0));
        const loopStatus: VisualConsistencyCheckStatus =
          anchorDelta > Math.max(4, input.task.heightPx * 0.08) || loopIoU < 0.35
            ? 'WARNING'
            : 'PASS';
        addResult(
          'anim_loop_continuity',
          'animation',
          'Looping animations should maintain smooth transition between last frame and frame 0.',
          `First-vs-last silhouette IoU=${loopIoU.toFixed(3)}, anchor delta=${anchorDelta}px.`,
          loopStatus,
          'minor',
          0.78,
          'Measured silhouette overlap and ground anchor delta between frame 0 and final frame.'
        );
      }
    }

    // 4. 2D SKELETAL RIG, LAYER & KEYFRAME VALIDATION (Module B — Phase 5)
    if (input.task.animationType === '2d_skeletal') {
      const rig = input.skeletalRig ?? null;
      const clip = input.skeletalClip ?? null;

      if (!rig || !clip) {
        addResult(
          'skel_structured_data_present',
          'technical',
          '2D Skeletal assets must include structured rig (bones/joints/layers) and keyframe clip records separated from raster preview images.',
          `Missing structured skeletal data: rig=${rig ? rig.id : 'missing'}, clip=${clip ? clip.id : 'missing'}.`,
          'FAIL',
          'critical',
          1.0,
          'A generated raster image or preview spritesheet is never valid structured skeletal animation data.'
        );
      } else {
        addResult(
          'skel_structured_data_present',
          'technical',
          '2D Skeletal assets must include structured rig (bones/joints/layers) and keyframe clip records separated from raster preview images.',
          `Structured rig ${rig.id} (${rig.bones.length} bones, ${rig.layers.length} layers, ${rig.joints.length} joints) and clip ${clip.id} (${clip.keyframes.length} keyframes) verified.`,
          'PASS',
          'info',
          1.0,
          `Classification=${rig.dataClassification}; visualAssetSource=${rig.visualAssetSource}.`
        );

        const topology = analyzeSkeletalRigTopology(rig, clip);
        const topologyProblems: string[] = [];
        if (topology.hasCycle) {
          topologyProblems.push(`cyclic bone hierarchy [${topology.cycleBoneIds.join(', ')}]`);
        }
        if (topology.missingParentRefs.length > 0) {
          topologyProblems.push(
            `missing parent bone(s): ${topology.missingParentRefs
              .map((m) => `${m.boneId}->${m.missingParentId}`)
              .join(', ')}`
          );
        }
        if (topology.invalidBoneLengths.length > 0) {
          topologyProblems.push(`invalid non-positive bone lengths [${topology.invalidBoneLengths.join(', ')}]`);
        }
        if (topology.invalidJointBounds.length > 0) {
          topologyProblems.push(
            `inverted joint bounds [${topology.invalidJointBounds.map((j) => j.jointId).join(', ')}]`
          );
        }

        addResult(
          'skel_rig_topology_acyclic',
          'technical',
          'Bone hierarchy must be acyclic, all parent bone references must exist, bone lengths > 0, and joint minAngleDeg <= maxAngleDeg.',
          topologyProblems.length === 0
            ? `Verified acyclic hierarchy of ${rig.bones.length} bone(s) and ${rig.joints.length} valid joint constraint(s).`
            : `Topology defects: ${topologyProblems.join('; ')}.`,
          topologyProblems.length === 0 ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          `Rig ${rig.id} v${rig.rigVersion} (${rig.rigMetadata.rigType}).`
        );

        // Verify every character layer PNG exists on disk, matches SHA-256, decodes cleanly, and binds to a valid bone
        const layerIssues: string[] = [];
        for (const orphan of topology.orphanLayerBindings) {
          layerIssues.push(`layer "${orphan.layerId}" binds missing bone "${orphan.missingBoneId}"`);
        }
        let decodedLayerCount = 0;
        for (const layer of rig.layers) {
          try {
            const absLayerPath = ensurePathInsideRoot(
              input.allowedStorageRoot,
              path.resolve(input.allowedStorageRoot, layer.filePath)
            );
            if (!fs.existsSync(absLayerPath)) {
              layerIssues.push(`layer "${layer.name}" PNG missing on disk (${layer.filePath})`);
              continue;
            }
            const buf = fs.readFileSync(absLayerPath);
            const actualSha = sha256Buffer(buf);
            if (actualSha !== layer.sha256) {
              layerIssues.push(`layer "${layer.name}" SHA-256 mismatch on disk`);
              continue;
            }
            const decoded = decodePngRgba(buf);
            if (decoded.width <= 0 || decoded.height <= 0) {
              layerIssues.push(`layer "${layer.name}" decoded invalid dimensions`);
              continue;
            }
            decodedLayerCount += 1;
          } catch (err) {
            layerIssues.push(
              `layer "${layer.name}" PNG corrupted: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }

        addResult(
          'skel_layer_bindings_and_png',
          'technical',
          'Every character layer must bind to an existing bone, exist on disk inside allowed storage, match SHA-256, and decode as valid RGBA PNG.',
          layerIssues.length === 0 && rig.layers.length > 0
            ? `All ${decodedLayerCount}/${rig.layers.length} layered RGBA PNG sprites decoded with matching SHA-256 hashes and valid bone bindings.`
            : `Layer defects: ${layerIssues.join('; ') || 'No layers defined'}.`,
          layerIssues.length === 0 && rig.layers.length > 0 ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          `Checked ${rig.layers.length} character part layer(s) under allowedStorageRoot.`
        );

        const kfHasCriticalRefError = topology.invalidKeyframeBoneRefs.length > 0;
        const kfHasJointWarnings = topology.jointLimitViolations.length > 0;
        addResult(
          'skel_keyframe_bone_integrity',
          'animation',
          'All animation keyframes must reference valid rig bones and respect configured joint rotation limits.',
          kfHasCriticalRefError
            ? `Invalid keyframe bone reference(s): ${topology.invalidKeyframeBoneRefs
                .map((k) => `t=${k.timeSec}s->${k.missingBoneId}`)
                .join(', ')}.`
            : kfHasJointWarnings
              ? `${clip.keyframes.length} keyframe(s) reference valid bones, but ${topology.jointLimitViolations.length} exceed joint rotation limits.`
              : `All ${clip.keyframes.length} keyframe(s) reference valid bones and stay within configured joint limits.`,
          kfHasCriticalRefError ? 'FAIL' : kfHasJointWarnings ? 'WARNING' : 'PASS',
          kfHasCriticalRefError ? 'critical' : 'minor',
          1.0,
          `Clip "${clip.clipName}" (${clip.fps} FPS, ${clip.durationSec}s, loop=${String(clip.loopEnabled)}).`
        );

        const unityMetaOk =
          rig.targetUnityPackage === UNITY_2D_ANIMATION_PACKAGE &&
          rig.dataClassification === 'structured_skeletal_rig' &&
          rig.rigMetadata.thirdPartyPackageClaim === 'none_verified_unity_2d_animation_only';
        addResult(
          'skel_unity_package_metadata',
          'technical',
          `Structured skeletal rig must explicitly target verified Unity package "${UNITY_2D_ANIMATION_PACKAGE}" without fabricating third-party Spine/Live2D claims.`,
          unityMetaOk
            ? `Verified targetUnityPackage="${rig.targetUnityPackage}", dataClassification="${rig.dataClassification}".`
            : `Unexpected skeletal package metadata: target="${rig.targetUnityPackage}", class="${rig.dataClassification}".`,
          unityMetaOk ? 'PASS' : 'FAIL',
          'major',
          1.0,
          rig.rigMetadata.verifiedCompatibilityNote
        );

        addResult(
          'skel_motion_naturalness_subjective',
          'animation',
          'Skeletal motion naturalness, weight, anticipation, and follow-through per Art Bible Animation Direction.',
          'Subjective skeletal motion quality cannot be reliably automated; requires human review in the 2D Skeletal Canvas Player.',
          'UNVERIFIED',
          'info',
          null,
          'Inspect bone arcs and pose timing visually before granting human asset approval.'
        );
      }
    }

    // 5. 3D CHARACTER ANIMATION VALIDATION (Module C — Phase 6)
    if (is3DCharacter) {
      const skeleton = input.character3dSkeleton ?? null;
      const clip3d = input.character3dClip ?? null;

      if (!skeleton || !clip3d) {
        addResult(
          'char3d_structured_data_present',
          'technical',
          '3D Character Animation assets must include structured 3D skeleton (bones, rig type, Humanoid/Generic bone map) and 3D motion clip keyframe records.',
          `Missing structured 3D data: skeleton=${skeleton ? skeleton.id : 'missing'}, clip=${clip3d ? clip3d.id : 'missing'}.`,
          'FAIL',
          'critical',
          1.0,
          'A turntable preview PNG or 2D image never constitutes valid 3D character animation data.'
        );
      } else {
        addResult(
          'char3d_structured_data_present',
          'technical',
          '3D Character Animation assets must include structured 3D skeleton (bones, rig type, Humanoid/Generic bone map) and 3D motion clip keyframe records.',
          `Structured 3D skeleton ${skeleton.id} (${skeleton.rigType}, ${skeleton.bones.length} bones) and clip ${clip3d.id} (${clip3d.keyframes.length} keyframes, ${clip3d.durationSec}s @ ${clip3d.fps} FPS) verified.`,
          'PASS',
          'info',
          1.0,
          `motionSource=${skeleton.motionSource}; exportFormat=${skeleton.exportFormat}.`
        );

        const analysis = analyzeCharacter3DTopologyAndRetargeting(skeleton, clip3d);
        const topoIssues: string[] = [];
        if (analysis.hasCycle) {
          topoIssues.push(`cyclic 3D bone hierarchy [${analysis.cycleBoneIds.join(', ')}]`);
        }
        if (analysis.missingParentRefs.length > 0) {
          topoIssues.push(
            `missing parent bone(s): ${analysis.missingParentRefs
              .map((m) => `${m.boneId}->${m.missingParentId}`)
              .join(', ')}`
          );
        }
        if (analysis.rootBoneIds.length !== 1) {
          topoIssues.push(
            `expected exactly 1 root bone, found ${analysis.rootBoneIds.length} [${analysis.rootBoneIds.join(', ')}]`
          );
        }
        if (analysis.invalidBoneLengths.length > 0) {
          topoIssues.push(`invalid non-positive bone lengths [${analysis.invalidBoneLengths.join(', ')}]`);
        }

        addResult(
          'char3d_skeleton_topology_acyclic',
          'technical',
          '3D bone hierarchy must be acyclic, have exactly 1 root bone, resolve all parentBoneId links, and have positive bone lengths.',
          topoIssues.length === 0
            ? `Verified acyclic 3D hierarchy of ${skeleton.bones.length} bone(s) rooted at "${analysis.rootBoneIds[0]}".`
            : `3D skeleton topology defects: ${topoIssues.join('; ')}.`,
          topoIssues.length === 0 ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          `Skeleton ${skeleton.id} v${skeleton.skeletonVersion} (${skeleton.skeletonMetadata.skeletonTemplateName}).`
        );

        const rigMappingIssues: string[] = [];
        if (skeleton.rigType === 'humanoid') {
          if (skeleton.skeletonMetadata.unityAvatarAnimationType !== 3) {
            rigMappingIssues.push(
              `expected unityAvatarAnimationType=3 (Humanoid), got ${skeleton.skeletonMetadata.unityAvatarAnimationType}`
            );
          }
          if (analysis.missingRequiredHumanoidSlots.length > 0) {
            rigMappingIssues.push(
              `missing mandatory Unity Humanoid bone(s): [${analysis.missingRequiredHumanoidSlots.join(', ')}]`
            );
          }
          if (analysis.duplicateHumanoidSlots.length > 0) {
            rigMappingIssues.push(
              `duplicate Humanoid slot assignments: ${analysis.duplicateHumanoidSlots
                .map((d) => `${d.slot}(${d.boneIds.join(',')})`)
                .join(', ')}`
            );
          }
          if (analysis.invalidHumanoidMapTargets.length > 0) {
            rigMappingIssues.push(
              `invalid Humanoid map targets: ${analysis.invalidHumanoidMapTargets
                .map((i) => `${i.slot}->${i.targetBoneId}`)
                .join(', ')}`
            );
          }
        } else {
          if (skeleton.skeletonMetadata.unityAvatarAnimationType !== 2) {
            rigMappingIssues.push(
              `expected unityAvatarAnimationType=2 (Generic), got ${skeleton.skeletonMetadata.unityAvatarAnimationType}`
            );
          }
          if (skeleton.bones.length === 0) {
            rigMappingIssues.push('Generic skeleton contains zero bones');
          }
        }

        addResult(
          'char3d_unity_rig_and_humanoid_mapping',
          'technical',
          skeleton.rigType === 'humanoid'
            ? `Unity Humanoid Avatar requires all ${UNITY_REQUIRED_HUMANOID_BONES.length} mandatory Mecanim bone slots mapped uniquely with animationType=3.`
            : 'Unity Generic rig requires animationType=2 and valid bone hierarchy.',
          rigMappingIssues.length === 0
            ? skeleton.rigType === 'humanoid'
              ? `All ${UNITY_REQUIRED_HUMANOID_BONES.length} mandatory Unity Humanoid slots mapped cleanly (animationType=3).`
              : `Generic 3D rig verified with ${skeleton.bones.length} bone(s) (animationType=2).`
            : `Unity rig/mapping defects: ${rigMappingIssues.join('; ')}.`,
          rigMappingIssues.length === 0 ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          `rigType=${skeleton.rigType}, unityAvatarAnimationType=${skeleton.skeletonMetadata.unityAvatarAnimationType}.`
        );

        const retargetIssues: string[] = [];
        if (!clip3d.retargetingReport.compatible) {
          retargetIssues.push(
            `retargeting report incompatible (${clip3d.retargetingReport.sourceRigType}->${clip3d.retargetingReport.targetRigType}): ${clip3d.retargetingReport.summary}`
          );
        }
        if (analysis.unmappedAnimatedBones.length > 0) {
          retargetIssues.push(
            `animated keyframe bone(s) missing on skeleton: [${analysis.unmappedAnimatedBones.join(', ')}]`
          );
        }

        addResult(
          'char3d_retargeting_compatibility',
          'animation',
          'All animated 3D bone curves must bind to valid target skeleton bones and pass explicit retargeting compatibility checks.',
          retargetIssues.length === 0
            ? `Retargeting compatible (${clip3d.retargetingReport.mappedBones.length} mapped bone(s), 0 unmapped animated bones).`
            : `Retargeting incompatibility: ${retargetIssues.join('; ')}.`,
          retargetIssues.length === 0 ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          clip3d.retargetingReport.summary
        );

        addResult(
          'char3d_root_motion_consistency',
          'animation',
          `Root motion trajectories must match configured rootMotionMode="${clip3d.rootMotionMode}" without unintended XZ drift.`,
          analysis.rootMotionDetail,
          analysis.rootMotionConsistent ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          `rootMotionMode=${clip3d.rootMotionMode}; maxXZDrift=${analysis.rootMotionMaxDriftXZ}m.`
        );

        const exportTruthOk =
          skeleton.exportFormat === 'unity_anim_yaml_and_rig_json' &&
          skeleton.nativeFbxFabricated === false;
        addResult(
          'char3d_export_format_truthfulness',
          'technical',
          '3D export format must truthfully declare verified Unity ASCII .anim + Rig JSON output and NEVER fabricate binary .fbx files.',
          exportTruthOk
            ? `Verified exportFormat="${skeleton.exportFormat}", nativeFbxFabricated=false.`
            : `Export format truthfulness violation: exportFormat="${skeleton.exportFormat}", nativeFbxFabricated=${String(skeleton.nativeFbxFabricated)}.`,
          exportTruthOk ? 'PASS' : 'FAIL',
          'critical',
          1.0,
          skeleton.skeletonMetadata.fbxDisclosure
        );

        addResult(
          'char3d_motion_naturalness_subjective',
          'animation',
          '3D character motion naturalness, weight, foot-sliding, and silhouette readability per Art Bible Animation Direction.',
          'Subjective 3D motion quality cannot be reliably automated; requires human review in the interactive 3D Viewport.',
          'UNVERIFIED',
          'info',
          null,
          'Orbit and scrub the 3D skeleton viewport before granting human asset approval.'
        );
      }
    }

    const blockingReasons: string[] = [];
    for (const r of results) {
      if (r.status === 'FAIL' && r.severity === 'critical') {
        blockingReasons.push(`[${r.criterionId}] ${r.actualMeasurement}`);
      }
    }

    const hasAnyFail = results.some((r) => r.status === 'FAIL');
    const hasAnyWarning = results.some((r) => r.status === 'WARNING');
    const hasAnyUnverified = results.some((r) => r.status === 'UNVERIFIED');

    const overallStatus: VisualConsistencyRunRecord['overallStatus'] = hasAnyFail
      ? 'FAIL'
      : hasAnyWarning
        ? 'WARNING'
        : hasAnyUnverified
          ? 'PASS'
          : 'PASS';

    const canApprove = blockingReasons.length === 0;
    const requiresHumanReview = hasAnyUnverified || hasAnyWarning || hasAnyFail;

    const passCount = results.filter((r) => r.status === 'PASS').length;
    const warnCount = results.filter((r) => r.status === 'WARNING').length;
    const failCount = results.filter((r) => r.status === 'FAIL').length;
    const unverifiedCount = results.filter((r) => r.status === 'UNVERIFIED').length;

    const summary = `Validation ${overallStatus}: ${passCount} PASS, ${warnCount} WARNING, ${failCount} FAIL, ${unverifiedCount} UNVERIFIED (human review ${requiresHumanReview ? 'required' : 'optional'}).${
      !canApprove ? ` Approval BLOCKED by ${blockingReasons.length} critical issue(s).` : ''
    }`;

    return {
      id: runId,
      projectId: input.projectId,
      animationTaskId: input.task.id,
      assetVersionId: input.version.id,
      artBibleVersion: input.artBibleVersion.versionNumber,
      profileId: input.profile.id,
      validatorVersion: VISUAL_VALIDATOR_VERSION,
      overallStatus,
      canApprove,
      requiresHumanReview,
      blockingReasons,
      summary,
      results,
      executedBy: input.executedBy,
      createdAt: now,
    };
  }

  private loadReferencePngMetrics(
    input: ValidateAnimationAssetInput
  ): { label: string; sourceDescription: string; metrics: FramePixelMetrics } | null {
    // 1. Optional explicit override path (confined inside projectRootPath or allowedStorageRoot)
    if (input.referencePngOverridePath) {
      const candidate = path.resolve(input.referencePngOverridePath);
      const allowedRoots = [path.resolve(input.projectRootPath), path.resolve(input.allowedStorageRoot)];
      if (
        allowedRoots.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`)) &&
        fs.existsSync(candidate)
      ) {
        try {
          const decoded = decodePngRgba(fs.readFileSync(candidate));
          return {
            label: path.basename(candidate),
            sourceDescription: `Reference PNG file "${path.basename(candidate)}"`,
            metrics: computeFrameMetrics(decoded.rgba, decoded.width, decoded.height),
          };
        } catch {
          // Fall through to registered references
        }
      }
    }

    // 2. Approved Character Identity or Shape/Silhouette Reference from Reference Asset Library
    const prioritized = [...input.references]
      .filter((r) => r.approvalStatus === 'approved')
      .sort((a, b) => {
        const rank = (role: string) =>
          role === 'character_identity' ? 0 : role === 'shape_silhouette' ? 1 : 2;
        return rank(a.role) - rank(b.role);
      });

    for (const ref of prioritized) {
      // Check data URL preview first (works cleanly across both Electron & Browser Preview)
      if (ref.previewDataUrl) {
        const buf = decodeDataUrlToBuffer(ref.previewDataUrl);
        if (buf) {
          try {
            const decoded = decodePngRgba(buf);
            return {
              label: `${ref.name} (v${ref.version})`,
              sourceDescription: `Approved Reference "${ref.name}" (${ref.id}, sha256:${ref.fileHash.slice(0, 10)})`,
              metrics: computeFrameMetrics(decoded.rgba, decoded.width, decoded.height),
            };
          } catch {
            // Try relativePath next
          }
        }
      }
      if (ref.relativePath && fs.existsSync(input.projectRootPath)) {
        try {
          const safeRefPath = ensurePathInsideRoot(
            input.projectRootPath,
            path.resolve(input.projectRootPath, ref.relativePath)
          );
          if (fs.existsSync(safeRefPath)) {
            const decoded = decodePngRgba(fs.readFileSync(safeRefPath));
            return {
              label: `${ref.name} (v${ref.version})`,
              sourceDescription: `Approved Reference file "${ref.relativePath}" (${ref.id})`,
              metrics: computeFrameMetrics(decoded.rgba, decoded.width, decoded.height),
            };
          }
        } catch {
          // Ignore invalid reference path
        }
      }
    }

    return null;
  }
}
