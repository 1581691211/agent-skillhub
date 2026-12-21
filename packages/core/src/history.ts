import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { type Context } from './context.js';
import { conflict, SkillHubError } from './errors.js';
import { validateName } from './files.js';
import { readProject } from './metadata.js';
import { type LockedSkill, type Review, type State, type VersionRecord } from './model.js';

export function sameVersion(a: LockedSkill, b: LockedSkill): boolean {
  return a.name === b.name && a.digest === b.digest && a.commit === b.commit && a.path === b.path && isDeepStrictEqual(a.source, b.source);
}

export function recordVersion(state: State, skill: LockedSkill, operation: VersionRecord['operation'], review?: Review): void {
  const latest = [...state.history].reverse().find((record) => record.skill.name === skill.name);
  const alwaysRecord = ['remove', 'adopt', 'sync', 'resolve', 'disable', 'enable'].includes(operation);
  if (!alwaysRecord && !review && latest && latest.operation !== 'remove' && sameVersion(latest.skill, skill)) return;
  state.history.push({ id: randomUUID(), time: new Date().toISOString(), operation, skill: structuredClone(skill), ...(review && { review }) });
}

export function historicalVersion(state: State, current: LockedSkill, selector?: string): VersionRecord {
  const records = state.history.filter((record) => record.skill.name === current.name && record.operation !== 'remove').reverse();
  if (!selector) {
    const previous = records.find((record) => !sameVersion(record.skill, current));
    if (!previous) throw new SkillHubError(`No previous version of ${current.name} is recorded`);
    return previous;
  }
  const matches = records.filter((record) => [record.id, record.skill.digest, record.skill.commit].includes(selector));
  const match = matches[0];
  if (!match) throw new SkillHubError(`Historical version was not found: ${selector}`);
  if (matches.some((record) => !sameVersion(record.skill, match.skill))) conflict('Version selector is ambiguous; use the history entry ID');
  return match;
}

export async function versions(context: Context, name?: string) {
  if (name) validateName(name);
  const project = await readProject(context);
  const names = [...new Set([...project.lock.skills.map((skill) => skill.name), ...project.state.history.map((record) => record.skill.name)])].sort();
  if (name && !names.includes(name)) throw new SkillHubError(`No history for ${name}`);
  return {
    scope: context.scope,
    skills: names.filter((item) => !name || item === name).map((item) => {
      const current = project.lock.skills.find((skill) => skill.name === item) ?? null;
      return { name: item, current, history: project.state.history.filter((record) => record.skill.name === item).reverse().map((record) => ({ ...record, current: !!current && sameVersion(record.skill, current) && record.operation !== 'remove' })) };
    }),
  };
}
