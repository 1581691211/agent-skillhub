import { homedir } from 'node:os';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { detectAgents, getSupportedAgents } from 'skills';
import { assertSafeDirectory, statOrNone } from './files.js';
import { agentIds, physicalAgents, type AgentId, type MetadataKey, type Scope } from './model.js';

export interface Context {
  cwd: string;
  scope: Scope;
  root: string;
  dataHome: string;
  configDir: string;
  stateDir: string;
  metadataRoot: string;
  metadataPaths: Record<MetadataKey, string>;
  targetRoot(agent: AgentId): string;
}

const definitions = getSupportedAgents();
function relativeAgentPath(agent: AgentId, scope: Scope): string {
  const definition = definitions.find((item) => item.id === agent);
  if (!definition) throw new Error(`SDK Agent registration is missing: ${agent}`);
  if (scope === 'user' && (agent === 'antigravity' || agent === 'cursor')) {
    if (definition.globalSkillsDir) {
      const rel = relative(homedir(), definition.globalSkillsDir);
      if (rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) return rel;
    }
    return agent === 'cursor' ? join('.cursor', 'skills') : join('.gemini', 'config', 'skills');
  }
  if (!definition.projectSkillsDir) throw new Error(`SDK Agent registration is missing: ${agent}`);
  return definition.projectSkillsDir;
}

export async function createContext(cwd: string, scope: Scope): Promise<Context> {
  const directory = await realpath(resolve(cwd));
  const userHome = await realpath(resolve(process.env.SKILLHUB_USER_HOME || homedir()));
  const dataHome = resolve(process.env.SKILLHUB_HOME || join(userHome, '.skillhub'));
  const root = scope === 'project' ? directory : userHome;
  const stateDir = scope === 'project' ? join(root, '.skillhub') : join(dataHome, 'user');
  const configDir = scope === 'project' ? root : stateDir;
  const metadataRoot = scope === 'project' ? root : dataHome;
  return {
    cwd: directory, scope, root, dataHome, configDir, stateDir, metadataRoot,
    metadataPaths: { manifest: join(configDir, 'skillhub.json'), lock: join(configDir, 'skillhub.lock.json'), state: join(stateDir, 'state.json') },
    targetRoot: (agent) => join(root, relativeAgentPath(agent, scope)),
  };
}

export async function checkMetadataDirectory(context: Context): Promise<void> {
  await assertSafeDirectory(context.metadataRoot, context.configDir);
  await assertSafeDirectory(context.metadataRoot, context.stateDir);
}

export async function ensureMetadataDirectory(context: Context): Promise<void> {
  await checkMetadataDirectory(context);
  await mkdir(context.stateDir, { recursive: true });
  if (context.scope === 'project') {
    const ignore = join(context.stateDir, '.gitignore');
    if (!await statOrNone(ignore)) {
      try { await writeFile(ignore, '*\n', { flag: 'wx' }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
  }
}

export interface AgentLocation { agent: AgentId; path: string; legacy: boolean; visibleTo: string[] }

export function visibleAgents(agent: AgentId, scope: Scope = 'project'): string[] {
  const current = definitions.find((definition) => definition.id === agent)!;
  return definitions.filter((definition) => definition.id !== 'universal' && (scope === 'project' ? definition.projectSkillsDir === current.projectSkillsDir : definition.globalSkillsDir !== null && definition.globalSkillsDir === current.globalSkillsDir)).map((definition) => definition.id).sort();
}

export function agentLocations(context: Context): AgentLocation[] {
  return [
    ...physicalAgents(agentIds, context.scope).map((agent) => ({ agent, path: context.targetRoot(agent), legacy: false, visibleTo: visibleAgents(agent, context.scope) })),
    { agent: 'codex', path: join(context.root, '.codex', 'skills'), legacy: true, visibleTo: ['codex'] },
    { agent: 'gemini-cli', path: join(context.root, '.gemini', 'skills'), legacy: true, visibleTo: ['gemini-cli'] },
    ...(context.scope === 'project' ? [{ agent: 'cursor' as const, path: join(context.root, '.cursor', 'skills'), legacy: true, visibleTo: ['cursor'] }] : []),
  ];
}

export async function detectedLocations(context: Context) {
  const detected = process.env.SKILLHUB_USER_HOME ? [] : (await detectAgents({ cwd: context.cwd, config: { telemetry: false } })).agents.map((agent) => agent.id);
  return Promise.all(agentLocations(context).map(async (location) => {
    const directoryPresent = !!(await statOrNone(location.path))?.isDirectory();
    return { ...location, directoryPresent, detected: directoryPresent || detected.includes(location.agent) };
  }));
}
