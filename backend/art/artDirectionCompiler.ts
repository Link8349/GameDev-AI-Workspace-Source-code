import crypto from 'node:crypto';
import type {
  ArtBibleSections,
  ArtBibleVersionRecord,
  ArtDirectionProfileRecord,
  ArtDirectionRule,
  ArtGenerationProviderCapabilities,
  ArtProductionCategory,
  AssetProductionRecipeRecord,
  CharacterProfileRecord,
  CompiledArtDirectionPackage,
  ProfileOverrideRule,
  ReferenceAssetRecord,
  ReferenceRole,
  UnsupportedRequirementReport,
} from '../../shared/types';

export const ART_DIRECTION_COMPILER_VERSION = '1.0.0';

export type ArtDirectionErrorCode =
  | 'NO_APPROVED_ART_BIBLE'
  | 'MANDATORY_RULE_OVERRIDE_FORBIDDEN'
  | 'UNSUPPORTED_MANDATORY_CONSTRAINT'
  | 'AGENT_SELF_APPROVAL_FORBIDDEN'
  | 'ROLE_DENIED'
  | 'INVALID_REFERENCE_PATH'
  | 'CONTRACT_INVALIDATED'
  | 'NOT_FOUND'
  | 'INVALID_INPUT';

export class ArtDirectionEnforcementError extends Error {
  public readonly code: ArtDirectionErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ArtDirectionErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ArtDirectionEnforcementError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export const DEFAULT_ART_BIBLE_SECTIONS: ArtBibleSections = {
  globalArtDirection: {
    overallVision: 'Stylized hand-painted action adventure with crisp silhouettes and readable gameplay contrast.',
    artStyle: 'Stylized 2D/3D painterly illustration',
    renderingStyle: 'Crisp cel-shaded ink outlines with soft gradients',
    visualIdentity: 'High-readability gameplay silhouettes against desaturated atmospheric backgrounds',
    referenceInfluences: 'User-supplied studio style guides and concept sheets',
    atmosphere: 'Warm sunlit ruins with cool teal shadow depth',
    visualComplexity: 'Medium-low background noise; focal detail concentrated on character head/weapon',
    levelOfDetail: 'Game-ready silhouette first, secondary trim readable at 1x camera zoom',
  },
  colorAndLighting: {
    primaryPalette: ['#1E3A5F', '#E6B85C', '#F2E8D5'],
    secondaryPalette: ['#3A6B7C', '#8C4A32', '#262B36'],
    accentColors: ['#4DE1C1', '#FF6B4A'],
    colorRestrictions: 'Avoid pure #000000 shadows and neon magenta outside designated VFX.',
    lightingRules: 'Top-left 45-degree warm key light with cool ambient bounce.',
    contrast: 'Characters must maintain >= 30% luminance separation from playfield backgrounds.',
    shadowBehavior: 'Tinted cool indigo shadows; soft grounded contact shadow under feet.',
    highlightConventions: 'Warm specular rim accents on metal and focal edges only.',
  },
  characterDesign: {
    proportions: 'Slightly heroic stylized proportions',
    silhouetteRules: 'Unmistakable outline readable in pure black silhouette at 64px height.',
    headToBodyRatio: '1:5.5',
    anatomyConventions: 'Expressive hands and boots; simplified torso drapery for clean animation.',
    clothingAndEquipment: 'Layered travel cloak, brass buckle harness, signature belt satchel.',
    facialDesign: 'Simplified expressive eyes and brows; minimal micro-detail lines.',
    materialConventions: 'Matte woven cloth, brushed warm brass, worn leather.',
    distinctiveFeatures: 'Asymmetric shoulder mantle and glowing teal rune clasp.',
  },
  environmentAndProps: {
    environmentStyle: 'Hand-painted modular stone ruins and overgrown timber',
    architecturalLanguage: 'Beveled monolithic blocks with carved geometric reliefs',
    scaleConventions: '1 Unity unit = 1 meter; doorway height 2.4m',
    perspective: 'Orthographic side-view or 3/4 gameplay camera depending on category profile',
    materialProperties: 'Low-frequency painterly brush strokes without photo-noise',
    surfaceDetails: 'Chipped edges and moss concentrated near ground contact lines',
    propDesignConventions: 'Interactive props use warmer saturation than static scenery',
    environmentalLighting: 'Soft atmospheric depth fog separating foreground and background planes',
  },
  animationDirection: {
    motionLanguage: 'Snappy anticipation, crisp smear on apex, settled recovery',
    animationTiming: '12 FPS for 2D frame-by-frame sprites; 30 FPS for skeletal/3D clips',
    weight: 'Grounded footfalls with subtle cloak lag',
    accelerationDeceleration: 'Ease-out into poses; fast ease-in on attack swings',
    anticipation: '2 frames of clear wind-up before primary action',
    followThrough: 'Cloak and hair trail 1-2 frames behind torso stop',
    motionExaggeration: 'Moderate squash-and-stretch on jumps and landings',
    loopConventions: 'Last frame smoothly bridges back to frame 1 with matched foot contact height',
    characterMotionRules: 'Preserve consistent head-to-body ratio and silhouette volume across every frame',
  },
  vfxDirection: {
    effectShapes: 'Tapered calligraphic arcs and crisp geometric sparks',
    colorBehavior: 'Bright warm core transitioning to cool accent edge fade',
    particleDensity: 'Sparse high-readability shapes; never obscure character hurtbox',
    motionBehavior: 'Fast initial burst with swift dissipation tail',
    opacity: 'Alpha-blended crisp edges with transparent background',
    visualIntensity: 'High value contrast reserved for gameplay hit confirms',
    stylization: 'Hand-drawn 2D flipbook frames matching character ink line weight',
    effectDuration: '0.25s-0.6s for combat impacts; 1.0s-2.0s for ambient loops',
  },
  technicalStandards: {
    preferredResolutions: '256x256 or 512x512 per character sprite frame; power-of-two sprite sheets',
    textureStandards: 'sRGB PNG with clean premultiplied/straight alpha; no JPEG artifacts',
    fileFormats: 'PNG (2D frames/sheets), FBX (3D verified pipelines), JSON (metadata)',
    spriteConventions: 'Uniform frame cell dimensions with bottom-center foot alignment',
    pixelsPerUnit: 100,
    pivotConventions: 'Bottom-Center (0.5, 0.0) for grounded characters; Center (0.5, 0.5) for VFX',
    namingConventions: '<Category>_<CharacterOrSubject>_<Action>_v<Version>.png',
    folderStructure: 'Assets/Art/<Category>/<Subject>/',
    unityImportSettings: 'Sprite (2D and UI), Filter Mode Bilinear/Point per profile, Compression None for master',
  },
};

export const DEFAULT_ART_BIBLE_RULES: ArtDirectionRule[] = [
  {
    id: 'rule_alpha_transparent',
    classification: 'mandatory',
    category: '2d_animation',
    key: 'transparent_background',
    statement: '2D animation frames and sprite outputs must preserve a clean transparent alpha background.',
    requiredCapability: 'transparent_alpha',
  },
  {
    id: 'rule_silhouette_consistency',
    classification: 'mandatory',
    category: 'global',
    key: 'silhouette_readability',
    statement: 'All characters and interactive props must preserve approved silhouette proportions and avoid photorealistic noise.',
    requiredCapability: null,
  },
  {
    id: 'rule_palette_bounds',
    classification: 'mandatory',
    category: 'global',
    key: 'palette_adherence',
    statement: 'Assets must adhere to the approved Art Bible color palette and avoid pure #000000 shadows.',
    requiredCapability: null,
  },
  {
    id: 'rule_lighting_angle',
    classification: 'preferred',
    category: 'global',
    key: 'key_light_direction',
    statement: 'Prefer top-left 45-degree warm key lighting with cool ambient shadow fill.',
    requiredCapability: null,
  },
  {
    id: 'rule_unity_ppu',
    classification: 'technical',
    category: '2d_animation',
    key: 'unity_ppu_100',
    statement: 'Target 100 Pixels Per Unit with bottom-center pivot (0.5, 0.0) for grounded character sprites.',
    requiredCapability: null,
  },
];

/**
 * Honest target cloud capability contracts for Phase 3 Art Direction Compiler validation.
 * Marked UNCONFIGURED_CLOUD_SPEC because live cloud generation providers are wired in Global Phase 4+.
 */
export const TARGET_PROVIDER_CAPABILITY_SPECS: ArtGenerationProviderCapabilities[] = [
  {
    providerId: 'cloud_2d_image_standard',
    displayName: 'Standard 2D Cloud Image Spec (Unconfigured)',
    availability: 'UNCONFIGURED_CLOUD_SPEC',
    supportedCategories: [
      'character',
      'environment',
      'prop',
      '2d_animation',
      '2d_skeletal',
      'vfx',
      'ui_art',
    ],
    supportedReferenceRoles: [
      'character_identity',
      'art_style',
      'color',
      'composition',
      'material',
      'environment',
      'shape_silhouette',
    ],
    supportsNegativePrompt: true,
    supportsSeed: true,
    supportsTransparency: true,
    maxResolutionPx: 2048,
    supportedCapabilities: [
      'transparent_alpha',
      'negative_prompt',
      'seed_control',
      'character_reference',
      'style_reference',
      'sprite_frame_generation',
      'palette_guidance',
    ],
    notes:
      'Target capability profile for 2D image/frame cloud providers. No live cloud job is dispatched in Global Phase 3; used by the Art Direction Compiler to enforce constraints before execution.',
  },
  {
    providerId: 'cloud_basic_prompt_only',
    displayName: 'Basic Prompt-Only Cloud Spec (Unconfigured)',
    availability: 'UNCONFIGURED_CLOUD_SPEC',
    supportedCategories: ['character', 'environment', 'prop', 'ui_art'],
    supportedReferenceRoles: ['art_style'],
    supportsNegativePrompt: false,
    supportsSeed: false,
    supportsTransparency: false,
    maxResolutionPx: 1024,
    supportedCapabilities: ['style_reference'],
    notes:
      'Restricted capability profile lacking transparency, negative prompts, seed control, and character identity references. Used to verify compiler detection and blocking of unsupported mandatory constraints.',
  },
  {
    providerId: 'cloud_3d_motion_spec',
    displayName: '3D Humanoid Motion Cloud Spec (Unconfigured)',
    availability: 'UNCONFIGURED_CLOUD_SPEC',
    supportedCategories: ['3d_animation'],
    supportedReferenceRoles: ['character_identity', 'motion'],
    supportsNegativePrompt: false,
    supportsSeed: true,
    supportsTransparency: false,
    maxResolutionPx: 1024,
    supportedCapabilities: [
      'motion_generation',
      'humanoid_rig_retarget',
      'seed_control',
      'motion_reference',
      'character_reference',
    ],
    notes:
      'Target capability profile for 3D motion cloud providers. Supports motion and character references only; does not support 2D sprite alpha or negative prompts.',
  },
];

export function getProviderCapabilitySpec(
  providerId: string,
  customSpecs?: ArtGenerationProviderCapabilities[],
): ArtGenerationProviderCapabilities | null {
  const pool = customSpecs && customSpecs.length > 0 ? customSpecs : TARGET_PROVIDER_CAPABILITY_SPECS;
  return pool.find((spec) => spec.providerId === providerId) ?? null;
}

export function normalizeRuleKey(key: string): string {
  return key.trim().toLowerCase().replace(/\s+/g, '_');
}

/**
 * Enforces Section 4.2 & Section 23.1:
 * Mandatory Art Bible constraints CANNOT be overridden by an Agent, Recipe, or lower-level profile.
 */
export function assertNoMandatoryRuleOverride(
  artBibleRules: ArtDirectionRule[],
  overrides: ProfileOverrideRule[],
  category: ArtProductionCategory,
): void {
  if (!overrides || overrides.length === 0) return;

  const mandatoryKeys = new Map<string, ArtDirectionRule>();
  for (const rule of artBibleRules) {
    if (rule.classification === 'mandatory' && (rule.category === 'global' || rule.category === category)) {
      mandatoryKeys.set(normalizeRuleKey(rule.key), rule);
    }
  }

  for (const override of overrides) {
    const normalized = normalizeRuleKey(override.ruleKey);
    const conflict = mandatoryKeys.get(normalized);
    if (conflict) {
      throw new ArtDirectionEnforcementError(
        'MANDATORY_RULE_OVERRIDE_FORBIDDEN',
        `Mandatory Art Bible constraint "${conflict.key}" (${conflict.id}) cannot be overridden by a lower-level profile, recipe, or agent.`,
        409,
        {
          ruleId: conflict.id,
          ruleKey: conflict.key,
          category,
          attemptedValue: override.value,
        },
      );
    }
  }
}

export interface CompileArtDirectionInput {
  artBibleVersion: ArtBibleVersionRecord;
  profile: ArtDirectionProfileRecord;
  recipe?: AssetProductionRecipeRecord | null;
  character?: CharacterProfileRecord | null;
  references: ReferenceAssetRecord[];
  assetCategory: ArtProductionCategory;
  assetType: string;
  targetProvider: ArtGenerationProviderCapabilities;
  prompt: string;
  negativePrompt?: string | null;
  extraRequiredCapabilities?: string[];
  requestedOverrides?: ProfileOverrideRule[];
}

function isCapabilitySupported(
  capability: string,
  provider: ArtGenerationProviderCapabilities,
): boolean {
  const normalized = normalizeRuleKey(capability);
  if (normalized === 'transparent_alpha' || normalized === 'transparency') {
    return provider.supportsTransparency && provider.supportedCapabilities.includes('transparent_alpha');
  }
  if (normalized === 'negative_prompt') {
    return provider.supportsNegativePrompt;
  }
  if (normalized === 'seed_control' || normalized === 'seed') {
    return provider.supportsSeed;
  }
  return provider.supportedCapabilities.some((cap) => normalizeRuleKey(cap) === normalized);
}

export function compileArtDirectionPackage(input: CompileArtDirectionInput): CompiledArtDirectionPackage {
  const {
    artBibleVersion,
    profile,
    recipe,
    character,
    references,
    assetCategory,
    assetType,
    targetProvider,
    prompt,
    negativePrompt,
    extraRequiredCapabilities = [],
    requestedOverrides = [],
  } = input;

  if (artBibleVersion.status !== 'approved') {
    throw new ArtDirectionEnforcementError(
      'NO_APPROVED_ART_BIBLE',
      `Art Bible version v${artBibleVersion.versionNumber} is "${artBibleVersion.status}" and cannot be compiled. Approve an Art Bible version first.`,
      409,
    );
  }

  // Enforce non-override of mandatory Art Bible constraints for both profile and request overrides
  assertNoMandatoryRuleOverride(artBibleVersion.rules, profile.categoryOverrides, assetCategory);
  assertNoMandatoryRuleOverride(artBibleVersion.rules, requestedOverrides, assetCategory);

  const applicableRules = artBibleVersion.rules.filter(
    (rule) => rule.category === 'global' || rule.category === assetCategory,
  );
  const mandatoryConstraints = applicableRules.filter((r) => r.classification === 'mandatory');
  const preferredCharacteristics = applicableRules.filter(
    (r) => r.classification === 'preferred' || r.classification === 'optional',
  );

  // Deduplicate references while preserving deterministic order
  const uniqueRefMap = new Map<string, ReferenceAssetRecord>();
  for (const ref of references) {
    uniqueRefMap.set(ref.id, ref);
  }
  const orderedRefs = Array.from(uniqueRefMap.values()).sort((a, b) => a.id.localeCompare(b.id));

  const unsupportedRequirements: UnsupportedRequirementReport[] = [];
  const seenUnsupportedKeys = new Set<string>();
  const addUnsupported = (report: UnsupportedRequirementReport): void => {
    const dedupeKey = `${report.severity}:${report.requirementKey}`;
    if (!seenUnsupportedKeys.has(dedupeKey)) {
      seenUnsupportedKeys.add(dedupeKey);
      unsupportedRequirements.push(report);
    }
  };

  // 1. Check asset category support
  if (!targetProvider.supportedCategories.includes(assetCategory)) {
    addUnsupported({
      requirementKey: `category:${assetCategory}`,
      severity: 'mandatory',
      reason: `Target provider "${targetProvider.displayName}" does not support asset category "${assetCategory}".`,
      suggestedAlternative: `Select a provider supporting "${assetCategory}" (e.g. cloud_2d_image_standard or cloud_3d_motion_spec).`,
    });
  }

  // 2. Check rule-level required capabilities
  for (const rule of applicableRules) {
    if (rule.requiredCapability && !isCapabilitySupported(rule.requiredCapability, targetProvider)) {
      const severity: UnsupportedRequirementReport['severity'] =
        rule.classification === 'mandatory'
          ? 'mandatory'
          : rule.classification === 'technical'
            ? 'technical'
            : 'preferred';
      addUnsupported({
        requirementKey: `capability:${rule.requiredCapability}`,
        severity,
        reason: `Rule "${rule.key}" (${rule.classification}) requires capability "${rule.requiredCapability}", which is not supported by "${targetProvider.displayName}".`,
        suggestedAlternative:
          rule.requiredCapability === 'transparent_alpha'
            ? 'Switch to a transparency-capable provider or authorize a documented local alpha-extraction post-processing alternative.'
            : `Switch to a provider supporting "${rule.requiredCapability}" or record an explicit human-authorized alternative.`,
      });
    }
  }

  // 3. Check Recipe & explicit contract required capabilities
  const explicitCapabilities = [
    ...(recipe?.requiredCapabilities ?? []),
    ...extraRequiredCapabilities,
  ];
  for (const cap of explicitCapabilities) {
    const trimmed = cap.trim();
    if (!trimmed) continue;
    if (!isCapabilitySupported(trimmed, targetProvider)) {
      addUnsupported({
        requirementKey: `capability:${trimmed}`,
        severity: 'mandatory',
        reason: `Required capability "${trimmed}" is not supported by "${targetProvider.displayName}".`,
        suggestedAlternative: `Select a provider advertising "${trimmed}" or explicitly authorize an alternative workflow.`,
      });
    }
  }

  // 4. Check reference role support and Recipe required reference roles
  const presentRoles = new Set<ReferenceRole>();
  const characterRefIdSet = new Set<string>(
    character
      ? [
          ...(character.frontRefId ? [character.frontRefId] : []),
          ...(character.sideRefId ? [character.sideRefId] : []),
          ...(character.backRefId ? [character.backRefId] : []),
          ...character.referenceIds,
        ]
      : [],
  );

  for (const ref of orderedRefs) {
    presentRoles.add(ref.role);
    if (!targetProvider.supportedReferenceRoles.includes(ref.role)) {
      const isMandatoryRef =
        ref.role === 'character_identity' ||
        characterRefIdSet.has(ref.id) ||
        Boolean(recipe?.requiredReferenceRoles.includes(ref.role));
      addUnsupported({
        requirementKey: `reference_role:${ref.role}`,
        severity: isMandatoryRef ? 'mandatory' : 'preferred',
        reason: `Reference "${ref.name}" has role "${ref.role}", which is not supported by "${targetProvider.displayName}".`,
        suggestedAlternative: `Select a provider supporting "${ref.role}" references to preserve visual identity.`,
      });
    }
  }

  if (recipe) {
    for (const reqRole of recipe.requiredReferenceRoles) {
      if (!presentRoles.has(reqRole)) {
        addUnsupported({
          requirementKey: `missing_reference_role:${reqRole}`,
          severity: 'mandatory',
          reason: `Recipe "${recipe.name}" requires an approved reference with role "${reqRole}", but none was attached.`,
          suggestedAlternative: `Approve and attach a "${reqRole}" reference in the Reference Library or Character Profile.`,
        });
      }
    }
  }

  // 5. Check negative prompt support (never silently discard without reporting)
  const combinedNegativePrompt = [
    recipe?.negativePromptTemplate?.trim() ?? '',
    negativePrompt?.trim() ?? '',
  ]
    .filter(Boolean)
    .join('; ');

  let negativePromptInstructions: string | null = null;
  if (combinedNegativePrompt) {
    if (targetProvider.supportsNegativePrompt) {
      negativePromptInstructions = combinedNegativePrompt;
    } else {
      addUnsupported({
        requirementKey: 'capability:negative_prompt',
        severity: 'technical',
        reason: `Negative prompt instructions were provided, but "${targetProvider.displayName}" does not support negative prompts.`,
        suggestedAlternative: 'Reframe exclusions as positive constraints or select a provider supporting negative prompts.',
      });
    }
  }

  // 6. Check resolution cap
  const requestedResolutionRaw =
    profile.technicalRequirements.resolutionPx ??
    profile.technicalRequirements.width ??
    recipe?.generationSettings.resolutionPx;
  const requestedResolution =
    typeof requestedResolutionRaw === 'number' ? requestedResolutionRaw : Number(requestedResolutionRaw || 0);
  if (requestedResolution > targetProvider.maxResolutionPx) {
    addUnsupported({
      requirementKey: `resolution:${requestedResolution}px`,
      severity: 'technical',
      reason: `Requested resolution (${requestedResolution}px) exceeds "${targetProvider.displayName}" maximum (${targetProvider.maxResolutionPx}px).`,
      suggestedAlternative: `Generate at <= ${targetProvider.maxResolutionPx}px and normalize in local deterministic processing.`,
    });
  }

  const referenceIds = orderedRefs.map((r) => r.id);
  const referenceHashes: Record<string, string> = {};
  for (const ref of orderedRefs) {
    referenceHashes[ref.id] = ref.fileHash;
  }

  // Build structured prompt instructions from approved Art Bible + Character + Profile + Recipe + Task prompt
  const sections = artBibleVersion.sections;
  const promptLines: string[] = [
    `[ART BIBLE v${artBibleVersion.versionNumber}] Style: ${sections.globalArtDirection.artStyle} | Rendering: ${sections.globalArtDirection.renderingStyle}`,
    `[PALETTE] Primary: ${sections.colorAndLighting.primaryPalette.join(', ') || 'unspecified'} | Accent: ${sections.colorAndLighting.accentColors.join(', ') || 'unspecified'} | Lighting: ${sections.colorAndLighting.lightingRules}`,
    `[CATEGORY PROFILE] ${profile.name} (${assetCategory} / ${assetType}, profile v${profile.version})`,
  ];

  if (character) {
    promptLines.push(
      `[CHARACTER IDENTITY] ${character.name} (v${character.version}): ${character.description} | Proportions: ${character.proportions || sections.characterDesign.proportions} | Distinctive: ${character.distinctiveFeatures || sections.characterDesign.distinctiveFeatures} | Palette: ${character.colorPalette.join(', ')}`,
    );
  }

  if (mandatoryConstraints.length > 0) {
    promptLines.push(
      `[MANDATORY CONSTRAINTS] ${mandatoryConstraints.map((r) => `${r.key}: ${r.statement}`).join(' | ')}`,
    );
  }

  if (preferredCharacteristics.length > 0) {
    promptLines.push(
      `[PREFERRED GUIDANCE] ${preferredCharacteristics.map((r) => `${r.key}: ${r.statement}`).join(' | ')}`,
    );
  }

  const allAllowedOverrides = [...profile.categoryOverrides, ...requestedOverrides];
  if (allAllowedOverrides.length > 0) {
    promptLines.push(
      `[CONTROLLED OVERRIDES] ${allAllowedOverrides.map((o) => `${o.ruleKey}=${o.value}`).join(' | ')}`,
    );
  }

  if (orderedRefs.length > 0) {
    promptLines.push(
      `[APPROVED REFERENCES] ${orderedRefs.map((r) => `${r.id}(${r.role}, v${r.version}, sha256:${r.fileHash.slice(0, 12)})`).join(', ')}`,
    );
  }

  if (recipe) {
    promptLines.push(`[RECIPE v${recipe.version}: ${recipe.name}] ${recipe.promptTemplate}`);
  }

  promptLines.push(`[TASK OBJECTIVE] ${prompt.trim()}`);

  const providerParameters: Record<string, string | number | boolean | string[]> = {
    providerId: targetProvider.providerId,
    availability: targetProvider.availability,
    assetCategory,
    assetType,
    artBibleVersion: artBibleVersion.versionNumber,
    profileVersion: profile.version,
    supportsTransparency: targetProvider.supportsTransparency,
    supportsNegativePrompt: targetProvider.supportsNegativePrompt,
    supportsSeed: targetProvider.supportsSeed,
    maxResolutionPx: targetProvider.maxResolutionPx,
    referenceRolesIncluded: Array.from(presentRoles).sort(),
  };

  for (const [k, v] of Object.entries(profile.generationRequirements)) {
    providerParameters[`profile_${k}`] = v;
  }
  if (recipe) {
    for (const [k, v] of Object.entries(recipe.generationSettings)) {
      providerParameters[`recipe_${k}`] = v;
    }
  }

  const expectedOutputs = [
    ...(profile.exportRequirements.format ? [String(profile.exportRequirements.format)] : []),
    ...(recipe?.exportConfig.format ? [String(recipe.exportConfig.format)] : []),
    `${assetCategory}:${assetType}`,
  ];

  const validationCriteria = Array.from(
    new Set([
      ...profile.validationCriteria,
      ...(recipe?.validationCriteria ?? []),
      ...mandatoryConstraints.map((r) => `mandatory:${r.key}`),
    ]),
  );

  const blockingUnsupportedMandatory = unsupportedRequirements.some((u) => u.severity === 'mandatory');

  const compiledAt = new Date().toISOString();
  const canonicalPayload = {
    compilerVersion: ART_DIRECTION_COMPILER_VERSION,
    artBibleVersion: artBibleVersion.versionNumber,
    artBibleHash: artBibleVersion.contentHash,
    profileId: profile.id,
    profileVersion: profile.version,
    recipeId: recipe?.id ?? null,
    recipeVersion: recipe?.version ?? null,
    characterId: character?.id ?? null,
    targetProviderId: targetProvider.providerId,
    applicableRuleIds: applicableRules.map((r) => r.id).sort(),
    referenceIds,
    referenceHashes,
    promptInstructions: promptLines.join('\n'),
    negativePromptInstructions,
    providerParameters,
    unsupportedRequirements,
    blockingUnsupportedMandatory,
  };

  const packageHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalPayload))
    .digest('hex');

  return {
    compilerVersion: ART_DIRECTION_COMPILER_VERSION,
    packageHash,
    artBibleVersion: artBibleVersion.versionNumber,
    profileId: profile.id,
    profileVersion: profile.version,
    recipeId: recipe?.id ?? null,
    recipeVersion: recipe?.version ?? null,
    characterId: character?.id ?? null,
    targetProviderId: targetProvider.providerId,
    applicableRules,
    mandatoryConstraints,
    preferredCharacteristics,
    referenceIds,
    referenceHashes,
    promptInstructions: promptLines.join('\n'),
    negativePromptInstructions,
    providerParameters,
    unsupportedRequirements,
    blockingUnsupportedMandatory,
    expectedOutputs: Array.from(new Set(expectedOutputs)),
    validationCriteria,
    determinismDisclaimer:
      'The Art Direction Compiler enforces structured rules, approved versions, and reference hashes deterministically. External AI image/video/motion models are non-deterministic and cannot guarantee pixel-identical outputs across different models or runs.',
    compiledAt,
  };
}
