import { describe, expect, it } from 'vitest';
import { defaultPreferences } from '../src/backend/preferences.js';
import {
  acceptReview, allLocked, boundedDiff, canApplyReview, editReview, initialReviewState, maxDiffLines,
  reviewGate, reviewRequest, riskDeltaCounts, type ReviewDraft, type ReviewPlan, type RiskDelta,
} from '../src/renderer/views/reviewModel.js';

const token = `sha256:${'a'.repeat(64)}`;
const plan: ReviewPlan = { operation: 'update', dryRun: true, staged: true, applied: false, coverageComplete: true,
  policyFailed: false, policyViolations: [], approvalToken: token, pinnedDigests: {}, changes: [], versions: [] };

describe('Review model', () => {
  it('invalidates the approval token on every option and target edit, including edits back to original values', () => {
    const initial = initialReviewState(defaultPreferences());
    const request = reviewRequest(initial.draft);
    const approved = acceptReview(initial, initial.revision, request, plan);
    expect(canApplyReview(approved)).toBe(true);
    const edits: Partial<ReviewDraft>[] = [
      { target: 'skill' }, { ref: 'next' }, { offline: true }, { adopt: true }, { engine: 'both' }, { failOn: 'none' },
    ];
    for (const patch of edits) {
      const edited = editReview(approved, patch);
      expect(edited.preview).toBeNull();
      expect(canApplyReview(edited)).toBe(false);
      const reverted = editReview(edited, initial.draft);
      expect(acceptReview(reverted, initial.revision, request, plan).preview).toBeNull();
    }
    expect(approved.preview?.plan.approvalToken).toBe(token);
  });

  it('binds the complete preview request to update or rollback and rejects superseded results', () => {
    const initial = initialReviewState(defaultPreferences());
    const draft = { ...initial.draft, target: 'skill', ref: ' main ', offline: true, adopt: true };
    expect(reviewRequest({ ...draft, target: allLocked })).toEqual({ operation: 'update', input: {
      all: true, offline: true, adopt: true, engine: 'builtin', failOn: 'high',
    } });
    expect(reviewRequest(draft)).toEqual({ operation: 'update', input: {
      name: 'skill', ref: 'main', offline: true, adopt: true, engine: 'builtin', failOn: 'high',
    } });
    const rollback = reviewRequest(draft, 'version-id');
    expect(rollback).toEqual({ operation: 'rollback', input: {
      name: 'skill', to: 'version-id', offline: true, adopt: true, engine: 'builtin', failOn: 'high',
    } });
    const started = editReview(initial, draft);
    expect(acceptReview(started, started.revision, rollback, plan).preview).toBeNull();
    const reviewed = acceptReview(started, started.revision, rollback, { ...plan, operation: 'rollback' });
    expect(reviewed.preview?.request).toEqual(rollback);
    expect(canApplyReview(reviewed)).toBe(true);
    expect(acceptReview(editReview(reviewed, {}), started.revision, rollback, { ...plan, operation: 'rollback' }).preview).toBeNull();
  });

  it('requires complete coverage, passing policy and a valid dry-run token', () => {
    const initial = initialReviewState(defaultPreferences());
    expect(reviewGate(null)).toBe('unknown');
    const cases = [
      { coverageComplete: true, policyFailed: false, gate: 'pass', apply: true },
      { coverageComplete: true, policyFailed: true, gate: 'fail', apply: false },
      { coverageComplete: false, policyFailed: false, gate: 'unknown', apply: false },
      { coverageComplete: false, policyFailed: true, gate: 'fail', apply: false },
    ] as const;
    for (const { coverageComplete, policyFailed, gate, apply } of cases) {
      const result = { ...plan, coverageComplete, policyFailed };
      expect(reviewGate(result)).toBe(gate);
      expect(canApplyReview(acceptReview(initial, 0, reviewRequest(initial.draft), result))).toBe(apply);
    }
    for (const invalid of [{ approvalToken: '' }, { approvalToken: 'invalid' }, { dryRun: false }]) {
      expect(canApplyReview(acceptReview(initial, 0, reviewRequest(initial.draft), { ...plan, ...invalid }))).toBe(false);
    }
  });

  it('bounds patches to 1000 lines with correct truncation at the boundary', () => {
    const lines = Array.from({ length: maxDiffLines + 123 }, (_, index) => `+line ${index + 1}`);
    expect(boundedDiff(lines.join('\n'))).toEqual({ lines: lines.slice(0, maxDiffLines), truncated: true });
    expect(boundedDiff(lines.slice(0, maxDiffLines + 1).join('\r\n') + '\r\n').truncated).toBe(true);
    expect(boundedDiff(lines.slice(0, maxDiffLines).join('\n') + '\n')).toEqual({ lines: lines.slice(0, maxDiffLines), truncated: false });
    expect(boundedDiff('')).toEqual({ lines: [], truncated: false });
  });

  it('sums introduced, resolved and retained findings across every reviewed Skill', () => {
    const finding: RiskDelta['introduced'][number] = { engine: 'builtin', rule: 'test', severity: 'high', file: 'SKILL.md', line: 1, message: 'Test' };
    expect(riskDeltaCounts([{ risk: { introduced: [finding, finding], resolved: [], retained: [finding] } },
      { risk: { introduced: [], resolved: [finding], retained: [finding] } }])).toEqual({ introduced: 2, resolved: 1, retained: 2 });
    expect(riskDeltaCounts([])).toEqual({ introduced: 0, resolved: 0, retained: 0 });
  });

  it('builds multi-select update requests and invalidates preview when selectedNames change', () => {
    const initial = initialReviewState(defaultPreferences());
    const multi = editReview(initial, { selectedNames: ['alpha', 'beta'] });
    const req = reviewRequest(multi.draft);
    expect(req).toEqual({
      operation: 'update',
      input: { names: ['alpha', 'beta'], offline: false, adopt: false, engine: 'builtin', failOn: 'high' },
    });
    const accepted = acceptReview(multi, multi.revision, req, plan);
    expect(canApplyReview(accepted)).toBe(true);
    const changed = editReview(accepted, { selectedNames: ['alpha'] });
    expect(changed.preview).toBeNull();
    expect(canApplyReview(changed)).toBe(false);
  });
});
