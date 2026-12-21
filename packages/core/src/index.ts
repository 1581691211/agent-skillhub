import { isDeepStrictEqual } from 'node:util';
import { join, posix } from 'node:path';
import { scanFiles, exceedsThreshold, SCANNER_VERSION } from '@skillhub/scanner';
import { audit, auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { decodeText } from './diff.js';
import { conflict, SkillHubError } from './errors.js';
import { assertSafeDirectory, readTree, validateName, type SkillTree } from './files.js';
import { scanScope } from './inventory.js';
import { readProject, serializeProject } from './metadata.js';
import { emptyLock, emptyManifest, emptyState, physicalAgents, type AgentId, type RiskThreshold } from './model.js';
import { evaluateMutationPolicy, evaluateSourcePolicy, strictestThreshold } from './policy.js';
import { parseSkill } from './skill.js';
import { acquireSkill, parseSourceInput } from './sources.js';
import { cacheTree, getLockedTree, readObject } from './store.js';
import { applyTransaction, targetDigest, withWriteLock } from './transaction.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { recordVersion } from './history.js';

export { createContext, agentLocations, detectedLocations, visibleAgents } from './context.js';
export { SkillHubError, errorMessage } from './errors.js';
export { scanScope, markNameConflicts } from './inventory.js';
export { agentIds, policySchema, severityThresholdSchema, type AgentId, type Scope, type Policy, type RiskThreshold } from './model.js';
export type { Change } from './deployment.js';
export { adoptSkill, setSkillAgents, removeUntrackedSkill, type AdoptOptions, type SyncAgentsOptions, type RemoveUntrackedOptions } from './manage.js';
export {
  scanAdoptCandidates, adoptBatch,
  type AdoptVariantLocation, type AdoptCandidateVariant, type AdoptCandidateGroup, type AdoptSkippedItem,
  type ScanAdoptCandidatesResult, type BatchAdoptSelection, type BatchAdoptOptions, type BatchAdoptMemberResult, type BatchAdoptResult,
} from './batchAdopt.js';
export { driftStrategies, inspectDrift, resolveDrift, type DriftStrategy, type InspectDriftOptions, type ResolveDriftOptions } from './drift.js';
export { setSkillEnabled, listPresets, savePreset, deletePreset, applyPreset, type LifecycleOptions } from './lifecycle.js';
export { versions } from './history.js';
export { update, rollback, checkUpdates, type UpdateOptions, type RollbackOptions, type CheckUpdatesOptions, type UpdateCheckEntry, type PinnedCandidateSnapshot, type UpgradeRiskEvidence } from './upgrade.js';
export { audit, auditSarif, writeAuditReport, summarizeRiskHighlights, type AuditReport, type ScanOptions, type RiskHighlight } from './audit.js';
export { importVercelLock, type ImportOptions } from './migrate.js';
export { getPolicy, updatePolicy, evaluateSourcePolicy, evaluateMutationPolicy, strictestThreshold, type PolicySubject, type PolicyGateResult } from './policy.js';
export {
  discoverSearch, discoverCatalog, discoverCategories, discoverDescriptions, extractMetaDescription,
  inspectCandidateSource, applyCandidateInstall, readCandidateFile,
  summarizeCandidateEvidence, computeCandidateApprovalToken,
  type DiscoverCatalogStatus, type DiscoverCategory, type DiscoverCatalogResult, type DiscoverSearchItem, type DiscoverSearchResult,
  type DiscoverSearchOptions, type DiscoverSearcher, type DiscoverDescriptionTarget, type DiscoverDescriptionsOptions, type DiscoverHtmlFetcher,
  type CandidateFileEntry, type CandidateEvidence, type InspectCandidateOptions, type CandidateSelectSkillResult,
  type CandidateReadyResult, type InspectCandidateResult, type ApplyCandidateOptions,
} from './discovery.js';
export { listSourceSkills, splitRepoSkillShorthand, type SourceSkillEntry, type ListedSourceSkills } from './sources.js';
export {
  exportBundle, inspectBundle, importBundle,
  type BundleSkillEntry, type BundleManifest, type ExportBundleOptions, type ExportBundleResult,
  type ImportBundleOptions, type BundleInspectResult,
} from './bundle.js';
export { createZipBuffer, readZipBuffer, type ZipEntryInput, type SafeZipLimits } from './zip.js';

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
    const gate = evaluateMutationPolicy(project.manifest.policy, [{ name: locked.name, source: locked.source, findings, complete: scan.complete }], options.failOn);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      await cacheTree(context, tree);
      recordVersion(plan.state, locked, 'install');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return { skill: locked, dryRun: !!options.dryRun, coverageComplete: gate.coverageComplete, policyFailed: gate.policyFailed, policyViolations: gate.policyViolations, applied, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings, audit: scan };
  });
}

export async function restore(context: Context, options: RestoreOptions = {}) {
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    if (!project.initialized) throw new SkillHubError('Initialize the project first or restore its committed manifest and lockfile');
    const plan = await planDeployment(context, project.lock.skills, project.state, undefined, options.adopt);
    // Validate every source before mutating any Agent directory. Keep at most one tree in memory.
    const findings = [];
    const subjects = [];
    const trees = new Map<string, SkillTree>();
    for (const skill of project.lock.skills) {
      const tree = await getLockedTree(context, skill, options.offline ?? false);
      if (skill.enabled === false) continue;
      const scan = await auditTree(tree, skill.name, options);
      findings.push({ name: skill.name, findings: scan.findings, complete: scan.complete, audit: scan });
      subjects.push({ name: skill.name, source: skill.source, findings: scan.findings, complete: scan.complete });
      if (!options.dryRun) trees.set(skill.name, tree);
    }
    const gate = evaluateMutationPolicy(project.manifest.policy, subjects, options.failOn);
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      for (const tree of trees.values()) await cacheTree(context, tree);
      for (const skill of project.lock.skills) recordVersion(plan.state, skill, 'restore');
      const after = serializeProject(project.manifest, project.lock, plan.state);
      // Frozen recovery preserves the exact committed metadata, including JSON formatting.
      after.manifest = project.snapshot.manifest;
      after.lock = project.snapshot.lock;
      await applyTransaction(context, plan.steps, project.snapshot, after);
    }
    return { dryRun: !!options.dryRun, frozen: true, coverageComplete: gate.coverageComplete, policyFailed: gate.policyFailed, policyViolations: gate.policyViolations, applied, changes: plan.changes, scannerVersion: SCANNER_VERSION, findings };
  });
}

export async function removeSkill(context: Context, name: string, dryRun = false) {
  validateName(name);
  return execute(context, dryRun, async () => {
    const project = await readProject(context);
    const locked = project.lock.skills.find((skill) => skill.name === name);
    if (!locked) throw new SkillHubError(`Skill is not in the lockfile: ${name}`);
    for (const agent of physicalAgents(locked.agents, context.scope)) {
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

export interface VerifyOptions extends ScanOptions {
  frozen?: boolean;
}

export async function verify(context: Context, optionsOrThreshold: RiskThreshold | VerifyOptions = 'none') {
  const options: VerifyOptions = typeof optionsOrThreshold === 'string' ? { failOn: optionsOrThreshold } : optionsOrThreshold;
  const project = await readProject(context);
  const policy = project.manifest.policy;
  const threshold = strictestThreshold(policy?.maxSeverity, options.failOn);
  const inventory = await scanScope(context, true);
  const issues = [...inventory.warnings];
  const policyViolations: string[] = [];
  if (!project.initialized) issues.push('Manifest and lockfile have not been initialized');
  if (inventory.pendingRecovery) issues.push('An interrupted transaction requires recovery');
  const findings = [];
  for (const locked of project.lock.skills) {
    policyViolations.push(...evaluateSourcePolicy(policy, locked.source, locked.name));
    for (const agent of physicalAgents(locked.agents, context.scope)) {
      const item = inventory.items.find((entry) => !entry.legacy && entry.agent === agent && entry.name === locked.name);
      if (locked.enabled === false) {
        if (item && item.status !== 'disabled') issues.push(`${locked.name} (${agent}): disabled Skill is present on disk (${item.status})`);
        continue;
      }
      if (item?.status !== 'tracked' || item.digest !== locked.digest) issues.push(`${locked.name} (${agent}): ${item?.status ?? 'missing'}`);
      if (item?.sameNameConflict) issues.push(`${locked.name} (${agent}): conflicting content also discovered under the same name`);
      if (item?.scanComplete === false) issues.push(`${locked.name} (${agent}): scanner finding limit reached`);
      if (item?.findings?.length) findings.push(...item.findings.map((finding) => ({ ...finding, name: locked.name, agent })));
    }
  }
  for (const deployed of project.state.deployments) {
    if (!project.lock.skills.some((skill) => skill.name === deployed.name && skill.enabled !== false && physicalAgents(skill.agents, context.scope).includes(deployed.agent))) issues.push(`${deployed.name} (${deployed.agent}): stale deployment`);
  }
  let coverageComplete = true;
  if (options.frozen) {
    for (const item of inventory.items) {
      if (!item.legacy && item.status === 'untracked') {
        issues.push(`${item.name} (${item.agent}): untracked Skill present in managed directory under --frozen`);
      }
    }
    if (options.engine || policy?.requireCompleteAudit) {
      const report = await audit(context, undefined, { engine: options.engine ?? 'builtin', scannerPath: options.scannerPath, failOn: threshold });
      coverageComplete = report.complete;
      if (!report.complete) issues.push('Audit coverage is incomplete under --frozen');
      for (const subject of report.subjects) {
        if (subject.audit?.findings?.length) {
          for (const f of subject.audit.findings) {
            if (!findings.some((existing) => existing.engine === f.engine && existing.rule === f.rule && existing.file === f.file && existing.line === f.line && existing.name === subject.name && existing.agent === subject.agent)) {
              findings.push({ ...f, name: subject.name, agent: subject.agent as AgentId });
            }
          }
        }
      }
    }
  }
  const policyFailed = policyViolations.length > 0 || exceedsThreshold(findings, threshold);
  return { ok: !issues.length && coverageComplete && !policyFailed, frozen: !!options.frozen, coverageComplete, issues, policyViolations, policyFailed, threshold, scannerVersion: SCANNER_VERSION, findings, checked: project.lock.skills.length };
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

export async function projectSummary(context: Context) {
  const project = await readProject(context);
  const inventory = await scanScope(context, false);
  return {
    scope: context.scope, root: context.root, dataHome: context.dataHome,
    initialized: project.initialized, pendingRecovery: inventory.pendingRecovery,
    manifest: project.manifest, lock: project.lock, deployments: project.state.deployments,
    historyCount: project.state.history.length, warnings: inventory.warnings,
  };
}

export interface ReadSkillFileOptions { agent?: AgentId; legacy?: boolean; maxBytes?: number }

export async function readSkillFile(context: Context, name: string, filePath: string, options: ReadSkillFileOptions = {}) {
  validateName(name);
  if (!filePath || posix.isAbsolute(filePath) || filePath.includes('\\') || filePath.includes('\0') ||
      /(?:^|\/)[a-z]:/i.test(filePath) || filePath.split('/').includes('..')) {
    throw new SkillHubError(`Invalid Skill file path: ${filePath}`);
  }
  const normalized = posix.normalize(filePath);
  if (normalized === '.' || normalized === './') throw new SkillHubError(`Invalid Skill file path: ${filePath}`);

  let tree: SkillTree | undefined;
  let source: 'cache' | 'disk' = 'disk';
  if (!options.agent) {
    const project = await readProject(context);
    const locked = project.lock.skills.find((skill) => skill.name === name);
    if (locked) tree = await readObject(context, locked.digest);
    if (tree) source = 'cache';
  }
  if (!tree) {
    const inventory = await scanScope(context, false);
    for (const item of inventory.items) {
      if (item.name !== name || (options.agent && (item.agent !== options.agent || item.legacy !== Boolean(options.legacy)))) continue;
      try {
        await assertSafeDirectory(context.root, item.path);
        tree = await readTree(item.path);
      } catch (error) {
        if (options.agent) throw error;
        continue;
      }
      break;
    }
  }
  if (!tree) throw new SkillHubError(`No readable Skill location found: ${name}`);
  const file = tree.files.find((entry) => entry.path === normalized);
  if (!file) throw new SkillHubError(`Skill file was not found: ${normalized}`);

  const defaultMaxBytes = 256 * 1024;
  const requested = options.maxBytes ?? defaultMaxBytes;
  const limit = Number.isNaN(requested) ? defaultMaxBytes : requested;
  const maxBytes = Math.trunc(Math.min(1024 * 1024, Math.max(1024, limit)));
  const text = decodeText(file.content);
  const binary = text === null;
  const truncated = file.content.length > maxBytes;
  const content = binary ? null : truncated
    ? new TextDecoder('utf-8').decode(file.content.subarray(0, maxBytes), { stream: true })
    : text;
  return { name, path: file.path, size: file.content.length, binary, truncated, content, digest: tree.digest, source };
}

export async function recover(context: Context) {
  return withWriteLock(context, async (recovered) => ({ recovered }));
}
