import type { DesktopApi } from '../../shared/api.js';

type Data<T> = Extract<Awaited<T>, { ok: true }> extends { data: infer D } ? D : never;
export type Inventory = Data<ReturnType<DesktopApi['listSkills']>>;
export type InventoryItem = Inventory['items'][number];
export type SkillInspection = Data<ReturnType<DesktopApi['inspectSkill']>>;
export type SkillFile = Data<ReturnType<DesktopApi['readSkillFile']>>;
export type ProjectSummary = Data<ReturnType<DesktopApi['projectSummary']>>;
export const statuses = ['tracked', 'modified', 'untracked', 'missing', 'external-link', 'invalid', 'stale', 'disabled'] as const;
export type Status = InventoryItem['status'];

export interface SkillGroup {
  name: string;
  items: InventoryItem[];
  agents: string[];
  statuses: Status[];
  description?: string;
  legacy: boolean;
  shared: boolean;
  conflict: boolean;
}

export function groupSkills(items: readonly InventoryItem[]): SkillGroup[] {
  const byName = new Map<string, InventoryItem[]>();
  for (const item of items) {
    const group = byName.get(item.name) ?? [];
    group.push(item);
    byName.set(item.name, group);
  }
  return Array.from(byName, ([name, entries]) => ({
    name, items: entries,
    agents: [...new Set(entries.flatMap(item => [item.agent, ...item.visibleTo]))].sort(),
    statuses: [...new Set(entries.map(item => item.status))],
    description: entries.find(item => item.description)?.description,
    legacy: entries.some(item => item.legacy),
    shared: entries.some(item => item.visibleTo.length > 1),
    conflict: entries.some(item => item.sameNameConflict) || new Set(entries.flatMap(item => item.digest ? [item.digest] : [])).size > 1,
  })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

export interface LibraryFilters { query: string; status: Status | ''; agent: string }

export function filterSkills(groups: readonly SkillGroup[], { query, status, agent }: LibraryFilters): SkillGroup[] {
  const search = query.trim().toLocaleLowerCase();
  return groups.filter(group => {
    const matchesSearch = !search || group.name.toLocaleLowerCase().includes(search) ||
      group.items.some(item => [item.description, item.path, item.agent, ...item.visibleTo].some(value => value?.toLocaleLowerCase().includes(search)));
    return matchesSearch && group.items.some(item =>
      (!status || item.status === status) && (!agent || item.agent === agent || item.visibleTo.includes(agent)));
  });
}

export function findingState(item: Pick<InventoryItem, 'scanComplete' | 'findings'>): 'pass' | 'fail' | 'unknown' {
  if (item.findings?.length) return 'fail';
  return item.scanComplete === true && item.findings ? 'pass' : 'unknown';
}
