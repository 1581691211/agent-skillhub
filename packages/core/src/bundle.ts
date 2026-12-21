import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SCANNER_VERSION, type Finding } from '@skillhub/scanner';
import { z } from 'zod';
import { auditTree, type ScanOptions, type TreeAudit } from './audit.js';
import { type Context } from './context.js';
import { planDeployment, type Change } from './deployment.js';
import { candidateAuditFingerprint } from './discovery.js';
import { conflict, SkillHubError } from './errors.js';
import {
  assertSafeDirectory, buildSkillTree, DIGEST_PATTERN, readTree, stableJson, statOrNone, validateName, writeTree,
  type SkillTree, type TreeFile,
} from './files.js';
import { recordVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import {
  agentSchema, digestSchema, nameSchema, policySchema, refSchema, repoSchema, scopeSchema,
  type AgentId, type LockedSkill, type Policy, type Review, type RiskThreshold, type Source,
} from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { evaluateMutationPolicy, type PolicySubject } from './policy.js';
import { parseSkill } from './skill.js';
import { cacheTree, getLockedTree } from './store.js';
import { applyTransaction } from './transaction.js';
import { createZipBuffer, readZipBuffer, type ZipEntryInput } from './zip.js';

const bundleSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('github'), repo: repoSchema, ref: refSchema.optional() }).strict(),
  z.object({ kind: z.literal('local-snapshot') }).strict(),
]);

const bundleSkillSchema = z.object({
  name: nameSchema,
  source: bundleSourceSchema,
  agents: z.array(agentSchema).min(1),
  enabled: z.boolean().optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  path: z.string().min(1),
  digest: digestSchema,
  description: z.string(),
  mode: z.literal('copy'),
}).strict().refine((skill) => skill.source.kind === 'github' ? !!skill.commit : skill.commit === undefined, 'GitHub bundle entries require a commit');

const bundleManifestSchema = z.object({
  formatVersion: z.literal(1),
  toolVersion: z.string().min(1),
  exportedAt: z.iso.datetime(),
  exportedScope: scopeSchema,
  digestAlgorithm: z.literal('sha256-tree-v1'),
  skills: z.array(bundleSkillSchema).min(1),
  policy: policySchema.optional(),
  presets: z.record(nameSchema, z.array(nameSchema)).optional(),
}).strict();

export type BundleSkillEntry = z.infer<typeof bundleSkillSchema>;
export type BundleManifest = z.infer<typeof bundleManifestSchema>;

export interface ExportBundleOptions extends ScanOptions {
  names?: string[];
  includePolicy?: boolean;
  includePresets?: boolean;
  dryRun?: boolean;
  overwrite?: boolean;
}

export interface ExportBundleResult {
  outputPath: string;
  dryRun: boolean;
  written: boolean;
  bytes: number;
  skills: Array<{
    name: string;
    digest: string;
    originKind: 'github' | 'local-snapshot';
    enabled: boolean;
    agents: AgentId[];
    findingsCount: number;
    secretFindingsCount: number;
  }>;
  coverageComplete: boolean;
  findings: Array<Finding & { name: string }>;
  policyIncluded: boolean;
  presetsIncluded: number;
}

const SECRET_PATTERN = /secret|token|key|credential|password|private.?key|api.?key/i;

/**
 * Export selected (or all) locked Skills and their immutable SHA-256 content trees into a portable `.skillhub.zip`.
 * Strips machine-local absolute paths, preferences, logs, and ownership state; scans before writing.
 */
export async function exportBundle(
  context: Context,
  outputPath: string,
  options: ExportBundleOptions = {},
): Promise<ExportBundleResult> {
  const project = await readProject(context);
  if (!project.lock.skills.length) throw new SkillHubError('No locked Skills available to export');

  const selectedNames = options.names?.length ? [...new Set(options.names)] : null;
  if (selectedNames) {
    for (const item of selectedNames) validateName(item);
  }
  const lockedSkills = selectedNames
    ? selectedNames.map((name) => {
        const match = project.lock.skills.find((skill) => skill.name === name);
        if (!match) throw new SkillHubError(`Skill is not locked: ${name}`);
        return match;
      })
    : [...project.lock.skills];

  const entries: ZipEntryInput[] = [];
  const bundleSkills: BundleSkillEntry[] = [];
  const addedDigests = new Set<string>();
  const summarySkills: ExportBundleResult['skills'] = [];
  const allFindings: Array<Finding & { name: string }> = [];
  let coverageComplete = true;

  for (const locked of lockedSkills) {
    // Offline-first verified content retrieval so exports work air-gapped and fail explicitly on missing objects.
    const tree = await getLockedTree(context, locked, true);
    parseSkill(tree, locked.name);
    const scan = await auditTree(tree, locked.name, options);
    if (!scan.complete) coverageComplete = false;
    for (const finding of scan.findings) allFindings.push({ ...finding, name: locked.name });
    const secretCount = scan.findings.filter((f) => SECRET_PATTERN.test(`${f.rule} ${f.message}`)).length;

    const digestHex = tree.digest.slice('sha256:'.length);
    if (!addedDigests.has(digestHex)) {
      addedDigests.add(digestHex);
      for (const file of tree.files) {
        entries.push({ path: `objects/sha256/${digestHex}/${file.path}`, content: file.content });
      }
    }

    const portableSource: BundleSkillEntry['source'] = locked.source.kind === 'github'
      ? { kind: 'github', repo: locked.source.repo, ...(locked.source.ref && { ref: locked.source.ref }) }
      : { kind: 'local-snapshot' };

    bundleSkills.push({
      name: locked.name,
      source: portableSource,
      agents: uniqueAgents(locked.agents),
      ...(locked.enabled === false && { enabled: false }),
      ...(locked.source.kind === 'github' && locked.commit && { commit: locked.commit }),
      path: locked.source.kind === 'github' ? locked.path : '.',
      digest: tree.digest,
      description: locked.description,
      mode: 'copy',
    });

    summarySkills.push({
      name: locked.name,
      digest: tree.digest,
      originKind: portableSource.kind,
      enabled: locked.enabled !== false,
      agents: uniqueAgents(locked.agents),
      findingsCount: scan.findings.length,
      secretFindingsCount: secretCount,
    });
  }

  const includePolicy = options.includePolicy !== false && Boolean(project.manifest.policy);
  const includedPresets: Record<string, string[]> = {};
  if (options.includePresets !== false && project.manifest.presets) {
    const exportedSet = new Set(bundleSkills.map((s) => s.name));
    for (const [presetName, skillList] of Object.entries(project.manifest.presets)) {
      const filtered = skillList.filter((name) => exportedSet.has(name));
      if (filtered.length || skillList.length === 0) includedPresets[presetName] = filtered;
    }
  }
  const presetsCount = Object.keys(includedPresets).length;

  const bundleManifest: BundleManifest = {
    formatVersion: 1,
    toolVersion: '0.4.0',
    exportedAt: new Date().toISOString(),
    exportedScope: context.scope,
    digestAlgorithm: 'sha256-tree-v1',
    skills: bundleSkills,
    ...(includePolicy && project.manifest.policy && { policy: project.manifest.policy }),
    ...(presetsCount > 0 && { presets: includedPresets }),
  };

  entries.push({ path: 'bundle.json', content: Buffer.from(stableJson(bundleManifest), 'utf8') });
  const zipBuffer = createZipBuffer(entries);

  let written = false;
  if (!options.dryRun) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, zipBuffer, { flag: options.overwrite ? 'w' : 'wx' });
    written = true;
  }

  return {
    outputPath,
    dryRun: !!options.dryRun,
    written,
    bytes: zipBuffer.length,
    skills: summarySkills,
    coverageComplete,
    findings: allFindings,
    policyIncluded: includePolicy,
    presetsIncluded: presetsCount,
  };
}

interface ParsedBundle {
  manifest: BundleManifest;
  trees: Map<string, SkillTree>;
}

async function loadAndVerifyBundle(bundlePath: string): Promise<ParsedBundle> {
  const raw = await readFile(bundlePath);
  const entries = readZipBuffer(raw);
  const byPath = new Map(entries.map((entry) => [entry.path, entry.content]));

  const manifestBuf = byPath.get('bundle.json');
  if (!manifestBuf) throw new SkillHubError('Invalid SkillHub bundle: missing bundle.json');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    throw new SkillHubError('Invalid SkillHub bundle: bundle.json is not valid JSON');
  }
  const manifestRes = bundleManifestSchema.safeParse(parsedJson);
  if (!manifestRes.success) {
    throw new SkillHubError(`Invalid SkillHub bundle metadata: ${manifestRes.error.issues[0]?.message ?? 'schema mismatch'}`);
  }
  const manifest = manifestRes.data;

  // Group object files by sha256 digest hex
  const filesByDigest = new Map<string, TreeFile[]>();
  for (const entry of entries) {
    if (entry.path === 'bundle.json') continue;
    const match = /^objects\/sha256\/([a-f0-9]{64})\/(.+)$/.exec(entry.path);
    if (!match) {
      throw new SkillHubError(`Unexpected entry in SkillHub bundle: ${entry.path}`);
    }
    const digest = `sha256:${match[1]!}`;
    const relPath = match[2]!;
    const bucket = filesByDigest.get(digest) ?? [];
    bucket.push({ path: relPath, content: entry.content, mode: 0o644 });
    filesByDigest.set(digest, bucket);
  }

  const trees = new Map<string, SkillTree>();
  const seenNames = new Set<string>();
  for (const skill of manifest.skills) {
    if (seenNames.has(skill.name)) throw new SkillHubError(`Duplicate Skill in bundle: ${skill.name}`);
    seenNames.add(skill.name);

    const files = filesByDigest.get(skill.digest);
    if (!files?.length) throw new SkillHubError(`Bundle is missing content objects for ${skill.name} (${skill.digest})`);
    const tree = buildSkillTree(files);
    if (tree.digest !== skill.digest) {
      throw new SkillHubError(`Bundle content digest mismatch for ${skill.name}: expected ${skill.digest}, got ${tree.digest}`);
    }
    const metadata = parseSkill(tree, skill.name);
    if (metadata.name !== skill.name) {
      throw new SkillHubError(`Bundle Skill name mismatch: declared ${skill.name}, SKILL.md says ${metadata.name}`);
    }
    trees.set(skill.name, tree);
  }

  return { manifest, trees };
}

function snapshotSourcePath(context: Context, digest: string): string {
  const hex = digest.slice('sha256:'.length);
  return join(context.dataHome, 'snapshots', hex);
}

async function ensureSnapshotDirectory(context: Context, tree: SkillTree): Promise<string> {
  const dir = snapshotSourcePath(context, tree.digest);
  await assertSafeDirectory(context.dataHome, dir);
  if (await statOrNone(dir)) {
    const existing = await readTree(dir);
    if (existing.digest === tree.digest) return dir;
  }
  await mkdir(dirname(dir), { recursive: true });
  await writeTree(dir, tree);
  const verified = await readTree(dir);
  if (verified.digest !== tree.digest) conflict(`Snapshot integrity verification failed for ${tree.digest}`);
  return dir;
}

function computeBundleImportToken(params: {
  scope: Context['scope'];
  root: string;
  policy: Policy | undefined;
  effectiveFailOn: RiskThreshold;
  adopt: boolean;
  applyBundlePolicy: boolean;
  skills: Array<{ locked: LockedSkill; audit: TreeAudit }>;
  changes: readonly Change[];
}): string {
  const payload = {
    operation: 'import-bundle',
    scope: params.scope,
    root: params.root,
    policy: params.policy ?? null,
    effectiveFailOn: params.effectiveFailOn,
    adopt: params.adopt,
    applyBundlePolicy: params.applyBundlePolicy,
    skills: params.skills.map((item) => ({
      locked: item.locked,
      audit: candidateAuditFingerprint(item.audit),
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

export interface ImportBundleOptions extends ScanOptions {
  agents?: AgentId[];
  names?: string[];
  adopt?: boolean;
  applyBundlePolicy?: boolean;
  approve?: string;
  dryRun?: boolean;
}

export interface BundleInspectResult {
  bundlePath: string;
  formatVersion: 1;
  exportedAt: string;
  exportedScope: Context['scope'];
  dryRun: boolean;
  applied: boolean;
  approvalToken: string;
  effectiveFailOn: RiskThreshold;
  coverageComplete: boolean;
  policyFailed: boolean;
  policyViolations: string[];
  existingPolicy: Policy | null;
  bundlePolicy: Policy | null;
  policyWillApply: boolean;
  conflicts: string[];
  changes: Change[];
  scannerVersion: string;
  skills: Array<{
    skill: LockedSkill;
    originKind: 'github' | 'local-snapshot';
    alreadyLocked: boolean;
    findings: Finding[];
    audit: TreeAudit;
  }>;
}

/** Pure read-only verification and security preview of an untrusted `.skillhub.zip` bundle. */
export async function inspectBundle(
  context: Context,
  bundlePath: string,
  options: Omit<ImportBundleOptions, 'dryRun' | 'approve'> = {},
): Promise<BundleInspectResult> {
  return importBundle(context, bundlePath, { ...options, dryRun: true });
}

/**
 * Safely import a verified `.skillhub.zip` offline into the active workspace using one WAL transaction.
 * Always re-scans every Skill locally under current policy; never silently weakens existing workspace policy.
 */
export async function importBundle(
  context: Context,
  bundlePath: string,
  options: ImportBundleOptions = {},
): Promise<BundleInspectResult> {
  if (options.approve && !DIGEST_PATTERN.test(options.approve)) {
    throw new SkillHubError('Invalid bundle approval token');
  }
  const selectedNames = options.names?.length ? new Set(options.names) : null;
  if (selectedNames) {
    for (const item of selectedNames) validateName(item);
  }

  return execute(context, options.dryRun, async () => {
    const { manifest: bundle, trees } = await loadAndVerifyBundle(bundlePath);
    const project = await readProject(context);

    const chosenEntries = selectedNames
      ? bundle.skills.filter((skill) => selectedNames.has(skill.name))
      : bundle.skills;
    if (!chosenEntries.length) throw new SkillHubError('No matching Skills selected from bundle');

    const activePolicy = project.manifest.policy;
    // Never silently replace or weaken an existing repository policy; only apply bundle policy if explicitly confirmed and no active policy exists.
    const policyWillApply = Boolean(options.applyBundlePolicy && bundle.policy && !activePolicy);
    const effectivePolicy = activePolicy ?? (policyWillApply ? bundle.policy : undefined);

    const conflicts: string[] = [];
    const prepared: Array<{
      locked: LockedSkill;
      tree: SkillTree;
      originKind: 'github' | 'local-snapshot';
      alreadyLocked: boolean;
      audit: TreeAudit;
    }> = [];

    for (const entry of chosenEntries) {
      const tree = trees.get(entry.name)!;
      const existing = project.lock.skills.find((item) => item.name === entry.name);
      if (existing && existing.digest !== entry.digest) {
        conflicts.push(`Skill ${entry.name} is already locked with a different digest (${existing.digest.slice(0, 19)}...)`);
      }

      const targetAgents = uniqueAgents(options.agents?.length ? options.agents : entry.agents);
      const source: Source = entry.source.kind === 'github'
        ? { kind: 'github', repo: entry.source.repo, ...(entry.source.ref && { ref: entry.source.ref }) }
        : { kind: 'local', path: snapshotSourcePath(context, tree.digest), portable: false };

      const locked: LockedSkill = {
        name: entry.name,
        source,
        agents: targetAgents,
        ...(entry.enabled === false && { enabled: false }),
        ...(entry.source.kind === 'github' && entry.commit && { commit: entry.commit }),
        path: entry.path,
        digest: tree.digest,
        description: entry.description,
        mode: 'copy',
      };

      // Always re-scan locally; never trust external bundle assertions.
      const scan = await auditTree(tree, entry.name, options);
      setLocked(project.manifest, project.lock, locked);
      prepared.push({
        locked,
        tree,
        originKind: entry.source.kind,
        alreadyLocked: Boolean(existing),
        audit: scan,
      });
    }

    if (policyWillApply && bundle.policy) {
      project.manifest.policy = bundle.policy;
    }
    if (bundle.presets) {
      const nextPresets = { ...(project.manifest.presets ?? {}) };
      const lockedSet = new Set(project.lock.skills.map((skill) => skill.name));
      for (const [presetName, skillList] of Object.entries(bundle.presets)) {
        if (!nextPresets[presetName]) {
          nextPresets[presetName] = skillList.filter((name) => lockedSet.has(name));
        }
      }
      if (Object.keys(nextPresets).length) project.manifest.presets = nextPresets;
    }

    const plan = await planDeployment(
      context,
      project.lock.skills,
      project.state,
      new Set(prepared.map((item) => item.locked.name)),
      Boolean(options.adopt),
    );

    const subjects: PolicySubject[] = prepared.map((item) => ({
      name: item.locked.name,
      source: item.locked.source,
      findings: item.audit.findings,
      complete: item.audit.complete,
    }));
    const gate = evaluateMutationPolicy(effectivePolicy, subjects, options.failOn);
    const approvalToken = computeBundleImportToken({
      scope: context.scope,
      root: context.root,
      policy: effectivePolicy,
      effectiveFailOn: gate.effectiveFailOn,
      adopt: Boolean(options.adopt),
      applyBundlePolicy: policyWillApply,
      skills: prepared.map((item) => ({ locked: item.locked, audit: item.audit })),
      changes: plan.changes,
    });

    if (options.approve && options.approve !== approvalToken) {
      conflict('Bundle approval token is stale or does not match current target, policy, or contents; inspect again');
    }

    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      for (const item of prepared) {
        await cacheTree(context, item.tree);
        if (item.originKind === 'local-snapshot') {
          await ensureSnapshotDirectory(context, item.tree);
        }
        const review: Review | undefined = options.approve
          ? {
              token: approvalToken,
              scanner: item.audit.engines.map((engine) => `${engine.engine}@${engine.version}`).join(','),
              threshold: gate.effectiveFailOn,
            }
          : undefined;
        recordVersion(plan.state, item.locked, 'import', review);
      }
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }

    return {
      bundlePath,
      formatVersion: bundle.formatVersion,
      exportedAt: bundle.exportedAt,
      exportedScope: bundle.exportedScope,
      dryRun: !!options.dryRun,
      applied,
      approvalToken,
      effectiveFailOn: gate.effectiveFailOn,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      existingPolicy: activePolicy ?? null,
      bundlePolicy: bundle.policy ?? null,
      policyWillApply,
      conflicts,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      skills: prepared.map((item) => ({
        skill: item.locked,
        originKind: item.originKind,
        alreadyLocked: item.alreadyLocked,
        findings: item.audit.findings,
        audit: item.audit,
      })),
    };
  });
}
