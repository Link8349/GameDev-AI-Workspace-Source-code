import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { createWindowsPackageZipBuffer } from './scripts/build-windows-zip.mjs';
import { WorkspaceDatabase } from './backend/database/sqliteDatabase';
import {
  DeterministicExecutionController,
  ExecutionAuthorizationError,
  VirtualExecutionFileAccessor,
} from './backend/execution/executionController';
import { NativeGeminiExecutionProvider } from './backend/execution/nativeGeminiProvider';
import { OrcaGeminiExecutionProvider } from './backend/execution/orcaCliProvider';
import {
  ExecutionProviderRegistry,
  ProviderSelectionError,
} from './backend/execution/providerInterface';
import { ArtDirectionEnforcementError } from './backend/art/artDirectionCompiler';
import { ArtDirectionService } from './backend/art/artDirectionService';
import { AnimationStudioService } from './backend/animation/animationStudioService';
import { AnimationEnforcementError } from './backend/animation/cloudProviderLayer';
import { RecoveryService } from './backend/history/recoveryService';
import {
  ApiSecurityError,
  SseConnectionRegistry,
  WorkspaceSessionManager,
  WORKSPACE_SESSION_HEADER,
  isLoopbackRequest,
  resolveAuthoritativeActorMember,
  resolveServerBindHost,
} from './backend/auth/apiSecurity';
import {
  extractSessionTokenFromCookieHeader,
  formatSessionSetCookieHeader,
  IdentitySecurityError,
  TrustedIdentityService,
} from './backend/auth/identityService';
import {
  SharedMindSecurityError,
  SharedProjectMindService,
} from './backend/team/sharedProjectMindService';
import { TeamCollaborationService } from './backend/team/teamService';
import { TokenEfficiencyService } from './backend/tokens/tokenEfficiencyService';
import { CloudSqlSharedMindService } from './src/db/cloudSqlSharedMindService.ts';
import { isCloudSqlConfigured } from './src/db/index.ts';
import {
  createApiAuthMiddleware,
  requireAuth,
  verifyOptionalAuth,
  verifySameOrigin,
  type AuthenticatedRequest,
  type IdTokenVerifier,
} from './src/middleware/auth.ts';
import {
  AddTeamMemberSchema,
  ApproveAnimationJobSchema,
  ApproveArtBibleVersionSchema,
  ApproveAssetContractSchema,
  ApproveExecutionPlanSchema,
  ApproveReferenceAssetSchema,
  ApproveUnityImportSchema,
  CancelAnimationJobSchema,
  CancelExecutionTaskSchema,
  CompileAssetContractSchema,
  CreateAnimationProjectSchema,
  CreateAnimationTaskSchema,
  CreateExecutionTaskSchema,
  CreateFrameRevisionSchema,
  CreateKnowledgeSchema,
  CreateReferenceAssetSchema,
  CreateTeamSchema,
  CreateWorktreeSchema,
  DetectExternalChangesSchema,
  EditCharacter3DClipRevisionSchema,
  EditSkeletalClipRevisionSchema,
  ExecuteExecutionTaskSchema,
  KnowledgeActionSchema,
  PlanUnityImportSchema,
  RemoveTeamMemberSchema,
  RemoveWorktreeSchema,
  ReplayAnimationProcessingSchema,
  ReplayExecutionTaskSchema,
  RetargetCharacter3DClipSchema,
  RevalidateExecutionTaskSchema,
  ReviewAnimationVersionSchema,
  RollbackExecutionTaskSchema,
  RollbackUnityImportSchema,
  RunTeamSyncSchema,
  RunVisualConsistencySchema,
  SaveArtBibleDraftSchema,
  SaveAssetRecipeSchema,
  SetDefaultExecutionProviderSchema,
  SetExecutionModeSchema,
  SetFileClaimSchema,
  SharedMindEodSyncSchema,
  SharedMindProposeSchema,
  SharedMindReconcileOfflineSchema,
  SharedMindResolveConflictSchema,
  SharedMindRetrieveContextSchema,
  SharedMindSyncDeltaSchema,
  SharedMindUpdateSchema,
  SharedMindVerifySchema,
  SwitchTaskProviderSchema,
  CompareTokenBenchmarkSchema,
  ExportTokenBenchmarkReportSchema,
  PreviewContextEngineeringSchema,
  RunTokenBenchmarkSchema,
  UpdateAnimationBudgetSchema,
  UpdateTeamHostingSchema,
  UpdateTeamMemberSchema,
  UpdateTokenBudgetPolicySchema,
  UpsertArtDirectionProfileSchema,
  UpsertCharacterProfileSchema,
} from './shared/ipcSchemas';

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const PACKAGE_FILENAME = 'GameDev-AI-Workspace-Windows11.zip';

function isCloudRunProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.NODE_ENV !== 'development' &&
    Boolean(env['K_SERVICE']?.trim() || env['K_REVISION']?.trim() || env['K_CONFIGURATION']?.trim())
  );
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isFileWritableIfExists(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return true;
  try {
    fs.accessSync(filePath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultDataDir(rootDir: string): string {
  const explicitDir = process.env['GAMEDEV_DATA_DIR']?.trim();
  if (explicitDir && isDirectoryWritable(explicitDir)) {
    return explicitDir;
  }
  if (isCloudRunProductionEnv()) {
    const cloudRunDir = path.join(os.tmpdir(), 'gamedev-ai-workspace-data');
    fs.mkdirSync(cloudRunDir, { recursive: true });
    return cloudRunDir;
  }
  const preferredDir = path.join(rootDir, '.data');
  const preferredDb = path.join(preferredDir, 'gamedev-team-hub.sqlite');
  if (
    isDirectoryWritable(preferredDir) &&
    isFileWritableIfExists(preferredDb) &&
    isFileWritableIfExists(`${preferredDb}-wal`) &&
    isFileWritableIfExists(`${preferredDb}-shm`)
  ) {
    return preferredDir;
  }
  const fallbackDir = path.join(os.tmpdir(), 'gamedev-ai-workspace-data');
  fs.mkdirSync(fallbackDir, { recursive: true });
  return fallbackDir;
}

function sendWindowsZip(_req: express.Request, res: express.Response) {
  try {
    const { buffer } = createWindowsPackageZipBuffer(ROOT_DIR);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${PACKAGE_FILENAME}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(buffer);
  } catch (err) {
    console.error('Failed to generate Windows 11 package archive:', err);
    res.status(500).json({ error: 'Failed to generate Windows 11 package archive.' });
  }
}

function handleApiError(res: express.Response, err: unknown) {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid request payload.' });
    return;
  }
  if (err instanceof ApiSecurityError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof ExecutionAuthorizationError) {
    const status = err.code === 'ROLE_DENIED' || err.code === 'PATH_BOUNDARY' || err.code === 'OPERATION_RESTRICTED' ? 403 : 409;
    res.status(status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof ProviderSelectionError) {
    const status = err.code === 'PROVIDER_NOT_FOUND' ? 404 : err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT' ? 403 : 409;
    res.status(status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof ArtDirectionEnforcementError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  if (err instanceof AnimationEnforcementError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  if (err instanceof IdentitySecurityError || err instanceof SharedMindSecurityError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code });
    return;
  }
  const message = err instanceof Error ? err.message : 'Workspace hub request failed.';
  const status = /database operation failed/i.test(message)
    ? 500
    : /not found/i.test(message)
      ? 404
      : /only team|cannot remove|already on/i.test(message)
        ? 403
        : 400;
  res.status(status).json({ error: message });
}

export interface CreateWorkspaceAppOptions {
  dbPath?: string;
  storageBaseDir?: string;
  virtualUnityBaseDir?: string;
  verifyIdToken?: IdTokenVerifier;
  allowLocalPreviewSession?: () => boolean;
  disableCloudSql?: boolean;
  maxSseClients?: number;
  maxSseClientsPerIp?: number;
  skipStaticAndVite?: boolean;
}

export async function createWorkspaceApp(options: CreateWorkspaceAppOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', verifySameOrigin);

  // Persistent SQLite Team, Deterministic Execution, Art Direction, Animation Studio & Token Benchmark Hub (Migrations 001–013)
  const defaultDataDir =
    options.dbPath && options.storageBaseDir && options.virtualUnityBaseDir
      ? path.join(ROOT_DIR, '.data')
      : resolveDefaultDataDir(ROOT_DIR);
  const teamDbPath = options.dbPath ?? path.join(defaultDataDir, 'gamedev-team-hub.sqlite');
  const migrationsDir = path.join(ROOT_DIR, 'backend', 'database', 'migrations');
  const teamDb = new WorkspaceDatabase(teamDbPath, migrationsDir);
  const recoveryService = new RecoveryService(teamDb);
  const tokenEfficiencyService = new TokenEfficiencyService({
    db: teamDb,
    appVersion: '1.2.1',
    workspaceRootDir: ROOT_DIR,
  });
  const teamService = new TeamCollaborationService(teamDb);
  const artDirectionService = new ArtDirectionService({ db: teamDb, teamService });
  const animationStudioService = new AnimationStudioService({
    db: teamDb,
    storageBaseDir: options.storageBaseDir ?? path.join(defaultDataDir, 'animation-artifacts'),
    virtualUnityBaseDir: options.virtualUnityBaseDir ?? path.join(defaultDataDir, 'virtual-unity-projects'),
    recoveryService,
  });
  const providerRegistry = new ExecutionProviderRegistry();
  providerRegistry.register(new NativeGeminiExecutionProvider());
  providerRegistry.register(new OrcaGeminiExecutionProvider({ db: teamDb }));
  const executionController = new DeterministicExecutionController({
    db: teamDb,
    teamService,
    providerRegistry,
    resolver: {
      resolveAccessor: (_projectId: string, virtualFiles?: Record<string, string>) =>
        new VirtualExecutionFileAccessor(virtualFiles ?? {}),
      resolveProjectMeta: (projectId: string) => ({
        engineType: projectId.includes('unreal') ? 'unreal' : 'unity',
        engineVersion: projectId.includes('unreal') ? '5.4' : '6000.0.28f1',
        rootPath: null,
        gitBranch: projectId.includes('unreal') ? 'main' : 'feat/momentum-movement',
      }),
    },
  });
  executionController.recoverInterruptedExecutionTasks();

  const sseRegistry = new SseConnectionRegistry<express.Response>({
    maxClients: options.maxSseClients,
    maxPerIp: options.maxSseClientsPerIp,
  });
  const broadcastTeamUpdate = (projectId: string, teamId: string) => {
    const payload = `event: team-update\ndata: ${JSON.stringify({ projectId, teamId, timestamp: new Date().toISOString() })}\n\n`;
    sseRegistry.broadcast(projectId, payload);
  };
  const broadcastSharedMindUpdate = (event: { projectId: string; seq: number; eventType: string; entryId: string | null }) => {
    const payload = `event: shared-mind-update\ndata: ${JSON.stringify({
      projectId: event.projectId,
      seq: event.seq,
      eventType: event.eventType,
      entryId: event.entryId,
      timestamp: new Date().toISOString(),
    })}\n\n`;
    sseRegistry.broadcast(event.projectId, payload);
  };

  const identityService = new TrustedIdentityService({ db: teamDb });
  const sharedMindService = new SharedProjectMindService({
    db: teamDb,
    identityService,
    teamService,
    onProjectMindChanged: (event) => broadcastSharedMindUpdate(event),
  });
  const useCloudSql = !options.disableCloudSql && isCloudSqlConfigured();
  const cloudSqlSharedMindService = useCloudSql
    ? new CloudSqlSharedMindService({
        onProjectMindChanged: (event) => broadcastSharedMindUpdate(event),
      })
    : null;

  const workspaceSessions = new WorkspaceSessionManager();
  const allowLocalPreviewSession =
    options.allowLocalPreviewSession ??
    (() => process.env['GAMEDEV_REQUIRE_AUTH'] !== 'true');

  const requireApiAuth = createApiAuthMiddleware({
    verifyIdToken: options.verifyIdToken,
    identityService,
    workspaceSessions,
    allowLocalPreviewSession,
  });

  const resolveServerActor = (
    req: AuthenticatedRequest,
    scope: { teamId?: string; projectId?: string; claimedMemberId?: string | null },
  ) => {
    const member = resolveAuthoritativeActorMember({
      apiAuth: req.apiAuth,
      db: teamDb,
      identityService,
      teamId: scope.teamId,
      projectId: scope.projectId,
      claimedMemberId: scope.claimedMemberId,
      required: true,
    });
    if (!member) {
      throw new ApiSecurityError('ACTOR_NOT_FOUND', 'Unable to resolve authenticated team member.', 403);
    }
    return member;
  };

  const resolveOptionalServerActor = (
    req: AuthenticatedRequest,
    scope: { teamId?: string; projectId?: string; claimedMemberId?: string | null },
  ) =>
    resolveAuthoritativeActorMember({
      apiAuth: req.apiAuth,
      db: teamDb,
      identityService,
      teamId: scope.teamId,
      projectId: scope.projectId,
      claimedMemberId: scope.claimedMemberId,
      required: false,
    });

  const resolveServerActorId = (
    req: AuthenticatedRequest,
    scope: { teamId?: string; projectId?: string; claimedMemberId?: string | null },
  ): string => {
    const member = resolveOptionalServerActor(req, scope);
    if (member) return member.id;
    return req.firebaseUser?.email ?? req.oidcPrincipal?.account.id ?? 'local_owner';
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // --- Ephemeral Local Preview Session Bootstrap (Same-Origin + Local/Preview Only) ---
  app.post('/api/auth/workspace-session', (req, res) => {
    if (!allowLocalPreviewSession()) {
      res.status(403).json({
        error: 'Local preview workspace sessions are disabled. Sign in with an authenticated account.',
        code: 'LOCAL_PREVIEW_SESSION_DISABLED',
      });
      return;
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      res.status(403).json({
        error: 'Cross-site workspace session request rejected.',
        code: 'CROSS_SITE_FORBIDDEN',
      });
      return;
    }

    const isHostedPreview = Boolean(process.env['APP_URL']?.trim() || process.env['K_SERVICE']?.trim());
    if ((process.env.NODE_ENV === 'production' || !isHostedPreview) && !isLoopbackRequest(req)) {
      res.status(403).json({
        error: 'Local workspace sessions can only be issued to loopback clients.',
        code: 'LOCAL_PREVIEW_LOOPBACK_ONLY',
      });
      return;
    }

    const { sessionToken, session } = workspaceSessions.issueSession();
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      sessionToken,
      sessionId: session.sessionId,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    });
  });

  // --- Individual Team Accounts & Unified Shared Project Mind API ---
  app.get('/api/auth/status', (_req, res) => {
    if (cloudSqlSharedMindService) {
      res.json(cloudSqlSharedMindService.getAuthConfigurationStatus());
      return;
    }
    res.json(identityService.getAuthConfigurationStatus());
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!cloudSqlSharedMindService || !req.firebaseUser) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const profile = await cloudSqlSharedMindService.getSignedInAccountProfile(req.firebaseUser);
      res.json(profile);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/auth/logout', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (cloudSqlSharedMindService && req.firebaseUser) {
        await cloudSqlSharedMindService.revokeUserSessions(req.firebaseUser);
      }
      const token = extractSessionTokenFromCookieHeader(req.headers.cookie);
      if (token) {
        identityService.revokeSessionByToken(token, 'User signed out.');
      }
      const rawWsToken = req.headers[WORKSPACE_SESSION_HEADER];
      const wsToken = Array.isArray(rawWsToken) ? rawWsToken[0] : rawWsToken;
      if (wsToken) {
        workspaceSessions.revokeSession(wsToken);
      }
      res.setHeader('Set-Cookie', formatSessionSetCookieHeader('', { clear: true, secure: req.secure }));
      res.json({ ok: true });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/team/shared-mind/:projectId', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      if (cloudSqlSharedMindService) {
        const snapshot = await cloudSqlSharedMindService.getWorkspaceSnapshot(projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.json(snapshot);
        return;
      }
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const snapshot = sharedMindService.getWorkspaceSnapshot(projectId, {
        sessionToken,
      });
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindProposeSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.proposeOrPublishEntry({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            actorType: input.actorType ?? 'human',
          },
        });
        const workspace = await cloudSqlSharedMindService.getWorkspaceSnapshot(input.projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.status(201).json({ entry: result.entry, event: result.event, deduplicated: result.deduplicated, workspace });
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.proposeOrPublishEntry({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          actorType: input.actorType ?? 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: actor?.id ?? null,
      });
      res.status(201).json({ entry: result.entry, event: result.event, deduplicated: result.deduplicated, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries/verify', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindVerifySchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.verifyOrRejectEntry({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            actorType: 'human',
          },
        });
        const workspace = await cloudSqlSharedMindService.getWorkspaceSnapshot(input.projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.json({ entry: result.entry, event: result.event, workspace });
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.verifyOrRejectEntry({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: actor?.id ?? null,
      });
      res.json({ entry: result.entry, event: result.event, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries/update', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindUpdateSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.updateEntryWithVersionCheck({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            actorType: input.actorType ?? 'human',
          },
        });
        const workspace = await cloudSqlSharedMindService.getWorkspaceSnapshot(input.projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.json({ ...result, workspace });
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.updateEntryWithVersionCheck({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          actorType: input.actorType ?? 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: actor?.id ?? null,
      });
      res.json({ ...result, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/conflicts/resolve', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindResolveConflictSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.resolveConflict({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            actorType: 'human',
          },
        });
        const workspace = await cloudSqlSharedMindService.getWorkspaceSnapshot(input.projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.json({ ...result, workspace });
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.resolveConflict({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: actor?.id ?? null,
      });
      res.json({ ...result, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/sync/delta', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindSyncDeltaSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.getSyncDelta({
          projectId: input.projectId,
          sinceSeq: input.sinceSeq,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            clientId: input.clientId ?? null,
          },
        });
        res.json(result);
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.getSyncDelta({
        projectId: input.projectId,
        sinceSeq: input.sinceSeq,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          clientId: input.clientId ?? null,
        },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/sync/reconcile', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindReconcileOfflineSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.reconcileOfflineQueue({
          projectId: input.projectId,
          lastAckedSeq: input.lastAckedSeq,
          queuedOperations: input.queuedOperations,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
          },
        });
        res.json(result);
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.reconcileOfflineQueue({
        projectId: input.projectId,
        lastAckedSeq: input.lastAckedSeq,
        queuedOperations: input.queuedOperations,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
        },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/eod-sync', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindEodSyncSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.runEndOfDaySync({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
            actorType: 'human',
          },
        });
        const workspace = await cloudSqlSharedMindService.getWorkspaceSnapshot(input.projectId, {
          firebaseUser: req.firebaseUser ?? null,
        });
        res.status(201).json({ checkpoint: result.checkpoint, event: result.event, workspace });
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.runEndOfDaySync({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: actor?.id ?? null,
      });
      res.status(201).json({ checkpoint: result.checkpoint, event: result.event, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/retrieve', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SharedMindRetrieveContextSchema.parse(req.body);
      if (cloudSqlSharedMindService) {
        const result = await cloudSqlSharedMindService.retrieveRelevantContextForAgent({
          ...input,
          actor: {
            firebaseUser: req.firebaseUser ?? null,
          },
        });
        res.json(result);
        return;
      }
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.retrieveRelevantContextForAgent({
        ...input,
        actor: {
          sessionToken,
          memberId: actor?.id ?? null,
        },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/team/shared-mind/memberships/:projectId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!cloudSqlSharedMindService) {
        res.json([]);
        return;
      }
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const memberships = await cloudSqlSharedMindService.listProjectMemberships(projectId);
      res.json(memberships);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.patch('/api/team/shared-mind/memberships', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!cloudSqlSharedMindService || !req.firebaseUser) {
        res.status(400).json({ error: 'Membership management requires authenticated cloud workspace.' });
        return;
      }
      const body = req.body as { projectId?: string; targetAccountId?: string; role?: 'owner' | 'lead' | 'developer' | 'reviewer'; revoke?: boolean };
      if (!body.projectId || !body.targetAccountId) {
        res.status(400).json({ error: 'projectId and targetAccountId are required.' });
        return;
      }
      const result = await cloudSqlSharedMindService.updateOrRevokeMembership({
        projectId: String(body.projectId).trim(),
        targetAccountId: String(body.targetAccountId).trim(),
        role: body.role,
        revoke: Boolean(body.revoke),
        actor: { firebaseUser: req.firebaseUser, actorType: 'human' },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/team/shared-mind/private-agent/:projectId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!cloudSqlSharedMindService || !req.firebaseUser) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const result = await cloudSqlSharedMindService.getPersonalAgentPrivateContext(projectId, req.firebaseUser);
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/private-agent/:projectId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!cloudSqlSharedMindService || !req.firebaseUser) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const projectId = String(req.params.projectId || '').trim();
      const body = req.body as { prompt?: string; response?: string };
      if (!projectId || !body.prompt?.trim()) {
        res.status(400).json({ error: 'projectId and prompt are required.' });
        return;
      }
      const result = await cloudSqlSharedMindService.appendPersonalAgentPrivateTurn({
        projectId,
        firebaseUser: req.firebaseUser,
        prompt: body.prompt.trim(),
        response: (body.response ?? '').trim(),
      });
      res.status(201).json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/download-windows-package', sendWindowsZip);
  app.get(`/downloads/${PACKAGE_FILENAME}`, sendWindowsZip);

  // --- Multi-Agent Team Collaboration Hub API ---
  app.get('/api/team/stream', (req, res) => {
    const projectId = typeof req.query.projectId === 'string' && req.query.projectId.trim()
      ? req.query.projectId.trim()
      : null;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const registration = sseRegistry.tryRegister(res, projectId, clientIp);
    if (!registration.ok) {
      res.status(registration.status).json({ error: registration.error, code: registration.code });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, projectId })}\n\n`);

    const cleanup = () => {
      sseRegistry.unregister(res);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  // Strictly read-only: never creates or mutates workspace state on GET
  app.get('/api/team/workspace/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const snapshot = teamService.getWorkspace(projectId);
      if (!snapshot) {
        res.status(404).json({
          error: 'Team workspace has not been initialized for this project.',
          code: 'TEAM_WORKSPACE_NOT_INITIALIZED',
        });
        return;
      }
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Explicit authenticated POST endpoint to initialize a project's team workspace
  app.post('/api/team/workspace/:projectId/init', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const body = (req.body ?? {}) as {
        projectName?: unknown;
        engineType?: unknown;
        defaultBranch?: unknown;
      };
      const projectName = typeof body.projectName === 'string' ? body.projectName.trim().slice(0, 120) : undefined;
      const engineType = typeof body.engineType === 'string' ? body.engineType.trim().slice(0, 40) : undefined;
      const defaultBranch = typeof body.defaultBranch === 'string' ? body.defaultBranch.trim().slice(0, 120) : undefined;
      const snapshot = teamService.getOrInitWorkspace(projectId, {
        projectName: projectName || undefined,
        engineType: engineType || undefined,
        defaultBranch: defaultBranch || undefined,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/teams', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateTeamSchema.parse(req.body);
      const snapshot = teamService.createTeam(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.patch('/api/team/hosting', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = UpdateTeamHostingSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = await teamService.updateTeamHosting({
        ...input,
        actorMemberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/members', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = AddTeamMemberSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.addMember({
        ...input,
        actorMemberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.patch('/api/team/members', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = UpdateTeamMemberSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.updateMember({
        ...input,
        actorMemberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/team/members', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = RemoveTeamMemberSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.removeMember(input.teamId, input.memberId, actor.id);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/claims', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = SetFileClaimSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.memberId,
      });
      const snapshot = teamService.setFileClaim({
        ...input,
        memberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/knowledge', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateKnowledgeSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.createSharedKnowledge({
        ...input,
        actorMemberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/knowledge/pin', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = KnowledgeActionSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.togglePinKnowledge(input.teamId, input.entryId, actor.id);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/team/knowledge', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = KnowledgeActionSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.actorMemberId,
      });
      const snapshot = teamService.deleteSharedKnowledge(input.teamId, input.entryId, actor.id);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/sync', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = RunTeamSyncSchema.parse(req.body);
      const actor = resolveServerActor(req, {
        teamId: input.teamId,
        claimedMemberId: input.memberId,
      });
      const snapshot = await teamService.runSync({
        ...input,
        memberId: actor.id,
      });
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Deterministic Agent Execution Framework Hub API ---
  app.get('/api/execution/workspace/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      res.json(executionController.getExecutionWorkspace(projectId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/mode', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = SetExecutionModeSchema.parse(req.body);
      resolveOptionalServerActor(req, { projectId: input.projectId });
      const workspace = executionController.setProjectExecutionMode(input.projectId, input.mode);
      broadcastTeamUpdate(input.projectId, 'execution');
      res.json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateExecutionTaskSchema.parse(req.body);
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.memberId,
      });
      const detail = await executionController.createAndPlanTask({
        ...input,
        memberId: actor?.id ?? input.memberId,
        userId: actor?.id ?? input.userId,
      });
      broadcastTeamUpdate(input.projectId, 'execution');
      res.status(201).json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/approve', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveExecutionPlanSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const detail = executionController.approveOrRejectPlan({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/execute', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = ExecuteExecutionTaskSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const detail = await executionController.executeApprovedTask({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/revalidate', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = RevalidateExecutionTaskSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const detail = await executionController.revalidateBlockedTask({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/rollback', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = RollbackExecutionTaskSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = executionController.rollbackExecutionTask({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(result.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/replay', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = ReplayExecutionTaskSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.sourceTaskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = await executionController.replayExecutionTask({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(result.replayedTask.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/cancel', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CancelExecutionTaskSchema.parse(req.body);
      const existingTask = teamDb.getExecutionTask(input.taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const detail = executionController.cancelTask({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Hybrid Execution Providers & Managed Worktrees API ---
  app.get('/api/execution/providers', async (_req, res) => {
    try {
      const reports = await executionController.listExecutionProviders();
      res.json(reports);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/provider', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = SetDefaultExecutionProviderSchema.parse(req.body);
      resolveOptionalServerActor(req, { projectId: input.projectId });
      const workspace = await executionController.setDefaultExecutionProvider(input.projectId, input.providerId);
      broadcastTeamUpdate(input.projectId, 'execution');
      res.json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/execution/worktrees/:projectId', async (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const data = await executionController.listManagedWorktrees(projectId);
      res.json(data);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/worktrees', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateWorktreeSchema.parse(req.body);
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        teamId: input.teamId,
        claimedMemberId: input.userId,
      });
      const record = await executionController.createManagedWorktree({
        ...input,
        userId: actor?.id ?? input.userId,
      });
      broadcastTeamUpdate(input.projectId, 'execution');
      res.status(201).json(record);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/execution/worktrees', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = RemoveWorktreeSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = await executionController.removeManagedWorktree({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Orca CLI Diagnostics, Safe Provider Switching & External Change Detection (Global Phase 2) ---
  app.get('/api/execution/orca/diagnostics', async (_req, res) => {
    try {
      const report = await executionController.getOrcaDiagnostics();
      res.json(report);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/orca/test', requireApiAuth, async (_req: AuthenticatedRequest, res) => {
    try {
      const report = await executionController.testOrcaConnection();
      res.json(report);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/orca/open', requireApiAuth, async (_req: AuthenticatedRequest, res) => {
    try {
      const result = await executionController.openOrcaApp();
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/:taskId/switch-provider', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      const input = SwitchTaskProviderSchema.parse({ ...req.body, taskId });
      const existingTask = teamDb.getExecutionTask(taskId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: existingTask?.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = await executionController.switchTaskProvider({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(result.taskDetail.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/:taskId/external-changes', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      const input = DetectExternalChangesSchema.parse({ ...req.body, taskId });
      const existingTask = teamDb.getExecutionTask(taskId);
      resolveOptionalServerActor(req, {
        projectId: existingTask?.projectId,
      });
      const result = await executionController.detectExternalChanges(input.taskId, input.virtualFiles);
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Project Art Direction System & Basic Recipe System API (Global Phase 3) ---
  app.get('/api/art-direction/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      res.json(artDirectionService.getWorkspace(projectId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/bible/draft', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = SaveArtBibleDraftSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.saveArtBibleDraft({
        ...(input as unknown as Parameters<typeof artDirectionService.saveArtBibleDraft>[0]),
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/bible/approve', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveArtBibleVersionSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = artDirectionService.approveArtBibleVersion({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/references', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateReferenceAssetSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.createReferenceAsset({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/references/approve', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveReferenceAssetSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.approveReferenceAsset({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/characters', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = UpsertCharacterProfileSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.upsertCharacterProfile({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/profiles', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = UpsertArtDirectionProfileSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.upsertArtDirectionProfile({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/recipes', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = SaveAssetRecipeSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const workspace = artDirectionService.saveAssetRecipe({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/contracts/compile', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CompileAssetContractSchema.parse(req.body);
      const actor = resolveOptionalServerActor(req, {
        projectId: input.projectId,
        claimedMemberId: input.userId,
      });
      const result = artDirectionService.compileAssetContract({
        ...input,
        userId: actor?.id ?? input.userId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/contracts/approve', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveAssetContractSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = artDirectionService.approveAssetContract({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Animation Art Studio, Local Processing & Replay, Visual Consistency Validator, Lineage & Unity 2D Import (Global Phase 4) ---
  const ensureServerProjectRecord = (projectId: string) => {
    if (teamDb.getProject(projectId)) return;
    const safeDirName = projectId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'preview_project';
    const previewRoot = path.resolve(
      options.virtualUnityBaseDir ?? path.join(ROOT_DIR, '.data', 'virtual-unity-projects'),
      safeDirName,
    );
    fs.mkdirSync(path.join(previewRoot, 'Assets', 'Art', 'Animations'), { recursive: true });
    const now = new Date().toISOString();
    teamDb.upsertProject({
      id: projectId,
      name:
        projectId === 'proj_unity_chronostride'
          ? 'ChronoStride (Unity 6 Preview)'
          : projectId === 'proj_unreal_valkyrie'
            ? 'Valkyrie Protocol (Unreal 5.4 Preview)'
            : `Project ${safeDirName}`,
      rootPath: previewRoot,
      engineType: 'unity',
      engineVersion: '6000.0',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });
  };

  app.get('/api/animation/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      res.json(animationStudioService.getWorkspace(projectId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/animation/:projectId/lineage/:assetVersionId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      const assetVersionId = String(req.params.assetVersionId || '').trim();
      if (!projectId || !assetVersionId) {
        res.status(400).json({ error: 'projectId and assetVersionId are required.' });
        return;
      }
      res.json(animationStudioService.getAssetLineageManifest(projectId, assetVersionId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/projects', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateAnimationProjectSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      teamService.getOrInitWorkspace(input.projectId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const animationProject = animationStudioService.createAnimationProject({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ animationProject, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/tasks', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateAnimationTaskSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.createAnimationTaskAndJob({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/jobs/approve', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveAnimationJobSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = await animationStudioService.approveAndExecuteJob({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/jobs/cancel', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = CancelAnimationJobSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const job = await animationStudioService.cancelJob({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ job, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/replay', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ReplayAnimationProcessingSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.replayProcessing({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/frame-revision', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CreateFrameRevisionSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.createFrameRevision({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/skeletal/revisions', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = EditSkeletalClipRevisionSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.createSkeletalClipRevision({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/character3d/revisions', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = EditCharacter3DClipRevisionSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.createCharacter3DClipRevision({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/character3d/retarget', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = RetargetCharacter3DClipSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = animationStudioService.retargetCharacter3DClip({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/validate', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = RunVisualConsistencySchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const validationRun = animationStudioService.runVisualConsistencyValidation({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ validationRun, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/review', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ReviewAnimationVersionSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const version = animationStudioService.reviewAnimationVersion({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ version, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/plan', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = PlanUnityImportSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const importRecord = animationStudioService.planUnityImport({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ importRecord, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/approve', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = ApproveUnityImportSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const importRecord = await animationStudioService.approveAndExecuteUnityImport({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ importRecord, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/rollback', requireApiAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const input = RollbackUnityImportSchema.parse(req.body);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const result = await animationStudioService.rollbackUnityImport({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/budget', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = UpdateAnimationBudgetSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      teamService.getOrInitWorkspace(input.projectId);
      const actorMemberId = resolveServerActorId(req, {
        projectId: input.projectId,
        claimedMemberId: input.actorMemberId,
      });
      const budget = animationStudioService.updateCostBudget({
        ...input,
        actorMemberId,
      });
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ budget, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Token Efficiency Optimization, Context Engineering & Permanent Benchmark Routes ---

  app.get('/api/tokens/workspace/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      ensureServerProjectRecord(projectId);
      res.json(tokenEfficiencyService.getWorkspaceSnapshot(projectId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/benchmark/run', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = RunTokenBenchmarkSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      const result = tokenEfficiencyService.runBenchmark(input);
      broadcastTeamUpdate(input.projectId, 'token-benchmark');
      res.status(201).json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/benchmark/compare', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = CompareTokenBenchmarkSchema.parse(req.body);
      res.json(tokenEfficiencyService.compareBenchmarkRuns(input.baselineRunId, input.optimizedRunId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/context/preview', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = PreviewContextEngineeringSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      const project = teamDb.getProject(input.projectId) ?? {
        id: input.projectId,
        name: input.projectId,
        rootPath: ROOT_DIR,
        engineType: 'unity' as const,
        engineVersion: '6000.0',
        gitInitialized: false,
        gitBranch: 'main',
        lastAccessedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      const teamSnapshot = teamService.getOrInitWorkspace(input.projectId);
      const sampleScript = [
        'using UnityEngine;',
        'namespace Chronostride.Gameplay {',
        '  public class PlayerController : MonoBehaviour {',
        '    [SerializeField] private float dashSpeed = 14.5f;',
        '    [SerializeField] private float cooldownSeconds = 1.25f;',
        ...Array.from({ length: 40 }, (_, i) => `    // Legacy note ${i}: dash velocity tuning for fixed-step loop`),
        '    // CONSTRAINT: Always validate stamina before triggering OnDash.',
        '    public bool TryDash(Vector3 dir) { return cooldownSeconds > 0f; }',
        '  }',
        '}',
      ].join('\n');
      const explicitFiles = (input.referencedFiles?.length ? input.referencedFiles : ['Assets/Scripts/Gameplay/PlayerController.cs']).map(
        (relativePath) => ({ relativePath, content: sampleScript }),
      );
      const result = tokenEfficiencyService.previewContextEngineering({
        request: input,
        project,
        explicitFiles,
        candidateFiles: [
          { relativePath: 'Assets/Scripts/Gameplay/StaminaSystem.cs', content: sampleScript.replace(/PlayerController/g, 'StaminaSystem') },
          { relativePath: 'Assets/Scripts/Gameplay/CombatEventBus.cs', content: sampleScript.replace(/PlayerController/g, 'CombatEventBus') },
        ],
        sharedKnowledge: teamSnapshot.knowledge,
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/budget', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = UpdateTokenBudgetPolicySchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      const policy = tokenEfficiencyService.updateBudgetPolicy(input);
      broadcastTeamUpdate(input.projectId, 'token-benchmark');
      res.json({ policy, workspace: tokenEfficiencyService.getWorkspaceSnapshot(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/export', requireApiAuth, (req: AuthenticatedRequest, res) => {
    try {
      const input = ExportTokenBenchmarkReportSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      res.json(tokenEfficiencyService.exportReport(input.projectId, input.format));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Explicit 404 JSON handler for any unmatched /api/* routes (prevents Vite SPA fallback returning 200 HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (!options.skipStaticAndVite) {
    const distDir = path.join(ROOT_DIR, 'dist');
    const hasBuiltDist = fs.existsSync(path.join(distDir, 'index.html'));
    const useStaticDist = process.env.NODE_ENV === 'production' || (hasBuiltDist && isCloudRunProductionEnv());

    if (!useStaticDist) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { host: '127.0.0.1' },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) return next();
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return {
    app,
    teamDb,
    teamService,
    executionController,
    identityService,
    sharedMindService,
    workspaceSessions,
    sseRegistry,
    close: () => {
      sseRegistry.closeAll();
      try {
        teamDb.close();
      } catch {
        // Ignore close errors during shutdown
      }
    },
  };
}

async function startServer() {
  const { app, close } = await createWorkspaceApp();
  const port = Number(process.env.PORT) || PORT;
  const bindHost = resolveServerBindHost(process.env);
  const server = app.listen(port, bindHost, () => {
    console.log(`GameDev AI Workspace server listening on http://${bindHost}:${port}`);
  });

  let retriedFallbackHost = false;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (!retriedFallbackHost && err.code === 'EADDRNOTAVAIL' && bindHost !== '0.0.0.0') {
      retriedFallbackHost = true;
      console.warn(
        `[server] Address ${bindHost}:${port} not available (EADDRNOTAVAIL); retrying on 0.0.0.0:${port}`,
      );
      server.listen(port, '0.0.0.0');
      return;
    }
    console.error('HTTP server listen error:', err);
    process.exit(1);
  });

  const shutdown = () => {
    close();
    server.close(() => {
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntrypoint) {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}

