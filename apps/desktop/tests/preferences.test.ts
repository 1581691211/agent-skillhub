import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defaultPreferences, PreferencesStore } from '../src/backend/preferences.js';

describe('Desktop preferences', () => {
  let root: string;
  let dataHome: string;
  let project: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skillhub-desktop-preferences-'));
    dataHome = join(root, 'data');
    project = join(root, 'project');
    await mkdir(project);
    vi.stubEnv('SKILLHUB_HOME', dataHome);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  test('uses defaults without creating files and atomically persists validated settings outside the project', async () => {
    const store = new PreferencesStore();
    expect(await store.load()).toEqual(defaultPreferences());
    expect(await readdir(root)).toEqual(['project']);

    const preferences = {
      ...defaultPreferences(), projects: [project], activeProjectPath: project,
      theme: 'dark' as const, language: 'en' as const,
    };
    await store.save(preferences);
    expect(await new PreferencesStore().load()).toEqual(preferences);
    expect(JSON.parse(await readFile(join(dataHome, 'desktop.json'), 'utf8'))).toEqual(preferences);
    expect(await readdir(project)).toEqual([]);
    expect(await readdir(dataHome)).toEqual(['desktop.json']);

    await store.save({ ...preferences, scope: 'user', theme: 'light' });
    expect((await store.load()).theme).toBe('light');
    expect(await readdir(dataHome)).toEqual(['desktop.json']);
  });

  test('rejects invalid data without overwriting existing settings', async () => {
    const store = new PreferencesStore();
    await store.save(defaultPreferences());
    await expect(store.save({ ...defaultPreferences(), activeProjectPath: project })).rejects.toThrow();
    expect(await store.load()).toEqual(defaultPreferences());

    await writeFile(store.file, '{"theme":"invalid"}');
    await expect(new PreferencesStore().load()).rejects.toThrow();
    expect(await readFile(store.file, 'utf8')).toBe('{"theme":"invalid"}');
  });
});
