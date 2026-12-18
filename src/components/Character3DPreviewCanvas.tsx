import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type {
  Character3DBone,
  Character3DKeyframe,
  Character3DMotionClipRecord,
  Character3DSkeletonRecord,
  Character3DVec3,
  UnityHumanoidBoneSlot,
} from '../../shared/types';

interface Character3DPreviewCanvasProps {
  skeleton: Character3DSkeletonRecord;
  clip: Character3DMotionClipRecord;
  timeSec: number;
  selectedBoneId: string | null;
  onSelectBone?: (boneId: string) => void;
  showGrid?: boolean;
  showRootTrail?: boolean;
}

type Mat3 = [number, number, number, number, number, number, number, number, number];

interface WorldBone3D {
  boneId: string;
  name: string;
  parentBoneId: string | null;
  unityPath: string;
  humanoidSlot: UnityHumanoidBoneSlot | null;
  worldPos: Character3DVec3;
  tipPos: Character3DVec3;
  colorHex: string;
}

interface ProjectedJoint {
  boneId: string;
  sx: number;
  sy: number;
  depth: number;
}

function eulerDegToMat3(rxDeg: number, ryDeg: number, rzDeg: number): Mat3 {
  const deg = Math.PI / 180;
  const cx = Math.cos(rxDeg * deg);
  const sx = Math.sin(rxDeg * deg);
  const cy = Math.cos(ryDeg * deg);
  const sy = Math.sin(ryDeg * deg);
  const cz = Math.cos(rzDeg * deg);
  const sz = Math.sin(rzDeg * deg);

  // Matches Unity intrinsic Z-X-Y -> R = Ry * Rx * Rz (same as character3dEngine.ts)
  return [
    cy * cz + sy * sx * sz,
    -cy * sz + sy * sx * cz,
    sy * cx,
    cx * sz,
    cx * cz,
    -sx,
    -sy * cz + cy * sx * sz,
    sy * sz + cy * sx * cz,
    cy * cx,
  ];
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
    return { pos: { x: k.posX, y: k.posY, z: k.posZ }, rot: { x: k.rotX, y: k.rotY, z: k.rotZ } };
  }
  const last = track[track.length - 1];
  if (t >= last.timeSec) {
    return { pos: { x: last.posX, y: last.posY, z: last.posZ }, rot: { x: last.rotX, y: last.rotY, z: last.rotZ } };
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

function evaluatePose3D(
  bones: Character3DBone[],
  keyframes: Character3DKeyframe[],
  timeSec: number,
  durationSec: number,
  loopEnabled: boolean,
): WorldBone3D[] {
  const boneById = new Map<string, Character3DBone>();
  for (const b of bones) boneById.set(b.boneId, b);

  const worldMat = new Map<string, Mat3>();
  const worldPos = new Map<string, Character3DVec3>();

  const resolve = (bone: Character3DBone, stack: Set<string>): void => {
    if (worldPos.has(bone.boneId)) return;
    if (stack.has(bone.boneId)) {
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
      resolve(parent, stack);
      const pMat = worldMat.get(parent.boneId) ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const pPos = worldPos.get(parent.boneId) ?? { x: 0, y: 0, z: 0 };
      const rotated = mulMat3Vec3(pMat, localOffset);
      worldPos.set(bone.boneId, {
        x: pPos.x + rotated.x,
        y: pPos.y + rotated.y,
        z: pPos.z + rotated.z,
      });
      worldMat.set(bone.boneId, mulMat3(pMat, localRot));
    } else {
      worldPos.set(bone.boneId, localOffset);
      worldMat.set(bone.boneId, localRot);
    }

    stack.delete(bone.boneId);
  };

  for (const bone of bones) {
    resolve(bone, new Set<string>());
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
      unityPath: bone.unityPath,
      humanoidSlot: bone.humanoidSlot,
      worldPos: pos,
      tipPos: {
        x: pos.x + tipOffset.x,
        y: pos.y + tipOffset.y,
        z: pos.z + tipOffset.z,
      },
      colorHex: bone.colorHex,
    };
  });
}

export function Character3DPreviewCanvas({
  skeleton,
  clip,
  timeSec,
  selectedBoneId,
  onSelectBone,
  showGrid = true,
  showRootTrail = true,
}: Character3DPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const projectedRef = useRef<ProjectedJoint[]>([]);
  const dragRef = useRef<{ active: boolean; x: number; y: number; moved: boolean }>({
    active: false,
    x: 0,
    y: 0,
    moved: false,
  });

  const [yawDeg, setYawDeg] = useState(28);
  const [pitchDeg, setPitchDeg] = useState(14);
  const [distance, setDistance] = useState(3.2);

  const pose = useMemo(
    () => evaluatePose3D(skeleton.bones, clip.keyframes, timeSec, clip.durationSec, clip.loopEnabled),
    [skeleton.bones, clip.keyframes, timeSec, clip.durationSec, clip.loopEnabled],
  );

  // Sample root XZ trajectory across clip duration
  const rootTrailPoints = useMemo(() => {
    if (!showRootTrail) return [];
    const rootBone = skeleton.bones.find((b) => b.parentBoneId === null) ?? skeleton.bones[0];
    if (!rootBone) return [];
    const steps = 24;
    const pts: Character3DVec3[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const sampleT = (i / steps) * Math.max(0.05, clip.durationSec);
      const sample = sampleBoneKeyframe(rootBone.boneId, clip.keyframes, sampleT, clip.durationSec, clip.loopEnabled);
      pts.push({
        x: rootBone.bindPosition.x + sample.pos.x,
        y: 0.015,
        z: rootBone.bindPosition.z + sample.pos.z,
      });
    }
    return pts;
  }, [showRootTrail, skeleton.bones, clip.keyframes, clip.durationSec, clip.loopEnabled]);

  const selectedBoneWorld = useMemo(
    () => pose.find((b) => b.boneId === selectedBoneId) ?? null,
    [pose, selectedBoneId],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#0a0e16');
    grad.addColorStop(1, '#111827');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Camera orbit around target (0, 0.9, 0)
    const targetY = skeleton.rigType === 'generic' ? 0.55 : 0.92;
    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const focal = 420;
    const project = (p: Character3DVec3): { sx: number; sy: number; depth: number } | null => {
      const rx = p.x;
      const ry = p.y - targetY;
      const rz = p.z;

      // Rotate world around Y by -yaw, then X by pitch
      const x1 = rx * cy - rz * sy;
      const z1 = rx * sy + rz * cy;
      const y2 = ry * cp - z1 * sp;
      const z2 = ry * sp + z1 * cp + distance;

      if (z2 <= 0.2) return null;
      const scale = focal / z2;
      return {
        sx: w * 0.5 + x1 * scale,
        sy: h * 0.54 - y2 * scale,
        depth: z2,
      };
    };

    // 1. Ground grid on Y = 0
    if (showGrid) {
      const half = 2.0;
      const step = 0.5;
      for (let g = -half; g <= half + 0.001; g += step) {
        const isAxis = Math.abs(g) < 0.001;
        ctx.strokeStyle = isAxis ? 'rgba(99, 102, 241, 0.45)' : 'rgba(51, 65, 85, 0.42)';
        ctx.lineWidth = isAxis ? 1.4 : 1;

        const a1 = project({ x: g, y: 0, z: -half });
        const b1 = project({ x: g, y: 0, z: half });
        if (a1 && b1) {
          ctx.beginPath();
          ctx.moveTo(a1.sx, a1.sy);
          ctx.lineTo(b1.sx, b1.sy);
          ctx.stroke();
        }

        const a2 = project({ x: -half, y: 0, z: g });
        const b2 = project({ x: half, y: 0, z: g });
        if (a2 && b2) {
          ctx.beginPath();
          ctx.moveTo(a2.sx, a2.sy);
          ctx.lineTo(b2.sx, b2.sy);
          ctx.stroke();
        }
      }
    }

    // 2. Origin triad (X=red, Y=green, Z=blue)
    const originP = project({ x: 0, y: 0, z: 0 });
    const axisEnds: Array<{ pt: Character3DVec3; color: string; label: string }> = [
      { pt: { x: 0.45, y: 0, z: 0 }, color: '#ef4444', label: '+X' },
      { pt: { x: 0, y: 0.45, z: 0 }, color: '#22c55e', label: '+Y' },
      { pt: { x: 0, y: 0, z: 0.45 }, color: '#3b82f6', label: '+Z' },
    ];
    if (originP) {
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const ax of axisEnds) {
        const ep = project(ax.pt);
        if (!ep) continue;
        ctx.strokeStyle = ax.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(originP.sx, originP.sy);
        ctx.lineTo(ep.sx, ep.sy);
        ctx.stroke();
        ctx.fillStyle = ax.color;
        ctx.fillText(ax.label, ep.sx + 3, ep.sy - 2);
      }
    }

    // 3. Root-motion XZ trajectory trail
    if (rootTrailPoints.length > 1) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (const pt of rootTrailPoints) {
        const pp = project(pt);
        if (!pp) continue;
        if (!started) {
          ctx.moveTo(pp.sx, pp.sy);
          started = true;
        } else {
          ctx.lineTo(pp.sx, pp.sy);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Depth-sorted bones & joints
    const boneById = new Map<string, WorldBone3D>();
    for (const b of pose) boneById.set(b.boneId, b);

    type DrawSegment = {
      boneId: string;
      start: { sx: number; sy: number; depth: number };
      end: { sx: number; sy: number; depth: number };
      colorHex: string;
      selected: boolean;
      avgDepth: number;
    };

    const segments: DrawSegment[] = [];
    const joints: ProjectedJoint[] = [];

    for (const bone of pose) {
      const pStart = project(bone.worldPos);
      if (!pStart) continue;
      joints.push({ boneId: bone.boneId, sx: pStart.sx, sy: pStart.sy, depth: pStart.depth });

      const parent = bone.parentBoneId ? boneById.get(bone.parentBoneId) : undefined;
      if (parent) {
        const pParent = project(parent.worldPos);
        if (pParent) {
          segments.push({
            boneId: bone.boneId,
            start: pParent,
            end: pStart,
            colorHex: bone.colorHex,
            selected: bone.boneId === selectedBoneId,
            avgDepth: (pParent.depth + pStart.depth) * 0.5,
          });
        }
      }

      // Draw terminal bone tip (head, hands, feet, tail)
      const hasChildren = pose.some((child) => child.parentBoneId === bone.boneId);
      if (!hasChildren) {
        const pTip = project(bone.tipPos);
        if (pTip) {
          segments.push({
            boneId: bone.boneId,
            start: pStart,
            end: pTip,
            colorHex: bone.colorHex,
            selected: bone.boneId === selectedBoneId,
            avgDepth: (pStart.depth + pTip.depth) * 0.5,
          });
        }
      }
    }

    // Painter's algorithm: farthest first
    segments.sort((a, b) => b.avgDepth - a.avgDepth);
    for (const seg of segments) {
      ctx.strokeStyle = seg.selected ? '#fde047' : seg.colorHex;
      ctx.lineWidth = seg.selected ? 5.5 : 3.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(seg.start.sx, seg.start.sy);
      ctx.lineTo(seg.end.sx, seg.end.sy);
      ctx.stroke();
    }

    joints.sort((a, b) => b.depth - a.depth);
    for (const j of joints) {
      const isSelected = j.boneId === selectedBoneId;
      const b = boneById.get(j.boneId);
      ctx.beginPath();
      ctx.arc(j.sx, j.sy, isSelected ? 6 : 4, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#fef08a' : b?.colorHex ?? '#94a3b8';
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#ca8a04' : '#0f172a';
      ctx.lineWidth = isSelected ? 2 : 1.25;
      ctx.stroke();
    }

    // Store front-to-back order for hit testing
    projectedRef.current = [...joints].reverse();
  }, [pose, skeleton.rigType, selectedBoneId, yawDeg, pitchDeg, distance, showGrid, rootTrailPoints]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY, moved: false };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      dragRef.current.moved = true;
    }
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
    setYawDeg((prev) => prev + dx * 0.65);
    setPitchDeg((prev) => Math.max(-65, Math.min(75, prev + dy * 0.55)));
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (!wasMoved && onSelectBone && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const scaleX = canvasRef.current.width / Math.max(1, rect.width);
      const scaleY = canvasRef.current.height / Math.max(1, rect.height);
      const cx = (e.clientX - rect.left) * scaleX;
      const cy = (e.clientY - rect.top) * scaleY;
      for (const j of projectedRef.current) {
        const dist = Math.hypot(j.sx - cx, j.sy - cy);
        if (dist <= 11) {
          onSelectBone(j.boneId);
          break;
        }
      }
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setDistance((prev) => Math.max(1.4, Math.min(6.5, Number((prev + e.deltaY * 0.0025).toFixed(2)))));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
        <div className="flex items-center gap-3">
          <span>Drag canvas to orbit · Click joint to select</span>
          <span className="text-slate-500">
            Yaw {Math.round(yawDeg)}° · Pitch {Math.round(pitchDeg)}°
          </span>
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5">
            <span>Zoom</span>
            <input
              type="range"
              min={1.4}
              max={6.5}
              step={0.1}
              value={distance}
              onChange={(e) => setDistance(Number(e.target.value))}
              className="w-20"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setYawDeg(28);
              setPitchDeg(14);
              setDistance(3.2);
            }}
            className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#0e1116] hover:bg-[#1a202c] border border-[#2a3346] rounded text-slate-300"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            Reset View
          </button>
        </div>
      </div>

      <div className="relative rounded border border-[#2a3346] overflow-hidden bg-[#0a0e16]">
        <canvas
          ref={canvasRef}
          width={640}
          height={340}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            dragRef.current.active = false;
          }}
          className="w-full h-[300px] block cursor-grab active:cursor-grabbing select-none"
        />

        {/* Top-left Rig HUD */}
        <div className="pointer-events-none absolute top-2 left-2 px-2 py-1 rounded bg-[#0e1116]/85 border border-[#252d3d] text-[10px] font-mono text-slate-300 space-y-0.5">
          <div>
            Rig: <span className="text-blue-300 uppercase">{skeleton.rigType}</span> · Root Motion:{' '}
            <span className="text-amber-300">{clip.rootMotionMode}</span>
          </div>
          <div>
            Bones: {skeleton.bones.length} · Keyframes: {clip.keyframes.length} · Source: {skeleton.motionSource}
          </div>
        </div>

        {/* Bottom-left Selected Bone HUD */}
        {selectedBoneWorld && (
          <div className="pointer-events-none absolute bottom-2 left-2 px-2 py-1 rounded bg-[#0e1116]/90 border border-amber-800/60 text-[10px] font-mono text-amber-200">
            Selected: {selectedBoneWorld.name} ({selectedBoneWorld.boneId})
            {selectedBoneWorld.humanoidSlot ? ` · Humanoid:${selectedBoneWorld.humanoidSlot}` : ' · Generic'} · World (
            {selectedBoneWorld.worldPos.x.toFixed(2)}, {selectedBoneWorld.worldPos.y.toFixed(2)},{' '}
            {selectedBoneWorld.worldPos.z.toFixed(2)})m
          </div>
        )}
      </div>

      <div className="text-[10px] font-mono text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span>Preview-only 3D kinematic viewport (camera & preview FPS do not modify stored animation data).</span>
        <span>Exports Unity .anim YAML + Skeleton3D JSON — native binary .fbx is NOT fabricated.</span>
      </div>
    </div>
  );
}
