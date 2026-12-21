import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  adoptBatch, createContext, initialize, scanAdoptCandidates, updatePolicy, verify,
} from '../packages/core/src/index.js';

const execFileAsync = promisify(execFile);
const cliEntry = resolve('packages/cli/dist/skillhub.js');

const skillDoc = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Fixture ${name}\n---\n${body}\n`;

async function seedSkill(root: string, relDir: string, name: string, body: string, extraFiles?: Record<string, string>) {
  const dir = join(root, relDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), skillDoc(name, body));
  for (const [file, content] of Object.entries(extraFiles ?? {})) {
    await writeFile(join(dir, file), content);
  }
  return dir;
}

describe('v0.4.0-alpha.2 Batch Adopt scanner, conflict protection & WAL transaction', () => {
  let root: string;
  let home: string;
  let userHome: string;
  let project: string;
  let prevHome: string | undefined;
  let prevUserHome: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skillhub-v04-batch-adopt-'));
    home = join(root, 'data');
    userHome = join(root, 'user');
    project = join(root, 'project');
    await Promise.all([home, userHome, project].map((dir) => mkdir(dir, { recursive: true })));
    prevHome = process.env.SKILLHUB_HOME;
    prevUserHome = process.env.SKILLHUB_USER_HOME;
    process.env.SKILLHUB_HOME = home;
    process.env.SKILLHUB_USER_HOME = userHome;
  });

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.SKILLHUB_HOME;
    else process.env.SKILLHUB_HOME = prevHome;
    if (prevUserHome === undefined) delete process.env.SKILLHUB_USER_HOME;
    else process.env.SKILLHUB_USER_HOME = prevUserHome;
    await rm(root, { recursive: true, force: true });
  });

  test('groups identical multi-agent copies, detects same-name/different-digest conflicts, and never mutates non-selected user files', async () => {
    const context = await createContext(project, 'project');
    await seedSkill(project, '.agents/skills', 'alpha', 'Alpha shared body');
    await seedSkill(project, '.agents/skills', 'beta', 'Beta identical body');
    await seedSkill(project, '.claude/skills', 'beta', 'Beta identical body');
    await seedSkill(project, '.agents/skills', 'gamma', 'Gamma codex v1');
    await seedSkill(project, '.claude/skills', 'gamma', 'Gamma claude v2', { 'notes.txt': 'extra note\n' });
    // Broken skill should be reported in skipped without crashing scan
    const brokenDir = join(project, '.agents', 'skills', 'broken-one');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, 'SKILL.md'), 'not valid frontmatter');

    const scanned = await scanAdoptCandidates(context);
    expect(scanned.summary.totalGroups).toBe(3);
    expect(scanned.summary.readyGroups).toBe(2);
    expect(scanned.summary.conflictGroups).toBe(1);
    expect(scanned.summary.invalidCount).toBe(1);

    const beta = scanned.groups.find((g) => g.name === 'beta')!;
    expect(beta.conflict).toBe(false);
    expect(beta.variants).toHaveLength(1);
    expect(beta.variants[0]!.defaultTargetAgents).toEqual(['claude-code', 'codex']);

    const gamma = scanned.groups.find((g) => g.name === 'gamma')!;
    expect(gamma.conflict).toBe(true);
    expect(gamma.variants).toHaveLength(2);
    expect(gamma.variants[1]!.diffFromFirst).toBeDefined();

    // Attempting to sync gamma (claude v2) over codex's different unmanaged gamma (v1) must be refused
    const claudeGamma = gamma.variants.find((v) => v.primaryAgent === 'claude-code')!;
    await expect(adoptBatch(context, [{
      name: 'gamma',
      fromAgent: 'claude-code',
      expectedDigest: claudeGamma.digest,
      agents: ['claude-code', 'codex'],
    }], { dryRun: true })).rejects.toThrow(/Unmanaged Skill|identical content/i);

    // Adopting alpha, beta, and gamma(claude-code only) previews cleanly and commits atomically via WAL
    const alpha = scanned.groups.find((g) => g.name === 'alpha')!;
    const selections = [
      { name: 'alpha', fromAgent: alpha.variants[0]!.primaryAgent, expectedDigest: alpha.variants[0]!.digest, agents: ['codex' as const] },
      { name: 'beta', fromAgent: beta.variants[0]!.primaryAgent, expectedDigest: beta.variants[0]!.digest, agents: ['claude-code' as const, 'codex' as const] },
      { name: 'gamma', fromAgent: 'claude-code' as const, expectedDigest: claudeGamma.digest, agents: ['claude-code' as const] },
    ];
    const preview = await adoptBatch(context, selections, { dryRun: true, failOn: 'high' });
    expect(preview.dryRun).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.coverageComplete).toBe(true);
    expect(preview.policyFailed).toBe(false);
    expect(preview.adopted).toHaveLength(3);

    const committed = await adoptBatch(context, selections, { approve: preview.approvalToken, failOn: 'high' });
    expect(committed.applied).toBe(true);
    expect(committed.adopted).toHaveLength(3);

    // Non-selected conflicting codex copy of gamma must remain completely untouched on disk
    const untouchedCodexGamma = await readFile(join(project, '.agents', 'skills', 'gamma', 'SKILL.md'), 'utf8');
    expect(untouchedCodexGamma).toContain('Gamma codex v1');

    // Schema version stays strictly v1
    const manifest = JSON.parse(await readFile(join(project, 'skillhub.json'), 'utf8'));
    const lock = JSON.parse(await readFile(join(project, 'skillhub.lock.json'), 'utf8'));
    expect(manifest.schemaVersion).toBe(1);
    expect(lock.schemaVersion).toBe(1);
    expect(lock.skills.map((s: { name: string }) => s.name).sort()).toEqual(['alpha', 'beta', 'gamma']);
  });

  test('rejects stale batch token if disk changes after preview and enforces repository policy', async () => {
    const context = await createContext(project, 'project');
    await initialize(context, ['codex']);
    const dir = await seedSkill(project, '.agents/skills', 'delta', 'Delta v1');

    const scanned = await scanAdoptCandidates(context);
    const delta = scanned.groups[0]!;
    const sel = [{ name: 'delta', fromAgent: delta.variants[0]!.primaryAgent, expectedDigest: delta.variants[0]!.digest }];
    const preview = await adoptBatch(context, sel, { dryRun: true, failOn: 'high' });

    // Tamper with disk before committing
    await writeFile(join(dir, 'SKILL.md'), skillDoc('delta', 'Delta tampered'));
    await expect(adoptBatch(context, sel, { approve: preview.approvalToken, failOn: 'high' }))
      .rejects.toThrow(/changed on disk/i);

    // Policy blocking local sources blocks batch adopt with zero mutation
    await updatePolicy(context, { allowedSources: ['github'] });
    const rescan = await scanAdoptCandidates(context);
    const sel2 = [{ name: 'delta', fromAgent: rescan.groups[0]!.variants[0]!.primaryAgent, expectedDigest: rescan.groups[0]!.variants[0]!.digest }];
    const blocked = await adoptBatch(context, sel2, { failOn: 'high' });
    expect(blocked.applied).toBe(false);
    expect(blocked.policyFailed).toBe(true);
    expect(blocked.policyViolations.some((v) => /local/i.test(v))).toBe(true);
  });

  test('CLI adopt --batch previews, skips conflicts safely, commits with --approve, and passes frozen verify', async () => {
    const env = { ...process.env, SKILLHUB_HOME: home, SKILLHUB_USER_HOME: userHome };
    await seedSkill(project, '.agents/skills', 'kit-one', 'Kit one body');
    await seedSkill(project, '.claude/skills', 'kit-two', 'Kit two body');

    const previewOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', project, '--json', 'adopt', '--batch', '--dry-run', '--fail-on', 'high',
    ], { env });
    const preview = JSON.parse(previewOut.stdout);
    expect(preview.applied).toBe(false);
    expect(preview.adopted).toHaveLength(2);
    expect(preview.approvalToken).toMatch(/^sha256:[a-f0-9]{64}$/);

    const applyOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', project, '--json', 'adopt', '--batch', '--approve', preview.approvalToken, '--fail-on', 'high',
    ], { env });
    const applied = JSON.parse(applyOut.stdout);
    expect(applied.applied).toBe(true);
    expect(applied.adopted).toHaveLength(2);

    const context = await createContext(project, 'project');
    expect((await verify(context, { frozen: true, failOn: 'high' })).ok).toBe(true);
  });
});
