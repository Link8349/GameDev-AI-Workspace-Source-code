import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  ClipboardCheck,
  FileCode2,
  History,
  Image as ImageIcon,
  Layers,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  ApproveArtBibleVersionInput,
  ApproveAssetContractInput,
  ApproveReferenceAssetInput,
  ArtBibleSections,
  ArtDirectionImpactReportRecord,
  ArtDirectionRule,
  ArtDirectionRuleClassification,
  ArtDirectionWorkspaceSnapshot,
  ArtProductionCategory,
  AssetProductionContractRecord,
  CompileAssetContractInput,
  CreateReferenceAssetInput,
  ProfileOverrideRule,
  Project,
  ReferenceAssetKind,
  ReferenceRole,
  SaveArtBibleDraftInput,
  SaveAssetRecipeInput,
  TeamWorkspaceSnapshot,
  UpsertArtDirectionProfileInput,
  UpsertCharacterProfileInput,
} from '../../shared/types';
import { ContextualHelp } from './ContextualHelp';
import { ScrollableTabBar } from './ScrollableTabBar';
import { resolveActiveActorMemberId } from '../utils/actorIdentity';
import { buildArtDirectionStatusSummary } from '../../shared/workspaceCapabilities';
import type { DeferredCacheStatus } from '../hooks/useDeferredWorkspaceCache';

export type ArtDirectionSubTab =
  | 'bible'
  | 'references'
  | 'characters'
  | 'profiles'
  | 'recipes'
  | 'compiler'
  | 'impact';

const ART_CATEGORIES: Array<{ value: ArtProductionCategory; label: string }> = [
  { value: 'character', label: 'Character Production' },
  { value: 'environment', label: 'Environment Production' },
  { value: 'prop', label: 'Prop Production' },
  { value: '2d_animation', label: '2D Animation Production' },
  { value: '2d_skeletal', label: '2D Skeletal Production' },
  { value: '3d_animation', label: '3D Animation Production' },
  { value: 'vfx', label: 'VFX Production' },
  { value: 'ui_art', label: 'UI Art Production' },
];

const REFERENCE_ROLES: Array<{ value: ReferenceRole; label: string }> = [
  { value: 'character_identity', label: 'Character Identity Reference' },
  { value: 'art_style', label: 'Art Style Reference' },
  { value: 'color', label: 'Color Reference' },
  { value: 'composition', label: 'Composition Reference' },
  { value: 'motion', label: 'Motion Reference' },
  { value: 'material', label: 'Material Reference' },
  { value: 'environment', label: 'Environment Reference' },
  { value: 'shape_silhouette', label: 'Shape & Silhouette Reference' },
];

const REFERENCE_KINDS: Array<{ value: ReferenceAssetKind; label: string }> = [
  { value: 'character_sheet', label: 'Character Reference Sheet' },
  { value: 'character_turnaround', label: 'Character Turnaround' },
  { value: 'character_pose', label: 'Character Expression / Pose' },
  { value: 'environment', label: 'Environment Reference' },
  { value: 'prop', label: 'Prop Reference' },
  { value: 'color_palette', label: 'Color Palette Reference' },
  { value: 'material', label: 'Material Reference' },
  { value: 'animation', label: 'Animation Reference' },
  { value: 'vfx', label: 'VFX Reference' },
  { value: 'ui', label: 'UI Visual Reference' },
  { value: 'approved_production_asset', label: 'Approved Production Asset' },
  { value: 'user_reference', label: 'User-Provided Visual Reference' },
];

const RULE_CLASSIFICATIONS: Array<{ value: ArtDirectionRuleClassification; label: string }> = [
  { value: 'mandatory', label: 'Mandatory Constraint' },
  { value: 'preferred', label: 'Preferred Characteristic' },
  { value: 'optional', label: 'Optional Stylistic Guidance' },
  { value: 'category', label: 'Category-Specific Constraint' },
  { value: 'technical', label: 'Technical Requirement' },
];

const STARTER_SECTIONS: ArtBibleSections = {
  globalArtDirection: {
    overallVision: 'Stylized action adventure with crisp gameplay silhouettes and controlled painterly detail.',
    artStyle: 'Stylized 2D painterly illustration',
    renderingStyle: 'Crisp ink outlines with soft cel-shaded value steps',
    visualIdentity: 'High-readability character silhouettes against atmospheric muted backgrounds',
    referenceInfluences: 'User-provided studio style sheets',
    atmosphere: 'Warm golden highlights with cool indigo ambient shadow',
    visualComplexity: 'Low background noise; focal detail around head and weapon',
    levelOfDetail: 'Readable at 1x Unity gameplay camera zoom',
  },
  colorAndLighting: {
    primaryPalette: ['#1E3A5F', '#E6B85C', '#F2E8D5'],
    secondaryPalette: ['#3A6B7C', '#8C4A32', '#262B36'],
    accentColors: ['#4DE1C1', '#FF6B4A'],
    colorRestrictions: 'No pure #000000 shadows; keep neon accents strictly for combat VFX.',
    lightingRules: 'Top-left 45-degree warm key light with cool rim separation.',
    contrast: '>= 30% luminance separation between foreground characters and playfield.',
    shadowBehavior: 'Cool tinted indigo shadows with grounded foot contact shadow.',
    highlightConventions: 'Warm specular accents restricted to metal trim and weapon edge.',
  },
  characterDesign: {
    proportions: 'Heroic stylized 2D silhouette',
    silhouetteRules: 'Unmistakable profile readable in solid black at 64px height.',
    headToBodyRatio: '1:5.5',
    anatomyConventions: 'Expressive hands/boots; clean simplified torso drapery.',
    clothingAndEquipment: 'Layered travel cloak, brass buckle harness, utility satchel.',
    facialDesign: 'Simplified expressive eyes/brows without micro-line clutter.',
    materialConventions: 'Matte woven cloth, brushed warm brass, worn leather.',
    distinctiveFeatures: 'Asymmetric shoulder mantle and glowing teal clasp.',
  },
  environmentAndProps: {
    environmentStyle: 'Hand-painted modular ruins and timber',
    architecturalLanguage: 'Beveled stone monoliths with geometric relief carvings',
    scaleConventions: '1 Unity unit = 1 meter',
    perspective: 'Orthographic side-view / 3/4 gameplay camera',
    materialProperties: 'Low-frequency painterly brush strokes without photo-grain',
    surfaceDetails: 'Edge wear and moss concentrated near ground contact',
    propDesignConventions: 'Interactive props use warmer saturation than static walls',
    environmentalLighting: 'Atmospheric depth fog separating foreground and backdrop',
  },
  animationDirection: {
    motionLanguage: 'Snappy anticipation, readable smear on apex, settled follow-through',
    animationTiming: '12 FPS for 2D frame-by-frame sprites; 30 FPS for skeletal/3D clips',
    weight: 'Grounded footsteps with secondary cloak lag',
    accelerationDeceleration: 'Ease-out into contact poses; fast ease-in on attack swings',
    anticipation: '2 wind-up frames before primary action',
    followThrough: 'Cloak and hair trail 1-2 frames behind torso stop',
    motionExaggeration: 'Moderate squash-and-stretch on jump takeoff and landing',
    loopConventions: 'Last frame smoothly bridges back to frame 1 with constant foot baseline',
    characterMotionRules: 'Preserve head-to-body ratio and silhouette volume across every frame',
  },
  vfxDirection: {
    effectShapes: 'Tapered calligraphic arcs and crisp geometric sparks',
    colorBehavior: 'Bright warm core fading into cool accent edge',
    particleDensity: 'Sparse high-readability shapes that do not obscure hurtboxes',
    motionBehavior: 'Fast initial burst with quick clean dissipation',
    opacity: 'Clean alpha-blended edges on transparent background',
    visualIntensity: 'Peak contrast reserved for hit-confirm frames',
    stylization: 'Hand-drawn 2D flipbook strokes matching character line weight',
    effectDuration: '0.25s-0.6s for combat impacts',
  },
  technicalStandards: {
    preferredResolutions: '256x256 or 512x512 per sprite frame; power-of-two sprite sheets',
    textureStandards: 'sRGB PNG with clean alpha; zero JPEG artifacts',
    fileFormats: 'PNG (2D frames/sheets), FBX (3D verified pipelines), JSON (metadata)',
    spriteConventions: 'Uniform frame cells with consistent bottom-center foot alignment',
    pixelsPerUnit: 100,
    pivotConventions: 'Bottom-Center (0.5, 0.0) for grounded characters',
    namingConventions: '<Category>_<Subject>_<Action>_v<Version>.png',
    folderStructure: 'Assets/Art/<Category>/<Subject>/',
    unityImportSettings: 'Sprite (2D and UI), Pixels Per Unit 100, Compression None for master',
  },
};

const STARTER_RULES: ArtDirectionRule[] = [
  {
    id: 'rule_alpha_transparent',
    classification: 'mandatory',
    category: '2d_animation',
    key: 'transparent_background',
    statement: '2D animation frames must preserve a clean transparent alpha channel.',
    requiredCapability: 'transparent_alpha',
  },
  {
    id: 'rule_silhouette',
    classification: 'mandatory',
    category: 'global',
    key: 'silhouette_readability',
    statement: 'All assets must preserve approved stylized silhouette proportions without photorealistic noise.',
    requiredCapability: null,
  },
  {
    id: 'rule_palette',
    classification: 'mandatory',
    category: 'global',
    key: 'palette_adherence',
    statement: 'Adhere to the approved Art Bible palette and avoid pure #000000 shadows.',
    requiredCapability: null,
  },
  {
    id: 'rule_lighting',
    classification: 'preferred',
    category: 'global',
    key: 'key_light_direction',
    statement: 'Prefer top-left 45-degree warm key light with cool ambient bounce.',
    requiredCapability: null,
  },
];

interface ArtDirectionWorkspaceProps {
  project: Project | null;
  workspace: ArtDirectionWorkspaceSnapshot | null;
  teamSnapshot: TeamWorkspaceSnapshot | null;
  activeMemberId: string | null;
  onRefresh: () => Promise<void>;
  onSaveArtBibleDraft: (input: SaveArtBibleDraftInput) => Promise<void>;
  onApproveArtBibleVersion: (input: ApproveArtBibleVersionInput) => Promise<ArtDirectionImpactReportRecord | void>;
  onCreateReferenceAsset: (input: CreateReferenceAssetInput) => Promise<void>;
  onApproveReferenceAsset: (input: ApproveReferenceAssetInput) => Promise<void>;
  onUpsertCharacterProfile: (input: UpsertCharacterProfileInput) => Promise<void>;
  onUpsertArtDirectionProfile: (input: UpsertArtDirectionProfileInput) => Promise<void>;
  onSaveAssetRecipe: (input: SaveAssetRecipeInput) => Promise<void>;
  onCompileAssetContract: (input: CompileAssetContractInput) => Promise<AssetProductionContractRecord | void>;
  onApproveAssetContract: (input: ApproveAssetContractInput) => Promise<AssetProductionContractRecord | void>;
  onOpenHelpTopic: (topicId: string) => void;
  loadingState?: DeferredCacheStatus;
  loadError?: string | null;
  onRetryLoad?: () => Promise<void> | void;
}

export function ArtDirectionWorkspace({
  project,
  workspace,
  teamSnapshot,
  activeMemberId,
  onRefresh,
  onSaveArtBibleDraft,
  onApproveArtBibleVersion,
  onCreateReferenceAsset,
  onApproveReferenceAsset,
  onUpsertCharacterProfile,
  onUpsertArtDirectionProfile,
  onSaveAssetRecipe,
  onCompileAssetContract,
  onApproveAssetContract,
  onOpenHelpTopic,
  loadingState,
  loadError,
  onRetryLoad,
}: ArtDirectionWorkspaceProps) {
  const [subTab, setSubTab] = useState<ArtDirectionSubTab>('bible');
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  const actorId = resolveActiveActorMemberId(activeMemberId, teamSnapshot?.members);
  const activeMember = teamSnapshot?.members.find((m) => m.id === actorId) ?? null;

  // --- Art Bible Draft Editor State ---
  const [bibleTitle, setBibleTitle] = useState('Project Art Bible');
  const [bibleSummary, setBibleSummary] = useState('Initial project visual direction and technical rules');
  const [bibleSections, setBibleSections] = useState<ArtBibleSections>(STARTER_SECTIONS);
  const [bibleRules, setBibleRules] = useState<ArtDirectionRule[]>(STARTER_RULES);
  const [newRuleClass, setNewRuleClass] = useState<ArtDirectionRuleClassification>('mandatory');
  const [newRuleCat, setNewRuleCat] = useState<ArtProductionCategory | 'global'>('global');
  const [newRuleKey, setNewRuleKey] = useState('');
  const [newRuleStatement, setNewRuleStatement] = useState('');
  const [newRuleCap, setNewRuleCap] = useState('');
  const [approvalNote, setApprovalNote] = useState('');

  // Sync draft editor when latest Art Bible version loads for the project
  useEffect(() => {
    if (!workspace) return;
    if (workspace.artBible) {
      setBibleTitle(workspace.artBible.title);
    }
    const latest = workspace.versions[0];
    if (latest) {
      setBibleSections(latest.sections);
      setBibleRules(latest.rules);
      setBibleSummary(`Revision based on v${latest.versionNumber}`);
    } else {
      setBibleSections(STARTER_SECTIONS);
      setBibleRules(STARTER_RULES);
      setBibleSummary('Initial project visual direction and technical rules');
    }
  }, [workspace?.projectId, workspace?.versions[0]?.id]);

  // --- Reference Asset Form State ---
  const [refName, setRefName] = useState('');
  const [refKind, setRefKind] = useState<ReferenceAssetKind>('character_sheet');
  const [refRole, setRefRole] = useState<ReferenceRole>('character_identity');
  const [refRelativePath, setRefRelativePath] = useState('Assets/Art/References/Hero_Turnaround_v1.png');
  const [refNotes, setRefNotes] = useState('');
  const [refPreviewDataUrl, setRefPreviewDataUrl] = useState<string | null>(null);
  const [refMimeType, setRefMimeType] = useState<string | null>('image/png');
  const [refByteSize, setRefByteSize] = useState<number>(0);

  // --- Character Identity Form State ---
  const [charName, setCharName] = useState('');
  const [charDesc, setCharDesc] = useState('');
  const [charFrontRefId, setCharFrontRefId] = useState('');
  const [charSideRefId, setCharSideRefId] = useState('');
  const [charBackRefId, setCharBackRefId] = useState('');
  const [charSelectedRefs, setCharSelectedRefs] = useState<string[]>([]);
  const [charPaletteText, setCharPaletteText] = useState('#1E3A5F, #E6B85C, #4DE1C1');
  const [charProportions, setCharProportions] = useState('1:5.5 heroic stylized silhouette');
  const [charEquipment, setCharEquipment] = useState('Travel cloak, brass harness, utility satchel');
  const [charDistinctive, setCharDistinctive] = useState('Asymmetric mantle and glowing teal clasp');

  // --- Production Profile Form State ---
  const [profCategory, setProfCategory] = useState<ArtProductionCategory>('2d_animation');
  const [profName, setProfName] = useState('2D Character Sprite Animation Profile');
  const [profResolutionPx, setProfResolutionPx] = useState(512);
  const [profFps, setProfFps] = useState(12);
  const [profProcessingText, setProfProcessingText] = useState(
    'frame_extraction, alpha_cleanup, sprite_sheet_pack, metadata_export',
  );
  const [profValidationText, setProfValidationText] = useState(
    'uniform_dimensions, alpha_channel_present, bottom_center_pivot',
  );
  const [profOverrideKey, setProfOverrideKey] = useState('');
  const [profOverrideVal, setProfOverrideVal] = useState('');
  const [profOverrideRationale, setProfOverrideRationale] = useState('');
  const [profOverrides, setProfOverrides] = useState<ProfileOverrideRule[]>([]);

  // --- Recipe Form State ---
  const [recipeName, setRecipeName] = useState('2D Character Walk Cycle');
  const [recipeCategory, setRecipeCategory] = useState<ArtProductionCategory>('2d_animation');
  const [recipeAssetType, setRecipeAssetType] = useState('walk_cycle');
  const [recipeProfileId, setRecipeProfileId] = useState('');
  const [recipePromptTemplate, setRecipePromptTemplate] = useState(
    '8-frame side-view walk cycle loop on transparent background preserving approved character silhouette and foot contact line.',
  );
  const [recipeNegPromptTemplate, setRecipeNegPromptTemplate] = useState(
    'blurry outline, inconsistent head scale, solid white background, photorealistic noise',
  );
  const [recipeReqCapsText, setRecipeReqCapsText] = useState('transparent_alpha, character_reference');
  const [recipeReqRoles, setRecipeReqRoles] = useState<ReferenceRole[]>(['character_identity']);
  const [recipeFrames, setRecipeFrames] = useState(8);
  const [recipeFps, setRecipeFps] = useState(12);

  // --- Compiler & Contract Form State ---
  const [compAssetId, setCompAssetId] = useState('hero_walk_cycle_01');
  const [compCategory, setCompCategory] = useState<ArtProductionCategory>('2d_animation');
  const [compAssetType, setCompAssetType] = useState('walk_cycle');
  const [compProfileId, setCompProfileId] = useState('');
  const [compRecipeId, setCompRecipeId] = useState('');
  const [compCharacterId, setCompCharacterId] = useState('');
  const [compProviderId, setCompProviderId] = useState('cloud_2d_image_standard');
  const [compPrompt, setCompPrompt] = useState('Generate Hero 8-frame side-view walk cycle animation.');
  const [compNegPrompt, setCompNegPrompt] = useState('solid background, inconsistent proportions');
  const [compTargetDir, setCompTargetDir] = useState('Assets/Art/Animations/Hero/Walk');
  const [compCostLimit, setCompCostLimit] = useState('2.50');
  const [compExtraCaps, setCompExtraCaps] = useState('');
  const [selectedContractId, setSelectedContractId] = useState<string | null>(null);
  const [alternativeNote, setAlternativeNote] = useState('');

  const approvedRefs = useMemo(
    () => (workspace?.references ?? []).filter((r) => r.approvalStatus === 'approved'),
    [workspace?.references],
  );

  const selectedContract = useMemo(() => {
    const list = workspace?.contracts ?? [];
    if (selectedContractId) {
      return list.find((c) => c.id === selectedContractId) ?? list[0] ?? null;
    }
    return list[0] ?? null;
  }, [workspace?.contracts, selectedContractId]);

  useEffect(() => {
    if (!compProfileId && workspace?.profiles[0]) {
      setCompProfileId(workspace.profiles[0].id);
    }
    if (!recipeProfileId && workspace?.profiles[0]) {
      setRecipeProfileId(workspace.profiles[0].id);
    }
  }, [workspace?.profiles, compProfileId, recipeProfileId]);

  const runAction = async (fn: () => Promise<void>, successMsg?: string) => {
    setBusy(true);
    setErrorBanner(null);
    setSuccessBanner(null);
    try {
      await fn();
      if (successMsg) setSuccessBanner(successMsg);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Art Direction action failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0e1116] text-slate-400 text-xs">
        Select or register a game project to open the Project Art Direction System.
      </div>
    );
  }

  if (!workspace) {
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
            <p className="font-medium text-slate-100">Unable to load Project Art Direction workspace</p>
            <p className="text-xs text-slate-400">
              {loadError || 'An unexpected error occurred while retrieving Art Direction data.'}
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
        <Palette className={`w-6 h-6 text-blue-400 ${isLoading ? 'animate-pulse' : ''}`} aria-hidden="true" />
        <p className="text-slate-200 font-medium">
          {isLoading ? 'Loading Project Art Direction workspace...' : 'Preparing Project Art Direction workspace...'}
        </p>
        <p className="text-xs text-slate-500">
          Fetching Art Bible versions, visual references, recipes, and production contracts for {project.name}.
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

  const activeApproved = workspace?.activeApprovedVersion ?? null;
  const blockedContractsCount = (workspace?.contracts ?? []).filter(
    (c) => c.approvalStatus === 'blocked' || c.approvalStatus === 'invalidated',
  ).length;

  const handleUploadPreviewFile = (file: File | null) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setErrorBanner('Only PNG, JPEG, or WebP reference image previews are permitted.');
      return;
    }
    if (file.size > 1_500_000) {
      setErrorBanner('Reference preview file exceeds 1.5 MB inline limit.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      setRefPreviewDataUrl(result);
      setRefMimeType(file.type);
      setRefByteSize(file.size);
      if (!refName) {
        setRefName(file.name.replace(/\.[^.]+$/, ''));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleUseRecipeInCompiler = (recipeId: string) => {
    const rcp = workspace?.recipes.find((r) => r.id === recipeId);
    if (!rcp) return;
    setCompRecipeId(rcp.id);
    setCompCategory(rcp.assetCategory);
    setCompAssetType(rcp.assetType);
    if (rcp.profileId) setCompProfileId(rcp.profileId);
    setCompPrompt(rcp.promptTemplate);
    setCompNegPrompt(rcp.negativePromptTemplate ?? '');
    setSubTab('compiler');
    setSuccessBanner(
      `Loaded Recipe "${rcp.name}" v${rcp.version} into Compiler. Reusing a recipe creates a new contract requiring explicit approval.`,
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0e1116] text-slate-200 overflow-hidden">
      {/* Header Bar */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Palette className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold text-slate-100 truncate">
                Project Art Direction System
              </h2>
              <ContextualHelp
                title="Project Art Direction Authority"
                explanation="Defines the centralized, version-controlled Art Bible, Reference Library, Persistent Character Identities, Production Profiles, Basic Recipes, and Art Direction Compiler for this project."
                warning="Mandatory Art Bible rules cannot be silently overridden. Modifying an Art Bible invalidates prior contract approvals without silently altering existing assets. Animation Studio supports 2D Frame, 2D Skeletal, and 3D Character workflows locally; VFX & Environment remains Planned, and live Cloud Generation requires configured API credentials."
                helpTopicId="chapter-f"
                onOpenHelpTopic={onOpenHelpTopic}
              />
              {activeApproved ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono bg-emerald-950/60 border border-emerald-800/70 text-emerald-300 rounded">
                  <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                  Approved Art Bible v{activeApproved.versionNumber}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono bg-amber-950/60 border border-amber-800/70 text-amber-300 rounded">
                  <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                  No Approved Art Bible
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 truncate">
              Actor: <span className="text-slate-200">{activeMember ? `${activeMember.displayName} (${activeMember.role})` : actorId}</span>
              {' · '}
              <span>{approvedRefs.length} approved refs</span>
              {' · '}
              <span>{workspace?.characters.length ?? 0} characters</span>
              {' · '}
              <span>{workspace?.contracts.length ?? 0} contracts</span>
              {blockedContractsCount > 0 && (
                <span className="text-amber-400"> · {blockedContractsCount} blocked/invalidated</span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(() => {
            const capSummary = buildArtDirectionStatusSummary();
            return (
              <span
                title={capSummary.tooltip}
                className="hidden xl:inline-flex items-center gap-1.5 px-2 py-1 text-[10px] text-slate-300 bg-[#19202e] border border-[#252d3d] rounded max-w-[380px] truncate"
              >
                <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                <span className="truncate">{capSummary.badgeText}</span>
              </span>
            );
          })()}
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction(onRefresh, 'Refreshed Art Direction workspace.')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-300 hover:text-white bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <ScrollableTabBar
        ariaLabel="Art Direction sections"
        activeTab={subTab}
        onSelectTab={setSubTab}
        className="px-4 py-1.5 bg-[#12161f] border-b border-[#252d3d]"
        tabClassName="px-2.5 py-1.5 text-xs font-medium rounded"
        tabs={[
          { id: 'bible', label: 'Art Bible', icon: BookMarked, count: workspace?.versions.length ?? 0 },
          { id: 'references', label: 'Reference Library', icon: ImageIcon, count: workspace?.references.length ?? 0 },
          { id: 'characters', label: 'Characters', icon: UserCheck, count: workspace?.characters.length ?? 0 },
          { id: 'profiles', label: 'Production Profiles', icon: Layers, count: workspace?.profiles.length ?? 0 },
          { id: 'recipes', label: 'Recipes', icon: Sparkles, count: workspace?.recipes.length ?? 0 },
          { id: 'compiler', label: 'Compiler & Contracts', icon: FileCode2, count: workspace?.contracts.length ?? 0 },
          { id: 'impact', label: 'Impact & Versions', icon: History, count: workspace?.impactReports.length ?? 0 },
        ]}
      />

      {/* Feedback Banners */}
      {errorBanner && (
        <div
          role="alert"
          className="mx-4 mt-3 px-3 py-2 bg-red-950/60 border border-red-800/80 rounded text-xs text-red-200 flex items-center justify-between gap-2 shrink-0"
        >
          <span className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />
            {errorBanner}
          </span>
          <button type="button" onClick={() => setErrorBanner(null)} className="text-[11px] text-red-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}
      {successBanner && (
        <div
          role="status"
          className="mx-4 mt-3 px-3 py-2 bg-emerald-950/50 border border-emerald-800/70 rounded text-xs text-emerald-200 flex items-center justify-between gap-2 shrink-0"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            {successBanner}
          </span>
          <button type="button" onClick={() => setSuccessBanner(null)} className="text-[11px] text-emerald-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* ======================== TAB 1: ART BIBLE ======================== */}
        {subTab === 'bible' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* Left 2 Columns: Structured Art Bible Editor */}
            <div className="xl:col-span-2 space-y-4">
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-100">Structured Project Art Bible</h3>
                    <p className="text-[11px] text-slate-400">
                      Every save creates a new draft version. Approving a version makes it active and runs Change Impact Analysis.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () =>
                          onSaveArtBibleDraft({
                            projectId: project.id,
                            actorMemberId: actorId,
                            title: bibleTitle,
                            summary: bibleSummary,
                            sections: bibleSections,
                            rules: bibleRules,
                          }),
                        'Saved new Project Art Bible draft version.',
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Save New Draft Version
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Art Bible Title</span>
                    <input
                      type="text"
                      value={bibleTitle}
                      onChange={(e) => setBibleTitle(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Version Change Summary</span>
                    <input
                      type="text"
                      value={bibleSummary}
                      onChange={(e) => setBibleSummary(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                    />
                  </label>
                </div>

                {/* 7 Structured Categories */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  {/* Global Art Direction */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      1. Global Art Direction
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Art Style</span>
                      <input
                        type="text"
                        value={bibleSections.globalArtDirection.artStyle}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            globalArtDirection: { ...s.globalArtDirection, artStyle: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Rendering Style</span>
                      <input
                        type="text"
                        value={bibleSections.globalArtDirection.renderingStyle}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            globalArtDirection: { ...s.globalArtDirection, renderingStyle: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Overall Artistic Vision</span>
                      <textarea
                        rows={2}
                        dir="auto"
                        value={bibleSections.globalArtDirection.overallVision}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            globalArtDirection: { ...s.globalArtDirection, overallVision: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded [unicode-bidi:plaintext]"
                      />
                    </label>
                  </div>

                  {/* Color and Lighting */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      2. Color & Lighting
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Primary Palette (comma-separated hex)</span>
                      <input
                        type="text"
                        value={bibleSections.colorAndLighting.primaryPalette.join(', ')}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            colorAndLighting: {
                              ...s.colorAndLighting,
                              primaryPalette: e.target.value
                                .split(',')
                                .map((c) => c.trim())
                                .filter(Boolean),
                            },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs font-mono bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Lighting Rules</span>
                      <input
                        type="text"
                        value={bibleSections.colorAndLighting.lightingRules}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            colorAndLighting: { ...s.colorAndLighting, lightingRules: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Color Restrictions & Shadow Behavior</span>
                      <input
                        type="text"
                        value={bibleSections.colorAndLighting.colorRestrictions}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            colorAndLighting: { ...s.colorAndLighting, colorRestrictions: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                  </div>

                  {/* Character Design */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      3. Character Design
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Proportions & Head-to-Body Ratio</span>
                      <input
                        type="text"
                        value={bibleSections.characterDesign.headToBodyRatio}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            characterDesign: { ...s.characterDesign, headToBodyRatio: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Silhouette Rules</span>
                      <input
                        type="text"
                        value={bibleSections.characterDesign.silhouetteRules}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            characterDesign: { ...s.characterDesign, silhouetteRules: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                  </div>

                  {/* Environment & Props */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      4. Environment & Props
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Environment Style</span>
                      <input
                        type="text"
                        value={bibleSections.environmentAndProps.environmentStyle}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            environmentAndProps: { ...s.environmentAndProps, environmentStyle: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Scale & Perspective Conventions</span>
                      <input
                        type="text"
                        value={bibleSections.environmentAndProps.perspective}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            environmentAndProps: { ...s.environmentAndProps, perspective: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                  </div>

                  {/* Animation Direction */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      5. Animation Direction
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Motion Language & Timing</span>
                      <input
                        type="text"
                        value={bibleSections.animationDirection.animationTiming}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            animationDirection: { ...s.animationDirection, animationTiming: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">Loop & Character Motion Rules</span>
                      <input
                        type="text"
                        value={bibleSections.animationDirection.loopConventions}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            animationDirection: { ...s.animationDirection, loopConventions: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                  </div>

                  {/* VFX & Technical Standards */}
                  <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide">
                      6 & 7. VFX Direction & Technical Standards
                    </h4>
                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-slate-400">VFX Stylization & Opacity</span>
                      <input
                        type="text"
                        value={bibleSections.vfxDirection.stylization}
                        onChange={(e) =>
                          setBibleSections((s) => ({
                            ...s,
                            vfxDirection: { ...s.vfxDirection, stylization: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-0.5">
                        <span className="text-[10px] text-slate-400">Unity Pixels Per Unit</span>
                        <input
                          type="number"
                          min={1}
                          value={bibleSections.technicalStandards.pixelsPerUnit}
                          onChange={(e) =>
                            setBibleSections((s) => ({
                              ...s,
                              technicalStandards: {
                                ...s.technicalStandards,
                                pixelsPerUnit: Number(e.target.value) || 100,
                              },
                            }))
                          }
                          className="w-full px-2 py-1 text-xs font-mono bg-[#141821] border border-[#252d3d] rounded"
                        />
                      </label>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] text-slate-400">Folder Structure</span>
                        <input
                          type="text"
                          value={bibleSections.technicalStandards.folderStructure}
                          onChange={(e) =>
                            setBibleSections((s) => ({
                              ...s,
                              technicalStandards: { ...s.technicalStandards, folderStructure: e.target.value },
                            }))
                          }
                          className="w-full px-2 py-1 text-xs font-mono bg-[#141821] border border-[#252d3d] rounded"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              {/* Rule Classification Manager */}
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold text-slate-100">
                      Classified Art Direction Rules ({bibleRules.length})
                    </h3>
                    <ContextualHelp
                      title="Rule Enforcement Classification"
                      explanation="Mandatory rules are hard constraints enforced by the Art Direction Compiler. Neither Agents nor lower-level Production Profiles may silently override mandatory constraints."
                      warning="If a mandatory rule requires a provider capability (such as transparent_alpha) that the chosen provider lacks, compilation flags it as blockingUnsupportedMandatory."
                      helpTopicId="chapter-f"
                      onOpenHelpTopic={onOpenHelpTopic}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  {bibleRules.map((rule) => (
                    <div
                      key={rule.id}
                      className="flex items-start justify-between gap-2 p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                              rule.classification === 'mandatory'
                                ? 'bg-red-950/70 border border-red-800/80 text-red-300'
                                : rule.classification === 'technical'
                                  ? 'bg-blue-950/70 border border-blue-800/80 text-blue-300'
                                  : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {rule.classification}
                          </span>
                          <span className="font-mono text-[11px] text-slate-200">{rule.key}</span>
                          <span className="text-[10px] text-slate-400">[{rule.category}]</span>
                          {rule.requiredCapability && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono bg-amber-950/60 border border-amber-800/70 text-amber-300 rounded">
                              requires: {rule.requiredCapability}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-300">{rule.statement}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBibleRules((prev) => prev.filter((r) => r.id !== rule.id))}
                        aria-label={`Remove rule ${rule.key}`}
                        className="p-1 text-slate-500 hover:text-red-400 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Add Rule Row */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2 border-t border-[#252d3d]">
                  <select
                    value={newRuleClass}
                    onChange={(e) => setNewRuleClass(e.target.value as ArtDirectionRuleClassification)}
                    className="md:col-span-2 px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    {RULE_CLASSIFICATIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newRuleCat}
                    onChange={(e) => setNewRuleCat(e.target.value as ArtProductionCategory | 'global')}
                    className="md:col-span-2 px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    <option value="global">Global</option>
                    {ART_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder="Rule key (e.g. transparent_background)"
                    value={newRuleKey}
                    onChange={(e) => setNewRuleKey(e.target.value)}
                    className="md:col-span-2 px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                  <input
                    type="text"
                    placeholder="Constraint statement"
                    value={newRuleStatement}
                    onChange={(e) => setNewRuleStatement(e.target.value)}
                    className="md:col-span-3 px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                  <input
                    type="text"
                    placeholder="Required capability (optional)"
                    value={newRuleCap}
                    onChange={(e) => setNewRuleCap(e.target.value)}
                    className="md:col-span-2 px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newRuleKey.trim() || !newRuleStatement.trim()) return;
                      setBibleRules((prev) => [
                        ...prev,
                        {
                          id: `rule_${Date.now()}`,
                          classification: newRuleClass,
                          category: newRuleCat,
                          key: newRuleKey.trim(),
                          statement: newRuleStatement.trim(),
                          requiredCapability: newRuleCap.trim() || null,
                        },
                      ]);
                      setNewRuleKey('');
                      setNewRuleStatement('');
                      setNewRuleCap('');
                    }}
                    className="md:col-span-1 px-2 py-1.5 text-xs font-medium bg-[#1f293d] hover:bg-[#2a3854] text-slate-100 rounded"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>

            {/* Right Column: Art Bible Version History & Approval Gate */}
            <div className="space-y-4">
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                <h3 className="text-xs font-semibold text-slate-100">Art Bible Versions & Approval Gate</h3>
                <p className="text-[11px] text-slate-400">
                  Explicit human approval is required to activate an Art Bible version. Approving a newer version supersedes earlier versions and invalidates contracts bound to older versions.
                </p>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Approval Note (optional)</span>
                  <input
                    type="text"
                    placeholder="e.g. Approved for milestone 1 character production"
                    value={approvalNote}
                    onChange={(e) => setApprovalNote(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>

                <div className="space-y-2">
                  {(workspace?.versions ?? []).length === 0 ? (
                    <div className="p-3 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-[11px] text-slate-400">
                      No Art Bible versions saved yet. Review the structured sections on the left and click{' '}
                      <span className="text-slate-200 font-medium">Save New Draft Version</span>.
                    </div>
                  ) : (
                    (workspace?.versions ?? []).map((ver) => (
                      <div
                        key={ver.id}
                        className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-semibold text-slate-100">
                            v{ver.versionNumber}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                              ver.status === 'approved'
                                ? 'bg-emerald-950/70 border border-emerald-800/80 text-emerald-300'
                                : ver.status === 'superseded'
                                  ? 'bg-slate-800 text-slate-400'
                                  : 'bg-amber-950/70 border border-amber-800/80 text-amber-300'
                            }`}
                          >
                            {ver.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300">{ver.summary}</p>
                        <div className="text-[10px] font-mono text-slate-500">
                          {ver.rules.length} rules · sha256:{ver.contentHash.slice(0, 12)}
                        </div>
                        {ver.approvedBy && (
                          <div className="text-[10px] text-emerald-400">
                            Approved by {ver.approvedBy}
                          </div>
                        )}
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setBibleSections(ver.sections);
                              setBibleRules(ver.rules);
                              setBibleSummary(`Revision based on v${ver.versionNumber}`);
                            }}
                            className="px-2 py-1 text-[11px] bg-[#19202e] hover:bg-[#232d40] text-slate-300 rounded"
                          >
                            Load in Editor
                          </button>
                          {ver.status !== 'approved' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runAction(async () => {
                                  await onApproveArtBibleVersion({
                                    projectId: project.id,
                                    versionNumber: ver.versionNumber,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                    approvalNote: approvalNote.trim() || undefined,
                                  });
                                }, `Approved Project Art Bible v${ver.versionNumber}.`)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded"
                            >
                              <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                              Approve v{ver.versionNumber}
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB 2: REFERENCE LIBRARY ======================== */}
        {subTab === 'references' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">Register Visual Reference</h3>
                <ContextualHelp
                  title="Explicit Reference Roles"
                  explanation="Every visual reference carries an explicit role (such as Character Identity, Art Style, Color, or Motion) and a SHA-256 content hash so the Art Direction Compiler can verify provider support."
                  warning="Project paths are confined inside the project root (no absolute paths, .. traversal, or .git/Library paths). References require explicit human approval before compilation."
                  helpTopicId="chapter-f"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Reference Name</span>
                <input
                  type="text"
                  placeholder="e.g. Hero Front Turnaround Sheet"
                  value={refName}
                  onChange={(e) => setRefName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Reference Role</span>
                  <select
                    value={refRole}
                    onChange={(e) => setRefRole(e.target.value as ReferenceRole)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    {REFERENCE_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Asset Kind</span>
                  <select
                    value={refKind}
                    onChange={(e) => setRefKind(e.target.value as ReferenceAssetKind)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    {REFERENCE_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Project-Relative Asset Path</span>
                <input
                  type="text"
                  value={refRelativePath}
                  onChange={(e) => setRefRelativePath(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Optional Image Preview (PNG/JPEG/WebP, &lt;= 1.5 MB)</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleUploadPreviewFile(e.target.files?.[0] ?? null)}
                  className="w-full text-[11px] text-slate-300 file:mr-2 file:px-2 file:py-1 file:rounded file:border-0 file:bg-[#1f293d] file:text-slate-200"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Usage Notes</span>
                <textarea
                  rows={2}
                  value={refNotes}
                  onChange={(e) => setRefNotes(e.target.value)}
                  placeholder="Clarify which visual elements to preserve from this reference"
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <button
                type="button"
                disabled={busy || !refName.trim()}
                onClick={() =>
                  runAction(async () => {
                    await onCreateReferenceAsset({
                      projectId: project.id,
                      actorMemberId: actorId,
                      name: refName.trim(),
                      assetKind: refKind,
                      role: refRole,
                      relativePath: refRelativePath.trim() || null,
                      sourceOrigin: refPreviewDataUrl ? 'user_upload' : 'project_file',
                      contentBase64OrText: refPreviewDataUrl ?? undefined,
                      mimeType: refMimeType,
                      byteSize: refByteSize,
                      previewDataUrl: refPreviewDataUrl,
                      notes: refNotes.trim(),
                    });
                    setRefName('');
                    setRefNotes('');
                    setRefPreviewDataUrl(null);
                  }, 'Registered reference asset (awaiting review).')
                }
                className="w-full py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
              >
                Add Reference Asset
              </button>
            </div>

            <div className="xl:col-span-2 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <h3 className="text-xs font-semibold text-slate-100">
                Project Reference Asset Library ({workspace?.references.length ?? 0})
              </h3>
              {(workspace?.references ?? []).length === 0 ? (
                <div className="p-4 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                  No visual references registered yet. Add Character Identity, Art Style, or Color references and approve them so the Art Direction Compiler can bind their SHA-256 hashes into production contracts.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(workspace?.references ?? []).map((ref) => (
                    <div
                      key={ref.id}
                      className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-100 truncate">{ref.name}</div>
                          <div className="text-[10px] font-mono text-blue-300">
                            {ref.role} · {ref.assetKind} · v{ref.version}
                          </div>
                        </div>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded shrink-0 ${
                            ref.approvalStatus === 'approved'
                              ? 'bg-emerald-950/70 border border-emerald-800/80 text-emerald-300'
                              : ref.approvalStatus === 'rejected'
                                ? 'bg-red-950/70 border border-red-800/80 text-red-300'
                                : 'bg-amber-950/70 border border-amber-800/80 text-amber-300'
                          }`}
                        >
                          {ref.approvalStatus}
                        </span>
                      </div>
                      {ref.previewDataUrl && (
                        <img
                          src={ref.previewDataUrl}
                          alt={ref.name}
                          className="w-full h-28 object-contain bg-[#141821] border border-[#252d3d] rounded"
                        />
                      )}
                      {ref.relativePath && (
                        <div className="text-[10px] font-mono text-slate-400 truncate">{ref.relativePath}</div>
                      )}
                      <div className="text-[10px] font-mono text-slate-500">
                        sha256: {ref.fileHash.slice(0, 16)}...
                      </div>
                      {ref.notes && <p className="text-[11px] text-slate-300">{ref.notes}</p>}
                      <div className="flex items-center gap-2 pt-1">
                        {ref.approvalStatus !== 'approved' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () =>
                                  onApproveReferenceAsset({
                                    projectId: project.id,
                                    referenceId: ref.id,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                    decision: 'approved',
                                  }),
                                `Approved reference "${ref.name}".`,
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-emerald-700 hover:bg-emerald-600 text-white rounded"
                          >
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            Approve
                          </button>
                        )}
                        {ref.approvalStatus !== 'rejected' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () =>
                                  onApproveReferenceAsset({
                                    projectId: project.id,
                                    referenceId: ref.id,
                                    actorMemberId: actorId,
                                    actorType: 'human',
                                    decision: 'rejected',
                                  }),
                                `Rejected reference "${ref.name}".`,
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-[#19202e] hover:bg-red-950/60 text-slate-300 hover:text-red-300 border border-[#252d3d] rounded"
                          >
                            <XCircle className="w-3 h-3" aria-hidden="true" />
                            Reject
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================== TAB 3: CHARACTERS ======================== */}
        {subTab === 'characters' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">Create Persistent Character Identity</h3>
                <ContextualHelp
                  title="Persistent Character Identity"
                  explanation="Links front/side/back turnaround sheets, approved reference versions, color palette, proportions, and distinctive features so Idle, Walk, Run, Attack, and Death contracts all reuse the same character identity."
                  helpTopicId="chapter-f"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Character Name</span>
                <input
                  type="text"
                  placeholder="e.g. Warden Kael"
                  value={charName}
                  onChange={(e) => setCharName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Description</span>
                <textarea
                  rows={2}
                  placeholder="Core visual identity and role"
                  value={charDesc}
                  onChange={(e) => setCharDesc(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { label: 'Front View Ref', value: charFrontRefId, setter: setCharFrontRefId },
                    { label: 'Side View Ref', value: charSideRefId, setter: setCharSideRefId },
                    { label: 'Back View Ref', value: charBackRefId, setter: setCharBackRefId },
                  ] as const
                ).map((slot) => (
                  <label key={slot.label} className="block space-y-1">
                    <span className="text-[10px] text-slate-400">{slot.label}</span>
                    <select
                      value={slot.value}
                      onChange={(e) => slot.setter(e.target.value)}
                      className="w-full px-1.5 py-1 text-[11px] bg-[#0e1116] border border-[#252d3d] rounded"
                    >
                      <option value="">None</option>
                      {approvedRefs.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>

              {approvedRefs.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-400">Additional Approved References</span>
                  <div className="flex flex-wrap gap-1.5">
                    {approvedRefs.map((ref) => {
                      const checked = charSelectedRefs.includes(ref.id);
                      return (
                        <button
                          key={ref.id}
                          type="button"
                          onClick={() =>
                            setCharSelectedRefs((prev) =>
                              prev.includes(ref.id) ? prev.filter((id) => id !== ref.id) : [...prev, ref.id],
                            )
                          }
                          className={`px-2 py-1 text-[11px] rounded border ${
                            checked
                              ? 'bg-blue-950/60 border-blue-600 text-blue-200'
                              : 'bg-[#0e1116] border-[#252d3d] text-slate-400'
                          }`}
                        >
                          {ref.name} ({ref.role})
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Color Palette (comma-separated)</span>
                <input
                  type="text"
                  value={charPaletteText}
                  onChange={(e) => setCharPaletteText(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Proportions</span>
                <input
                  type="text"
                  value={charProportions}
                  onChange={(e) => setCharProportions(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Clothing & Equipment</span>
                <input
                  type="text"
                  value={charEquipment}
                  onChange={(e) => setCharEquipment(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Distinctive Features</span>
                <input
                  type="text"
                  value={charDistinctive}
                  onChange={(e) => setCharDistinctive(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <button
                type="button"
                disabled={busy || !charName.trim() || !charDesc.trim()}
                onClick={() =>
                  runAction(async () => {
                    await onUpsertCharacterProfile({
                      projectId: project.id,
                      actorMemberId: actorId,
                      name: charName.trim(),
                      description: charDesc.trim(),
                      frontRefId: charFrontRefId || null,
                      sideRefId: charSideRefId || null,
                      backRefId: charBackRefId || null,
                      referenceIds: charSelectedRefs,
                      colorPalette: charPaletteText
                        .split(',')
                        .map((c) => c.trim())
                        .filter(Boolean),
                      proportions: charProportions.trim(),
                      clothingEquipment: charEquipment.trim(),
                      distinctiveFeatures: charDistinctive.trim(),
                      approve: true,
                      actorType: 'human',
                    });
                    setCharName('');
                    setCharDesc('');
                  }, 'Saved and approved persistent Character Identity.')
                }
                className="w-full py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
              >
                Save & Approve Character Identity
              </button>
            </div>

            <div className="xl:col-span-2 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <h3 className="text-xs font-semibold text-slate-100">
                Persistent Character Profiles ({workspace?.characters.length ?? 0})
              </h3>
              {(workspace?.characters ?? []).length === 0 ? (
                <div className="p-4 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                  No character identity profiles yet. Create a character profile to bind approved reference views across Idle, Walk, Run, Attack, Jump, and Death contracts.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(workspace?.characters ?? []).map((ch) => (
                    <div key={ch.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold text-slate-100">
                          {ch.name} <span className="font-mono text-[10px] text-slate-400">v{ch.version}</span>
                        </div>
                        <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase bg-emerald-950/60 border border-emerald-800/70 text-emerald-300 rounded">
                          {ch.approvalStatus}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-300">{ch.description}</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-1 text-[11px] text-slate-400">
                        <div>Proportions: <span className="text-slate-200">{ch.proportions || 'Art Bible default'}</span></div>
                        <div>Distinctive: <span className="text-slate-200">{ch.distinctiveFeatures || 'None'}</span></div>
                        <div>Palette: <span className="font-mono text-slate-200">{ch.colorPalette.join(', ')}</span></div>
                        <div>
                          Approved Refs Snapshot:{' '}
                          <span className="font-mono text-blue-300">
                            {Object.keys(ch.approvedRefVersions).length} pinned
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================== TAB 4: PRODUCTION PROFILES ======================== */}
        {subTab === 'profiles' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">Create Production Profile</h3>
                <ContextualHelp
                  title="Category Production Profiles"
                  explanation="Centralizes technical, processing, validation, and export rules for each of the 8 asset categories. Controlled overrides are permitted for preferred/optional rules only."
                  warning="Attempting to override a mandatory Art Bible rule is automatically rejected by the backend Art Direction Compiler."
                  helpTopicId="chapter-f"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>

              {!activeApproved && (
                <div className="p-2.5 bg-amber-950/50 border border-amber-800/70 rounded text-[11px] text-amber-200">
                  Approve a Project Art Bible version first before creating Production Profiles.
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Asset Category</span>
                <select
                  value={profCategory}
                  onChange={(e) => setProfCategory(e.target.value as ArtProductionCategory)}
                  className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                >
                  {ART_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Profile Name</span>
                <input
                  type="text"
                  value={profName}
                  onChange={(e) => setProfName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Resolution (px)</span>
                  <input
                    type="number"
                    min={32}
                    max={4096}
                    value={profResolutionPx}
                    onChange={(e) => setProfResolutionPx(Number(e.target.value) || 512)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Target FPS</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={profFps}
                    onChange={(e) => setProfFps(Number(e.target.value) || 12)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Processing Rules (comma-separated)</span>
                <input
                  type="text"
                  value={profProcessingText}
                  onChange={(e) => setProfProcessingText(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Validation Criteria (comma-separated)</span>
                <input
                  type="text"
                  value={profValidationText}
                  onChange={(e) => setProfValidationText(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              {/* Controlled Category Overrides */}
              <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                <div className="text-[11px] font-medium text-slate-300">Controlled Category Overrides</div>
                {profOverrides.map((ov, idx) => (
                  <div key={`${ov.ruleKey}-${idx}`} className="flex items-center justify-between text-[11px] text-slate-300">
                    <span className="font-mono">
                      {ov.ruleKey} = {ov.value}
                    </span>
                    <button
                      type="button"
                      onClick={() => setProfOverrides((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-red-400"
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    placeholder="Rule key (non-mandatory)"
                    value={profOverrideKey}
                    onChange={(e) => setProfOverrideKey(e.target.value)}
                    className="px-2 py-1 text-[11px] font-mono bg-[#141821] border border-[#252d3d] rounded"
                  />
                  <input
                    type="text"
                    placeholder="Override value"
                    value={profOverrideVal}
                    onChange={(e) => setProfOverrideVal(e.target.value)}
                    className="px-2 py-1 text-[11px] bg-[#141821] border border-[#252d3d] rounded"
                  />
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Rationale"
                    value={profOverrideRationale}
                    onChange={(e) => setProfOverrideRationale(e.target.value)}
                    className="flex-1 px-2 py-1 text-[11px] bg-[#141821] border border-[#252d3d] rounded"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!profOverrideKey.trim() || !profOverrideVal.trim()) return;
                      setProfOverrides((prev) => [
                        ...prev,
                        {
                          ruleKey: profOverrideKey.trim(),
                          value: profOverrideVal.trim(),
                          rationale: profOverrideRationale.trim() || 'Category override',
                        },
                      ]);
                      setProfOverrideKey('');
                      setProfOverrideVal('');
                      setProfOverrideRationale('');
                    }}
                    className="px-2 py-1 text-[11px] bg-[#1f293d] text-slate-200 rounded"
                  >
                    Add
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={busy || !activeApproved || !profName.trim()}
                onClick={() =>
                  runAction(async () => {
                    await onUpsertArtDirectionProfile({
                      projectId: project.id,
                      actorMemberId: actorId,
                      category: profCategory,
                      name: profName.trim(),
                      technicalRequirements: {
                        resolutionPx: profResolutionPx,
                        fps: profFps,
                        format: 'PNG',
                      },
                      generationRequirements: {
                        frameRate: profFps,
                      },
                      processingRules: profProcessingText
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                      validationCriteria: profValidationText
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                      exportRequirements: {
                        format: 'PNG_SPRITE_SHEET',
                        pixelsPerUnit: bibleSections.technicalStandards.pixelsPerUnit,
                      },
                      categoryOverrides: profOverrides,
                      approve: true,
                      actorType: 'human',
                    });
                    setProfOverrides([]);
                  }, `Saved Production Profile "${profName.trim()}".`)
                }
                className="w-full py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
              >
                Save Production Profile
              </button>
            </div>

            <div className="xl:col-span-2 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <h3 className="text-xs font-semibold text-slate-100">
                Centralized Production Profiles ({workspace?.profiles.length ?? 0})
              </h3>
              {(workspace?.profiles ?? []).length === 0 ? (
                <div className="p-4 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                  No production profiles created yet. Every Asset Production Contract resolves its effective category profile before compilation.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(workspace?.profiles ?? []).map((prof) => {
                    const outdated = activeApproved && prof.artBibleVersion !== activeApproved.versionNumber;
                    return (
                      <div key={prof.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-slate-100">{prof.name}</span>
                            <span className="px-1.5 py-0.5 text-[10px] font-mono bg-[#19202e] text-blue-300 rounded">
                              {prof.category}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">v{prof.version}</span>
                          </div>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                              outdated
                                ? 'bg-amber-950/70 border border-amber-800/80 text-amber-300'
                                : 'bg-emerald-950/60 border border-emerald-800/70 text-emerald-300'
                            }`}
                          >
                            Art Bible v{prof.artBibleVersion}
                            {outdated ? ' (older)' : ''}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Tech: {JSON.stringify(prof.technicalRequirements)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Validation: <span className="text-slate-300">{prof.validationCriteria.join(', ') || 'Default'}</span>
                        </div>
                        {prof.categoryOverrides.length > 0 && (
                          <div className="text-[11px] text-blue-300">
                            Overrides: {prof.categoryOverrides.map((o) => `${o.ruleKey}=${o.value}`).join(', ')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================== TAB 5: RECIPES ======================== */}
        {subTab === 'recipes' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">Create Asset Production Recipe</h3>
                <ContextualHelp
                  title="Basic Recipe System"
                  explanation="Recipes capture HOW a repeatable category of asset is produced (prompt template, required reference roles, processing pipeline, and Unity settings) bound to an Art Bible version and Production Profile."
                  warning="Reusing a Recipe for a new asset always creates a new Asset Production Contract requiring explicit human approval. Updating a Recipe never alters previously approved contracts."
                  helpTopicId="chapter-h"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Recipe Name</span>
                <input
                  type="text"
                  value={recipeName}
                  onChange={(e) => setRecipeName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Category</span>
                  <select
                    value={recipeCategory}
                    onChange={(e) => setRecipeCategory(e.target.value as ArtProductionCategory)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    {ART_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Asset Type</span>
                  <input
                    type="text"
                    value={recipeAssetType}
                    onChange={(e) => setRecipeAssetType(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Linked Production Profile</span>
                <select
                  value={recipeProfileId}
                  onChange={(e) => setRecipeProfileId(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                >
                  <option value="">None</option>
                  {(workspace?.profiles ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.category} v{p.version})
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Frame Count</span>
                  <input
                    type="number"
                    min={1}
                    value={recipeFrames}
                    onChange={(e) => setRecipeFrames(Number(e.target.value) || 8)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">FPS</span>
                  <input
                    type="number"
                    min={1}
                    value={recipeFps}
                    onChange={(e) => setRecipeFps(Number(e.target.value) || 12)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Required Capabilities (comma-separated)</span>
                <input
                  type="text"
                  value={recipeReqCapsText}
                  onChange={(e) => setRecipeReqCapsText(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="space-y-1">
                <span className="text-[11px] text-slate-400">Required Reference Roles</span>
                <div className="flex flex-wrap gap-1">
                  {REFERENCE_ROLES.map((r) => {
                    const active = recipeReqRoles.includes(r.value);
                    return (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() =>
                          setRecipeReqRoles((prev) =>
                            prev.includes(r.value) ? prev.filter((x) => x !== r.value) : [...prev, r.value],
                          )
                        }
                        className={`px-2 py-0.5 text-[10px] font-mono rounded border ${
                          active
                            ? 'bg-blue-950/60 border-blue-600 text-blue-200'
                            : 'bg-[#0e1116] border-[#252d3d] text-slate-400'
                        }`}
                      >
                        {r.value}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Prompt Template</span>
                <textarea
                  rows={2}
                  value={recipePromptTemplate}
                  onChange={(e) => setRecipePromptTemplate(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Negative Prompt Template (when supported)</span>
                <input
                  type="text"
                  value={recipeNegPromptTemplate}
                  onChange={(e) => setRecipeNegPromptTemplate(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <button
                type="button"
                disabled={busy || !activeApproved || !recipeName.trim() || !recipePromptTemplate.trim()}
                onClick={() =>
                  runAction(
                    () =>
                      onSaveAssetRecipe({
                        projectId: project.id,
                        actorMemberId: actorId,
                        name: recipeName.trim(),
                        assetCategory: recipeCategory,
                        assetType: recipeAssetType.trim() || 'custom',
                        profileId: recipeProfileId || null,
                        supportedProviders: ['cloud_2d_image_standard'],
                        requiredCapabilities: recipeReqCapsText
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                        requiredReferenceRoles: recipeReqRoles,
                        generationSettings: { frames: recipeFrames, fps: recipeFps },
                        promptTemplate: recipePromptTemplate.trim(),
                        negativePromptTemplate: recipeNegPromptTemplate.trim() || null,
                        processingPipeline: ['frame_extraction', 'sprite_sheet_packing', 'metadata_generation'],
                        validationCriteria: ['loop_continuity', 'consistent_scale'],
                        exportConfig: { format: 'PNG_SPRITE_SHEET' },
                        unityImportSettings: { spriteMode: 'Multiple', pixelsPerUnit: 100 },
                        approve: true,
                        actorType: 'human',
                      }),
                    `Saved Asset Production Recipe "${recipeName.trim()}".`,
                  )
                }
                className="w-full py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded"
              >
                Save & Version Recipe
              </button>
            </div>

            <div className="xl:col-span-2 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <h3 className="text-xs font-semibold text-slate-100">
                Reusable Asset Production Recipes ({workspace?.recipes.length ?? 0})
              </h3>
              {(workspace?.recipes ?? []).length === 0 ? (
                <div className="p-4 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                  No recipes saved yet. Create a Recipe (e.g. 2D Character Walk Cycle) to reuse approved production settings across multiple assets.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(workspace?.recipes ?? []).map((rcp) => (
                    <div key={rcp.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-100">{rcp.name}</span>
                          <span className="px-1.5 py-0.5 text-[10px] font-mono bg-[#19202e] text-blue-300 rounded">
                            {rcp.assetCategory}/{rcp.assetType}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            v{rcp.version} · Art Bible v{rcp.artBibleVersion}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleUseRecipeInCompiler(rcp.id)}
                          className="px-2.5 py-1 text-[11px] font-medium bg-blue-600 hover:bg-blue-500 text-white rounded"
                        >
                          Use in Compiler
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-300">{rcp.promptTemplate}</p>
                      <div className="flex flex-wrap gap-1.5 text-[10px] font-mono text-slate-400">
                        <span>Caps: {rcp.requiredCapabilities.join(', ') || 'none'}</span>
                        <span>·</span>
                        <span>Ref Roles: {rcp.requiredReferenceRoles.join(', ') || 'none'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================== TAB 6: COMPILER & CONTRACTS ======================== */}
        {subTab === 'compiler' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Compiler Form */}
            <div className="xl:col-span-5 p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">Art Direction Compiler</h3>
                <ContextualHelp
                  title="Art Direction Compiler & Contracts"
                  explanation="Combines the active approved Art Bible, Production Profile, optional Recipe, Persistent Character Identity, and Target Provider Capability Spec into an immutable Asset Production Contract."
                  warning="Unsupported mandatory constraints block contract approval unless a human records an explicit authorized alternative. Cost estimates remain 'unavailable' until real cloud pricing providers are connected in Phase 4+."
                  helpTopicId="chapter-f"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>

              {!activeApproved && (
                <div className="p-2.5 bg-amber-950/60 border border-amber-800/70 rounded text-[11px] text-amber-200">
                  Cannot compile contracts until an Art Bible version is approved.
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Asset ID</span>
                  <input
                    type="text"
                    value={compAssetId}
                    onChange={(e) => setCompAssetId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Asset Type</span>
                  <input
                    type="text"
                    value={compAssetType}
                    onChange={(e) => setCompAssetType(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Category</span>
                  <select
                    value={compCategory}
                    onChange={(e) => setCompCategory(e.target.value as ArtProductionCategory)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    {ART_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Production Profile</span>
                  <select
                    value={compProfileId}
                    onChange={(e) => setCompProfileId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    <option value="">Select Profile...</option>
                    {(workspace?.profiles ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.category} v{p.version})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Persistent Character (optional)</span>
                  <select
                    value={compCharacterId}
                    onChange={(e) => setCompCharacterId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    <option value="">None</option>
                    {(workspace?.characters ?? []).map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name} (v{ch.version})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Recipe (optional)</span>
                  <select
                    value={compRecipeId}
                    onChange={(e) => setCompRecipeId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  >
                    <option value="">None</option>
                    {(workspace?.recipes ?? []).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} (v{r.version})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Target Provider Capability Spec</span>
                <select
                  value={compProviderId}
                  onChange={(e) => setCompProviderId(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                >
                  {(workspace?.targetProviderSpecs ?? []).map((spec) => (
                    <option key={spec.providerId} value={spec.providerId}>
                      {spec.displayName} [{spec.availability}]
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Task Prompt</span>
                <textarea
                  rows={2}
                  value={compPrompt}
                  onChange={(e) => setCompPrompt(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Negative Prompt (if supported)</span>
                  <input
                    type="text"
                    value={compNegPrompt}
                    onChange={(e) => setCompNegPrompt(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Cost Limit (USD, optional)</span>
                  <input
                    type="text"
                    value={compCostLimit}
                    onChange={(e) => setCompCostLimit(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Target Project Directory</span>
                  <input
                    type="text"
                    value={compTargetDir}
                    onChange={(e) => setCompTargetDir(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Extra Required Capabilities</span>
                  <input
                    type="text"
                    placeholder="e.g. skeletal_bone_export"
                    value={compExtraCaps}
                    onChange={(e) => setCompExtraCaps(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded"
                  />
                </label>
              </div>

              {(!activeApproved || !compProfileId || !compAssetId.trim() || !compPrompt.trim()) && (
                <div className="p-2.5 bg-amber-950/35 border border-amber-800/60 rounded text-[11px] text-amber-200 space-y-1.5">
                  <div className="font-medium text-amber-300">Complete prerequisites before compiling a contract:</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-amber-200/90">
                    {!activeApproved && <li>Approve a Project Art Bible version first.</li>}
                    {(workspace?.profiles ?? []).length === 0 ? (
                      <li>Create at least one Production Profile before compiling contracts.</li>
                    ) : !compProfileId ? (
                      <li>Select a Production Profile from the dropdown above.</li>
                    ) : null}
                    {!compAssetId.trim() && <li>Enter an Asset ID.</li>}
                    {!compPrompt.trim() && <li>Enter a Task Prompt.</li>}
                  </ul>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {!activeApproved && (
                      <button
                        type="button"
                        onClick={() => setSubTab('bible')}
                        className="px-2 py-1 text-[11px] font-medium bg-[#141821] hover:bg-[#1d2534] border border-amber-700/70 text-amber-200 rounded"
                      >
                        Go to Art Bible
                      </button>
                    )}
                    {(workspace?.profiles ?? []).length === 0 && (
                      <button
                        type="button"
                        onClick={() => setSubTab('profiles')}
                        className="px-2 py-1 text-[11px] font-medium bg-[#141821] hover:bg-[#1d2534] border border-amber-700/70 text-amber-200 rounded"
                      >
                        Go to Production Profiles
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={busy || !activeApproved || !compProfileId || !compAssetId.trim() || !compPrompt.trim()}
                onClick={() =>
                  runAction(async () => {
                    const parsedLimit = Number(compCostLimit);
                    const created = await onCompileAssetContract({
                      projectId: project.id,
                      userId: actorId,
                      assetId: compAssetId.trim(),
                      assetCategory: compCategory,
                      assetType: compAssetType.trim() || 'asset',
                      profileId: compProfileId,
                      recipeId: compRecipeId || null,
                      characterId: compCharacterId || null,
                      targetProviderId: compProviderId,
                      prompt: compPrompt.trim(),
                      negativePrompt: compNegPrompt.trim() || null,
                      targetDirectories: compTargetDir.trim() ? [compTargetDir.trim()] : [],
                      costLimitUsd: Number.isFinite(parsedLimit) && parsedLimit >= 0 ? parsedLimit : null,
                      extraRequiredCapabilities: compExtraCaps
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    });
                    if (created) setSelectedContractId(created.id);
                  }, 'Compiled immutable Asset Production Contract.')
                }
                className="w-full py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded"
              >
                Compile Asset Production Contract
              </button>
            </div>

            {/* Compiled Contract List + Detail Inspector */}
            <div className="xl:col-span-7 space-y-3">
              <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-100">
                  Compiled Asset Production Contracts ({workspace?.contracts.length ?? 0})
                </h3>
                {(workspace?.contracts ?? []).length === 0 ? (
                  <div className="p-3 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                    No contracts compiled yet. Select an approved Profile and click{' '}
                    <span className="text-slate-200 font-medium">Compile Asset Production Contract</span>.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {(workspace?.contracts ?? []).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSelectedContractId(c.id)}
                        className={`px-2.5 py-1.5 text-left text-[11px] rounded border transition-colors ${
                          selectedContract?.id === c.id
                            ? 'bg-[#1f293d] border-blue-500/70 text-slate-100'
                            : 'bg-[#0e1116] border-[#252d3d] text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        <div className="font-mono font-medium">{c.assetId}</div>
                        <div className="text-[10px] text-slate-400">
                          v{c.artBibleVersion} · {c.approvalStatus}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selectedContract && (
                <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs font-semibold text-slate-100 font-mono">
                          {selectedContract.assetId} ({selectedContract.id})
                        </h4>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                            selectedContract.approvalStatus === 'approved'
                              ? 'bg-emerald-950/70 border border-emerald-800/80 text-emerald-300'
                              : selectedContract.approvalStatus === 'blocked' ||
                                  selectedContract.approvalStatus === 'invalidated'
                                ? 'bg-red-950/70 border border-red-800/80 text-red-300'
                                : 'bg-amber-950/70 border border-amber-800/80 text-amber-300'
                          }`}
                        >
                          {selectedContract.approvalStatus}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                        Art Bible v{selectedContract.artBibleVersion} · Profile v{selectedContract.profileVersion} · Provider:{' '}
                        {selectedContract.targetProviderId} · Cost Estimate: {selectedContract.costEstimateStatus}
                      </p>
                    </div>
                  </div>

                  {selectedContract.invalidationReason && (
                    <div className="p-2.5 bg-red-950/50 border border-red-800/70 rounded text-[11px] text-red-200">
                      {selectedContract.invalidationReason}
                    </div>
                  )}

                  {/* Unsupported Requirements */}
                  {selectedContract.compiledPackage.unsupportedRequirements.length > 0 && (
                    <div className="p-3 bg-amber-950/40 border border-amber-800/70 rounded space-y-1.5">
                      <div className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                        Unsupported Provider Requirements ({selectedContract.compiledPackage.unsupportedRequirements.length})
                      </div>
                      {selectedContract.compiledPackage.unsupportedRequirements.map((u, idx) => (
                        <div key={`${u.requirementKey}-${idx}`} className="text-[11px] text-amber-100 space-y-0.5">
                          <div className="font-mono">
                            [{u.severity.toUpperCase()}] {u.requirementKey}
                          </div>
                          <div className="text-amber-200/90">{u.reason}</div>
                          <div className="text-slate-300">Alternative: {u.suggestedAlternative}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Compiled Prompt & Reference Hashes */}
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-300">
                      Compiled Instruction Package (sha256:{selectedContract.compiledPackage.packageHash.slice(0, 14)}...)
                    </div>
                    <pre className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto">
                      {selectedContract.compiledPackage.promptInstructions}
                    </pre>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <div className="text-slate-400 font-medium mb-1">
                        Bound Reference Hashes ({selectedContract.referenceIds.length})
                      </div>
                      {selectedContract.referenceIds.length === 0 ? (
                        <div className="text-slate-500">None attached</div>
                      ) : (
                        selectedContract.referenceIds.map((id) => (
                          <div key={id} className="font-mono text-[10px] text-blue-300 truncate">
                            {id}: {selectedContract.referenceHashes[id]?.slice(0, 16)}...
                          </div>
                        ))
                      )}
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <div className="text-slate-400 font-medium mb-1">
                        Validation Criteria ({selectedContract.validationCriteria.length})
                      </div>
                      <div className="font-mono text-[10px] text-slate-300">
                        {selectedContract.validationCriteria.join(', ')}
                      </div>
                    </div>
                  </div>

                  <p className="text-[10px] text-slate-400 italic">
                    {selectedContract.compiledPackage.determinismDisclaimer}
                  </p>

                  {/* Explicit Human Approval Controls */}
                  {(selectedContract.approvalStatus === 'awaiting_approval' ||
                    selectedContract.approvalStatus === 'blocked') && (
                    <div className="pt-2 border-t border-[#252d3d] space-y-2">
                      {selectedContract.compiledPackage.blockingUnsupportedMandatory && (
                        <label className="block space-y-1">
                          <span className="text-[11px] text-amber-300">
                            Explicit Authorized Alternative Note (required to approve a contract with unsupported mandatory constraints)
                          </span>
                          <input
                            type="text"
                            placeholder="e.g. Approved local alpha extraction post-processing after cloud generation"
                            value={alternativeNote}
                            onChange={(e) => setAlternativeNote(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-amber-800/70 rounded"
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            await onApproveAssetContract({
                              projectId: project.id,
                              contractId: selectedContract.id,
                              actorMemberId: actorId,
                              actorType: 'human',
                              authorizeUnsupportedAlternative:
                                selectedContract.compiledPackage.blockingUnsupportedMandatory,
                              alternativeNote: alternativeNote.trim() || undefined,
                            });
                            setAlternativeNote('');
                          }, `Approved Asset Production Contract ${selectedContract.id}.`)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded"
                      >
                        <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        {selectedContract.compiledPackage.blockingUnsupportedMandatory
                          ? 'Authorize Alternative & Approve Contract'
                          : 'Approve Asset Production Contract'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================== TAB 7: IMPACT & VERSIONS ======================== */}
        {subTab === 'impact' && (
          <div className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-100">
                Art Direction Change Impact Reports ({workspace?.impactReports.length ?? 0})
              </h3>
              <ContextualHelp
                title="Change Impact Analysis"
                explanation="Whenever a new Art Bible version is approved, the system identifies affected profiles, recipes, and contracts, invalidating pending/approved contracts bound to older versions."
                warning="Previously approved assets are NEVER silently regenerated or overwritten following an Art Bible update."
                helpTopicId="chapter-f"
                onOpenHelpTopic={onOpenHelpTopic}
              />
            </div>

            {(workspace?.impactReports ?? []).length === 0 ? (
              <div className="p-4 bg-[#0e1116] border border-dashed border-[#252d3d] rounded text-xs text-slate-400">
                No impact reports recorded yet. Approving an Art Bible version automatically generates a persisted Change Impact Report here.
              </div>
            ) : (
              <div className="space-y-3">
                {(workspace?.impactReports ?? []).map((rep) => (
                  <div key={rep.id} className="p-3 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-semibold text-slate-100">
                        {rep.fromArtBibleVersion !== null
                          ? `Art Bible v${rep.fromArtBibleVersion} -> v${rep.toArtBibleVersion}`
                          : `Initial Art Bible v${rep.toArtBibleVersion}`}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {new Date(rep.createdAt).toLocaleString()} · by {rep.createdBy}
                      </span>
                    </div>
                    <p className="text-xs text-slate-200">{rep.summary}</p>
                    <div className="flex flex-wrap gap-2 text-[11px] font-mono">
                      <span className="px-2 py-0.5 bg-[#141821] border border-[#252d3d] rounded text-slate-300">
                        Profiles affected: {rep.affectedProfileIds.length}
                      </span>
                      <span className="px-2 py-0.5 bg-[#141821] border border-[#252d3d] rounded text-slate-300">
                        Recipes affected: {rep.affectedRecipeIds.length}
                      </span>
                      <span className="px-2 py-0.5 bg-amber-950/60 border border-amber-800/70 rounded text-amber-300">
                        Contracts invalidated: {rep.invalidatedContractIds.length}
                      </span>
                    </div>
                    <ul className="list-disc pl-5 text-[11px] text-slate-300 space-y-0.5">
                      {rep.migrationPlan.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
