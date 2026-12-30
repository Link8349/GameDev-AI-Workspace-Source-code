import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bone,
  Box,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  DollarSign,
  Download,
  Film,
  FolderOutput,
  GitBranch,
  Grid,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  AnimationAssetVersionRecord,
  AnimationPresetName,
  AnimationStudioWorkspaceSnapshot,
  AnimationType,
  ApproveAnimationJobInput,
  ApproveUnityImportInput,
  ArtDirectionWorkspaceSnapshot,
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
  Project,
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
import { ContextualHelp } from './ContextualHelp';
import { ScrollableTabBar } from './ScrollableTabBar';
import { Skeletal2DPreviewCanvas } from './Skeletal2DPreviewCanvas';
import { Character3DPreviewCanvas } from './Character3DPreviewCanvas';
import { getAnimationProviderCompatibility } from '../utils/animationProviderLabels';
import { resolveActiveActorMemberId } from '../utils/actorIdentity';
import type { DeferredCacheStatus } from '../hooks/useDeferredWorkspaceCache';

export type AnimationStudioSubTab =
  | 'dashboard'
  | 'create'
  | 'review'
  | 'validation'
  | 'lineage'
  | 'unity_export'
  | 'providers';

interface AnimationStudioWorkspaceProps {
  project: Project | null;
  artDirectionWorkspace: ArtDirectionWorkspaceSnapshot | null;
  workspace: AnimationStudioWorkspaceSnapshot | null;
  activeMemberId: string | null;
  onRefresh: () => Promise<void>;
  onCreateProject: (input: CreateAnimationProjectInput) => Promise<void>;
  onCreateTask: (input: CreateAnimationTaskInput) => Promise<void>;
  onApproveJob: (input: ApproveAnimationJobInput) => Promise<void>;
  onCancelJob: (input: CancelAnimationJobInput) => Promise<void>;
  onReplayProcessing: (input: ReplayAnimationProcessingInput) => Promise<void>;
  onCreateFrameRevision: (input: CreateFrameRevisionInput) => Promise<void>;
  onCreateSkeletalClipRevision: (input: EditSkeletalClipRevisionInput) => Promise<void>;
  onCreateCharacter3DClipRevision: (input: EditCharacter3DClipRevisionInput) => Promise<void>;
  onRetargetCharacter3DClip: (input: RetargetCharacter3DClipInput) => Promise<Character3DRetargetingReport>;
  onRunValidation: (input: RunVisualConsistencyInput) => Promise<VisualConsistencyRunRecord>;
  onReviewVersion: (input: ReviewAnimationVersionInput) => Promise<void>;
  onPlanUnityImport: (input: PlanUnityImportInput) => Promise<UnityAssetImportRecord>;
  onApproveUnityImport: (input: ApproveUnityImportInput) => Promise<UnityAssetImportRecord>;
  onRollbackUnityImport: (input: RollbackUnityImportInput) => Promise<{
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
  }>;
  onLoadLineage: (projectId: string, assetVersionId: string) => Promise<AssetLineageManifest>;
  onUpdateBudget: (input: UpdateAnimationBudgetInput) => Promise<void>;
  onOpenHelpTopic: (topicId: string) => void;
  onSwitchToArtDirection: () => void;
  loadingState?: DeferredCacheStatus;
  loadError?: string | null;
  onRetryLoad?: () => Promise<void> | void;
}

const PRESETS: AnimationPresetName[] = [
  'idle',
  'walk',
  'run',
  'attack',
  'jump',
  'fall',
  'hit',
  'death',
  'interaction',
  'custom',
];

const FIXTURE_SCENARIOS: Array<{
  value: NonNullable<CreateAnimationTaskInput['fixtureScenario']>;
  label: string;
  description: string;
}> = [
  { value: 'compliant', label: 'Compliant Reference Match', description: 'Follows palette, silhouette, alignment & alpha rules.' },
  { value: 'palette_deviation', label: 'Color Palette Deviation', description: 'Intentional off-palette magenta shift for validator testing.' },
  { value: 'silhouette_deviation', label: 'Silhouette / Proportion Deviation', description: 'Intentional shape/proportion drift from reference.' },
  { value: 'frame_alignment_drift', label: 'Frame Alignment & Scale Drift', description: 'Intentional ground baseline jitter & scale wobble across frames.' },
  { value: 'technical_defect', label: 'Technical Defect (Blocks Approval)', description: 'Opaque background + corrupted frame to verify hard approval block.' },
];

const SKELETAL_FIXTURE_SCENARIOS: Array<{
  value: SkeletalFixtureScenario;
  label: string;
  description: string;
}> = [
  { value: 'compliant', label: 'Compliant 2D Skeletal Rig', description: 'Acyclic humanoid bone hierarchy, bound RGBA layers, valid joint limits & keyframes.' },
  { value: 'bone_cycle_defect', label: 'Bone Cycle Defect (Blocks Approval)', description: 'Intentional cyclic bone parent reference to verify topology validator block.' },
  { value: 'orphan_bone_defect', label: 'Orphan Bone / Layer Defect (Blocks Approval)', description: 'Intentional missing bone reference on layers/keyframes to verify hard block.' },
  { value: 'corrupted_layer_defect', label: 'Corrupted Layer PNG Defect (Blocks Approval)', description: 'Intentional corrupted PNG bytes in a character layer file.' },
  { value: 'palette_deviation', label: 'Off-Palette Layer Deviation', description: 'Intentional off-palette layer tint for visual consistency validator testing.' },
];

const CHARACTER_3D_FIXTURE_SCENARIOS: Array<{
  value: Character3DFixtureScenario;
  label: string;
  description: string;
}> = [
  { value: 'compliant', label: 'Compliant 3D Character Motion', description: 'Acyclic 3D skeleton, complete Unity Humanoid/Generic bone map, consistent root motion & keyframes.' },
  { value: 'bone_cycle_defect', label: '3D Bone Cycle Defect (Blocks Approval)', description: 'Intentional cyclic parent reference in 3D skeleton to verify topology validator block.' },
  { value: 'missing_humanoid_bones_defect', label: 'Missing Mandatory Humanoid Bones (Blocks Approval)', description: 'Omits mandatory Unity Mecanim Humanoid slots (LeftFoot/RightHand) to verify hard block.' },
  { value: 'retargeting_mismatch_defect', label: 'Retargeting Unmapped Bone Defect (Blocks Approval)', description: 'Injects motion tracks targeting non-existent skeleton bones to verify compatibility gate.' },
  { value: 'root_motion_drift_defect', label: 'Root Motion XZ Drift Defect (Blocks Approval)', description: 'Injects illegal XZ root drift while rootMotionMode is in_place.' },
];

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'PASS':
    case 'COMPLETED':
    case 'approved':
    case 'imported':
    case 'VERIFIED':
      return 'bg-emerald-950/60 text-emerald-300 border-emerald-800/70';
    case 'WARNING':
    case 'AWAITING_APPROVAL':
    case 'AWAITING_REVIEW':
    case 'awaiting_approval':
    case 'pending_review':
    case 'LIMITED':
    case 'NON_PRODUCTION_TEST_FIXTURE':
      return 'bg-amber-950/60 text-amber-300 border-amber-800/70';
    case 'FAIL':
    case 'FAILED':
    case 'BLOCKED':
    case 'COST_LIMIT_REACHED':
    case 'BLOCKED_BY_MISSING_CREDENTIALS':
    case 'rejected':
      return 'bg-red-950/60 text-red-300 border-red-800/70';
    case 'UNVERIFIED':
    case 'CANCELLED':
    case 'rolled_back':
    case 'NOT_APPLICABLE':
    default:
      return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
}

function checkStatusExplanation(status: VisualConsistencyCheckStatus): string {
  switch (status) {
    case 'PASS':
      return 'Measured on-disk metric satisfied rule.';
    case 'WARNING':
      return 'Deviation detected; visible for human review.';
    case 'FAIL':
      return 'Mandatory criterion failed; blocks automatic approval.';
    case 'NOT_APPLICABLE':
      return 'Criterion does not apply to this profile or reference setup.';
    case 'UNVERIFIED':
      return 'Cannot be reliably automated; requires human artistic review.';
  }
}

export function AnimationStudioWorkspace({
  project,
  artDirectionWorkspace,
  workspace,
  activeMemberId,
  onRefresh,
  onCreateProject,
  onCreateTask,
  onApproveJob,
  onCancelJob,
  onReplayProcessing,
  onCreateFrameRevision,
  onCreateSkeletalClipRevision,
  onCreateCharacter3DClipRevision,
  onRetargetCharacter3DClip,
  onRunValidation,
  onReviewVersion,
  onPlanUnityImport,
  onApproveUnityImport,
  onRollbackUnityImport,
  onLoadLineage,
  onUpdateBudget,
  onOpenHelpTopic,
  onSwitchToArtDirection,
  loadingState,
  loadError,
  onRetryLoad,
}: AnimationStudioWorkspaceProps) {
  const [subTab, setSubTab] = useState<AnimationStudioSubTab>('dashboard');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  const actorId = resolveActiveActorMemberId(activeMemberId);

  // --- Create Animation Project Form ---
  const [projName, setProjName] = useState('Hero Locomotion & Combat Pack');
  const [projDesc, setProjDesc] = useState('2D Frame-by-Frame, 2D Skeletal, and 3D Character animations bound to approved Project Art Direction.');
  const [projUnityDir, setProjUnityDir] = useState('Assets/Art/Animations/Hero');

  // --- Create Animation Task Form ---
  const [selectedAnimProjId, setSelectedAnimProjId] = useState('');
  const [selectedContractId, setSelectedContractId] = useState('');
  const [taskTitle, setTaskTitle] = useState('Hero Walk Cycle 2D');
  const [animationType, setAnimationType] = useState<AnimationType>('2d_frame_by_frame');
  const [presetName, setPresetName] = useState<AnimationPresetName>('walk');
  const [providerId, setProviderId] = useState('local_test_fixture_2d');
  const [fixtureScenario, setFixtureScenario] = useState<NonNullable<CreateAnimationTaskInput['fixtureScenario']>>('compliant');
  const [skeletalFixtureScenario, setSkeletalFixtureScenario] = useState<SkeletalFixtureScenario>('compliant');
  const [character3dFixtureScenario, setCharacter3dFixtureScenario] = useState<Character3DFixtureScenario>('compliant');
  const [rigType3d, setRigType3d] = useState<Character3DRigType>('humanoid');
  const [rootMotionMode3d, setRootMotionMode3d] = useState<Character3DRootMotionMode>('in_place');
  const [durationSec3d, setDurationSec3d] = useState(1.2);
  const [frameCount, setFrameCount] = useState(6);
  const [fps, setFps] = useState(12);
  const [widthPx, setWidthPx] = useState(64);
  const [heightPx, setHeightPx] = useState(64);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [taskCostLimit, setTaskCostLimit] = useState('1.00');

  // --- Review & Timeline Player State ---
  const [selectedVersionId, setSelectedVersionId] = useState('');
  const [compareVersionId, setCompareVersionId] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentFrameIdx, setCurrentFrameIdx] = useState(0);
  const [previewFps, setPreviewFps] = useState(12);
  const [previewLoop, setPreviewLoop] = useState(true);
  const [previewZoom, setPreviewZoom] = useState<1 | 2 | 3 | 4>(3);
  const [showCheckerboard, setShowCheckerboard] = useState(true);
  const [showBoneOverlay, setShowBoneOverlay] = useState(true);
  const [skeletalTimeSec, setSkeletalTimeSec] = useState(0);
  const [char3dTimeSec, setChar3dTimeSec] = useState(0);
  const [show3DGrid, setShow3DGrid] = useState(true);
  const [show3DRootTrail, setShow3DRootTrail] = useState(true);
  const [reviewNote, setReviewNote] = useState('');

  // --- Frame Revision Form ---
  const [revOffsetX, setRevOffsetX] = useState(0);
  const [revOffsetY, setRevOffsetY] = useState(-2);
  const [revTintHex, setRevTintHex] = useState('');
  const [revNote, setRevNote] = useState('Corrected foot contact baseline alignment.');

  // --- 2D Skeletal Keyframe Motion Editor Form ---
  const [skelEditBoneId, setSkelEditBoneId] = useState('arm_r');
  const [skelEditTimeSec, setSkelEditTimeSec] = useState(0.25);
  const [skelEditRotDeg, setSkelEditRotDeg] = useState(22);
  const [skelEditOffsetX, setSkelEditOffsetX] = useState(0);
  const [skelEditOffsetY, setSkelEditOffsetY] = useState(0);
  const [skelEditEasing, setSkelEditEasing] = useState<'linear' | 'ease_in_out' | 'step'>('ease_in_out');
  const [skelEditNote, setSkelEditNote] = useState('Refined limb swing keyframe pose.');

  // --- 3D Character Keyframe & Root Motion Editor + Retargeting Form ---
  const [char3dEditBoneId, setChar3dEditBoneId] = useState('right_upper_arm');
  const [char3dEditTimeSec, setChar3dEditTimeSec] = useState(0.3);
  const [char3dEditRotX, setChar3dEditRotX] = useState(-25);
  const [char3dEditRotY, setChar3dEditRotY] = useState(0);
  const [char3dEditRotZ, setChar3dEditRotZ] = useState(12);
  const [char3dEditRootMotionMode, setChar3dEditRootMotionMode] = useState<Character3DRootMotionMode>('in_place');
  const [char3dEditEasing, setChar3dEditEasing] = useState<'linear' | 'ease_in_out' | 'step'>('ease_in_out');
  const [char3dEditNote, setChar3dEditNote] = useState('Adjusted 3D limb rotation and root motion profile.');
  const [retargetTargetRigType, setRetargetTargetRigType] = useState<Character3DRigType>('humanoid');
  const [retargetNote, setRetargetNote] = useState('Verified retargeting compatibility onto target skeleton.');
  const [lastRetargetReport, setLastRetargetReport] = useState<Character3DRetargetingReport | null>(null);

  // --- Operation Replay Form ---
  const [replayWidth, setReplayWidth] = useState(64);
  const [replayHeight, setReplayHeight] = useState(64);
  const [replayFps, setReplayFps] = useState(12);
  const [replayBgHex, setReplayBgHex] = useState('');

  // --- Lineage State ---
  const [lineageVersionId, setLineageVersionId] = useState('');
  const [lineageManifest, setLineageManifest] = useState<AssetLineageManifest | null>(null);
  const [lineageLoading, setLineageLoading] = useState(false);

  // --- Unity 2D Export Form ---
  const [unityVersionId, setUnityVersionId] = useState('');
  const [unityDestDir, setUnityDestDir] = useState('Assets/Art/Animations/Hero');
  const [unityPpu, setUnityPpu] = useState(32);
  const [unityFilterMode, setUnityFilterMode] = useState<'Point' | 'Bilinear' | 'Trilinear'>('Point');
  const [unityFps, setUnityFps] = useState(12);
  const [unityLoopTime, setUnityLoopTime] = useState(true);
  const [overwriteConfirmMap, setOverwriteConfirmMap] = useState<Record<string, boolean>>({});
  const [lastRollbackSummary, setLastRollbackSummary] = useState<{
    importId: string;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
  } | null>(null);

  // --- Cost Budget Form ---
  const [perJobLimit, setPerJobLimit] = useState('2.50');
  const [projectBudgetLimit, setProjectBudgetLimit] = useState('25.00');
  const [userQuotaLimit, setUserQuotaLimit] = useState('');
  const [warningThresholdPct, setWarningThresholdPct] = useState('80');

  const approvedContracts = useMemo(
    () => (artDirectionWorkspace?.contracts ?? []).filter((c) => c.approvalStatus === 'approved'),
    [artDirectionWorkspace],
  );

  const versions = workspace?.versions ?? [];
  const approvedVersions = useMemo(
    () => versions.filter((v) => v.reviewStatus === 'approved'),
    [versions],
  );

  // Keep defaults synchronized with workspace updates
  useEffect(() => {
    if (workspace?.animationProjects.length && !selectedAnimProjId) {
      setSelectedAnimProjId(workspace.animationProjects[0].id);
    }
  }, [workspace?.animationProjects, selectedAnimProjId]);

  useEffect(() => {
    if (approvedContracts.length && !approvedContracts.some((c) => c.id === selectedContractId)) {
      setSelectedContractId(approvedContracts[0].id);
    }
  }, [approvedContracts, selectedContractId]);

  useEffect(() => {
    if (versions.length && !versions.some((v) => v.id === selectedVersionId)) {
      setSelectedVersionId(versions[0].id);
      setPreviewFps(versions[0].fps);
      setReplayWidth(versions[0].widthPx);
      setReplayHeight(versions[0].heightPx);
      setReplayFps(versions[0].fps);
    }
    if (versions.length && !versions.some((v) => v.id === lineageVersionId)) {
      setLineageVersionId(versions[0].id);
    }
  }, [versions, selectedVersionId, lineageVersionId]);

  useEffect(() => {
    if (approvedVersions.length && !approvedVersions.some((v) => v.id === unityVersionId)) {
      setUnityVersionId(approvedVersions[0].id);
    }
  }, [approvedVersions, unityVersionId]);

  useEffect(() => {
    if (workspace?.budget) {
      setPerJobLimit(workspace.budget.perJobLimitUsd.toFixed(2));
      setProjectBudgetLimit(workspace.budget.projectBudgetLimitUsd.toFixed(2));
      setUserQuotaLimit(workspace.budget.userQuotaLimitUsd != null ? workspace.budget.userQuotaLimitUsd.toFixed(2) : '');
      setWarningThresholdPct(String(workspace.budget.warningThresholdPct));
    }
  }, [workspace?.budget]);

  const selectedVersion: AnimationAssetVersionRecord | null = useMemo(
    () => versions.find((v) => v.id === selectedVersionId) ?? null,
    [versions, selectedVersionId],
  );

  const selectedRig: Skeletal2DRigRecord | null = useMemo(() => {
    if (!selectedVersion || !workspace?.skeletalRigs) return null;
    return workspace.skeletalRigs.find((r) => r.assetVersionId === selectedVersion.id) ?? null;
  }, [selectedVersion, workspace?.skeletalRigs]);

  const selectedClip: Skeletal2DClipRecord | null = useMemo(() => {
    if (!selectedVersion || !workspace?.skeletalClips) return null;
    return workspace.skeletalClips.find((c) => c.assetVersionId === selectedVersion.id) ?? null;
  }, [selectedVersion, workspace?.skeletalClips]);

  const selectedSkeleton3d: Character3DSkeletonRecord | null = useMemo(() => {
    if (!selectedVersion || !workspace?.skeletons3d) return null;
    return workspace.skeletons3d.find((s) => s.assetVersionId === selectedVersion.id) ?? null;
  }, [selectedVersion, workspace?.skeletons3d]);

  const selectedClip3d: Character3DMotionClipRecord | null = useMemo(() => {
    if (!selectedVersion || !workspace?.motionClips3d) return null;
    return workspace.motionClips3d.find((c) => c.assetVersionId === selectedVersion.id) ?? null;
  }, [selectedVersion, workspace?.motionClips3d]);

  const unitySelectedRig: Skeletal2DRigRecord | null = useMemo(() => {
    if (!unityVersionId || !workspace?.skeletalRigs) return null;
    return workspace.skeletalRigs.find((r) => r.assetVersionId === unityVersionId) ?? null;
  }, [unityVersionId, workspace?.skeletalRigs]);

  const unitySelectedSkeleton3d: Character3DSkeletonRecord | null = useMemo(() => {
    if (!unityVersionId || !workspace?.skeletons3d) return null;
    return workspace.skeletons3d.find((s) => s.assetVersionId === unityVersionId) ?? null;
  }, [unityVersionId, workspace?.skeletons3d]);

  const unitySelectedClip3d: Character3DMotionClipRecord | null = useMemo(() => {
    if (!unityVersionId || !workspace?.motionClips3d) return null;
    return workspace.motionClips3d.find((c) => c.assetVersionId === unityVersionId) ?? null;
  }, [unityVersionId, workspace?.motionClips3d]);

  const compareVersion: AnimationAssetVersionRecord | null = useMemo(
    () => versions.find((v) => v.id === compareVersionId) ?? null,
    [versions, compareVersionId],
  );

  const latestValidationForSelected: VisualConsistencyRunRecord | null = useMemo(() => {
    if (!selectedVersion || !workspace) return null;
    return workspace.validationRuns.find((r) => r.assetVersionId === selectedVersion.id) ?? null;
  }, [selectedVersion, workspace]);

  // Auto-select compatible provider when animationType changes
  useEffect(() => {
    const providers = workspace?.providers ?? [];
    if (providers.length === 0) return;
    const current = providers.find((p) => p.providerId === providerId);
    if (animationType === '3d_character') {
      if (!current || !current.supportedAnimationTypes.includes('3d_character') || !current.supportsStructured3DMotion) {
        const preferred =
          providers.find((p) => p.providerId === 'local_motion_3d_authoring') ??
          providers.find((p) => p.supportedAnimationTypes.includes('3d_character') && p.supportsStructured3DMotion);
        if (preferred) setProviderId(preferred.providerId);
      }
      if (fps < 24) setFps(30);
    } else if (animationType === '2d_skeletal') {
      if (!current || !current.supportedAnimationTypes.includes('2d_skeletal') || !current.supportsStructuredSkeletalRig) {
        const preferred =
          providers.find((p) => p.providerId === 'local_skeletal_2d_authoring') ??
          providers.find((p) => p.supportedAnimationTypes.includes('2d_skeletal') && p.supportsStructuredSkeletalRig);
        if (preferred) setProviderId(preferred.providerId);
      }
    } else if (animationType === '2d_frame_by_frame') {
      if (!current || !current.supportedAnimationTypes.includes('2d_frame_by_frame')) {
        const preferred =
          providers.find((p) => p.providerId === 'local_test_fixture_2d') ??
          providers.find((p) => p.supportedAnimationTypes.includes('2d_frame_by_frame'));
        if (preferred) setProviderId(preferred.providerId);
      }
    }
  }, [animationType, providerId, workspace?.providers, fps]);

  // Keep keyframe editor default bone synchronized with selectedRig / selectedSkeleton3d
  useEffect(() => {
    if (selectedRig && selectedRig.bones.length > 0 && !selectedRig.bones.some((b) => b.boneId === skelEditBoneId)) {
      setSkelEditBoneId(selectedRig.bones[1]?.boneId ?? selectedRig.bones[0].boneId);
    }
  }, [selectedRig, skelEditBoneId]);

  useEffect(() => {
    if (selectedSkeleton3d && selectedSkeleton3d.bones.length > 0) {
      if (!selectedSkeleton3d.bones.some((b) => b.boneId === char3dEditBoneId)) {
        setChar3dEditBoneId(selectedSkeleton3d.bones[1]?.boneId ?? selectedSkeleton3d.bones[0].boneId);
      }
      setRetargetTargetRigType(selectedSkeleton3d.rigType);
    }
    if (selectedClip3d) {
      setChar3dEditRootMotionMode(selectedClip3d.rootMotionMode);
      setLastRetargetReport(selectedClip3d.retargetingReport);
    }
  }, [selectedSkeleton3d, selectedClip3d, char3dEditBoneId]);

  // Frame / Skeletal / 3D Character playback timer
  useEffect(() => {
    if (!isPlaying || !selectedVersion) return;
    if (selectedSkeleton3d && selectedClip3d) {
      const stepSec = 1 / Math.max(1, previewFps);
      const intervalMs = Math.max(25, Math.round(stepSec * 1000));
      const maxDur = Math.max(0.1, selectedClip3d.durationSec);
      const timer = setInterval(() => {
        let shouldStop = false;
        setChar3dTimeSec((prev) => {
          const next = Number((prev + stepSec).toFixed(3));
          if (next > maxDur) {
            if (previewLoop) return 0;
            shouldStop = true;
            return maxDur;
          }
          return next;
        });
        if (shouldStop) {
          queueMicrotask(() => setIsPlaying(false));
        }
      }, intervalMs);
      return () => clearInterval(timer);
    }
    if (selectedRig && selectedClip) {
      const stepSec = 1 / Math.max(1, previewFps);
      const intervalMs = Math.max(30, Math.round(stepSec * 1000));
      const maxDur = Math.max(0.1, selectedClip.durationSec);
      const timer = setInterval(() => {
        let shouldStop = false;
        setSkeletalTimeSec((prev) => {
          const next = Number((prev + stepSec).toFixed(3));
          if (next > maxDur) {
            if (previewLoop) return 0;
            shouldStop = true;
            return maxDur;
          }
          return next;
        });
        if (shouldStop) {
          queueMicrotask(() => setIsPlaying(false));
        }
      }, intervalMs);
      return () => clearInterval(timer);
    }
    if (selectedVersion.frames.length <= 1) return;
    const intervalMs = Math.max(40, Math.round(1000 / Math.max(1, previewFps)));
    const timer = setInterval(() => {
      let shouldStop = false;
      setCurrentFrameIdx((prev) => {
        const next = prev + 1;
        if (next >= selectedVersion.frames.length) {
          if (previewLoop) return 0;
          shouldStop = true;
          return prev;
        }
        return next;
      });
      if (shouldStop) {
        queueMicrotask(() => setIsPlaying(false));
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }, [isPlaying, selectedVersion, selectedRig, selectedClip, selectedSkeleton3d, selectedClip3d, previewFps, previewLoop]);

  useEffect(() => {
    setCurrentFrameIdx(0);
    setSkeletalTimeSec(0);
    setChar3dTimeSec(0);
    setIsPlaying(false);
  }, [selectedVersionId]);

  // Auto-load lineage when Lineage tab is active or version changes
  useEffect(() => {
    if (subTab !== 'lineage' || !project || !lineageVersionId) return;
    let active = true;
    setLineageLoading(true);
    onLoadLineage(project.id, lineageVersionId)
      .then((manifest) => {
        if (active) setLineageManifest(manifest);
      })
      .catch((err) => {
        if (active) setLocalError(err instanceof Error ? err.message : 'Failed to load asset lineage.');
      })
      .finally(() => {
        if (active) setLineageLoading(false);
      });
    return () => {
      active = false;
    };
  }, [subTab, project, lineageVersionId, onLoadLineage]);

  const runAction = async (fn: () => Promise<void>, successMsg?: string) => {
    setBusy(true);
    setLocalError(null);
    setLocalSuccess(null);
    try {
      await fn();
      if (successMsg) setLocalSuccess(successMsg);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportManifestJson = () => {
    if (!lineageManifest) return;
    const blob = new Blob([JSON.stringify(lineageManifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lineage_${lineageManifest.asset.assetId}_rev${lineageManifest.asset.revisionNumber}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setLocalSuccess('Exported Asset Lineage Manifest JSON (private prompts & credentials redacted).');
  };

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0e1116] text-slate-400 text-sm p-6">
        Select or register a project to open the Animation Art Studio.
      </div>
    );
  }

  if (!workspace || !artDirectionWorkspace) {
    const triggerRetry = () => {
      void (onRetryLoad ? onRetryLoad() : onRefresh());
    };
    if (loadingState === 'error') {
      return (
        <div
          role="alert"
          className="flex-1 flex flex-col items-center justify-center gap-3 bg-[#0e1116] text-slate-300 text-sm p-8"
        >
          <AlertTriangle className="w-6 h-6 text-amber-400" aria-hidden="true" />
          <div className="text-center max-w-md space-y-1">
            <p className="font-medium text-slate-100">Unable to load Animation Art Studio</p>
            <p className="text-xs text-slate-400">
              {loadError || 'An unexpected error occurred while retrieving Animation Studio and Art Direction contracts.'}
            </p>
          </div>
          <button
            type="button"
            onClick={triggerRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1f293d] text-slate-100 border border-[#2f3b52] rounded hover:bg-[#27344d]"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry Load
          </button>
        </div>
      );
    }

    const isLoading = loadingState === 'loading' || loadingState === 'stale';
    return (
      <div
        role="status"
        aria-busy={isLoading}
        className="flex-1 flex flex-col items-center justify-center gap-3 bg-[#0e1116] text-slate-400 text-sm p-8"
      >
        <Film className={`w-6 h-6 text-blue-400 ${isLoading ? 'animate-pulse' : ''}`} aria-hidden="true" />
        <p className="text-slate-200 font-medium">
          {isLoading
            ? 'Loading Animation Art Studio & approved Art Direction contracts...'
            : 'Preparing Animation Art Studio...'}
        </p>
        <p className="text-xs text-slate-500">
          Synchronizing animation pipelines, visual validation rules, and approved contracts for {project.name}.
        </p>
        {!isLoading && (
          <button
            type="button"
            onClick={triggerRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1f293d] text-slate-100 border border-[#2f3b52] rounded hover:bg-[#27344d]"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Load Workspace
          </button>
        )}
      </div>
    );
  }

  const budget = workspace?.budget;
  const activeFrame = selectedVersion?.frames[currentFrameIdx] ?? selectedVersion?.frames[0] ?? null;
  const compareFrame =
    compareVersion?.frames[Math.min(currentFrameIdx, Math.max(0, (compareVersion?.frames.length ?? 1) - 1))] ?? null;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116] text-slate-200 overflow-hidden">
      {/* Header Bar */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Film className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <h1 className="text-sm font-semibold text-slate-100 truncate">Animation Art Studio</h1>
          <span className="px-2 py-0.5 text-[11px] font-mono rounded border bg-blue-950/50 text-blue-300 border-blue-800/60 shrink-0">
            2D Frame + 2D Skeletal + 3D Character Active
          </span>
          <ContextualHelp
            title="Animation Art Studio (Global Phase 6)"
            explanation="Produces 2D Frame-by-Frame sprite animations, structured 2D Skeletal rigs/clips, and 3D Character Motion clips (Humanoid & Generic skeletons, 3D keyframes, root motion, retargeting checks, and Unity .anim YAML export) bound to an approved Project Art Direction Contract. Every job requires explicit human approval, validation, and explicit Unity import approval with pre-import backups."
            warning="VFX & Environment (Module D) remains Planned / Not yet implemented (Global Phase 7) and returns HTTP 501. Native binary .fbx files are NOT fabricated, and Reference-Video-to-Motion is disabled until a verified external provider is configured. Test fixture providers are NON-PRODUCTION."
            helpTopicId="chapter-g"
            onOpenHelpTopic={onOpenHelpTopic}
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction(onRefresh, 'Refreshed Animation Studio workspace.')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-300 hover:text-white bg-[#1a202c] border border-[#2a3346] rounded transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-tab Navigation */}
      <ScrollableTabBar
        ariaLabel="Animation Studio sections"
        activeTab={subTab}
        onSelectTab={setSubTab}
        className="px-4 py-1.5 bg-[#11151d] border-b border-[#252d3d]"
        tabClassName="px-2.5 py-1.5 text-xs font-medium rounded"
        tabs={[
          { id: 'dashboard', label: 'Dashboard', icon: Layers },
          { id: 'create', label: 'Create & Jobs', icon: Sparkles },
          { id: 'review', label: 'Review & Timeline', icon: Play },
          { id: 'validation', label: 'Consistency Validation', icon: ShieldCheck },
          { id: 'lineage', label: 'Lineage & History', icon: GitBranch },
          { id: 'unity_export', label: 'Unity Export', icon: FolderOutput },
          { id: 'providers', label: 'Providers & Budgets', icon: DollarSign },
        ]}
      />

      {/* Feedback Banner */}
      {(localError || localSuccess) && (
        <div
          role={localError ? 'alert' : 'status'}
          className={`px-4 py-2 text-xs border-b flex items-center justify-between gap-2 shrink-0 ${
            localError
              ? 'bg-red-950/60 border-red-900/70 text-red-200'
              : 'bg-emerald-950/50 border-emerald-900/70 text-emerald-200'
          }`}
        >
          <span className="truncate">{localError ?? localSuccess}</span>
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              setLocalSuccess(null);
            }}
            className="text-[11px] opacity-80 hover:opacity-100 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-tab Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* ================= 1. DASHBOARD ================= */}
        {subTab === 'dashboard' && (
          <div className="space-y-4">
            {/* KPI Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
              {[
                { label: 'Animation Projects', value: workspace?.animationProjects.length ?? 0 },
                { label: 'Animation Tasks', value: workspace?.tasks.length ?? 0 },
                {
                  label: 'Pending Approvals',
                  value: (workspace?.jobs ?? []).filter((j) => j.status === 'AWAITING_APPROVAL').length,
                },
                { label: 'Asset Revisions', value: workspace?.versions.length ?? 0 },
                {
                  label: 'Unity Imports',
                  value: (workspace?.unityImports ?? []).filter((i) => i.approvalStatus === 'imported').length,
                },
                {
                  label: 'Budget Used / Limit',
                  value: budget
                    ? `$${budget.totalActualUsd.toFixed(2)} / $${budget.projectBudgetLimitUsd.toFixed(2)}`
                    : '$0.00',
                },
              ].map((kpi) => (
                <div key={kpi.label} className="p-3 bg-[#141821] border border-[#252d3d] rounded-md">
                  <div className="text-[11px] text-slate-400">{kpi.label}</div>
                  <div className="text-base font-semibold font-mono text-slate-100 mt-1">{kpi.value}</div>
                </div>
              ))}
            </div>

            {/* 4 Animation Module Availability Matrix */}
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Animation Category Modules (Truthful Availability)
                  </h2>
                  <ContextualHelp
                    title="Four Animation Categories"
                    explanation="All four animation categories are represented in the architecture. 2D Frame-by-Frame, 2D Skeletal Animation, and 3D Character Animation (Unity .anim YAML + Rig JSON) are Available with limitations. VFX & Environment remains honestly marked Planned / Not yet implemented and returns HTTP 501 if requested."
                    helpTopicId="chapter-g"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {(workspace?.moduleAvailability ?? []).map((mod) => {
                  const isAvailable = mod.status === 'Available with limitations';
                  return (
                    <div
                      key={mod.animationType}
                      className={`p-3 rounded border space-y-1.5 ${
                        isAvailable
                          ? 'bg-[#101826] border-blue-800/60'
                          : 'bg-[#10131a] border-[#252d3d] opacity-80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100">{mod.label}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                            isAvailable
                              ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800/70'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {mod.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">{mod.notes}</p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Create Animation Project + Existing Projects */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Create Animation Project
                </h2>
                <div className="space-y-2.5 text-xs">
                  <div>
                    <label className="block text-slate-400 mb-1">Animation Project Name</label>
                    <input
                      type="text"
                      value={projName}
                      onChange={(e) => setProjName(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Description</label>
                    <textarea
                      rows={2}
                      value={projDesc}
                      onChange={(e) => setProjDesc(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Default Unity Target Directory</label>
                    <input
                      type="text"
                      value={projUnityDir}
                      onChange={(e) => setProjUnityDir(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || !projName.trim()}
                    onClick={() =>
                      runAction(
                        () =>
                          onCreateProject({
                            projectId: project.id,
                            actorMemberId: actorId,
                            name: projName.trim(),
                            description: projDesc.trim(),
                            unityTargetDir: projUnityDir.trim(),
                          }),
                        `Created Animation Project "${projName.trim()}".`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Create Animation Project
                  </button>
                </div>
              </div>

              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Registered Animation Projects ({workspace?.animationProjects.length ?? 0})
                </h2>
                {!workspace?.animationProjects.length ? (
                  <p className="text-xs text-slate-400">
                    No animation projects yet. Create one on the left to begin staging 2D Frame-by-Frame animation tasks.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {workspace.animationProjects.map((ap) => (
                      <div key={ap.id} className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-100">{ap.name}</span>
                          <span className="text-[11px] font-mono text-slate-400">
                            Art Bible v{ap.defaultArtBibleVersion ?? '—'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">{ap.description}</p>
                        <div className="text-[11px] font-mono text-slate-500">Unity Target: {ap.unityTargetDir}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= 2. CREATE & JOBS ================= */}
        {subTab === 'create' && (
          <div className="space-y-4">
            {approvedContracts.length === 0 && (
              <div className="p-3 bg-amber-950/40 border border-amber-800/70 rounded-md flex items-center justify-between gap-3 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                  <span>
                    An approved Project Art Direction Contract is mandatory before creating an Animation Task. Approve an Art Bible and compile/approve a Contract in Art Direction first.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onSwitchToArtDirection}
                  className="px-2.5 py-1 bg-amber-800/60 hover:bg-amber-700/60 text-amber-100 rounded shrink-0"
                >
                  Open Art Direction
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {/* Create Animation Task Form */}
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Stage New Animation Task (Human Approval Required)
                  </h2>
                  <ContextualHelp
                    title="Contract-Bound Animation Tasks"
                    explanation="Creating a task stages a generation job in AWAITING_APPROVAL. No cloud request or fixture run executes until a human team member explicitly clicks Approve & Execute."
                    warning="Agents and reviewers cannot approve generation jobs. Duplicate idempotency keys are deduplicated instead of submitting duplicate paid jobs."
                    helpTopicId="chapter-g"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-slate-400 mb-1">Animation Project</label>
                    <select
                      value={selectedAnimProjId}
                      onChange={(e) => setSelectedAnimProjId(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      <option value="">Select Animation Project...</option>
                      {(workspace?.animationProjects ?? []).map((ap) => (
                        <option key={ap.id} value={ap.id}>
                          {ap.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1">Approved Art Direction Contract</label>
                    <select
                      value={selectedContractId}
                      onChange={(e) => setSelectedContractId(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      <option value="">Select Approved Contract...</option>
                      {approvedContracts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.assetId} (Art Bible v{c.artBibleVersion})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1">Task Title</label>
                    <input
                      type="text"
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1">Animation Category</label>
                    <select
                      value={animationType}
                      onChange={(e) => setAnimationType(e.target.value as AnimationType)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      <option value="2d_frame_by_frame">2D Frame-by-Frame (Available with limitations)</option>
                      <option value="2d_skeletal">2D Skeletal (Available with limitations)</option>
                      <option value="3d_character">3D Character (Available with limitations)</option>
                      <option value="vfx_environment" disabled>
                        VFX & Environment (Planned / Not yet implemented)
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1">
                      {animationType === '3d_character' ? '3D Text-to-Motion Preset' : '2D Motion Preset'}
                    </label>
                    <select
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value as AnimationPresetName)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      {PRESETS.map((p) => (
                        <option key={p} value={p}>
                          {p.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1">Generation Provider</label>
                    <select
                      value={providerId}
                      onChange={(e) => setProviderId(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      {(workspace?.providers ?? []).map((p) => {
                        const { selectable, suffix } = getAnimationProviderCompatibility(p, animationType);
                        return (
                          <option key={p.providerId} value={p.providerId} disabled={!selectable}>
                            {p.displayName} [{p.availability}]
                            {suffix}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {animationType === '2d_skeletal' && (
                  <div className="p-2.5 bg-blue-950/30 border border-blue-800/60 rounded space-y-1 text-[11px] text-blue-200">
                    <div className="font-semibold flex items-center gap-1.5">
                      <Bone className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                      Truthful Boundary: Raster Visual Assets vs. Structured Skeletal Rig Data
                    </div>
                    <p className="text-blue-200/85">
                      Cloud raster image/video models (such as Gemini Cloud Image) cannot emit structured bone hierarchies or keyframe rigs and are never misrepresented as skeletal data. Structured 2D Skeletal tasks use deterministic rig/clip authoring (<code className="font-mono">local_skeletal_2d_authoring</code>) or the non-production test fixture to produce verified layered PNGs, acyclic bones, joint limits, and <code className="font-mono">com.unity.2d.animation</code> export metadata.
                    </p>
                  </div>
                )}

                {animationType === '3d_character' && (
                  <div className="space-y-2.5">
                    <div className="p-2.5 bg-indigo-950/35 border border-indigo-800/60 rounded space-y-1.5 text-[11px] text-indigo-200">
                      <div className="font-semibold flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5">
                          <Box className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
                          Truthful 3D Motion & Export Disclosure (No Fabricated Binary .fbx)
                        </span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 bg-[#0e1116] border border-indigo-700/70 rounded">
                          Export: Unity .anim YAML + Rig JSON
                        </span>
                      </div>
                      <p className="text-indigo-200/85">
                        Generates structured 3D bone hierarchies, Humanoid/Generic bone mappings, Euler/Position keyframes, root-motion curves, and Unity <code className="font-mono">.anim</code> YAML + <code className="font-mono">_Unity3DAvatarSetup.json</code>. Native binary <code className="font-mono">.fbx</code> files are NOT fabricated. Motion retargeting compatibility is explicitly checked per skeleton — never assumed.
                      </p>
                      <div className="flex items-center justify-between pt-1 border-t border-indigo-900/60 text-[10px] font-mono text-amber-300">
                        <span>Reference-Video-to-Motion: Disabled (not supported by currently configured providers)</span>
                        <span>Cloud 3D Motion API: BLOCKED_BY_MISSING_CREDENTIALS</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label className="block text-slate-400 mb-1">Unity 3D Rig Type</label>
                        <select
                          value={rigType3d}
                          onChange={(e) => setRigType3d(e.target.value as Character3DRigType)}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                        >
                          <option value="humanoid">Humanoid (17-bone Mecanim Avatar, 15 required)</option>
                          <option value="generic">Generic (10-bone Quadruped Rig)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Root Motion Configuration</label>
                        <select
                          value={rootMotionMode3d}
                          onChange={(e) => setRootMotionMode3d(e.target.value as Character3DRootMotionMode)}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                        >
                          <option value="in_place">in_place (Zero XZ root drift)</option>
                          <option value="apply_root_motion">apply_root_motion (Root XZ translation)</option>
                          <option value="bake_into_pose">bake_into_pose (Baked root pose)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Duration (sec)</label>
                        <input
                          type="number"
                          step="0.1"
                          min={0.2}
                          max={10}
                          value={durationSec3d}
                          onChange={(e) => setDurationSec3d(Number(e.target.value))}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {providerId === 'local_test_fixture_3d' && animationType === '3d_character' && (
                  <div className="p-2.5 bg-amber-950/30 border border-amber-800/60 rounded space-y-2">
                    <div className="text-[11px] font-semibold text-amber-300">
                      NON-PRODUCTION 3D TEST FIXTURE ADAPTER SELECTED
                    </div>
                    <p className="text-[11px] text-amber-200/80">
                      Generates deterministic 3D skeletons & motion clips (including controlled Humanoid/topology/retargeting/root-motion defects) to verify 3D Validator blocking, immutable revisions, and Unity 3D export without claiming cloud AI generation.
                    </p>
                    <div>
                      <label className="block text-amber-200 mb-1">Controlled 3D Character Test Scenario</label>
                      <select
                        value={character3dFixtureScenario}
                        onChange={(e) => setCharacter3dFixtureScenario(e.target.value as Character3DFixtureScenario)}
                        className="w-full px-2 py-1.5 bg-[#0e1116] border border-amber-800/70 rounded text-slate-100"
                      >
                        {CHARACTER_3D_FIXTURE_SCENARIOS.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label} — {s.description}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {providerId === 'local_test_fixture_2d' && animationType === '2d_frame_by_frame' && (
                  <div className="p-2.5 bg-amber-950/30 border border-amber-800/60 rounded space-y-2">
                    <div className="text-[11px] font-semibold text-amber-300">
                      NON-PRODUCTION TEST FIXTURE ADAPTER SELECTED
                    </div>
                    <p className="text-[11px] text-amber-200/80">
                      Generates deterministic local RGBA PNG sprites to verify local processing, Visual Consistency Validator checks, Asset Lineage, and Unity 2D Import without claiming real cloud AI generation.
                    </p>
                    <div>
                      <label className="block text-amber-200 mb-1">Controlled Test Scenario</label>
                      <select
                        value={fixtureScenario}
                        onChange={(e) =>
                          setFixtureScenario(e.target.value as NonNullable<CreateAnimationTaskInput['fixtureScenario']>)
                        }
                        className="w-full px-2 py-1.5 bg-[#0e1116] border border-amber-800/70 rounded text-slate-100"
                      >
                        {FIXTURE_SCENARIOS.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label} — {s.description}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {providerId === 'local_test_fixture_2d' && animationType === '2d_skeletal' && (
                  <div className="p-2.5 bg-amber-950/30 border border-amber-800/60 rounded space-y-2">
                    <div className="text-[11px] font-semibold text-amber-300">
                      NON-PRODUCTION TEST FIXTURE ADAPTER (2D SKELETAL SCENARIOS)
                    </div>
                    <p className="text-[11px] text-amber-200/80">
                      Generates controlled 2D Skeletal rigs and layered PNGs (including intentional topology/layer defects) to verify Skeletal Validator blocking, immutable keyframe revisions, and Unity 2D Animation export without claiming cloud AI generation.
                    </p>
                    <div>
                      <label className="block text-amber-200 mb-1">Controlled 2D Skeletal Test Scenario</label>
                      <select
                        value={skeletalFixtureScenario}
                        onChange={(e) => setSkeletalFixtureScenario(e.target.value as SkeletalFixtureScenario)}
                        className="w-full px-2 py-1.5 bg-[#0e1116] border border-amber-800/70 rounded text-slate-100"
                      >
                        {SKELETAL_FIXTURE_SCENARIOS.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label} — {s.description}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">
                      {animationType === '3d_character' ? 'Preview Views' : 'Frames'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={32}
                      value={frameCount}
                      onChange={(e) => setFrameCount(Number(e.target.value))}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">FPS</label>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={fps}
                      onChange={(e) => setFps(Number(e.target.value))}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Width (px)</label>
                    <input
                      type="number"
                      min={16}
                      max={512}
                      value={widthPx}
                      onChange={(e) => setWidthPx(Number(e.target.value))}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Height (px)</label>
                    <input
                      type="number"
                      min={16}
                      max={512}
                      value={heightPx}
                      onChange={(e) => setHeightPx(Number(e.target.value))}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Job Limit ($)</label>
                    <input
                      type="number"
                      step="0.10"
                      min={0}
                      value={taskCostLimit}
                      onChange={(e) => setTaskCostLimit(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={loopEnabled}
                    onChange={(e) => setLoopEnabled(e.target.checked)}
                    className="rounded border-slate-600"
                  />
                  Looping cycle (enables loop continuity check in Visual Consistency Validator)
                </label>

                {(!selectedAnimProjId || !selectedContractId || !taskTitle.trim()) && (
                  <div className="p-2.5 bg-amber-950/35 border border-amber-800/60 rounded text-[11px] text-amber-200 space-y-1.5">
                    <div className="font-medium text-amber-300">Complete prerequisites before staging an animation task:</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-amber-200/90">
                      {!selectedAnimProjId && (
                        <li>
                          {(workspace?.animationProjects ?? []).length === 0
                            ? 'Create an Animation Project on the Dashboard tab first.'
                            : 'Select an Animation Project above.'}
                        </li>
                      )}
                      {!selectedContractId && (
                        <li>
                          {approvedContracts.length === 0
                            ? 'Compile and approve an Asset Production Contract in Art Direction first.'
                            : 'Select an Approved Art Direction Contract above.'}
                        </li>
                      )}
                      {!taskTitle.trim() && <li>Enter a descriptive Task Title.</li>}
                    </ul>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {(workspace?.animationProjects ?? []).length === 0 && (
                        <button
                          type="button"
                          onClick={() => setSubTab('dashboard')}
                          className="px-2 py-1 text-[11px] font-medium bg-[#141821] hover:bg-[#1d2534] border border-amber-700/70 text-amber-200 rounded"
                        >
                          Go to Dashboard
                        </button>
                      )}
                      {approvedContracts.length === 0 && onSwitchToArtDirection && (
                        <button
                          type="button"
                          onClick={onSwitchToArtDirection}
                          className="px-2 py-1 text-[11px] font-medium bg-[#141821] hover:bg-[#1d2534] border border-amber-700/70 text-amber-200 rounded"
                        >
                          Open Art Direction
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <button
                    type="button"
                    disabled={busy || !selectedAnimProjId || !selectedContractId || !taskTitle.trim()}
                    onClick={() =>
                      runAction(
                        () =>
                          onCreateTask({
                            projectId: project.id,
                            animationProjectId: selectedAnimProjId,
                            actorMemberId: actorId,
                            title: taskTitle.trim(),
                            animationType,
                            presetName,
                            contractId: selectedContractId,
                            providerId,
                            frameCount,
                            fps,
                            widthPx,
                            heightPx,
                            loopEnabled,
                            costLimitUsd: taskCostLimit ? Number(taskCostLimit) : null,
                            fixtureScenario:
                              providerId === 'local_test_fixture_2d' && animationType === '2d_frame_by_frame'
                                ? fixtureScenario
                                : undefined,
                            skeletalFixtureScenario:
                              providerId === 'local_test_fixture_2d' && animationType === '2d_skeletal'
                                ? skeletalFixtureScenario
                                : undefined,
                            rigType3d: animationType === '3d_character' ? rigType3d : undefined,
                            rootMotionMode3d: animationType === '3d_character' ? rootMotionMode3d : undefined,
                            durationSec3d: animationType === '3d_character' ? durationSec3d : undefined,
                            character3dFixtureScenario:
                              providerId === 'local_test_fixture_3d' && animationType === '3d_character'
                                ? character3dFixtureScenario
                                : undefined,
                          }),
                        'Staged animation task and job (awaiting explicit human approval).',
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium rounded"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    Stage Animation Task
                  </button>
                </div>
              </div>

              {/* Job Queue & Explicit Approval */}
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Generation Job Queue ({workspace?.jobs.length ?? 0})
                </h2>
                {!workspace?.jobs.length ? (
                  <p className="text-xs text-slate-400">No generation jobs staged yet.</p>
                ) : (
                  <div className="space-y-2.5 max-h-[460px] overflow-y-auto">
                    {workspace.jobs.map((job) => {
                      const task = workspace.tasks.find((t) => t.id === job.animationTaskId);
                      return (
                        <div key={job.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-100 truncate">
                                {task?.title ?? job.animationTaskId}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {job.providerId} · {job.modelId} · {job.id}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {job.isTestFixture && (
                                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded border bg-amber-950/60 text-amber-300 border-amber-800/70">
                                  TEST FIXTURE
                                </span>
                              )}
                              <span
                                className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${statusBadgeClass(job.status)}`}
                              >
                                {job.status}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400 font-mono">
                            <span>
                              Est Cost:{' '}
                              {job.estimatedCostUsd != null
                                ? `$${job.estimatedCostUsd.toFixed(2)} (${job.costEstimateStatus})`
                                : `Unavailable (${job.costEstimateStatus})`}
                            </span>
                            <span>Limit: {job.costLimitUsd != null ? `$${job.costLimitUsd.toFixed(2)}` : 'Project'}</span>
                            <span>Cancel State: {job.cancellationState}</span>
                          </div>

                          {job.errorDetails && (
                            <div className="p-2 bg-red-950/40 border border-red-900/60 rounded text-[11px] text-red-200">
                              {job.errorDetails}
                            </div>
                          )}

                          <div className="flex items-center gap-2 pt-1">
                            {job.status === 'AWAITING_APPROVAL' && (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        onApproveJob({
                                          projectId: project.id,
                                          jobId: job.id,
                                          actorMemberId: actorId,
                                          actorType: 'human',
                                          decision: 'approve',
                                        }),
                                      'Approved and executed animation job -> local processing & visual consistency validation complete.',
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  Approve & Execute
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        onApproveJob({
                                          projectId: project.id,
                                          jobId: job.id,
                                          actorMemberId: actorId,
                                          actorType: 'human',
                                          decision: 'reject',
                                          note: 'Rejected during human job review.',
                                        }),
                                      'Rejected animation job.',
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900/60 hover:bg-red-800/70 text-red-100 rounded border border-red-800/70"
                                >
                                  <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                  Reject
                                </button>
                              </>
                            )}
                            {job.status !== 'COMPLETED' && job.status !== 'CANCELLED' && job.status !== 'FAILED' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  runAction(
                                    () =>
                                      onCancelJob({
                                        projectId: project.id,
                                        jobId: job.id,
                                        actorMemberId: actorId,
                                        reason: 'Cancelled by user from Animation Studio.',
                                      }),
                                    'Cancelled animation job (local vs remote status recorded).',
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded border border-slate-700"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= 3. REVIEW & TIMELINE ================= */}
        {subTab === 'review' && (
          <div className="space-y-4">
            {versions.length === 0 ? (
              <div className="p-6 bg-[#141821] border border-[#252d3d] rounded-md text-xs text-slate-400">
                No processed animation asset versions yet. Stage and approve a 2D Frame-by-Frame, 2D Skeletal, or 3D Character task in the Create & Jobs tab first.
              </div>
            ) : (
              <>
                {/* Version Picker & Comparison Bar */}
                <div className="p-3 bg-[#141821] border border-[#252d3d] rounded-md flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-400">Active Revision:</span>
                    <select
                      value={selectedVersionId}
                      onChange={(e) => setSelectedVersionId(e.target.value)}
                      className="px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      {versions.map((v) => {
                        const skel3d = (workspace?.skeletons3d ?? []).find((s) => s.assetVersionId === v.id);
                        const skel2d = (workspace?.skeletalRigs ?? []).some((r) => r.assetVersionId === v.id);
                        const tag = skel3d ? `[3D ${skel3d.rigType}]` : skel2d ? '[2D Skeletal]' : '[2D Frame]';
                        return (
                          <option key={v.id} value={v.id}>
                            {v.assetId} · rev {v.revisionNumber} {tag} [{v.reviewStatus}] ({v.fps}fps)
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <ArrowRightLeft className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                    <span className="text-slate-400">Compare With:</span>
                    <select
                      value={compareVersionId}
                      onChange={(e) => setCompareVersionId(e.target.value)}
                      className="px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                    >
                      <option value="">None (Single View)</option>
                      {versions
                        .filter((v) => v.id !== selectedVersionId)
                        .map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.assetId} · rev {v.revisionNumber} [{v.reviewStatus}]
                          </option>
                        ))}
                    </select>
                  </div>
                  {selectedVersion && (
                    <span
                      className={`ml-auto px-2 py-0.5 text-[11px] font-mono rounded border ${statusBadgeClass(selectedVersion.reviewStatus)}`}
                    >
                      {selectedVersion.reviewStatus}
                    </span>
                  )}
                </div>

                {selectedVersion && (
                  <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                    {/* Interactive 3D Character / 2D Skeletal / 2D Frame Player */}
                    <div className="xl:col-span-2 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                      {selectedSkeleton3d && selectedClip3d ? (
                        <>
                          <div className="p-2 bg-indigo-950/35 border border-indigo-800/60 rounded flex flex-wrap items-center justify-between gap-2 text-[11px] text-indigo-200">
                            <div className="flex items-center gap-1.5">
                              <Box className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
                              <span className="font-semibold">
                                3D Character Motion ({selectedSkeleton3d.rigType.toUpperCase()})
                              </span>
                              <span className="font-mono text-indigo-300">
                                ({selectedSkeleton3d.motionSource} · root: {selectedClip3d.rootMotionMode})
                              </span>
                            </div>
                            <span
                              className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${
                                selectedClip3d.retargetingReport.compatible
                                  ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800/70'
                                  : 'bg-red-950/60 text-red-300 border-red-800/70'
                              }`}
                            >
                              Retargeting: {selectedClip3d.retargetingReport.compatible ? 'COMPATIBLE' : 'INCOMPATIBLE'} (
                              {selectedClip3d.retargetingReport.mappedBones.length} mapped /{' '}
                              {selectedClip3d.retargetingReport.unmappedAnimatedBones.length} unmapped)
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setIsPlaying((p) => !p)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded"
                              >
                                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                {isPlaying ? 'Pause' : 'Play'}
                              </button>
                              <span className="font-mono text-slate-300">
                                t = {char3dTimeSec.toFixed(2)}s / {selectedClip3d.durationSec.toFixed(2)}s
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                                <span>Preview FPS: {previewFps}</span>
                                <input
                                  type="range"
                                  min={1}
                                  max={60}
                                  value={previewFps}
                                  onChange={(e) => setPreviewFps(Number(e.target.value))}
                                  className="w-20"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={previewLoop}
                                  onChange={(e) => setPreviewLoop(e.target.checked)}
                                />
                                Loop
                              </label>
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={show3DGrid}
                                  onChange={(e) => setShow3DGrid(e.target.checked)}
                                />
                                Ground Grid
                              </label>
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={show3DRootTrail}
                                  onChange={(e) => setShow3DRootTrail(e.target.checked)}
                                />
                                Root Trail
                              </label>
                            </div>
                          </div>

                          <Character3DPreviewCanvas
                            skeleton={selectedSkeleton3d}
                            clip={selectedClip3d}
                            timeSec={char3dTimeSec}
                            selectedBoneId={char3dEditBoneId}
                            onSelectBone={(boneId) => setChar3dEditBoneId(boneId)}
                            showGrid={show3DGrid}
                            showRootTrail={show3DRootTrail}
                          />

                          {/* 3D Motion Timeline Scrubber */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px] text-slate-400">
                              <span>
                                3D Motion Timeline ({selectedClip3d.clipName} · {selectedClip3d.keyframes.length} keyframes)
                              </span>
                              <span className="font-mono">
                                {selectedSkeleton3d.bones.length} bones · Unity Avatar:{' '}
                                {selectedSkeleton3d.rigType === 'humanoid' ? 'Humanoid (3)' : 'Generic (2)'}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={Math.max(0.05, selectedClip3d.durationSec)}
                              step={0.01}
                              value={Math.min(char3dTimeSec, Math.max(0.05, selectedClip3d.durationSec))}
                              onChange={(e) => {
                                setIsPlaying(false);
                                const nextT = Number(e.target.value);
                                setChar3dTimeSec(nextT);
                                setChar3dEditTimeSec(Number(nextT.toFixed(2)));
                              }}
                              className="w-full"
                            />
                          </div>

                          {/* 3D Bone Hierarchy & Unity Humanoid Bone Map */}
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
                            <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                              <div className="text-[11px] font-semibold uppercase text-slate-400">
                                3D Skeleton Hierarchy ({selectedSkeleton3d.bones.length} bones)
                              </div>
                              <div className="max-h-48 overflow-y-auto">
                                <table className="w-full text-left text-[11px] font-mono border-collapse">
                                  <thead>
                                    <tr className="border-b border-[#252d3d] text-slate-500">
                                      <th className="py-1 pr-2">Bone</th>
                                      <th className="py-1 pr-2">Parent</th>
                                      <th className="py-1 pr-2">Humanoid Slot</th>
                                      <th className="py-1">Len</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#1a202c]">
                                    {selectedSkeleton3d.bones.map((bone) => {
                                      const isSelected = bone.boneId === char3dEditBoneId;
                                      return (
                                        <tr
                                          key={bone.boneId}
                                          onClick={() => setChar3dEditBoneId(bone.boneId)}
                                          className={`cursor-pointer ${
                                            isSelected ? 'bg-[#1f293d] text-amber-200' : 'text-slate-300 hover:bg-[#141821]'
                                          }`}
                                        >
                                          <td className="py-1 pr-2">{bone.name}</td>
                                          <td className="py-1 pr-2 text-slate-400">{bone.parentBoneId ?? 'root'}</td>
                                          <td className="py-1 pr-2 text-indigo-300">{bone.humanoidSlot ?? '—'}</td>
                                          <td className="py-1 text-slate-400">{bone.lengthMeters.toFixed(2)}m</td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </div>

                            <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                              <div className="text-[11px] font-semibold uppercase text-slate-400">
                                Retargeting & Export Metadata
                              </div>
                              <div className="font-mono text-[11px] space-y-1 text-slate-300">
                                <div>Export Format: {selectedSkeleton3d.exportFormat}</div>
                                <div>Native Binary .fbx: NOT FABRICATED</div>
                                <div>
                                  Root Motion: <span className="text-amber-300">{selectedClip3d.rootMotionMode}</span>
                                </div>
                                <div>
                                  Mapped Humanoid Slots: {Object.keys(selectedSkeleton3d.humanoidBoneMap).length} / 15 required
                                </div>
                                <div>
                                  Retargeting Status:{' '}
                                  <span
                                    className={
                                      selectedClip3d.retargetingReport.compatible ? 'text-emerald-300' : 'text-red-300'
                                    }
                                  >
                                    {selectedClip3d.retargetingReport.compatible ? 'COMPATIBLE' : 'INCOMPATIBLE'}
                                  </span>
                                </div>
                                {selectedClip3d.retargetingReport.warnings.length > 0 && (
                                  <div className="p-1.5 bg-amber-950/40 border border-amber-800/60 rounded text-[10px] text-amber-200 space-y-0.5">
                                    {selectedClip3d.retargetingReport.warnings.map((w, idx) => (
                                      <div key={idx}>• {w}</div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : selectedRig && selectedClip ? (
                        <>
                          <div className="p-2 bg-blue-950/30 border border-blue-800/60 rounded flex flex-wrap items-center justify-between gap-2 text-[11px] text-blue-200">
                            <div className="flex items-center gap-1.5">
                              <Bone className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                              <span className="font-semibold">Structured 2D Skeletal Rig & Clip</span>
                              <span className="font-mono text-blue-300">
                                ({selectedRig.dataClassification} · visual source: {selectedRig.visualAssetSource})
                              </span>
                            </div>
                            <span className="font-mono text-[10px] px-1.5 py-0.5 bg-[#0e1116] border border-blue-800/70 rounded">
                              Target: {selectedRig.targetUnityPackage}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setIsPlaying((p) => !p)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded"
                              >
                                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                {isPlaying ? 'Pause' : 'Play'}
                              </button>
                              <span className="font-mono text-slate-300">
                                t = {skeletalTimeSec.toFixed(2)}s / {selectedClip.durationSec.toFixed(2)}s
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                                <span>Preview FPS: {previewFps}</span>
                                <input
                                  type="range"
                                  min={1}
                                  max={30}
                                  value={previewFps}
                                  onChange={(e) => setPreviewFps(Number(e.target.value))}
                                  className="w-20"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={previewLoop}
                                  onChange={(e) => setPreviewLoop(e.target.checked)}
                                />
                                Loop
                              </label>
                              <button
                                type="button"
                                onClick={() => setShowBoneOverlay((v) => !v)}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border ${
                                  showBoneOverlay
                                    ? 'bg-[#1f293d] text-amber-200 border-amber-700/80'
                                    : 'bg-[#0e1116] text-slate-400 border-[#252d3d]'
                                }`}
                              >
                                <Bone className="w-3 h-3" aria-hidden="true" />
                                Bone Overlay
                              </button>
                              <div className="flex items-center gap-1">
                                {([1, 2, 3, 4] as const).map((z) => (
                                  <button
                                    key={z}
                                    type="button"
                                    onClick={() => setPreviewZoom(z)}
                                    className={`px-1.5 py-0.5 text-[11px] font-mono rounded border ${
                                      previewZoom === z
                                        ? 'bg-[#1f293d] text-white border-blue-700'
                                        : 'bg-[#0e1116] text-slate-400 border-[#252d3d]'
                                    }`}
                                  >
                                    {z}x
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setShowCheckerboard((v) => !v)}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border ${
                                  showCheckerboard
                                    ? 'bg-[#1f293d] text-slate-100 border-blue-700'
                                    : 'bg-[#0e1116] text-slate-400 border-[#252d3d]'
                                }`}
                              >
                                <Grid className="w-3 h-3" aria-hidden="true" />
                                Alpha Grid
                              </button>
                            </div>
                          </div>

                          <Skeletal2DPreviewCanvas
                            rig={selectedRig}
                            clip={selectedClip}
                            timeSec={skeletalTimeSec}
                            zoom={previewZoom}
                            showBones={showBoneOverlay}
                            showCheckerboard={showCheckerboard}
                            selectedBoneId={skelEditBoneId}
                          />

                          {/* Skeletal Timeline Scrubber */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px] text-slate-400">
                              <span>Clip Timeline Scrubber ({selectedClip.clipName} · {selectedClip.keyframes.length} keyframes)</span>
                              <span className="font-mono">
                                {selectedRig.bones.length} bones · {selectedRig.layers.length} layers
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={Math.max(0.05, selectedClip.durationSec)}
                              step={0.01}
                              value={Math.min(skeletalTimeSec, Math.max(0.05, selectedClip.durationSec))}
                              onChange={(e) => {
                                setIsPlaying(false);
                                const nextT = Number(e.target.value);
                                setSkeletalTimeSec(nextT);
                                setSkelEditTimeSec(Number(nextT.toFixed(2)));
                              }}
                              className="w-full"
                            />
                          </div>

                          {/* Bone Hierarchy & Character Layers Inspectors */}
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
                            <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                              <div className="text-[11px] font-semibold uppercase text-slate-400">
                                Bone Hierarchy & Joint Limits ({selectedRig.bones.length})
                              </div>
                              <div className="max-h-44 overflow-y-auto">
                                <table className="w-full text-left text-[11px] font-mono border-collapse">
                                  <thead>
                                    <tr className="border-b border-[#252d3d] text-slate-500">
                                      <th className="py-1 pr-2">Bone</th>
                                      <th className="py-1 pr-2">Parent</th>
                                      <th className="py-1 pr-2">Len</th>
                                      <th className="py-1">Joint Limits</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#1a202c]">
                                    {selectedRig.bones.map((bone) => {
                                      const joint = selectedRig.joints.find((j) => j.boneId === bone.boneId);
                                      const isSelected = bone.boneId === skelEditBoneId;
                                      return (
                                        <tr
                                          key={bone.boneId}
                                          onClick={() => setSkelEditBoneId(bone.boneId)}
                                          className={`cursor-pointer ${
                                            isSelected ? 'bg-[#1f293d] text-amber-200' : 'text-slate-300 hover:bg-[#141821]'
                                          }`}
                                        >
                                          <td className="py-1 pr-2">{bone.name}</td>
                                          <td className="py-1 pr-2 text-slate-400">{bone.parentBoneId ?? 'root'}</td>
                                          <td className="py-1 pr-2">{bone.lengthPx}px</td>
                                          <td className="py-1 text-slate-400">
                                            {joint ? `${joint.minAngleDeg}°..${joint.maxAngleDeg}°` : '—'}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </div>

                            <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                              <div className="text-[11px] font-semibold uppercase text-slate-400">
                                Character Layers (Z-Order & Raster Source) ({selectedRig.layers.length})
                              </div>
                              <div className="max-h-44 overflow-y-auto">
                                <table className="w-full text-left text-[11px] font-mono border-collapse">
                                  <thead>
                                    <tr className="border-b border-[#252d3d] text-slate-500">
                                      <th className="py-1 pr-2">Z</th>
                                      <th className="py-1 pr-2">Layer</th>
                                      <th className="py-1 pr-2">Bone</th>
                                      <th className="py-1">Source</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#1a202c]">
                                    {[...selectedRig.layers]
                                      .sort((a, b) => a.zOrder - b.zOrder)
                                      .map((layer) => (
                                        <tr key={layer.layerId} className="text-slate-300">
                                          <td className="py-1 pr-2 text-slate-400">{layer.zOrder}</td>
                                          <td className="py-1 pr-2">
                                            {layer.name} {!layer.visible && <span className="text-slate-500">(hidden)</span>}
                                          </td>
                                          <td className="py-1 pr-2 text-blue-300">{layer.boneId}</td>
                                          <td className="py-1 text-[10px] text-emerald-300">{layer.visualSourceKind}</td>
                                        </tr>
                                      ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setIsPlaying((p) => !p)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded"
                              >
                                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                {isPlaying ? 'Pause' : 'Play'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setCurrentFrameIdx((i) =>
                                    i <= 0 ? Math.max(0, selectedVersion.frames.length - 1) : i - 1,
                                  )
                                }
                                aria-label="Previous frame"
                                className="p-1 bg-[#0e1116] border border-[#2a3346] rounded hover:text-white"
                              >
                                <ChevronLeft className="w-3.5 h-3.5" />
                              </button>
                              <span className="font-mono text-slate-300">
                                Frame {currentFrameIdx + 1} / {selectedVersion.frames.length}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCurrentFrameIdx((i) => (i + 1) % Math.max(1, selectedVersion.frames.length))
                                }
                                aria-label="Next frame"
                                className="p-1 bg-[#0e1116] border border-[#2a3346] rounded hover:text-white"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                                <span>Preview FPS (preview-only): {previewFps}</span>
                                <input
                                  type="range"
                                  min={1}
                                  max={30}
                                  value={previewFps}
                                  onChange={(e) => setPreviewFps(Number(e.target.value))}
                                  className="w-20"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={previewLoop}
                                  onChange={(e) => setPreviewLoop(e.target.checked)}
                                />
                                Loop
                              </label>
                              <div className="flex items-center gap-1">
                                {([1, 2, 3, 4] as const).map((z) => (
                                  <button
                                    key={z}
                                    type="button"
                                    onClick={() => setPreviewZoom(z)}
                                    className={`px-1.5 py-0.5 text-[11px] font-mono rounded border ${
                                      previewZoom === z
                                        ? 'bg-[#1f293d] text-white border-blue-700'
                                        : 'bg-[#0e1116] text-slate-400 border-[#252d3d]'
                                    }`}
                                  >
                                    {z}x
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setShowCheckerboard((v) => !v)}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border ${
                                  showCheckerboard
                                    ? 'bg-[#1f293d] text-slate-100 border-blue-700'
                                    : 'bg-[#0e1116] text-slate-400 border-[#252d3d]'
                                }`}
                              >
                                <Grid className="w-3 h-3" aria-hidden="true" />
                                Alpha Grid
                              </button>
                            </div>
                          </div>

                          {/* Canvas Preview Box(es) */}
                          <div className={`grid gap-3 ${compareVersion ? 'grid-cols-2' : 'grid-cols-1'}`}>
                            <div className="space-y-1.5">
                              <div className="text-[11px] font-mono text-slate-400">
                                Primary: rev {selectedVersion.revisionNumber} · Art Bible v{selectedVersion.artBibleVersion} ·{' '}
                                {selectedVersion.widthPx}x{selectedVersion.heightPx} @ {selectedVersion.fps}fps
                              </div>
                              <div
                                className={`h-64 rounded border border-[#2a3346] flex items-center justify-center overflow-hidden ${
                                  showCheckerboard
                                    ? 'bg-[radial-gradient(#2a3346_1px,transparent_1px)] [background-size:12px_12px] bg-[#161b26]'
                                    : 'bg-[#090b10]'
                                }`}
                              >
                                {activeFrame?.previewDataUrl ? (
                                  <img
                                    src={activeFrame.previewDataUrl}
                                    alt={`Frame ${currentFrameIdx + 1}`}
                                    className="image-rendering-pixelated object-contain"
                                    width={selectedVersion.widthPx * previewZoom}
                                    height={selectedVersion.heightPx * previewZoom}
                                  />
                                ) : (
                                  <span className="text-xs text-slate-500">
                                    {activeFrame?.isCorrupted ? 'Corrupted frame detected on disk' : 'No preview available'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500 truncate">
                                Spritesheet SHA-256: {selectedVersion.spritesheetSha256 ?? 'unavailable'}
                              </div>
                            </div>

                            {compareVersion && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-mono text-slate-400">
                                  Compare: rev {compareVersion.revisionNumber} · Art Bible v{compareVersion.artBibleVersion} ·{' '}
                                  {compareVersion.widthPx}x{compareVersion.heightPx} @ {compareVersion.fps}fps
                                </div>
                                <div
                                  className={`h-64 rounded border border-[#2a3346] flex items-center justify-center overflow-hidden ${
                                    showCheckerboard
                                      ? 'bg-[radial-gradient(#2a3346_1px,transparent_1px)] [background-size:12px_12px] bg-[#161b26]'
                                      : 'bg-[#090b10]'
                                  }`}
                                >
                                  {compareFrame?.previewDataUrl ? (
                                    <img
                                      src={compareFrame.previewDataUrl}
                                      alt={`Comparison Frame ${currentFrameIdx + 1}`}
                                      className="image-rendering-pixelated object-contain"
                                      width={compareVersion.widthPx * previewZoom}
                                      height={compareVersion.heightPx * previewZoom}
                                    />
                                  ) : (
                                    <span className="text-xs text-slate-500">No preview available</span>
                                  )}
                                </div>
                                <div className="text-[10px] font-mono text-slate-500 truncate">
                                  Spritesheet SHA-256: {compareVersion.spritesheetSha256 ?? 'unavailable'}
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Frame Strip Timeline */}
                          <div className="space-y-1">
                            <div className="text-[11px] text-slate-400">Frame Timeline Strip (click a frame to inspect or revise)</div>
                            <div className="flex items-center gap-2 overflow-x-auto pb-1">
                              {selectedVersion.frames.map((frame, idx) => (
                                <button
                                  key={frame.fileName}
                                  type="button"
                                  onClick={() => {
                                    setIsPlaying(false);
                                    setCurrentFrameIdx(idx);
                                  }}
                                  className={`p-1.5 rounded border text-left shrink-0 space-y-1 transition-colors ${
                                    idx === currentFrameIdx
                                      ? 'bg-[#1f293d] border-blue-500'
                                      : 'bg-[#0e1116] border-[#252d3d] hover:border-slate-500'
                                  }`}
                                >
                                  <div className="w-12 h-12 bg-[#161b26] rounded flex items-center justify-center overflow-hidden">
                                    {frame.previewDataUrl ? (
                                      <img src={frame.previewDataUrl} alt={frame.fileName} className="max-w-full max-h-full object-contain" />
                                    ) : (
                                      <span className="text-[10px] text-red-400">ERR</span>
                                    )}
                                  </div>
                                  <div className="text-[10px] font-mono text-slate-300">#{idx}</div>
                                  {frame.isCorrupted && (
                                    <div className="text-[9px] font-mono text-red-300">CORRUPT</div>
                                  )}
                                  {frame.isDuplicateOf != null && (
                                    <div className="text-[9px] font-mono text-amber-300">DUP #{frame.isDuplicateOf}</div>
                                  )}
                                </button>
                              ))}
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Right Column: Human Review + Frame Revision + Operation Replay */}
                    <div className="space-y-4">
                      {/* Human Review & Approval */}
                      <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                        <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                          Human Review & Approval Gate
                        </h3>
                        {latestValidationForSelected ? (
                          <div
                            className={`p-2 rounded border text-[11px] ${statusBadgeClass(latestValidationForSelected.overallStatus)}`}
                          >
                            Validation: {latestValidationForSelected.overallStatus} ·{' '}
                            {latestValidationForSelected.canApprove ? 'Eligible for Human Approval' : 'APPROVAL BLOCKED'}
                            {latestValidationForSelected.blockingReasons.length > 0 && (
                              <ul className="list-disc pl-4 mt-1 space-y-0.5">
                                {latestValidationForSelected.blockingReasons.map((r, i) => (
                                  <li key={i}>{r}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ) : (
                          <div className="p-2 bg-amber-950/40 border border-amber-800/70 rounded text-[11px] text-amber-200">
                            Run Visual Consistency Validation before approving this revision.
                          </div>
                        )}
                        <input
                          type="text"
                          placeholder="Reviewer note..."
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy || !latestValidationForSelected?.canApprove}
                            onClick={() =>
                              runAction(
                                () =>
                                  onReviewVersion({
                                    projectId: project.id,
                                    assetVersionId: selectedVersion.id,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                    decision: 'approved',
                                    note: reviewNote.trim() || 'Human artistic & technical review approved.',
                                  }),
                                `Approved revision ${selectedVersion.revisionNumber}.`,
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium rounded"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve Version
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () =>
                                  onReviewVersion({
                                    projectId: project.id,
                                    assetVersionId: selectedVersion.id,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                    decision: 'rejected',
                                    note: reviewNote.trim() || 'Rejected during review.',
                                  }),
                                `Rejected revision ${selectedVersion.revisionNumber}.`,
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-red-900/60 hover:bg-red-800/70 text-red-100 rounded border border-red-800/70"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </div>
                      </div>

                      {/* 3D Motion Editor & Retargeting OR 2D Skeletal Editor OR Frame-Level Revision */}
                      {selectedSkeleton3d && selectedClip3d ? (
                        <>
                          <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                            <div className="flex items-center justify-between">
                              <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                                3D Keyframe & Root Motion Revision Editor
                              </h3>
                              <Box className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
                            </div>
                            <p className="text-[11px] text-slate-400">
                              Commits a 3D Euler keyframe or root-motion update as a new immutable revision while preserving revision {selectedVersion.revisionNumber} intact.
                            </p>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] text-slate-400">Target 3D Bone</label>
                                <select
                                  value={char3dEditBoneId}
                                  onChange={(e) => setChar3dEditBoneId(e.target.value)}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                >
                                  {selectedSkeleton3d.bones.map((b) => (
                                    <option key={b.boneId} value={b.boneId}>
                                      {b.name} ({b.boneId})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] text-slate-400">Time (sec)</label>
                                <input
                                  type="number"
                                  step="0.05"
                                  min={0}
                                  max={Math.max(0.1, selectedClip3d.durationSec)}
                                  value={char3dEditTimeSec}
                                  onChange={(e) => setChar3dEditTimeSec(Number(e.target.value))}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                              <div>
                                <label className="block text-[11px] text-slate-400">Rot X (°)</label>
                                <input
                                  type="number"
                                  value={char3dEditRotX}
                                  onChange={(e) => setChar3dEditRotX(Number(e.target.value))}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-slate-400">Rot Y (°)</label>
                                <input
                                  type="number"
                                  value={char3dEditRotY}
                                  onChange={(e) => setChar3dEditRotY(Number(e.target.value))}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-slate-400">Rot Z (°)</label>
                                <input
                                  type="number"
                                  value={char3dEditRotZ}
                                  onChange={(e) => setChar3dEditRotZ(Number(e.target.value))}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] text-slate-400">Root Motion Mode</label>
                                <select
                                  value={char3dEditRootMotionMode}
                                  onChange={(e) => setChar3dEditRootMotionMode(e.target.value as Character3DRootMotionMode)}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                >
                                  <option value="in_place">in_place</option>
                                  <option value="apply_root_motion">apply_root_motion</option>
                                  <option value="bake_into_pose">bake_into_pose</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] text-slate-400">Easing</label>
                                <select
                                  value={char3dEditEasing}
                                  onChange={(e) => setChar3dEditEasing(e.target.value as 'linear' | 'ease_in_out' | 'step')}
                                  className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                                >
                                  <option value="linear">linear</option>
                                  <option value="ease_in_out">ease_in_out</option>
                                  <option value="step">step</option>
                                </select>
                              </div>
                            </div>
                            <input
                              type="text"
                              value={char3dEditNote}
                              onChange={(e) => setChar3dEditNote(e.target.value)}
                              placeholder="3D motion revision note..."
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                            />
                            <button
                              type="button"
                              disabled={busy || !char3dEditNote.trim() || !char3dEditBoneId}
                              onClick={() =>
                                runAction(
                                  () =>
                                    onCreateCharacter3DClipRevision({
                                      projectId: project.id,
                                      sourceVersionId: selectedVersion.id,
                                      actorMemberId: actorId,
                                      rootMotionMode: char3dEditRootMotionMode,
                                      keyframeUpdates: [
                                        {
                                          timeSec: char3dEditTimeSec,
                                          boneId: char3dEditBoneId,
                                          rotX: char3dEditRotX,
                                          rotY: char3dEditRotY,
                                          rotZ: char3dEditRotZ,
                                          easing: char3dEditEasing,
                                        },
                                      ],
                                      revisionNote: char3dEditNote.trim(),
                                    }),
                                  `Created new immutable 3D character revision from rev ${selectedVersion.revisionNumber}.`,
                                )
                              }
                              className="w-full px-2.5 py-1.5 bg-[#1f293d] hover:bg-[#2a3852] text-slate-100 border border-[#324260] rounded font-medium"
                            >
                              Commit 3D Motion Revision
                            </button>
                          </div>

                          <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                            <div className="flex items-center justify-between">
                              <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                                3D Motion Retargeting Compatibility Check
                              </h3>
                              <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
                            </div>
                            <p className="text-[11px] text-slate-400">
                              Explicitly maps bone tracks onto a target Unity Humanoid or Generic skeleton and creates a new revision with verified mapped/unmapped bone counts.
                            </p>
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">Target Skeleton Rig Type</label>
                              <select
                                value={retargetTargetRigType}
                                onChange={(e) => setRetargetTargetRigType(e.target.value as Character3DRigType)}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                              >
                                <option value="humanoid">Unity Humanoid Avatar (17 bones / 15 required)</option>
                                <option value="generic">Unity Generic Quadruped (10 bones)</option>
                              </select>
                            </div>
                            <input
                              type="text"
                              value={retargetNote}
                              onChange={(e) => setRetargetNote(e.target.value)}
                              placeholder="Retargeting note..."
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                            />
                            <button
                              type="button"
                              disabled={busy || !retargetNote.trim()}
                              onClick={() =>
                                runAction(async () => {
                                  const report = await onRetargetCharacter3DClip({
                                    projectId: project.id,
                                    sourceVersionId: selectedVersion.id,
                                    actorMemberId: actorId,
                                    targetRigType: retargetTargetRigType,
                                    revisionNote: retargetNote.trim(),
                                  });
                                  setLastRetargetReport(report);
                                }, `Retargeted 3D motion clip onto ${retargetTargetRigType} skeleton (new revision created).`)
                              }
                              className="w-full px-2.5 py-1.5 bg-indigo-950/70 hover:bg-indigo-900/70 text-indigo-200 border border-indigo-800/70 rounded font-medium"
                            >
                              Retarget Motion to Target Rig
                            </button>
                            {lastRetargetReport && (
                              <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[10px] text-slate-300 space-y-0.5">
                                <div>
                                  Compatible: {String(lastRetargetReport.compatible)} · Mapped: {lastRetargetReport.mappedBones.length} · Unmapped: {lastRetargetReport.unmappedAnimatedBones.length}
                                </div>
                                {lastRetargetReport.missingRequiredHumanoidSlots.length > 0 && (
                                  <div className="text-red-300">
                                    Missing Humanoid Slots: {lastRetargetReport.missingRequiredHumanoidSlots.join(', ')}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </>
                      ) : selectedRig && selectedClip ? (
                        <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                          <div className="flex items-center justify-between">
                            <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                              2D Skeletal Keyframe Motion Editor
                            </h3>
                            <Bone className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Commits a keyframe pose update as a new immutable revision while preserving revision {selectedVersion.revisionNumber} and its rig/clip history intact.
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[11px] text-slate-400">Target Bone</label>
                              <select
                                value={skelEditBoneId}
                                onChange={(e) => setSkelEditBoneId(e.target.value)}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              >
                                {selectedRig.bones.map((b) => (
                                  <option key={b.boneId} value={b.boneId}>
                                    {b.name} ({b.boneId})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400">Time (sec)</label>
                              <input
                                type="number"
                                step="0.05"
                                min={0}
                                max={Math.max(0.1, selectedClip.durationSec)}
                                value={skelEditTimeSec}
                                onChange={(e) => setSkelEditTimeSec(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-slate-400">Rot (deg)</label>
                              <input
                                type="number"
                                value={skelEditRotDeg}
                                onChange={(e) => setSkelEditRotDeg(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400">Delta X</label>
                              <input
                                type="number"
                                value={skelEditOffsetX}
                                onChange={(e) => setSkelEditOffsetX(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400">Delta Y</label>
                              <input
                                type="number"
                                value={skelEditOffsetY}
                                onChange={(e) => setSkelEditOffsetY(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400">Easing</label>
                            <select
                              value={skelEditEasing}
                              onChange={(e) => setSkelEditEasing(e.target.value as 'linear' | 'ease_in_out' | 'step')}
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                            >
                              <option value="linear">linear</option>
                              <option value="ease_in_out">ease_in_out</option>
                              <option value="step">step</option>
                            </select>
                          </div>
                          <input
                            type="text"
                            value={skelEditNote}
                            onChange={(e) => setSkelEditNote(e.target.value)}
                            placeholder="Skeletal keyframe revision note..."
                            className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                          />
                          <button
                            type="button"
                            disabled={busy || !skelEditNote.trim() || !skelEditBoneId}
                            onClick={() =>
                              runAction(
                                () =>
                                  onCreateSkeletalClipRevision({
                                    projectId: project.id,
                                    sourceVersionId: selectedVersion.id,
                                    actorMemberId: actorId,
                                    keyframeUpdates: [
                                      {
                                        timeSec: skelEditTimeSec,
                                        boneId: skelEditBoneId,
                                        rotationDeg: skelEditRotDeg,
                                        x: skelEditOffsetX,
                                        y: skelEditOffsetY,
                                        easing: skelEditEasing,
                                      },
                                    ],
                                    revisionNote: skelEditNote.trim(),
                                  }),
                                `Created new immutable 2D skeletal revision from rev ${selectedVersion.revisionNumber}.`,
                              )
                            }
                            className="w-full px-2.5 py-1.5 bg-[#1f293d] hover:bg-[#2a3852] text-slate-100 border border-[#324260] rounded font-medium"
                          >
                            Commit Keyframe Revision
                          </button>
                        </div>
                      ) : (
                        <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                          <div className="flex items-center justify-between">
                            <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                              Frame-Level Revision (Frame #{currentFrameIdx})
                            </h3>
                            <Wrench className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Creates a new immutable revision preserving revision {selectedVersion.revisionNumber} and original raw outputs intact.
                          </p>
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-slate-400">Offset X</label>
                              <input
                                type="number"
                                value={revOffsetX}
                                onChange={(e) => setRevOffsetX(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400">Offset Y</label>
                              <input
                                type="number"
                                value={revOffsetY}
                                onChange={(e) => setRevOffsetY(Number(e.target.value))}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400">Tint Hex</label>
                              <input
                                type="text"
                                placeholder="#3B82F6"
                                value={revTintHex}
                                onChange={(e) => setRevTintHex(e.target.value)}
                                className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                              />
                            </div>
                          </div>
                          <input
                            type="text"
                            value={revNote}
                            onChange={(e) => setRevNote(e.target.value)}
                            placeholder="Revision adjustment note..."
                            className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                          />
                          <button
                            type="button"
                            disabled={busy || !revNote.trim()}
                            onClick={() =>
                              runAction(
                                () =>
                                  onCreateFrameRevision({
                                    projectId: project.id,
                                    sourceVersionId: selectedVersion.id,
                                    actorMemberId: actorId,
                                    frameIndex: currentFrameIdx,
                                    offsetX: revOffsetX,
                                    offsetY: revOffsetY,
                                    tintHex: revTintHex.trim() || null,
                                    adjustmentNote: revNote.trim(),
                                  }),
                                `Created new immutable frame revision from rev ${selectedVersion.revisionNumber}.`,
                              )
                            }
                            className="w-full px-2.5 py-1.5 bg-[#1f293d] hover:bg-[#2a3852] text-slate-100 border border-[#324260] rounded font-medium"
                          >
                            Create New Frame Revision
                          </button>
                        </div>
                      )}

                      {/* Local Operation Replay (Zero Cloud Calls) */}
                      <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <h3 className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
                            Operation Replay (No Cloud Re-Generation)
                          </h3>
                          <Sliders className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                        </div>
                        <p className="text-[11px] text-slate-400">
                          Replays deterministic local PNG resizing, chroma-key alpha cleanup, and spritesheet packing directly from immutable raw files ($0 cloud cost).
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[11px] text-slate-400">Width</label>
                            <input
                              type="number"
                              value={replayWidth}
                              onChange={(e) => setReplayWidth(Number(e.target.value))}
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400">Height</label>
                            <input
                              type="number"
                              value={replayHeight}
                              onChange={(e) => setReplayHeight(Number(e.target.value))}
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400">FPS</label>
                            <input
                              type="number"
                              value={replayFps}
                              onChange={(e) => setReplayFps(Number(e.target.value))}
                              className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                            />
                          </div>
                        </div>
                        <input
                          type="text"
                          placeholder="Optional chroma-key background hex (e.g. #00FF00)"
                          value={replayBgHex}
                          onChange={(e) => setReplayBgHex(e.target.value)}
                          className="w-full px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              () =>
                                onReplayProcessing({
                                  projectId: project.id,
                                  sourceVersionId: selectedVersion.id,
                                  actorMemberId: actorId,
                                  targetWidthPx: replayWidth,
                                  targetHeightPx: replayHeight,
                                  fps: replayFps,
                                  removeBackgroundColorHex: replayBgHex.trim() || null,
                                }),
                              'Replayed local PNG processing pipeline into a new revision (0 cloud calls).',
                            )
                          }
                          className="w-full px-2.5 py-1.5 bg-blue-950/70 hover:bg-blue-900/70 text-blue-200 border border-blue-800/70 rounded font-medium"
                        >
                          Replay Local Processing Pipeline
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ================= 4. VISUAL CONSISTENCY VALIDATION ================= */}
        {subTab === 'validation' && (
          <div className="space-y-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Asset Version:</span>
                <select
                  value={selectedVersionId}
                  onChange={(e) => setSelectedVersionId(e.target.value)}
                  className="px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                >
                  <option value="">Select Asset Version...</option>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.assetId} · rev {v.revisionNumber} ({v.widthPx}x{v.heightPx})
                    </option>
                  ))}
                </select>
                <ContextualHelp
                  title="Real Pixel-Level Visual Consistency Validator"
                  explanation="Evaluates actual PNG bytes on disk against the bound Art Bible palette, technical resolution/alpha/frame-count standards, approved reference silhouettes (IoU), and cross-frame ground alignment & scale stability."
                  warning="Subjective artistic criteria (lighting mood, stylistic nuance) are honestly marked UNVERIFIED and always require human review—never fabricated as PASS."
                  helpTopicId="chapter-i"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>
              <button
                type="button"
                disabled={busy || !selectedVersionId}
                onClick={() =>
                  runAction(async () => {
                    await onRunValidation({
                      projectId: project.id,
                      assetVersionId: selectedVersionId,
                      actorMemberId: actorId,
                    });
                  }, 'Executed real pixel-level Visual Consistency Validation.')
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded"
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                Run Visual Consistency Validation
              </button>
            </div>

            {latestValidationForSelected ? (
              <div className="space-y-3">
                <div
                  className={`p-3 rounded-md border text-xs space-y-1.5 ${statusBadgeClass(latestValidationForSelected.overallStatus)}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      Overall Status: {latestValidationForSelected.overallStatus} (Validator v
                      {latestValidationForSelected.validatorVersion})
                    </span>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span>canApprove: {String(latestValidationForSelected.canApprove)}</span>
                      <span>requiresHumanReview: {String(latestValidationForSelected.requiresHumanReview)}</span>
                    </div>
                  </div>
                  <p className="text-[11px] opacity-90">{latestValidationForSelected.summary}</p>
                  {latestValidationForSelected.blockingReasons.length > 0 && (
                    <div className="pt-1 text-[11px]">
                      <div className="font-semibold">Blocking Reasons:</div>
                      <ul className="list-disc pl-4">
                        {latestValidationForSelected.blockingReasons.map((reason, idx) => (
                          <li key={idx}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto bg-[#141821] border border-[#252d3d] rounded-md">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#252d3d] text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="p-2.5">Criterion</th>
                        <th className="p-2.5">Category</th>
                        <th className="p-2.5">Status</th>
                        <th className="p-2.5">Severity</th>
                        <th className="p-2.5">Expected Rule / Ref</th>
                        <th className="p-2.5">Actual Measurement</th>
                        <th className="p-2.5">Evidence & Confidence</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1f2633]">
                      {latestValidationForSelected.results.map((r) => (
                        <tr key={r.id} className="align-top hover:bg-[#181e2a]">
                          <td className="p-2.5 font-mono text-[11px] text-slate-200">{r.criterionId}</td>
                          <td className="p-2.5 capitalize text-slate-400">{r.category}</td>
                          <td className="p-2.5">
                            <span
                              title={checkStatusExplanation(r.status)}
                              className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${statusBadgeClass(r.status)}`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="p-2.5 font-mono text-[11px] text-slate-300">{r.severity}</td>
                          <td className="p-2.5 text-[11px] text-slate-300 max-w-xs">{r.expectedRuleOrRef}</td>
                          <td className="p-2.5 font-mono text-[11px] text-slate-200 max-w-xs">{r.actualMeasurement}</td>
                          <td className="p-2.5 text-[11px] text-slate-400 max-w-sm">
                            <div>{r.supportingEvidence}</div>
                            <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                              Confidence: {r.confidence != null ? `${Math.round(r.confidence * 100)}%` : 'N/A (human review)'}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="p-6 bg-[#141821] border border-[#252d3d] rounded-md text-xs text-slate-400">
                Select an animation asset version and click Run Visual Consistency Validation to inspect evidence-backed results.
              </div>
            )}
          </div>
        )}

        {/* ================= 5. LINEAGE & HISTORY ================= */}
        {subTab === 'lineage' && (
          <div className="space-y-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Inspect Revision Lineage:</span>
                <select
                  value={lineageVersionId}
                  onChange={(e) => setLineageVersionId(e.target.value)}
                  className="px-2 py-1 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                >
                  <option value="">Select Asset Version...</option>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.assetId} · rev {v.revisionNumber} ({v.reviewStatus})
                    </option>
                  ))}
                </select>
                <ContextualHelp
                  title="Complete Asset Lineage Manifest"
                  explanation="Traces every revision from its bound Art Bible version, approved reference hashes, production profile, recipe, contract, generation job, deterministic processing operations, validation runs, human review, and Unity 2D imports."
                  warning="Private prompts, API credentials, and personal agent context are always redacted from shared lineage records and exported JSON manifests."
                  helpTopicId="chapter-j"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>
              <button
                type="button"
                disabled={!lineageManifest}
                onClick={handleExportManifestJson}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1f293d] hover:bg-[#2a3852] disabled:opacity-40 text-slate-100 border border-[#324260] rounded font-medium"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Export Manifest (.json)
              </button>
            </div>

            {lineageLoading ? (
              <div className="p-6 bg-[#141821] border border-[#252d3d] rounded-md text-xs text-slate-400">
                Loading immutable lineage manifest...
              </div>
            ) : lineageManifest ? (
              <div className="space-y-3 text-xs">
                <div className="p-2.5 bg-blue-950/30 border border-blue-900/60 rounded text-[11px] text-blue-200">
                  {lineageManifest.privacyNotice}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  <div className="p-3.5 bg-[#141821] border border-[#252d3d] rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-400">1. Art Direction & Contract</div>
                    <div className="font-mono text-[11px] space-y-1 text-slate-300">
                      <div>Art Bible Version: v{lineageManifest.artDirection.artBibleVersion}</div>
                      <div>Profile: {lineageManifest.artDirection.profileId} (v{lineageManifest.artDirection.profileVersion})</div>
                      <div>
                        Recipe:{' '}
                        {lineageManifest.artDirection.recipeId
                          ? `${lineageManifest.artDirection.recipeId} (v${lineageManifest.artDirection.recipeVersion})`
                          : 'None'}
                      </div>
                      <div>Contract: {lineageManifest.artDirection.contractId}</div>
                      <div className="truncate">Contract Hash: {lineageManifest.artDirection.contractHash ?? 'unavailable'}</div>
                      <div>
                        References ({lineageManifest.artDirection.referenceIds.length}):{' '}
                        {lineageManifest.artDirection.referenceIds.join(', ') || 'None'}
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 bg-[#141821] border border-[#252d3d] rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-400">2. Generation Job & Provenance</div>
                    <div className="font-mono text-[11px] space-y-1 text-slate-300">
                      <div>
                        Provider / Model: {lineageManifest.generation.providerId} · {lineageManifest.generation.modelId} (
                        {lineageManifest.generation.modelVersion})
                      </div>
                      <div>Job ID: {lineageManifest.generation.generationJobId}</div>
                      <div>Provider Request ID: {lineageManifest.generation.providerRequestId ?? 'unavailable'}</div>
                      <div>Provenance Source: {lineageManifest.generation.provenanceSource}</div>
                      <div>Approved By: {lineageManifest.generation.approvedBy ?? 'Not approved'}</div>
                      <div>Prompt Field: {lineageManifest.generation.promptSummaryRedacted}</div>
                      <div>Raw Output Hashes: {Object.keys(lineageManifest.generation.rawOutputHashes).length} file(s)</div>
                    </div>
                  </div>

                  <div className="p-3.5 bg-[#141821] border border-[#252d3d] rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-400">
                      3. Deterministic Processing Operations ({lineageManifest.processingOperations.length})
                    </div>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {lineageManifest.processingOperations.map((op) => (
                        <div key={op.id} className="p-2 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[11px]">
                          <div className="text-slate-200">
                            {op.operationType} ({op.toolName} v{op.toolVersion})
                          </div>
                          {op.replayedFromOperationId && (
                            <div className="text-blue-300">Replayed from: {op.replayedFromOperationId}</div>
                          )}
                          <div className="text-slate-500">
                            Inputs: {Object.keys(op.inputHashes).length} · Outputs: {Object.keys(op.outputHashes).length}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="p-3.5 bg-[#141821] border border-[#252d3d] rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-400">
                      4. Validation, Review & Unity Imports
                    </div>
                    <div className="font-mono text-[11px] space-y-1 text-slate-300">
                      <div>
                        Review Status: {lineageManifest.reviewAndApproval.reviewStatus} (by{' '}
                        {lineageManifest.reviewAndApproval.reviewedBy ?? 'pending'})
                      </div>
                      <div>Validation Runs: {lineageManifest.validationRuns.length}</div>
                      {lineageManifest.unityImports.map((imp) => (
                        <div key={imp.importId} className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                          <div>
                            Import {imp.importId} [{imp.approvalStatus}] → {imp.destinationDir}
                          </div>
                          <div className="text-slate-400">
                            Git Checkpoint: {imp.gitCheckpointRef ?? 'unavailable'} ({imp.gitCommitHash?.slice(0, 8) ?? 'no-git'})
                          </div>
                          <div className="text-slate-400">
                            Post-Import Checks: {imp.postImportPassed == null ? 'Not run' : imp.postImportPassed ? 'PASSED' : 'FAILED'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {lineageManifest.skeletalData && (
                  <div className="p-3.5 bg-[#141821] border border-blue-800/60 rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-blue-300 flex items-center gap-1.5">
                      <Bone className="w-3.5 h-3.5" aria-hidden="true" />
                      5. Structured 2D Skeletal Rig & Clip Lineage
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11px] text-slate-300">
                      <div>Rig ID: {lineageManifest.skeletalData.rigId} (v{lineageManifest.skeletalData.rigVersion})</div>
                      <div>Clip ID: {lineageManifest.skeletalData.clipId}</div>
                      <div>Data Classification: {lineageManifest.skeletalData.dataClassification}</div>
                      <div>Visual Asset Source: {lineageManifest.skeletalData.visualAssetSource}</div>
                      <div>Target Unity Package: {lineageManifest.skeletalData.targetUnityPackage}</div>
                      <div>
                        Topology: {lineageManifest.skeletalData.boneCount} bones · {lineageManifest.skeletalData.layerCount} layers ·{' '}
                        {lineageManifest.skeletalData.keyframeCount} keyframes
                      </div>
                    </div>
                  </div>
                )}

                {lineageManifest.motion3dData && (
                  <div className="p-3.5 bg-[#141821] border border-indigo-800/60 rounded-md space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-indigo-300 flex items-center gap-1.5">
                      <Box className="w-3.5 h-3.5" aria-hidden="true" />
                      5. Structured 3D Character Skeleton & Motion Lineage
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11px] text-slate-300">
                      <div>Skeleton ID: {lineageManifest.motion3dData.skeletonId} (v{lineageManifest.motion3dData.skeletonVersion})</div>
                      <div>Clip ID: {lineageManifest.motion3dData.clipId}</div>
                      <div>Rig Type: {lineageManifest.motion3dData.rigType}</div>
                      <div>Motion Source: {lineageManifest.motion3dData.motionSource}</div>
                      <div>Root Motion Mode: {lineageManifest.motion3dData.rootMotionMode}</div>
                      <div>Export Format: {lineageManifest.motion3dData.exportFormat}</div>
                      <div>Native Binary .fbx Fabricated: {String(lineageManifest.motion3dData.nativeFbxFabricated)}</div>
                      <div>
                        Retargeting Compatible: {String(lineageManifest.motion3dData.retargetingCompatible)} ({lineageManifest.motion3dData.boneCount} bones ·{' '}
                        {lineageManifest.motion3dData.mappedHumanoidBoneCount} Humanoid slots · {lineageManifest.motion3dData.keyframeCount} keyframes)
                      </div>
                    </div>
                  </div>
                )}

                {/* Revision Chain */}
                <div className="p-3.5 bg-[#141821] border border-[#252d3d] rounded-md space-y-2">
                  <div className="text-[11px] font-semibold uppercase text-slate-400">
                    Immutable Revision History ({lineageManifest.revisionHistorySummary.length} revision(s))
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    {lineageManifest.revisionHistorySummary.map((rev) => (
                      <div key={rev.assetVersionId} className="p-2 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-100">rev {rev.revisionNumber}</span>
                          <span className={`px-1.5 py-0.5 text-[10px] rounded border ${statusBadgeClass(rev.reviewStatus)}`}>
                            {rev.reviewStatus}
                          </span>
                        </div>
                        <div className="text-slate-400 truncate">Parent: {rev.parentVersionId ?? 'root'}</div>
                        <div className="text-slate-500 truncate">SHA: {rev.spritesheetSha256?.slice(0, 16) ?? '—'}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-6 bg-[#141821] border border-[#252d3d] rounded-md text-xs text-slate-400">
                Select an animation asset version to inspect its complete production lineage.
              </div>
            )}
          </div>
        )}

        {/* ================= 6. UNITY 2D EXPORT ================= */}
        {subTab === 'unity_export' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {/* Plan Unity 2D Import */}
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Plan Unity Asset Import (2D & 3D · Approval & Pre-Import Backup)
                  </h2>
                  <ContextualHelp
                    title="Safe Unity Asset Importer (2D & 3D)"
                    explanation="Plans all 2D PNGs/spritesheets/.meta/.anim, 2D Skeletal rig/clip files, or 3D Character Skeleton JSON + 3D AnimationClip YAML (.anim) + Unity Humanoid/Generic Avatar setup before writing anything. Requires explicit human approval and creates binary backups + a non-destructive Git checkpoint."
                    warning="Existing Unity files are never silently overwritten. Native binary .fbx files are never fabricated. Selective rollback restores original files and preserves post-import external edits."
                    helpTopicId="chapter-k"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>

                {approvedVersions.length === 0 ? (
                  <p className="text-amber-300">
                    Only human-approved asset revisions that passed mandatory Visual Consistency Validation can be planned for Unity import. Approve a revision in Review & Timeline first.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-slate-400 mb-1">Approved Asset Revision</label>
                      <select
                        value={unityVersionId}
                        onChange={(e) => setUnityVersionId(e.target.value)}
                        className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                      >
                        {approvedVersions.map((v) => {
                          const skel3d = (workspace?.skeletons3d ?? []).find((s) => s.assetVersionId === v.id);
                          const isSkel2d = (workspace?.skeletalRigs ?? []).some((r) => r.assetVersionId === v.id);
                          const badge = skel3d
                            ? `[3D ${skel3d.rigType}]`
                            : isSkel2d
                              ? '[2D Skeletal]'
                              : '[2D Frame]';
                          return (
                            <option key={v.id} value={v.id}>
                              {v.assetId} · rev {v.revisionNumber} {badge} ({v.fps}fps)
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    {unitySelectedRig && (
                      <div className="p-2.5 bg-blue-950/30 border border-blue-800/60 rounded space-y-1 text-[11px] text-blue-200">
                        <div className="font-semibold flex items-center justify-between gap-2">
                          <span>2D Skeletal Unity Export Target</span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 bg-[#0e1116] border border-blue-700/70 rounded">
                            Required Unity Package: {unitySelectedRig.targetUnityPackage}
                          </span>
                        </div>
                        <p className="text-blue-200/85">
                          Exports layered character PNGs + single-sprite <code className="font-mono">.png.meta</code>,{' '}
                          <code className="font-mono">*_SkeletalRig.json</code>, <code className="font-mono">*_SkeletalClip.json</code>,{' '}
                          <code className="font-mono">*_SkeletalClip.anim</code> (Unity YAML bone curves), and{' '}
                          <code className="font-mono">*_Unity2DSkeletalSetup.json</code>. Third-party Spine/Live2D formats are not fabricated.
                        </p>
                      </div>
                    )}
                    {unitySelectedSkeleton3d && unitySelectedClip3d && (
                      <div className="p-2.5 bg-indigo-950/35 border border-indigo-800/60 rounded space-y-1 text-[11px] text-indigo-200">
                        <div className="font-semibold flex items-center justify-between gap-2">
                          <span>3D Character Unity Export Target ({unitySelectedSkeleton3d.rigType.toUpperCase()})</span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 bg-[#0e1116] border border-indigo-700/70 rounded">
                            Avatar: {unitySelectedSkeleton3d.rigType === 'humanoid' ? 'Humanoid (animationType=3)' : 'Generic (animationType=2)'}
                          </span>
                        </div>
                        <p className="text-indigo-200/85">
                          Exports <code className="font-mono">*_Skeleton3D.json</code>, <code className="font-mono">*_MotionClip3D.json</code>,{' '}
                          <code className="font-mono">*_Motion3D.anim</code> (3D Unity Euler/Position bone curves, root motion: <code className="font-mono">{unitySelectedClip3d.rootMotionMode}</code>), and{' '}
                          <code className="font-mono">*_Unity3DAvatarSetup.json</code>. Native binary <code className="font-mono">.fbx</code> files are NOT fabricated and verified absent by post-import checks.
                        </p>
                      </div>
                    )}
                    <div>
                      <label className="block text-slate-400 mb-1">Unity Project Destination Directory</label>
                      <input
                        type="text"
                        value={unityDestDir}
                        onChange={(e) => setUnityDestDir(e.target.value)}
                        className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-slate-400 mb-1">Pixels Per Unit</label>
                        <input
                          type="number"
                          min={1}
                          max={1024}
                          value={unityPpu}
                          onChange={(e) => setUnityPpu(Number(e.target.value))}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Filter Mode</label>
                        <select
                          value={unityFilterMode}
                          onChange={(e) => setUnityFilterMode(e.target.value as 'Point' | 'Bilinear' | 'Trilinear')}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded text-slate-100"
                        >
                          <option value="Point">Point (Pixel Art)</option>
                          <option value="Bilinear">Bilinear</option>
                          <option value="Trilinear">Trilinear</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">Clip FPS</label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={unityFps}
                          onChange={(e) => setUnityFps(Number(e.target.value))}
                          className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                        />
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={unityLoopTime}
                        onChange={(e) => setUnityLoopTime(e.target.checked)}
                      />
                      Unity AnimationClip Loop Time
                    </label>
                    <div>
                      <button
                        type="button"
                        disabled={busy || !unityVersionId || !unityDestDir.trim()}
                        onClick={() =>
                          runAction(async () => {
                            await onPlanUnityImport({
                              projectId: project.id,
                              assetVersionId: unityVersionId,
                              actorMemberId: actorId,
                              destinationDir: unityDestDir.trim(),
                              pixelsPerUnit: unityPpu,
                              filterMode: unityFilterMode,
                              fps: unityFps,
                              loopTime: unityLoopTime,
                            });
                          }, 'Staged Unity 2D import plan. Review proposed files and approve to execute.')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded"
                      >
                        <FolderOutput className="w-3.5 h-3.5" aria-hidden="true" />
                        Plan Unity 2D Import
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Staged & Executed Unity Imports */}
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3 text-xs">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Unity 2D Import History & Rollback ({workspace?.unityImports.length ?? 0})
                </h2>

                {lastRollbackSummary && (
                  <div className="p-2.5 bg-blue-950/40 border border-blue-800/70 rounded text-[11px] text-blue-200 space-y-0.5">
                    <div className="font-semibold">Selective Rollback Completed ({lastRollbackSummary.importId})</div>
                    <div>
                      Restored overwritten: {lastRollbackSummary.restoredFiles.length} · Deleted new:{' '}
                      {lastRollbackSummary.deletedFiles.length} · Preserved external edits:{' '}
                      {lastRollbackSummary.preservedExternalEdits.length}
                    </div>
                  </div>
                )}

                {!workspace?.unityImports.length ? (
                  <p className="text-slate-400">No Unity 2D imports planned yet.</p>
                ) : (
                  <div className="space-y-3 max-h-[480px] overflow-y-auto">
                    {workspace.unityImports.map((imp) => {
                      const hasOverwrites = imp.overwrittenFiles.length > 0;
                      const allowOverwrite = Boolean(overwriteConfirmMap[imp.id]);
                      return (
                        <div key={imp.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-mono text-[11px] text-slate-200 truncate">
                              {imp.destinationDir} ({imp.id})
                            </div>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${statusBadgeClass(imp.approvalStatus)}`}
                            >
                              {imp.approvalStatus}
                            </span>
                          </div>

                          <div className="text-[11px] font-mono text-slate-400">
                            SpriteMode: {imp.unityImportConfig.spriteMode} · Slices: {imp.unityImportConfig.slices.length}{' '}
                            · PPU: {imp.unityImportConfig.pixelsPerUnit} · Filter: {imp.unityImportConfig.filterMode} ·{' '}
                            {imp.unityImportConfig.fps}fps
                            {imp.unityImportConfig.requiredUnityPackages && imp.unityImportConfig.requiredUnityPackages.length > 0 && (
                              <span className="ml-2 px-1.5 py-0.5 text-[10px] rounded bg-blue-950/60 text-blue-300 border border-blue-800/70">
                                Pkg: {imp.unityImportConfig.requiredUnityPackages.join(', ')}
                              </span>
                            )}
                          </div>

                          <div className="space-y-1 max-h-28 overflow-y-auto">
                            {imp.proposedFiles.map((f) => (
                              <div key={f.relativePath} className="flex items-center justify-between text-[11px] font-mono">
                                <span className="truncate text-slate-300">{f.relativePath}</span>
                                <span
                                  className={`px-1 rounded text-[10px] ${
                                    f.action === 'overwrite'
                                      ? 'bg-amber-950/70 text-amber-300'
                                      : 'bg-emerald-950/60 text-emerald-300'
                                  }`}
                                >
                                  {f.action}
                                </span>
                              </div>
                            ))}
                          </div>

                          {imp.approvalStatus === 'awaiting_approval' && (
                            <div className="space-y-2 pt-1 border-t border-[#252d3d]">
                              {hasOverwrites && (
                                <label className="flex items-center gap-2 text-[11px] text-amber-300">
                                  <input
                                    type="checkbox"
                                    checked={allowOverwrite}
                                    onChange={(e) =>
                                      setOverwriteConfirmMap((m) => ({ ...m, [imp.id]: e.target.checked }))
                                    }
                                  />
                                  Explicitly confirm overwriting {imp.overwrittenFiles.length} existing Unity file(s)
                                  (pre-import binary backup will be created)
                                </label>
                              )}
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy || (hasOverwrites && !allowOverwrite)}
                                  onClick={() =>
                                    runAction(async () => {
                                      await onApproveUnityImport({
                                        projectId: project.id,
                                        importId: imp.id,
                                        actorMemberId: actorId,
                                        actorType: 'human',
                                        decision: 'approve',
                                        allowOverwrite,
                                      });
                                    }, 'Approved and executed Unity 2D import with pre-import backup and post-import validation.')
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium rounded"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Approve & Execute Import
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(async () => {
                                      await onApproveUnityImport({
                                        projectId: project.id,
                                        importId: imp.id,
                                        actorMemberId: actorId,
                                        actorType: 'human',
                                        decision: 'reject',
                                      });
                                    }, 'Rejected staged Unity 2D import plan.')
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900/60 hover:bg-red-800/70 text-red-100 rounded border border-red-800/70"
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                          )}

                          {imp.postImportValidation && (
                            <div className="p-2 bg-[#141821] border border-[#252d3d] rounded space-y-1 text-[11px]">
                              <div className="font-semibold text-slate-200">
                                Post-Import Validation:{' '}
                                {imp.postImportValidation.passed ? 'PASSED (Unity-Ready)' : 'FAILED'}
                              </div>
                              {imp.postImportValidation.checks.map((c) => (
                                <div key={c.check} className="flex items-center gap-1.5 font-mono text-[10px]">
                                  <span className={c.passed ? 'text-emerald-400' : 'text-red-400'}>
                                    [{c.passed ? 'OK' : 'FAIL'}]
                                  </span>
                                  <span className="text-slate-300">{c.check}:</span>
                                  <span className="text-slate-400 truncate">{c.detail}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          {imp.approvalStatus === 'imported' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runAction(async () => {
                                  const res = await onRollbackUnityImport({
                                    projectId: project.id,
                                    importId: imp.id,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                  });
                                  setLastRollbackSummary({ importId: imp.id, ...res });
                                }, 'Completed selective Unity import rollback (external edits preserved).')
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-950/60 hover:bg-amber-900/60 text-amber-200 border border-amber-800/70 rounded"
                            >
                              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                              Selective Rollback Import
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= 7. PROVIDERS & BUDGETS ================= */}
        {subTab === 'providers' && (
          <div className="space-y-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Cloud Generation Provider Registry (Honest Capability & Credential Status)
                  </h2>
                  <ContextualHelp
                    title="Cloud Credentials & Security"
                    explanation="API keys are read exclusively from server-side environment variables (such as GEMINI_API_KEY) and are never stored in browser storage, frontend bundles, SQLite tables, or exported lineage manifests."
                    warning="If credentials are missing, the provider honestly reports BLOCKED_BY_MISSING_CREDENTIALS. Unverified future providers are disabled."
                    helpTopicId="chapter-l"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#252d3d] text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="p-2">Provider</th>
                      <th className="p-2">Model</th>
                      <th className="p-2">Availability</th>
                      <th className="p-2">Credential Env</th>
                      <th className="p-2">Animation Types</th>
                      <th className="p-2">Capabilities</th>
                      <th className="p-2">Cost Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1f2633]">
                    {(workspace?.providers ?? []).map((p) => (
                      <tr key={p.providerId} className="align-top">
                        <td className="p-2">
                          <div className="font-semibold text-slate-100">{p.displayName}</div>
                          <div className="font-mono text-[10px] text-slate-500">{p.providerId}</div>
                        </td>
                        <td className="p-2 font-mono text-[11px] text-slate-300">
                          {p.modelId} ({p.modelVersion})
                        </td>
                        <td className="p-2">
                          <span className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${statusBadgeClass(p.availability)}`}>
                            {p.availability}
                          </span>
                        </td>
                        <td className="p-2 font-mono text-[11px] text-slate-400">
                          {p.credentialEnvVar ?? 'None (Local Fixture)'}
                        </td>
                        <td className="p-2 font-mono text-[11px] text-slate-300">
                          {p.supportedAnimationTypes.join(', ')}
                        </td>
                        <td className="p-2 text-[11px] text-slate-400">
                          Max {p.maxResolutionPx}px · {p.maxFrames}f · Alpha:{p.supportsTransparency ? 'Y' : 'N'} · Ref:
                          {p.supportsReferenceInput ? 'Y' : 'N'} · RemoteCancel:{p.supportsRemoteCancellation ? 'Y' : 'N'}
                          <div className="mt-1 flex flex-wrap gap-1">
                            <span
                              className={`inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                                p.supportsStructuredSkeletalRig
                                  ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800/70'
                                  : 'bg-slate-800/80 text-slate-300 border-slate-700'
                              }`}
                            >
                              {p.supportsStructuredSkeletalRig ? '2D Skeletal Rig' : 'No 2D Rig'}
                            </span>
                            <span
                              className={`inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                                p.supportsStructured3DMotion
                                  ? 'bg-indigo-950/60 text-indigo-300 border-indigo-800/70'
                                  : 'bg-slate-800/80 text-slate-400 border-slate-700'
                              }`}
                            >
                              {p.supportsStructured3DMotion ? '3D Motion Curves' : 'No 3D Motion'}
                            </span>
                            <span className="inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border bg-slate-800/80 text-slate-400 border-slate-700">
                              RefVideo:{p.supportsReferenceVideoToMotion ? 'Y' : 'N'} · NativeFBX:{p.supportsNativeFbxExport ? 'Y' : 'N'}
                            </span>
                          </div>
                          {p.skeletalDataDisclosure && (
                            <div className="text-[10px] text-blue-300/90 mt-0.5">{p.skeletalDataDisclosure}</div>
                          )}
                          {p.motion3dDataDisclosure && (
                            <div className="text-[10px] text-indigo-300/90 mt-0.5">{p.motion3dDataDisclosure}</div>
                          )}
                          <div className="text-[10px] text-slate-500 mt-0.5">{p.notes}</div>
                        </td>
                        <td className="p-2 font-mono text-[11px] text-slate-300">
                          {p.estimatedCostPerJobUsd != null
                            ? `$${p.estimatedCostPerJobUsd.toFixed(2)} (${p.costEstimateStatus})`
                            : p.costEstimateStatus}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Cost Controls Form */}
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3 text-xs max-w-2xl">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400" aria-hidden="true" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Project Cost Limits & Budget Enforcement
                </h2>
              </div>
              <p className="text-[11px] text-slate-400">
                Any paid generation job exceeding the per-job limit, remaining project budget, or optional user quota is automatically blocked with COST_LIMIT_REACHED before submission.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Per-Job Limit ($)</label>
                  <input
                    type="number"
                    step="0.50"
                    min={0}
                    value={perJobLimit}
                    onChange={(e) => setPerJobLimit(e.target.value)}
                    className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Project Budget ($)</label>
                  <input
                    type="number"
                    step="1.00"
                    min={0}
                    value={projectBudgetLimit}
                    onChange={(e) => setProjectBudgetLimit(e.target.value)}
                    className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">User Quota ($ opt)</label>
                  <input
                    type="number"
                    step="1.00"
                    min={0}
                    placeholder="None"
                    value={userQuotaLimit}
                    onChange={(e) => setUserQuotaLimit(e.target.value)}
                    className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Warning Threshold (%)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={warningThresholdPct}
                    onChange={(e) => setWarningThresholdPct(e.target.value)}
                    className="w-full px-2 py-1.5 bg-[#0e1116] border border-[#2a3346] rounded font-mono text-slate-100"
                  />
                </div>
              </div>
              {budget && (
                <div className="flex items-center gap-4 text-[11px] font-mono text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" aria-hidden="true" />
                    Estimated Total: ${budget.totalEstimatedUsd.toFixed(2)}
                  </span>
                  <span>Actual Total: ${budget.totalActualUsd.toFixed(2)}</span>
                </div>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      onUpdateBudget({
                        projectId: project.id,
                        actorMemberId: actorId,
                        perJobLimitUsd: Number(perJobLimit) || 0,
                        projectBudgetLimitUsd: Number(projectBudgetLimit) || 0,
                        userQuotaLimitUsd: userQuotaLimit.trim() ? Number(userQuotaLimit) : null,
                        warningThresholdPct: Number(warningThresholdPct) || 80,
                      }),
                    'Updated project animation cost budget limits.',
                  )
                }
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded"
              >
                Save Cost Budget
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
