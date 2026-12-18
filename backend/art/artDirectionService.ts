import crypto from 'node:crypto';
import path from 'node:path';
import type {
  ApproveArtBibleVersionInput,
  ApproveAssetContractInput,
  ApproveReferenceAssetInput,
  ArtBibleVersionRecord,
  ArtDirectionImpactReportRecord,
  ArtDirectionProfileRecord,
  ArtDirectionWorkspaceSnapshot,
  ArtGenerationProviderCapabilities,
  AssetProductionContractRecord,
  AssetProductionRecipeRecord,
  CharacterProfileRecord,
  CompileAssetContractInput,
  CreateReferenceAssetInput,
  ProjectArtBibleRecord,
  ReferenceAssetRecord,
  SaveArtBibleDraftInput,
  SaveAssetRecipeInput,
  UpsertArtDirectionProfileInput,
  UpsertCharacterProfileInput,
} from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { TeamCollaborationService } from '../team/teamService';
import {
  ArtDirectionEnforcementError,
  assertNoMandatoryRuleOverride,
  compileArtDirectionPackage,
  getProviderCapabilitySpec,
  TARGET_PROVIDER_CAPABILITY_SPECS,
} from './artDirectionCompiler';

const ALLOWED_PREVIEW_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const FORBIDDEN_PATH_SEGMENTS = new Set(['..', '.git', 'Library', 'node_modules', '.env']);

export interface ArtDirectionServiceOptions {
  db: WorkspaceDatabase;
  teamService?: TeamCollaborationService;
  providerSpecs?: ArtGenerationProviderCapabilities[];
}

/**
 * Authoritative backend service for the Project Art Direction System (Global Phase 3).
 *
 * Enforces:
 * - Versioned Project Art Bible with human-only approval and Change Impact Analysis.
 * - Reference Asset Library with explicit roles, SHA-256 hashes, and path traversal confinement.
 * - Persistent Character Identity reused across animation contracts.
 * - Centralized Production Profiles (8 categories) that cannot override mandatory Art Bible rules.
 * - Basic Asset Production Recipe System (create, version, reuse without silently mutating prior assets).
 * - Art Direction Compiler + immutable Asset Production Contracts bound to approved Art Bible versions.
 * - Team RBAC (blocks 'reviewer' mutations) and anti-agent-self-approval.
 * - Privacy-safe team activity logging (never writes private prompts or credentials to team activity).
 */
export class ArtDirectionService {
  private readonly db: WorkspaceDatabase;
  private readonly teamService?: TeamCollaborationService;
  private readonly providerSpecs: ArtGenerationProviderCapabilities[];

  constructor(options: ArtDirectionServiceOptions) {
    this.db = options.db;
    this.teamService = options.teamService;
    this.providerSpecs =
      options.providerSpecs && options.providerSpecs.length > 0
        ? options.providerSpecs
        : TARGET_PROVIDER_CAPABILITY_SPECS;
  }

  public getWorkspace(projectId: string): ArtDirectionWorkspaceSnapshot {
    const artBible = this.db.getProjectArtBible(projectId);
    const versions = this.db.listArtBibleVersions(projectId);
    const activeApprovedVersion =
      artBible && artBible.activeApprovedVersion !== null
        ? versions.find((v) => v.versionNumber === artBible.activeApprovedVersion && v.status === 'approved') ?? null
        : null;

    return {
      projectId,
      artBible,
      versions,
      activeApprovedVersion,
      references: this.db.listReferenceAssets(projectId),
      characters: this.db.listCharacterProfiles(projectId),
      profiles: this.db.listArtDirectionProfiles(projectId),
      recipes: this.db.listAssetProductionRecipes(projectId),
      contracts: this.db.listAssetProductionContracts(projectId),
      impactReports: this.db.listArtDirectionImpactReports(projectId),
      targetProviderSpecs: this.providerSpecs,
    };
  }

  public saveArtBibleDraft(input: SaveArtBibleDraftInput): ArtDirectionWorkspaceSnapshot {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const now = new Date().toISOString();

    const existing = this.db.getProjectArtBible(input.projectId);
    const artBibleId = existing?.id ?? `ab_${crypto.randomUUID().slice(0, 12)}`;
    const nextVersionNumber = (existing?.latestVersion ?? 0) + 1;

    const normalizedRules = input.rules.map((rule, index) => ({
      id: rule.id?.trim() || `rule_${nextVersionNumber}_${index + 1}`,
      classification: rule.classification,
      category: rule.category,
      key: rule.key.trim(),
      statement: rule.statement.trim(),
      requiredCapability: rule.requiredCapability ? rule.requiredCapability.trim() : null,
    }));

    const contentHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          title: input.title?.trim() || existing?.title || 'Project Art Bible',
          summary: input.summary.trim(),
          sections: input.sections,
          rules: normalizedRules,
        }),
      )
      .digest('hex');

    const artBibleRecord: ProjectArtBibleRecord = {
      id: artBibleId,
      projectId: input.projectId,
      teamId: actor.teamId,
      title: input.title?.trim() || existing?.title || 'Project Art Bible',
      activeApprovedVersion: existing?.activeApprovedVersion ?? null,
      latestVersion: nextVersionNumber,
      createdBy: existing?.createdBy ?? actor.memberId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.db.upsertProjectArtBible(artBibleRecord);

    const versionRecord: ArtBibleVersionRecord = {
      id: `abv_${crypto.randomUUID().slice(0, 12)}`,
      artBibleId,
      projectId: input.projectId,
      versionNumber: nextVersionNumber,
      status: 'draft',
      summary: input.summary.trim() || `Draft Art Bible v${nextVersionNumber}`,
      sections: input.sections,
      rules: normalizedRules,
      contentHash,
      createdBy: actor.memberId,
      approvedBy: null,
      approvalNote: null,
      createdAt: now,
      approvedAt: null,
    };
    this.db.upsertArtBibleVersion(versionRecord);

    this.logTeamActivity(
      input.projectId,
      actor,
      existing ? 'art_bible_draft_created' : 'art_bible_created',
      `Saved Project Art Bible draft v${nextVersionNumber} (${normalizedRules.length} structured rules)`,
      'info',
    );

    return this.getWorkspace(input.projectId);
  }

  public approveArtBibleVersion(
    input: ApproveArtBibleVersionInput,
  ): { workspace: ArtDirectionWorkspaceSnapshot; impactReport: ArtDirectionImpactReportRecord } {
    this.assertHumanApproval(input.actorType, 'Art Bible version');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const artBible = this.db.getProjectArtBible(input.projectId);
    if (!artBible) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `No Project Art Bible exists for project "${input.projectId}".`,
        404,
      );
    }

    const versions = this.db.listArtBibleVersions(input.projectId);
    const targetVersion = versions.find((v) => v.versionNumber === input.versionNumber);
    if (!targetVersion) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Art Bible version v${input.versionNumber} not found.`,
        404,
      );
    }

    const now = new Date().toISOString();
    const previousApprovedVersion = artBible.activeApprovedVersion;

    // Supersede previous approved version(s) while preserving full history
    for (const v of versions) {
      if (v.status === 'approved' && v.versionNumber !== targetVersion.versionNumber) {
        this.db.upsertArtBibleVersion({
          ...v,
          status: 'superseded',
        });
      }
    }

    // Mark target version approved
    this.db.upsertArtBibleVersion({
      ...targetVersion,
      status: 'approved',
      approvedBy: actor.memberId,
      approvalNote: input.approvalNote?.trim() || null,
      approvedAt: now,
    });

    this.db.upsertProjectArtBible({
      ...artBible,
      activeApprovedVersion: targetVersion.versionNumber,
      updatedAt: now,
    });

    // Run Change Impact Analysis (Section 16 & Section 23.1)
    const profiles = this.db.listArtDirectionProfiles(input.projectId);
    const recipes = this.db.listAssetProductionRecipes(input.projectId);
    const contracts = this.db.listAssetProductionContracts(input.projectId);

    const affectedProfileIds = profiles
      .filter((p) => p.artBibleVersion !== targetVersion.versionNumber)
      .map((p) => p.id);
    const affectedRecipeIds = recipes
      .filter((r) => r.artBibleVersion !== targetVersion.versionNumber)
      .map((r) => r.id);
    const affectedContracts = contracts.filter((c) => c.artBibleVersion !== targetVersion.versionNumber);
    const affectedContractIds = affectedContracts.map((c) => c.id);
    const invalidatedContractIds: string[] = [];

    // Invalidate prior approvals bound to older Art Bible versions WITHOUT silently overwriting/regenerating assets
    for (const contract of affectedContracts) {
      if (contract.approvalStatus === 'approved' || contract.approvalStatus === 'awaiting_approval') {
        const reason = `Art Bible updated from v${contract.artBibleVersion} to v${targetVersion.versionNumber}. Prior approval invalidated; recompile and re-approve before executing new generation. Previously produced assets remain untouched.`;
        this.db.upsertAssetProductionContract({
          ...contract,
          approvalStatus: 'invalidated',
          invalidationReason: reason,
          updatedAt: now,
        });
        invalidatedContractIds.push(contract.id);
      }
    }

    const migrationPlan: string[] = [];
    if (affectedProfileIds.length > 0) {
      migrationPlan.push(
        `Review ${affectedProfileIds.length} production profile(s) bound to older Art Bible versions and verify category overrides against v${targetVersion.versionNumber} mandatory rules.`,
      );
    }
    if (affectedRecipeIds.length > 0) {
      migrationPlan.push(
        `Review ${affectedRecipeIds.length} recipe(s) bound to older Art Bible versions and create updated versions where needed.`,
      );
    }
    if (invalidatedContractIds.length > 0) {
      migrationPlan.push(
        `Recompile and obtain explicit human re-approval for ${invalidatedContractIds.length} invalidated Asset Production Contract(s) before running generation. No previously approved assets were modified automatically.`,
      );
    }
    if (migrationPlan.length === 0) {
      migrationPlan.push(
        `Project Art Bible v${targetVersion.versionNumber} is now active with no legacy profiles, recipes, or contracts requiring revalidation.`,
      );
    }

    const impactReport: ArtDirectionImpactReportRecord = {
      id: `imp_${crypto.randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      fromArtBibleVersion: previousApprovedVersion,
      toArtBibleVersion: targetVersion.versionNumber,
      affectedProfileIds,
      affectedRecipeIds,
      affectedContractIds,
      invalidatedContractIds,
      summary:
        previousApprovedVersion !== null
          ? `Approved Art Bible v${targetVersion.versionNumber} (superseding v${previousApprovedVersion}): ${affectedProfileIds.length} profile(s), ${affectedRecipeIds.length} recipe(s), and ${affectedContractIds.length} contract(s) affected; ${invalidatedContractIds.length} contract approval(s) invalidated.`
          : `Approved initial Project Art Bible v${targetVersion.versionNumber}.`,
      migrationPlan,
      createdBy: actor.memberId,
      createdAt: now,
    };
    this.db.insertArtDirectionImpactReport(impactReport);

    this.logTeamActivity(
      input.projectId,
      actor,
      'art_bible_approved',
      impactReport.summary,
      invalidatedContractIds.length > 0 ? 'warning' : 'success',
    );

    return {
      workspace: this.getWorkspace(input.projectId),
      impactReport,
    };
  }

  public createReferenceAsset(input: CreateReferenceAssetInput): ArtDirectionWorkspaceSnapshot {
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);
    const normalizedPath = input.relativePath ? this.validateRelativePath(input.relativePath) : null;
    const safePreview = this.validatePreviewDataUrl(input.previewDataUrl ?? null);

    let fileHash = input.fileHash?.trim() ?? '';
    let byteSize = input.byteSize ?? 0;
    if (input.contentBase64OrText !== undefined && input.contentBase64OrText.length > 0) {
      const buf = Buffer.from(input.contentBase64OrText, 'utf8');
      fileHash = crypto.createHash('sha256').update(buf).digest('hex');
      byteSize = byteSize || buf.byteLength;
    } else if (!fileHash) {
      // Deterministic hash over reference identity + path when referencing metadata-only project asset
      fileHash = crypto
        .createHash('sha256')
        .update(`${input.projectId}:${input.name.trim()}:${input.role}:${normalizedPath ?? 'inline'}`)
        .digest('hex');
    }

    if (!/^[a-f0-9]{16,128}$/i.test(fileHash)) {
      throw new ArtDirectionEnforcementError(
        'INVALID_INPUT',
        'Reference fileHash must be a valid hex SHA-256 digest.',
        400,
      );
    }

    const now = new Date().toISOString();
    const record: ReferenceAssetRecord = {
      id: `ref_${crypto.randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      teamId: actor.teamId,
      name: input.name.trim(),
      assetKind: input.assetKind,
      role: input.role,
      characterId: input.characterId?.trim() || null,
      version: 1,
      relativePath: normalizedPath,
      sourceOrigin: input.sourceOrigin,
      fileHash: fileHash.toLowerCase(),
      mimeType: input.mimeType?.trim() || null,
      byteSize,
      previewDataUrl: safePreview,
      notes: (input.notes ?? '').trim(),
      ownerId: actor.memberId,
      approvalStatus: 'pending',
      approvedBy: null,
      promotedFromAssetId: input.promotedFromAssetId?.trim() || null,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertReferenceAsset(record);
    this.logTeamActivity(
      input.projectId,
      actor,
      'reference_added',
      `Added reference "${record.name}" [${record.role}] awaiting review (sha256:${record.fileHash.slice(0, 12)})`,
      'info',
      normalizedPath ?? undefined,
    );

    return this.getWorkspace(input.projectId);
  }

  public approveReferenceAsset(input: ApproveReferenceAssetInput): ArtDirectionWorkspaceSnapshot {
    this.assertHumanApproval(input.actorType, 'Reference Asset');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const existing = this.db.getReferenceAsset(input.referenceId);
    if (!existing || existing.projectId !== input.projectId) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Reference asset "${input.referenceId}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const now = new Date().toISOString();
    this.db.upsertReferenceAsset({
      ...existing,
      approvalStatus: input.decision,
      approvedBy: input.decision === 'approved' ? actor.memberId : null,
      updatedAt: now,
    });

    this.logTeamActivity(
      input.projectId,
      actor,
      input.decision === 'approved' ? 'reference_approved' : 'reference_rejected',
      `${input.decision === 'approved' ? 'Approved' : 'Rejected'} reference "${existing.name}" [${existing.role}]`,
      input.decision === 'approved' ? 'success' : 'warning',
      existing.relativePath ?? undefined,
    );

    return this.getWorkspace(input.projectId);
  }

  public upsertCharacterProfile(input: UpsertCharacterProfileInput): ArtDirectionWorkspaceSnapshot {
    if (input.approve) {
      this.assertHumanApproval(input.actorType, 'Character Profile');
    }
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const existing = input.id ? this.db.getCharacterProfile(input.id) : null;
    if (input.id && (!existing || existing.projectId !== input.projectId)) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Character profile "${input.id}" not found in project "${input.projectId}".`,
        404,
      );
    }

    // Collect and validate attached references
    const allRefIds = Array.from(
      new Set(
        [
          ...(input.frontRefId ? [input.frontRefId] : []),
          ...(input.sideRefId ? [input.sideRefId] : []),
          ...(input.backRefId ? [input.backRefId] : []),
          ...input.referenceIds,
          ...(input.styleReferenceIds ?? []),
        ].filter(Boolean),
      ),
    );

    const approvedRefVersions: Record<string, number> = {};
    for (const refId of allRefIds) {
      const ref = this.db.getReferenceAsset(refId);
      if (!ref || ref.projectId !== input.projectId) {
        throw new ArtDirectionEnforcementError(
          'NOT_FOUND',
          `Referenced asset "${refId}" does not exist in project "${input.projectId}".`,
          404,
        );
      }
      if (ref.approvalStatus === 'approved') {
        approvedRefVersions[ref.id] = ref.version;
      }
    }

    const now = new Date().toISOString();
    const record: CharacterProfileRecord = {
      id: existing?.id ?? `char_${crypto.randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      teamId: actor.teamId,
      name: input.name.trim(),
      description: input.description.trim(),
      version: existing ? existing.version + 1 : 1,
      frontRefId: input.frontRefId?.trim() || null,
      sideRefId: input.sideRefId?.trim() || null,
      backRefId: input.backRefId?.trim() || null,
      referenceIds: Array.from(new Set(input.referenceIds)),
      styleReferenceIds: Array.from(new Set(input.styleReferenceIds ?? [])),
      approvedRefVersions,
      colorPalette: input.colorPalette.map((c) => c.trim()).filter(Boolean),
      appearanceAttributes: input.appearanceAttributes ?? {},
      clothingEquipment: (input.clothingEquipment ?? '').trim(),
      proportions: (input.proportions ?? '').trim(),
      distinctiveFeatures: (input.distinctiveFeatures ?? '').trim(),
      ownerId: existing?.ownerId ?? actor.memberId,
      approvalStatus: input.approve ? 'approved' : existing?.approvalStatus ?? 'draft',
      approvedBy: input.approve ? actor.memberId : existing?.approvedBy ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db.upsertCharacterProfile(record);

    this.logTeamActivity(
      input.projectId,
      actor,
      existing ? 'character_profile_updated' : 'character_profile_created',
      `${existing ? 'Updated' : 'Created'} persistent character identity "${record.name}" (v${record.version}, ${Object.keys(approvedRefVersions).length} approved refs)`,
      'success',
    );

    return this.getWorkspace(input.projectId);
  }

  public upsertArtDirectionProfile(input: UpsertArtDirectionProfileInput): ArtDirectionWorkspaceSnapshot {
    if (input.approve) {
      this.assertHumanApproval(input.actorType, 'Art Direction Profile');
    }
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const activeVersion = this.requireApprovedArtBibleVersion(input.projectId);

    // Enforce Section 4.2 & 7: Profile overrides MUST NOT violate mandatory Art Bible rules
    assertNoMandatoryRuleOverride(
      activeVersion.rules,
      input.categoryOverrides ?? [],
      input.category,
    );

    const existing = input.id ? this.db.getArtDirectionProfile(input.id) : null;
    if (input.id && (!existing || existing.projectId !== input.projectId)) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Production profile "${input.id}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const now = new Date().toISOString();
    const record: ArtDirectionProfileRecord = {
      id: existing?.id ?? `prof_${crypto.randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      teamId: actor.teamId,
      category: input.category,
      name: input.name.trim(),
      version: existing ? existing.version + 1 : 1,
      artBibleVersion: activeVersion.versionNumber,
      referenceIds: Array.from(new Set(input.referenceIds ?? [])),
      technicalRequirements: input.technicalRequirements ?? {},
      generationRequirements: input.generationRequirements ?? {},
      processingRules: input.processingRules ?? [],
      validationCriteria: input.validationCriteria ?? [],
      exportRequirements: input.exportRequirements ?? {},
      categoryOverrides: input.categoryOverrides ?? [],
      ownerId: existing?.ownerId ?? actor.memberId,
      approvalStatus: input.approve ? 'approved' : existing?.approvalStatus ?? 'draft',
      approvedBy: input.approve ? actor.memberId : existing?.approvedBy ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db.upsertArtDirectionProfile(record);

    this.logTeamActivity(
      input.projectId,
      actor,
      'production_profile_updated',
      `${existing ? 'Updated' : 'Created'} production profile "${record.name}" [${record.category}] v${record.version} (Art Bible v${record.artBibleVersion})`,
      'info',
    );

    return this.getWorkspace(input.projectId);
  }

  public saveAssetRecipe(input: SaveAssetRecipeInput): ArtDirectionWorkspaceSnapshot {
    if (input.approve) {
      this.assertHumanApproval(input.actorType, 'Asset Production Recipe');
    }
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const activeVersion = this.requireApprovedArtBibleVersion(input.projectId);
    if (input.profileId) {
      const profile = this.db.getArtDirectionProfile(input.profileId);
      if (!profile || profile.projectId !== input.projectId) {
        throw new ArtDirectionEnforcementError(
          'NOT_FOUND',
          `Production profile "${input.profileId}" not found in project "${input.projectId}".`,
          404,
        );
      }
    }

    const existing = input.id ? this.db.getAssetProductionRecipe(input.id) : null;
    if (input.id && (!existing || existing.projectId !== input.projectId)) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Recipe "${input.id}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const now = new Date().toISOString();
    const record: AssetProductionRecipeRecord = {
      id: existing?.id ?? `rcp_${crypto.randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      teamId: actor.teamId,
      name: input.name.trim(),
      assetCategory: input.assetCategory,
      assetType: input.assetType.trim(),
      version: existing ? existing.version + 1 : 1,
      artBibleVersion: activeVersion.versionNumber,
      profileId: input.profileId?.trim() || null,
      supportedProviders: input.supportedProviders ?? ['cloud_2d_image_standard'],
      requiredCapabilities: input.requiredCapabilities ?? [],
      requiredReferenceRoles: input.requiredReferenceRoles ?? [],
      generationSettings: input.generationSettings ?? {},
      promptTemplate: input.promptTemplate.trim(),
      negativePromptTemplate: input.negativePromptTemplate?.trim() || null,
      processingPipeline: input.processingPipeline ?? [],
      validationCriteria: input.validationCriteria ?? [],
      exportConfig: input.exportConfig ?? {},
      unityImportSettings: input.unityImportSettings ?? {},
      ownerId: existing?.ownerId ?? actor.memberId,
      approvalState: input.approve ? 'approved' : existing?.approvalState ?? 'draft',
      approvedBy: input.approve ? actor.memberId : existing?.approvedBy ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    // Updating a recipe increments its version and NEVER silently modifies existing AssetProductionContracts
    this.db.upsertAssetProductionRecipe(record);

    this.logTeamActivity(
      input.projectId,
      actor,
      existing ? 'recipe_updated' : 'recipe_created',
      `${existing ? 'Updated' : 'Created'} recipe "${record.name}" v${record.version} [${record.assetCategory}/${record.assetType}]`,
      'info',
    );

    return this.getWorkspace(input.projectId);
  }

  public compileAssetContract(
    input: CompileAssetContractInput,
  ): { contract: AssetProductionContractRecord; workspace: ArtDirectionWorkspaceSnapshot } {
    const actor = this.assertWriteActor(input.projectId, input.userId);
    const activeVersion = this.requireApprovedArtBibleVersion(input.projectId);

    const profile = this.db.getArtDirectionProfile(input.profileId);
    if (!profile || profile.projectId !== input.projectId) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Production profile "${input.profileId}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const recipe = input.recipeId ? this.db.getAssetProductionRecipe(input.recipeId) : null;
    if (input.recipeId && (!recipe || recipe.projectId !== input.projectId)) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Recipe "${input.recipeId}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const character = input.characterId ? this.db.getCharacterProfile(input.characterId) : null;
    if (input.characterId && (!character || character.projectId !== input.projectId)) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Character profile "${input.characterId}" not found in project "${input.projectId}".`,
        404,
      );
    }

    const targetProvider = getProviderCapabilitySpec(input.targetProviderId, this.providerSpecs);
    if (!targetProvider) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Target provider capability spec "${input.targetProviderId}" is not registered.`,
        404,
      );
    }

    const targetDirectories = (input.targetDirectories ?? []).map((dir) => this.validateRelativePath(dir));

    // Combine profile references, character persistent identity references, and explicit contract references.
    // Only APPROVED references are eligible for production contracts.
    const candidateRefIds = Array.from(
      new Set([
        ...profile.referenceIds,
        ...(character
          ? [
              ...(character.frontRefId ? [character.frontRefId] : []),
              ...(character.sideRefId ? [character.sideRefId] : []),
              ...(character.backRefId ? [character.backRefId] : []),
              ...character.referenceIds,
              ...character.styleReferenceIds,
            ]
          : []),
        ...(input.referenceIds ?? []),
      ]),
    );

    const approvedRefs: ReferenceAssetRecord[] = [];
    for (const refId of candidateRefIds) {
      const ref = this.db.getReferenceAsset(refId);
      if (!ref || ref.projectId !== input.projectId) {
        throw new ArtDirectionEnforcementError(
          'NOT_FOUND',
          `Reference asset "${refId}" not found in project "${input.projectId}".`,
          404,
        );
      }
      if (ref.approvalStatus === 'approved') {
        approvedRefs.push(ref);
      }
    }

    const compiledPackage = compileArtDirectionPackage({
      artBibleVersion: activeVersion,
      profile,
      recipe,
      character,
      references: approvedRefs,
      assetCategory: input.assetCategory,
      assetType: input.assetType,
      targetProvider,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt ?? null,
      extraRequiredCapabilities: input.extraRequiredCapabilities ?? [],
      requestedOverrides: input.requestedOverrides ?? [],
    });

    const now = new Date().toISOString();
    const contractId = `apc_${crypto.randomUUID().slice(0, 12)}`;
    const approvalStatus: AssetProductionContractRecord['approvalStatus'] =
      compiledPackage.blockingUnsupportedMandatory ? 'blocked' : 'awaiting_approval';

    const processingPipeline = Array.from(
      new Set([...profile.processingRules, ...(recipe?.processingPipeline ?? [])]),
    );

    const contractHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          projectId: input.projectId,
          assetId: input.assetId.trim(),
          assetCategory: input.assetCategory,
          assetType: input.assetType.trim(),
          artBibleVersion: activeVersion.versionNumber,
          profileId: profile.id,
          profileVersion: profile.version,
          recipeId: recipe?.id ?? null,
          recipeVersion: recipe?.version ?? null,
          characterId: character?.id ?? null,
          targetProviderId: targetProvider.providerId,
          packageHash: compiledPackage.packageHash,
          targetDirectories,
          costLimitUsd: input.costLimitUsd ?? null,
        }),
      )
      .digest('hex');

    const contract: AssetProductionContractRecord = {
      id: contractId,
      projectId: input.projectId,
      teamId: actor.teamId,
      userId: actor.memberId,
      agentId: input.agentId?.trim() || null,
      assetId: input.assetId.trim(),
      assetCategory: input.assetCategory,
      assetType: input.assetType.trim(),
      artBibleVersion: activeVersion.versionNumber,
      profileId: profile.id,
      profileVersion: profile.version,
      recipeId: recipe?.id ?? null,
      recipeVersion: recipe?.version ?? null,
      characterId: character?.id ?? null,
      referenceIds: compiledPackage.referenceIds,
      referenceHashes: compiledPackage.referenceHashes,
      targetProviderId: targetProvider.providerId,
      prompt: input.prompt.trim(),
      negativePrompt: compiledPackage.negativePromptInstructions,
      compiledPackage,
      technicalRequirements: { ...profile.technicalRequirements },
      expectedOutputs: compiledPackage.expectedOutputs,
      processingPipeline,
      validationCriteria: compiledPackage.validationCriteria,
      targetDirectories,
      estimatedCostUsd: null,
      costLimitUsd: input.costLimitUsd ?? null,
      costEstimateStatus: 'unavailable',
      approvalStatus,
      approvedBy: null,
      approvedAt: null,
      invalidationReason: compiledPackage.blockingUnsupportedMandatory
        ? `Blocked: ${compiledPackage.unsupportedRequirements
            .filter((u) => u.severity === 'mandatory')
            .map((u) => u.requirementKey)
            .join(', ')} not supported by ${targetProvider.displayName}.`
        : null,
      recoveryStrategy: 'preserve_previous_revisions_and_require_explicit_approval',
      contractHash,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertAssetProductionContract(contract);

    // Log privacy-safe activity (NO raw prompt text or credentials)
    this.logTeamActivity(
      input.projectId,
      actor,
      'asset_contract_compiled',
      `Compiled Asset Production Contract ${contract.id} for "${contract.assetId}" [${contract.assetCategory}/${contract.assetType}] bound to Art Bible v${contract.artBibleVersion} (${approvalStatus})`,
      approvalStatus === 'blocked' ? 'warning' : 'info',
    );

    return {
      contract,
      workspace: this.getWorkspace(input.projectId),
    };
  }

  public approveAssetContract(
    input: ApproveAssetContractInput,
  ): { contract: AssetProductionContractRecord; workspace: ArtDirectionWorkspaceSnapshot } {
    this.assertHumanApproval(input.actorType, 'Asset Production Contract');
    const actor = this.assertWriteActor(input.projectId, input.actorMemberId);

    const contract = this.db.getAssetProductionContract(input.contractId);
    if (!contract || contract.projectId !== input.projectId) {
      throw new ArtDirectionEnforcementError(
        'NOT_FOUND',
        `Asset Production Contract "${input.contractId}" not found in project "${input.projectId}".`,
        404,
      );
    }

    if (contract.approvalStatus === 'invalidated') {
      throw new ArtDirectionEnforcementError(
        'CONTRACT_INVALIDATED',
        contract.invalidationReason ||
          'This contract was invalidated by a newer Art Bible version. Recompile against the active Art Bible before approving.',
        409,
      );
    }

    const activeVersion = this.requireApprovedArtBibleVersion(input.projectId);
    if (contract.artBibleVersion !== activeVersion.versionNumber) {
      const reason = `Contract is bound to Art Bible v${contract.artBibleVersion}, but active approved Art Bible is v${activeVersion.versionNumber}. Recompilation required.`;
      this.db.upsertAssetProductionContract({
        ...contract,
        approvalStatus: 'invalidated',
        invalidationReason: reason,
        updatedAt: new Date().toISOString(),
      });
      throw new ArtDirectionEnforcementError('CONTRACT_INVALIDATED', reason, 409);
    }

    // Enforce Section 23.1: Unsupported mandatory constraints BLOCK approval unless explicit authorized alternative is recorded
    if (contract.compiledPackage.blockingUnsupportedMandatory) {
      const hasNote = Boolean(input.alternativeNote && input.alternativeNote.trim().length >= 5);
      if (!input.authorizeUnsupportedAlternative || !hasNote) {
        throw new ArtDirectionEnforcementError(
          'UNSUPPORTED_MANDATORY_CONSTRAINT',
          `Contract "${contract.id}" has unsupported mandatory constraints (${contract.compiledPackage.unsupportedRequirements
            .filter((u) => u.severity === 'mandatory')
            .map((u) => u.requirementKey)
            .join(', ')}). Switch to a capable provider or record an explicit human-authorized alternative note.`,
          409,
          {
            unsupportedRequirements: contract.compiledPackage.unsupportedRequirements,
          },
        );
      }
    }

    const now = new Date().toISOString();
    const updated: AssetProductionContractRecord = {
      ...contract,
      approvalStatus: 'approved',
      approvedBy: actor.memberId,
      approvedAt: now,
      invalidationReason:
        contract.compiledPackage.blockingUnsupportedMandatory && input.alternativeNote
          ? `Authorized alternative: ${input.alternativeNote.trim()}`
          : null,
      updatedAt: now,
    };

    this.db.upsertAssetProductionContract(updated);

    this.logTeamActivity(
      input.projectId,
      actor,
      'asset_contract_approved',
      `Approved Asset Production Contract ${updated.id} for "${updated.assetId}" (Art Bible v${updated.artBibleVersion})`,
      'success',
    );

    return {
      contract: updated,
      workspace: this.getWorkspace(input.projectId),
    };
  }

  private requireApprovedArtBibleVersion(projectId: string): ArtBibleVersionRecord {
    const artBible = this.db.getProjectArtBible(projectId);
    if (!artBible || artBible.activeApprovedVersion === null) {
      throw new ArtDirectionEnforcementError(
        'NO_APPROVED_ART_BIBLE',
        'No approved Project Art Bible version exists for this project. Create and approve an Art Bible version first.',
        409,
      );
    }
    const versions = this.db.listArtBibleVersions(projectId);
    const active = versions.find(
      (v) => v.versionNumber === artBible.activeApprovedVersion && v.status === 'approved',
    );
    if (!active) {
      throw new ArtDirectionEnforcementError(
        'NO_APPROVED_ART_BIBLE',
        `Approved Art Bible v${artBible.activeApprovedVersion} could not be resolved.`,
        409,
      );
    }
    return active;
  }

  private assertHumanApproval(actorType: 'human' | 'agent' | undefined, targetName: string): void {
    if (actorType === 'agent') {
      throw new ArtDirectionEnforcementError(
        'AGENT_SELF_APPROVAL_FORBIDDEN',
        `Agents are forbidden from approving ${targetName} records. Explicit human approval is required.`,
        403,
      );
    }
  }

  private assertWriteActor(
    projectId: string,
    actorMemberId: string,
  ): { memberId: string; displayName: string; agentName: string | null; teamId: string | null } {
    const trimmedActor = actorMemberId.trim();
    if (!trimmedActor) {
      throw new ArtDirectionEnforcementError('ROLE_DENIED', 'An identified user/member ID is required.', 403);
    }

    const teams = this.db.listTeamsForProject(projectId);
    if (teams.length === 0) {
      return {
        memberId: trimmedActor,
        displayName: trimmedActor,
        agentName: null,
        teamId: null,
      };
    }

    const primaryTeam = teams[0];
    const members = this.db.listTeamMembers(primaryTeam.id);
    const member = members.find((m) => m.id === trimmedActor);

    if (member) {
      if (member.role === 'reviewer') {
        throw new ArtDirectionEnforcementError(
          'ROLE_DENIED',
          `Team member "${member.displayName}" has role "reviewer" and is not permitted to modify or approve Art Direction resources.`,
          403,
        );
      }
      return {
        memberId: member.id,
        displayName: member.displayName,
        agentName: member.agentName,
        teamId: primaryTeam.id,
      };
    }

    return {
      memberId: trimmedActor,
      displayName: trimmedActor,
      agentName: null,
      teamId: primaryTeam.id,
    };
  }

  private validateRelativePath(inputPath: string): string {
    const trimmed = inputPath.trim();
    if (!trimmed || trimmed.includes('\0')) {
      throw new ArtDirectionEnforcementError(
        'INVALID_REFERENCE_PATH',
        'Path must be non-empty and contain no null bytes.',
        400,
      );
    }
    if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
      throw new ArtDirectionEnforcementError(
        'INVALID_REFERENCE_PATH',
        `Absolute paths are not allowed ("${trimmed}"). Use a project-relative path such as Assets/Art/References/...`,
        400,
      );
    }

    const normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');
    const segments = normalized.split('/').filter(Boolean);
    if (segments.length === 0) {
      throw new ArtDirectionEnforcementError('INVALID_REFERENCE_PATH', 'Relative path cannot be empty.', 400);
    }

    for (const seg of segments) {
      if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
        throw new ArtDirectionEnforcementError(
          'INVALID_REFERENCE_PATH',
          `Path "${trimmed}" contains a forbidden directory or traversal segment ("${seg}").`,
          400,
        );
      }
    }

    // Verify canonical confinement inside a synthetic project root
    const syntheticRoot = path.resolve('/project_root');
    const resolved = path.resolve(syntheticRoot, ...segments);
    if (resolved !== syntheticRoot && !resolved.startsWith(syntheticRoot + path.sep)) {
      throw new ArtDirectionEnforcementError(
        'INVALID_REFERENCE_PATH',
        `Path "${trimmed}" escapes the project boundary.`,
        400,
      );
    }

    return segments.join('/');
  }

  private validatePreviewDataUrl(previewDataUrl: string | null): string | null {
    if (!previewDataUrl) return null;
    const trimmed = previewDataUrl.trim();
    if (!trimmed) return null;
    if (!ALLOWED_PREVIEW_DATA_URL.test(trimmed)) {
      throw new ArtDirectionEnforcementError(
        'INVALID_INPUT',
        'Preview image must be a base64 PNG, JPEG, or WebP data URL.',
        400,
      );
    }
    if (trimmed.length > MAX_PREVIEW_BYTES) {
      throw new ArtDirectionEnforcementError(
        'INVALID_INPUT',
        'Preview image exceeds the 2 MB inline limit.',
        400,
      );
    }
    return trimmed;
  }

  private logTeamActivity(
    projectId: string,
    actor: { memberId: string; displayName: string; agentName: string | null; teamId: string | null },
    eventType: string,
    summary: string,
    severity: 'info' | 'success' | 'warning' | 'error',
    targetPath?: string,
  ): void {
    if (!actor.teamId) return;
    try {
      this.db.insertTeamActivity({
        id: `tact_${crypto.randomUUID().slice(0, 12)}`,
        teamId: actor.teamId,
        projectId,
        memberId: actor.memberId,
        memberName: actor.displayName,
        agentName: actor.agentName,
        eventType,
        summary,
        targetPath,
        severity,
        createdAt: new Date().toISOString(),
      });
    } catch {
      // Never block Art Direction operations if activity logging fails on an unseeded project
    }
    void this.teamService;
  }
}
