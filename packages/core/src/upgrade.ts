import { createHash } from 'node:crypto';
import { exceedsThreshold, type Finding } from '@skillhub/scanner';
import { auditTree, compareFindings, summarizeRiskHighlights, type RiskHighlight, type ScanOptions, type TreeAudit } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { compareTrees } from './diff.js';
import { conflict, errorMessage, SkillHubError } from './errors.js';
import { validateName } from './files.js';
import { historicalVersion, recordVersion, sameVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import { refSchema, type LockedSkill, type Review } from './model.js';
import { execute, setLocked } from './operations.js';
import { evaluateSourcePolicy, strictestThreshold } from './policy.js';
import { acquireSkill } from './sources.js';
import { cacheTree, getLockedTree } from './store.js';
import { applyTransaction } from './transaction.js';

export interface UpgradeOptions extends ScanOptions {
  dryRun?: boolean;
  patch?: boolean;
  adopt?: boolean;
  offline?: boolean;
  approve?: string;
  requireReview?: boolean;
}
export interface UpdateOptions extends UpgradeOptions { ref?: string; all?: boolean }
export interface RollbackOptions extends UpgradeOptions { to?: string }

function auditFingerprint(report: TreeAudit) {
  return {
    digest: report.digest,
    engines: report.engines.map(({ engine, version, complete }) => ({ engine, version, complete })),
    findings: report.findings.map((finding) => JSON.stringify(finding)).sort(),
  };
}

function reviewToken(operation: 'update' | 'rollback', entries: VersionChange[], options: UpgradeOptions): string {
  const content = { operation, threshold: options.failOn ?? 'none', entries: entries.map((entry) => ({ before: entry.before, after: entry.after, oldAudit: auditFingerprint(entry.oldAudit), newAudit: auditFingerprint(entry.newAudit) })) };
  return `sha256:${createHash('sha256').update(JSON.stringify(content)).digest('hex')}`;
}

interface VersionChange {
  before: LockedSkill;
  after: LockedSkill;
  changed: boolean;
  diff: ReturnType<typeof compareTrees>;
  oldAudit: TreeAudit;
  newAudit: TreeAudit;
  risk: ReturnType<typeof compareFindings>;
  highlights: RiskHighlight[];
}

async function prepare(context: Context, before: LockedSkill, after: LockedSkill, oldTree: Awaited<ReturnType<typeof getLockedTree>>, newTree: Awaited<ReturnType<typeof getLockedTree>>, options: UpgradeOptions): Promise<VersionChange> {
  const oldAudit = await auditTree(oldTree, before.name, options);
  const newAudit = oldTree.digest === newTree.digest ? oldAudit : await auditTree(newTree, after.name, options);
  if (!options.dryRun) {
    await cacheTree(context, oldTree);
    await cacheTree(context, newTree);
  }
  const diff = compareTrees(oldTree, newTree, !!options.patch);
  const risk = compareFindings(oldAudit.findings, newAudit.findings);
  return { before, after, changed: !sameVersion(before, after), diff, oldAudit, newAudit, risk, highlights: summarizeRiskHighlights(diff.files, risk) };
}

async function applyChanges(context: Context, project: Awaited<ReturnType<typeof readProject>>, entries: VersionChange[], operation: 'update' | 'rollback', options: UpgradeOptions) {
  const policy = project.manifest.policy;
  const effectiveFailOn = strictestThreshold(policy?.maxSeverity, options.failOn);
  const effectiveOptions: UpgradeOptions = { ...options, failOn: effectiveFailOn, requireReview: options.requireReview || policy?.requireReview };
  for (const entry of entries) setLocked(project.manifest, project.lock, entry.after);
  const plan = await planDeployment(context, project.lock.skills, project.state, new Set(entries.map((entry) => entry.after.name)), options.adopt);
  const coverageComplete = entries.every((entry) => entry.oldAudit.complete && entry.newAudit.complete);
  const findings: Finding[] = entries.flatMap((entry) => entry.newAudit.findings);
  const policyViolations = entries.flatMap((entry) => evaluateSourcePolicy(policy, entry.after.source, entry.after.name));
  const policyFailed = policyViolations.length > 0 || exceedsThreshold(findings, effectiveFailOn);
  const approvalToken = reviewToken(operation, entries, effectiveOptions);
  if (options.approve && options.approve !== approvalToken) conflict('Approval token is stale or belongs to a different version, scanner or policy');
  if (!options.dryRun && effectiveOptions.requireReview && !options.approve) conflict('Preview this operation and supply its approval token with --approve');
  const applied = !options.dryRun && coverageComplete && !policyFailed;
  if (applied) {
    for (const entry of entries) {
      recordVersion(plan.state, entry.before, 'baseline');
      const review: Review | undefined = options.approve ? { token: approvalToken, scanner: entry.newAudit.engines.map((engine) => `${engine.engine}@${engine.version}`).join(','), threshold: effectiveFailOn } : undefined;
      if (entry.changed || review) recordVersion(plan.state, entry.after, operation, review);
    }
    await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
  }
  return { operation, dryRun: !!options.dryRun, applied, coverageComplete, policyFailed, policyViolations, approvalToken, changes: plan.changes, versions: entries };
}

export async function update(context: Context, name: string | undefined, options: UpdateOptions = {}) {
  if (name) validateName(name);
  if (!!name === !!options.all) throw new SkillHubError('Choose one Skill or use --all');
  if (options.ref && (!name || !refSchema.safeParse(options.ref).success)) throw new SkillHubError('--ref requires one Skill and a valid Git ref');
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const selected = project.lock.skills.filter((skill) => !name || skill.name === name);
    if (!selected.length) throw new SkillHubError(name ? `Skill is not locked: ${name}` : 'No locked Skills to update');
    const entries: VersionChange[] = [];
    for (const before of selected) {
      if (options.ref && before.source.kind !== 'github') throw new SkillHubError('--ref is available only for GitHub sources');
      if (options.offline && before.source.kind === 'github') throw new SkillHubError(`Checking GitHub updates for ${before.name} needs network access`);
      const source = options.ref && before.source.kind === 'github' ? { ...before.source, ref: options.ref } : before.source;
      const oldTree = await getLockedTree(context, before, !!options.offline);
      const acquired = await acquireSkill(context, source, before.name);
      const after = { ...before, source, path: acquired.path, commit: acquired.commit, digest: acquired.tree.digest, description: acquired.metadata.description };
      // Keep local metadata free of an undefined commit property for frozen compatibility.
      if (!acquired.commit) delete after.commit;
      entries.push(await prepare(context, before, after, oldTree, acquired.tree, options));
    }
    return applyChanges(context, project, entries, 'update', options);
  });
}

export async function rollback(context: Context, name: string, options: RollbackOptions = {}) {
  validateName(name);
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const before = project.lock.skills.find((skill) => skill.name === name);
    if (!before) throw new SkillHubError(`Skill is not locked: ${name}`);
    const historical = historicalVersion(project.state, before, options.to);
    // Preserve the current deployment targets when restoring a past content version.
    const after = { ...historical.skill, agents: [...before.agents] };
    const oldTree = await getLockedTree(context, before, !!options.offline);
    const newTree = await getLockedTree(context, after, !!options.offline);
    const entry = await prepare(context, before, after, oldTree, newTree, options);
    return { ...await applyChanges(context, project, [entry], 'rollback', options), restoredVersion: historical.id };
  });
}

export interface CheckUpdatesOptions extends ScanOptions {
  offline?: boolean;
}

export interface UpdateCheckEntry {
  name: string;
  source: LockedSkill['source'];
  status: 'up-to-date' | 'update-available' | 'skipped-offline' | 'error';
  currentDigest: string;
  currentCommit?: string;
  nextDigest?: string;
  nextCommit?: string;
  diff?: { added: number; modified: number; deleted: number };
  risk?: { introduced: number; resolved: number; retained: number };
  highlights?: RiskHighlight[];
  coverageComplete?: boolean;
  error?: string;
}

/** Read-only update monitor across all locked Skills (never writes files or lock metadata). */
export async function checkUpdates(context: Context, options: CheckUpdatesOptions = {}) {
  const project = await readProject(context);
  const results: UpdateCheckEntry[] = [];
  for (const locked of project.lock.skills) {
    if (options.offline && locked.source.kind === 'github') {
      results.push({ name: locked.name, source: locked.source, status: 'skipped-offline', currentDigest: locked.digest, currentCommit: locked.commit });
      continue;
    }
    try {
      const oldTree = await getLockedTree(context, locked, !!options.offline);
      const acquired = await acquireSkill(context, locked.source, locked.name);
      if (acquired.tree.digest === locked.digest && acquired.commit === locked.commit) {
        results.push({ name: locked.name, source: locked.source, status: 'up-to-date', currentDigest: locked.digest, currentCommit: locked.commit });
      } else {
        const diff = compareTrees(oldTree, acquired.tree, false);
        const oldAudit = await auditTree(oldTree, locked.name, options);
        const newAudit = await auditTree(acquired.tree, locked.name, options);
        const risk = compareFindings(oldAudit.findings, newAudit.findings);
        results.push({
          name: locked.name,
          source: locked.source,
          status: 'update-available',
          currentDigest: locked.digest,
          currentCommit: locked.commit,
          nextDigest: acquired.tree.digest,
          nextCommit: acquired.commit,
          diff: { added: diff.added, modified: diff.modified, deleted: diff.deleted },
          risk: { introduced: risk.introduced.length, resolved: risk.resolved.length, retained: risk.retained.length },
          highlights: summarizeRiskHighlights(diff.files, risk),
          coverageComplete: oldAudit.complete && newAudit.complete,
        });
      }
    } catch (error) {
      results.push({ name: locked.name, source: locked.source, status: 'error', currentDigest: locked.digest, currentCommit: locked.commit, error: errorMessage(error) });
    }
  }
  return {
    scope: context.scope,
    checked: results.length,
    updatesAvailable: results.filter((item) => item.status === 'update-available').length,
    results,
  };
}
