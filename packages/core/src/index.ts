import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { scanFiles, exceedsThreshold, SCANNER_VERSION, type Severity } from '@skillhub/scanner';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { conflict, SkillHubError } from './errors.js';
import { validateName, type SkillTree } from './files.js';
import { scanScope } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { emptyLock, emptyManifest, emptyState, agentSchema, type AgentId, type LockedSkill, type Manifest, type Lock } from './model.js';
import { parseSkill } from './skill.js';
import { acquireSkill, parseSourceInput } from './sources.js';
import { cacheTree, getLockedTree, readObject } from './store.js';
import { applyTransaction, pendingTransaction, targetDigest, withWriteLock } from './transaction.js';

export { createContext, agentLocations, detectedLocations, visibleAgents } from './context.js';
export { SkillHubError, errorMessage } from './errors.js';
export { scanScope, markNameConflicts } from './inventory.js';
export { agentIds, type AgentId, type Scope } from './model.js';
export type { Change } from './deployment.js';

interface MutationOptions { dryRun?: boolean; adopt?: boolean; failOn?: Severity | 'none' }
interface AddOptions extends MutationOptions { skill?: string; ref?: string; agents?: AgentId[]; offline?: boolean }
interface RestoreOptions extends MutationOptions { offline?: boolean }

function uniqueAgents(agents: AgentId[]): AgentId[] {
  const ids = [...new Set(agents.map((agent) => agentSchema.parse(agent)))];
  if (!ids.length) throw new SkillHubError('At least one Agent is required');
  return ids.sort();
}

async function execute<T>(context: Context, dryRun: boolean | undefined, action: () => Promise<T>): Promise<T> {
  if (dryRun) {
    if (await pendingTransaction(context)) conflict('Run skillhub recover before planning another operation');
    return action();
  }
  return withWriteLock(context, action);
}

function setLocked(manifest: Manifest, lock: Lock, skill: LockedSkill): void {
  manifest.skills = [...manifest.skills.filter((entry) => entry.name !== skill.name), { name: skill.name, source: skill.source, agents: skill.agents }].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  lock.skills = [...lock.skills.filter((entry) => entry.name !== skill.name), skill].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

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
    const findings = scanFiles(tree.files);
    const policyFailed = exceedsThreshold(findings, options.failOn ?? 'none');
    if (!options.dryRun && !policyFailed) {
      await cacheTree(context, tree);
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return { skill: locked, dryRun: !!options.dryRun, policyFailed, applied: !options.dryRun && !policyFailed, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings };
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
      findings.push({ name: skill.name, findings: scanFiles(tree.files) });
      if (!options.dryRun) await cacheTree(context, tree);
    }
    const policyFailed = findings.some((entry) => exceedsThreshold(entry.findings, options.failOn ?? 'none'));
    if (!options.dryRun && !policyFailed) {
      const after = serializeProject(project.manifest, project.lock, plan.state);
      // Frozen recovery preserves the exact committed metadata, including JSON formatting.
      after.manifest = project.snapshot.manifest;
      after.lock = project.snapshot.lock;
      await applyTransaction(context, plan.steps, project.snapshot, after);
    }
    return { dryRun: !!options.dryRun, frozen: true, policyFailed, applied: !options.dryRun && !policyFailed, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings };
  });
}

export async function removeSkill(context: Context, name: string, dryRun = false) {
  validateName(name);
  return execute(context, dryRun, async () => {
    const project = await readProject(context);
    const locked = project.lock.skills.find((skill) => skill.name === name);
    if (!locked) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
    for (const agent of locked.agents) {
      if (!project.state.deployments.some((entry) => entry.name === name && entry.agent === agent) && await targetDigest(context, agent, name) !== null) {
        conflict(`Unmanaged directory cannot be removed: ${join(context.targetRoot(agent), name)}`);
      }
    }
    project.manifest.skills = project.manifest.skills.filter((skill) => skill.name !== name);
    project.lock.skills = project.lock.skills.filter((skill) => skill.name !== name);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]));
    if (!dryRun) await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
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
    for (const agent of locked.agents) {
      const item = inventory.items.find((entry) => !entry.legacy && entry.agent === agent && entry.name === locked.name);
      if (item?.status !== 'tracked' || item.digest !== locked.digest) issues.push(`${locked.name} (${agent}): ${item?.status ?? 'missing'}`);
      if (item?.sameNameConflict) issues.push(`${locked.name} (${agent}): conflicting content also discovered under the same name`);
      if (item?.findings?.length) findings.push(...item.findings.map((finding) => ({ ...finding, name: locked.name, agent })));
    }
  }
  for (const deployed of project.state.deployments) {
    if (!project.lock.skills.some((skill) => skill.name === deployed.name && skill.agents.includes(deployed.agent))) issues.push(`${deployed.name} (${deployed.agent}): stale deployment`);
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
