import { z } from 'zod';
import { DIGEST_PATTERN, validName } from './files.js';

export const agentIds = ['codex', 'claude-code', 'gemini-cli', 'antigravity', 'cursor'] as const;
export const agentSchema = z.enum(agentIds);
export type AgentId = z.infer<typeof agentSchema>;
export const defaultAgents: AgentId[] = ['codex', 'claude-code'];
/** Codex, Gemini, Antigravity, and Cursor share .agents/skills in project scope; Antigravity (~/.gemini/config/skills) and Cursor (~/.cursor/skills) use dedicated directories in user scope. */
export function physicalAgent(agent: AgentId, scope: Scope = 'project'): AgentId {
  if (agent === 'gemini-cli') return 'codex';
  if ((agent === 'antigravity' || agent === 'cursor') && scope === 'project') return 'codex';
  return agent;
}
export function physicalAgents(agents: readonly AgentId[], scope: Scope = 'project'): AgentId[] {
  return [...new Set(agents.map((agent) => physicalAgent(agent, scope)))];
}
export const scopeSchema = z.enum(['project', 'user']);
export type Scope = z.infer<typeof scopeSchema>;
export const severityThresholdSchema = z.enum(['none', 'info', 'low', 'medium', 'high', 'critical']);
export type RiskThreshold = z.infer<typeof severityThresholdSchema>;
export const policySchema = z.object({
  maxSeverity: severityThresholdSchema.optional(),
  allowedSources: z.array(z.enum(['github', 'local'])).min(1).optional(),
  allowedRepos: z.array(z.string().min(1).max(200).refine(
    (value) => /^[a-zA-Z0-9_.-]+\/(?:\*|[a-zA-Z0-9_.-]+)$/.test(value),
    'Expected owner/repo or owner/*',
  )).optional(),
  requireCompleteAudit: z.boolean().optional(),
  requireReview: z.boolean().optional(),
}).strict();
export type Policy = z.infer<typeof policySchema>;
export const nameSchema = z.string().refine(validName, 'Invalid Skill name');
export const digestSchema = z.string().regex(DIGEST_PATTERN);
const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const refSchema = z.string().min(1).max(250).refine((ref) =>
  !/[\x00-\x20\x7f~^:?*\[\\]/.test(ref) && !ref.startsWith('-') && !ref.includes('..') && !ref.includes('@{') &&
  ref !== '@' && !ref.endsWith('.') && ref.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock')), 'Invalid Git ref');
export const repoSchema = z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/).refine((repo) => repo.split('/').every((part) => part !== '.' && part !== '..'));

const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('github'), repo: repoSchema, ref: refSchema.optional() }).strict(),
  z.object({ kind: z.literal('local'), path: z.string().min(1).refine((path) => !path.includes('\0')), portable: z.boolean() }).strict(),
]);
export type Source = z.infer<typeof sourceSchema>;
const agentsSchema = z.array(agentSchema).min(1).refine((agents) => new Set(agents).size === agents.length, 'Duplicate target agent');
const dependencySchema = z.object({ name: nameSchema, source: sourceSchema, agents: agentsSchema, enabled: z.boolean().optional() }).strict();
export type Dependency = z.infer<typeof dependencySchema>;
export const lockedSkillSchema = dependencySchema.extend({
  commit: commitSchema.optional(),
  path: z.string().min(1),
  digest: digestSchema,
  description: z.string(),
  mode: z.literal('copy'),
}).refine((skill) => skill.source.kind === 'github' ? !!skill.commit : skill.commit === undefined, 'GitHub locks require a commit');
export type LockedSkill = z.infer<typeof lockedSkillSchema>;

const uniqueNames = <T extends { name: string }>(items: T[]) => new Set(items.map((item) => item.name)).size === items.length;
export const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  agents: agentsSchema,
  skills: z.array(dependencySchema).refine(uniqueNames, 'Duplicate Skill name'),
  policy: policySchema.optional(),
  presets: z.record(nameSchema, z.array(nameSchema)).optional(),
}).strict();
export type Manifest = z.infer<typeof manifestSchema>;

export const lockSchema = z.object({
  schemaVersion: z.literal(1),
  digestAlgorithm: z.literal('sha256-tree-v1'),
  skills: z.array(lockedSkillSchema).refine(uniqueNames, 'Duplicate locked Skill name'),
}).strict();
export type Lock = z.infer<typeof lockSchema>;

export const deploymentSchema = z.object({ name: nameSchema, agent: agentSchema, digest: digestSchema }).strict();
export type Deployment = z.infer<typeof deploymentSchema>;
const reviewSchema = z.object({
  token: digestSchema,
  scanner: z.string().min(1),
  threshold: severityThresholdSchema,
}).strict();
export type Review = z.infer<typeof reviewSchema>;
export const versionSchema = z.object({
  id: z.uuid(), time: z.iso.datetime(),
  operation: z.enum(['baseline', 'install', 'update', 'rollback', 'restore', 'remove', 'import', 'adopt', 'sync', 'resolve', 'disable', 'enable']),
  skill: lockedSkillSchema, review: reviewSchema.optional(),
}).strict();
export type VersionRecord = z.infer<typeof versionSchema>;
export const stateSchema = z.object({
  schemaVersion: z.literal(1),
  deployments: z.array(deploymentSchema).refine((items) => items.every((item) => item.agent === physicalAgent(item.agent, 'project') || item.agent === physicalAgent(item.agent, 'user')) && new Set(items.map((item) => `${item.agent}/${item.name}`)).size === items.length, 'Duplicate or non-canonical deployed target'),
  history: z.array(versionSchema).refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate history ID').default([]),
}).strict();
export type State = z.infer<typeof stateSchema>;

export const metadataKeys = ['manifest', 'lock', 'state'] as const;
export type MetadataKey = typeof metadataKeys[number];
export type MetadataSnapshot = Record<MetadataKey, string | null>;
export function emptyManifest(agents: AgentId[] = [...defaultAgents]): Manifest { return { schemaVersion: 1, agents, skills: [] }; }
export function emptyLock(): Lock { return { schemaVersion: 1, digestAlgorithm: 'sha256-tree-v1', skills: [] }; }
export function emptyState(): State { return { schemaVersion: 1, deployments: [], history: [] }; }
