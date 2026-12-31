import { createTwoFilesPatch } from 'diff';
import {
  computeApprovalBatchStatus,
  deriveApprovalBatchesWithRecoveryState,
  type RecoveryAuditEvent,
} from '../../shared/approvalStateSync';
import { computeBrowserSha256 } from '../utils/webCryptoSha256';
import {
  loadPreviewStateFromStorage,
  savePreviewStateToStorage,
  type StorageLike,
} from '../utils/previewPersistence';
import { authFetch, getFreshAuthBearerHeader } from '../lib/firebase.ts';
import { GITHUB_UPDATE_REPO, isAllowedUpdateReleaseUrl } from '../../shared/updateConfig';
import type {
  ActivityLogEntry,
  AddTeamMemberInput,
  AgentStreamEventPayload,
  AnimationAssetVersionRecord,
  AnimationCostBudgetRecord,
  AnimationGenerationJobRecord,
  AnimationProjectRecord,
  AnimationStudioWorkspaceSnapshot,
  AnimationTaskRecord,
  AppUpdateDownloadInput,
  AppUpdateInstallInput,
  AppUpdateInstallResult,
  AppUpdateState,
  ApprovalBatch,
  ApproveAnimationJobInput,
  ApproveArtBibleVersionInput,
  ApproveAssetContractInput,
  ApproveExecutionPlanInput,
  ApproveReferenceAssetInput,
  ApproveUnityImportInput,
  ArtDirectionImpactReportRecord,
  ArtDirectionWorkspaceSnapshot,
  AssetLineageManifest,
  AssetProductionContractRecord,
  CancelAnimationJobInput,
  CancelExecutionTaskInput,
  Character3DMotionClipRecord,
  Character3DRetargetingReport,
  Character3DSkeletonRecord,
  ChatMessage,
  CompileAssetContractInput,
  ContentSearchMatch,
  Conversation,
  CreateAnimationProjectInput,
  CreateAnimationTaskInput,
  CreateExecutionTaskInput,
  CreateFrameRevisionInput,
  CreateKnowledgeInput,
  CreateReferenceAssetInput,
  CreateTeamInput,
  CreateWorktreeInput,
  EditCharacter3DClipRevisionInput,
  EditSkeletalClipRevisionInput,
  ExecuteExecutionTaskInput,
  ExecutionMode,
  ExecutionProviderId,
  ExecutionReplayResult,
  ExecutionRollbackResult,
  ExecutionTaskDetail,
  ExecutionWorkspaceSnapshot,
  ExternalChangeDetectionResult,
  FileDocument,
  FileNode,
  FileSnapshotRecord,
  GeminiCliStatus,
  GitCheckpointRecord,
  GitRepoState,
  GitSyncOperationResult,
  ManagedWorktreeRecord,
  OrcaDiagnosticsReport,
  PlanUnityImportInput,
  Project,
  ProviderHealthReport,
  RegisterProjectInput,
  RemoveWorktreeInput,
  ReplayAnimationProcessingInput,
  ReplayExecutionTaskInput,
  RetargetCharacter3DClipInput,
  RevalidateExecutionTaskInput,
  ReviewAnimationVersionInput,
  RollbackExecutionTaskInput,
  RollbackUnityImportInput,
  RunTeamSyncInput,
  RunVisualConsistencyInput,
  SaveArtBibleDraftInput,
  SaveAssetRecipeInput,
  SendMessageInput,
  SetFileClaimInput,
  Skeletal2DClipRecord,
  Skeletal2DRigRecord,
  SwitchTaskProviderInput,
  SwitchTaskProviderResult,
  TeamWorkspaceSnapshot,
  UnityAssetImportRecord,
  UpdateAnimationBudgetInput,
  UpdateTeamHostingInput,
  UpdateTeamMemberInput,
  UpsertArtDirectionProfileInput,
  UpsertCharacterProfileInput,
  VisualConsistencyRunRecord,
  WorktreeConflictWarning,
  WorkspaceBridgeApi,
} from '../../shared/types';

interface VirtualFile {
  content: string;
  isBinary: boolean;
  sizeBytes: number;
  modifiedAt: string;
  modifiedByAgent: boolean;
}

interface PreviewProjectStore {
  project: Project;
  files: Map<string, VirtualFile>;
  conversations: Conversation[];
  messages: Map<string, ChatMessage[]>;
  approvalBatches: ApprovalBatch[];
  gitState: GitRepoState;
  activityLogs: ActivityLogEntry[];
  snapshots: FileSnapshotRecord[];
  gitCheckpoints: GitCheckpointRecord[];
}

function createVirtualCommitId(seed: string): string {
  let h1 = 0xdeadbeef ^ seed.length;
  let h2 = 0x41c6ce57 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const partA = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(16, '0');
  const partB = (4294967296 * (2097151 & h1) + (h2 >>> 0)).toString(16).padStart(16, '0');
  return `${partA}${partB}${partA.slice(0, 8)}`.slice(0, 40);
}

function inferLanguage(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.cs')) return 'csharp';
  if (lower.endsWith('.cpp') || lower.endsWith('.h') || lower.endsWith('.shader')) return 'cpp';
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.json') || lower.endsWith('.asmdef') || lower.endsWith('.uproject')) return 'json';
  if (lower.endsWith('.unity') || lower.endsWith('.prefab') || lower.endsWith('.mat') || lower.endsWith('.asset')) return 'yaml';
  if (lower.endsWith('.md')) return 'markdown';
  return 'plaintext';
}

function classifyUnity(path: string): FileNode['unityAssetKind'] {
  const lower = path.toLowerCase();
  if (lower.endsWith('.cs')) return 'script';
  if (lower.endsWith('.unity')) return 'scene';
  if (lower.endsWith('.prefab')) return 'prefab';
  if (lower.endsWith('.mat')) return 'material';
  if (lower.endsWith('.asmdef')) return 'asmdef';
  if (lower.endsWith('.asset')) return 'scriptableobject';
  if (lower === 'packages/manifest.json') return 'package';
  return 'other';
}

const CHARACTER_MOTOR_BEFORE = `using UnityEngine;

namespace ChronoStride.Movement
{
    [RequireComponent(typeof(CharacterController))]
    public class CharacterMotor : MonoBehaviour
    {
        [Header("Movement Settings")]
        [SerializeField] private float moveSpeed = 7.5f;
        [SerializeField] private float gravity = -24f;
        [SerializeField] private float jumpHeight = 2.1f;

        private CharacterController _controller;
        private Vector3 _velocity;
        private bool _isGrounded;

        private void Awake()
        {
            _controller = GetComponent<CharacterController>();
        }

        public void TickMovement(Vector2 input, bool jumpPressed, float deltaTime)
        {
            _isGrounded = _controller.isGrounded;
            if (_isGrounded && _velocity.y < 0f)
            {
                _velocity.y = -2f;
            }

            Vector3 moveDir = (transform.right * input.x + transform.forward * input.y).normalized;
            _controller.Move(moveDir * (moveSpeed * deltaTime));

            if (jumpPressed && _isGrounded)
            {
                _velocity.y = Mathf.Sqrt(jumpHeight * -2f * gravity);
            }

            _velocity.y += gravity * deltaTime;
            _controller.Move(_velocity * deltaTime);
        }
    }
}
`;

const CHARACTER_MOTOR_AFTER = `using UnityEngine;

namespace ChronoStride.Movement
{
    [RequireComponent(typeof(CharacterController))]
    public class CharacterMotor : MonoBehaviour
    {
        [Header("Momentum Settings")]
        [SerializeField] private MovementTuningProfile tuning;
        [SerializeField] private float gravity = -24f;
        [SerializeField] private float jumpHeight = 2.1f;

        private CharacterController _controller;
        private Vector3 _planarVelocity;
        private float _verticalVelocity;
        private bool _isGrounded;

        public Vector3 PlanarVelocity => _planarVelocity;

        private void Awake()
        {
            _controller = GetComponent<CharacterController>();
        }

        public void TickMovement(Vector2 input, bool jumpPressed, float deltaTime)
        {
            _isGrounded = _controller.isGrounded;
            if (_isGrounded && _verticalVelocity < 0f)
            {
                _verticalVelocity = -2f;
            }

            float maxSpeed = tuning != null ? tuning.maxSpeed : 8.5f;
            float accel = tuning != null ? (_isGrounded ? tuning.groundAcceleration : tuning.airAcceleration) : 34f;
            float decel = tuning != null ? (_isGrounded ? tuning.groundDeceleration : tuning.airDrag) : 28f;

            Vector3 wishDir = (transform.right * input.x + transform.forward * input.y);
            if (wishDir.sqrMagnitude > 1f) wishDir.Normalize();

            Vector3 targetVelocity = wishDir * maxSpeed;
            bool hasInput = wishDir.sqrMagnitude > 0.001f;
            float rate = hasInput ? accel : decel;

            // Preserve momentum on sharp counter-steering via exponential damping + turn boost
            float turnDot = hasInput && _planarVelocity.sqrMagnitude > 0.1f
                ? Vector3.Dot(_planarVelocity.normalized, wishDir)
                : 1f;
            if (turnDot < -0.25f && _isGrounded)
            {
                rate *= tuning != null ? tuning.counterSteerMultiplier : 1.65f;
            }

            _planarVelocity = Vector3.MoveTowards(_planarVelocity, targetVelocity, rate * deltaTime);

            if (jumpPressed && _isGrounded)
            {
                _verticalVelocity = Mathf.Sqrt(jumpHeight * -2f * gravity);
            }

            _verticalVelocity += gravity * deltaTime;
            Vector3 frameDelta = (_planarVelocity + Vector3.up * _verticalVelocity) * deltaTime;
            _controller.Move(frameDelta);
        }
    }
}
`;

const TUNING_PROFILE_NEW = `using UnityEngine;

namespace ChronoStride.Movement
{
    [CreateAssetMenu(fileName = "MovementTuningProfile", menuName = "ChronoStride/Movement Tuning Profile")]
    public class MovementTuningProfile : ScriptableObject
    {
        [Header("Speed & Acceleration")]
        public float maxSpeed = 8.5f;
        public float groundAcceleration = 38f;
        public float groundDeceleration = 30f;

        [Header("Air Control & Momentum")]
        public float airAcceleration = 14f;
        public float airDrag = 3.5f;
        public float counterSteerMultiplier = 1.65f;
    }
}
`;

const PLAYER_INPUT_CS = `using UnityEngine;
using UnityEngine.InputSystem;

namespace ChronoStride.Movement
{
    public class PlayerInputBridge : MonoBehaviour
    {
        [SerializeField] private CharacterMotor motor;
        private Vector2 _moveInput;
        private bool _jumpQueued;

        public void OnMove(InputValue value) => _moveInput = value.Get<Vector2>();

        public void OnJump(InputValue value)
        {
            if (value.isPressed) _jumpQueued = true;
        }

        private void Update()
        {
            if (motor == null) return;
            motor.TickMovement(_moveInput, _jumpQueued, Time.deltaTime);
            _jumpQueued = false;
        }
    }
}
`;

const ASMDEF_JSON = `{
  "name": "ChronoStride.Runtime",
  "rootNamespace": "ChronoStride",
  "references": [
    "Unity.InputSystem",
    "Unity.Cinemachine"
  ],
  "includePlatforms": [],
  "excludePlatforms": [],
  "allowUnsafeCode": false,
  "overrideReferences": false,
  "autoReferenced": true
}
`;

const PACKAGES_MANIFEST = `{
  "dependencies": {
    "com.unity.cinemachine": "3.1.2",
    "com.unity.inputsystem": "1.11.2",
    "com.unity.render-pipelines.universal": "17.0.3",
    "com.unity.test-framework": "1.4.5",
    "com.unity.textmeshpro": "3.0.9"
  }
}
`;

const PROJECT_VERSION_TXT = `m_EditorVersion: 6000.0.28f1
m_EditorVersionWithRevision: 6000.0.28f1 (784e154f11d4)
`;

const MAIN_SCENE_YAML = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!29 &1
OcclusionCullingSettings:
  m_ObjectHideFlags: 0
  serializedVersion: 2
  m_SceneGUID: 9a440f1241c389b44a9e8b8120c31f0a
`;

const UNREAL_UPROJECT = `{
  "FileVersion": 3,
  "EngineAssociation": "5.4",
  "Category": "",
  "Description": "Future Unreal Engine adapter reference project",
  "Modules": [
    {
      "Name": "ValkyrieProto",
      "Type": "Runtime",
      "LoadingPhase": "Default"
    }
  ]
}
`;

const UNREAL_CHARACTER_H = `#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "ValkyrieCharacter.generated.h"

UCLASS()
class VALKYRIEPROTO_API AValkyrieCharacter : public ACharacter
{
    GENERATED_BODY()

public:
    AValkyrieCharacter();

protected:
    UPROPERTY(EditDefaultsOnly, Category = "Movement")
    float BaseSprintSpeed = 720.0f;
};
`;

function createSeededStores(): Map<string, PreviewProjectStore> {
  const stores = new Map<string, PreviewProjectStore>();
  const now = new Date('2026-12-15T08:15:00.000Z').toISOString();

  // Project 1: Unity 6 Prototype
  const unityProject: Project = {
    id: 'proj_unity_chronostride',
    name: 'ChronoStride (Unity Prototype)',
    rootPath: 'C:\\Dev\\UnityProjects\\ChronoStride',
    engineType: 'unity',
    engineVersion: '6000.0.28f1',
    gitInitialized: true,
    gitBranch: 'feat/momentum-movement',
    lastAccessedAt: now,
    createdAt: '2026-12-10T10:00:00.000Z',
    unitySummary: {
      engineVersion: '6000.0.28f1',
      renderPipeline: 'URP',
      scriptCount: 2,
      sceneCount: 1,
      prefabCount: 1,
      materialCount: 1,
      scriptableObjectCount: 0,
      asmdefFiles: ['Assets/Scripts/ChronoStride.Runtime.asmdef'],
      packages: [
        { name: 'com.unity.cinemachine', version: '3.1.2' },
        { name: 'com.unity.inputsystem', version: '1.11.2' },
        { name: 'com.unity.render-pipelines.universal', version: '17.0.3' },
        { name: 'com.unity.test-framework', version: '1.4.5' },
        { name: 'com.unity.textmeshpro', version: '3.0.9' },
      ],
      hasAssetsDir: true,
      hasPackagesDir: true,
      hasProjectSettingsDir: true,
      hasLibraryDir: true,
    },
  };

  const unityFiles = new Map<string, VirtualFile>([
    [
      'Assets/Scripts/Movement/CharacterMotor.cs',
      { content: CHARACTER_MOTOR_BEFORE, isBinary: false, sizeBytes: CHARACTER_MOTOR_BEFORE.length, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Scripts/Movement/PlayerInputBridge.cs',
      { content: PLAYER_INPUT_CS, isBinary: false, sizeBytes: PLAYER_INPUT_CS.length, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Scripts/ChronoStride.Runtime.asmdef',
      { content: ASMDEF_JSON, isBinary: false, sizeBytes: ASMDEF_JSON.length, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Scenes/PrototypeGym.unity',
      { content: MAIN_SCENE_YAML, isBinary: false, sizeBytes: MAIN_SCENE_YAML.length, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Prefabs/PlayerRig.prefab',
      { content: '%YAML 1.1\n--- !u!1 &100000\nGameObject:\n  m_Name: PlayerRig\n', isBinary: false, sizeBytes: 64, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Materials/PrototypeGrid.mat',
      { content: '%YAML 1.1\n--- !u!21 &2100000\nMaterial:\n  m_Name: PrototypeGrid\n', isBinary: false, sizeBytes: 68, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Assets/Art/Characters/HeroMesh.fbx',
      { content: '', isBinary: true, sizeBytes: 1_842_912, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'Packages/manifest.json',
      { content: PACKAGES_MANIFEST, isBinary: false, sizeBytes: PACKAGES_MANIFEST.length, modifiedAt: now, modifiedByAgent: false },
    ],
    [
      'ProjectSettings/ProjectVersion.txt',
      { content: PROJECT_VERSION_TXT, isBinary: false, sizeBytes: PROJECT_VERSION_TXT.length, modifiedAt: now, modifiedByAgent: false },
    ],
  ]);

  const diffMotor = createTwoFilesPatch(
    'a/Assets/Scripts/Movement/CharacterMotor.cs',
    'b/Assets/Scripts/Movement/CharacterMotor.cs',
    CHARACTER_MOTOR_BEFORE,
    CHARACTER_MOTOR_AFTER,
    'Before',
    'Proposed',
  );
  const diffProfile = createTwoFilesPatch(
    'a/Assets/Scripts/Movement/MovementTuningProfile.cs',
    'b/Assets/Scripts/Movement/MovementTuningProfile.cs',
    '',
    TUNING_PROFILE_NEW,
    'Before',
    'Proposed',
  );

  const unityBatch: ApprovalBatch = {
    id: 'batch_momentum_01',
    taskId: 'task_momentum_01',
    projectId: unityProject.id,
    title: 'Momentum-based character movement prototype',
    summary: 'Adds ScriptableObject tuning asset and updates CharacterMotor.cs with ground/air acceleration, deceleration, and counter-steer momentum.',
    status: 'pending',
    createdAt: '2026-12-15T08:12:00.000Z',
    operations: [
      {
        id: 'op_create_tuning',
        batchId: 'batch_momentum_01',
        taskId: 'task_momentum_01',
        projectId: unityProject.id,
        operationType: 'file_create',
        targetPath: 'Assets/Scripts/Movement/MovementTuningProfile.cs',
        description: 'Create ScriptableObject profile for tuning acceleration, deceleration, air drag, and counter-steering in the Unity Inspector.',
        consequences: 'Adds a new C# script under ChronoStride.Runtime.asmdef. Unity will trigger a C# domain reload on focus.',
        beforeContent: null,
        afterContent: TUNING_PROFILE_NEW,
        unifiedDiff: diffProfile,
        status: 'pending',
        createdAt: '2026-12-15T08:12:00.000Z',
      },
      {
        id: 'op_modify_motor',
        batchId: 'batch_momentum_01',
        taskId: 'task_momentum_01',
        projectId: unityProject.id,
        operationType: 'file_modify',
        targetPath: 'Assets/Scripts/Movement/CharacterMotor.cs',
        description: 'Replace instant velocity assignment with planar momentum integration, separate ground/air acceleration, and counter-steer damping.',
        consequences: 'Replaces serialized moveSpeed field with MovementTuningProfile reference (retains safe defaults if unassigned).',
        beforeContent: CHARACTER_MOTOR_BEFORE,
        afterContent: CHARACTER_MOTOR_AFTER,
        unifiedDiff: diffMotor,
        status: 'pending',
        createdAt: '2026-12-15T08:12:00.000Z',
      },
    ],
  };

  const conv1: Conversation = {
    id: 'conv_movement_01',
    projectId: unityProject.id,
    title: 'Character Momentum Movement System',
    cliSessionId: 'preview-fixture-session-01',
    model: 'gemini-3.8-flash',
    createdAt: '2026-12-15T08:10:00.000Z',
    updatedAt: '2026-12-15T08:12:00.000Z',
  };

  const msgs1: ChatMessage[] = [
    {
      id: 'msg_1',
      conversationId: conv1.id,
      role: 'user',
      category: 'discussion',
      content:
        'I want to create a character movement system with acceleration, deceleration, and momentum-based movement. Analyze my existing project and implement a first prototype.',
      referencedFiles: ['Assets/Scripts/Movement/CharacterMotor.cs', 'Assets/Scripts/Movement/PlayerInputBridge.cs'],
      toolEvents: [],
      createdAt: '2026-12-15T08:10:15.000Z',
    },
    {
      id: 'msg_2',
      conversationId: conv1.id,
      role: 'assistant',
      category: 'analysis',
      content:
        'Sample Preview Transcript — Project Analysis\n\nI inspected `CharacterMotor.cs`, `PlayerInputBridge.cs`, and `ChronoStride.Runtime.asmdef`. Currently `CharacterMotor.TickMovement` applies instantaneous displacement (`moveDir * moveSpeed * deltaTime`), so stopping and changing direction feel rigid with no preserved inertia.\n\nRecommended prototype architecture:\n1. Introduce `MovementTuningProfile` (`ScriptableObject`) so designers can iterate on ground/air acceleration, deceleration, and counter-steer multipliers in Play Mode without recompiling.\n2. Track `_planarVelocity` independently from `_verticalVelocity` inside `CharacterMotor.cs` using `Vector3.MoveTowards` with counter-steer responsiveness when reversing direction (`dot < -0.25`).\n3. Keep `PlayerInputBridge.cs` unchanged so existing Input System bindings keep working.',
      referencedFiles: ['Assets/Scripts/Movement/CharacterMotor.cs', 'Assets/Scripts/ChronoStride.Runtime.asmdef'],
      toolEvents: [
        {
          id: 'te_1',
          toolName: 'fs.readFile',
          permissionTier: 'READ',
          targetPath: 'Assets/Scripts/Movement/CharacterMotor.cs',
          status: 'completed',
          summary: 'Read existing CharacterController movement loop (43 lines)',
          timestamp: '2026-12-15T08:10:42.000Z',
        },
        {
          id: 'te_2',
          toolName: 'fs.readFile',
          permissionTier: 'READ',
          targetPath: 'Assets/Scripts/ChronoStride.Runtime.asmdef',
          status: 'completed',
          summary: 'Verified assembly references (Unity.InputSystem, Unity.Cinemachine)',
          timestamp: '2026-12-15T08:10:55.000Z',
        },
      ],
      createdAt: '2026-12-15T08:11:10.000Z',
    },
    {
      id: 'msg_3',
      conversationId: conv1.id,
      role: 'assistant',
      category: 'proposal',
      content:
        'Sample Preview Proposal — Awaiting Approval (2 File Operations)\n\nNo files have been modified on disk. Review the side-by-side diffs in the Approvals panel or Diff Viewer. Approving will create an automatic pre-change snapshot and non-destructive Git checkpoint before writing files.',
      referencedFiles: ['Assets/Scripts/Movement/MovementTuningProfile.cs', 'Assets/Scripts/Movement/CharacterMotor.cs'],
      toolEvents: [
        {
          id: 'te_3',
          toolName: 'permissions.proposeBatch',
          permissionTier: 'PROPOSE',
          targetPath: 'Assets/Scripts/Movement/CharacterMotor.cs',
          status: 'awaiting_approval',
          summary: 'Staged 1 file creation + 1 file modification for user review',
          timestamp: '2026-12-15T08:12:00.000Z',
        },
      ],
      approvalBatchId: unityBatch.id,
      createdAt: '2026-12-15T08:12:00.000Z',
    },
  ];

  stores.set(unityProject.id, {
    project: unityProject,
    files: unityFiles,
    conversations: [conv1],
    messages: new Map([[conv1.id, msgs1]]),
    approvalBatches: [unityBatch],
    gitState: {
      gitInstalled: true,
      gitVersion: 'git version 2.47.1.windows.1 (Browser Preview Fixture)',
      isRepository: true,
      currentBranch: 'feat/momentum-movement',
      remotes: [{ name: 'origin', url: 'https://github.com/studio/chronostride-unity.git' }],
      changedFiles: [
        { relativePath: 'Assets/Scripts/Movement/PlayerInputBridge.cs', status: 'M', staged: false, origin: 'user' },
      ],
      commits: [
        {
          hash: 'a94c2f811d8a3f90b21e4a0c6f12d4e812345678',
          shortHash: 'a94c2f8',
          author: 'Developer',
          date: '2026-12-14T19:40:00.000Z',
          message: 'Add InputSystem bridge for jump buffering',
          origin: 'user',
        },
        {
          hash: '4d18b0e229a0c78349ef11c209f567890abcdef1',
          shortHash: '4d18b0e',
          author: 'Developer',
          date: '2026-12-12T15:10:00.000Z',
          message: 'Initial Unity 6 URP prototype gym scene',
          origin: 'user',
        },
      ],
      branches: [
        { name: 'feat/momentum-movement', current: true, lastCommitHash: 'a94c2f8' },
        { name: 'main', current: false, lastCommitHash: '4d18b0e' },
      ],
      hasMergeConflicts: false,
      conflictFiles: [],
      mergeInProgress: false,
      remoteSync: {
        remoteName: 'origin',
        remoteUrl: 'https://github.com/studio/chronostride-unity.git',
        upstreamBranch: 'origin/feat/momentum-movement',
        reachable: true,
        ahead: 1,
        behind: 0,
        hasUpstream: true,
        lastFetchedAt: '2026-12-15T08:05:00.000Z',
        statusMessage: '1 commit(s) ahead, 0 commit(s) behind origin/feat/momentum-movement (Browser Preview).',
      },
    },
    activityLogs: [
      {
        id: 'act_seed_1',
        taskId: 'task_momentum_01',
        projectId: unityProject.id,
        eventType: 'tool_call',
        actor: 'agent',
        summary: 'Proposed 2 file operations for momentum movement prototype (awaiting user approval)',
        targetPath: 'Assets/Scripts/Movement/CharacterMotor.cs',
        result: 'info',
        timestamp: '2026-12-15T08:12:00.000Z',
      },
      {
        id: 'act_seed_2',
        taskId: null,
        projectId: unityProject.id,
        eventType: 'git_operation',
        actor: 'user',
        summary: 'Switched Git branch to feat/momentum-movement',
        result: 'success',
        timestamp: '2026-12-15T08:05:00.000Z',
      },
    ],
    snapshots: [],
    gitCheckpoints: [],
  });

  // Project 2: Unreal 5.4 Reference Architecture Project
  const unrealProject: Project = {
    id: 'proj_unreal_valkyrie',
    name: 'ValkyrieProto (Unreal 5.4)',
    rootPath: 'C:\\Dev\\UnrealProjects\\ValkyrieProto',
    engineType: 'unreal',
    engineVersion: '5.4',
    gitInitialized: true,
    gitBranch: 'main',
    lastAccessedAt: '2026-12-13T14:20:00.000Z',
    createdAt: '2026-12-08T09:00:00.000Z',
    unrealSummary: {
      uprojectFile: 'ValkyrieProto.uproject',
      engineAssociation: '5.4',
      cppSourceCount: 1,
      moduleNames: ['ValkyrieProto'],
      contentAssetCount: 1,
    },
  };

  const unrealFiles = new Map<string, VirtualFile>([
    ['ValkyrieProto.uproject', { content: UNREAL_UPROJECT, isBinary: false, sizeBytes: UNREAL_UPROJECT.length, modifiedAt: now, modifiedByAgent: false }],
    ['Source/ValkyrieProto/ValkyrieCharacter.h', { content: UNREAL_CHARACTER_H, isBinary: false, sizeBytes: UNREAL_CHARACTER_H.length, modifiedAt: now, modifiedByAgent: false }],
    ['Content/Blueprints/BP_ValkyrieCharacter.uasset', { content: '', isBinary: true, sizeBytes: 412_600, modifiedAt: now, modifiedByAgent: false }],
  ]);

  const unrealConv: Conversation = {
    id: 'conv_unreal_01',
    projectId: unrealProject.id,
    title: 'Unreal C++ Sprint Component Planning',
    cliSessionId: null,
    model: 'gemini-3.8-flash',
    createdAt: '2026-12-13T14:15:00.000Z',
    updatedAt: '2026-12-13T14:20:00.000Z',
  };

  stores.set(unrealProject.id, {
    project: unrealProject,
    files: unrealFiles,
    conversations: [unrealConv],
    messages: new Map([[unrealConv.id, []]]),
    approvalBatches: [],
    gitState: {
      gitInstalled: true,
      gitVersion: 'git version 2.47.1.windows.1 (Browser Preview Fixture)',
      isRepository: true,
      currentBranch: 'main',
      remotes: [],
      changedFiles: [],
      commits: [
        {
          hash: '7c3e910a2b4f5678901234567890abcdef123456',
          shortHash: '7c3e910',
          author: 'Developer',
          date: '2026-12-08T09:05:00.000Z',
          message: 'Initialize Unreal 5.4 C++ module skeleton',
          origin: 'user',
        },
      ],
      branches: [{ name: 'main', current: true, lastCommitHash: '7c3e910' }],
      hasMergeConflicts: false,
      conflictFiles: [],
      mergeInProgress: false,
      remoteSync: {
        remoteName: 'origin',
        remoteUrl: null,
        upstreamBranch: null,
        reachable: false,
        ahead: 1,
        behind: 0,
        hasUpstream: false,
        lastFetchedAt: null,
        statusMessage: 'No Git remote configured. Connect a remote URL to enable Fetch, Pull, and Push.',
      },
    },
    activityLogs: [],
    snapshots: [],
    gitCheckpoints: [],
  });

  return stores;
}

/**
 * Clearly labeled Browser Preview Adapter used ONLY when running outside Electron
 * (e.g. cloud browser preview). Never fabricates fake live Gemini CLI responses;
 * provides interactive workspace inspection for projects, Monaco editing, approvals,
 * Git workflows, and snapshot recovery.
 */
export class BrowserPreviewWorkspaceAdapter implements WorkspaceBridgeApi {
  private readonly storage: StorageLike | null;
  private stores: Map<string, PreviewProjectStore>;
  private activeModel: string;
  private streamListeners = new Set<(event: AgentStreamEventPayload) => void>();

  public subscribeAgentStream(listener: (event: AgentStreamEventPayload) => void): () => void {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  private emitStreamEvent(event: AgentStreamEventPayload): void {
    for (const listener of this.streamListeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber exceptions
      }
    }
  }

  constructor(storageOverride?: StorageLike | null) {
    if (storageOverride !== undefined) {
      this.storage = storageOverride;
    } else if (typeof window !== 'undefined') {
      try {
        this.storage = window.localStorage;
      } catch {
        this.storage = null;
      }
    } else {
      this.storage = null;
    }
    const hydrated = loadPreviewStateFromStorage(
      this.storage,
      createSeededStores(),
      'gemini-3.8-flash',
    );
    this.stores = hydrated.stores;
    this.activeModel = hydrated.activeModel;
  }

  private persistState(): void {
    savePreviewStateToStorage(this.storage, this.stores, this.activeModel);
  }

  private getStore(projectId: string): PreviewProjectStore {
    const s = this.stores.get(projectId);
    if (!s) throw new Error(`Project not found: ${projectId}`);
    return s;
  }

  public async getRuntimeInfo() {
    return {
      runtime: 'browser-preview' as const,
      platform: 'web-sandbox',
      appVersion: '1.2.1',
    };
  }

  private buildPreviewUpdateState(checkedAt: string | null = null): AppUpdateState {
    return {
      status: 'unsupported',
      distribution: 'browser_preview',
      autoUpdateSupported: false,
      currentVersion: '1.2.1',
      availableVersion: null,
      releaseName: null,
      releaseDate: null,
      releaseNotes: null,
      releaseUrl: GITHUB_UPDATE_REPO.releasesUrl,
      codeSigningStatus: 'unsigned_qa',
      downloadProgress: null,
      backupPathBeforeInstall: null,
      lastCheckedAt: checkedAt,
      statusMessage:
        'Automatic in-app updates run in the installed Windows 11 Electron desktop app (Browser Preview always serves the latest web build).',
      errorMessage: null,
    };
  }

  public async getAppUpdateState(): Promise<AppUpdateState> {
    return this.buildPreviewUpdateState();
  }

  public async checkForAppUpdates(): Promise<AppUpdateState> {
    return this.buildPreviewUpdateState(new Date().toISOString());
  }

  public async downloadAppUpdate(input: AppUpdateDownloadInput): Promise<AppUpdateState> {
    if (input.approved !== true) {
      throw new Error('Explicit user approval is required before downloading an application update.');
    }
    throw new Error('In-app desktop update downloads are only available in the installed Windows 11 desktop build.');
  }

  public async installAppUpdate(input: AppUpdateInstallInput): Promise<AppUpdateInstallResult> {
    if (input.approved !== true) {
      throw new Error('Explicit user approval is required before installing an application update.');
    }
    throw new Error('In-app desktop update installation is only available in the installed Windows 11 desktop build.');
  }

  public async openAppUpdateReleasePage(url?: string): Promise<{ opened: boolean; url: string }> {
    const safeUrl = url && isAllowedUpdateReleaseUrl(url) ? url : GITHUB_UPDATE_REPO.releasesUrl;
    return { opened: false, url: safeUrl };
  }

  public subscribeAppUpdate(_listener: (state: AppUpdateState) => void): () => void {
    return () => {};
  }

  public async listProjects(): Promise<Project[]> {
    return Array.from(this.stores.values())
      .map((s) => s.project)
      .sort((a, b) => b.lastAccessedAt.localeCompare(a.lastAccessedAt));
  }

  public async registerProject(input: RegisterProjectInput): Promise<Project> {
    const name = input.name.trim();
    const rootPath = input.rootPath.trim();
    if (!name) throw new Error('Project name is required.');
    if (!rootPath || rootPath.length < 3) throw new Error('A valid local filesystem path is required.');

    const now = new Date().toISOString();
    const engineType = input.engineType ?? (rootPath.toLowerCase().includes('unreal') ? 'unreal' : 'unity');
    const id = `proj_${Math.random().toString(36).slice(2, 10)}`;

    const project: Project = {
      id,
      name,
      rootPath,
      engineType,
      engineVersion: engineType === 'unity' ? '6000.0.28f1' : engineType === 'unreal' ? '5.4' : 'Custom',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
      unitySummary:
        engineType === 'unity'
          ? {
              engineVersion: '6000.0.28f1',
              renderPipeline: 'URP',
              scriptCount: 1,
              sceneCount: 1,
              prefabCount: 0,
              materialCount: 0,
              scriptableObjectCount: 0,
              asmdefFiles: [],
              packages: [{ name: 'com.unity.render-pipelines.universal', version: '17.0.3' }],
              hasAssetsDir: true,
              hasPackagesDir: true,
              hasProjectSettingsDir: true,
              hasLibraryDir: false,
            }
          : undefined,
    };

    const starterScript = `using UnityEngine;\n\npublic class GameBootstrap : MonoBehaviour\n{\n    private void Start()\n    {\n        Debug.Log("${name} initialized");\n    }\n}\n`;
    const files = new Map<string, VirtualFile>([
      ['Assets/Scripts/GameBootstrap.cs', { content: starterScript, isBinary: false, sizeBytes: starterScript.length, modifiedAt: now, modifiedByAgent: false }],
      ['ProjectSettings/ProjectVersion.txt', { content: PROJECT_VERSION_TXT, isBinary: false, sizeBytes: PROJECT_VERSION_TXT.length, modifiedAt: now, modifiedByAgent: false }],
    ]);

    const defaultConv: Conversation = {
      id: `conv_${Math.random().toString(36).slice(2, 10)}`,
      projectId: id,
      title: 'Workspace Session',
      cliSessionId: null,
      model: this.activeModel,
      createdAt: now,
      updatedAt: now,
    };

    this.stores.set(id, {
      project,
      files,
      conversations: [defaultConv],
      messages: new Map([[defaultConv.id, []]]),
      approvalBatches: [],
      gitState: {
        gitInstalled: true,
        gitVersion: 'git version 2.47.1.windows.1 (Browser Preview Fixture)',
        isRepository: false,
        currentBranch: null,
        remotes: [],
        changedFiles: [],
        commits: [],
        branches: [],
        hasMergeConflicts: false,
        conflictFiles: [],
      },
      activityLogs: [
        {
          id: `act_${Math.random().toString(36).slice(2, 10)}`,
          taskId: null,
          projectId: id,
          eventType: 'git_operation',
          actor: 'user',
          summary: `Registered ${engineType.toUpperCase()} project "${name}" (Browser Preview Fixture)`,
          result: 'success',
          timestamp: now,
        },
      ],
      snapshots: [],
      gitCheckpoints: [],
    });

    this.persistState();
    return project;
  }

  public async removeProject(projectId: string): Promise<void> {
    this.stores.delete(projectId);
    this.persistState();
  }

  public async refreshProject(projectId: string): Promise<Project> {
    const store = this.getStore(projectId);
    store.project = { ...store.project, lastAccessedAt: new Date().toISOString() };
    this.persistState();
    return store.project;
  }

  public async openProjectInExplorer(projectId: string): Promise<{ opened: boolean; message: string }> {
    const store = this.getStore(projectId);
    return {
      opened: false,
      message: `Browser preview cannot open Windows Explorer directly. In Electron desktop mode this opens ${store.project.rootPath}.`,
    };
  }

  public async getFileTree(projectId: string): Promise<FileNode[]> {
    const store = this.getStore(projectId);
    const gitStatusMap = new Map(store.gitState.changedFiles.map((f) => [f.relativePath, f.status === 'R' ? 'M' : f.status]));
    const rootChildren: FileNode[] = [];

    const ensureFolder = (segments: string[], list: FileNode[], prefix = ''): FileNode[] => {
      if (segments.length === 0) return list;
      const [head, ...rest] = segments;
      const rel = prefix ? `${prefix}/${head}` : head;
      let folder = list.find((n) => n.kind === 'directory' && n.name === head);
      if (!folder) {
        folder = { name: head, relativePath: rel, kind: 'directory', children: [] };
        list.push(folder);
      }
      return ensureFolder(rest, folder.children!, rel);
    };

    for (const [relPath, file] of store.files.entries()) {
      const parts = relPath.split('/');
      const fileName = parts.pop()!;
      const parentList = ensureFolder(parts, rootChildren);
      const ext = fileName.includes('.') ? `.${fileName.split('.').pop()}` : '';
      parentList.push({
        name: fileName,
        relativePath: relPath,
        kind: 'file',
        sizeBytes: file.sizeBytes,
        modifiedAt: file.modifiedAt,
        extension: ext,
        isBinary: file.isBinary,
        unityAssetKind: classifyUnity(relPath),
        modifiedByAgent: file.modifiedByAgent,
        gitStatus: (gitStatusMap.get(relPath) as FileNode['gitStatus']) ?? null,
      });
    }

    const sortNodes = (nodes: FileNode[]): FileNode[] => {
      nodes.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) : a.name.localeCompare(b.name)));
      for (const n of nodes) {
        if (n.children) sortNodes(n.children);
      }
      return nodes;
    };

    return sortNodes(rootChildren);
  }

  public async readFile(projectId: string, relativePath: string): Promise<FileDocument> {
    const store = this.getStore(projectId);
    const file = store.files.get(relativePath);
    if (!file) throw new Error(`File not found: ${relativePath}`);
    const sha256 = await computeBrowserSha256(file.content);
    return {
      projectId,
      relativePath,
      content: file.content,
      sha256,
      sizeBytes: file.sizeBytes,
      modifiedAt: file.modifiedAt,
      language: inferLanguage(relativePath),
      isBinary: file.isBinary,
      modifiedByAgent: file.modifiedByAgent,
    };
  }

  public async saveFile(projectId: string, relativePath: string, content: string): Promise<FileDocument> {
    const store = this.getStore(projectId);
    const existing = store.files.get(relativePath);
    if (existing?.isBinary) {
      throw new Error(`Refusing to write text content to binary asset: ${relativePath}`);
    }
    const now = new Date().toISOString();
    store.files.set(relativePath, {
      content,
      isBinary: false,
      sizeBytes: content.length,
      modifiedAt: now,
      modifiedByAgent: false,
    });
    this.upsertGitChangedFile(store, relativePath, existing ? 'M' : 'A', 'user');
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'file_modified',
      actor: 'user',
      summary: `Saved ${relativePath}`,
      targetPath: relativePath,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
    return this.readFile(projectId, relativePath);
  }

  public async createFile(
    projectId: string,
    relativePath: string,
    kind: 'file' | 'directory',
    initialContent = '',
  ): Promise<void> {
    const clean = relativePath.replace(/^\/+|\/+$/g, '');
    if (!clean || clean.includes('..')) {
      throw new Error('Invalid relative path (traversal blocked).');
    }
    const store = this.getStore(projectId);
    const now = new Date().toISOString();
    const finalPath = kind === 'directory' ? `${clean}/.gitkeep` : clean;
    if (store.files.has(finalPath)) {
      throw new Error(`File already exists: ${finalPath}`);
    }
    store.files.set(finalPath, {
      content: initialContent,
      isBinary: false,
      sizeBytes: initialContent.length,
      modifiedAt: now,
      modifiedByAgent: false,
    });
    this.upsertGitChangedFile(store, finalPath, '?', 'user');
    this.recomputeEngineSummary(store);
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'file_created',
      actor: 'user',
      summary: `Created ${kind} ${clean}`,
      targetPath: clean,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
  }

  public async deleteFile(projectId: string, relativePath: string): Promise<void> {
    const store = this.getStore(projectId);
    if (!store.files.has(relativePath)) {
      throw new Error(`File not found: ${relativePath}`);
    }
    store.files.delete(relativePath);
    this.upsertGitChangedFile(store, relativePath, 'D', 'user');
    this.recomputeEngineSummary(store);
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'file_deleted',
      actor: 'user',
      summary: `Deleted ${relativePath}`,
      targetPath: relativePath,
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
  }

  public async renameFile(projectId: string, oldPath: string, newPath: string): Promise<void> {
    const store = this.getStore(projectId);
    const cleanNew = newPath.replace(/^\/+|\/+$/g, '');
    if (!cleanNew || cleanNew.includes('..')) throw new Error('Invalid target path.');
    const file = store.files.get(oldPath);
    if (!file) throw new Error(`File not found: ${oldPath}`);
    if (store.files.has(cleanNew)) throw new Error(`Target already exists: ${cleanNew}`);
    store.files.delete(oldPath);
    store.files.set(cleanNew, { ...file, modifiedAt: new Date().toISOString() });
    if (store.gitState.isRepository) {
      store.gitState.changedFiles = store.gitState.changedFiles.filter((f) => f.relativePath !== oldPath);
      this.upsertGitChangedFile(store, cleanNew, 'R', 'user');
    }
    this.recomputeEngineSummary(store);
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'file_renamed',
      actor: 'user',
      summary: `Renamed ${oldPath} -> ${cleanNew}`,
      targetPath: cleanNew,
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
  }

  public async searchFiles(projectId: string, query: string): Promise<ContentSearchMatch[]> {
    const store = this.getStore(projectId);
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const results: ContentSearchMatch[] = [];
    for (const [relPath, file] of store.files.entries()) {
      if (file.isBinary) continue;
      const lines = file.content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const idx = lines[i].toLowerCase().indexOf(needle);
        if (idx !== -1) {
          results.push({
            relativePath: relPath,
            lineNumber: i + 1,
            linePreview: lines[i].trim().slice(0, 140),
            column: idx + 1,
          });
          if (results.length >= 60) return results;
        }
      }
    }
    return results;
  }

  public async getGeminiStatus(): Promise<GeminiCliStatus> {
    return {
      runtime: 'browser-preview',
      installed: false,
      executablePath: null,
      version: null,
      authenticated: false,
      authMessage:
        'Browser preview sandbox cannot access your local Windows Gemini CLI binary. Launch the Electron desktop app locally to connect to your authenticated Gemini CLI.',
      activeModel: this.activeModel,
      availableModels: ['gemini-3.8-flash', 'auto', 'gemini-helium', 'gemini-4-neon', 'gemini-3.5-flash-lite'],
      transportMode: 'unavailable',
      activeSessionId: null,
      isRunning: false,
    };
  }

  public async setGeminiModel(model: string): Promise<GeminiCliStatus> {
    this.activeModel = model;
    this.persistState();
    return this.getGeminiStatus();
  }

  public async listConversations(projectId: string): Promise<Conversation[]> {
    return [...this.getStore(projectId).conversations];
  }

  public async createConversation(projectId: string, title?: string): Promise<Conversation> {
    const store = this.getStore(projectId);
    const now = new Date().toISOString();
    const conv: Conversation = {
      id: `conv_${Math.random().toString(36).slice(2, 10)}`,
      projectId,
      title: title?.trim() || `Session ${store.conversations.length + 1}`,
      cliSessionId: null,
      model: this.activeModel,
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.unshift(conv);
    store.messages.set(conv.id, []);
    this.persistState();
    return conv;
  }

  public async getMessages(conversationId: string): Promise<ChatMessage[]> {
    for (const store of this.stores.values()) {
      const msgs = store.messages.get(conversationId);
      if (msgs) return [...msgs];
    }
    return [];
  }

  /**
   * Honest Browser Preview behavior (Rule 1 & 2): NEVER simulates fake Gemini CLI responses.
   * Records the user's message and responds with a clear system notice explaining that live
   * Gemini CLI execution requires running the local Windows Electron desktop build.
   */
  public async sendMessage(input: SendMessageInput): Promise<ChatMessage> {
    const store = this.getStore(input.projectId);
    const list = store.messages.get(input.conversationId) ?? [];
    const now = new Date().toISOString();

    this.emitStreamEvent({
      type: 'status',
      projectId: input.projectId,
      conversationId: input.conversationId,
      text: 'Checking local Gemini CLI runtime...',
      timestamp: now,
    });

    const userMsg: ChatMessage = {
      id: `msg_${Math.random().toString(36).slice(2, 10)}`,
      conversationId: input.conversationId,
      role: 'user',
      category: 'discussion',
      content: input.prompt,
      referencedFiles: input.referencedFiles,
      toolEvents: [],
      createdAt: now,
    };
    list.push(userMsg);

    // Yield briefly so live activity transition is observable without fabricating fake AI steps
    await new Promise((resolve) => setTimeout(resolve, 260));

    this.emitStreamEvent({
      type: 'status',
      projectId: input.projectId,
      conversationId: input.conversationId,
      text: 'Browser Preview runtime detected — recording honest runtime notice.',
      timestamp: new Date().toISOString(),
    });

    const noticeMsg: ChatMessage = {
      id: `msg_${Math.random().toString(36).slice(2, 10)}`,
      conversationId: input.conversationId,
      role: 'system',
      category: 'system_notice',
      content:
        'Local Gemini CLI is unavailable in Browser Preview.\n\nThis workspace does not simulate AI agent responses when the local Gemini CLI process is unreachable. Run the Electron desktop build on Windows (see Desktop Setup) so `LocalGeminiCliAdapter` can spawn your authenticated `gemini` executable against this project.\n\nYou can still test the full Approval Gate, side-by-side Monaco Diff Viewer, pre-change snapshots, Git workflow, and task rollback using the staged proposal in the Approvals panel.',
      referencedFiles: [],
      toolEvents: [],
      createdAt: new Date(Date.now() + 20).toISOString(),
    };
    list.push(noticeMsg);
    store.messages.set(input.conversationId, list);

    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId: input.projectId,
      eventType: 'agent_task',
      actor: 'system',
      summary: 'Skipped live Gemini CLI invocation in Browser Preview mode (requires Electron desktop runtime)',
      result: 'info',
      timestamp: now,
    });

    this.persistState();
    this.emitStreamEvent({
      type: 'done',
      projectId: input.projectId,
      conversationId: input.conversationId,
      text: 'Browser Preview runtime notice recorded.',
      timestamp: new Date().toISOString(),
    });
    return noticeMsg;
  }

  public async cancelActiveTask(): Promise<void> {
    // No active OS child process in browser preview
  }

  public async listApprovalBatches(projectId: string): Promise<ApprovalBatch[]> {
    const store = this.getStore(projectId);
    const rawBatches = store.approvalBatches.map((b) => ({
      ...b,
      operations: b.operations.map((op) => ({ ...op })),
    }));
    const restoreEvents: RecoveryAuditEvent[] = store.activityLogs
      .filter((l) => l.eventType === 'restore_executed' && l.result === 'success')
      .map((l) => ({
        id: l.id,
        taskId: l.taskId,
        targetPath: l.targetPath ?? null,
        details: l.details ?? null,
        result: l.result,
        timestamp: l.timestamp,
      }));
    const rolledBackTaskIds = new Set(
      store.gitCheckpoints.filter((c) => Boolean(c.restoredAt)).map((c) => c.taskId),
    );
    return deriveApprovalBatchesWithRecoveryState(rawBatches, restoreEvents, rolledBackTaskIds);
  }

  public async decideApprovalOperation(operationId: string, decision: 'approve' | 'reject'): Promise<ApprovalBatch> {
    for (const store of this.stores.values()) {
      for (const batch of store.approvalBatches) {
        const op = batch.operations.find((o) => o.id === operationId);
        if (!op) continue;
        await this.applyDecisionToOp(store, batch, op, decision);
        this.recomputeBatchStatus(batch);
        this.persistState();
        return { ...batch, operations: batch.operations.map((o) => ({ ...o })) };
      }
    }
    throw new Error(`Approval operation not found: ${operationId}`);
  }

  public async decideApprovalBatch(batchId: string, decision: 'approve' | 'reject'): Promise<ApprovalBatch> {
    for (const store of this.stores.values()) {
      const batch = store.approvalBatches.find((b) => b.id === batchId);
      if (!batch) continue;
      for (const op of batch.operations) {
        if (op.status === 'pending') {
          await this.applyDecisionToOp(store, batch, op, decision);
        }
      }
      this.recomputeBatchStatus(batch);
      this.persistState();
      return { ...batch, operations: batch.operations.map((o) => ({ ...o })) };
    }
    throw new Error(`Approval batch not found: ${batchId}`);
  }

  private async applyDecisionToOp(
    store: PreviewProjectStore,
    batch: ApprovalBatch,
    op: ApprovalBatch['operations'][number],
    decision: 'approve' | 'reject',
  ): Promise<void> {
    const now = new Date().toISOString();
    op.decidedAt = now;

    if (decision === 'reject') {
      op.status = 'rejected';
      store.activityLogs.unshift({
        id: `act_${Math.random().toString(36).slice(2, 10)}`,
        taskId: op.taskId,
        projectId: op.projectId,
        eventType: 'approval_rejected',
        actor: 'user',
        summary: `Rejected ${op.operationType} on ${op.targetPath}`,
        targetPath: op.targetPath,
        result: 'rejected',
        timestamp: now,
      });
      return;
    }

    // Create non-destructive Git checkpoint once per task
    if (store.gitState.isRepository && !store.gitCheckpoints.some((c) => c.taskId === op.taskId)) {
      const ckpt: GitCheckpointRecord = {
        id: `ckpt_${Math.random().toString(36).slice(2, 10)}`,
        taskId: op.taskId,
        projectId: op.projectId,
        branchName: store.gitState.currentBranch ?? 'main',
        headCommit: store.gitState.commits[0]?.shortHash ?? 'HEAD',
        checkpointRef: `refs/gamedev-ai/checkpoints/${op.taskId}`,
        hadUncommittedUserChanges: store.gitState.changedFiles.some((f) => f.origin === 'user'),
        affectedFiles: batch.operations.map((o) => o.targetPath),
        summary: batch.title,
        createdAt: now,
        restoredAt: null,
      };
      store.gitCheckpoints.unshift(ckpt);
    }

    // Capture standalone pre-change snapshot
    const existing = store.files.get(op.targetPath);
    const snap: FileSnapshotRecord = {
      id: `snap_${Math.random().toString(36).slice(2, 10)}`,
      taskId: op.taskId,
      projectId: op.projectId,
      relativePath: op.targetPath,
      existedBefore: Boolean(existing),
      beforeContent: existing ? existing.content : null,
      beforeSha256: existing ? await computeBrowserSha256(existing.content) : null,
      afterSha256: op.afterContent !== null ? await computeBrowserSha256(op.afterContent) : null,
      createdAt: now,
    };
    store.snapshots.unshift(snap);
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: op.taskId,
      projectId: op.projectId,
      eventType: 'snapshot_created',
      actor: 'snapshot',
      summary: `Captured pre-change snapshot for ${op.targetPath}`,
      targetPath: op.targetPath,
      result: 'success',
      timestamp: now,
    });

    // Apply approved mutation
    if (op.operationType === 'file_delete') {
      store.files.delete(op.targetPath);
      this.upsertGitChangedFile(store, op.targetPath, 'D', 'agent');
    } else {
      const nextContent = op.afterContent ?? '';
      store.files.set(op.targetPath, {
        content: nextContent,
        isBinary: false,
        sizeBytes: nextContent.length,
        modifiedAt: now,
        modifiedByAgent: true,
      });
      this.upsertGitChangedFile(store, op.targetPath, existing ? 'M' : 'A', 'agent');
    }

    op.status = 'applied';
    this.recomputeEngineSummary(store);
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: op.taskId,
      projectId: op.projectId,
      eventType: 'approval_approved',
      actor: 'agent',
      summary: `Applied approved ${op.operationType}: ${op.targetPath}`,
      targetPath: op.targetPath,
      result: 'success',
      timestamp: now,
    });
  }

  private recomputeBatchStatus(batch: ApprovalBatch): void {
    batch.status = computeApprovalBatchStatus(batch.operations);
  }

  private recomputeEngineSummary(store: PreviewProjectStore): void {
    const paths = Array.from(store.files.keys());
    if (store.project.unitySummary) {
      let scriptCount = 0;
      let sceneCount = 0;
      let prefabCount = 0;
      let materialCount = 0;
      let scriptableObjectCount = 0;
      const asmdefFiles: string[] = [];
      for (const p of paths) {
        const lower = p.toLowerCase();
        if (lower.endsWith('.cs')) scriptCount += 1;
        else if (lower.endsWith('.unity')) sceneCount += 1;
        else if (lower.endsWith('.prefab')) prefabCount += 1;
        else if (lower.endsWith('.mat')) materialCount += 1;
        else if (lower.endsWith('.asset')) scriptableObjectCount += 1;
        else if (lower.endsWith('.asmdef')) asmdefFiles.push(p);
      }
      store.project = {
        ...store.project,
        unitySummary: {
          ...store.project.unitySummary,
          scriptCount,
          sceneCount,
          prefabCount,
          materialCount,
          scriptableObjectCount,
          asmdefFiles,
        },
      };
    } else if (store.project.unrealSummary) {
      let cppSourceCount = 0;
      let contentAssetCount = 0;
      for (const p of paths) {
        const lower = p.toLowerCase();
        if (lower.endsWith('.cpp') || lower.endsWith('.h')) cppSourceCount += 1;
        else if (lower.endsWith('.uasset') || lower.endsWith('.umap')) contentAssetCount += 1;
      }
      store.project = {
        ...store.project,
        unrealSummary: {
          ...store.project.unrealSummary,
          cppSourceCount,
          contentAssetCount,
        },
      };
    }
  }

  private upsertGitChangedFile(
    store: PreviewProjectStore,
    relativePath: string,
    status: 'M' | 'A' | 'D' | 'R' | '?',
    origin: 'user' | 'agent',
  ): void {
    if (!store.gitState.isRepository) return;
    const idx = store.gitState.changedFiles.findIndex((f) => f.relativePath === relativePath);
    if (idx >= 0) {
      store.gitState.changedFiles[idx] = { relativePath, status, staged: false, origin };
    } else {
      store.gitState.changedFiles.unshift({ relativePath, status, staged: false, origin });
    }
  }

  public async getGitState(projectId: string): Promise<GitRepoState> {
    const g = this.getStore(projectId).gitState;
    const remoteEntry = g.remotes[0] ?? null;
    const remoteSync = g.remoteSync
      ? { ...g.remoteSync }
      : {
          remoteName: remoteEntry?.name ?? 'origin',
          remoteUrl: remoteEntry?.url ?? null,
          upstreamBranch: remoteEntry && g.currentBranch ? `${remoteEntry.name}/${g.currentBranch}` : null,
          reachable: Boolean(remoteEntry),
          ahead: 0,
          behind: 0,
          hasUpstream: Boolean(remoteEntry),
          lastFetchedAt: null,
          statusMessage: remoteEntry
            ? `Connected to ${remoteEntry.name} (Browser Preview).`
            : 'No Git remote configured. Connect a remote URL to enable Fetch, Pull, and Push.',
        };
    return {
      ...g,
      remotes: [...g.remotes],
      changedFiles: [...g.changedFiles],
      commits: [...g.commits],
      branches: [...g.branches],
      conflictFiles: [...g.conflictFiles],
      mergeInProgress: Boolean(g.mergeInProgress),
      remoteSync,
    };
  }

  public async initGitRepo(projectId: string): Promise<GitRepoState> {
    const store = this.getStore(projectId);
    store.gitState.isRepository = true;
    store.gitState.currentBranch = 'main';
    store.gitState.branches = [{ name: 'main', current: true, lastCommitHash: 'initial' }];
    store.gitState.remoteSync = {
      remoteName: 'origin',
      remoteUrl: null,
      upstreamBranch: null,
      reachable: false,
      ahead: 0,
      behind: 0,
      hasUpstream: false,
      lastFetchedAt: null,
      statusMessage: 'No Git remote configured. Connect a remote URL to enable Fetch, Pull, and Push.',
    };
    store.project.gitInitialized = true;
    store.project.gitBranch = 'main';
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: 'Initialized Git repository on branch main',
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
    return this.getGitState(projectId);
  }

  public async gitCommit(projectId: string, message: string, files?: string[]): Promise<GitRepoState> {
    const trimmed = message.trim();
    if (!trimmed) throw new Error('Commit message is required.');
    const store = this.getStore(projectId);
    if (store.gitState.changedFiles.length === 0) {
      throw new Error('Working tree is clean; nothing to commit.');
    }
    const targetSet = files && files.length > 0 ? new Set(files) : null;
    const filesToCommit = targetSet
      ? store.gitState.changedFiles.filter((f) => targetSet.has(f.relativePath))
      : store.gitState.changedFiles;
    if (filesToCommit.length === 0) {
      throw new Error('No selected files match current working tree changes.');
    }

    const now = new Date().toISOString();
    const hash = createVirtualCommitId(`${trimmed}-${now}`);
    const hasAgentChanges = filesToCommit.some((f) => f.origin === 'agent');
    store.gitState.commits.unshift({
      hash,
      shortHash: hash.slice(0, 7),
      author: 'Developer',
      date: now,
      message: trimmed,
      origin: hasAgentChanges ? 'agent' : 'user',
    });
    store.gitState.changedFiles = targetSet
      ? store.gitState.changedFiles.filter((f) => !targetSet.has(f.relativePath))
      : [];
    store.gitState.mergeInProgress = false;
    store.gitState.hasMergeConflicts = false;
    store.gitState.conflictFiles = [];
    if (store.gitState.remoteSync) {
      store.gitState.remoteSync.ahead += 1;
      store.gitState.remoteSync.statusMessage = store.gitState.remoteSync.upstreamBranch
        ? `${store.gitState.remoteSync.ahead} commit(s) ahead, ${store.gitState.remoteSync.behind} commit(s) behind ${store.gitState.remoteSync.upstreamBranch} (Browser Preview).`
        : `${store.gitState.remoteSync.ahead} local commit(s) ready to push (Browser Preview).`;
    }
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git commit (${hash.slice(0, 7)}): ${trimmed}`,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
    return this.getGitState(projectId);
  }

  public async gitCreateBranch(projectId: string, branchName: string, checkout: boolean): Promise<GitRepoState> {
    const clean = branchName.trim();
    if (!clean || clean.startsWith('-') || /\s/.test(clean)) {
      throw new Error('Invalid branch name.');
    }
    const store = this.getStore(projectId);
    if (store.gitState.branches.some((b) => b.name === clean)) {
      throw new Error(`Branch "${clean}" already exists.`);
    }
    const headHash = store.gitState.commits[0]?.shortHash ?? 'initial';
    if (checkout) {
      for (const b of store.gitState.branches) b.current = false;
      store.gitState.currentBranch = clean;
      store.project.gitBranch = clean;
    }
    store.gitState.branches.unshift({ name: clean, current: checkout, lastCommitHash: headHash });
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Created branch "${clean}"${checkout ? ' and checked out' : ''}`,
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
    return this.getGitState(projectId);
  }

  public async gitCheckoutBranch(projectId: string, branchName: string): Promise<GitRepoState> {
    const store = this.getStore(projectId);
    const target = store.gitState.branches.find((b) => b.name === branchName);
    if (!target) throw new Error(`Branch not found: ${branchName}`);
    for (const b of store.gitState.branches) b.current = b.name === branchName;
    store.gitState.currentBranch = branchName;
    store.project.gitBranch = branchName;
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Switched active branch to "${branchName}"`,
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
    return this.getGitState(projectId);
  }

  public async gitRevertCommit(projectId: string, commitHash: string): Promise<GitRepoState> {
    const store = this.getStore(projectId);
    const target = store.gitState.commits.find((c) => c.hash === commitHash || c.shortHash === commitHash);
    if (!target) throw new Error(`Commit not found: ${commitHash}`);
    const now = new Date().toISOString();
    const revertHash = createVirtualCommitId(`revert-${target.hash}-${now}`);
    store.gitState.commits.unshift({
      hash: revertHash,
      shortHash: revertHash.slice(0, 7),
      author: 'Developer',
      date: now,
      message: `Revert "${target.message}"`,
      origin: 'user',
    });
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Safely reverted commit ${target.shortHash} via new commit ${revertHash.slice(0, 7)}`,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
    return this.getGitState(projectId);
  }

  public async gitSetRemote(
    projectId: string,
    remoteName: string,
    remoteUrl: string,
  ): Promise<GitSyncOperationResult> {
    const cleanName = remoteName.trim() || 'origin';
    const cleanUrl = remoteUrl.trim().replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1***@');
    if (!cleanUrl || cleanUrl.startsWith('-')) {
      throw new Error('Enter a valid Git remote URL.');
    }
    const store = this.getStore(projectId);
    const existingIdx = store.gitState.remotes.findIndex((r) => r.name === cleanName);
    if (existingIdx >= 0) {
      store.gitState.remotes[existingIdx] = { name: cleanName, url: cleanUrl };
    } else {
      store.gitState.remotes.push({ name: cleanName, url: cleanUrl });
    }
    const branch = store.gitState.currentBranch ?? 'main';
    store.gitState.remoteSync = {
      remoteName: cleanName,
      remoteUrl: cleanUrl,
      upstreamBranch: `${cleanName}/${branch}`,
      reachable: true,
      ahead: store.gitState.remoteSync?.ahead ?? store.gitState.commits.length,
      behind: store.gitState.remoteSync?.behind ?? 0,
      hasUpstream: false,
      lastFetchedAt: new Date().toISOString(),
      statusMessage: `Connected remote "${cleanName}" (Browser Preview).`,
    };
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Configured Git remote "${cleanName}" (${cleanUrl})`,
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
    return {
      operation: 'set_remote',
      status: 'success',
      message: `Connected remote "${cleanName}" in Browser Preview. Real network Git operations run in Electron Desktop.`,
      repoState: await this.getGitState(projectId),
    };
  }

  public async gitFetch(projectId: string, remoteName = 'origin'): Promise<GitSyncOperationResult> {
    const store = this.getStore(projectId);
    const remote = store.gitState.remotes.find((r) => r.name === remoteName) ?? store.gitState.remotes[0];
    if (!remote) {
      return {
        operation: 'fetch',
        status: 'blocked',
        message: `Remote "${remoteName}" is not configured. Connect a remote URL first.`,
        repoState: await this.getGitState(projectId),
      };
    }
    const now = new Date().toISOString();
    const branch = store.gitState.currentBranch ?? 'main';
    const prev = store.gitState.remoteSync;
    const ahead = prev?.ahead ?? 0;
    const behind = prev?.behind ?? 0;
    store.gitState.remoteSync = {
      remoteName: remote.name,
      remoteUrl: remote.url,
      upstreamBranch: `${remote.name}/${branch}`,
      reachable: true,
      ahead,
      behind,
      hasUpstream: prev?.hasUpstream ?? true,
      lastFetchedAt: now,
      statusMessage:
        ahead === 0 && behind === 0
          ? `Up to date with ${remote.name}/${branch} (Browser Preview).`
          : `${ahead} commit(s) ahead, ${behind} commit(s) behind ${remote.name}/${branch} (Browser Preview).`,
    };
    this.persistState();
    return {
      operation: 'fetch',
      status: 'success',
      message: `Checked remote status for ${remote.name}/${branch} (Browser Preview).`,
      repoState: await this.getGitState(projectId),
    };
  }

  public async gitPull(
    projectId: string,
    options?: { remoteName?: string; approved?: boolean },
  ): Promise<GitSyncOperationResult> {
    if (!options?.approved) {
      throw new Error('Explicit user approval is required before running git pull.');
    }
    const store = this.getStore(projectId);
    const remoteName = options.remoteName ?? 'origin';
    const remote = store.gitState.remotes.find((r) => r.name === remoteName) ?? store.gitState.remotes[0];
    if (!remote) {
      return {
        operation: 'pull',
        status: 'blocked',
        message: `Remote "${remoteName}" is not configured.`,
        repoState: await this.getGitState(projectId),
      };
    }
    if (store.gitState.hasMergeConflicts || store.gitState.mergeInProgress) {
      return {
        operation: 'pull',
        status: 'conflict',
        message: 'Resolve existing merge conflicts or abort merge before pulling.',
        conflictFiles: [...store.gitState.conflictFiles],
        repoState: await this.getGitState(projectId),
      };
    }
    const now = new Date().toISOString();
    const branch = store.gitState.currentBranch ?? 'main';
    const behind = store.gitState.remoteSync?.behind ?? 0;
    const ckptRef = `refs/gamedev-ai/checkpoints/git_pull_${Date.now()}`;
    if (behind > 0) {
      store.gitCheckpoints.unshift({
        id: `ckpt_${Math.random().toString(36).slice(2, 10)}`,
        taskId: `git_pull_${Date.now()}`,
        projectId,
        branchName: branch,
        headCommit: store.gitState.commits[0]?.hash ?? 'initial',
        checkpointRef: ckptRef,
        hadUncommittedUserChanges: store.gitState.changedFiles.length > 0,
        affectedFiles: store.gitState.changedFiles.map((f) => f.relativePath),
        summary: `Pre-pull checkpoint before pulling ${remote.name}/${branch}`,
        createdAt: now,
        restoredAt: null,
      });
    }
    if (store.gitState.remoteSync) {
      store.gitState.remoteSync.behind = 0;
      store.gitState.remoteSync.lastFetchedAt = now;
      store.gitState.remoteSync.statusMessage =
        store.gitState.remoteSync.ahead === 0
          ? `Up to date with ${remote.name}/${branch} (Browser Preview).`
          : `${store.gitState.remoteSync.ahead} commit(s) ahead, 0 commit(s) behind ${remote.name}/${branch} (Browser Preview).`;
    }
    const message =
      behind === 0
        ? `Already up to date with ${remote.name}/${branch} (Browser Preview).`
        : `Pulled ${behind} commit(s) from ${remote.name}/${branch} after creating safety checkpoint (Browser Preview).`;
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git pull (${remote.name}): ${message}`,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
    return {
      operation: 'pull',
      status: behind === 0 ? 'up_to_date' : 'success',
      message,
      checkpointRef: behind > 0 ? ckptRef : null,
      repoState: await this.getGitState(projectId),
    };
  }

  public async gitPush(
    projectId: string,
    options?: { remoteName?: string; setUpstream?: boolean; approved?: boolean },
  ): Promise<GitSyncOperationResult> {
    if (!options?.approved) {
      throw new Error('Explicit user approval is required before running git push.');
    }
    const store = this.getStore(projectId);
    const remoteName = options.remoteName ?? 'origin';
    const remote = store.gitState.remotes.find((r) => r.name === remoteName) ?? store.gitState.remotes[0];
    if (!remote) {
      return {
        operation: 'push',
        status: 'blocked',
        message: `Remote "${remoteName}" is not configured.`,
        repoState: await this.getGitState(projectId),
      };
    }
    if (store.gitState.hasMergeConflicts || store.gitState.mergeInProgress) {
      return {
        operation: 'push',
        status: 'blocked',
        message: 'Cannot push while merge conflicts are unresolved.',
        conflictFiles: [...store.gitState.conflictFiles],
        repoState: await this.getGitState(projectId),
      };
    }
    const sync = store.gitState.remoteSync;
    if ((sync?.behind ?? 0) > 0) {
      return {
        operation: 'push',
        status: 'blocked',
        message: `Push blocked: local branch is ${sync?.behind} commit(s) behind ${sync?.upstreamBranch ?? remote.name}. Pull remote changes first.`,
        repoState: await this.getGitState(projectId),
      };
    }
    const branch = store.gitState.currentBranch ?? 'main';
    const ahead = sync?.ahead ?? 0;
    const hadUpstream = sync?.hasUpstream ?? false;
    if (hadUpstream && ahead === 0) {
      return {
        operation: 'push',
        status: 'up_to_date',
        message: `Nothing to push: "${branch}" is already up to date with ${remote.name}/${branch} (Browser Preview).`,
        repoState: await this.getGitState(projectId),
      };
    }
    const now = new Date().toISOString();
    store.gitState.remoteSync = {
      remoteName: remote.name,
      remoteUrl: remote.url,
      upstreamBranch: `${remote.name}/${branch}`,
      reachable: true,
      ahead: 0,
      behind: 0,
      hasUpstream: true,
      lastFetchedAt: now,
      statusMessage: `Up to date with ${remote.name}/${branch} (Browser Preview).`,
    };
    const message = `Pushed ${ahead > 0 ? `${ahead} commit(s) on ` : ''}"${branch}" to ${remote.name}/${branch} (Browser Preview — real network push runs in Electron Desktop).`;
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: `Approved Git push (${remote.name}): ${message}`,
      result: 'success',
      timestamp: now,
    });
    this.persistState();
    return {
      operation: 'push',
      status: 'success',
      message,
      repoState: await this.getGitState(projectId),
    };
  }

  public async gitMarkConflictResolved(projectId: string, relativePath: string): Promise<GitSyncOperationResult> {
    const store = this.getStore(projectId);
    const vf = store.files.get(relativePath);
    if (vf && (/^<<<<<<<\s/m.test(vf.content) || /^=======\s*$/m.test(vf.content) || /^>>>>>>>\s/m.test(vf.content))) {
      return {
        operation: 'mark_resolved',
        status: 'blocked',
        message: `"${relativePath}" still contains Git conflict markers. Remove them in the editor before marking resolved.`,
        conflictFiles: [...store.gitState.conflictFiles],
        repoState: await this.getGitState(projectId),
      };
    }
    store.gitState.conflictFiles = store.gitState.conflictFiles.filter((f) => f !== relativePath);
    store.gitState.hasMergeConflicts = store.gitState.conflictFiles.length > 0;
    store.gitState.changedFiles = store.gitState.changedFiles.map((f) =>
      f.relativePath === relativePath ? { ...f, status: 'M', staged: true } : f,
    );
    const remaining = store.gitState.conflictFiles.length;
    const message =
      remaining === 0
        ? `Marked "${relativePath}" resolved. All conflicts resolved — commit to finish the merge.`
        : `Marked "${relativePath}" resolved. ${remaining} conflicted file(s) remaining.`;
    this.persistState();
    return {
      operation: 'mark_resolved',
      status: 'success',
      message,
      conflictFiles: [...store.gitState.conflictFiles],
      repoState: await this.getGitState(projectId),
    };
  }

  public async gitAbortMerge(projectId: string, approved?: boolean): Promise<GitSyncOperationResult> {
    if (!approved) {
      throw new Error('Explicit user approval is required before aborting a merge.');
    }
    const store = this.getStore(projectId);
    if (!store.gitState.mergeInProgress && !store.gitState.hasMergeConflicts) {
      return {
        operation: 'abort_merge',
        status: 'blocked',
        message: 'No active merge is in progress.',
        repoState: await this.getGitState(projectId),
      };
    }
    store.gitState.mergeInProgress = false;
    store.gitState.hasMergeConflicts = false;
    store.gitState.conflictFiles = [];
    store.gitState.changedFiles = store.gitState.changedFiles.filter((f) => f.status !== 'U');
    store.activityLogs.unshift({
      id: `act_${Math.random().toString(36).slice(2, 10)}`,
      taskId: null,
      projectId,
      eventType: 'git_operation',
      actor: 'user',
      summary: 'Approved Git merge abort: restored pre-merge state',
      result: 'success',
      timestamp: new Date().toISOString(),
    });
    this.persistState();
    return {
      operation: 'abort_merge',
      status: 'success',
      message: 'Merge aborted safely.',
      repoState: await this.getGitState(projectId),
    };
  }

  public async listActivityLogs(projectId: string): Promise<ActivityLogEntry[]> {
    return [...this.getStore(projectId).activityLogs];
  }

  public async listSnapshots(projectId: string): Promise<FileSnapshotRecord[]> {
    return [...this.getStore(projectId).snapshots];
  }

  public async listGitCheckpoints(projectId: string): Promise<GitCheckpointRecord[]> {
    return [...this.getStore(projectId).gitCheckpoints];
  }

  public async restoreFileSnapshot(snapshotId: string): Promise<{ restoredPath: string; logEntry: ActivityLogEntry }> {
    for (const store of this.stores.values()) {
      const snap = store.snapshots.find((s) => s.id === snapshotId);
      if (!snap) continue;
      const now = new Date().toISOString();
      if (!snap.existedBefore) {
        store.files.delete(snap.relativePath);
        store.gitState.changedFiles = store.gitState.changedFiles.filter((f) => f.relativePath !== snap.relativePath);
      } else {
        const content = snap.beforeContent ?? '';
        store.files.set(snap.relativePath, {
          content,
          isBinary: false,
          sizeBytes: content.length,
          modifiedAt: now,
          modifiedByAgent: false,
        });
        store.gitState.changedFiles = store.gitState.changedFiles.filter((f) => f.relativePath !== snap.relativePath);
      }
      this.recomputeEngineSummary(store);
      const logEntry: ActivityLogEntry = {
        id: `act_${Math.random().toString(36).slice(2, 10)}`,
        taskId: snap.taskId,
        projectId: snap.projectId,
        eventType: 'restore_executed',
        actor: 'user',
        summary: snap.existedBefore
          ? `Restored ${snap.relativePath} from snapshot ${snap.id.slice(0, 12)}`
          : `Removed agent-created file ${snap.relativePath} via snapshot ${snap.id.slice(0, 12)}`,
        targetPath: snap.relativePath,
        result: 'success',
        timestamp: now,
      };
      store.activityLogs.unshift(logEntry);
      this.persistState();
      return { restoredPath: snap.relativePath, logEntry };
    }
    throw new Error(`Snapshot not found: ${snapshotId}`);
  }

  public async restoreTaskRollback(taskId: string): Promise<{ restoredCount: number; logEntry: ActivityLogEntry }> {
    for (const store of this.stores.values()) {
      const taskSnaps = store.snapshots.filter((s) => s.taskId === taskId);
      if (taskSnaps.length === 0) continue;
      const now = new Date().toISOString();
      for (const snap of taskSnaps) {
        if (!snap.existedBefore) {
          store.files.delete(snap.relativePath);
        } else {
          const content = snap.beforeContent ?? '';
          store.files.set(snap.relativePath, {
            content,
            isBinary: false,
            sizeBytes: content.length,
            modifiedAt: now,
            modifiedByAgent: false,
          });
        }
        store.gitState.changedFiles = store.gitState.changedFiles.filter((f) => f.relativePath !== snap.relativePath);
      }
      this.recomputeEngineSummary(store);
      const ckpt = store.gitCheckpoints.find((c) => c.taskId === taskId);
      if (ckpt) ckpt.restoredAt = now;

      const logEntry: ActivityLogEntry = {
        id: `act_${Math.random().toString(36).slice(2, 10)}`,
        taskId,
        projectId: store.project.id,
        eventType: 'restore_executed',
        actor: 'user',
        summary: `Rolled back task ${taskId} (${taskSnaps.length} file${taskSnaps.length === 1 ? '' : 's'} restored)`,
        result: 'success',
        details: taskSnaps.map((s) => s.relativePath).join(', '),
        timestamp: now,
      };
      store.activityLogs.unshift(logEntry);
      this.persistState();
      return { restoredCount: taskSnaps.length, logEntry };
    }
    throw new Error(`No snapshots found for task ${taskId}`);
  }

  // --- Multi-Agent Team Collaboration (Persistent SQLite Express Hub API) ---

  private workspaceSessionToken: string | null = null;
  private workspaceSessionPromise: Promise<string | null> | null = null;

  private async ensureWorkspaceSessionToken(forceRefresh = false): Promise<string | null> {
    if (!forceRefresh && this.workspaceSessionToken) {
      return this.workspaceSessionToken;
    }
    if (forceRefresh) {
      this.workspaceSessionToken = null;
    }
    if (this.workspaceSessionPromise) {
      return this.workspaceSessionPromise;
    }
    this.workspaceSessionPromise = (async () => {
      try {
        const res = await fetch('/api/auth/workspace-session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        if (!res.ok) return null;
        const data = (await res.json().catch(() => ({}))) as { sessionToken?: string };
        if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
          this.workspaceSessionToken = data.sessionToken.trim();
          return this.workspaceSessionToken;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.workspaceSessionPromise = null;
      }
    })();
    return this.workspaceSessionPromise;
  }

  private async buildApiAuthHeaders(method?: string, forceRefreshSession = false): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    const bearer = await getFreshAuthBearerHeader().catch(() => ({}) as Record<string, string>);
    if (bearer.Authorization) {
      headers['Authorization'] = bearer.Authorization;
      return headers;
    }
    const normalizedMethod = (method || 'GET').toUpperCase();
    if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
      const sessionToken = await this.ensureWorkspaceSessionToken(forceRefreshSession);
      if (sessionToken) {
        headers['X-Workspace-Session'] = sessionToken;
      }
    }
    return headers;
  }

  private async requestTeamApi<T>(url: string, init?: RequestInit, retried = false): Promise<T> {
    const authHeaders = await this.buildApiAuthHeaders(init?.method, retried);
    const res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (res.status === 401 && !retried && (data.code === 'INVALID_SESSION' || data.code === 'AUTHENTICATION_REQUIRED')) {
      const refreshed = await this.ensureWorkspaceSessionToken(true);
      if (refreshed) {
        return this.requestTeamApi<T>(url, init, true);
      }
    }
    if (!res.ok) {
      const err = new Error(data.error || `Team hub request failed (${res.status})`) as Error & {
        status?: number;
        code?: string;
      };
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data as T;
  }

  public async getTeamWorkspace(projectId: string): Promise<TeamWorkspaceSnapshot> {
    const encodedId = encodeURIComponent(projectId);
    try {
      return await this.requestTeamApi<TeamWorkspaceSnapshot>(`/api/team/workspace/${encodedId}`);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const code = (err as { code?: string })?.code;
      if (status !== 404 && code !== 'TEAM_WORKSPACE_NOT_INITIALIZED') {
        throw err;
      }
      const project = this.stores.get(projectId)?.project;
      return this.requestTeamApi<TeamWorkspaceSnapshot>(`/api/team/workspace/${encodedId}/init`, {
        method: 'POST',
        body: JSON.stringify({
          projectName: project?.name,
          engineType: project?.engineType,
          defaultBranch: project?.gitBranch,
        }),
      });
    }
  }

  public async createTeam(input: CreateTeamInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/teams', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async updateTeamHosting(input: UpdateTeamHostingInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/hosting', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  public async addTeamMember(input: AddTeamMemberInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/members', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async updateTeamMember(input: UpdateTeamMemberInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/members', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  public async removeTeamMember(teamId: string, memberId: string, actorMemberId: string): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/members', {
      method: 'DELETE',
      body: JSON.stringify({ teamId, memberId, actorMemberId }),
    });
  }

  public async setFileClaim(input: SetFileClaimInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/claims', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createSharedKnowledge(input: CreateKnowledgeInput): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/knowledge', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async togglePinKnowledge(teamId: string, entryId: string, actorMemberId: string): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/knowledge/pin', {
      method: 'POST',
      body: JSON.stringify({ teamId, entryId, actorMemberId }),
    });
  }

  public async deleteSharedKnowledge(teamId: string, entryId: string, actorMemberId: string): Promise<TeamWorkspaceSnapshot> {
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/knowledge', {
      method: 'DELETE',
      body: JSON.stringify({ teamId, entryId, actorMemberId }),
    });
  }

  public async runTeamSync(input: RunTeamSyncInput): Promise<TeamWorkspaceSnapshot> {
    const store = this.stores.get(input.projectId);
    const pendingApprovalPaths =
      input.pendingApprovalPaths ??
      store?.approvalBatches.flatMap((b) => b.operations.filter((o) => o.status === 'pending').map((o) => o.targetPath)) ??
      [];
    return this.requestTeamApi<TeamWorkspaceSnapshot>('/api/team/sync', {
      method: 'POST',
      body: JSON.stringify({ ...input, pendingApprovalPaths }),
    });
  }

  // --- Deterministic Agent Execution Framework (Persistent SQLite Express Hub API) ---
  private taskProjectMap = new Map<string, string>();
  private lastActiveExecutionProjectId: string | null = null;

  private exportProjectTextFiles(projectId: string): Record<string, string> {
    const store = this.stores.get(projectId);
    if (!store) return {};
    const out: Record<string, string> = {};
    for (const [relPath, file] of store.files.entries()) {
      if (!file.isBinary) {
        out[relPath] = file.content;
      }
    }
    return out;
  }

  private applyUpdatedVirtualFiles(projectId: string, updated?: Record<string, string>): void {
    if (!updated) return;
    const store = this.stores.get(projectId);
    if (!store) return;
    const now = new Date().toISOString();

    for (const [relPath, file] of Array.from(store.files.entries())) {
      if (!file.isBinary && !(relPath in updated)) {
        store.files.delete(relPath);
        this.upsertGitChangedFile(store, relPath, 'D', 'agent');
      }
    }

    for (const [relPath, content] of Object.entries(updated)) {
      const existing = store.files.get(relPath);
      if (!existing || existing.content !== content) {
        store.files.set(relPath, {
          content,
          isBinary: false,
          sizeBytes: content.length,
          modifiedAt: now,
          modifiedByAgent: true,
        });
        this.upsertGitChangedFile(store, relPath, existing ? 'M' : 'A', 'agent');
      }
    }
    this.recomputeEngineSummary(store);
    this.persistState();
  }

  public async getExecutionWorkspace(projectId: string): Promise<ExecutionWorkspaceSnapshot> {
    this.lastActiveExecutionProjectId = projectId;
    const ws = await this.requestTeamApi<ExecutionWorkspaceSnapshot>(
      `/api/execution/workspace/${encodeURIComponent(projectId)}`,
    );
    for (const item of ws.tasks) {
      this.taskProjectMap.set(item.task.id, item.task.projectId);
    }
    return ws;
  }

  public async setProjectExecutionMode(projectId: string, mode: ExecutionMode): Promise<ExecutionWorkspaceSnapshot> {
    this.lastActiveExecutionProjectId = projectId;
    return this.requestTeamApi<ExecutionWorkspaceSnapshot>('/api/execution/mode', {
      method: 'POST',
      body: JSON.stringify({ projectId, mode }),
    });
  }

  public async createExecutionTask(input: CreateExecutionTaskInput): Promise<ExecutionTaskDetail> {
    this.lastActiveExecutionProjectId = input.projectId;
    const virtualFiles = input.virtualFiles ?? this.exportProjectTextFiles(input.projectId);
    const detail = await this.requestTeamApi<ExecutionTaskDetail>('/api/execution/tasks', {
      method: 'POST',
      body: JSON.stringify({ ...input, virtualFiles }),
    });
    this.taskProjectMap.set(detail.task.id, detail.task.projectId);
    return detail;
  }

  public async approveExecutionPlan(input: ApproveExecutionPlanInput): Promise<ExecutionTaskDetail> {
    return this.requestTeamApi<ExecutionTaskDetail>('/api/execution/tasks/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async executeExecutionTask(input: ExecuteExecutionTaskInput): Promise<ExecutionTaskDetail> {
    const projectId = this.resolveProjectIdForTask(input.taskId);
    const virtualFiles = input.virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    const detail = await this.requestTeamApi<ExecutionTaskDetail>('/api/execution/tasks/execute', {
      method: 'POST',
      body: JSON.stringify({ ...input, virtualFiles }),
    });
    this.taskProjectMap.set(detail.task.id, detail.task.projectId);
    this.applyUpdatedVirtualFiles(detail.task.projectId, detail.updatedVirtualFiles);
    return detail;
  }

  public async revalidateExecutionTask(input: RevalidateExecutionTaskInput): Promise<ExecutionTaskDetail> {
    const projectId = this.resolveProjectIdForTask(input.taskId);
    const virtualFiles = input.virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    return this.requestTeamApi<ExecutionTaskDetail>('/api/execution/tasks/revalidate', {
      method: 'POST',
      body: JSON.stringify({ ...input, virtualFiles }),
    });
  }

  public async rollbackExecutionTask(input: RollbackExecutionTaskInput): Promise<ExecutionRollbackResult> {
    const projectId = this.resolveProjectIdForTask(input.taskId);
    const virtualFiles = input.virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    const result = await this.requestTeamApi<ExecutionRollbackResult>('/api/execution/tasks/rollback', {
      method: 'POST',
      body: JSON.stringify({ ...input, virtualFiles }),
    });
    this.applyUpdatedVirtualFiles(result.task.projectId, result.updatedVirtualFiles);
    return result;
  }

  public async replayExecutionTask(input: ReplayExecutionTaskInput): Promise<ExecutionReplayResult> {
    const projectId = this.resolveProjectIdForTask(input.sourceTaskId);
    const virtualFiles = input.virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    const result = await this.requestTeamApi<ExecutionReplayResult>('/api/execution/tasks/replay', {
      method: 'POST',
      body: JSON.stringify({ ...input, virtualFiles }),
    });
    this.taskProjectMap.set(result.replayedTask.task.id, result.replayedTask.task.projectId);
    this.applyUpdatedVirtualFiles(result.replayedTask.task.projectId, result.updatedVirtualFiles);
    return result;
  }

  public async cancelExecutionTask(input: CancelExecutionTaskInput): Promise<ExecutionTaskDetail> {
    return this.requestTeamApi<ExecutionTaskDetail>('/api/execution/tasks/cancel', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async listExecutionProviders(): Promise<ProviderHealthReport[]> {
    return this.requestTeamApi<ProviderHealthReport[]>('/api/execution/providers');
  }

  public async setDefaultExecutionProvider(
    projectId: string,
    providerId: ExecutionProviderId,
  ): Promise<ExecutionWorkspaceSnapshot> {
    this.lastActiveExecutionProjectId = projectId;
    return this.requestTeamApi<ExecutionWorkspaceSnapshot>('/api/execution/provider', {
      method: 'POST',
      body: JSON.stringify({ projectId, providerId }),
    });
  }

  public async listManagedWorktrees(projectId: string): Promise<{
    worktrees: ManagedWorktreeRecord[];
    conflicts: WorktreeConflictWarning[];
  }> {
    return this.requestTeamApi<{
      worktrees: ManagedWorktreeRecord[];
      conflicts: WorktreeConflictWarning[];
    }>(`/api/execution/worktrees/${encodeURIComponent(projectId)}`);
  }

  public async createManagedWorktree(input: CreateWorktreeInput): Promise<ManagedWorktreeRecord> {
    return this.requestTeamApi<ManagedWorktreeRecord>('/api/execution/worktrees', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async removeManagedWorktree(input: RemoveWorktreeInput): Promise<{
    removedWorktreeId: string;
    worktrees: ManagedWorktreeRecord[];
    conflicts: WorktreeConflictWarning[];
  }> {
    return this.requestTeamApi<{
      removedWorktreeId: string;
      worktrees: ManagedWorktreeRecord[];
      conflicts: WorktreeConflictWarning[];
    }>('/api/execution/worktrees', {
      method: 'DELETE',
      body: JSON.stringify(input),
    });
  }

  public async getOrcaDiagnostics(): Promise<OrcaDiagnosticsReport> {
    return this.requestTeamApi<OrcaDiagnosticsReport>('/api/execution/orca/diagnostics');
  }

  public async testOrcaConnection(): Promise<OrcaDiagnosticsReport> {
    return this.requestTeamApi<OrcaDiagnosticsReport>('/api/execution/orca/test', {
      method: 'POST',
    });
  }

  public async openOrcaApp(): Promise<{
    opened: boolean;
    message: string;
    diagnostics: OrcaDiagnosticsReport;
  }> {
    return this.requestTeamApi<{
      opened: boolean;
      message: string;
      diagnostics: OrcaDiagnosticsReport;
    }>('/api/execution/orca/open', {
      method: 'POST',
    });
  }

  public async switchTaskProvider(input: SwitchTaskProviderInput): Promise<SwitchTaskProviderResult> {
    const projectId = this.resolveProjectIdForTask(input.taskId);
    const virtualFiles = input.virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    const result = await this.requestTeamApi<SwitchTaskProviderResult>(
      `/api/execution/tasks/${encodeURIComponent(input.taskId)}/switch-provider`,
      {
        method: 'POST',
        body: JSON.stringify({ ...input, virtualFiles }),
      },
    );
    this.taskProjectMap.set(result.taskDetail.task.id, result.taskDetail.task.projectId);
    return result;
  }

  public async detectExternalChanges(
    taskId: string,
    virtualFiles?: Record<string, string>,
  ): Promise<ExternalChangeDetectionResult> {
    const projectId = this.resolveProjectIdForTask(taskId);
    const files = virtualFiles ?? (projectId ? this.exportProjectTextFiles(projectId) : undefined);
    return this.requestTeamApi<ExternalChangeDetectionResult>(
      `/api/execution/tasks/${encodeURIComponent(taskId)}/external-changes`,
      {
        method: 'POST',
        body: JSON.stringify({ taskId, virtualFiles: files }),
      },
    );
  }

  public async getArtDirectionWorkspace(projectId: string): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>(
      `/api/art-direction/${encodeURIComponent(projectId)}`,
    );
  }

  public async saveArtBibleDraft(input: SaveArtBibleDraftInput): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/bible/draft', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async approveArtBibleVersion(
    input: ApproveArtBibleVersionInput,
  ): Promise<{ workspace: ArtDirectionWorkspaceSnapshot; impactReport: ArtDirectionImpactReportRecord }> {
    return this.requestTeamApi<{
      workspace: ArtDirectionWorkspaceSnapshot;
      impactReport: ArtDirectionImpactReportRecord;
    }>('/api/art-direction/bible/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createReferenceAsset(input: CreateReferenceAssetInput): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/references', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async approveReferenceAsset(input: ApproveReferenceAssetInput): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/references/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async upsertCharacterProfile(input: UpsertCharacterProfileInput): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/characters', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async upsertArtDirectionProfile(
    input: UpsertArtDirectionProfileInput,
  ): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async saveAssetRecipe(input: SaveAssetRecipeInput): Promise<ArtDirectionWorkspaceSnapshot> {
    return this.requestTeamApi<ArtDirectionWorkspaceSnapshot>('/api/art-direction/recipes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async compileAssetContract(
    input: CompileAssetContractInput,
  ): Promise<{ contract: AssetProductionContractRecord; workspace: ArtDirectionWorkspaceSnapshot }> {
    return this.requestTeamApi<{
      contract: AssetProductionContractRecord;
      workspace: ArtDirectionWorkspaceSnapshot;
    }>('/api/art-direction/contracts/compile', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async approveAssetContract(
    input: ApproveAssetContractInput,
  ): Promise<{ contract: AssetProductionContractRecord; workspace: ArtDirectionWorkspaceSnapshot }> {
    return this.requestTeamApi<{
      contract: AssetProductionContractRecord;
      workspace: ArtDirectionWorkspaceSnapshot;
    }>('/api/art-direction/contracts/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async getAnimationStudioWorkspace(projectId: string): Promise<AnimationStudioWorkspaceSnapshot> {
    return this.requestTeamApi<AnimationStudioWorkspaceSnapshot>(
      `/api/animation/${encodeURIComponent(projectId)}`,
    );
  }

  public async createAnimationProject(input: CreateAnimationProjectInput): Promise<{
    animationProject: AnimationProjectRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createAnimationTask(input: CreateAnimationTaskInput): Promise<{
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    deduplicated: boolean;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async approveAnimationJob(input: ApproveAnimationJobInput): Promise<{
    task: AnimationTaskRecord;
    job: AnimationGenerationJobRecord;
    version: AnimationAssetVersionRecord | null;
    validationRun: VisualConsistencyRunRecord | null;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/jobs/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async cancelAnimationJob(input: CancelAnimationJobInput): Promise<{
    job: AnimationGenerationJobRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/jobs/cancel', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async replayAnimationProcessing(input: ReplayAnimationProcessingInput): Promise<{
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/versions/replay', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createAnimationFrameRevision(input: CreateFrameRevisionInput): Promise<{
    version: AnimationAssetVersionRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/versions/frame-revision', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async runVisualConsistencyValidation(input: RunVisualConsistencyInput): Promise<{
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/versions/validate', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async reviewAnimationVersion(input: ReviewAnimationVersionInput): Promise<{
    version: AnimationAssetVersionRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/versions/review', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async planUnityAssetImport(input: PlanUnityImportInput): Promise<{
    importRecord: UnityAssetImportRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/unity/plan', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async approveUnityAssetImport(input: ApproveUnityImportInput): Promise<{
    importRecord: UnityAssetImportRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/unity/approve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async rollbackUnityAssetImport(input: RollbackUnityImportInput): Promise<{
    record: UnityAssetImportRecord;
    restoredFiles: string[];
    deletedFiles: string[];
    preservedExternalEdits: string[];
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/unity/rollback', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async getAssetLineageManifest(projectId: string, assetVersionId: string): Promise<AssetLineageManifest> {
    return this.requestTeamApi<AssetLineageManifest>(
      `/api/animation/${encodeURIComponent(projectId)}/lineage/${encodeURIComponent(assetVersionId)}`,
    );
  }

  public async updateAnimationCostBudget(input: UpdateAnimationBudgetInput): Promise<{
    budget: AnimationCostBudgetRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/budget', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createSkeletalClipRevision(input: EditSkeletalClipRevisionInput): Promise<{
    version: AnimationAssetVersionRecord;
    rig: Skeletal2DRigRecord;
    clip: Skeletal2DClipRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/skeletal/revisions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async createCharacter3DClipRevision(input: EditCharacter3DClipRevisionInput): Promise<{
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/character3d/revisions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async retargetCharacter3DClip(input: RetargetCharacter3DClipInput): Promise<{
    version: AnimationAssetVersionRecord;
    skeleton: Character3DSkeletonRecord;
    clip: Character3DMotionClipRecord;
    retargetingReport: Character3DRetargetingReport;
    validationRun: VisualConsistencyRunRecord;
    workspace: AnimationStudioWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/animation/character3d/retarget', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async getTokenEfficiencyWorkspace(
    projectId: string,
  ): Promise<import('../../shared/tokenTypes').TokenEfficiencyWorkspaceSnapshot> {
    return this.requestTeamApi(`/api/tokens/workspace/${encodeURIComponent(projectId)}`);
  }

  public async runTokenBenchmark(input: import('../../shared/tokenTypes').RunTokenBenchmarkInput): Promise<{
    baselineRun: import('../../shared/tokenTypes').TokenBenchmarkRunRecord | null;
    optimizedRun: import('../../shared/tokenTypes').TokenBenchmarkRunRecord | null;
    comparison: import('../../shared/tokenTypes').BenchmarkComparisonReport | null;
    workspace: import('../../shared/tokenTypes').TokenEfficiencyWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/tokens/benchmark/run', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async compareTokenBenchmarkRuns(
    baselineRunId: string,
    optimizedRunId: string,
  ): Promise<import('../../shared/tokenTypes').BenchmarkComparisonReport> {
    return this.requestTeamApi('/api/tokens/benchmark/compare', {
      method: 'POST',
      body: JSON.stringify({ baselineRunId, optimizedRunId }),
    });
  }

  public async previewContextEngineering(
    input: import('../../shared/tokenTypes').PreviewContextEngineeringInput,
  ): Promise<import('../../shared/tokenTypes').PreviewContextEngineeringResult> {
    return this.requestTeamApi('/api/tokens/context/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async updateTokenBudgetPolicy(
    input: import('../../shared/tokenTypes').UpdateTokenBudgetPolicyInput,
  ): Promise<{
    policy: import('../../shared/tokenTypes').TokenBudgetPolicyRecord;
    workspace: import('../../shared/tokenTypes').TokenEfficiencyWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/tokens/budget', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async exportTokenBenchmarkReport(
    projectId: string,
    format: 'json' | 'markdown',
  ): Promise<{ filename: string; mimeType: string; content: string }> {
    return this.requestTeamApi('/api/tokens/export', {
      method: 'POST',
      body: JSON.stringify({ projectId, format }),
    });
  }

  // --- Native Unity CLI & Optional Unity Pipeline Integration (Browser Preview) ---

  public async getUnityWorkspace(projectId: string): Promise<import('../../shared/unityTypes').UnityWorkspaceSnapshot> {
    const store = this.getStore(projectId);
    const versionFile = store.files.get('ProjectSettings/ProjectVersion.txt')?.content ?? '';
    const manifestFile = store.files.get('Packages/manifest.json')?.content ?? '';
    const versionMatch = versionFile.match(/m_EditorVersion:\s*([^\r\n]+)/);
    const revMatch = versionFile.match(/m_EditorVersionWithRevision:\s*[^\r\n(]+\(([^)]+)\)/);
    const requiredUnityVersion = versionMatch ? versionMatch[1].trim() : store.project.engineType === 'unity' ? store.project.engineVersion : null;
    const major = requiredUnityVersion ? Number.parseInt(requiredUnityVersion.split('.')[0] ?? '0', 10) : 0;
    const supportsPipelineByEditorVersion = !Number.isNaN(major) && major >= 6000;

    let pipelinePackageInstalled = false;
    let pipelinePackageVersion: string | null = null;
    if (manifestFile) {
      try {
        const parsed = JSON.parse(manifestFile) as { dependencies?: Record<string, string> };
        const dep = parsed.dependencies?.['com.unity.pipeline'];
        if (typeof dep === 'string') {
          pipelinePackageInstalled = true;
          pipelinePackageVersion = dep;
        }
      } catch {
        // Ignore malformed JSON in preview
      }
    }

    const isUnityProject =
      store.project.engineType === 'unity' ||
      Boolean(versionFile) ||
      Array.from(store.files.keys()).some((k) => k.startsWith('Assets/'));

    const projectInspection: import('../../shared/unityTypes').UnityProjectInspection = {
      isUnityProject,
      projectRoot: store.project.rootPath,
      accessible: true,
      hasAssetsDir: Array.from(store.files.keys()).some((k) => k.startsWith('Assets/')),
      hasProjectSettingsDir: Array.from(store.files.keys()).some((k) => k.startsWith('ProjectSettings/')),
      hasProjectVersionFile: Boolean(versionFile),
      requiredUnityVersion,
      revisionHash: revMatch ? revMatch[1].trim() : null,
      hasPackagesManifest: Boolean(manifestFile),
      pipelinePackageInstalled,
      pipelinePackageVersion,
      supportsPipelineByEditorVersion,
      matchingInstalledEditor: null,
      compatibilityStatus: isUnityProject ? 'no_editors_installed' : 'not_a_unity_project',
      compatibilitySummary: isUnityProject
        ? `Browser Preview inspected virtual Unity project (${requiredUnityVersion ?? 'version unknown'}). Local Unity CLI and Unity Editors are only executed in the Windows 11 Electron Desktop app.`
        : 'Active project is not detected as a Unity project.',
      missingDependencies: ['Official Unity CLI (`unity`) — Desktop runtime required'],
      issues: isUnityProject
        ? ['Browser Preview cannot spawn local `unity.exe` processes. Run GameDev AI Workspace Desktop on Windows 11 for real Unity CLI detection, builds, tests, and localhost Pipeline sessions.']
        : [],
    };

    const diagnostics: import('../../shared/unityTypes').UnityCliDiagnosticsReport = {
      checkedAt: new Date().toISOString(),
      runtime: 'browser-preview',
      detected: false,
      executablePath: null,
      installationSource: 'none',
      cliVersion: null,
      experimentalNotice:
        'Official Unity CLI is experimental and under active development by Unity. GameDev AI Workspace discovers supported commands dynamically from the installed CLI binary and enforces explicit approval before builds, installs, or Editor actions.',
      unityHubDetected: false,
      unityHubPath: null,
      installedEditors: [],
      availableReleases: [],
      auth: {
        status: 'unavailable',
        summary: 'Local Unity CLI authentication can only be inspected inside the Desktop runtime.',
        licenseStatus: 'unavailable',
        licenseSummary: 'Local Unity license status can only be inspected inside the Desktop runtime.',
      },
      commandManifest: null,
      projectInspection,
      pipelineStatus: {
        available: false,
        installedInProject: pipelinePackageInstalled,
        packageName: 'com.unity.pipeline',
        packageVersion: pipelinePackageVersion,
        editorVersionEligible: supportsPipelineByEditorVersion,
        requiredEditorMinimum: '6000.0 (Unity 6.0+)',
        runningInstances: [],
        connectedInstance: null,
        localhostOnlyVerified: false,
        scriptEvalEnabled: false,
        securityNotice:
          'Unity Pipeline commands run with local user privileges. GameDev AI Workspace requires Pipeline package 0.8.0+, enforces independent localhost-only (127.0.0.1) verification, never exposes tokens to the UI, permanently blocks `script eval`, and never enables Pipeline in production Player builds.',
        availableCommands: [],
        issues: [
          'Official Unity CLI (`unity`) is only available in the Desktop runtime.',
          'Localhost endpoint verification is unavailable in Browser Preview (`UNVERIFIED`).',
          ...(supportsPipelineByEditorVersion
            ? []
            : [`Unity Pipeline requires Unity 6.0+ (6000.0+); project specifies ${requiredUnityVersion ?? 'unknown'}.`]),
        ],
      },
      missingDependencies: ['Official Unity CLI (`unity`) — Desktop runtime required'],
      installGuidance: [
        '1. Open GameDev AI Workspace Desktop on Windows 11 (or install Unity Hub 3.16+ / official standalone Unity CLI).',
        '2. Verify `unity --version` succeeds in PowerShell or Command Prompt (do not confuse with legacy Unity Hub CLI).',
        '3. Click "Refresh Unity Diagnostics" in Execution → Unity CLI to inspect installed Editors, modules, builds, and tests.',
        '4. Optional: For Unity 6.0+ (6000.0+) live Editor automation, approve installing `com.unity.pipeline` (0.8.0+) with a pre-change `Packages/manifest.json` snapshot.',
      ],
      warnings: [
        'Running in Browser Preview: local Unity CLI process execution is intentionally disabled rather than simulated.',
      ],
    };

    const buildProfiles: import('../../shared/unityTypes').UnityBuildProfileInfo[] = [
      { id: 'win64', name: 'Windows x64 (StandaloneWindows64)', target: 'StandaloneWindows64', isActive: true, requiredModuleId: 'windows-il2cpp', moduleInstalled: null },
      { id: 'linux64', name: 'Linux x64 (StandaloneLinux64)', target: 'StandaloneLinux64', isActive: false, requiredModuleId: 'linux-il2cpp', moduleInstalled: null },
      { id: 'webgl', name: 'WebGL', target: 'WebGL', isActive: false, requiredModuleId: 'webgl', moduleInstalled: null },
      { id: 'android', name: 'Android', target: 'Android', isActive: false, requiredModuleId: 'android', moduleInstalled: null },
    ];

    return {
      projectId,
      diagnostics,
      buildProfiles,
      recentJobs: [],
      activeJobId: null,
      pendingApprovals: [],
    };
  }

  public async refreshUnityDiagnostics(projectId: string): Promise<import('../../shared/unityTypes').UnityWorkspaceSnapshot> {
    return this.getUnityWorkspace(projectId);
  }

  public async listUnityModules(): Promise<import('../../shared/unityTypes').UnityModuleDescriptor[]> {
    return [];
  }

  private rejectUnityExecutionInPreview(action: string): never {
    throw new Error(
      `Cannot execute "${action}" in Browser Preview because the local official Unity CLI (\`unity\`) is only accessible in the Electron Desktop runtime. Open this project in GameDev AI Workspace Desktop on Windows 11 to run real Unity CLI operations.`,
    );
  }

  public async requestUnityApproval(): Promise<never> {
    this.rejectUnityExecutionInPreview('Request Unity Approval');
  }

  public async decideUnityApproval(): Promise<never> {
    this.rejectUnityExecutionInPreview('Decide Unity Approval');
  }

  public async revokeUnityApproval(): Promise<{ revoked: boolean }> {
    return { revoked: false };
  }

  public async openUnityProject(): Promise<never> {
    this.rejectUnityExecutionInPreview('Open Unity Project');
  }

  public async createLocalUnityProject(): Promise<never> {
    this.rejectUnityExecutionInPreview('Create Local Unity Project');
  }

  public async installUnityEditor(): Promise<never> {
    this.rejectUnityExecutionInPreview('Install Unity Editor / Modules');
  }

  public async runUnityBuild(): Promise<never> {
    this.rejectUnityExecutionInPreview('Run Unity Build');
  }

  public async runUnityTests(): Promise<never> {
    this.rejectUnityExecutionInPreview('Run Unity Tests');
  }

  public async recompileUnityScripts(): Promise<never> {
    this.rejectUnityExecutionInPreview('Recompile Unity Scripts');
  }

  public async cancelUnityJob(_projectId: string, _jobId: string): Promise<{ cancelled: boolean }> {
    return { cancelled: false };
  }

  public async installUnityPipeline(): Promise<never> {
    this.rejectUnityExecutionInPreview('Install Unity Pipeline Package');
  }

  public async invokeUnityPipelineCommand(): Promise<never> {
    this.rejectUnityExecutionInPreview('Invoke Unity Pipeline Command');
  }

  public async proposeUnityAgentAction(input: {
    projectId: string;
    operationKind: import('../../shared/unityTypes').UnityOperationKind;
    title: string;
    rationale: string;
    parameters: Record<string, string | number | boolean | null>;
    affectedFiles?: string[];
  }): Promise<import('../../shared/unityTypes').UnityAgentToolProposal> {
    const categoryMap: Record<
      import('../../shared/unityTypes').UnityOperationKind,
      import('../../shared/unityTypes').UnityPermissionCategory
    > = {
      inspect_environment: 'read_only',
      inspect_project: 'read_only',
      open_project: 'editor_launch',
      create_project: 'dependency_mutation',
      install_editor: 'editor_install',
      install_modules: 'editor_install',
      build_player: 'build_run',
      run_tests: 'test_run',
      recompile_scripts: 'test_run',
      install_pipeline: 'pipeline_install',
      invoke_pipeline_command: 'pipeline_command',
      pipeline_script_eval: 'editor_code_execution',
    };
    const permissionCategory = categoryMap[input.operationKind];
    const paramStr = Object.entries(input.parameters)
      .filter(([, v]) => v !== null && v !== '')
      .map(([k, v]) => `--${k} ${String(v)}`)
      .join(' ');
    const warnings: string[] = [];
    if (input.operationKind === 'pipeline_script_eval') {
      warnings.push('PERMANENTLY DISABLED: Arbitrary C# code execution (`unity command script eval`) is permanently blocked by workspace security policy and cannot be approved.');
    }
    if (input.operationKind === 'install_pipeline') {
      warnings.push('Requires Unity 6.0+ (6000.0+); captures a pre-change snapshot of Packages/manifest.json before modifying dependencies.');
    }
    if (input.operationKind === 'build_player') {
      warnings.push('Checks output path collisions before building; overwriting existing output requires explicit confirmation.');
    }
    return {
      id: `unity_prop_${Math.random().toString(36).slice(2, 10)}`,
      projectId: input.projectId,
      operationKind: input.operationKind,
      permissionCategory,
      title: input.title,
      rationale: input.rationale,
      parameters: input.parameters,
      commandPreview: `unity ${input.operationKind.replace(/_/g, ' ')} ${paramStr}`.trim(),
      requiresApproval: permissionCategory !== 'read_only',
      mutatesProjectFiles:
        input.operationKind === 'install_pipeline' ||
        input.operationKind === 'create_project' ||
        input.operationKind === 'invoke_pipeline_command' ||
        input.operationKind === 'pipeline_script_eval',
      affectedFiles: input.affectedFiles ?? [],
      rollbackCapability:
        input.operationKind === 'install_pipeline'
          ? 'file_snapshot'
          : permissionCategory === 'read_only' || input.operationKind === 'run_tests'
            ? 'read_only'
            : 'external_no_auto_rollback',
      rollbackNotice:
        input.operationKind === 'install_pipeline'
          ? 'Pre-change snapshot of Packages/manifest.json is captured prior to installation.'
          : permissionCategory === 'read_only' || input.operationKind === 'run_tests'
            ? 'Does not modify project source files.'
            : 'External Unity CLI / Editor operation cannot be automatically rolled back by single-file workspace snapshots.',
      warnings,
    };
  }

  // --- Individual Accounts & Unified Shared Project Mind (Browser Preview -> Express Backend) ---
  public async getAuthStatus(): Promise<import('../../shared/identityAndMindTypes').OidcProviderConfigurationStatus> {
    const res = await authFetch('/api/auth/status');
    if (!res.ok) throw new Error('Failed to load authentication status.');
    return res.json();
  }

  public async getSharedMindWorkspace(
    projectId: string,
  ): Promise<import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot> {
    const res = await authFetch(`/api/team/shared-mind/${encodeURIComponent(projectId)}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || 'Failed to load Shared Project Mind.');
    }
    return res.json();
  }

  public async proposeSharedMindEntry(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['proposeSharedMindEntry']>[0],
  ): Promise<{
    entry: import('../../shared/identityAndMindTypes').SharedMindEntry;
    workspace: import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/team/shared-mind/entries', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async verifySharedMindEntry(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['verifySharedMindEntry']>[0],
  ): Promise<{
    entry: import('../../shared/identityAndMindTypes').SharedMindEntry;
    workspace: import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/team/shared-mind/entries/verify', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async updateSharedMindEntry(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['updateSharedMindEntry']>[0],
  ): Promise<{
    conflicted: boolean;
    entry: import('../../shared/identityAndMindTypes').SharedMindEntry;
    conflict: import('../../shared/identityAndMindTypes').SharedMindConflictRecord | null;
    workspace: import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/team/shared-mind/entries/update', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async resolveSharedMindConflict(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['resolveSharedMindConflict']>[0],
  ): Promise<{
    conflict: import('../../shared/identityAndMindTypes').SharedMindConflictRecord;
    workspace: import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/team/shared-mind/conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async runSharedMindEodSync(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['runSharedMindEodSync']>[0],
  ): Promise<{
    checkpoint: import('../../shared/identityAndMindTypes').SharedMindCheckpointRecord;
    workspace: import('../../shared/identityAndMindTypes').SharedMindWorkspaceSnapshot;
  }> {
    return this.requestTeamApi('/api/team/shared-mind/eod-sync', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async retrieveSharedMindContext(
    input: Parameters<import('../../shared/types').WorkspaceBridgeApi['retrieveSharedMindContext']>[0],
  ): Promise<import('../../shared/identityAndMindTypes').SharedMindRetrievedContext> {
    return this.requestTeamApi('/api/team/shared-mind/retrieve', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  private resolveProjectIdForTask(taskId: string): string | null {
    const mapped = this.taskProjectMap.get(taskId);
    if (mapped) return mapped;
    if (this.lastActiveExecutionProjectId) return this.lastActiveExecutionProjectId;
    const first = this.stores.keys().next();
    return first.done ? null : first.value;
  }
}
