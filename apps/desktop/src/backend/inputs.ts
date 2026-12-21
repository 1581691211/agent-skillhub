import { agentIds, discoverCategories, driftStrategies, policySchema } from '@skillhub/core';
import { z } from 'zod';
import { absolutePath, engineSchema, failOnSchema, settingsSchema } from './preferences.js';

const text = z.string().min(1).max(32768).refine((value) => !value.includes('\0'));
const relativeFilePath = text.refine((value) => !value.startsWith('/') && !value.includes('\\') &&
  !/(?:^|\/)[a-z]:/i.test(value) && !value.split('/').includes('..'), 'Expected a relative Skill file path');
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const name = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/).refine((value) => !value.includes('--'));
const agent = z.enum(agentIds);
const agents = z.array(agent).min(1).max(agentIds.length);
const scan = { engine: engineSchema.optional(), failOn: failOnSchema.optional() };
const mutation = { ...scan, dryRun: z.boolean().optional(), adopt: z.boolean().optional() };
const upgrade = {
  ...mutation, offline: z.boolean().optional(), patch: z.boolean().optional(),
  approve: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(), requireReview: z.boolean().optional(),
  stage: z.boolean().optional(),
};
const pinnedSnapshot = z.strictObject({
  digest,
  commit: commit.optional(),
  path: text.max(1024),
});
const noInput = z.strictObject({});

export const inputs = {
  getState: noInput,
  updatePreferences: settingsSchema.partial(),
  addProject: z.strictObject({ path: absolutePath }),
  removeProject: z.strictObject({ path: absolutePath }),
  switchProject: z.strictObject({ path: absolutePath }),
  listSkills: z.strictObject({ details: z.boolean().optional() }),
  inspectSkill: z.strictObject({ name }),
  readSkillFile: z.strictObject({
    name, filePath: relativeFilePath,
    agent: agent.optional(), legacy: z.boolean().optional(),
    maxBytes: z.number().int().min(1024).max(1024 * 1024).optional(),
  }),
  projectSummary: noInput,
  initialize: z.strictObject({ agents: agents.optional(), dryRun: z.boolean().optional() }),
  addSkill: z.strictObject({ ...mutation, source: text, skill: name.optional(), ref: text.max(250).optional(),
    agents: agents.optional(), offline: z.boolean().optional() }),
  restore: z.strictObject({ ...mutation, offline: z.boolean().optional() }),
  removeSkill: z.strictObject({ name, dryRun: z.boolean().optional() }),
  removeUntrackedSkill: z.strictObject({ name, agent: agent.optional(), legacy: z.boolean().optional(), dryRun: z.boolean().optional(), backup: z.boolean().optional() }),
  verify: z.strictObject({ ...scan, frozen: z.boolean().optional() }),
  recover: noInput,
  importVercelLock: z.strictObject({ ...mutation, file: absolutePath.optional(), agents: agents.optional() }),
  adoptSkill: z.strictObject({ ...scan, name, agent: agent.optional(), legacy: z.boolean().optional(), agents: agents.optional(), dryRun: z.boolean().optional() }),
  scanAdoptCandidates: noInput,
  adoptBatch: z.strictObject({
    ...scan,
    selections: z.array(z.strictObject({
      name,
      fromAgent: agent,
      legacy: z.boolean().optional(),
      expectedDigest: digest.optional(),
      agents: agents.optional(),
    })).min(1).max(200),
    approve: digest.optional(),
    dryRun: z.boolean().optional(),
  }),
  setSkillAgents: z.strictObject({ ...mutation, name, agents, offline: z.boolean().optional() }),
  inspectDrift: z.strictObject({ ...scan, name, agent: agent.optional(), patch: z.boolean().optional(), offline: z.boolean().optional() }),
  resolveDrift: z.strictObject({ ...scan, name, strategy: z.enum(driftStrategies), agent: agent.optional(), patch: z.boolean().optional(), offline: z.boolean().optional(), dryRun: z.boolean().optional() }),
  setSkillEnabled: z.strictObject({ ...mutation, name, enabled: z.boolean(), offline: z.boolean().optional() }),
  listPresets: noInput,
  savePreset: z.strictObject({ name, skills: z.array(name), dryRun: z.boolean().optional() }),
  deletePreset: z.strictObject({ name, dryRun: z.boolean().optional() }),
  applyPreset: z.strictObject({ ...mutation, name, offline: z.boolean().optional() }),
  updatePolicy: z.strictObject({ policy: policySchema.nullable(), dryRun: z.boolean().optional() }),
  checkUpdates: z.strictObject({ ...scan, offline: z.boolean().optional() }),
  versions: z.strictObject({ name: name.optional() }),
  update: z.strictObject({
    ...upgrade,
    name: name.optional(),
    all: z.boolean().optional(),
    names: z.array(name).min(1).max(200).optional(),
    pinnedDigests: z.record(name, pinnedSnapshot).optional(),
    ref: text.max(250).optional(),
  }).refine(
    ({ name, all, names, ref }) =>
      (Number(Boolean(name)) + Number(Boolean(all)) + Number(Boolean(names?.length))) === 1 && (!ref || Boolean(name)),
    'Choose one Skill, selected Skills, or all Skills',
  ),
  rollback: z.strictObject({ ...upgrade, name, to: text.max(250).optional() }),
  audit: z.strictObject({ ...scan, name: name.optional() }),
  exportAuditReport: z.strictObject({ ...scan, name: name.optional(), path: absolutePath, format: z.enum(['json', 'sarif']) }),
  checkCiscoScanner: noInput,
  discoverSearch: z.strictObject({
    query: text.max(200),
    limit: z.number().int().min(1).max(50).optional(),
    owner: text.max(100).optional(),
    timeoutMs: z.number().int().min(500).max(60000).optional(),
  }),
  discoverCatalog: z.strictObject({
    category: z.enum(discoverCategories).optional(),
    limit: z.number().int().min(1).max(50).optional(),
    timeoutMs: z.number().int().min(500).max(60000).optional(),
  }),
  discoverDescriptions: z.strictObject({
    items: z.array(z.strictObject({
      source: text.max(250),
      url: z.string().regex(/^https:\/\/skills\.sh\/[a-zA-Z0-9_.\-/]{3,220}$/),
    })).max(25),
    timeoutMs: z.number().int().min(500).max(20000).optional(),
  }),
  exportBundle: z.strictObject({
    ...scan,
    path: absolutePath,
    names: z.array(name).min(1).max(200).optional(),
    includePolicy: z.boolean().optional(),
    includePresets: z.boolean().optional(),
    overwrite: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  }),
  inspectBundle: z.strictObject({
    ...scan,
    file: absolutePath,
    names: z.array(name).min(1).max(200).optional(),
    agents: agents.optional(),
    adopt: z.boolean().optional(),
    applyBundlePolicy: z.boolean().optional(),
  }),
  importBundle: z.strictObject({
    ...scan,
    file: absolutePath,
    names: z.array(name).min(1).max(200).optional(),
    agents: agents.optional(),
    adopt: z.boolean().optional(),
    applyBundlePolicy: z.boolean().optional(),
    approve: digest.optional(),
    dryRun: z.boolean().optional(),
  }),
  discoverInspect: z.strictObject({
    ...scan,
    source: text,
    skill: name.optional(),
    ref: text.max(250).optional(),
    commit: commit.optional(),
    agents: agents.optional(),
    adopt: z.boolean().optional(),
    offline: z.boolean().optional(),
    stage: z.boolean().optional(),
  }),
  discoverInstall: z.strictObject({
    ...scan,
    source: text,
    skill: name,
    ref: text.max(250).optional(),
    commit: commit.optional(),
    path: text.max(1024),
    digest,
    agents: agents.optional(),
    adopt: z.boolean().optional(),
    approve: digest,
    dryRun: z.boolean().optional(),
  }),
  readCandidateFile: z.strictObject({
    digest,
    filePath: relativeFilePath,
    maxBytes: z.number().int().min(1024).max(1024 * 1024).optional(),
  }),
} as const;
