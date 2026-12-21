import type {
  AgentId, CandidateReadyResult, CandidateSelectSkillResult,
  DiscoverCatalogResult, DiscoverCategory, DiscoverSearchResult, InspectCandidateResult,
} from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import type { CheckState } from './projectsModel.js';

export type DiscoverMode = 'search' | 'github' | 'local';

export interface DiscoverDraft {
  mode: DiscoverMode;
  query: string;
  source: string;
  ref: string;
  skill: string;
  commit: string;
  agents: AgentId[];
  engine: Preferences['scannerEngine'];
  failOn: Preferences['defaultFailOn'];
  adopt: boolean;
}

export interface DiscoverPreviewRecord {
  key: string;
  sourceInput: string;
  result: InspectCandidateResult;
}

export function initialDiscoverDraft(preferences: Preferences): DiscoverDraft {
  return {
    mode: 'search',
    query: '',
    source: '',
    ref: '',
    skill: '',
    commit: '',
    agents: ['codex', 'claude-code'],
    engine: preferences.scannerEngine,
    failOn: preferences.defaultFailOn,
    adopt: false,
  };
}

export function discoverPreviewKey(draft: DiscoverDraft, workspaceKey: string): string {
  const sortedAgents = [...new Set(draft.agents)].sort().join(',');
  return JSON.stringify([
    workspaceKey,
    draft.source.trim(),
    draft.ref.trim(),
    draft.skill.trim(),
    draft.commit.trim(),
    sortedAgents,
    draft.engine,
    draft.failOn,
    draft.adopt,
  ]);
}

export function isCandidateStale(preview: DiscoverPreviewRecord | null, draft: DiscoverDraft, workspaceKey: string): boolean {
  if (!preview) return false;
  return preview.key !== discoverPreviewKey(draft, workspaceKey);
}

/** Three-state risk badge contract: incomplete scan is ALWAYS 'unknown', never green. */
export function candidateCheckState(result: CandidateReadyResult): CheckState {
  if (!result.coverageComplete) return 'unknown';
  if (result.policyFailed || Boolean(result.conflictReason)) return 'fail';
  return 'pass';
}

export function canInstallCandidate(
  preview: DiscoverPreviewRecord | null,
  draft: DiscoverDraft,
  workspaceKey: string,
): preview is DiscoverPreviewRecord & { result: CandidateReadyResult } {
  if (!preview || preview.result.status !== 'ready') return false;
  if (isCandidateStale(preview, draft, workspaceKey)) return false;
  return preview.result.coverageComplete && preview.result.allowed && !preview.result.policyFailed && !preview.result.conflictReason;
}

export function formatSearchMeta(result: DiscoverSearchResult | DiscoverCatalogResult): string {
  const date = new Date(result.fetchedAt);
  const timeText = Number.isNaN(date.getTime()) ? result.fetchedAt : date.toLocaleTimeString();
  return `${result.catalog} · ${timeText}`;
}

export function formatInstallCount(count?: number): string {
  if (count === undefined || !Number.isFinite(count)) return '';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 1 : 2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}K`;
  return String(count);
}

export function publisherInitial(repo: string): string {
  const owner = repo.split('/')[0] ?? repo;
  return (owner[0] ?? 'S').toUpperCase();
}

export function isSelectSkillResult(result: InspectCandidateResult): result is CandidateSelectSkillResult {
  return result.status === 'select-skill';
}

export const marketCategories: readonly DiscoverCategory[] = [
  'featured', 'frontend', 'review', 'testing', 'security', 'browser', 'cloud',
];
