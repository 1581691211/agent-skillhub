import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

export const absolutePath = z.string().min(1).max(32768).refine(
  (value) => !value.includes('\0') && isAbsolute(value), 'Expected an absolute path',
);
export const scopeSchema = z.enum(['project', 'user']);
export const themeSchema = z.enum(['system', 'light', 'dark']);
export const languageSchema = z.enum(['zh-CN', 'en']);
export const engineSchema = z.enum(['builtin', 'cisco', 'both']);
export const failOnSchema = z.enum(['none', 'info', 'low', 'medium', 'high', 'critical']);

export const settingsSchema = z.strictObject({
  scope: scopeSchema,
  theme: themeSchema,
  language: languageSchema,
  scannerEngine: engineSchema,
  scannerPath: absolutePath.nullable(),
  defaultFailOn: failOnSchema,
});

export const preferencesSchema = settingsSchema.extend({
  projects: z.array(absolutePath),
  activeProjectPath: absolutePath.nullable(),
}).refine(
  ({ projects, activeProjectPath }) =>
    new Set(projects).size === projects.length &&
    (activeProjectPath === null || projects.includes(activeProjectPath)),
  'The active project must be registered and project paths must be unique',
);

export type Preferences = z.infer<typeof preferencesSchema>;

export function defaultPreferences(): Preferences {
  return {
    projects: [], activeProjectPath: null, scope: 'project',
    theme: 'system', language: 'zh-CN', scannerEngine: 'builtin',
    scannerPath: null, defaultFailOn: 'high',
  };
}

export function desktopDataHome(): string {
  return resolve(process.env.SKILLHUB_HOME || join(process.env.SKILLHUB_USER_HOME || homedir(), '.skillhub'));
}

export class PreferencesStore {
  readonly file: string;

  constructor(readonly dataHome = desktopDataHome()) {
    this.file = join(dataHome, 'desktop.json');
  }

  private async assertSafeFile() {
    const info = await lstat(this.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024)) {
      throw new Error('Invalid desktop preferences file');
    }
    return info;
  }

  async load(): Promise<Preferences> {
    if (!await this.assertSafeFile()) return defaultPreferences();
    return preferencesSchema.parse(JSON.parse(await readFile(this.file, 'utf8')));
  }

  async save(value: Preferences): Promise<Preferences> {
    const validated = preferencesSchema.parse(value);
    await mkdir(this.dataHome, { recursive: true });
    await this.assertSafeFile();
    const temporary = join(this.dataHome, `.desktop-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(validated, null, 2) + '\n', {
        flag: 'wx', mode: 0o600, flush: true,
      });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
    return validated;
  }
}
