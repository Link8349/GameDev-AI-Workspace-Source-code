import { useEffect, useMemo, useRef } from 'react';
import type {
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  SkeletalBone,
  SkeletalKeyframe,
} from '../../shared/types';

interface Skeletal2DPreviewCanvasProps {
  rig: Skeletal2DRigRecord;
  clip: Skeletal2DClipRecord;
  timeSec: number;
  zoom: number;
  showBones: boolean;
  showCheckerboard: boolean;
  selectedBoneId: string | null;
}

interface WorldTransform {
  boneId: string;
  worldX: number;
  worldY: number;
  worldRotationDeg: number;
  scaleX: number;
  scaleY: number;
  tipX: number;
  tipY: number;
}

function interpolateBoneLocal(bone: SkeletalBone, keyframes: SkeletalKeyframe[], timeSec: number) {
  const kfs = keyframes
    .filter((k) => k.boneId === bone.boneId)
    .sort((a, b) => a.timeSec - b.timeSec);

  if (kfs.length === 0) {
    return {
      x: bone.restX,
      y: bone.restY,
      rotationDeg: bone.restRotationDeg,
      scaleX: 1,
      scaleY: 1,
    };
  }

  if (timeSec <= kfs[0].timeSec) {
    const first = kfs[0];
    return {
      x: bone.restX + first.x,
      y: bone.restY + first.y,
      rotationDeg: bone.restRotationDeg + first.rotationDeg,
      scaleX: first.scaleX,
      scaleY: first.scaleY,
    };
  }

  const last = kfs[kfs.length - 1];
  if (timeSec >= last.timeSec) {
    return {
      x: bone.restX + last.x,
      y: bone.restY + last.y,
      rotationDeg: bone.restRotationDeg + last.rotationDeg,
      scaleX: last.scaleX,
      scaleY: last.scaleY,
    };
  }

  for (let i = 0; i < kfs.length - 1; i += 1) {
    const a = kfs[i];
    const b = kfs[i + 1];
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

function evaluateClientForwardKinematics(
  bones: SkeletalBone[],
  keyframes: SkeletalKeyframe[],
  timeSec: number,
): Map<string, WorldTransform> {
  const byId = new Map<string, SkeletalBone>();
  for (const b of bones) byId.set(b.boneId, b);

  const result = new Map<string, WorldTransform>();
  const visiting = new Set<string>();

  const evalBone = (boneId: string): WorldTransform => {
    const cached = result.get(boneId);
    if (cached) return cached;
    const bone = byId.get(boneId);
    if (!bone || visiting.has(boneId)) {
      return { boneId, worldX: 0, worldY: 0, worldRotationDeg: 0, scaleX: 1, scaleY: 1, tipX: 0, tipY: 0 };
    }

    visiting.add(boneId);
    const local = interpolateBoneLocal(bone, keyframes, timeSec);
    let worldX = local.x;
    let worldY = local.y;
    let worldRotationDeg = local.rotationDeg;
    let scaleX = local.scaleX;
    let scaleY = local.scaleY;

    if (bone.parentBoneId && byId.has(bone.parentBoneId) && !visiting.has(bone.parentBoneId)) {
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

    const transform: WorldTransform = {
      boneId,
      worldX,
      worldY,
      worldRotationDeg,
      scaleX,
      scaleY,
      tipX,
      tipY,
    };
    visiting.delete(boneId);
    result.set(boneId, transform);
    return transform;
  };

  for (const b of bones) {
    evalBone(b.boneId);
  }
  return result;
}

export function Skeletal2DPreviewCanvas({
  rig,
  clip,
  timeSec,
  zoom,
  showBones,
  showCheckerboard,
  selectedBoneId,
}: Skeletal2DPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const canvasW = Math.max(32, rig.rigMetadata.canvasWidthPx || 64);
  const canvasH = Math.max(32, rig.rigMetadata.canvasHeightPx || 64);
  const displayW = Math.round(canvasW * zoom);
  const displayH = Math.round(canvasH * zoom);

  const sortedLayers = useMemo(
    () => [...rig.layers].sort((a, b) => a.zOrder - b.zOrder),
    [rig.layers],
  );

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawScene = () => {
      if (cancelled) return;
      ctx.clearRect(0, 0, displayW, displayH);
      ctx.imageSmoothingEnabled = false;

      const transforms = evaluateClientForwardKinematics(rig.bones, clip.keyframes, timeSec);

      // Draw layered character raster PNGs sorted by Z-order
      for (const layer of sortedLayers) {
        if (!layer.visible || !layer.previewDataUrl) continue;
        const boneT = transforms.get(layer.boneId);
        if (!boneT) continue;
        const cacheKey = `${layer.layerId}:${layer.sha256}`;
        const img = imageCacheRef.current.get(cacheKey);
        if (!img || !img.complete || img.naturalWidth === 0) continue;

        ctx.save();
        ctx.scale(zoom, zoom);
        ctx.translate(boneT.worldX, boneT.worldY);
        ctx.rotate((boneT.worldRotationDeg * Math.PI) / 180);
        ctx.scale(boneT.scaleX, boneT.scaleY);
        const px = layer.pivotX * layer.widthPx;
        const py = layer.pivotY * layer.heightPx;
        ctx.drawImage(img, -px + layer.offsetX, -py + layer.offsetY, layer.widthPx, layer.heightPx);
        ctx.restore();
      }

      // Draw bone hierarchy & joint pin overlay
      if (showBones) {
        for (const bone of rig.bones) {
          const t = transforms.get(bone.boneId);
          if (!t) continue;
          const isSelected = bone.boneId === selectedBoneId;

          // Parent connector (dashed)
          if (bone.parentBoneId) {
            const parentT = transforms.get(bone.parentBoneId);
            if (parentT) {
              ctx.save();
              ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(parentT.worldX * zoom, parentT.worldY * zoom);
              ctx.lineTo(t.worldX * zoom, t.worldY * zoom);
              ctx.stroke();
              ctx.restore();
            }
          }

          // Bone segment
          ctx.save();
          ctx.strokeStyle = isSelected ? '#FACC15' : bone.colorHex || '#38BDF8';
          ctx.lineWidth = isSelected ? 3 : 2;
          ctx.beginPath();
          ctx.moveTo(t.worldX * zoom, t.worldY * zoom);
          ctx.lineTo(t.tipX * zoom, t.tipY * zoom);
          ctx.stroke();

          // Joint pin
          ctx.fillStyle = isSelected ? '#FACC15' : '#0F172A';
          ctx.strokeStyle = isSelected ? '#FEF08A' : bone.colorHex || '#38BDF8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(t.worldX * zoom, t.worldY * zoom, isSelected ? 4.5 : 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          if (isSelected) {
            ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillStyle = '#FEF08A';
            ctx.fillText(bone.name, t.worldX * zoom + 7, t.worldY * zoom - 4);
          }
          ctx.restore();
        }
      }
    };

    // Ensure all visible layer images are loaded
    let pendingLoads = 0;
    for (const layer of sortedLayers) {
      if (!layer.visible || !layer.previewDataUrl) continue;
      const cacheKey = `${layer.layerId}:${layer.sha256}`;
      if (!imageCacheRef.current.has(cacheKey)) {
        pendingLoads += 1;
        const img = new Image();
        img.onload = () => {
          pendingLoads -= 1;
          if (!cancelled) drawScene();
        };
        img.onerror = () => {
          pendingLoads -= 1;
        };
        img.src = layer.previewDataUrl;
        imageCacheRef.current.set(cacheKey, img);
      }
    }

    if (pendingLoads === 0) {
      drawScene();
    } else {
      drawScene();
    }

    return () => {
      cancelled = true;
    };
  }, [rig, clip, timeSec, zoom, showBones, selectedBoneId, displayW, displayH, sortedLayers]);

  return (
    <div
      className={`h-64 rounded border border-[#2a3346] flex items-center justify-center overflow-auto ${
        showCheckerboard
          ? 'bg-[radial-gradient(#2a3346_1px,transparent_1px)] [background-size:12px_12px] bg-[#161b26]'
          : 'bg-[#090b10]'
      }`}
    >
      <canvas
        ref={canvasRef}
        width={displayW}
        height={displayH}
        aria-label={`2D Skeletal preview for ${clip.clipName}`}
        className="block"
      />
    </div>
  );
}
