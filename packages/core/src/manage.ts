import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SCANNER_VERSION } from '@skillhub/scanner';
import { auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { conflict, SkillHubError } from './errors.js';
import { assertSafeDirectory, atomicText, digestAt, readTree, stableJson, statOrNone, validateName, writeTree } from './files.js';
import { recordVersion } from './history.js';
import { scanScope } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { type AgentId, type LockedSkill } from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { evaluateMutationPolicy } from './policy.js';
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
    const gate = evaluateMutationPolicy(project.manifest.policy, [{ name, source: locked.source, findings: scan.findings, complete: scan.complete }], options.failOn);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, locked, 'adopt');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      skill: locked,
      adoptedFrom: { agent: selected.agent, path: selected.path, legacy: selected.legacy },
      dryRun: !!options.dryRun,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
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
    const updated: LockedSkill = { ...existing, agents: nextAgents };
    const gate = evaluateMutationPolicy(project.manifest.policy, [{ name, source: updated.source, findings: scan.findings, complete: scan.complete }], options.failOn);
    setLocked(project.manifest, project.lock, updated);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([name]), !!options.adopt);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, updated, 'sync');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      skill: updated,
      previousAgents: existing.agents,
      dryRun: !!options.dryRun,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      applied,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      findings: scan.findings,
      audit: scan,
    };
  });
}

export interface RemoveUntrackedOptions {
  agent?: AgentId;
  legacy?: boolean;
  dryRun?: boolean;
  backup?: boolean;
}

/** Safely remove an untracked Skill directory inside a managed Agent root, with optional verified backup (on by default). */
export async function removeUntrackedSkill(context: Context, name: string, options: RemoveUntrackedOptions = {}) {
  validateName(name);
  const backup = options.backup !== false;
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const inventory = await scanScope(context, false);
    const matching = inventory.items.filter((item) => item.name === name && (
      !options.agent || (item.agent === options.agent && item.legacy === Boolean(options.legacy))
    ));
    const candidates = matching.filter((item) => item.status === 'untracked');
    if (!candidates.length) {
      const link = matching.find((item) => item.status === 'external-link');
      if (link) conflict(`Refusing to delete symbolic link directory: ${link.path}`);
      if (project.lock.skills.some((entry) => entry.name === name)) {
        throw new SkillHubError(`Skill ${name} is locked; use standard remove instead of --untracked`);
      }
      throw new SkillHubError(`Untracked Skill was not found: ${name}`);
    }
    if (candidates.length > 1) {
      conflict(`Multiple untracked copies of ${name} exist; specify --agent to choose which directory to delete`);
    }
    const target = candidates[0]!;
    await assertSafeDirectory(context.root, target.path);
    const info = await statOrNone(target.path);
    if (!info?.isDirectory() || info.isSymbolicLink()) conflict(`Target is not a regular Skill directory: ${target.path}`);
    const tree = await readTree(target.path);

    let backupPath: string | null = null;
    if (!options.dryRun) {
      const txId = randomUUID();
      const staging = join(dirname(target.path), `.skillhub-rm-${txId}`);
      const stagedTarget = join(staging, name);
      const journalFile = join(context.stateDir, `untracked-removal-${txId}.json`);
      await assertSafeDirectory(context.root, staging);
      await mkdir(staging, { recursive: true });
      if (await digestAt(target.path) !== tree.digest) {
        await rm(staging, { recursive: true, force: true });
        conflict(`Untracked Skill changed before removal: ${target.path}`);
      }
      await rename(target.path, stagedTarget);
      let moved = true;
      try {
        const movedTree = await readTree(stagedTarget);
        if (movedTree.digest !== tree.digest) {
          await rename(stagedTarget, target.path);
          moved = false;
          conflict(`Untracked Skill changed during removal: ${target.path}`);
        }
        if (backup) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          backupPath = join(context.dataHome, 'backups', `removed-${name}-${stamp}-${txId.slice(0, 8)}`);
        }
        await atomicText(journalFile, stableJson({ id: txId, phase: 'staged', targetPath: target.path, stagedTarget, backupPath, digest: tree.digest }));
        if (backupPath) {
          await mkdir(dirname(backupPath), { recursive: true });
          await writeTree(backupPath, movedTree);
          const verified = await readTree(backupPath);
          if (verified.digest !== tree.digest) conflict(`Backup verification failed before deletion: ${backupPath}`);
        }
        await atomicText(journalFile, stableJson({ id: txId, phase: 'committed', targetPath: target.path, stagedTarget, backupPath, digest: tree.digest }));
        moved = false;
        await rm(staging, { recursive: true, force: true });
        await atomicText(journalFile, null);
      } catch (error) {
        if (moved && await statOrNone(stagedTarget) && !await statOrNone(target.path)) {
          await rename(stagedTarget, target.path).catch(() => undefined);
        }
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        await atomicText(journalFile, null).catch(() => undefined);
        throw error;
      }
    }
    return {
      name,
      agent: target.agent,
      legacy: target.legacy,
      path: target.path,
      digest: tree.digest,
      bytes: tree.bytes,
      filesCount: tree.files.length,
      backup,
      backupPath,
      dryRun: !!options.dryRun,
      removed: !options.dryRun,
    };
  });
}
