import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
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
  requireAuth,
  verifyOptionalAuth,
  verifySameOrigin,
  type AuthenticatedRequest,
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

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', verifySameOrigin);

  // Persistent SQLite Team, Deterministic Execution, Art Direction, Animation Studio & Token Benchmark Hub (Migrations 001–011)
  const teamDbPath = path.join(ROOT_DIR, '.data', 'gamedev-team-hub.sqlite');
  const migrationsDir = path.join(ROOT_DIR, 'backend', 'database', 'migrations');
  const teamDb = new WorkspaceDatabase(teamDbPath, migrationsDir);
  const recoveryService = new RecoveryService(teamDb);
  const tokenEfficiencyService = new TokenEfficiencyService({
    db: teamDb,
    appVersion: '1.2.0',
    workspaceRootDir: ROOT_DIR,
  });
  const teamService = new TeamCollaborationService(teamDb);
  const artDirectionService = new ArtDirectionService({ db: teamDb, teamService });
  const animationStudioService = new AnimationStudioService({
    db: teamDb,
    storageBaseDir: path.join(ROOT_DIR, '.data', 'animation-artifacts'),
    virtualUnityBaseDir: path.join(ROOT_DIR, '.data', 'virtual-unity-projects'),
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

  const sseClients = new Map<express.Response, { projectId: string | null }>();
  const broadcastTeamUpdate = (projectId: string, teamId: string) => {
    const payload = `event: team-update\ndata: ${JSON.stringify({ projectId, teamId, timestamp: new Date().toISOString() })}\n\n`;
    for (const [client, meta] of sseClients.entries()) {
      if (meta.projectId && meta.projectId !== projectId) continue;
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };
  const broadcastSharedMindUpdate = (event: { projectId: string; seq: number; eventType: string; entryId: string | null }) => {
    const payload = `event: shared-mind-update\ndata: ${JSON.stringify({
      projectId: event.projectId,
      seq: event.seq,
      eventType: event.eventType,
      entryId: event.entryId,
      timestamp: new Date().toISOString(),
    })}\n\n`;
    for (const [client, meta] of sseClients.entries()) {
      if (meta.projectId && meta.projectId !== event.projectId) continue;
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const identityService = new TrustedIdentityService({ db: teamDb });
  const sharedMindService = new SharedProjectMindService({
    db: teamDb,
    identityService,
    teamService,
    onProjectMindChanged: (event) => broadcastSharedMindUpdate(event),
  });
  const useCloudSql = isCloudSqlConfigured();
  const cloudSqlSharedMindService = useCloudSql
    ? new CloudSqlSharedMindService({
        onProjectMindChanged: (event) => broadcastSharedMindUpdate(event),
      })
    : null;

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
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
        memberId: typeof req.query.memberId === 'string' ? req.query.memberId : undefined,
      });
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.proposeOrPublishEntry({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          actorType: input.actorType ?? 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: input.actorMemberId ?? null,
      });
      res.status(201).json({ entry: result.entry, event: result.event, deduplicated: result.deduplicated, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries/verify', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.verifyOrRejectEntry({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: input.actorMemberId ?? null,
      });
      res.json({ entry: result.entry, event: result.event, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/entries/update', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.updateEntryWithVersionCheck({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          actorType: input.actorType ?? 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: input.actorMemberId ?? null,
      });
      res.json({ ...result, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/conflicts/resolve', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.resolveConflict({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: input.actorMemberId ?? null,
      });
      res.json({ ...result, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/sync/delta', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.getSyncDelta({
        projectId: input.projectId,
        sinceSeq: input.sinceSeq,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          clientId: input.clientId ?? null,
        },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/sync/reconcile', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.reconcileOfflineQueue({
        projectId: input.projectId,
        lastAckedSeq: input.lastAckedSeq,
        queuedOperations: input.queuedOperations,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
        },
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/eod-sync', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.runEndOfDaySync({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
          actorType: 'human',
        },
      });
      const workspace = sharedMindService.getWorkspaceSnapshot(input.projectId, {
        sessionToken,
        memberId: input.actorMemberId ?? null,
      });
      res.status(201).json({ checkpoint: result.checkpoint, event: result.event, workspace });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/shared-mind/retrieve', verifyOptionalAuth, async (req: AuthenticatedRequest, res) => {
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
      const sessionToken = extractSessionTokenFromCookieHeader(req.headers.cookie);
      const result = sharedMindService.retrieveRelevantContextForAgent({
        ...input,
        actor: {
          sessionToken,
          memberId: input.actorMemberId ?? null,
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
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, projectId })}\n\n`);
    sseClients.set(res, { projectId });
    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  app.get('/api/team/workspace/:projectId', (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const projectName = typeof req.query.projectName === 'string' ? req.query.projectName.trim().slice(0, 120) : undefined;
      const engineType = typeof req.query.engineType === 'string' ? req.query.engineType.trim().slice(0, 40) : undefined;
      const defaultBranch = typeof req.query.defaultBranch === 'string' ? req.query.defaultBranch.trim().slice(0, 120) : undefined;
      const snapshot = teamService.getOrInitWorkspace(projectId, {
        projectName: projectName || undefined,
        engineType: engineType || undefined,
        defaultBranch: defaultBranch || undefined,
      });
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/teams', (req, res) => {
    try {
      const input = CreateTeamSchema.parse(req.body);
      const snapshot = teamService.createTeam(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.patch('/api/team/hosting', async (req, res) => {
    try {
      const input = UpdateTeamHostingSchema.parse(req.body);
      const snapshot = await teamService.updateTeamHosting(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/members', (req, res) => {
    try {
      const input = AddTeamMemberSchema.parse(req.body);
      const snapshot = teamService.addMember(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.patch('/api/team/members', (req, res) => {
    try {
      const input = UpdateTeamMemberSchema.parse(req.body);
      const snapshot = teamService.updateMember(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/team/members', (req, res) => {
    try {
      const input = RemoveTeamMemberSchema.parse(req.body);
      const snapshot = teamService.removeMember(input.teamId, input.memberId, input.actorMemberId);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/claims', (req, res) => {
    try {
      const input = SetFileClaimSchema.parse(req.body);
      const snapshot = teamService.setFileClaim(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/knowledge', (req, res) => {
    try {
      const input = CreateKnowledgeSchema.parse(req.body);
      const snapshot = teamService.createSharedKnowledge(input);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.status(201).json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/knowledge/pin', (req, res) => {
    try {
      const input = KnowledgeActionSchema.parse(req.body);
      const snapshot = teamService.togglePinKnowledge(input.teamId, input.entryId, input.actorMemberId);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/team/knowledge', (req, res) => {
    try {
      const input = KnowledgeActionSchema.parse(req.body);
      const snapshot = teamService.deleteSharedKnowledge(input.teamId, input.entryId, input.actorMemberId);
      broadcastTeamUpdate(snapshot.team.projectId, snapshot.team.id);
      res.json(snapshot);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/team/sync', async (req, res) => {
    try {
      const input = RunTeamSyncSchema.parse(req.body);
      const snapshot = await teamService.runSync(input);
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

  app.post('/api/execution/mode', (req, res) => {
    try {
      const input = SetExecutionModeSchema.parse(req.body);
      const workspace = executionController.setProjectExecutionMode(input.projectId, input.mode);
      broadcastTeamUpdate(input.projectId, 'execution');
      res.json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks', async (req, res) => {
    try {
      const input = CreateExecutionTaskSchema.parse(req.body);
      const detail = await executionController.createAndPlanTask(input);
      broadcastTeamUpdate(input.projectId, 'execution');
      res.status(201).json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/approve', (req, res) => {
    try {
      const input = ApproveExecutionPlanSchema.parse(req.body);
      const detail = executionController.approveOrRejectPlan(input);
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/execute', async (req, res) => {
    try {
      const input = ExecuteExecutionTaskSchema.parse(req.body);
      const detail = await executionController.executeApprovedTask(input);
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/revalidate', async (req, res) => {
    try {
      const input = RevalidateExecutionTaskSchema.parse(req.body);
      const detail = await executionController.revalidateBlockedTask(input);
      broadcastTeamUpdate(detail.task.projectId, 'execution');
      res.json(detail);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/rollback', (req, res) => {
    try {
      const input = RollbackExecutionTaskSchema.parse(req.body);
      const result = executionController.rollbackExecutionTask(input);
      broadcastTeamUpdate(result.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/replay', async (req, res) => {
    try {
      const input = ReplayExecutionTaskSchema.parse(req.body);
      const result = await executionController.replayExecutionTask(input);
      broadcastTeamUpdate(result.replayedTask.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/cancel', (req, res) => {
    try {
      const input = CancelExecutionTaskSchema.parse(req.body);
      const detail = executionController.cancelTask(input);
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

  app.post('/api/execution/provider', async (req, res) => {
    try {
      const input = SetDefaultExecutionProviderSchema.parse(req.body);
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

  app.post('/api/execution/worktrees', async (req, res) => {
    try {
      const input = CreateWorktreeSchema.parse(req.body);
      const record = await executionController.createManagedWorktree(input);
      broadcastTeamUpdate(input.projectId, 'execution');
      res.status(201).json(record);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/execution/worktrees', async (req, res) => {
    try {
      const input = RemoveWorktreeSchema.parse(req.body);
      const result = await executionController.removeManagedWorktree(input);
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

  app.post('/api/execution/orca/test', async (_req, res) => {
    try {
      const report = await executionController.testOrcaConnection();
      res.json(report);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/orca/open', async (_req, res) => {
    try {
      const result = await executionController.openOrcaApp();
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/:taskId/switch-provider', async (req, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      const input = SwitchTaskProviderSchema.parse({ ...req.body, taskId });
      const result = await executionController.switchTaskProvider(input);
      broadcastTeamUpdate(result.taskDetail.task.projectId, 'execution');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/execution/tasks/:taskId/external-changes', async (req, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      const input = DetectExternalChangesSchema.parse({ ...req.body, taskId });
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

  app.post('/api/art-direction/bible/draft', (req, res) => {
    try {
      const input = SaveArtBibleDraftSchema.parse(req.body);
      const workspace = artDirectionService.saveArtBibleDraft(input as unknown as Parameters<typeof artDirectionService.saveArtBibleDraft>[0]);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/bible/approve', (req, res) => {
    try {
      const input = ApproveArtBibleVersionSchema.parse(req.body);
      const result = artDirectionService.approveArtBibleVersion(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/references', (req, res) => {
    try {
      const input = CreateReferenceAssetSchema.parse(req.body);
      const workspace = artDirectionService.createReferenceAsset(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/references/approve', (req, res) => {
    try {
      const input = ApproveReferenceAssetSchema.parse(req.body);
      const workspace = artDirectionService.approveReferenceAsset(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/characters', (req, res) => {
    try {
      const input = UpsertCharacterProfileSchema.parse(req.body);
      const workspace = artDirectionService.upsertCharacterProfile(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/profiles', (req, res) => {
    try {
      const input = UpsertArtDirectionProfileSchema.parse(req.body);
      const workspace = artDirectionService.upsertArtDirectionProfile(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/recipes', (req, res) => {
    try {
      const input = SaveAssetRecipeSchema.parse(req.body);
      const workspace = artDirectionService.saveAssetRecipe(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(workspace);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/contracts/compile', (req, res) => {
    try {
      const input = CompileAssetContractSchema.parse(req.body);
      const result = artDirectionService.compileAssetContract(input);
      broadcastTeamUpdate(input.projectId, 'art-direction');
      res.status(201).json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/art-direction/contracts/approve', (req, res) => {
    try {
      const input = ApproveAssetContractSchema.parse(req.body);
      const result = artDirectionService.approveAssetContract(input);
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
    const previewRoot = path.resolve(ROOT_DIR, '.data', 'virtual-unity-projects', safeDirName);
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
      ensureServerProjectRecord(projectId);
      teamService.getOrInitWorkspace(projectId);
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

  app.post('/api/animation/projects', (req, res) => {
    try {
      const input = CreateAnimationProjectSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      teamService.getOrInitWorkspace(input.projectId);
      const animationProject = animationStudioService.createAnimationProject(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ animationProject, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/tasks', (req, res) => {
    try {
      const input = CreateAnimationTaskSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      const result = animationStudioService.createAnimationTaskAndJob(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/jobs/approve', async (req, res) => {
    try {
      const input = ApproveAnimationJobSchema.parse(req.body);
      const result = await animationStudioService.approveAndExecuteJob(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/jobs/cancel', async (req, res) => {
    try {
      const input = CancelAnimationJobSchema.parse(req.body);
      const job = await animationStudioService.cancelJob(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ job, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/replay', (req, res) => {
    try {
      const input = ReplayAnimationProcessingSchema.parse(req.body);
      const result = animationStudioService.replayProcessing(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/frame-revision', (req, res) => {
    try {
      const input = CreateFrameRevisionSchema.parse(req.body);
      const result = animationStudioService.createFrameRevision(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/skeletal/revisions', (req, res) => {
    try {
      const input = EditSkeletalClipRevisionSchema.parse(req.body);
      const result = animationStudioService.createSkeletalClipRevision(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/character3d/revisions', (req, res) => {
    try {
      const input = EditCharacter3DClipRevisionSchema.parse(req.body);
      const result = animationStudioService.createCharacter3DClipRevision(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/character3d/retarget', (req, res) => {
    try {
      const input = RetargetCharacter3DClipSchema.parse(req.body);
      const result = animationStudioService.retargetCharacter3DClip(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/validate', (req, res) => {
    try {
      const input = RunVisualConsistencySchema.parse(req.body);
      const validationRun = animationStudioService.runVisualConsistencyValidation(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ validationRun, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/versions/review', (req, res) => {
    try {
      const input = ReviewAnimationVersionSchema.parse(req.body);
      const version = animationStudioService.reviewAnimationVersion(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ version, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/plan', (req, res) => {
    try {
      const input = PlanUnityImportSchema.parse(req.body);
      const importRecord = animationStudioService.planUnityImport(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.status(201).json({ importRecord, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/approve', async (req, res) => {
    try {
      const input = ApproveUnityImportSchema.parse(req.body);
      const importRecord = await animationStudioService.approveAndExecuteUnityImport(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ importRecord, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/unity/rollback', async (req, res) => {
    try {
      const input = RollbackUnityImportSchema.parse(req.body);
      const result = await animationStudioService.rollbackUnityImport(input);
      broadcastTeamUpdate(input.projectId, 'animation-studio');
      res.json({ ...result, workspace: animationStudioService.getWorkspace(input.projectId) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/animation/budget', (req, res) => {
    try {
      const input = UpdateAnimationBudgetSchema.parse(req.body);
      ensureServerProjectRecord(input.projectId);
      teamService.getOrInitWorkspace(input.projectId);
      const budget = animationStudioService.updateCostBudget(input);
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

  app.post('/api/tokens/benchmark/run', (req, res) => {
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

  app.post('/api/tokens/benchmark/compare', (req, res) => {
    try {
      const input = CompareTokenBenchmarkSchema.parse(req.body);
      res.json(tokenEfficiencyService.compareBenchmarkRuns(input.baselineRunId, input.optimizedRunId));
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/tokens/context/preview', (req, res) => {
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

  app.post('/api/tokens/budget', (req, res) => {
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

  app.post('/api/tokens/export', (req, res) => {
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

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`GameDev AI Workspace server listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    for (const client of sseClients.keys()) {
      try {
        client.end();
      } catch {
        // Ignore already-closed client
      }
    }
    sseClients.clear();
    server.close(() => {
      try {
        teamDb.close();
      } catch {
        // Ignore close errors during shutdown
      }
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
