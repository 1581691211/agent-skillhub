import { type Context } from './context.js';
import { conflict, SkillHubError } from './errors.js';
import { agentSchema, type AgentId, type Lock, type LockedSkill, type Manifest } from './model.js';
import { pendingTransaction, withWriteLock } from './transaction.js';

export function uniqueAgents(agents: AgentId[]): AgentId[] {
  const ids = [...new Set(agents.map((agent) => agentSchema.parse(agent)))];
  if (!ids.length) throw new SkillHubError('At least one Agent is required');
  return ids.sort();
}

export async function execute<T>(context: Context, dryRun: boolean | undefined, action: () => Promise<T>): Promise<T> {
  if (dryRun) {
    if (await pendingTransaction(context)) conflict('Run skillhub recover before planning another operation');
    return action();
  }
  return withWriteLock(context, action);
}

export function setLocked(manifest: Manifest, lock: Lock, skill: LockedSkill): void {
  const manifestEntry = { name: skill.name, source: skill.source, agents: skill.agents, ...(skill.enabled === false && { enabled: false }) };
  const lockEntry = skill.enabled === false ? { ...skill, enabled: false } : (({ enabled: _ignored, ...rest }) => rest)(skill);
  manifest.skills = [...manifest.skills.filter((entry) => entry.name !== skill.name), manifestEntry].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  lock.skills = [...lock.skills.filter((entry) => entry.name !== skill.name), lockEntry].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}
