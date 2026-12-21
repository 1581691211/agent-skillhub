import type {
  AgentId, BatchAdoptResult, BatchAdoptSelection, ScanAdoptCandidatesResult,
} from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import type { CheckState } from '../views/projectsModel.js';

export interface GroupChoice {
  selected: boolean;
  variantDigest: string | null;
  agents: AgentId[];
}

export type BatchChoices = Record<string, GroupChoice>;

export function initBatchChoices(scan: ScanAdoptCandidatesResult): BatchChoices {
  const choices: BatchChoices = {};
  for (const group of scan.groups) {
    if (group.alreadyLocked) continue;
    if (!group.conflict && group.variants[0]) {
      choices[group.name] = {
        selected: true,
        variantDigest: group.variants[0].digest,
        agents: [...group.variants[0].defaultTargetAgents],
      };
    } else {
      choices[group.name] = {
        selected: false,
        variantDigest: null,
        agents: [],
      };
    }
  }
  return choices;
}

export function buildBatchSelections(
  scan: ScanAdoptCandidatesResult | null,
  choices: BatchChoices,
): BatchAdoptSelection[] {
  if (!scan) return [];
  const selections: BatchAdoptSelection[] = [];
  for (const group of scan.groups) {
    if (group.alreadyLocked) continue;
    const choice = choices[group.name];
    if (!choice?.selected || !choice.variantDigest) continue;
    const variant = group.variants.find((item) => item.digest === choice.variantDigest);
    if (!variant) continue;
    const targetAgents = choice.agents.length ? choice.agents : variant.defaultTargetAgents;
    selections.push({
      name: group.name,
      fromAgent: variant.primaryAgent,
      legacy: variant.primaryLegacy,
      expectedDigest: variant.digest,
      agents: [...targetAgents],
    });
  }
  return selections;
}

export function batchPlanKey(
  selections: readonly BatchAdoptSelection[],
  engine: Preferences['scannerEngine'],
  failOn: Preferences['defaultFailOn'],
): string {
  return JSON.stringify([
    engine,
    failOn,
    selections.map((item) => [
      item.name,
      item.fromAgent,
      Boolean(item.legacy),
      item.expectedDigest ?? '',
      [...(item.agents ?? [])].sort().join(','),
    ]),
  ]);
}

export function batchCheckState(result: BatchAdoptResult): CheckState {
  if (!result.coverageComplete) return 'unknown';
  if (result.policyFailed) return 'fail';
  return 'pass';
}

export function canCommitBatch(
  preview: { key: string; result: BatchAdoptResult } | null,
  currentKey: string,
): boolean {
  if (!preview || preview.key !== currentKey) return false;
  return preview.result.coverageComplete && !preview.result.policyFailed;
}
