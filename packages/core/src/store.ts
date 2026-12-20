import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type Context } from './context.js';
import { SkillHubError, conflict } from './errors.js';
import { assertSafeDirectory, DIGEST_PATTERN, readTree, statOrNone, writeTree, type SkillTree } from './files.js';
import { type LockedSkill } from './model.js';
import { parseSkill } from './skill.js';
import { acquireSkill } from './sources.js';

function objectPath(context: Context, digest: string): string {
  if (!DIGEST_PATTERN.test(digest)) throw new SkillHubError('Invalid object digest');
  return join(context.dataHome, 'objects', 'sha256', digest.slice('sha256:'.length));
}

export async function readObject(context: Context, digest: string): Promise<SkillTree | undefined> {
  const path = objectPath(context, digest);
  await assertSafeDirectory(context.dataHome, path);
  if (!await statOrNone(path)) return undefined;
  const tree = await readTree(path);
  if (tree.digest !== digest) conflict(`Cached Skill content does not match ${digest}`);
  return tree;
}

export async function cacheTree(context: Context, tree: SkillTree): Promise<void> {
  if (await readObject(context, tree.digest)) return;
  const parent = join(context.dataHome, 'objects', 'sha256');
  await assertSafeDirectory(context.dataHome, parent);
  await mkdir(parent, { recursive: true });
  const staged = join(parent, `.staged-${randomUUID()}`);
  try {
    await writeTree(staged, tree);
    try { await rename(staged, objectPath(context, tree.digest)); }
    catch (error) { if (!await readObject(context, tree.digest)) throw error; }
  } finally { await rm(staged, { recursive: true, force: true }); }
}

export async function getLockedTree(context: Context, skill: LockedSkill, offline: boolean): Promise<SkillTree> {
  const cached = await readObject(context, skill.digest);
  if (cached) { parseSkill(cached, skill.name); return cached; }
  if (offline && skill.source.kind === 'github') throw new SkillHubError(`No cached content for ${skill.name}; retry without --offline`);
  const acquired = await acquireSkill(context, skill.source, skill.name, skill.commit);
  if (acquired.tree.digest !== skill.digest || acquired.path !== skill.path || acquired.commit !== skill.commit) {
    conflict(`Source of ${skill.name} differs from the lockfile (${skill.digest})`);
  }
  return acquired.tree;
}
