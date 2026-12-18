import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const uuidv4 = (): string => crypto.randomUUID();
import type { AnimationFrameRecord, AssetProcessingOperationRecord } from '../../shared/types';
import {
  applyChromaKeyAlpha,
  decodePngRgba,
  encodePngRgba,
  packSpritesheetRgba,
  parseHexColor,
  pngBufferToDataUrl,
  resizeRgbaNearest,
  sha256Buffer,
  shiftAndTintRgba,
} from './pngCodec';

export const PROCESSING_TOOL_NAME = 'gamedev-local-png-pipeline';
export const PROCESSING_TOOL_VERSION = '1.0.0';

export interface ProcessRawFramesInput {
  projectId: string;
  animationTaskId: string;
  assetVersionId: string;
  assetId: string;
  allowedStorageRoot: string;
  rawDir: string;
  processedDir: string;
  targetWidthPx: number;
  targetHeightPx: number;
  fps: number;
  loopEnabled: boolean;
  pivotX: number;
  pivotY: number;
  removeBackgroundColorHex?: string | null;
  executedBy: string;
  replayedFromOperationId?: string | null;
}

export interface ProcessRawFramesResult {
  rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }>;
  frames: AnimationFrameRecord[];
  spritesheetPath: string | null;
  spritesheetSha256: string | null;
  metadataPath: string;
  metadataSha256: string;
  operations: AssetProcessingOperationRecord[];
}

export interface ApplyFrameRevisionInput {
  projectId: string;
  animationTaskId: string;
  sourceAssetVersionId: string;
  newAssetVersionId: string;
  assetId: string;
  allowedStorageRoot: string;
  sourceProcessedDir: string;
  sourceFrames: AnimationFrameRecord[];
  newProcessedDir: string;
  frameIndex: number;
  offsetX: number;
  offsetY: number;
  tintHex?: string | null;
  widthPx: number;
  heightPx: number;
  fps: number;
  loopEnabled: boolean;
  pivotX: number;
  pivotY: number;
  adjustmentNote: string;
  executedBy: string;
}

export function ensurePathInsideRoot(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Security violation: path "${candidatePath}" escapes allowed artifact root.`);
  }
  return resolvedCandidate;
}

export class AssetProcessingPipeline {
  public processRawFrames(input: ProcessRawFramesInput): ProcessRawFramesResult {
    const safeRawDir = ensurePathInsideRoot(input.allowedStorageRoot, input.rawDir);
    const safeProcessedDir = ensurePathInsideRoot(input.allowedStorageRoot, input.processedDir);
    const framesOutDir = ensurePathInsideRoot(safeProcessedDir, path.join(safeProcessedDir, 'frames'));

    if (!fs.existsSync(safeRawDir)) {
      throw new Error(`Immutable raw source directory does not exist: ${safeRawDir}`);
    }

    fs.mkdirSync(framesOutDir, { recursive: true });

    const rawEntries = fs
      .readdirSync(safeRawDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    if (rawEntries.length === 0) {
      throw new Error('No raw source files were found in the preserved raw output directory.');
    }

    const rawFiles: Array<{ fileName: string; relativePath: string; sha256: string; byteSize: number }> = [];
    const rawInputHashes: Record<string, string> = {};
    const frames: AnimationFrameRecord[] = [];
    const decodedValidFrames: Array<{ rgba: Uint8Array; width: number; height: number; fileName: string }> = [];
    const seenNormalizedHashes = new Map<string, number>();
    const frameOutputHashes: Record<string, string> = {};
    const frameOutputFiles: string[] = [];

    const chromaKey = input.removeBackgroundColorHex ? parseHexColor(input.removeBackgroundColorHex) : null;

    for (let i = 0; i < rawEntries.length; i += 1) {
      const rawName = rawEntries[i];
      const rawFullPath = ensurePathInsideRoot(safeRawDir, path.join(safeRawDir, rawName));
      const rawBuf = fs.readFileSync(rawFullPath);
      const rawHash = sha256Buffer(rawBuf);
      const relRaw = path.relative(input.allowedStorageRoot, rawFullPath).replace(/\\/g, '/');

      rawFiles.push({
        fileName: rawName,
        relativePath: relRaw,
        sha256: rawHash,
        byteSize: rawBuf.length,
      });
      rawInputHashes[rawName] = rawHash;

      const outFileName = `frame_${String(i).padStart(3, '0')}.png`;
      const outFullPath = ensurePathInsideRoot(framesOutDir, path.join(framesOutDir, outFileName));
      const relOut = path.relative(input.allowedStorageRoot, outFullPath).replace(/\\/g, '/');

      try {
        const decoded = decodePngRgba(rawBuf);
        let workingRgba = resizeRgbaNearest(
          decoded.rgba,
          decoded.width,
          decoded.height,
          input.targetWidthPx,
          input.targetHeightPx
        );
        if (chromaKey) {
          workingRgba = applyChromaKeyAlpha(workingRgba, chromaKey);
        }

        const encodedBuf = encodePngRgba(input.targetWidthPx, input.targetHeightPx, workingRgba);
        fs.writeFileSync(outFullPath, encodedBuf);
        const outHash = sha256Buffer(encodedBuf);
        const duplicateOf = seenNormalizedHashes.has(outHash) ? seenNormalizedHashes.get(outHash)! : null;
        if (duplicateOf === null) {
          seenNormalizedHashes.set(outHash, i);
        }

        // Determine if frame genuinely contains transparent pixels or alpha channel
        let hasTransparentPixel = false;
        for (let p = 3; p < workingRgba.length; p += 4) {
          if (workingRgba[p] < 250) {
            hasTransparentPixel = true;
            break;
          }
        }

        frames.push({
          index: i,
          fileName: outFileName,
          relativePath: relOut,
          sha256: outHash,
          widthPx: input.targetWidthPx,
          heightPx: input.targetHeightPx,
          hasAlpha: decoded.hasAlpha && (hasTransparentPixel || Boolean(chromaKey)),
          isDuplicateOf: duplicateOf,
          isCorrupted: false,
          previewDataUrl: encodedBuf.length <= 128 * 1024 ? pngBufferToDataUrl(encodedBuf) : null,
        });

        decodedValidFrames.push({
          rgba: workingRgba,
          width: input.targetWidthPx,
          height: input.targetHeightPx,
          fileName: outFileName,
        });
        frameOutputHashes[outFileName] = outHash;
        frameOutputFiles.push(relOut);
      } catch {
        // Preserve corrupted frame evidence instead of crashing or silently dropping it
        fs.writeFileSync(outFullPath, rawBuf);
        frames.push({
          index: i,
          fileName: outFileName,
          relativePath: relOut,
          sha256: rawHash,
          widthPx: 0,
          heightPx: 0,
          hasAlpha: false,
          isDuplicateOf: null,
          isCorrupted: true,
          previewDataUrl: null,
        });
        frameOutputHashes[outFileName] = rawHash;
        frameOutputFiles.push(relOut);
      }
    }

    const now = new Date().toISOString();
    const operations: AssetProcessingOperationRecord[] = [
      {
        id: `proc_${uuidv4().slice(0, 12)}`,
        projectId: input.projectId,
        animationTaskId: input.animationTaskId,
        assetVersionId: input.assetVersionId,
        operationType: 'frame_validation_and_normalization',
        toolName: PROCESSING_TOOL_NAME,
        toolVersion: PROCESSING_TOOL_VERSION,
        inputHashes: rawInputHashes,
        parameters: {
          targetWidthPx: input.targetWidthPx,
          targetHeightPx: input.targetHeightPx,
          removeBackgroundColorHex: input.removeBackgroundColorHex ?? null,
          frameCount: rawEntries.length,
        },
        outputHashes: frameOutputHashes,
        outputFiles: frameOutputFiles,
        status: frames.some((f) => f.isCorrupted) ? 'failed' : 'completed',
        errorMessage: frames.some((f) => f.isCorrupted)
          ? `${frames.filter((f) => f.isCorrupted).length} corrupted raw PNG frame(s) detected.`
          : null,
        replayedFromOperationId: input.replayedFromOperationId ?? null,
        executedBy: input.executedBy,
        createdAt: now,
      },
    ];

    let spritesheetPath: string | null = null;
    let spritesheetSha256: string | null = null;

    if (decodedValidFrames.length > 0) {
      const packed = packSpritesheetRgba(decodedValidFrames, input.targetWidthPx, input.targetHeightPx);
      const sheetBuf = encodePngRgba(packed.width, packed.height, packed.rgba);
      const sheetFileName = `${input.assetId}_spritesheet.png`;
      const sheetFullPath = ensurePathInsideRoot(safeProcessedDir, path.join(safeProcessedDir, sheetFileName));
      fs.writeFileSync(sheetFullPath, sheetBuf);
      spritesheetPath = path.relative(input.allowedStorageRoot, sheetFullPath).replace(/\\/g, '/');
      spritesheetSha256 = sha256Buffer(sheetBuf);

      operations.push({
        id: `proc_${uuidv4().slice(0, 12)}`,
        projectId: input.projectId,
        animationTaskId: input.animationTaskId,
        assetVersionId: input.assetVersionId,
        operationType: 'spritesheet_packing',
        toolName: PROCESSING_TOOL_NAME,
        toolVersion: PROCESSING_TOOL_VERSION,
        inputHashes: frameOutputHashes,
        parameters: {
          cellWidthPx: input.targetWidthPx,
          cellHeightPx: input.targetHeightPx,
          packedFrameCount: decodedValidFrames.length,
          sheetWidthPx: packed.width,
          sheetHeightPx: packed.height,
        },
        outputHashes: { [sheetFileName]: spritesheetSha256 },
        outputFiles: [spritesheetPath],
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: input.replayedFromOperationId ?? null,
        executedBy: input.executedBy,
        createdAt: new Date().toISOString(),
      });
    }

    const metadataFileName = `${input.assetId}_animation_metadata.json`;
    const metadataFullPath = ensurePathInsideRoot(safeProcessedDir, path.join(safeProcessedDir, metadataFileName));
    const metadataPayload = {
      schemaVersion: '1.0',
      assetId: input.assetId,
      assetVersionId: input.assetVersionId,
      toolName: PROCESSING_TOOL_NAME,
      toolVersion: PROCESSING_TOOL_VERSION,
      frameWidthPx: input.targetWidthPx,
      frameHeightPx: input.targetHeightPx,
      frameCount: frames.length,
      validFrameCount: decodedValidFrames.length,
      fps: input.fps,
      loopEnabled: input.loopEnabled,
      pivot: { x: input.pivotX, y: input.pivotY },
      spritesheet: spritesheetPath
        ? { relativePath: spritesheetPath, sha256: spritesheetSha256 }
        : null,
      frames: frames.map((f) => ({
        index: f.index,
        fileName: f.fileName,
        sha256: f.sha256,
        widthPx: f.widthPx,
        heightPx: f.heightPx,
        hasAlpha: f.hasAlpha,
        isDuplicateOf: f.isDuplicateOf,
        isCorrupted: f.isCorrupted,
      })),
      generatedAt: new Date().toISOString(),
    };

    const metadataBuf = Buffer.from(JSON.stringify(metadataPayload, null, 2), 'utf8');
    fs.writeFileSync(metadataFullPath, metadataBuf);
    const metadataPath = path.relative(input.allowedStorageRoot, metadataFullPath).replace(/\\/g, '/');
    const metadataSha256 = sha256Buffer(metadataBuf);

    operations.push({
      id: `proc_${uuidv4().slice(0, 12)}`,
      projectId: input.projectId,
      animationTaskId: input.animationTaskId,
      assetVersionId: input.assetVersionId,
      operationType: 'animation_metadata_generation',
      toolName: PROCESSING_TOOL_NAME,
      toolVersion: PROCESSING_TOOL_VERSION,
      inputHashes: spritesheetSha256 ? { spritesheet: spritesheetSha256 } : frameOutputHashes,
      parameters: { fps: input.fps, loopEnabled: input.loopEnabled, pivotX: input.pivotX, pivotY: input.pivotY },
      outputHashes: { [metadataFileName]: metadataSha256 },
      outputFiles: [metadataPath],
      status: 'completed',
      errorMessage: null,
      replayedFromOperationId: input.replayedFromOperationId ?? null,
      executedBy: input.executedBy,
      createdAt: new Date().toISOString(),
    });

    return {
      rawFiles,
      frames,
      spritesheetPath,
      spritesheetSha256,
      metadataPath,
      metadataSha256,
      operations,
    };
  }

  public applyFrameRevision(input: ApplyFrameRevisionInput): {
    frames: AnimationFrameRecord[];
    spritesheetPath: string;
    spritesheetSha256: string;
    metadataPath: string;
    metadataSha256: string;
    operations: AssetProcessingOperationRecord[];
  } {
    const safeSourceDir = ensurePathInsideRoot(input.allowedStorageRoot, input.sourceProcessedDir);
    const safeNewDir = ensurePathInsideRoot(input.allowedStorageRoot, input.newProcessedDir);
    const newFramesDir = ensurePathInsideRoot(safeNewDir, path.join(safeNewDir, 'frames'));
    fs.mkdirSync(newFramesDir, { recursive: true });

    if (input.frameIndex < 0 || input.frameIndex >= input.sourceFrames.length) {
      throw new Error(`Frame index ${input.frameIndex} is out of range (0..${input.sourceFrames.length - 1}).`);
    }

    const inputHashes: Record<string, string> = {};
    const outputHashes: Record<string, string> = {};
    const outputFiles: string[] = [];
    const newFrames: AnimationFrameRecord[] = [];
    const packedInputs: Array<{ rgba: Uint8Array; width: number; height: number }> = [];

    for (const srcFrame of input.sourceFrames) {
      const srcPath = ensurePathInsideRoot(
        input.allowedStorageRoot,
        path.resolve(input.allowedStorageRoot, srcFrame.relativePath)
      );
      if (!srcPath.startsWith(`${safeSourceDir}${path.sep}`)) {
        throw new Error(`Source frame "${srcFrame.relativePath}" is outside the expected source version directory.`);
      }
      const srcBuf = fs.readFileSync(srcPath);
      inputHashes[srcFrame.fileName] = sha256Buffer(srcBuf);

      const dstFullPath = ensurePathInsideRoot(newFramesDir, path.join(newFramesDir, srcFrame.fileName));
      const relOut = path.relative(input.allowedStorageRoot, dstFullPath).replace(/\\/g, '/');

      if (srcFrame.index === input.frameIndex) {
        const decoded = decodePngRgba(srcBuf);
        const adjusted = shiftAndTintRgba(
          decoded.rgba,
          decoded.width,
          decoded.height,
          input.offsetX,
          input.offsetY,
          input.tintHex
        );
        const encodedBuf = encodePngRgba(decoded.width, decoded.height, adjusted);
        fs.writeFileSync(dstFullPath, encodedBuf);
        const outHash = sha256Buffer(encodedBuf);
        newFrames.push({
          ...srcFrame,
          relativePath: relOut,
          sha256: outHash,
          isCorrupted: false,
          previewDataUrl: encodedBuf.length <= 128 * 1024 ? pngBufferToDataUrl(encodedBuf) : null,
        });
        packedInputs.push({ rgba: adjusted, width: decoded.width, height: decoded.height });
        outputHashes[srcFrame.fileName] = outHash;
      } else {
        fs.writeFileSync(dstFullPath, srcBuf);
        const decoded = decodePngRgba(srcBuf);
        newFrames.push({
          ...srcFrame,
          relativePath: relOut,
          previewDataUrl: srcBuf.length <= 128 * 1024 ? pngBufferToDataUrl(srcBuf) : null,
        });
        packedInputs.push({ rgba: decoded.rgba, width: decoded.width, height: decoded.height });
        outputHashes[srcFrame.fileName] = srcFrame.sha256;
      }
      outputFiles.push(relOut);
    }

    const packed = packSpritesheetRgba(packedInputs, input.widthPx, input.heightPx);
    const sheetBuf = encodePngRgba(packed.width, packed.height, packed.rgba);
    const sheetName = `${input.assetId}_spritesheet.png`;
    const sheetFullPath = ensurePathInsideRoot(safeNewDir, path.join(safeNewDir, sheetName));
    fs.writeFileSync(sheetFullPath, sheetBuf);
    const spritesheetPath = path.relative(input.allowedStorageRoot, sheetFullPath).replace(/\\/g, '/');
    const spritesheetSha256 = sha256Buffer(sheetBuf);

    const metadataName = `${input.assetId}_animation_metadata.json`;
    const metadataFullPath = ensurePathInsideRoot(safeNewDir, path.join(safeNewDir, metadataName));
    const metadataBuf = Buffer.from(
      JSON.stringify(
        {
          schemaVersion: '1.0',
          assetId: input.assetId,
          assetVersionId: input.newAssetVersionId,
          parentVersionId: input.sourceAssetVersionId,
          revisedFrameIndex: input.frameIndex,
          adjustmentNote: input.adjustmentNote,
          frameWidthPx: input.widthPx,
          frameHeightPx: input.heightPx,
          frameCount: newFrames.length,
          fps: input.fps,
          loopEnabled: input.loopEnabled,
          pivot: { x: input.pivotX, y: input.pivotY },
          spritesheet: { relativePath: spritesheetPath, sha256: spritesheetSha256 },
          frames: newFrames.map((f) => ({
            index: f.index,
            fileName: f.fileName,
            sha256: f.sha256,
            widthPx: f.widthPx,
            heightPx: f.heightPx,
            hasAlpha: f.hasAlpha,
            isDuplicateOf: f.isDuplicateOf,
            isCorrupted: f.isCorrupted,
          })),
          generatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(metadataFullPath, metadataBuf);
    const metadataPath = path.relative(input.allowedStorageRoot, metadataFullPath).replace(/\\/g, '/');
    const metadataSha256 = sha256Buffer(metadataBuf);

    const operations: AssetProcessingOperationRecord[] = [
      {
        id: `proc_${uuidv4().slice(0, 12)}`,
        projectId: input.projectId,
        animationTaskId: input.animationTaskId,
        assetVersionId: input.newAssetVersionId,
        operationType: 'frame_level_revision',
        toolName: PROCESSING_TOOL_NAME,
        toolVersion: PROCESSING_TOOL_VERSION,
        inputHashes,
        parameters: {
          sourceAssetVersionId: input.sourceAssetVersionId,
          frameIndex: input.frameIndex,
          offsetX: input.offsetX,
          offsetY: input.offsetY,
          tintHex: input.tintHex ?? null,
          adjustmentNote: input.adjustmentNote,
        },
        outputHashes: { ...outputHashes, [sheetName]: spritesheetSha256, [metadataName]: metadataSha256 },
        outputFiles: [...outputFiles, spritesheetPath, metadataPath],
        status: 'completed',
        errorMessage: null,
        replayedFromOperationId: null,
        executedBy: input.executedBy,
        createdAt: new Date().toISOString(),
      },
    ];

    return {
      frames: newFrames,
      spritesheetPath,
      spritesheetSha256,
      metadataPath,
      metadataSha256,
      operations,
    };
  }
}
