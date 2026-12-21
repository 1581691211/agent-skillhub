import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  addSkill, createContext, createZipBuffer, exportBundle, importBundle, initialize, inspectBundle,
  readZipBuffer, savePreset, scanScope, setSkillEnabled, updatePolicy, verify,
} from '../packages/core/src/index.js';

const execFileAsync = promisify(execFile);
const cliEntry = resolve('packages/cli/dist/skillhub.js');

const skillDoc = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Fixture ${name}\n---\n${body}\n`;

/** Helper to forge a raw ZIP entry bypassing createZipBuffer path checks for security fixture testing. */
function forgeSingleEntryZip(rawName: string, content: Buffer, unixMode = 0o100644): Buffer {
  const nameBuf = Buffer.from(rawName, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(0, 8); // store
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE((unixMode << 16) >>> 0, 38);
  central.writeUInt32LE(0, 42);

  const cdOffset = local.length + nameBuf.length + content.length;
  const cdSize = central.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, content, central, nameBuf, eocd]);
}

describe('v0.4.0 Cursor adapter & Portable Bundle (.skillhub.zip)', () => {
  let root: string;
  let homeA: string;
  let homeB: string;
  let userHome: string;
  let projectA: string;
  let projectB: string;
  let srcOne: string;
  let srcTwo: string;
  let prevHome: string | undefined;
  let prevUserHome: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skillhub-v04-bundle-'));
    homeA = join(root, 'home-a');
    homeB = join(root, 'home-b');
    userHome = join(root, 'user');
    projectA = join(root, 'project-a');
    projectB = join(root, 'project-b');
    srcOne = join(root, 'kit-one');
    srcTwo = join(root, 'kit-two');
    await Promise.all([homeA, homeB, userHome, projectA, projectB, srcOne, srcTwo].map((dir) => mkdir(dir, { recursive: true })));
    prevHome = process.env.SKILLHUB_HOME;
    prevUserHome = process.env.SKILLHUB_USER_HOME;
    process.env.SKILLHUB_HOME = homeA;
    process.env.SKILLHUB_USER_HOME = userHome;

    await writeFile(join(srcOne, 'SKILL.md'), skillDoc('kit-one', 'Kit One portable body'));
    await writeFile(join(srcOne, 'guide.md'), '# Usage\nOffline ready\n');
    await writeFile(join(srcTwo, 'SKILL.md'), skillDoc('kit-two', 'Kit Two disabled body'));
  });

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.SKILLHUB_HOME;
    else process.env.SKILLHUB_HOME = prevHome;
    if (prevUserHome === undefined) delete process.env.SKILLHUB_USER_HOME;
    else process.env.SKILLHUB_USER_HOME = prevUserHome;
    await rm(root, { recursive: true, force: true });
  });

  test('supports Cursor shared project target (.agents/skills + legacy .cursor/skills) and dedicated user ~/.cursor/skills', async () => {
    // Project scope: cursor coalesces with codex into .agents/skills and discovers legacy .cursor/skills read-only
    const legacyCursor = join(projectA, '.cursor', 'skills', 'legacy-cursor-skill');
    await mkdir(legacyCursor, { recursive: true });
    await writeFile(join(legacyCursor, 'SKILL.md'), skillDoc('legacy-cursor-skill', 'Legacy cursor body'));

    const projectCtx = await createContext(projectA, 'project');
    await initialize(projectCtx, ['codex', 'cursor']);
    const added = await addSkill(projectCtx, srcOne, { agents: ['codex', 'cursor'], failOn: 'high' });
    expect(added.applied).toBe(true);
    expect(added.changes).toHaveLength(1);
    expect(added.changes[0]!.visibleTo).toContain('cursor');

    const projInv = await scanScope(projectCtx, false);
    expect(projInv.items.some((item) => item.name === 'legacy-cursor-skill' && item.agent === 'cursor' && item.legacy)).toBe(true);

    // User scope: cursor deploys to dedicated ~/.cursor/skills
    const userCtx = await createContext(projectA, 'user');
    await initialize(userCtx, ['cursor']);
    const userAdded = await addSkill(userCtx, srcOne, { agents: ['cursor'], failOn: 'high' });
    expect(userAdded.applied).toBe(true);
    const deployedUserFile = await readFile(join(userHome, '.cursor', 'skills', 'kit-one', 'SKILL.md'), 'utf8');
    expect(deployedUserFile).toContain('Kit One portable body');
    expect((await verify(userCtx, { frozen: true, failOn: 'high' })).ok).toBe(true);
  });

  test('exports portable .skillhub.zip stripping host paths, imports offline into fresh SKILLHUB_HOME preserving disabled state and passing verify --frozen', async () => {
    // Machine A: install 2 Skills (one disabled), save preset & policy, export bundle
    const ctxA = await createContext(projectA, 'project');
    await initialize(ctxA, ['codex', 'cursor']);
    await addSkill(ctxA, srcOne, { agents: ['codex', 'cursor'], failOn: 'high' });
    await addSkill(ctxA, srcTwo, { agents: ['codex'], failOn: 'high' });
    await setSkillEnabled(ctxA, 'kit-two', false, { offline: true });
    await savePreset(ctxA, 'default-kit', ['kit-one']);
    await updatePolicy(ctxA, { maxSeverity: 'high', requireReview: true });

    const bundleFile = join(root, 'team.skillhub.zip');
    const exported = await exportBundle(ctxA, bundleFile, { failOn: 'high' });
    expect(exported.written).toBe(true);
    expect(exported.skills).toHaveLength(2);
    expect(exported.policyIncluded).toBe(true);
    expect(exported.presetsIncluded).toBe(1);

    // Inspect raw ZIP entries to verify host absolute paths are stripped
    const rawZipEntries = readZipBuffer(await readFile(bundleFile));
    const bundleJsonText = rawZipEntries.find((e) => e.path === 'bundle.json')!.content.toString('utf8');
    expect(bundleJsonText).not.toContain(srcOne);
    expect(bundleJsonText).not.toContain(homeA);

    // Destroy original local source folders to prove 100% air-gapped offline restore on Machine B
    await rm(srcOne, { recursive: true, force: true });
    await rm(srcTwo, { recursive: true, force: true });

    // Machine B: fresh SKILLHUB_HOME + fresh project directory
    process.env.SKILLHUB_HOME = homeB;
    const ctxB = await createContext(projectB, 'project');

    const inspected = await inspectBundle(ctxB, bundleFile, { applyBundlePolicy: true, failOn: 'high' });
    expect(inspected.coverageComplete).toBe(true);
    expect(inspected.policyFailed).toBe(false);
    expect(inspected.policyWillApply).toBe(true);
    expect(inspected.skills).toHaveLength(2);

    const imported = await importBundle(ctxB, bundleFile, {
      applyBundlePolicy: true,
      approve: inspected.approvalToken,
      failOn: 'high',
    });
    expect(imported.applied).toBe(true);

    // Verify kit-one deployed, kit-two stayed disabled (not on disk), schemaVersion=1, and verify --frozen passes offline!
    const deployedOne = await readFile(join(projectB, '.agents', 'skills', 'kit-one', 'SKILL.md'), 'utf8');
    expect(deployedOne).toContain('Kit One portable body');
    await expect(stat(join(projectB, '.agents', 'skills', 'kit-two'))).rejects.toThrow();

    expect((await verify(ctxB, { frozen: true, failOn: 'high' })).ok).toBe(true);
    const manifestB = JSON.parse(await readFile(join(projectB, 'skillhub.json'), 'utf8'));
    const lockB = JSON.parse(await readFile(join(projectB, 'skillhub.lock.json'), 'utf8'));
    expect(manifestB.schemaVersion).toBe(1);
    expect(lockB.schemaVersion).toBe(1);
    expect(manifestB.presets['default-kit']).toEqual(['kit-one']);
    expect(manifestB.policy.requireReview).toBe(true);

    // Policy weakening defense: existing stricter workspace policy (github only) must block local-snapshot bundle
    const strictProject = join(root, 'strict-project');
    await mkdir(strictProject, { recursive: true });
    const strictCtx = await createContext(strictProject, 'project');
    await initialize(strictCtx, ['codex']);
    await updatePolicy(strictCtx, { allowedSources: ['github'] });
    const blocked = await importBundle(strictCtx, bundleFile, { applyBundlePolicy: true, failOn: 'high' });
    expect(blocked.applied).toBe(false);
    expect(blocked.policyFailed).toBe(true);
    expect(blocked.policyWillApply).toBe(false);
    expect(blocked.policyViolations.some((v) => /local/i.test(v))).toBe(true);
  });

  test('rejects malicious or tampered ZIP archives (zip-slip, symlinks, case collisions, digest tamper, zip bomb, truncation)', async () => {
    const ctx = await createContext(projectB, 'project');

    // 1. Zip-slip traversal
    const slipPath = join(root, 'slip.zip');
    await writeFile(slipPath, forgeSingleEntryZip('../escape.txt', Buffer.from('evil')));
    await expect(inspectBundle(ctx, slipPath)).rejects.toThrow(/Unsafe archive entry path/i);

    // 2. Unix symlink entry
    const linkPath = join(root, 'symlink.zip');
    await writeFile(linkPath, forgeSingleEntryZip('objects/sha256/link', Buffer.from('/etc/passwd'), 0o120777));
    await expect(inspectBundle(ctx, linkPath)).rejects.toThrow(/Symbolic link/i);

    // 3. Case collision on createZipBuffer
    expect(() => createZipBuffer([
      { path: 'a/SKILL.md', content: Buffer.from('1') },
      { path: 'a/skill.md', content: Buffer.from('2') },
    ])).toThrow(/case-colliding/i);

    // 4. Zip bomb (1 MB zeroes compresses to ~1 KB -> ratio > 100:1)
    const bombPath = join(root, 'bomb.zip');
    await writeFile(bombPath, createZipBuffer([{ path: 'bundle.json', content: Buffer.alloc(1024 * 1024, 0) }]));
    await expect(inspectBundle(ctx, bombPath)).rejects.toThrow(/compression ratio/i);

    // 5. Truncated archive
    const truncPath = join(root, 'trunc.zip');
    await writeFile(truncPath, Buffer.from('PK\x03\x04broken'));
    await expect(inspectBundle(ctx, truncPath)).rejects.toThrow(/Invalid or truncated ZIP/i);

    // 6. Tampered content object digest mismatch
    const ctxA = await createContext(projectA, 'project');
    await initialize(ctxA, ['codex']);
    await addSkill(ctxA, srcOne, { agents: ['codex'], failOn: 'high' });
    const goodPath = join(root, 'good.zip');
    await exportBundle(ctxA, goodPath, { failOn: 'high' });
    const goodEntries = readZipBuffer(await readFile(goodPath));
    const tamperedEntries = goodEntries.map((entry) =>
      entry.path.endsWith('/SKILL.md') ? { ...entry, content: Buffer.from(skillDoc('kit-one', 'TAMPERED')) } : entry,
    );
    const tamperedPath = join(root, 'tampered.zip');
    await writeFile(tamperedPath, createZipBuffer(tamperedEntries));
    await expect(inspectBundle(ctx, tamperedPath)).rejects.toThrow(/digest mismatch/i);
  });

  test('CLI bundle export, inspect, and import work end-to-end across separate SKILLHUB_HOME environments', async () => {
    const envA = { ...process.env, SKILLHUB_HOME: homeA, SKILLHUB_USER_HOME: userHome };
    await execFileAsync(process.execPath, [cliEntry, '--cwd', projectA, 'init', '--agent', 'codex,cursor', '--json'], { env: envA });
    await execFileAsync(process.execPath, [cliEntry, '--cwd', projectA, 'add', srcOne, '--agent', 'codex,cursor', '--json'], { env: envA });

    const bundleFile = join(root, 'cli-export.skillhub.zip');
    const expOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', projectA, '--json', 'bundle', 'export', bundleFile,
    ], { env: envA });
    expect(JSON.parse(expOut.stdout).written).toBe(true);

    const envB = { ...process.env, SKILLHUB_HOME: homeB, SKILLHUB_USER_HOME: userHome };
    const inspOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', projectB, '--json', 'bundle', 'inspect', bundleFile,
    ], { env: envB });
    const inspected = JSON.parse(inspOut.stdout);
    expect(inspected.approvalToken).toMatch(/^sha256:[a-f0-9]{64}$/);

    const impOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', projectB, '--json', 'bundle', 'import', bundleFile, '--approve', inspected.approvalToken,
    ], { env: envB });
    expect(JSON.parse(impOut.stdout).applied).toBe(true);

    const verOut = await execFileAsync(process.execPath, [
      cliEntry, '--cwd', projectB, '--json', 'verify', '--frozen',
    ], { env: envB });
    expect(JSON.parse(verOut.stdout).ok).toBe(true);
  });
});
