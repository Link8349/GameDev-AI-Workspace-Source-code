import type { EngineType, UnityProjectSummary, UnrealProjectSummary } from '../shared/types';

export interface EngineInspectionResult {
  engineType: EngineType;
  engineVersion: string;
  unitySummary?: UnityProjectSummary;
  unrealSummary?: UnrealProjectSummary;
}

export interface GameEngineAdapter {
  readonly engineType: EngineType;
  detect(projectRoot: string): boolean;
  inspect(projectRoot: string): EngineInspectionResult;
}
