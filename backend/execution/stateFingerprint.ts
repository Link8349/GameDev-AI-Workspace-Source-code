import crypto from 'node:crypto';
import type { EngineType, ProjectFileFingerprint, ProjectStateFingerprint } from '../../shared/types';

export interface FingerprintSource {
  gitCommit: string;
  gitBranch: string | null;
  uncommittedFiles: string[];
  engineType: EngineType;
  engineVersion: string;
  dependencyManifestContent: string | null;
  files: Array<{ relativePath: string; content: string }>;
}

export interface FingerprintDriftResult {
  matches: boolean;
  reasons: string[];
  changedFiles: string[];
  missingFiles: string[];
  addedFiles: string[];
  gitCommitChanged: boolean;
}

export function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Produces a canonical, deterministic SHA-256 fingerprint of the project state
 * covering Git HEAD commit, uncommitted list, dependency manifest, engine version,
 * and sorted target/relevant file hashes.
 */
export function computeProjectStateFingerprint(source: FingerprintSource): ProjectStateFingerprint {
  const fileHashes: ProjectFileFingerprint[] = [...source.files]
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    .map((f) => ({
      relativePath: f.relativePath.replace(/\\/g, '/'),
      sha256: sha256Text(f.content),
      sizeBytes: Buffer.byteLength(f.content, 'utf8'),
    }));

  const uncommittedSorted = [...new Set(source.uncommittedFiles.map((f) => f.replace(/\\/g, '/')))].sort();
  const dependencyManifestHash =
    source.dependencyManifestContent !== null ? sha256Text(source.dependencyManifestContent) : null;

  const canonicalPayload = JSON.stringify({
    gitCommit: source.gitCommit,
    gitBranch: source.gitBranch,
    uncommittedFiles: uncommittedSorted,
    engineType: source.engineType,
    engineVersion: source.engineVersion,
    dependencyManifestHash,
    fileHashes,
  });

  return {
    fingerprintHash: sha256Text(canonicalPayload),
    gitCommit: source.gitCommit,
    gitBranch: source.gitBranch,
    uncommittedFiles: uncommittedSorted,
    engineType: source.engineType,
    engineVersion: source.engineVersion,
    dependencyManifestHash,
    fileHashes,
    capturedAt: new Date().toISOString(),
  };
}

/**
 * Compares an expected project state fingerprint against a freshly computed snapshot.
 * Used before executing steps to detect unexpected external/teammate modifications.
 */
export function compareProjectFingerprints(
  expected: ProjectStateFingerprint,
  current: ProjectStateFingerprint,
  options?: { ignorePaths?: Set<string> },
): FingerprintDriftResult {
  const ignore = options?.ignorePaths ?? new Set<string>();
  const reasons: string[] = [];
  const changedFiles: string[] = [];
  const missingFiles: string[] = [];
  const addedFiles: string[] = [];

  const gitCommitChanged = expected.gitCommit !== current.gitCommit;
  if (gitCommitChanged) {
    reasons.push(`Base Git commit changed (${expected.gitCommit.slice(0, 8)} -> ${current.gitCommit.slice(0, 8)})`);
  }

  if (expected.dependencyManifestHash !== current.dependencyManifestHash) {
    reasons.push('Project dependency manifest changed externally');
  }

  const expectedMap = new Map(expected.fileHashes.map((f) => [f.relativePath, f.sha256]));
  const currentMap = new Map(current.fileHashes.map((f) => [f.relativePath, f.sha256]));

  for (const [relPath, expectedHash] of expectedMap.entries()) {
    if (ignore.has(relPath)) continue;
    const currentHash = currentMap.get(relPath);
    if (currentHash === undefined) {
      missingFiles.push(relPath);
      reasons.push(`Expected file was deleted externally: ${relPath}`);
    } else if (currentHash !== expectedHash) {
      changedFiles.push(relPath);
      reasons.push(`File modified externally since plan fingerprint: ${relPath}`);
    }
  }

  for (const [relPath] of currentMap.entries()) {
    if (ignore.has(relPath)) continue;
    if (!expectedMap.has(relPath)) {
      addedFiles.push(relPath);
      reasons.push(`Unexpected new file detected in tracked scope: ${relPath}`);
    }
  }

  return {
    matches: reasons.length === 0,
    reasons,
    changedFiles,
    missingFiles,
    addedFiles,
    gitCommitChanged,
  };
}

/**
 * Deterministic Mulberry32 PRNG for Strict Deterministic Mode whenever
 * deterministic randomness (IDs, test seeds, procedural generation) is applicable.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PlanHashInput {
  objective: string;
  executionMode: string;
  targetFiles: string[];
  allowedOperations: string[];
  restrictedOperations: string[];
  plannedSteps: Array<{
    id: string;
    index: number;
    operationType: string;
    toolName: string;
    targetPath: string;
    secondaryPath?: string;
    proposedContent?: string;
    commandArgs?: string[];
  }>;
  validationCriteria: Array<{
    id: string;
    kind: string;
    targetPath?: string;
    expectedValue?: string;
    command?: string;
    args?: string[];
    mandatory?: boolean;
  }>;
}

/**
 * Computes a deterministic SHA-256 hash over the canonical approved Execution Plan.
 * Any post-approval modification to steps, targets, commands, content, permissions, or criteria
 * changes this hash and immediately invalidates previous user approval.
 */
export function computeExecutionPlanHash(plan: PlanHashInput): string {
  const canonical = JSON.stringify({
    objective: plan.objective,
    executionMode: plan.executionMode,
    targetFiles: [...plan.targetFiles].sort(),
    allowedOperations: [...plan.allowedOperations].sort(),
    restrictedOperations: [...plan.restrictedOperations].sort(),
    plannedSteps: [...plan.plannedSteps]
      .sort((a, b) => a.index - b.index)
      .map((s) => ({
        id: s.id,
        index: s.index,
        operationType: s.operationType,
        toolName: s.toolName,
        targetPath: s.targetPath,
        secondaryPath: s.secondaryPath ?? null,
        proposedContent: s.proposedContent ?? null,
        commandArgs: s.commandArgs ?? null,
      })),
    validationCriteria: [...plan.validationCriteria]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        targetPath: c.targetPath ?? null,
        expectedValue: c.expectedValue ?? null,
        command: c.command ?? null,
        args: c.args ?? null,
        mandatory: c.mandatory ?? true,
      })),
  });
  return sha256Text(canonical);
}
