import { join } from 'node:path';
import { type Context, visibleAgents } from './context.js';
import { conflict } from './errors.js';
import { physicalAgent, physicalAgents, type AgentId, type LockedSkill, type State } from './model.js';
import { targetDigest, type Step } from './transaction.js';

export interface Change {
  action: 'install' | 'replace' | 'remove' | 'unchanged' | 'adopt';
  name: string;
  agent: AgentId;
  requestedAgents: AgentId[];
  path: string;
  visibleTo: string[];
  oldDigest: string | null;
  newDigest: string | null;
}

export async function planDeployment(context: Context, desired: LockedSkill[], state: State, names?: Set<string>, adopt = false) {
  const selected = (name: string) => !names || names.has(name);
  const deployments = state.deployments.filter((entry) => !selected(entry.name));
  const changes: Change[] = [];
  const steps: Step[] = [];

  function record(agent: AgentId, name: string, action: Change['action'], oldDigest: string | null, newDigest: string | null, requestedAgents: AgentId[] = [agent]) {
    changes.push({ agent, requestedAgents, name, action, path: join(context.targetRoot(agent), name), visibleTo: visibleAgents(agent, context.scope), oldDigest, newDigest });
    if (oldDigest !== newDigest) steps.push({ agent, name, oldDigest, newDigest });
  }

  for (const skill of desired.filter((entry) => selected(entry.name) && entry.enabled !== false)) {
    for (const agent of physicalAgents(skill.agents, context.scope)) {
      const requestedAgents = skill.agents.filter((item) => physicalAgent(item, context.scope) === agent);
      const prior = state.deployments.find((entry) => entry.name === skill.name && entry.agent === agent);
      const actual = await targetDigest(context, agent, skill.name);
      if (actual === null) record(agent, skill.name, 'install', null, skill.digest, requestedAgents);
      else if (!prior) {
        if (!adopt || actual !== skill.digest) conflict(`Unmanaged Skill at ${join(context.targetRoot(agent), skill.name)}. Use --adopt only for identical content.`);
        record(agent, skill.name, 'adopt', actual, actual, requestedAgents);
      } else if (actual !== prior.digest) {
        conflict(`Locally modified Skill: ${join(context.targetRoot(agent), skill.name)}. Preserve or restore your changes before retrying.`);
      } else {
        record(agent, skill.name, actual === skill.digest ? 'unchanged' : 'replace', actual, skill.digest, requestedAgents);
      }
      deployments.push({ name: skill.name, agent, digest: skill.digest });
    }
  }
  for (const prior of state.deployments.filter((entry) => selected(entry.name))) {
    if (deployments.some((entry) => entry.name === prior.name && entry.agent === prior.agent)) continue;
    const actual = await targetDigest(context, prior.agent, prior.name);
    if (actual !== null && actual !== prior.digest) conflict(`Locally modified Skill: ${join(context.targetRoot(prior.agent), prior.name)}`);
    record(prior.agent, prior.name, actual === null ? 'unchanged' : 'remove', actual, null);
  }
  deployments.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.agent.localeCompare(b.agent, 'en'));
  return { changes, steps, state: { ...state, deployments } };
}
