import type { DesktopApi } from '../../shared/api.js';
import type { Preferences } from '../../backend/preferences.js';
import { planState } from './projectsModel.js';

type Data<T> = Extract<Awaited<T>, { ok: true }> extends { data: infer D } ? D : never;
export type ReviewPlan = Data<ReturnType<DesktopApi['update']>>;
export type Versions = Data<ReturnType<DesktopApi['versions']>>;
export type ReviewFile = ReviewPlan['versions'][number]['diff']['files'][number];
export type RiskDelta = ReviewPlan['versions'][number]['risk'];
export const riskKinds = ['introduced', 'resolved', 'retained'] as const;
export const allLocked = '*';

export interface ReviewDraft {
  target: string;
  selectedNames?: string[];
  ref: string;
  offline: boolean;
  adopt: boolean;
  engine: Preferences['scannerEngine'];
  failOn: Preferences['defaultFailOn'];
}

type ReviewOptions = Pick<ReviewDraft, 'offline' | 'adopt' | 'engine' | 'failOn'>;
export type ReviewRequest =
  | { operation: 'update'; input: ReviewOptions & ({ all: true } | { name: string; ref?: string } | { names: string[] }) }
  | { operation: 'rollback'; input: ReviewOptions & { name: string; to: string } };

export interface ReviewState {
  draft: ReviewDraft;
  revision: number;
  preview: { request: ReviewRequest; plan: ReviewPlan } | null;
}

export function initialReviewState(prefs: Preferences): ReviewState {
  return { draft: { target: allLocked, selectedNames: [], ref: '', offline: false, adopt: false,
    engine: prefs.scannerEngine, failOn: prefs.defaultFailOn }, revision: 0, preview: null };
}

export function editReview(state: ReviewState, patch: Partial<ReviewDraft>): ReviewState {
  return { draft: { ...state.draft, ...patch }, revision: state.revision + 1, preview: null };
}

export function reviewRequest(draft: ReviewDraft, rollbackTo?: string): ReviewRequest {
  const { target, selectedNames, ref, ...options } = draft;
  if (rollbackTo) return { operation: 'rollback', input: { ...options, name: target, to: rollbackTo } };
  if (selectedNames && selectedNames.length > 0) {
    return { operation: 'update', input: { ...options, names: [...new Set(selectedNames)] } };
  }
  return { operation: 'update', input: target === allLocked ? { ...options, all: true }
    : { ...options, name: target, ref: ref.trim() || undefined } };
}

export function acceptReview(state: ReviewState, revision: number, request: ReviewRequest, plan: ReviewPlan): ReviewState {
  if (state.revision !== revision || !plan.dryRun || plan.operation !== request.operation) return state;
  return { ...state, preview: { request, plan } };
}

export const reviewGate = planState;

export function canApplyReview(state: ReviewState): boolean {
  const plan = state.preview?.plan;
  return !!plan && plan.dryRun && reviewGate(plan) === 'pass' && /^sha256:[a-f0-9]{64}$/.test(plan.approvalToken);
}

export function riskDeltaCounts(versions: readonly { risk: RiskDelta }[]): Record<keyof RiskDelta, number> {
  const counts = { introduced: 0, resolved: 0, retained: 0 };
  for (const version of versions) {
    for (const kind of riskKinds) counts[kind] += version.risk[kind].length;
  }
  return counts;
}

export const maxDiffLines = 1000;

export function boundedDiff(patch: string) {
  const lines = patch ? patch.split(/\r?\n/, maxDiffLines + 2) : [];
  if (lines.at(-1) === '') lines.pop();
  return { lines: lines.slice(0, maxDiffLines), truncated: lines.length > maxDiffLines };
}
