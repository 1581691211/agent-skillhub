import { describe, expect, test } from 'vitest';
import type { BatchAdoptResult, ScanAdoptCandidatesResult } from '@skillhub/core';
import {
  batchCheckState, batchPlanKey, buildBatchSelections, canCommitBatch, initBatchChoices,
} from '../src/renderer/components/batchAdoptModel.js';

const scanFixture: ScanAdoptCandidatesResult = {
  scope: 'project',
  root: '/proj',
  initialized: true,
  pendingRecovery: false,
  warnings: [],
  summary: {
    totalGroups: 2,
    readyGroups: 1,
    conflictGroups: 1,
    alreadyLockedCount: 1,
    externalLinkCount: 0,
    invalidCount: 0,
    detectedAgents: ['claude-code', 'codex'],
  },
  groups: [
    {
      name: 'ready-skill',
      description: 'Clean untracked skill',
      alreadyLocked: false,
      conflict: false,
      variants: [{
        digest: 'sha256:' + '1'.repeat(64),
        description: 'Clean untracked skill',
        primaryAgent: 'codex',
        primaryPath: '/proj/.agents/skills/ready-skill',
        primaryLegacy: false,
        locations: [{ agent: 'codex', path: '/proj/.agents/skills/ready-skill', visibleTo: ['codex'], legacy: false }],
        defaultTargetAgents: ['codex'],
        filesCount: 2,
        findingsCount: 0,
        scanComplete: true,
      }],
    },
    {
      name: 'conflict-skill',
      description: 'Differs across agents',
      alreadyLocked: false,
      conflict: true,
      variants: [
        {
          digest: 'sha256:' + '2'.repeat(64),
          description: 'Codex copy',
          primaryAgent: 'codex',
          primaryPath: '/proj/.agents/skills/conflict-skill',
          primaryLegacy: false,
          locations: [{ agent: 'codex', path: '/proj/.agents/skills/conflict-skill', visibleTo: ['codex'], legacy: false }],
          defaultTargetAgents: ['codex'],
          filesCount: 1,
          findingsCount: 0,
          scanComplete: true,
        },
        {
          digest: 'sha256:' + '3'.repeat(64),
          description: 'Claude copy',
          primaryAgent: 'claude-code',
          primaryPath: '/proj/.claude/skills/conflict-skill',
          primaryLegacy: false,
          locations: [{ agent: 'claude-code', path: '/proj/.claude/skills/conflict-skill', visibleTo: ['claude-code'], legacy: false }],
          defaultTargetAgents: ['claude-code'],
          filesCount: 2,
          findingsCount: 0,
          scanComplete: true,
          diffFromFirst: { added: 1, modified: 1, deleted: 0 },
        },
      ],
    },
  ],
  skipped: [],
};

function makeResult(overrides: Partial<BatchAdoptResult> = {}): BatchAdoptResult {
  return {
    dryRun: true,
    applied: false,
    approvalToken: 'sha256:' + 'a'.repeat(64),
    effectiveFailOn: 'high',
    coverageComplete: true,
    policyFailed: false,
    policyViolations: [],
    changes: [],
    scannerVersion: 'builtin@0.1',
    adopted: [],
    ...overrides,
  };
}

describe('BatchAdopt renderer model', () => {
  test('auto-selects non-conflicting groups and leaves conflict groups unselected until user picks a variant', () => {
    const choices = initBatchChoices(scanFixture);
    expect(choices['ready-skill']?.selected).toBe(true);
    expect(choices['conflict-skill']?.selected).toBe(false);
    expect(choices['conflict-skill']?.variantDigest).toBeNull();

    const initialSelections = buildBatchSelections(scanFixture, choices);
    expect(initialSelections).toHaveLength(1);
    expect(initialSelections[0]).toMatchObject({ name: 'ready-skill', fromAgent: 'codex' });

    // Choosing a variant for conflict-skill includes it with its exact digest
    choices['conflict-skill'] = {
      selected: true,
      variantDigest: 'sha256:' + '3'.repeat(64),
      agents: ['claude-code'],
    };
    const nextSelections = buildBatchSelections(scanFixture, choices);
    expect(nextSelections).toHaveLength(2);
    expect(nextSelections[1]).toMatchObject({ name: 'conflict-skill', fromAgent: 'claude-code', expectedDigest: 'sha256:' + '3'.repeat(64) });
  });

  test('enforces three-state badge and invalidates preview when selections or scan policy change', () => {
    expect(batchCheckState(makeResult({ coverageComplete: true, policyFailed: false }))).toBe('pass');
    expect(batchCheckState(makeResult({ coverageComplete: false, policyFailed: false }))).toBe('unknown');
    expect(batchCheckState(makeResult({ coverageComplete: true, policyFailed: true }))).toBe('fail');

    const selections = buildBatchSelections(scanFixture, initBatchChoices(scanFixture));
    const keyA = batchPlanKey(selections, 'builtin', 'high');
    const keyB = batchPlanKey(selections, 'both', 'high');
    const preview = { key: keyA, result: makeResult() };

    expect(canCommitBatch(preview, keyA)).toBe(true);
    expect(canCommitBatch(preview, keyB)).toBe(false);
    expect(canCommitBatch({ key: keyA, result: makeResult({ coverageComplete: false }) }, keyA)).toBe(false);
    expect(canCommitBatch({ key: keyA, result: makeResult({ policyFailed: true }) }, keyA)).toBe(false);
  });
});
