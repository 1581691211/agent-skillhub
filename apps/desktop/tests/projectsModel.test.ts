import { describe, expect, it } from 'vitest';
import { editInstall, initialInstallState, installKey, planState, summarizeChanges, verifyState, type InstallDraft, type InstallPlan } from '../src/renderer/views/projectsModel.js';
import { defaultPreferences } from '../src/backend/preferences.js';
import type { ProjectSummary } from '../src/renderer/views/libraryModel.js';

const summary: ProjectSummary = {
  scope: 'project', root: 'C:/project', dataHome: 'C:/data', initialized: true, pendingRecovery: false,
  manifest: { schemaVersion: 1, agents: ['codex'], skills: [] },
  lock: { schemaVersion: 1, digestAlgorithm: 'sha256-tree-v1', skills: [] },
  deployments: [], historyCount: 0, warnings: [],
};

describe('Projects model', () => {
  it('invalidates a preview for every editable install input', () => {
    const initial = initialInstallState();
    const state = { ...initial, preview: { key: 'preview', plan: {} as InstallPlan } };
    const edits: Partial<InstallDraft>[] = [
      { kind: 'local' }, { repo: 'owner/repo' }, { folder: 'C:/source' }, { ref: 'main' },
      { skill: 'test' }, { agents: ['codex'] }, { adopt: true }, { offline: true },
      { engine: 'both' }, { failOn: 'critical' },
    ];
    for (const patch of edits) {
      const edited = editInstall(state, patch);
      expect(edited.preview).toBeNull();
      expect(edited.draft).toMatchObject(patch);
    }
    expect(state.preview.key).toBe('preview');
  });

  it('keys the preview to inputs, policy, workspace and metadata', () => {
    const draft = initialInstallState().draft;
    const prefs = defaultPreferences();
    const key = installKey(draft, prefs, summary);
    expect(installKey(draft, { ...prefs, language: 'en' }, summary)).toBe(key);
    expect(installKey({ ...draft, offline: true }, prefs, summary)).not.toBe(key);
    expect(installKey(draft, { ...prefs, defaultFailOn: 'none' }, summary)).not.toBe(key);
    expect(installKey(draft, { ...prefs, scope: 'user' }, summary)).not.toBe(key);
    expect(installKey(draft, prefs, { ...summary, historyCount: 1 })).not.toBe(key);
  });

  it('counts every deployment action, retaining zero counts', () => {
    expect(summarizeChanges([{ action: 'install' }, { action: 'install' }, { action: 'replace' },
      { action: 'remove' }, { action: 'adopt' }, { action: 'unchanged' }])).toEqual({
      install: 2, replace: 1, remove: 1, adopt: 1, unchanged: 1,
    });
    expect(summarizeChanges([])).toEqual({ install: 0, replace: 0, remove: 0, adopt: 0, unchanged: 0 });
  });

  it('reports pass, fail or unknown without passing incomplete coverage', () => {
    expect(planState(null)).toBe('unknown');
    expect(planState({ coverageComplete: false, policyFailed: false })).toBe('unknown');
    expect(planState({ coverageComplete: false, policyFailed: true })).toBe('fail');
    expect(planState({ coverageComplete: true, policyFailed: true })).toBe('fail');
    expect(planState({ coverageComplete: true, policyFailed: false })).toBe('pass');
    expect(verifyState(null)).toBe('unknown');
    expect(verifyState({ ok: true, issues: [], policyFailed: false })).toBe('pass');
    expect(verifyState({ ok: false, issues: ['test (codex): scanner finding limit reached'], policyFailed: false })).toBe('unknown');
    expect(verifyState({ ok: false, issues: ['test (codex): missing'], policyFailed: false })).toBe('fail');
    expect(verifyState({ ok: false, issues: [], policyFailed: true })).toBe('fail');
  });
});
