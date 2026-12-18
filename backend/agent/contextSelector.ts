import type { ExecutionMode, Project } from '../../shared/types';

export interface ContextSelectionInput {
  project: Project;
  userPrompt: string;
  explicitFiles: Array<{ relativePath: string; content: string }>;
  candidateFiles: Array<{ relativePath: string; content: string }>;
  recentTaskSummaries: string[];
  sharedKnowledge?: Array<{ category: string; title: string; content: string; pinned?: boolean }>;
  teamFileClaims?: Array<{ relativePath: string; memberName: string; agentName: string }>;
  executionMode?: ExecutionMode;
  executionSeed?: number;
  maxTotalChars?: number;
}

export interface SelectedContextResult {
  preamble: string;
  includedFiles: string[];
  totalChars: number;
}

/**
 * Selects only the most relevant project context within a strict character budget
 * instead of dumping the entire repository into every Gemini CLI turn.
 */
export function buildProjectContextPreamble(input: ContextSelectionInput): SelectedContextResult {
  const maxChars = input.maxTotalChars ?? 24_000;
  const keywords = extractKeywords(input.userPrompt);
  const includedFiles: string[] = [];

  const headerLines: string[] = [
    '=== GAMEDEV AI WORKSPACE PROJECT CONTEXT ===',
    `Project: ${input.project.name}`,
    `Engine: ${input.project.engineType.toUpperCase()} (${input.project.engineVersion})`,
    `Git Branch: ${input.project.gitBranch ?? 'Not initialized'}`,
    'Permission Policy: READ & PROPOSE ONLY. Do not apply destructive changes directly. Explain analysis first, then propose exact file patches for user approval.',
  ];

  if (input.executionMode) {
    const modeConstraint =
      input.executionMode === 'strict_deterministic'
        ? `STRICT DETERMINISTIC MODE (seed=${input.executionSeed ?? 1337}): Produce an explicit step-by-step execution plan limited strictly to declared target files. Never perform unplanned edits, silent retries, or unapproved tool calls.`
        : input.executionMode === 'controlled'
          ? 'CONTROLLED MODE: Provide a structured execution plan before making changes and wait for explicit approval.'
          : 'FLEXIBLE MODE: Routine non-destructive steps allowed within granted permissions; destructive or sensitive operations require approval.';
    headerLines.push(`Execution Mode: ${modeConstraint}`);
  }

  if (input.project.unitySummary) {
    const u = input.project.unitySummary;
    headerLines.push(
      `Unity Summary: Pipeline=${u.renderPipeline}, Scripts=${u.scriptCount}, Scenes=${u.sceneCount}, Prefabs=${u.prefabCount}, Materials=${u.materialCount}, Asmdefs=${u.asmdefFiles.join(', ') || 'None'}`,
    );
  }

  if (input.recentTaskSummaries.length > 0) {
    headerLines.push('Recent Project Tasks:');
    for (const summary of input.recentTaskSummaries.slice(0, 5)) {
      headerLines.push(`- ${summary}`);
    }
  }

  if (input.sharedKnowledge && input.sharedKnowledge.length > 0) {
    headerLines.push('Team Shared Project Intelligence:');
    for (const item of input.sharedKnowledge.slice(0, 5)) {
      const pinMarker = item.pinned ? '[PINNED] ' : '';
      headerLines.push(`- ${pinMarker}[${item.category}] ${item.title}: ${item.content.slice(0, 260)}`);
    }
  }

  if (input.teamFileClaims && input.teamFileClaims.length > 0) {
    headerLines.push('Active Teammate File Claims (avoid conflicting edits):');
    for (const claim of input.teamFileClaims.slice(0, 8)) {
      headerLines.push(`- ${claim.relativePath} (claimed by ${claim.memberName} / ${claim.agentName})`);
    }
  }

  let preamble = headerLines.join('\n') + '\n';

  const appendFileBlock = (relativePath: string, content: string): boolean => {
    const block = `\n--- FILE: ${relativePath} ---\n${content.slice(0, 6000)}\n`;
    if (preamble.length + block.length > maxChars) return false;
    preamble += block;
    includedFiles.push(relativePath);
    return true;
  };

  const addedSet = new Set<string>();
  for (const file of input.explicitFiles) {
    if (addedSet.has(file.relativePath)) continue;
    if (appendFileBlock(file.relativePath, file.content)) {
      addedSet.add(file.relativePath);
    }
  }

  // Score candidate files by keyword hits in path and symbol names
  const ranked = input.candidateFiles
    .filter((f) => !addedSet.has(f.relativePath))
    .map((file) => ({
      file,
      score: scoreRelevance(file.relativePath, file.content, keywords),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const { file } of ranked) {
    if (!appendFileBlock(file.relativePath, file.content)) {
      break;
    }
  }

  return {
    preamble,
    includedFiles,
    totalChars: preamble.length,
  };
}

function extractKeywords(prompt: string): string[] {
  const stopWords = new Set(['the', 'and', 'with', 'for', 'from', 'that', 'this', 'want', 'create', 'make', 'into', 'your', 'have']);
  return Array.from(
    new Set(
      prompt
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w)),
    ),
  );
}

function scoreRelevance(relativePath: string, content: string, keywords: string[]): number {
  const lowerPath = relativePath.toLowerCase();
  const lowerContent = content.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    if (lowerPath.includes(kw)) score += 5;
    if (lowerContent.includes(kw)) score += 2;
  }
  if (lowerPath.endsWith('.cs') || lowerPath.endsWith('.asmdef')) score += 1;
  return score;
}
