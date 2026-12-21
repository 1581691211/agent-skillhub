import { exceedsThreshold, SCANNER_VERSION } from '@skillhub/scanner';
import { auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { conflict, SkillHubError } from './errors.js';
import { assertSafeDirectory, readTree, validateName } from './files.js';
import { recordVersion } from './history.js';
import { scanScope } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { type AgentId, type LockedSkill } from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { parseSkill } from './skill.js';
import { cacheTree, getLockedTree } from './store.js';
import { applyTransaction } from './transaction.js';

export interface AdoptOptions extends ScanOptions {
  agent?: AgentId;
  legacy?: boolean;
  agents?: AgentId[];
  dryRun?: boolean;
}

export interface SyncAgentsOptions extends ScanOptions {
  dryRun?: boolean;
  adopt?: boolean;
  offline?: boolean;
}

/** Register an existing untracked Skill in-place into the manifest, lockfile and cache, optionally syncing it to additional Agents. */
export async function adoptSkill(context: Context, name: string, options: AdoptOptions = {}) {
  validateName(name);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    if (project.lock.skills.some((entry) => entry.name === name)) {
      conflict(`Skill ${name} is already locked; use sync or resolve instead`);
    }
    const inventory = await scanScope(context, false);
    const matching = inventory.items.filter((item) => item.name === name && (
      !options.agent || (item.agent === options.agent && item.legacy === Boolean(options.legacy))
    ));
    const candidates = matching.filter((item) => item.status === 'untracked');
    if (!candidates.length) {
      const blocked = matching[0];
      if (blocked) throw new SkillHubError(`Cannot adopt ${name} (${blocked.status}): ${blocked.issue ?? blocked.path}`);
      throw new SkillHubError(`Untracked Skill was not found: ${name}`);
    }
    const distinctDigests = new Set(candidates.map((item) => item.digest).filter(Boolean));
    if (distinctDigests.size > 1) {
      conflict(`Multiple untracked copies of ${name} have different contents; choose one with --from <agent>`);
    }
    const selected = candidates.find((item) => !item.legacy) ?? candidates[0]!;
    await assertSafeDirectory(context.root, selected.path);
    const tree = await readTree(selected.path);
    const metadata = parseSkill(tree, name);

    const inferredAgents = candidates.some((item) => !item.legacy)
      ? candidates.filter((item) => !item.legacy).map((item) => item.agent)
      : [selected.agent];
    const targetAgents = uniqueAgents(options.agents?.length ? options.agents : inferredAgents);

    const locked: LockedSkill = {
      name,
      source: { kind: 'local', path: selected.path, portable: false },
      agents: targetAgents,
      path: '.',
      digest: tree.digest,
      description: metadata.description,
      mode: 'copy',
    };
    setLocked(project.manifest, project.lock, locked);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]), true);
    const scan = await auditTree(tree, name, options);
    const policyFailed = exceedsThreshold(scan.findings, options.failOn ?? 'none');
    const applied = !options.dryRun && !policyFailed && scan.complete;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, locked, 'adopt');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      skill: locked,
      adoptedFrom: { agent: selected.agent, path: selected.path, legacy: selected.legacy },
      dryRun: !!options.dryRun,
      coverageComplete: scan.complete,
      policyFailed,
      applied,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      findings: scan.findings,
      audit: scan,
    };
  });
}

/** Transactionally update which Agents receive a locked Skill without duplicating lock entries. */
export async function setSkillAgents(context: Context, name: string, targetAgents: AgentId[], options: SyncAgentsOptions = {}) {
  validateName(name);
  const nextAgents = uniqueAgents(targetAgents);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const existing = project.lock.skills.find((entry) => entry.name === name);
    if (!existing) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
    const tree = await getLockedTree(context, existing, options.offline ?? false);
    const scan = await auditTree(tree, name, options);
    const policyFailed = exceedsThreshold(scan.findings, options.failOn ?? 'none');
    const updated: LockedSkill = { ...existing, agents: nextAgents };
    setLocked(project.manifest, project.lock, updated);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]), !!options.adopt);
    const applied = !options.dryRun && !policyFailed && scan.complete;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, updated, 'sync');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      skill: updated,
      previousAgents: existing.agents,
      dryRun: !!options.dryRun,
      coverageComplete: scan.complete,
      policyFailed,
      applied,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      findings: scan.findings,
      audit: scan,
    };
  });
}
