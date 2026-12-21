import { createHash } from 'node:crypto';
import { type Finding } from '@skillhub/scanner';
import { auditTree, compareFindings, summarizeRiskHighlights, type RiskHighlight, type ScanOptions, type TreeAudit } from './audit.js';
import { type Context } from './context.js';
import { planDeployment, type Change } from './deployment.js';
import { compareTrees } from './diff.js';
import { conflict, errorMessage, SkillHubError } from './errors.js';
import { DIGEST_PATTERN, validateName, type SkillTree } from './files.js';
import { historicalVersion, recordVersion, sameVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import { refSchema, type LockedSkill, type Policy, type Review } from './model.js';
import { execute, setLocked } from './operations.js';
import { evaluateMutationPolicy } from './policy.js';
import { acquireSkill } from './sources.js';
import { cacheTree, getLockedTree, readObject } from './store.js';
import { applyTransaction } from './transaction.js';

export interface PinnedCandidateSnapshot {
  digest: string;
  commit?: string;
  path: string;
}

export interface UpgradeRiskEvidence {
  addedScripts: string[];
  modifiedScripts: string[];
  hookChanges: string[];
  networkFindings: Finding[];
  secretFindings: Finding[];
  shellFindings: Finding[];
  coverageEngines: Array<{ engine: string; version: string; complete: boolean; issues: string[] }>;
  staticOnlyNotice: string;
}

export interface UpgradeOptions extends ScanOptions {
  dryRun?: boolean;
  patch?: boolean;
  adopt?: boolean;
  offline?: boolean;
  approve?: string;
  requireReview?: boolean;
  /** When true during dryRun preview, caches verified candidate trees in content-addressed storage for TOCTOU-safe apply. */
  stage?: boolean;
}
export interface UpdateOptions extends UpgradeOptions {
  ref?: string;
  all?: boolean;
  /** Multi-select subset of locked Skill names to update atomically as one WAL batch. */
  names?: string[];
  /** Exact snapshots previously previewed, keyed by Skill name, to deploy without refetching mutable branches. */
  pinnedDigests?: Record<string, PinnedCandidateSnapshot>;
}
export interface RollbackOptions extends UpgradeOptions { to?: string }

const SCRIPT_EXT = /\.(?:sh|bash|zsh|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|exe)$/i;
const HOOK_PATH = /(?:^|\/)(?:hooks?|pre-commit|post-install|\.claude|\.codex|\.gemini)(?:\/|\.|$)/i;

function summarizeUpgradeEvidence(diff: ReturnType<typeof compareTrees>, risk: ReturnType<typeof compareFindings>, newAudit: TreeAudit): UpgradeRiskEvidence {
  const addedScripts: string[] = [];
  const modifiedScripts: string[] = [];
  const hookChanges: string[] = [];
  for (const file of diff.files) {
    if (SCRIPT_EXT.test(file.path)) {
      if (file.status === 'added') addedScripts.push(file.path);
      else if (file.status === 'modified') modifiedScripts.push(file.path);
    }
    if ((file.status === 'added' || file.status === 'modified') && HOOK_PATH.test(file.path)) {
      hookChanges.push(file.path);
    }
  }
  const networkFindings: Finding[] = [];
  const secretFindings: Finding[] = [];
  const shellFindings: Finding[] = [];
  for (const finding of risk.introduced) {
    const text = `${finding.rule} ${finding.message}`.toLowerCase();
    if (/secret|token|key|credential|password/.test(text)) secretFindings.push(finding);
    else if (/curl|wget|fetch|http|network|exfil|remote|download/.test(text)) networkFindings.push(finding);
    else if (/exec|shell|command|eval|script|spawn|rm\b|chmod/.test(text)) shellFindings.push(finding);
  }
  return {
    addedScripts,
    modifiedScripts,
    hookChanges,
    networkFindings,
    secretFindings,
    shellFindings,
    coverageEngines: newAudit.engines.map(({ engine, version, complete, issues }) => ({ engine, version, complete, issues })),
    staticOnlyNotice: 'Static pre-update analysis covers inspected files only; runtime execution permissions remain enforced by the host Agent.',
  };
}

function auditFingerprint(report: TreeAudit) {
  return {
    digest: report.digest,
    engines: report.engines.map(({ engine, version, complete }) => ({ engine, version, complete })),
    findings: report.findings.map((finding) => JSON.stringify(finding)).sort(),
  };
}

function reviewToken(
  context: Context,
  operation: 'update' | 'rollback',
  entries: VersionChange[],
  options: UpgradeOptions,
  policy: Policy | undefined,
  changes: readonly Change[],
): string {
  const content = {
    operation,
    scope: context.scope,
    root: context.root,
    policy: policy ?? null,
    threshold: options.failOn ?? 'none',
    entries: entries.map((entry) => ({
      before: entry.before,
      after: entry.after,
      oldAudit: auditFingerprint(entry.oldAudit),
      newAudit: auditFingerprint(entry.newAudit),
    })),
    targets: changes.map((change) => ({
      agent: change.agent,
      name: change.name,
      action: change.action,
      oldDigest: change.oldDigest ?? null,
      newDigest: change.newDigest ?? null,
    })),
  };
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
  evidence: UpgradeRiskEvidence;
}

async function prepare(context: Context, before: LockedSkill, after: LockedSkill, oldTree: SkillTree, newTree: SkillTree, options: UpgradeOptions): Promise<VersionChange> {
  const oldAudit = await auditTree(oldTree, before.name, options);
  const newAudit = oldTree.digest === newTree.digest ? oldAudit : await auditTree(newTree, after.name, options);
  if (!options.dryRun || options.stage) {
    await cacheTree(context, oldTree);
    await cacheTree(context, newTree);
  }
  const diff = compareTrees(oldTree, newTree, !!options.patch);
  const risk = compareFindings(oldAudit.findings, newAudit.findings);
  return {
    before,
    after,
    changed: !sameVersion(before, after),
    diff,
    oldAudit,
    newAudit,
    risk,
    highlights: summarizeRiskHighlights(diff.files, risk),
    evidence: summarizeUpgradeEvidence(diff, risk, newAudit),
  };
}

async function applyChanges(context: Context, project: Awaited<ReturnType<typeof readProject>>, entries: VersionChange[], operation: 'update' | 'rollback', options: UpgradeOptions) {
  const policy = project.manifest.policy;
  const gate = evaluateMutationPolicy(
    policy,
    entries.map((entry) => ({
      name: entry.after.name,
      source: entry.after.source,
      findings: entry.newAudit.findings,
      complete: entry.oldAudit.complete && entry.newAudit.complete,
    })),
    options.failOn,
  );
  const effectiveFailOn = gate.effectiveFailOn;
  const effectiveOptions: UpgradeOptions = { ...options, failOn: effectiveFailOn, requireReview: options.requireReview || policy?.requireReview };
  for (const entry of entries) setLocked(project.manifest, project.lock, entry.after);
  const plan = await planDeployment(context, project.lock.skills, project.state, new Set(entries.map((entry) => entry.after.name)), options.adopt);
  const approvalToken = reviewToken(context, operation, entries, effectiveOptions, policy, plan.changes);
  if (options.approve && options.approve !== approvalToken) conflict('Approval token is stale or belongs to a different version, target, scanner or policy');
  if (!options.dryRun && effectiveOptions.requireReview && !options.approve) conflict('Preview this operation and supply its approval token with --approve');
  const applied = !options.dryRun && gate.allowed;
  if (applied) {
    for (const entry of entries) {
      recordVersion(plan.state, entry.before, 'baseline');
      const review: Review | undefined = options.approve ? { token: approvalToken, scanner: entry.newAudit.engines.map((engine) => `${engine.engine}@${engine.version}`).join(','), threshold: effectiveFailOn } : undefined;
      if (entry.changed || review) recordVersion(plan.state, entry.after, operation, review);
    }
    await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
  }
  const pinnedDigests: Record<string, PinnedCandidateSnapshot> = {};
  for (const entry of entries) {
    pinnedDigests[entry.after.name] = {
      digest: entry.after.digest,
      ...(entry.after.commit && { commit: entry.after.commit }),
      path: entry.after.path,
    };
  }
  return {
    operation,
    dryRun: !!options.dryRun,
    staged: Boolean(options.stage || !options.dryRun),
    applied,
    coverageComplete: gate.coverageComplete,
    policyFailed: gate.policyFailed,
    policyViolations: gate.policyViolations,
    approvalToken,
    pinnedDigests,
    changes: plan.changes,
    versions: entries,
  };
}

export async function update(context: Context, name: string | undefined, options: UpdateOptions = {}) {
  if (name) validateName(name);
  const selectedNames = options.names ? [...new Set(options.names)] : undefined;
  if (selectedNames) {
    if (!selectedNames.length) throw new SkillHubError('Select at least one locked Skill to update');
    for (const item of selectedNames) validateName(item);
  }
  const modeCount = Number(Boolean(name)) + Number(Boolean(options.all)) + Number(Boolean(selectedNames));
  if (modeCount !== 1) throw new SkillHubError('Choose one Skill, --select <names>, or --all');
  if (options.ref && (!name || !refSchema.safeParse(options.ref).success)) throw new SkillHubError('--ref requires one Skill and a valid Git ref');
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const selected = selectedNames
      ? selectedNames.map((targetName) => {
          const match = project.lock.skills.find((skill) => skill.name === targetName);
          if (!match) throw new SkillHubError(`Skill is not locked: ${targetName}`);
          return match;
        })
      : project.lock.skills.filter((skill) => !name || skill.name === name);
    if (!selected.length) throw new SkillHubError(name ? `Skill is not locked: ${name}` : 'No locked Skills to update');
    const entries: VersionChange[] = [];
    for (const before of selected) {
      if (options.ref && before.source.kind !== 'github') throw new SkillHubError('--ref is available only for GitHub sources');
      const source = options.ref && before.source.kind === 'github' ? { ...before.source, ref: options.ref } : before.source;
      const oldTree = await getLockedTree(context, before, !!options.offline);
      const pinned = options.pinnedDigests?.[before.name];

      let newTree: SkillTree;
      let nextPath: string;
      let nextCommit: string | undefined;
      let nextDescription: string;

      if (pinned) {
        if (!DIGEST_PATTERN.test(pinned.digest)) throw new SkillHubError(`Invalid pinned digest for ${before.name}`);
        const cached = await readObject(context, pinned.digest);
        if (cached) {
          const parsed = (await import('./skill.js')).parseSkill(cached, before.name);
          newTree = cached;
          nextPath = pinned.path;
          nextCommit = source.kind === 'github' ? pinned.commit : undefined;
          nextDescription = parsed.description;
        } else if (!options.offline && source.kind === 'github' && pinned.commit) {
          const refetched = await acquireSkill(context, source, before.name, pinned.commit);
          if (refetched.tree.digest !== pinned.digest || refetched.commit !== pinned.commit || refetched.path !== pinned.path) {
            conflict(`Reviewed update snapshot for ${before.name} changed upstream; preview again`);
          }
          newTree = refetched.tree;
          nextPath = refetched.path;
          nextCommit = refetched.commit;
          nextDescription = refetched.metadata.description;
        } else {
          conflict(`Reviewed update snapshot for ${before.name} is missing from cache; preview again`);
        }
      } else {
        if (options.offline && before.source.kind === 'github') throw new SkillHubError(`Checking GitHub updates for ${before.name} needs network access`);
        const acquired = await acquireSkill(context, source, before.name);
        newTree = acquired.tree;
        nextPath = acquired.path;
        nextCommit = acquired.commit;
        nextDescription = acquired.metadata.description;
      }

      const after: LockedSkill = { ...before, source, path: nextPath, commit: nextCommit, digest: newTree.digest, description: nextDescription };
      // Keep local metadata free of an undefined commit property for frozen compatibility.
      if (!nextCommit) delete after.commit;
      entries.push(await prepare(context, before, after, oldTree, newTree, options));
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
    // Preserve current deployment targets AND current enabled/disabled quarantine state when rolling back content.
    const { enabled: _historicalEnabled, ...historicalRest } = historical.skill;
    const after: LockedSkill = {
      ...historicalRest,
      agents: [...before.agents],
      ...(before.enabled === false && { enabled: false }),
    };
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
