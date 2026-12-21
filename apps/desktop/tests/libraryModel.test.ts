import { describe, expect, it } from 'vitest';
import { filterSkills, findingState, groupSkills, type InventoryItem } from '../src/renderer/views/libraryModel.js';

function item(overrides: Partial<InventoryItem> = {}): InventoryItem {
  return {
    name: 'alpha', scope: 'project', agent: 'codex', path: 'C:/workspace/.agents/skills/alpha',
    visibleTo: ['codex', 'gemini-cli'], legacy: false, status: 'tracked', digest: 'sha256:a',
    description: 'Build tooling', ...overrides,
  };
}

describe('Library grouping and filters', () => {
  const entries = [
    item(),
    item({ agent: 'claude-code', path: 'C:/workspace/.claude/skills/alpha', visibleTo: ['claude-code'], legacy: true,
      status: 'modified', digest: 'sha256:b' }),
    item({ name: 'beta', agent: 'claude-code', visibleTo: ['claude-code'], status: 'missing', digest: undefined, description: 'Review docs' }),
  ];

  it('groups by name and retains physical locations, visible agents, statuses, legacy and conflicting content', () => {
    const groups = groupSkills(entries);
    expect(groups.map(group => group.name)).toEqual(['alpha', 'beta']);
    expect(groups[0]).toMatchObject({
      items: entries.slice(0, 2), agents: ['claude-code', 'codex', 'gemini-cli'],
      statuses: ['tracked', 'modified'], legacy: true, shared: true, conflict: true,
    });
    expect(groups[1]).toMatchObject({ legacy: false, shared: false, conflict: false });
    expect(groupSkills([item({ sameNameConflict: true })])[0]?.conflict).toBe(true);
    expect(groupSkills([item(), item({ agent: 'claude-code' })])[0]?.conflict).toBe(false);
    expect(groupSkills([])).toEqual([]);
  });

  it('matches case-insensitive names, descriptions, paths and shared visibility', () => {
    const groups = groupSkills(entries);
    expect(filterSkills(groups, { query: '  BUILD ', status: '', agent: '' }).map(group => group.name)).toEqual(['alpha']);
    expect(filterSkills(groups, { query: '.claude', status: '', agent: '' }).map(group => group.name)).toEqual(['alpha']);
    expect(filterSkills(groups, { query: '', status: '', agent: 'gemini-cli' }).map(group => group.name)).toEqual(['alpha']);
    expect(filterSkills(groups, { query: 'BETA', status: 'missing', agent: 'claude-code' }).map(group => group.name)).toEqual(['beta']);
    expect(filterSkills(groups, { query: '', status: 'modified', agent: 'gemini-cli' })).toEqual([]);
    expect(filterSkills(groups, { query: '', status: 'modified', agent: 'claude-code' }).map(group => group.name)).toEqual(['alpha']);
  });

  it('only reports Pass with a complete scan and explicit empty findings', () => {
    expect(findingState({ scanComplete: false, findings: [] })).toBe('unknown');
    expect(findingState({ findings: [] })).toBe('unknown');
    expect(findingState({ scanComplete: true })).toBe('unknown');
    expect(findingState({ scanComplete: true, findings: [] })).toBe('pass');
    expect(findingState({ scanComplete: false, findings: [
      { engine: 'builtin', rule: 'example', severity: 'high', file: 'SKILL.md', line: 1, message: 'Review' },
    ] })).toBe('fail');
  });
});
