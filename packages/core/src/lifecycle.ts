import { SCANNER_VERSION, type Finding } from '@skillhub/scanner';
import { auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { SkillHubError } from './errors.js';
import { validateName } from './files.js';
import { recordVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import { type LockedSkill } from './model.js';
import { execute, setLocked } from './operations.js';
import { evaluateMutationPolicy, type PolicySubject } from './policy.js';
import { cacheTree, getLockedTree } from './store.js';
import { applyTransaction } from './transaction.js';

export interface LifecycleOptions extends ScanOptions {
  dryRun?: boolean;
  offline?: boolean;
  adopt?: boolean;
}

function withEnabled(skill: LockedSkill, enabled: boolean): LockedSkill {
  if (enabled) {
    const { enabled: _ignored, ...rest } = skill;
    return rest;
  }
  return { ...skill, enabled: false };
}

/** Non-destructively disable (quarantine to content cache) or re-enable a locked Skill via WAL transaction. */
export async function setSkillEnabled(context: Context, name: string, enabled: boolean, options: LifecycleOptions = {}) {
  validateName(name);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const existing = project.lock.skills.find((entry) => entry.name === name);
    if (!existing) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
    const tree = await getLockedTree(context, existing, options.offline ?? false);
    const nextLocked = withEnabled(existing, enabled);
    setLocked(project.manifest, project.lock, nextLocked);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]), !!options.adopt);

    let findings: Finding[] = [];
    let coverageComplete = true;
    let policyFailed = false;
    let policyViolations: string[] = [];
    if (enabled) {
      const scan = await auditTree(tree, name, options);
      findings = scan.findings;
      const gate = evaluateMutationPolicy(project.manifest.policy, [{ name, source: nextLocked.source, findings, complete: scan.complete }], options.failOn);
      coverageComplete = gate.coverageComplete;
      policyFailed = gate.policyFailed;
      policyViolations = gate.policyViolations;
    }
    const applied = !options.dryRun && coverageComplete && !policyFailed;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, nextLocked, enabled ? 'enable' : 'disable');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      name,
      enabled,
      skill: nextLocked,
      dryRun: !!options.dryRun,
      coverageComplete,
      policyFailed,
      policyViolations,
      applied,
      changes: plan.changes,
      findings,
      scannerVersion: SCANNER_VERSION,
    };
  });
}

export async function listPresets(context: Context) {
  const project = await readProject(context);
  const presets = project.manifest.presets ?? {};
  return {
    scope: context.scope,
    initialized: project.initialized,
    presets: Object.entries(presets).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([name, skills]) => ({ name, skills })),
    skills: project.lock.skills.map((skill) => ({ name: skill.name, enabled: skill.enabled !== false })),
  };
}

export async function savePreset(context: Context, presetName: string, skillNames: string[], options: { dryRun?: boolean } = {}) {
  validateName(presetName);
  const unique = [...new Set(skillNames.map((name) => { validateName(name); return name; }))].sort((a, b) => a.localeCompare(b, 'en'));
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    if (!project.initialized) throw new SkillHubError('Initialize the project first before saving presets');
    for (const skillName of unique) {
      if (!project.lock.skills.some((entry) => entry.name === skillName)) {
        throw new SkillHubError(`Preset Skill is not in the lockfile: ${skillName}`);
      }
    }
    const presets = { ...(project.manifest.presets ?? {}), [presetName]: unique };
    project.manifest.presets = presets;
    if (!options.dryRun) {
      await applyTransaction(context, [], project.snapshot, serializeProject(project.manifest, project.lock, project.state));
    }
    return { name: presetName, skills: unique, dryRun: !!options.dryRun, applied: !options.dryRun, presets };
  });
}

export async function deletePreset(context: Context, presetName: string, options: { dryRun?: boolean } = {}) {
  validateName(presetName);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const presets = { ...(project.manifest.presets ?? {}) };
    if (!(presetName in presets)) throw new SkillHubError(`Preset was not found: ${presetName}`);
    delete presets[presetName];
    if (Object.keys(presets).length) project.manifest.presets = presets;
    else delete project.manifest.presets;
    if (!options.dryRun) {
      await applyTransaction(context, [], project.snapshot, serializeProject(project.manifest, project.lock, project.state));
    }
    return { name: presetName, dryRun: !!options.dryRun, applied: !options.dryRun, presets };
  });
}

/** Atomically switch which locked Skills are enabled to match a saved preset in one WAL transaction. */
export async function applyPreset(context: Context, presetName: string, options: LifecycleOptions = {}) {
  validateName(presetName);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const presetSkills = project.manifest.presets?.[presetName];
    if (!presetSkills) throw new SkillHubError(`Preset was not found: ${presetName}`);
    const desiredSet = new Set(presetSkills);
    for (const skillName of desiredSet) {
      if (!project.lock.skills.some((entry) => entry.name === skillName)) {
        throw new SkillHubError(`Preset references unlocked Skill: ${skillName}`);
      }
    }

    const trees = new Map<string, Awaited<ReturnType<typeof getLockedTree>>>();
    const findings: Array<{ name: string; findings: Finding[]; complete: boolean }> = [];
    const subjects: PolicySubject[] = [];
    const updated: Array<{ skill: LockedSkill; enabled: boolean; changed: boolean }> = [];

    for (const existing of [...project.lock.skills]) {
      const enabled = desiredSet.has(existing.name);
      const changed = (existing.enabled !== false) !== enabled;
      const tree = await getLockedTree(context, existing, options.offline ?? false);
      trees.set(existing.name, tree);
      const next = withEnabled(existing, enabled);
      if (enabled) {
        const scan = await auditTree(tree, existing.name, options);
        findings.push({ name: existing.name, findings: scan.findings, complete: scan.complete });
        subjects.push({ name: existing.name, source: next.source, findings: scan.findings, complete: scan.complete });
      }
      setLocked(project.manifest, project.lock, next);
      updated.push({ skill: next, enabled, changed });
    }

    const plan = await planDeployment(context, project.lock.skills, project.state, undefined, !!options.adopt);
    const gate = evaluateMutationPolicy(project.manifest.policy, subjects, options.failOn);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      for (const tree of trees.values()) await cacheTree(context, tree);
      for (const item of updated) {
        if (item.changed) recordVersion(plan.state, item.skill, item.enabled ? 'enable' : 'disable');
      }
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      preset: presetName,
      enabled: updated.filter((item) => item.enabled).map((item) => item.skill.name),
      disabled: updated.filter((item) => !item.enabled).map((item) => item.skill.name),
      dryRun: !!options.dryRun,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      applied,
      changes: plan.changes,
      findings,
      scannerVersion: SCANNER_VERSION,
    };
  });
}
