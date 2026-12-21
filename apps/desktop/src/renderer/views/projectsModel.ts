import type { DesktopApi } from '../../shared/api.js';
import type { Preferences } from '../../backend/preferences.js';
import type { Change, AgentId } from '@skillhub/core';
import type { ProjectSummary } from './libraryModel.js';

type Data<T> = Extract<Awaited<T>, { ok: true }> extends { data: infer D } ? D : never;
export type InstallPlan = Data<ReturnType<DesktopApi['addSkill']>>;
export type RestorePlan = Data<ReturnType<DesktopApi['restore']>>;
export type ImportPlan = Data<ReturnType<DesktopApi['importVercelLock']>>;
export type VerifyResult = Data<ReturnType<DesktopApi['verify']>>;
export type InitializePlan = Data<ReturnType<DesktopApi['initialize']>>;
export type RemovePlan = Data<ReturnType<DesktopApi['removeSkill']>>;
export type Finding = InstallPlan['findings'][number];
export type CheckState = 'pass' | 'fail' | 'unknown';

export const agents = ['codex', 'claude-code', 'gemini-cli', 'antigravity', 'cursor'] as const satisfies readonly AgentId[];
export const engines = ['builtin', 'cisco', 'both'] as const;
export const thresholds = ['none', 'info', 'low', 'medium', 'high', 'critical'] as const;
export const changeActions = ['install', 'replace', 'remove', 'unchanged', 'adopt'] as const;

export interface InstallDraft {
  kind: 'github' | 'local';
  repo: string;
  folder: string;
  ref: string;
  skill: string;
  agents: AgentId[] | null;
  adopt: boolean;
  offline: boolean;
  engine: Preferences['scannerEngine'] | null;
  failOn: Preferences['defaultFailOn'] | null;
}
export interface InstallState {
  draft: InstallDraft;
  preview: { key: string; plan: InstallPlan } | null;
}

export function initialInstallState(): InstallState {
  return {
    draft: { kind: 'github', repo: '', folder: '', ref: '', skill: '', agents: null,
      adopt: false, offline: false, engine: null, failOn: null },
    preview: null,
  };
}

export function editInstall(state: InstallState, patch: Partial<InstallDraft>): InstallState {
  return { draft: { ...state.draft, ...patch }, preview: null };
}

export function workspaceKey(prefs: Preferences): string {
  return JSON.stringify([prefs.scope, prefs.scope === 'project' ? prefs.activeProjectPath : null,
    prefs.scannerEngine, prefs.scannerPath, prefs.defaultFailOn]);
}

export function installInput(draft: InstallDraft, prefs: Preferences, summary: ProjectSummary) {
  return {
    source: draft.kind === 'github' ? 'github:' + draft.repo.trim() : draft.folder,
    ref: draft.kind === 'github' ? draft.ref.trim() || undefined : undefined,
    skill: draft.kind === 'github' ? draft.skill.trim() || undefined : undefined,
    agents: draft.agents ?? summary.manifest.agents,
    adopt: draft.adopt, offline: draft.offline,
    engine: draft.engine ?? prefs.scannerEngine, failOn: draft.failOn ?? prefs.defaultFailOn,
  };
}

export function installKey(draft: InstallDraft, prefs: Preferences, summary: ProjectSummary): string {
  return JSON.stringify([workspaceKey(prefs), summary.root, installInput(draft, prefs, summary),
    summary.manifest, summary.lock, summary.deployments, summary.historyCount]);
}

export function summarizeChanges(changes: readonly Pick<Change, 'action'>[]): Record<Change['action'], number> {
  const counts = { install: 0, replace: 0, remove: 0, unchanged: 0, adopt: 0 };
  for (const change of changes) counts[change.action]++;
  return counts;
}

export function planState(plan: { coverageComplete: boolean; policyFailed: boolean } | null): CheckState {
  if (plan?.policyFailed) return 'fail';
  return plan?.coverageComplete === true ? 'pass' : 'unknown';
}

export function verifyState(result: Pick<VerifyResult, 'ok' | 'issues' | 'policyFailed'> | null): CheckState {
  if (!result) return 'unknown';
  if (result.policyFailed || result.issues.some(issue => !issue.endsWith(': scanner finding limit reached'))) return 'fail';
  if (result.issues.length) return 'unknown';
  return result.ok ? 'pass' : 'fail';
}
