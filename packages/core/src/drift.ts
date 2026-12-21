import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { SCANNER_VERSION } from '@skillhub/scanner';
import { auditTree, compareFindings, summarizeRiskHighlights, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { type Change } from './deployment.js';
import { compareTrees } from './diff.js';
import { conflict, SkillHubError } from './errors.js';
import { assertSafeDirectory, readTree, statOrNone, validateName, writeTree } from './files.js';
import { recordVersion } from './history.js';
import { scanScope, type InventoryItem } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { physicalAgent, physicalAgents, type AgentId, type LockedSkill, type State } from './model.js';
import { execute, setLocked } from './operations.js';
import { evaluateMutationPolicy } from './policy.js';
import { parseSkill } from './skill.js';
import { cacheTree, getLockedTree } from './store.js';
import { applyTransaction, targetDigest, type Step } from './transaction.js';

export const driftStrategies = ['keep-local', 'restore-locked', 'fork-backup'] as const;
export type DriftStrategy = typeof driftStrategies[number];

export interface InspectDriftOptions extends ScanOptions {
  agent?: AgentId;
  patch?: boolean;
  offline?: boolean;
}

export interface ResolveDriftOptions extends InspectDriftOptions {
  dryRun?: boolean;
  backupDir?: string;
}

async function locateDrift(context: Context, name: string, agent?: AgentId): Promise<{
  project: Awaited<ReturnType<typeof readProject>>;
  locked: LockedSkill;
  drifted: InventoryItem;
}> {
  validateName(name);
  const project = await readProject(context);
  const locked = project.lock.skills.find((entry) => entry.name === name);
  if (!locked) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
  const targetAgent = agent ? physicalAgent(agent, context.scope) : undefined;
  const inventory = await scanScope(context, false);
  const modified = inventory.items.filter((item) => !item.legacy && item.name === name && item.status === 'modified' && (!targetAgent || item.agent === targetAgent));
  if (!modified.length) throw new SkillHubError(`No drifted deployment found for ${name}`);
  if (modified.length > 1) conflict(`Multiple drifted copies of ${name} exist; choose one with --agent`);
  return { project, locked, drifted: modified[0]! };
}

/** Compare a locally modified deployment against its locked version, including bounded patches and risk delta. */
export async function inspectDrift(context: Context, name: string, options: InspectDriftOptions = {}) {
  const { locked, drifted } = await locateDrift(context, name, options.agent);
  const lockedTree = await getLockedTree(context, locked, options.offline ?? false);
  await assertSafeDirectory(context.root, drifted.path);
  const diskTree = await readTree(drifted.path);
  const lockedAudit = await auditTree(lockedTree, name, options);
  const diskAudit = await auditTree(diskTree, name, options);
  const diff = compareTrees(lockedTree, diskTree, !!options.patch);
  const risk = compareFindings(lockedAudit.findings, diskAudit.findings);
  return {
    name,
    agent: drifted.agent,
    path: drifted.path,
    locked,
    diskDigest: diskTree.digest,
    diff,
    lockedAudit,
    diskAudit,
    risk,
    highlights: summarizeRiskHighlights(diff.files, risk),
    coverageComplete: lockedAudit.complete && diskAudit.complete,
    scannerVersion: SCANNER_VERSION,
  };
}

/** Resolve a drifted deployment via WAL transaction: keep-local, restore-locked, or fork-backup. */
export async function resolveDrift(context: Context, name: string, strategy: DriftStrategy, options: ResolveDriftOptions = {}) {
  if (!driftStrategies.includes(strategy)) throw new SkillHubError(`Unknown drift strategy: ${strategy}`);
  return execute(context, options.dryRun, async () => {
    const { project, locked, drifted } = await locateDrift(context, name, options.agent);
    const lockedTree = await getLockedTree(context, locked, options.offline ?? false);
    await assertSafeDirectory(context.root, drifted.path);
    const diskTree = await readTree(drifted.path);
    const lockedAudit = await auditTree(lockedTree, name, options);
    const diskAudit = await auditTree(diskTree, name, options);
    const diff = compareTrees(lockedTree, diskTree, !!options.patch);
    const risk = compareFindings(lockedAudit.findings, diskAudit.findings);

    const changes: Change[] = [];
    const steps: Step[] = [];
    const nextState: State = { ...project.state, deployments: [...project.state.deployments], history: [...project.state.history] };
    let nextLocked: LockedSkill = locked;
    let backupPath: string | null = null;
    const activeAudit = strategy === 'keep-local' ? diskAudit : lockedAudit;

    if (strategy === 'restore-locked' || strategy === 'fork-backup') {
      const requestedAgents = locked.agents.filter((item) => physicalAgent(item, context.scope) === drifted.agent);
      changes.push({
        action: 'replace', name, agent: drifted.agent, requestedAgents, path: drifted.path,
        visibleTo: drifted.visibleTo, oldDigest: diskTree.digest, newDigest: locked.digest,
      });
      steps.push({ agent: drifted.agent, name, oldDigest: diskTree.digest, newDigest: locked.digest });
      nextState.deployments = [
        ...nextState.deployments.filter((entry) => !(entry.name === name && entry.agent === drifted.agent)),
        { name, agent: drifted.agent, digest: locked.digest },
      ].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.agent.localeCompare(b.agent, 'en'));
      if (strategy === 'fork-backup') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        backupPath = options.backupDir
          ? resolve(context.cwd, options.backupDir)
          : join(context.dataHome, 'backups', `${name}-${stamp}-${randomUUID().slice(0, 8)}`);
        if (await statOrNone(backupPath)) conflict(`Backup path already exists: ${backupPath}`);
      }
    } else {
      const metadata = parseSkill(diskTree, name);
      nextLocked = {
        name,
        source: { kind: 'local', path: drifted.path, portable: false },
        agents: [...locked.agents],
        path: '.',
        digest: diskTree.digest,
        description: metadata.description,
        mode: 'copy',
        ...(locked.enabled === false && { enabled: false }),
      };
      setLocked(project.manifest, project.lock, nextLocked);
      for (const agent of physicalAgents(nextLocked.agents, context.scope)) {
        const requestedAgents = nextLocked.agents.filter((item) => physicalAgent(item, context.scope) === agent);
        const path = join(context.targetRoot(agent), name);
        if (agent === drifted.agent) {
          changes.push({
            action: 'adopt', name, agent, requestedAgents, path, visibleTo: drifted.visibleTo,
            oldDigest: diskTree.digest, newDigest: diskTree.digest,
          });
        } else {
          const prior = project.state.deployments.find((entry) => entry.name === name && entry.agent === agent);
          const actual = await targetDigest(context, agent, name);
          if (actual !== null && (!prior || actual !== prior.digest)) {
            conflict(`Another target for ${name} (${agent}) also has unrecorded changes: ${path}`);
          }
          changes.push({
            action: actual === null ? 'install' : 'replace', name, agent, requestedAgents, path,
            visibleTo: drifted.visibleTo, oldDigest: actual, newDigest: diskTree.digest,
          });
          steps.push({ agent, name, oldDigest: actual, newDigest: diskTree.digest });
        }
        nextState.deployments = [
          ...nextState.deployments.filter((entry) => !(entry.name === name && entry.agent === agent)),
          { name, agent, digest: diskTree.digest },
        ];
      }
      nextState.deployments.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.agent.localeCompare(b.agent, 'en'));
    }

    const gate = evaluateMutationPolicy(project.manifest.policy, [{ name, source: nextLocked.source, findings: activeAudit.findings, complete: activeAudit.complete }], options.failOn);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      await cacheTree(context, lockedTree);
      await cacheTree(context, diskTree);
      if (backupPath) {
        await mkdir(dirname(backupPath), { recursive: true });
        await writeTree(backupPath, diskTree);
        const verifiedBackup = await readTree(backupPath);
        if (verifiedBackup.digest !== diskTree.digest) conflict(`Backup verification failed: ${backupPath}`);
      }
      recordVersion(nextState, locked, 'baseline');
      recordVersion(nextState, nextLocked, 'resolve');
      await applyTransaction(context, steps, project.snapshot, serializeProject(project.manifest, project.lock, nextState));
    }

    return {
      name,
      strategy,
      agent: drifted.agent,
      path: drifted.path,
      skill: nextLocked,
      backupPath,
      dryRun: !!options.dryRun,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      applied,
      changes,
      diff,
      lockedAudit,
      diskAudit,
      risk,
      highlights: summarizeRiskHighlights(diff.files, risk),
      findings: activeAudit.findings,
      scannerVersion: SCANNER_VERSION,
    };
  });
}
