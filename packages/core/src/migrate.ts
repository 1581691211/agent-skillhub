import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { auditTree, type ScanOptions } from './audit.js';
import { type Context } from './context.js';
import { planDeployment } from './deployment.js';
import { conflict, errorMessage, SkillHubError } from './errors.js';
import { readText, validateName, type SkillTree } from './files.js';
import { recordVersion, sameVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import { repoSchema, type AgentId, type LockedSkill } from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { evaluateMutationPolicy } from './policy.js';
import { acquireSkill, parseSourceInput } from './sources.js';
import { cacheTree } from './store.js';
import { applyTransaction } from './transaction.js';

const vercelEntry = z.object({
  sourceType: z.literal('github'), source: z.string(), sourceUrl: z.string().optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/), ref: z.string().optional(), skillPath: z.string().optional(),
  skillName: z.string().optional(), computedHash: z.string().regex(/^[a-f0-9]{64}$/),
  computedHashScope: z.string().optional(), subagents: z.array(z.string()).optional(),
}).passthrough();
const vercelLock = z.object({ version: z.literal(2), skills: z.record(z.string(), z.unknown()) });

/** Published Vercel v2 compatibility hash. SkillHub retains its stronger raw-byte fingerprint. */
export function vercelV2Hash(tree: SkillTree): string {
  const hash = createHash('sha256');
  for (const file of tree.files) {
    const parts = file.path.split('/');
    if (parts.includes('metadata.json') || parts.slice(0, -1).some((part) => ['.git', '__pycache__', '__pypackages__'].includes(part))) continue;
    const content = file.content.includes(0) ? file.content : Buffer.from(file.content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
    hash.update(`${file.path}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest('hex');
}

export interface ImportOptions extends ScanOptions { agents?: AgentId[]; dryRun?: boolean; adopt?: boolean }

export async function importVercelLock(context: Context, file = 'skills-lock.json', options: ImportOptions = {}) {
  if (context.scope !== 'project') throw new SkillHubError('Vercel v2 project lock import requires project scope');
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    const path = resolve(context.cwd, file);
    const raw = await readText(path);
    if (raw === null) throw new SkillHubError(`Vercel lockfile was not found: ${path}`);
    let input: z.infer<typeof vercelLock>;
    try { input = vercelLock.parse(JSON.parse(raw)); }
    catch (error) { throw new SkillHubError(`Expected Vercel skills-lock.json version 2: ${errorMessage(error)}`); }
    const entries = Object.entries(input.skills).map(([name, value]) => {
      validateName(name);
      const parsed = vercelEntry.safeParse(value);
      if (!parsed.success) throw new SkillHubError(`Unsupported or unverified Vercel entry: ${name}; a GitHub commit and v2 content hash are required`);
      if ((parsed.data.skillName && parsed.data.skillName !== name) || parsed.data.computedHashScope || parsed.data.subagents?.length) throw new SkillHubError(`Renamed, file-only or subagent-specific Vercel entry requires manual migration: ${name}`);
      return [name, parsed.data] as const;
    });
    const imported = [];
    for (const [name, entry] of entries) {
      const remote = repoSchema.safeParse(entry.source).success ? `github:${entry.source}` : entry.sourceUrl ?? entry.source;
      const source = await parseSourceInput(context, remote, entry.ref);
      if (source.kind !== 'github') throw new SkillHubError(`Vercel entry is not a supported public GitHub source: ${name}`);
      const acquired = await acquireSkill(context, source, name, entry.commit);
      if (entry.skillPath && entry.skillPath.replaceAll('\\', '/').replace(/^\.\//, '') !== `${acquired.path === '.' ? '' : `${acquired.path}/`}SKILL.md`) conflict(`Vercel source directory changed for ${name}`);
      if (vercelV2Hash(acquired.tree) !== entry.computedHash) conflict(`Vercel content hash mismatches the pinned source: ${name}`);
      const prior = project.lock.skills.find((skill) => skill.name === name);
      const locked: LockedSkill = {
        name, source, agents: uniqueAgents([...(prior?.agents ?? []), ...(options.agents ?? project.manifest.agents)]),
        commit: entry.commit, path: acquired.path, digest: acquired.tree.digest, description: acquired.metadata.description, mode: 'copy',
      };
      if (prior && !sameVersion(prior, locked)) conflict(`Existing lock has a different version of ${name}`);
      const report = await auditTree(acquired.tree, name, options);
      setLocked(project.manifest, project.lock, locked);
      imported.push({ skill: locked, upstreamDigest: entry.computedHash, report, tree: acquired.tree });
    }
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set(imported.map((entry) => entry.skill.name)), options.adopt);
    const gate = evaluateMutationPolicy(
      project.manifest.policy,
      imported.map((entry) => ({ name: entry.skill.name, source: entry.skill.source, findings: entry.report.findings, complete: entry.report.complete })),
      options.failOn,
    );
    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      for (const entry of imported) await cacheTree(context, entry.tree);
      for (const entry of imported) recordVersion(plan.state, entry.skill, 'import');
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }
    return {
      source: path, dryRun: !!options.dryRun, applied,
      coverageComplete: gate.coverageComplete, policyFailed: gate.policyFailed, policyViolations: gate.policyViolations,
      imported: imported.map(({ tree: _tree, ...rest }) => rest), changes: plan.changes,
    };
  });
}
