# Testing Guide (Source-Generated)

## Run Targeted Suite (Lowest Dev Overhead)
`npx tsx --test tests/<suite-name>.test.ts`

## Available Test Suites (15)
- `tests/animationStudioAndValidator.test.ts` (945 lines)
- `tests/artDirectionSystem.test.ts` (968 lines)
- `tests/bugFixesRegression.test.ts` (112 lines)
- `tests/character3dAnimation.test.ts` (818 lines)
- `tests/deterministicExecution.test.ts` (788 lines)
- `tests/gitAndUnity.test.ts` (89 lines)
- `tests/hybridProviderAndWorktree.test.ts` (671 lines)
- `tests/orcaProviderAndSwitching.test.ts` (981 lines)
- `tests/pathBoundary.test.ts` (78 lines)
- `tests/permissionManager.test.ts` (122 lines)
- `tests/securityAcceptance.test.ts` (947 lines)
- `tests/skeletal2dAnimation.test.ts` (666 lines)
- `tests/sqliteAndRecovery.test.ts` (75 lines)
- `tests/teamCollaboration.test.ts` (335 lines)
- `tests/tokenEfficiencyBenchmark.test.ts` (461 lines)

## Full Verification Gate
1. `npx tsx --test tests/*.test.ts`
2. `npx tsc --noEmit`
3. `npm run build`
4. `npm run build:electron`
