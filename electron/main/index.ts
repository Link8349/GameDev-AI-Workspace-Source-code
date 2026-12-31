import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { LocalGeminiCliAdapter, normalizeGeminiCliModel } from '../../backend/agent/geminiAdapter';
import { TrustedIdentityService } from '../../backend/auth/identityService';
import { WorkspaceDatabase } from '../../backend/database/sqliteDatabase';
import { ProjectFileService } from '../../backend/filesystem/fileService';
import { GitService } from '../../backend/git/gitService';
import { RecoveryService } from '../../backend/history/recoveryService';
import { PermissionManager } from '../../backend/permissions/permissionManager';
import { ProjectService } from '../../backend/projects/projectService';
import {
  DeterministicExecutionController,
  DiskExecutionFileAccessor,
} from '../../backend/execution/executionController';
import { NativeGeminiExecutionProvider } from '../../backend/execution/nativeGeminiProvider';
import { OrcaGeminiExecutionProvider } from '../../backend/execution/orcaCliProvider';
import { ExecutionProviderRegistry } from '../../backend/execution/providerInterface';
import { ArtDirectionService } from '../../backend/art/artDirectionService';
import { AnimationStudioService } from '../../backend/animation/animationStudioService';
import { SharedProjectMindService } from '../../backend/team/sharedProjectMindService';
import { TeamCollaborationService } from '../../backend/team/teamService';
import { TokenEfficiencyService } from '../../backend/tokens/tokenEfficiencyService';
import { UnityBuildTestService } from '../../backend/unity/unityBuildTestService';
import { UnityCliAdapter } from '../../backend/unity/unityCliAdapter';
import { UnityEnvironmentService } from '../../backend/unity/unityEnvironmentService';
import { registerWorkspaceIpcHandlers } from './ipcHandlers';
import {
  attachWindowNavigationGuards,
  resolveDefaultRendererIndexPath,
} from './ipcSecurity';
import { DesktopUpdateService } from './updateService';
import {
  bootstrapElectronStorageAndLock,
  createSafeShutdownController,
} from './storageBootstrap';
import { runPortableLegacyMigrationGate } from './legacyMigrationPrompt';

let mainWindow: BrowserWindow | null = null;
let database: WorkspaceDatabase | null = null;
let geminiAdapter: LocalGeminiCliAdapter | null = null;
let unityCliAdapter: UnityCliAdapter | null = null;
let updateService: DesktopUpdateService | null = null;

// W-04B Early Initialization: resolve distribution, validate data root, set userData & sessionData,
// and acquire data-root-scoped single-instance lock BEFORE app.whenReady().
const storageBootstrap = bootstrapElectronStorageAndLock({ app, dialog });

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0e1116',
    title: 'GameDev AI Workspace',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL?.trim() || null;
  const rendererIndexPath = resolveDefaultRendererIndexPath();

  attachWindowNavigationGuards(win.webContents, {
    allowedDevUrl: devUrl,
    allowedRendererFilePath: rendererIndexPath,
    openExternalUrl: async (url) => {
      await shell.openExternal(url);
    },
  });

  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(rendererIndexPath);
  }

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

if (storageBootstrap.ok) {
  const resolvedPaths = storageBootstrap.paths;
  const shutdownController = createSafeShutdownController({
    getDatabase: () => database,
    getGeminiAdapter: () => geminiAdapter,
    onStopConsumers: () => {
      unityCliAdapter?.cancelAllJobs();
      updateService?.dispose();
    },
  });

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.on('before-quit', (event) => {
    if (shutdownController.isCompleted()) {
      return;
    }
    event.preventDefault();
    void shutdownController.shutdown('before-quit').finally(() => {
      app.quit();
    });
  });

  app.whenReady().then(() => {
    if (shutdownController.isShuttingDown() || shutdownController.isCompleted()) {
      return;
    }

    // W-04C: Explicit, non-destructive legacy AppData migration / incomplete-staging recovery
    // for Portable mode ONLY, strictly before opening SQLite.
    if (resolvedPaths.mode === 'portable') {
      const migrationGate = runPortableLegacyMigrationGate({
        targetDataRoot: resolvedPaths.dataRoot,
        appDataDir: app.getPath('appData'),
        platform: process.platform,
        dialog,
      });
      if (!migrationGate.proceed) {
        app.exit(migrationGate.outcome === 'user_cancelled' ? 0 : 1);
        return;
      }
    }

    const migrationsDir = path.resolve(__dirname, '../migrations');

    database = new WorkspaceDatabase(resolvedPaths.databasePath, migrationsDir);
    const gitService = new GitService();
    const projectService = new ProjectService(database, gitService);
    const fileService = new ProjectFileService();
    const permissionManager = new PermissionManager(database);
    const recoveryService = new RecoveryService(database);
    geminiAdapter = new LocalGeminiCliAdapter();
    const savedModel = database.getSetting('active_gemini_model');
    const normalizedModel = normalizeGeminiCliModel(savedModel);
    geminiAdapter.setActiveModel(normalizedModel);
    if (savedModel !== normalizedModel) {
      database.setSetting('active_gemini_model', normalizedModel);
    }
    const teamService = new TeamCollaborationService(database, gitService);
    const providerRegistry = new ExecutionProviderRegistry();
    providerRegistry.register(new NativeGeminiExecutionProvider(geminiAdapter));
    providerRegistry.register(new OrcaGeminiExecutionProvider({ db: database }));
    const executionController = new DeterministicExecutionController({
      db: database,
      teamService,
      gitService,
      recoveryService,
      providerRegistry,
      resolver: {
        resolveAccessor: (projectId: string) => {
          const project = projectService.getProject(projectId);
          return new DiskExecutionFileAccessor(project.rootPath);
        },
        resolveProjectMeta: (projectId: string) => {
          const project = projectService.getProject(projectId);
          return {
            engineType: project.engineType,
            engineVersion: project.engineVersion,
            rootPath: project.rootPath,
            gitBranch: project.gitBranch,
          };
        },
      },
    });

    const artDirectionService = new ArtDirectionService({
      db: database,
      teamService,
    });

    const animationStudioService = new AnimationStudioService({
      db: database,
      storageBaseDir: resolvedPaths.animationArtifactsDir,
      virtualUnityBaseDir: resolvedPaths.virtualUnityProjectsDir,
      gitService,
      recoveryService,
    });

    const tokenEfficiencyService = new TokenEfficiencyService({
      db: database,
      appVersion: app.getVersion(),
      workspaceRootDir: path.resolve(__dirname, '../..'),
    });

    const identityService = new TrustedIdentityService({
      db: database,
      desktopSecretStore: {
        isAvailable: () => safeStorage.isEncryptionAvailable(),
        encryptString: (plaintext: string) => safeStorage.encryptString(plaintext),
        decryptString: (ciphertext: Buffer) => safeStorage.decryptString(ciphertext),
      },
    });
    const sharedMindService = new SharedProjectMindService({
      db: database,
      identityService,
      teamService,
    });

    unityCliAdapter = new UnityCliAdapter();
    const unityEnvironmentService = new UnityEnvironmentService({
      adapter: unityCliAdapter,
      db: database,
      recoveryService,
      teamService,
      identityService,
      runtime: 'electron-desktop',
    });
    const unityBuildTestService = new UnityBuildTestService(unityEnvironmentService, database);

    // Crash recovery on startup: detect any interrupted in-progress tasks (legacy + deterministic)
    recoveryService.recoverInterruptedTasks();
    executionController.recoverInterruptedExecutionTasks();

    updateService = new DesktopUpdateService({
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      platform: process.platform,
      portableExecutableDir:
        resolvedPaths.mode === 'portable'
          ? process.env.PORTABLE_EXECUTABLE_DIR || resolvedPaths.dataRoot
          : null,
      databasePath: resolvedPaths.databasePath,
      backupDir: path.join(resolvedPaths.dataRoot, 'backups'),
      resourcesPath: process.resourcesPath,
      updater: app.isPackaged && resolvedPaths.mode !== 'portable' ? autoUpdater : null,
      onPrepareShutdown: async () => {
        await shutdownController.shutdown('update-install');
      },
      openExternalUrl: async (url) => {
        await shell.openExternal(url);
      },
    });

    registerWorkspaceIpcHandlers(ipcMain, {
      db: database,
      projectService,
      fileService,
      gitService,
      permissionManager,
      recoveryService,
      geminiAdapter,
      teamService,
      identityService,
      sharedMindService,
      executionController,
      artDirectionService,
      animationStudioService,
      tokenEfficiencyService,
      unityEnvironmentService,
      unityBuildTestService,
      updateService,
      appVersion: app.getVersion(),
      getWindow: () => mainWindow,
      dialog,
      shell,
    });

    mainWindow = createMainWindow();
    updateService.startBackgroundChecks();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
