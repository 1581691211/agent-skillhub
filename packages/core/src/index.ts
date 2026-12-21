import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { scanFiles, exceedsThreshold, SCANNER_VERSION, type Severity } from '@skillhub/scanner';
import { auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { conflict, SkillHubError } from './errors.js';
import { validateName, type SkillTree } from './files.js';
import { scanScope } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { emptyLock, emptyManifest, emptyState, physicalAgents, type AgentId } from './model.js';
import { parseSkill } from './skill.js';
import { acquireSkill, parseSourceInput } from './sources.js';
import { cacheTree, getLockedTree, readObject } from './store.js';
import { applyTransaction, targetDigest, withWriteLock } from './transaction.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { recordVersion } from './history.js';

export { createContext, agentLocations, detectedLocations, visibleAgents } from './context.js';
export { SkillHubError, errorMessage } from './errors.js';
export { scanScope, markNameConflicts } from './inventory.js';
export { agentIds, type AgentId, type Scope } from './model.js';
export type { Change } from './deployment.js';
export { versions } from './history.js';
export { update, rollback, type UpdateOptions, type RollbackOptions } from './upgrade.js';
export { audit, auditSarif, writeAuditReport, type AuditReport, type ScanOptions } from './audit.js';
export { importVercelLock, type ImportOptions } from './migrate.js';

interface MutationOptions extends ScanOptions { dryRun?: boolean; adopt?: boolean }
interface AddOptions extends MutationOptions { skill?: string; ref?: string; agents?: AgentId[]; offline?: boolean }
interface RestoreOptions extends MutationOptions { offline?: boolean }

export async function initialize(context: Context, agents?: AgentId[], dryRun = false) {
  return execute(context, dryRun, async () => {
    const current = await readProject(context);
    if (current.initialized) {
      if (agents && !isDeepStrictEqual(uniqueAgents(agents), uniqueAgents(current.manifest.agents))) conflict('Project is already initialized with a different default Agent list');
      return { initialized: true, alreadyInitialized: true, dryRun, manifest: current.manifest };
    }
    const manifest = emptyManifest(agents ? uniqueAgents(agents) : undefined);
    if (!dryRun) await applyTransaction(context, [], current.snapshot, serializeProject(manifest, emptyLock(), emptyState()));
    return { initialized: !dryRun, alreadyInitialized: false, dryRun, manifest };
  });
}

export async function addSkill(context: Context, input: string, options: AddOptions = {}) {
  return execute(context, options.dryRun, async () => {
    if (options.skill) validateName(options.skill);
    const project = await readProject(context);
    const source = await parseSourceInput(context, input, options.ref);
    const matching = project.lock.skills.filter((skill) => isDeepStrictEqual(skill.source, source) && (!options.skill || skill.name === options.skill));
    if (matching.length > 1) throw new SkillHubError('Choose one locked Skill using --skill');
    let locked = matching[0];
    let tree: SkillTree;
    if (locked) {
      tree = await getLockedTree(context, locked, options.offline ?? false);
      locked = { ...locked, agents: uniqueAgents([...locked.agents, ...(options.agents ?? [])]) };
    } else {
      if (options.offline && source.kind === 'github') throw new SkillHubError('A new GitHub Skill requires network access');
      const acquired = await acquireSkill(context, source, options.skill);
      if (project.lock.skills.some((entry) => entry.name === acquired.metadata.name)) conflict(`Skill ${acquired.metadata.name} already has a different locked source or ref`);
      tree = acquired.tree;
      locked = {
        name: acquired.metadata.name, source, agents: uniqueAgents(options.agents ?? project.manifest.agents),
        path: acquired.path, ...(acquired.commit && { commit: acquired.commit }),
        digest: tree.digest, description: acquired.metadata.description, mode: 'copy',
      };
    }
    setLocked(project.manifest, project.lock, locked);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([locked.name]), options.adopt);
    const scan = await auditTree(tree, locked.name, options);
    const findings = scan.findings;
    const policyFailed = exceedsThreshold(findings, options.failOn ?? 'none');
    if (!options.dryRun && !policyFailed && scan.complete) {
      await cacheTree(context, tree);
      recordVersion(plan.state, locked, 'install');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return { skill: locked, dryRun: !!options.dryRun, coverageComplete: scan.complete, policyFailed, applied: !options.dryRun && !policyFailed && scan.complete, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings, audit: scan };
  });
}

export async function restore(context: Context, options: RestoreOptions = {}) {
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    if (!project.initialized) throw new SkillHubError('Initialize the project first or restore its committed manifest and lockfile');
    const plan = await planDeployment(context, project.lock.skills, project.state, undefined, options.adopt);
    // Validate every source before mutating any Agent directory. Keep at most one tree in memory.
    const findings = [];
    for (const skill of project.lock.skills) {
      const tree = await getLockedTree(context, skill, options.offline ?? false);
      const scan = await auditTree(tree, skill.name, options);
      findings.push({ name: skill.name, findings: scan.findings, complete: scan.complete, audit: scan });
      if (!options.dryRun) await cacheTree(context, tree);
    }
    const policyFailed = findings.some((entry) => exceedsThreshold(entry.findings, options.failOn ?? 'none'));
    const coverageComplete = findings.every((entry) => entry.complete);
    if (!options.dryRun && !policyFailed && coverageComplete) {
      for (const skill of project.lock.skills) recordVersion(plan.state, skill, 'restore');
      const after = serializeProject(project.manifest, project.lock, plan.state);
      // Frozen recovery preserves the exact committed metadata, including JSON formatting.
      after.manifest = project.snapshot.manifest;
      after.lock = project.snapshot.lock;
      await applyTransaction(context, plan.steps, project.snapshot, after);
    }
    return { dryRun: !!options.dryRun, frozen: true, coverageComplete, policyFailed, applied: !options.dryRun && !policyFailed && coverageComplete, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings };
  });
}

export async function removeSkill(context: Context, name: string, dryRun = false) {
  validateName(name);
  return execute(context, dryRun, async () => {
    const project = await readProject(context);
    const locked = project.lock.skills.find((skill) => skill.name === name);
    if (!locked) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
    for (const agent of physicalAgents(locked.agents)) {
      if (!project.state.deployments.some((entry) => entry.name === name && entry.agent === agent) && await targetDigest(context, agent, name) !== null) {
        conflict(`Unmanaged directory cannot be removed: ${join(context.targetRoot(agent), name)}`);
      }
    }
    project.manifest.skills = project.manifest.skills.filter((skill) => skill.name !== name);
    project.lock.skills = project.lock.skills.filter((skill) => skill.name !== name);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]));
    if (!dryRun) {
      recordVersion(plan.state, locked, 'baseline');
      recordVersion(plan.state, locked, 'remove');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return { name, dryRun, changes: plan.changes };
  });
}

export async function verify(context: Context, threshold: Severity | 'none' = 'none') {
  const project = await readProject(context);
  const inventory = await scanScope(context, true);
  const issues = [...inventory.warnings];
  if (!project.initialized) issues.push('Manifest and lockfile have not been initialized');
  if (inventory.pendingRecovery) issues.push('An interrupted transaction requires recovery');
  const findings = [];
  for (const locked of project.lock.skills) {
    for (const agent of physicalAgents(locked.agents)) {
      const item = inventory.items.find((entry) => !entry.legacy && entry.agent === agent && entry.name === locked.name);
      if (item?.status !== 'tracked' || item.digest !== locked.digest) issues.push(`${locked.name} (${agent}): ${item?.status ?? 'missing'}`);
      if (item?.sameNameConflict) issues.push(`${locked.name} (${agent}): conflicting content also discovered under the same name`);
      if (item?.scanComplete === false) issues.push(`${locked.name} (${agent}): scanner finding limit reached`);
      if (item?.findings?.length) findings.push(...item.findings.map((finding) => ({ ...finding, name: locked.name, agent })));
    }
  }
  for (const deployed of project.state.deployments) {
    if (!project.lock.skills.some((skill) => skill.name === deployed.name && physicalAgents(skill.agents).includes(deployed.agent))) issues.push(`${deployed.name} (${deployed.agent}): stale deployment`);
  }
  const policyFailed = exceedsThreshold(findings, threshold);
  return { ok: !issues.length && !policyFailed, issues, policyFailed, threshold, scannerVersion: SCANNER_VERSION, findings, checked: project.lock.skills.length };
}

export async function inspect(context: Context, name: string) {
  validateName(name);
  const project = await readProject(context);
  const inventory = await scanScope(context, true);
  const locked = project.lock.skills.find((skill) => skill.name === name);
  const locations = inventory.items.filter((item) => item.name === name);
  const tree = locked && await readObject(context, locked.digest);
  if (!locked && !locations.length) throw new SkillHubError(`Skill was not found: ${name}`);
  return { name, locked, locations, scannerVersion: SCANNER_VERSION, cached: tree ? { metadata: parseSkill(tree, name), files: tree.files.map((file) => file.path), findings: scanFiles(tree.files) } : null };
}

export async function recover(context: Context) {
  return withWriteLock(context, async (recovered) => ({ recovered }));
}
