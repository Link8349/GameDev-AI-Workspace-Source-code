# Module Map (Source-Generated)

| Module | Lines | Est. Tokens | Primary Exports |
|---|---:|---:|---|
| `backend/agent/contextSelector.ts` | 143 | 1371 | ContextSelectionInput, SelectedContextResult, buildProjectContextPreamble |
| `backend/agent/geminiAdapter.ts` | 456 | 3998 | AgentStreamEvent, AgentRunOptions, AgentTurnResult, GeminiAgentAdapter, ParsedGeminiStreamLine |
| `backend/animation/animationStudioService.ts` | 1995 | 20152 | AnimationStudioServiceOptions, AnimationStudioService |
| `backend/animation/assetProcessingPipeline.ts` | 496 | 4700 | PROCESSING_TOOL_NAME, PROCESSING_TOOL_VERSION, ProcessRawFramesInput, ProcessRawFramesResult, ApplyFrameRevisionInput |
| `backend/animation/character3dEngine.ts` | 1838 | 16113 | CHARACTER_3D_ENGINE_VERSION, UNITY_REQUIRED_HUMANOID_BONES, UNITY_ALL_HUMANOID_SLOTS, FBX_TRUTHFULNESS_DISCLOSURE, Character3DTopologyAnalysis |
| `backend/animation/cloudProviderLayer.ts` | 790 | 8284 | AnimationErrorCode, AnimationEnforcementError, CloudGenerationRequest, CloudGenerationOutput, ICloudGenerationProvider |
| `backend/animation/pngCodec.ts` | 614 | 5076 | DecodedPngImage, RgbColor, FramePixelMetrics, FixtureVisualScenario, sha256Buffer |
| `backend/animation/skeletal2dEngine.ts` | 1290 | 10604 | SKELETAL_2D_ENGINE_VERSION, UNITY_2D_ANIMATION_PACKAGE, SkeletalTopologyReport, WorldBoneTransform, BuildSkeletal2DOutput |
| `backend/animation/unityAssetImporter.ts` | 1462 | 14166 | PlanImportParams, ExecuteImportParams, RollbackImportParams, IEngineAssetImporter, sanitizeUnityDestinationDir |
| `backend/animation/visualConsistencyValidator.ts` | 1129 | 12153 | VISUAL_VALIDATOR_VERSION, ValidateAnimationAssetInput, VisualConsistencyValidator |
| `backend/art/artDirectionCompiler.ts` | 653 | 6628 | ART_DIRECTION_COMPILER_VERSION, ArtDirectionErrorCode, ArtDirectionEnforcementError, DEFAULT_ART_BIBLE_SECTIONS, DEFAULT_ART_BIBLE_RULES |
| `backend/art/artDirectionService.ts` | 1055 | 10062 | ArtDirectionServiceOptions, ArtDirectionService |
| `backend/database/sqliteDatabase.ts` | 3288 | 34153 | StoredApprovalRow, WorkspaceDatabase |
| `backend/execution/executionController.ts` | 3194 | 30953 | DETERMINISM_HONESTY_NOTICE, SENSITIVE_EXECUTION_OPERATIONS, NON_IDEMPOTENT_SIDE_EFFECT_OPERATIONS, DEFAULT_ALLOWED_OPERATIONS, DEFAULT_RESTRICTED_OPERATIONS |
| `backend/execution/nativeGeminiProvider.ts` | 408 | 3456 | NativeGeminiExecutionProvider, FailClosedOrcaProviderDescriptor |
| `backend/execution/orcaCliProvider.ts` | 1105 | 10478 | MINIMUM_SUPPORTED_ORCA_VERSION, FORBIDDEN_PERMISSION_BYPASS_FLAGS, OrcaCommandResult, OrcaCommandRunner, OrcaCliProviderOptions |
| `backend/execution/providerInterface.ts` | 179 | 1621 | ProviderDetectionResult, AgentExecutionProvider, ProviderSelectionError, ExecutionProviderRegistry |
| `backend/execution/stateFingerprint.ts` | 204 | 1672 | FingerprintSource, FingerprintDriftResult, sha256Text, computeProjectStateFingerprint, compareProjectFingerprints |
| `backend/execution/stateMachine.ts` | 52 | 517 | InvalidExecutionStateTransitionError, VALID_EXECUTION_TRANSITIONS, TERMINAL_EXECUTION_STATES, canTransitionExecutionState, assertValidExecutionTransition |
| `backend/filesystem/fileService.ts` | 239 | 2159 | ExternalModificationConflictError, computeSha256, ProjectFileService |
| `backend/filesystem/pathBoundary.ts` | 211 | 1477 | PathBoundaryError, IGNORED_SCAN_DIRS, PROTECTED_WRITE_PREFIXES, resolveWithinProject, isBinaryFilePath |
| `backend/git/gitService.ts` | 612 | 5475 | GitService |
| `backend/history/recoveryService.ts` | 201 | 1788 | RecoveryService |
| `backend/permissions/permissionManager.ts` | 237 | 1952 | PermissionDeniedError, ProposeOperationInput, ProposeBatchInput, computeOperationPayloadHash, PermissionManager |
| `backend/projects/projectService.ts` | 98 | 852 | ProjectService |
| `backend/team/conflictAnalyzer.ts` | 137 | 1162 | isEngineLockSensitiveAsset, detectCollaborationConflicts, selectSharedKnowledgeForPrompt |
| `backend/team/teamService.ts` | 820 | 7506 | SyncExecutionContext, TeamCollaborationService |
| `backend/tokens/benchmarkEngine.ts` | 1397 | 14578 | BENCHMARK_VERSION, STANDARD_BENCHMARK_SCENARIOS, TokenBenchmarkEngine |
| `backend/tokens/contextEngineering.ts` | 623 | 6237 | RoleContextBudgetConfig, DEFAULT_ROLE_CONTEXT_BUDGETS, EngineeredContextInput, EngineeredContextResult, compressSourcePreservingSemantics |
| `backend/tokens/memoryOptimization.ts` | 223 | 1956 | KnowledgeScopeName, ScopedKnowledgeEntry, MemoryOptimizationService |
| `backend/tokens/orchestrationOptimizer.ts` | 490 | 4293 | AgentRoleProfileDefinition, AGENT_ROLE_PROFILES, ModelRoutingInput, evaluateModelGateAndRoute, BatchableOperation |
| `backend/tokens/pricingAndTelemetry.ts` | 163 | 1353 | TOKEN_PRICING_VERSION, TOKEN_PRICING_DATE, MODEL_PRICING_CATALOG, estimateTokensLocal, getModelPricing |
| `backend/tokens/tokenEfficiencyService.ts` | 671 | 6682 | TokenEfficiencyService |
| `backend/tokens/tokenRepository.ts` | 723 | 6587 | TokenRepository |
| `electron/main/index.ts` | 153 | 1297 | — |
| `electron/main/ipcHandlers.ts` | 1046 | 10384 | MainServices, registerWorkspaceIpcHandlers |
| `electron/preload/index.ts` | 137 | 2455 | — |
| `integrations/engineAdapter.ts` | 15 | 110 | EngineInspectionResult, GameEngineAdapter |
| `integrations/unity/unityAdapter.ts` | 146 | 1368 | UnityEditorBridge, UnityProjectAdapter |
| `integrations/unreal/unrealAdapter.ts` | 89 | 769 | UnrealContentBrowserBridge, UnrealProjectAdapter |
| `scripts/build-electron.mjs` | 49 | 407 | — |
| `scripts/build-windows-zip.mjs` | 210 | 1568 | createWindowsPackageZipBuffer |
| `scripts/generate-dev-context.mjs` | 364 | 5257 | — |
| `server.ts` | 1030 | 9327 | — |
| `shared/ipcSchemas.ts` | 901 | 8216 | RegisterProjectSchema, ProjectIdSchema, ReadFileSchema, SaveFileSchema, CreateFileSchema |
| `shared/tokenTypes.ts` | 505 | 3285 | TokenMeasurementSource, AgentRoleProfileId, TokenTaskCategory, KnowledgeVerificationStatus, ModelInvocationGateDecision |
| `shared/types.ts` | 2758 | 19380 | EngineType, PermissionMode, OperationType, ApprovalStatus, ChangeOrigin |
| `src/App.tsx` | 1632 | 16972 | — |
| `src/components/AgentWorkspace.tsx` | 442 | 4639 | AgentWorkspace |
| `src/components/AnimationStudioWorkspace.tsx` | 3469 | 48884 | AnimationStudioSubTab, AnimationStudioWorkspace |
| `src/components/ArtDirectionWorkspace.tsx` | 2479 | 31537 | ArtDirectionSubTab, ArtDirectionWorkspace |
| `src/components/BottomPanel.tsx` | 320 | 3789 | BottomPanelTab, BottomPanel |
| `src/components/Character3DPreviewCanvas.tsx` | 614 | 5064 | Character3DPreviewCanvas |
| `src/components/CodeEditorPane.tsx` | 336 | 3444 | OpenEditorTab, CodeEditorPane |
| `src/components/ContextualHelp.tsx` | 108 | 892 | ContextualHelp |
| `src/components/ExecutionWorkspace.tsx` | 2008 | 25928 | ExecutionWorkspace |
| `src/components/HelpDocumentationWorkspace.tsx` | 1185 | 16923 | FeatureAvailabilityLabel, HelpDocumentationWorkspace |
| `src/components/LeftSidebar.tsx` | 871 | 9472 | LeftSidebarSection, LeftSidebar |
| `src/components/Modals.tsx` | 419 | 3909 | RegisterProjectModal, TextPromptModal, ConfirmDeleteModal, RuntimeGuideModal |
| `src/components/monacoSetup.ts` | 54 | 458 | ensureMonacoConfigured |
| `src/components/RightInspector.tsx` | 416 | 5424 | RightInspectorTab, RightInspector |
| `src/components/Skeletal2DPreviewCanvas.tsx` | 319 | 2394 | Skeletal2DPreviewCanvas |
| `src/components/TeamWorkspace.tsx` | 1438 | 17245 | TeamWorkspaceTab, TeamWorkspace |
| `src/components/TokenBenchmarkWorkspace.tsx` | 959 | 11972 | TokenBenchmarkWorkspace |
| `src/components/TopBar.tsx` | 250 | 2653 | CenterMode, TopBar |
| `src/main.tsx` | 6 | 40 | — |
| `src/services/browserPreviewAdapter.ts` | 2282 | 20648 | BrowserPreviewWorkspaceAdapter |
| `src/services/downloadPackage.ts` | 52 | 426 | downloadWindowsPackage |
| `src/services/workspaceClient.ts` | 29 | 224 | getWorkspaceClient, isElectronDesktopRuntime |
| `tests/animationStudioAndValidator.test.ts` | 945 | 9321 | — |
| `tests/artDirectionSystem.test.ts` | 968 | 9102 | — |
| `tests/bugFixesRegression.test.ts` | 112 | 1078 | — |
| `tests/character3dAnimation.test.ts` | 818 | 8356 | — |
| `tests/deterministicExecution.test.ts` | 788 | 7268 | — |
| `tests/gitAndUnity.test.ts` | 89 | 951 | — |
| `tests/hybridProviderAndWorktree.test.ts` | 671 | 6365 | — |
| `tests/orcaProviderAndSwitching.test.ts` | 981 | 9178 | — |
| `tests/pathBoundary.test.ts` | 78 | 848 | — |
| `tests/permissionManager.test.ts` | 122 | 950 | — |
| `tests/securityAcceptance.test.ts` | 947 | 9024 | — |
| `tests/skeletal2dAnimation.test.ts` | 666 | 6802 | — |
| `tests/sqliteAndRecovery.test.ts` | 75 | 843 | — |
| `tests/teamCollaboration.test.ts` | 335 | 3166 | — |
| `tests/tokenEfficiencyBenchmark.test.ts` | 461 | 4447 | — |
| `vite.config.ts` | 46 | 373 | — |
