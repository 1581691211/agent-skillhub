import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { installSkills, resolveSource } from 'skills';
import { type Context } from './context.js';
import { SkillHubError } from './errors.js';
import { isWithin, portablePath, readTree, statOrNone, validateName, type SkillTree } from './files.js';
import { refSchema, repoSchema, type Source } from './model.js';
import { parseSkill, type SkillMetadata } from './skill.js';

export interface AcquiredSkill { metadata: SkillMetadata; tree: SkillTree; path: string; commit?: string }
export interface SourceSkillEntry { name: string; description: string; path: string; duplicateCount: number }
export interface ListedSourceSkills { source: Source; commit?: string; skills: SourceSkillEntry[] }
const run = promisify(execFile);

export function splitRepoSkillShorthand(input: string): { sourceInput: string; skill?: string } {
  const trimmed = input.trim();
  const match = /^((?:github:|https:\/\/github\.com\/)?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+?)@([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/.exec(trimmed);
  if (!match) return { sourceInput: trimmed };
  return { sourceInput: match[1]!, skill: match[2]! };
}

export async function parseSourceInput(context: Context, input: string, ref?: string): Promise<Source> {
  const local = resolve(context.cwd, input);
  const github = input.startsWith('github:') ? input.slice('github:'.length) :
    input.startsWith('https://github.com/') ? input.slice('https://github.com/'.length) :
    (!await statOrNone(local) && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(input) ? input : undefined);
  if (github !== undefined) {
    const repo = repoSchema.safeParse(github.replace(/\.git$/, ''));
    if (!repo.success) throw new SkillHubError('Use github:owner/repo or https://github.com/owner/repo');
    if (ref && !refSchema.safeParse(ref).success) throw new SkillHubError('Invalid Git ref');
    return { kind: 'github', repo: repo.data.toLowerCase(), ...(ref && { ref }) };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) throw new SkillHubError('Remote sources must be public GitHub HTTPS repositories');
  if (ref) throw new SkillHubError('--ref is only available for GitHub sources');
  const localStat = await statOrNone(local);
  if (!localStat?.isDirectory() || localStat.isSymbolicLink()) throw new SkillHubError(`Local source must be a regular Skill directory: ${input}`);
  if (!await statOrNone(join(local, 'SKILL.md'))) throw new SkillHubError('Local source must contain SKILL.md at its root');
  const realLocal = await realpath(local);
  const rel = relative(context.configDir, realLocal);
  return {
    kind: 'local',
    path: context.scope === 'project' && !isAbsolute(rel) ? portablePath(rel || '.') : portablePath(realLocal),
    portable: context.scope === 'project' && isWithin(context.configDir, realLocal),
  };
}

async function defaultCommit(repo: string): Promise<string> {
  const { stdout } = await run('git', ['ls-remote', '--exit-code', `https://github.com/${repo}.git`, 'HEAD'], {
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 128 * 1024,
  });
  const sha = /^([a-f0-9]{40})\s+HEAD\s*$/m.exec(stdout)?.[1];
  if (!sha) throw new SkillHubError(`Unable to resolve the default branch of ${repo}; specify --ref`);
  return sha;
}

export async function acquireSkill(context: Context, source: Source, selected?: string, pinnedCommit?: string): Promise<AcquiredSkill> {
  if (selected) validateName(selected);
  if (source.kind === 'local') {
    const folder = resolve(context.configDir, source.path);
    const tree = await readTree(folder);
    const metadata = parseSkill(tree, basename(folder));
    if (selected && metadata.name !== selected) throw new SkillHubError(`Local Skill is named ${metadata.name}, not ${selected}`);
    return { metadata, tree, path: '.' };
  }

  const stage = await mkdtemp(join(tmpdir(), 'skillhub-stage-'));
  try {
    const ref = pinnedCommit ?? source.ref ?? await defaultCommit(source.repo);
    const handle = await resolveSource(`https://github.com/${source.repo}.git`, {
      cwd: stage, ref, config: { telemetry: false, git: { submodules: 'same-host' } },
    });
    try {
      const commit = handle.source.commit;
      if (!commit || (pinnedCommit && commit !== pinnedCommit)) throw new SkillHubError('SDK could not confirm the exact source commit');
      const candidate = selected ? handle.skills.find((skill) => skill.name === selected) : handle.skills.length === 1 ? handle.skills[0] : undefined;
      if (!candidate) throw new SkillHubError(`Choose a Skill using --skill. Available: ${handle.skills.map((skill) => skill.name).join(', ')}`);
      validateName(candidate.name);
      if (candidate.duplicates?.length) throw new SkillHubError(`Multiple source folders declare ${candidate.name}`);
      const warnings: string[] = [];
      const result = await installSkills(handle, {
        cwd: stage, scope: 'project', agents: ['universal'], skills: [candidate.name], mode: 'copy',
        lockfile: false, gitignore: false, telemetry: false, audit: false, duplicates: 'error', symlinks: 'reject',
        onWarning: (warning) => warnings.push(warning.code),
      });
      if (result.failed.length || result.installed.length !== 1) throw new SkillHubError(`SDK staging failed: ${result.failed.map((failure) => failure.message).join('; ')}`);
      if (warnings.some((warning) => /SYMLINK|SUBMODULE/.test(warning))) throw new SkillHubError(`SDK reported an incomplete or unsafe copy: ${warnings.join(', ')}`);
      const tree = await readTree(join(stage, '.agents', 'skills', candidate.name));
      const metadata = parseSkill(tree, candidate.name);
      return { metadata, tree, path: candidate.path ?? '.', commit };
    } finally { await handle.dispose(); }
  } finally { await rm(stage, { recursive: true, force: true }); }
}

/** Enumerate all candidate Skills inside a source without writing to any project or Agent directory. */
export async function listSourceSkills(context: Context, source: Source, pinnedCommit?: string): Promise<ListedSourceSkills> {
  if (source.kind === 'local') {
    const folder = resolve(context.configDir, source.path);
    const tree = await readTree(folder);
    const metadata = parseSkill(tree, basename(folder));
    return {
      source,
      skills: [{ name: metadata.name, description: metadata.description, path: '.', duplicateCount: 0 }],
    };
  }

  const stage = await mkdtemp(join(tmpdir(), 'skillhub-list-'));
  try {
    const ref = pinnedCommit ?? source.ref ?? await defaultCommit(source.repo);
    const handle = await resolveSource(`https://github.com/${source.repo}.git`, {
      cwd: stage, ref, config: { telemetry: false, git: { submodules: 'same-host' } },
    });
    try {
      const commit = handle.source.commit;
      if (!commit || (pinnedCommit && commit !== pinnedCommit)) throw new SkillHubError('SDK could not confirm the exact source commit');
      const skills: SourceSkillEntry[] = handle.skills.map((skill) => ({
        name: skill.name,
        description: typeof skill.description === 'string' ? skill.description : '',
        path: skill.path ?? '.',
        duplicateCount: skill.duplicates?.length ?? 0,
      }));
      return { source, commit, skills };
    } finally { await handle.dispose(); }
  } finally { await rm(stage, { recursive: true, force: true }); }
}
