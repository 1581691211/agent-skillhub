import { describe, expect, test } from 'vitest';
import type { CandidateReadyResult } from '@skillhub/core';
import type { Preferences } from '../src/backend/preferences.js';
import {
  canInstallCandidate, candidateCheckState, discoverPreviewKey, formatInstallCount,
  initialDiscoverDraft, isCandidateStale, publisherInitial, type DiscoverPreviewRecord,
} from '../src/renderer/views/discoverModel.js';

const prefs: Preferences = {
  projects: ['/proj'],
  activeProjectPath: '/proj',
  scope: 'project',
  theme: 'dark',
  language: 'zh-CN',
  scannerEngine: 'builtin',
  scannerPath: null,
  defaultFailOn: 'high',
};

function makeReady(overrides: Partial<CandidateReadyResult> = {}): CandidateReadyResult {
  return {
    status: 'ready',
    skill: {
      name: 'demo',
      source: { kind: 'local', path: '/src', portable: false },
      agents: ['codex'],
      path: '.',
      digest: 'sha256:' + 'a'.repeat(64),
      description: 'Demo skill',
      mode: 'copy',
    },
    alreadyLocked: false,
    staged: true,
    approvalToken: 'sha256:' + 'b'.repeat(64),
    effectiveFailOn: 'high',
    coverageComplete: true,
    policyFailed: false,
    policyViolations: [],
    allowed: true,
    changes: [],
    scannerVersion: 'builtin@0.1',
    findings: [],
    audit: { digest: 'sha256:' + 'a'.repeat(64), engines: [], findings: [], complete: true },
    evidence: {
      declared: { name: 'demo', description: 'Demo skill' },
      staticSignals: { fileCount: 1, totalBytes: 42, scriptFiles: [], hookFiles: [], binaryFiles: [] },
      highlights: [],
      coverage: { complete: true, engines: [], staticOnlyNotice: 'static only' },
    },
    files: [{ path: 'SKILL.md', size: 42, binary: false }],
    skillMarkdown: '# Demo',
    ...overrides,
  };
}

describe('Discover renderer model', () => {
  test('enforces three-state contract: incomplete coverage is always unknown even with 0 findings', () => {
    expect(candidateCheckState(makeReady({ coverageComplete: true, policyFailed: false }))).toBe('pass');
    expect(candidateCheckState(makeReady({ coverageComplete: false, policyFailed: false, findings: [] }))).toBe('unknown');
    expect(candidateCheckState(makeReady({ coverageComplete: true, policyFailed: true }))).toBe('fail');
    expect(candidateCheckState(makeReady({ coverageComplete: true, conflictReason: 'conflict' }))).toBe('fail');
  });

  test('invalidates candidate preview when any review parameter or workspace changes', () => {
    const draft = { ...initialDiscoverDraft(prefs), source: 'acme/skills', skill: 'demo', agents: ['codex' as const] };
    const workspace = 'project:/proj';
    const preview: DiscoverPreviewRecord = {
      key: discoverPreviewKey(draft, workspace),
      sourceInput: draft.source,
      result: makeReady(),
    };

    expect(isCandidateStale(preview, draft, workspace)).toBe(false);
    expect(canInstallCandidate(preview, draft, workspace)).toBe(true);

    expect(isCandidateStale(preview, { ...draft, agents: ['codex', 'claude-code'] }, workspace)).toBe(true);
    expect(canInstallCandidate(preview, { ...draft, agents: ['codex', 'claude-code'] }, workspace)).toBe(false);
    expect(isCandidateStale(preview, { ...draft, failOn: 'low' }, workspace)).toBe(true);
    expect(isCandidateStale(preview, { ...draft, engine: 'both' }, workspace)).toBe(true);
    expect(isCandidateStale(preview, { ...draft, adopt: true }, workspace)).toBe(true);
    expect(isCandidateStale(preview, draft, 'user:')).toBe(true);
  });

  test('blocks install when coverage is incomplete or policy fails', () => {
    const draft = { ...initialDiscoverDraft(prefs), source: '/src' };
    const workspace = 'project:/proj';
    const key = discoverPreviewKey(draft, workspace);

    expect(canInstallCandidate({ key, sourceInput: '/src', result: makeReady({ coverageComplete: false }) }, draft, workspace)).toBe(false);
    expect(canInstallCandidate({ key, sourceInput: '/src', result: makeReady({ policyFailed: true, allowed: false }) }, draft, workspace)).toBe(false);
    expect(formatInstallCount(4_890_768)).toBe('4.89M');
    expect(formatInstallCount(320_535)).toBe('321K');
    expect(formatInstallCount(850)).toBe('850');
    expect(publisherInitial('vercel-labs/agent-skills')).toBe('V');
  });
});
