import { createHash } from 'node:crypto';
import { SCANNER_VERSION, type Finding } from '@skillhub/scanner';
import { auditTree, type ScanOptions, type TreeAudit } from './audit.js';
import { type Context } from './context.js';
import { planDeployment, type Change } from './deployment.js';
import { compareTrees } from './diff.js';
import { candidateAuditFingerprint } from './discovery.js';
import { conflict, SkillHubError } from './errors.js';
import { assertSafeDirectory, DIGEST_PATTERN, readTree, validateName, type SkillTree } from './files.js';
import { recordVersion } from './history.js';
import { scanScope, type InventoryItem } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { type AgentId, type LockedSkill, type Policy, type Review, type RiskThreshold } from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { evaluateMutationPolicy, type PolicySubject } from './policy.js';
import { parseSkill } from './skill.js';
import { cacheTree } from './store.js';
import { applyTransaction } from './transaction.js';

export interface AdoptVariantLocation {
  agent: AgentId;
  path: string;
  visibleTo: string[];
  legacy: boolean;
}

export interface AdoptCandidateVariant {
  digest: string;
  description: string;
  primaryAgent: AgentId;
  primaryPath: string;
  primaryLegacy: boolean;
  locations: AdoptVariantLocation[];
  defaultTargetAgents: AgentId[];
  filesCount: number;
  findingsCount: number;
  scanComplete: boolean;
  diffFromFirst?: { added: number; modified: number; deleted: number };
}

export interface AdoptCandidateGroup {
  name: string;
  description: string;
  alreadyLocked: boolean;
  conflict: boolean;
  variants: AdoptCandidateVariant[];
}

export interface AdoptSkippedItem {
  name: string;
  agent: AgentId;
  path: string;
  legacy: boolean;
  status: InventoryItem['status'];
  issue?: string;
}

export interface ScanAdoptCandidatesResult {
  scope: Context['scope'];
  root: string;
  initialized: boolean;
  pendingRecovery: boolean;
  warnings: string[];
  summary: {
    totalGroups: number;
    readyGroups: number;
    conflictGroups: number;
    alreadyLockedCount: number;
    externalLinkCount: number;
    invalidCount: number;
    detectedAgents: AgentId[];
  };
  groups: AdoptCandidateGroup[];
  skipped: AdoptSkippedItem[];
}

/**
 * Pure read-only scan that groups all untracked Skills in the active scope by name and content digest,
 * highlighting physical directory sharing and same-name / different-digest conflicts without mutating disk.
 */
export async function scanAdoptCandidates(context: Context): Promise<ScanAdoptCandidatesResult> {
  const project = await readProject(context);
  const inventory = await scanScope(context, true);
  const lockedNames = new Set(project.lock.skills.map((skill) => skill.name));

  const untrackedByName = new Map<string, InventoryItem[]>();
  const skipped: AdoptSkippedItem[] = [];
  const detectedAgentsSet = new Set<AgentId>();

  for (const item of inventory.items) {
    detectedAgentsSet.add(item.agent);
    if (item.status === 'untracked') {
      const bucket = untrackedByName.get(item.name) ?? [];
      bucket.push(item);
      untrackedByName.set(item.name, bucket);
    } else if (item.status === 'external-link' || item.status === 'invalid') {
      skipped.push({
        name: item.name,
        agent: item.agent,
        path: item.path,
        legacy: item.legacy,
        status: item.status,
        ...(item.issue && { issue: item.issue }),
      });
    }
  }

  const groups: AdoptCandidateGroup[] = [];
  for (const [name, items] of [...untrackedByName.entries()].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const byDigest = new Map<string, InventoryItem[]>();
    for (const item of items) {
      if (!item.digest) continue;
      const bucket = byDigest.get(item.digest) ?? [];
      bucket.push(item);
      byDigest.set(item.digest, bucket);
    }

    const variants: AdoptCandidateVariant[] = [];
    let firstTree: SkillTree | null = null;

    for (const [digest, entries] of byDigest.entries()) {
      const primary = entries.find((entry) => !entry.legacy) ?? entries[0]!;
      const nonLegacyAgents = entries.filter((entry) => !entry.legacy).map((entry) => entry.agent);
      const defaultTargetAgents = uniqueAgents(nonLegacyAgents.length ? nonLegacyAgents : [primary.agent]);

      let diffFromFirst: { added: number; modified: number; deleted: number } | undefined;
      if (byDigest.size > 1) {
        try {
          await assertSafeDirectory(context.root, primary.path);
          const tree = await readTree(primary.path);
          if (!firstTree) {
            firstTree = tree;
          } else {
            const diff = compareTrees(firstTree, tree, false);
            diffFromFirst = { added: diff.added, modified: diff.modified, deleted: diff.deleted };
          }
        } catch {
          // Non-fatal: keep digest comparison even if diff cannot be read.
        }
      }

      variants.push({
        digest,
        description: primary.description ?? '',
        primaryAgent: primary.agent,
        primaryPath: primary.path,
        primaryLegacy: primary.legacy,
        locations: entries.map((entry) => ({
          agent: entry.agent,
          path: entry.path,
          visibleTo: entry.visibleTo,
          legacy: entry.legacy,
        })),
        defaultTargetAgents,
        filesCount: primary.files?.length ?? 0,
        findingsCount: primary.findings?.length ?? 0,
        scanComplete: primary.scanComplete === true,
        ...(diffFromFirst && { diffFromFirst }),
      });
    }

    if (!variants.length) continue;
    const alreadyLocked = lockedNames.has(name);
    groups.push({
      name,
      description: variants[0]!.description,
      alreadyLocked,
      conflict: variants.length > 1,
      variants,
    });
  }

  const adoptable = groups.filter((group) => !group.alreadyLocked);
  const conflictGroups = adoptable.filter((group) => group.conflict).length;

  return {
    scope: context.scope,
    root: context.root,
    initialized: inventory.initialized,
    pendingRecovery: inventory.pendingRecovery,
    warnings: inventory.warnings,
    summary: {
      totalGroups: adoptable.length,
      readyGroups: adoptable.length - conflictGroups,
      conflictGroups,
      alreadyLockedCount: project.lock.skills.length,
      externalLinkCount: skipped.filter((item) => item.status === 'external-link').length,
      invalidCount: skipped.filter((item) => item.status === 'invalid').length,
      detectedAgents: uniqueAgents([...detectedAgentsSet]),
    },
    groups,
    skipped,
  };
}

export interface BatchAdoptSelection {
  name: string;
  fromAgent: AgentId;
  legacy?: boolean;
  expectedDigest?: string;
  agents?: AgentId[];
}

export interface BatchAdoptOptions extends ScanOptions {
  dryRun?: boolean;
  approve?: string;
}

export interface BatchAdoptMemberResult {
  skill: LockedSkill;
  adoptedFrom: { agent: AgentId; path: string; legacy: boolean };
  findings: Finding[];
  audit: TreeAudit;
}

export interface BatchAdoptResult {
  dryRun: boolean;
  applied: boolean;
  approvalToken: string;
  effectiveFailOn: RiskThreshold;
  coverageComplete: boolean;
  policyFailed: boolean;
  policyViolations: string[];
  changes: Change[];
  scannerVersion: string;
  adopted: BatchAdoptMemberResult[];
}

function computeBatchAdoptToken(params: {
  scope: Context['scope'];
  root: string;
  policy: Policy | undefined;
  effectiveFailOn: RiskThreshold;
  members: Array<{ skill: LockedSkill; fromPath: string; audit: TreeAudit }>;
  changes: readonly Change[];
}): string {
  const payload = {
    operation: 'adopt-batch',
    scope: params.scope,
    root: params.root,
    policy: params.policy ?? null,
    effectiveFailOn: params.effectiveFailOn,
    members: params.members.map((member) => ({
      skill: member.skill,
      fromPath: member.fromPath,
      audit: candidateAuditFingerprint(member.audit),
    })),
    targets: params.changes.map((change) => ({
      agent: change.agent,
      name: change.name,
      action: change.action,
      oldDigest: change.oldDigest ?? null,
      newDigest: change.newDigest ?? null,
    })),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

/**
 * Transactionally adopt multiple untracked Skills in-place within the active workspace/scope.
 * Never deletes or moves existing user files; validates every selection, enforces repository policy,
 * verifies optional approvalToken, and commits manifest/lock/state/deployments in one WAL transaction.
 */
export async function adoptBatch(
  context: Context,
  selections: readonly BatchAdoptSelection[],
  options: BatchAdoptOptions = {},
): Promise<BatchAdoptResult> {
  if (!selections.length) throw new SkillHubError('Select at least one untracked Skill to adopt');
  const seenNames = new Set<string>();
  for (const item of selections) {
    validateName(item.name);
    if (seenNames.has(item.name)) throw new SkillHubError(`Duplicate Skill in batch selection: ${item.name}`);
    seenNames.add(item.name);
    if (item.expectedDigest && !DIGEST_PATTERN.test(item.expectedDigest)) {
      throw new SkillHubError(`Invalid expected digest for ${item.name}`);
    }
  }
  if (options.approve && !DIGEST_PATTERN.test(options.approve)) {
    throw new SkillHubError('Invalid batch adoption approval token');
  }

  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const inventory = await scanScope(context, false);

    const prepared: Array<{
      skill: LockedSkill;
      tree: SkillTree;
      adoptedFrom: { agent: AgentId; path: string; legacy: boolean };
      audit: TreeAudit;
    }> = [];

    for (const item of selections) {
      if (project.lock.skills.some((entry) => entry.name === item.name)) {
        conflict(`Skill ${item.name} is already locked; remove it from the batch or use sync/resolve`);
      }
      const matching = inventory.items.filter(
        (entry) => entry.name === item.name && entry.agent === item.fromAgent && entry.legacy === Boolean(item.legacy),
      );
      const selected = matching.find((entry) => entry.status === 'untracked');
      if (!selected) {
        const blocked = matching[0];
        if (blocked) throw new SkillHubError(`Cannot adopt ${item.name} (${blocked.status}): ${blocked.issue ?? blocked.path}`);
        throw new SkillHubError(`Untracked Skill ${item.name} was not found under ${item.fromAgent}`);
      }

      await assertSafeDirectory(context.root, selected.path);
      const tree = await readTree(selected.path);
      if (item.expectedDigest && tree.digest !== item.expectedDigest) {
        conflict(`Untracked Skill ${item.name} changed on disk since preview; re-scan before adopting`);
      }
      const metadata = parseSkill(tree, item.name);

      // Default targets: all non-legacy locations sharing the exact same digest (in-place registration only).
      const matchingIdentical = inventory.items.filter(
        (entry) => entry.name === item.name && entry.status === 'untracked' && !entry.legacy && entry.digest === tree.digest,
      );
      const inferredAgents = matchingIdentical.length
        ? matchingIdentical.map((entry) => entry.agent)
        : [selected.agent];
      const targetAgents = uniqueAgents(item.agents?.length ? item.agents : inferredAgents);

      const locked: LockedSkill = {
        name: item.name,
        source: { kind: 'local', path: selected.path, portable: false },
        agents: targetAgents,
        path: '.',
        digest: tree.digest,
        description: metadata.description,
        mode: 'copy',
      };
      setLocked(project.manifest, project.lock, locked);
      const scan = await auditTree(tree, item.name, options);
      prepared.push({
        skill: locked,
        tree,
        adoptedFrom: { agent: selected.agent, path: selected.path, legacy: selected.legacy },
        audit: scan,
      });
    }

    const plan = await planDeployment(
      context,
      project.lock.skills,
      project.state,
      new Set(prepared.map((entry) => entry.skill.name)),
      true,
    );

    const subjects: PolicySubject[] = prepared.map((entry) => ({
      name: entry.skill.name,
      source: entry.skill.source,
      findings: entry.audit.findings,
      complete: entry.audit.complete,
    }));
    const gate = evaluateMutationPolicy(project.manifest.policy, subjects, options.failOn);
    const approvalToken = computeBatchAdoptToken({
      scope: context.scope,
      root: context.root,
      policy: project.manifest.policy,
      effectiveFailOn: gate.effectiveFailOn,
      members: prepared.map((entry) => ({ skill: entry.skill, fromPath: entry.adoptedFrom.path, audit: entry.audit })),
      changes: plan.changes,
    });

    if (options.approve && options.approve !== approvalToken) {
      conflict('Batch adoption approval token is stale or does not match current files, targets, or policy; preview again');
    }

    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      for (const entry of prepared) {
        await cacheTree(context, entry.tree);
        const review: Review | undefined = options.approve
          ? {
              token: approvalToken,
              scanner: entry.audit.engines.map((engine) => `${engine.engine}@${engine.version}`).join(','),
              threshold: gate.effectiveFailOn,
            }
          : undefined;
        recordVersion(plan.state, entry.skill, 'adopt', review);
      }
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }

    return {
      dryRun: !!options.dryRun,
      applied,
      approvalToken,
      effectiveFailOn: gate.effectiveFailOn,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      adopted: prepared.map((entry) => ({
        skill: entry.skill,
        adoptedFrom: entry.adoptedFrom,
        findings: entry.audit.findings,
        audit: entry.audit,
      })),
    };
  });
}
