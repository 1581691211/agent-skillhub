import { agentIds, driftStrategies, policySchema } from '@skillhub/core';
import { z } from 'zod';
import { absolutePath, engineSchema, failOnSchema, settingsSchema } from './preferences.js';

const text = z.string().min(1).max(32768).refine((value) => !value.includes('\0'));
const name = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/).refine((value) => !value.includes('--'));
const agent = z.enum(agentIds);
const agents = z.array(agent).min(1).max(agentIds.length);
const scan = { engine: engineSchema.optional(), failOn: failOnSchema.optional() };
const mutation = { ...scan, dryRun: z.boolean().optional(), adopt: z.boolean().optional() };
const upgrade = {
  ...mutation, offline: z.boolean().optional(), patch: z.boolean().optional(),
  approve: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(), requireReview: z.boolean().optional(),
};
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
    name, filePath: text.refine((value) => !value.startsWith('/') && !value.includes('\\') &&
      !/(?:^|\/)[a-z]:/i.test(value) && !value.split('/').includes('..'), 'Expected a relative Skill file path'),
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
  update: z.strictObject({ ...upgrade, name: name.optional(), all: z.boolean().optional(), ref: text.max(250).optional() })
    .refine(({ name, all, ref }) => Boolean(name) !== Boolean(all) && (!ref || Boolean(name)), 'Choose one Skill or all Skills'),
  rollback: z.strictObject({ ...upgrade, name, to: text.max(250).optional() }),
  audit: z.strictObject({ ...scan, name: name.optional() }),
  exportAuditReport: z.strictObject({ ...scan, name: name.optional(), path: absolutePath, format: z.enum(['json', 'sarif']) }),
  checkCiscoScanner: noInput,
} as const;
