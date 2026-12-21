import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { conflict, SkillHubError } from './errors.js';

export const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const maxFiles = 2000;
const maxFileSize = 10 * 1024 * 1024;
const maxTotalSize = 50 * 1024 * 1024;

export function validName(name: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(name) && !name.includes('--') && !windowsDevice.test(name);
}

export function validateName(name: string): void {
  if (!validName(name)) throw new SkillHubError(`Invalid Skill name: ${name}`);
}

export function isWithin(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function portablePath(path: string): string {
  return path.split(sep).join('/');
}

export async function statOrNone(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Existing components of a managed path must be real directories. */
export async function assertSafeDirectory(root: string, path: string): Promise<void> {
  if (!isWithin(root, path)) conflict(`Directory escapes its managed root: ${path}`);
  const rootStat = await statOrNone(root);
  if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink())) conflict(`Unsafe directory: ${root}`);
  const parts = relative(root, path).split(sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const stat = await statOrNone(current);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) conflict(`Unsafe directory: ${current}`);
  }
}

export async function readText(path: string): Promise<string | null> {
  const stat = await statOrNone(path);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) conflict(`Expected a regular file: ${path}`);
  if (stat.size > maxFileSize) throw new SkillHubError(`Metadata file is too large: ${path}`);
  return readFile(path, 'utf8');
}

export async function atomicText(path: string, text: string | null): Promise<void> {
  const existing = await statOrNone(path);
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) conflict(`Unsafe metadata file: ${path}`);
  if (text === null) {
    if (existing) await rm(path);
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.skillhub-${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

export function stableJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export interface TreeFile { path: string; content: Buffer; mode: number }
export interface SkillTree { files: TreeFile[]; directories: string[]; digest: string; bytes: number }

function safeComponent(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && name.toLowerCase() !== '.git' && !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) && !/[. ]$/.test(name) && !windowsDevice.test(name);
}

/** Fingerprint v1: sorted UTF-8 paths, NUL, length, NUL, exact file bytes. */
export async function readTree(root: string): Promise<SkillTree> {
  const rootInfo = await statOrNone(root);
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) throw new SkillHubError(`Not a regular Skill directory: ${root}`);
  const files: TreeFile[] = [];
  const directories: string[] = [];
  let total = 0;
  let entries = 0;
  async function walk(directory: string, prefix: string): Promise<void> {
    const names = await readdir(directory);
    const seen = new Set<string>();
    for (const name of names) {
      if (!safeComponent(name)) throw new SkillHubError(`Unsupported or unsafe file name: ${prefix}${name}`);
      const folded = name.normalize('NFC').toLowerCase();
      if (seen.has(folded)) throw new SkillHubError(`Case or Unicode filename collision: ${prefix}${name}`);
      seen.add(folded);
      if (++entries > maxFiles) throw new SkillHubError(`Skill contains more than ${maxFiles} entries`);
      const path = join(directory, name);
      const rel = `${prefix}${name}`;
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw new SkillHubError(`Symbolic links are unsupported: ${rel}`);
      if (info.isDirectory()) {
        directories.push(rel);
        await walk(path, `${rel}/`);
      } else if (info.isFile()) {
        if (info.size > maxFileSize || total + info.size > maxTotalSize) throw new SkillHubError(`Skill size limit exceeded: ${rel}`);
        const content = await readFile(path);
        total += content.length;
        if (content.length > maxFileSize || total > maxTotalSize) throw new SkillHubError(`Skill size limit exceeded: ${rel}`);
        files.push({ path: rel, content, mode: info.mode & 0o777 });
      } else {
        throw new SkillHubError(`Unsupported filesystem entry: ${rel}`);
      }
    }
  }
  await walk(root, '');
  return buildSkillTree(files, directories);
}

/** Build a canonical sha256-tree-v1 SkillTree from validated in-memory files. */
export function buildSkillTree(rawFiles: readonly TreeFile[], explicitDirectories?: readonly string[]): SkillTree {
  const files = [...rawFiles].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const dirSet = new Set<string>(explicitDirectories ?? []);
  let total = 0;
  const hash = createHash('sha256');
  for (const file of files) {
    total += file.content.length;
    const parts = file.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      dirSet.add(parts.slice(0, i).join('/'));
    }
    hash.update(`${file.path}\0${file.content.length}\0`);
    hash.update(file.content);
  }
  const directories = [...dirSet].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return { files, directories, digest: `sha256:${hash.digest('hex')}`, bytes: total };
}

/** Materialize into a new, private directory from a checked in-memory snapshot. */
export async function writeTree(destination: string, tree: SkillTree): Promise<void> {
  await mkdir(destination);
  for (const directory of tree.directories) await mkdir(join(destination, directory), { recursive: true });
  for (const file of tree.files) {
    const target = join(destination, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content, { flag: 'wx', mode: file.mode });
  }
}

export async function digestAt(path: string): Promise<string | null> {
  if (!await statOrNone(path)) return null;
  return (await readTree(path)).digest;
}
