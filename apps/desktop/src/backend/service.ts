import * as core from '@skillhub/core';
import { scanCisco } from '@skillhub/scanner';
import { mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { inputs } from './inputs.js';
import { PreferencesStore, preferencesSchema, type Preferences } from './preferences.js';

export type ServiceError = { code: 'VALIDATION' | 'CONFLICT' | 'CORE' | 'INTERNAL' | 'CANCELLED'; message: string; exitCode?: number };
export type Result<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

export function failure(error: unknown): Result<never> {
  if (error instanceof z.ZodError) return { ok: false, error: { code: 'VALIDATION', message: error.issues.map(
    (issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '),
  ).join('; ') } };
  if (error instanceof core.SkillHubError) return { ok: false, error: {
    code: error.exitCode === 3 ? 'CONFLICT' : 'CORE', message: error.message, exitCode: error.exitCode,
  } };
  return { ok: false, error: { code: 'INTERNAL', message: core.errorMessage(error) } };
}

type Context = Awaited<ReturnType<typeof core.createContext>>;
type ScanInput = { engine?: Preferences['scannerEngine']; failOn?: Preferences['defaultFailOn'] };

function scanOptions(prefs: Preferences, input: ScanInput): core.ScanOptions {
  return {
    engine: input.engine ?? prefs.scannerEngine,
    failOn: input.failOn ?? prefs.defaultFailOn,
    scannerPath: prefs.scannerPath ?? undefined,
  };
}

export class DesktopService {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store = new PreferencesStore(),
    private readonly discoverSearcher?: core.DiscoverSearcher,
  ) {}

  // Serialize operations so a project switch cannot change the context of an in-flight command.
  private run<S extends z.ZodType, T>(
    schema: S, input: unknown, action: (value: z.output<S>, prefs: Preferences) => Promise<T> | T,
  ): Promise<Result<T>> {
    const result = this.pending.then(async (): Promise<Result<T>> => {
      try {
        const value = schema.parse(input);
        return { ok: true, data: await action(value, await this.store.load()) };
      } catch (error) {
        return failure(error);
      }
    });
    this.pending = result;
    return result;
  }

  private async context(prefs: Preferences): Promise<Context> {
    if (prefs.scope === 'project' && !prefs.activeProjectPath) throw new core.SkillHubError('Select a project first');
    const cwd = prefs.scope === 'project' ? prefs.activeProjectPath! : resolve(process.env.SKILLHUB_USER_HOME || homedir());
    const context = await core.createContext(cwd, prefs.scope);
    if (context.dataHome !== resolve(this.store.dataHome)) throw new core.SkillHubError('Desktop preferences and Core data home differ');
    return context;
  }

  private operation<S extends z.ZodType, T>(
    schema: S, input: unknown, action: (context: Context, value: z.output<S>, prefs: Preferences) => Promise<T>,
  ) {
    return this.run(schema, input, async (value, prefs) => action(await this.context(prefs), value, prefs));
  }

  getState(input: unknown = {}) {
    return this.run(inputs.getState, input, (_, prefs) => prefs);
  }

  updatePreferences(input: unknown) {
    return this.run(inputs.updatePreferences, input, (value, prefs) => this.store.save(preferencesSchema.parse({ ...prefs, ...value })));
  }

  addProject(input: unknown) {
    return this.run(inputs.addProject, input, async ({ path }, prefs) => {
      const directory = await realpath(path);
      if (!(await stat(directory)).isDirectory()) throw new core.SkillHubError('Project must be a directory');
      const projects = prefs.projects.includes(directory) ? prefs.projects : [...prefs.projects, directory];
      return this.store.save({ ...prefs, projects, activeProjectPath: directory, scope: 'project' });
    });
  }

  removeProject(input: unknown) {
    return this.run(inputs.removeProject, input, async ({ path }, prefs) => {
      if (!prefs.projects.includes(path)) throw new core.SkillHubError('Project is not registered');
      const projects = prefs.projects.filter((project) => project !== path);
      return this.store.save({ ...prefs, projects, activeProjectPath: prefs.activeProjectPath === path
        ? projects[0] ?? null : prefs.activeProjectPath });
    });
  }

  switchProject(input: unknown) {
    return this.run(inputs.switchProject, input, async ({ path }, prefs) => {
      if (!prefs.projects.includes(path)) throw new core.SkillHubError('Project is not registered');
      if (!(await stat(path)).isDirectory()) throw new core.SkillHubError('Project must be a directory');
      return this.store.save({ ...prefs, activeProjectPath: path, scope: 'project' });
    });
  }

  listSkills(input: unknown = {}): Promise<Result<Awaited<ReturnType<typeof core.scanScope>>>> {
    return this.operation(inputs.listSkills, input, (context, value) => core.scanScope(context, value.details));
  }

  inspectSkill(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.inspect>>>> {
    return this.operation(inputs.inspectSkill, input, (context, { name }) => core.inspect(context, name));
  }

  readSkillFile(input: unknown) {
    return this.operation(inputs.readSkillFile, input, (context, { name, filePath, ...options }) =>
      core.readSkillFile(context, name, filePath, options));
  }

  projectSummary(input: unknown = {}) {
    return this.operation(inputs.projectSummary, input, (context) => core.projectSummary(context));
  }

  initialize(input: unknown = {}) {
    return this.operation(inputs.initialize, input, (context, value) => core.initialize(context, value.agents, value.dryRun));
  }

  addSkill(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.addSkill>>>> {
    return this.operation(inputs.addSkill, input, (context, { source, ...options }, prefs) =>
      core.addSkill(context, source, { ...options, ...scanOptions(prefs, options) }));
  }

  restore(input: unknown = {}): Promise<Result<Awaited<ReturnType<typeof core.restore>>>> {
    return this.operation(inputs.restore, input, (context, options, prefs) =>
      core.restore(context, { ...options, ...scanOptions(prefs, options) }));
  }

  removeSkill(input: unknown) {
    return this.operation(inputs.removeSkill, input, (context, value) => core.removeSkill(context, value.name, value.dryRun));
  }

  removeUntrackedSkill(input: unknown) {
    return this.operation(inputs.removeUntrackedSkill, input, (context, { name, ...options }) =>
      core.removeUntrackedSkill(context, name, options));
  }

  verify(input: unknown = {}) {
    return this.operation(inputs.verify, input, (context, value, prefs) =>
      core.verify(context, { ...scanOptions(prefs, value), frozen: value.frozen }));
  }

  recover(input: unknown = {}) {
    return this.operation(inputs.recover, input, (context) => core.recover(context));
  }

  importVercelLock(input: unknown = {}): Promise<Result<Awaited<ReturnType<typeof core.importVercelLock>>>> {
    return this.operation(inputs.importVercelLock, input, (context, { file, ...options }, prefs) =>
      core.importVercelLock(context, file, { ...options, ...scanOptions(prefs, options) }));
  }

  adoptSkill(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.adoptSkill>>>> {
    return this.operation(inputs.adoptSkill, input, (context, { name, ...options }, prefs) =>
      core.adoptSkill(context, name, { ...options, ...scanOptions(prefs, options) }));
  }

  scanAdoptCandidates(input: unknown = {}): Promise<Result<core.ScanAdoptCandidatesResult>> {
    return this.operation(inputs.scanAdoptCandidates, input, (context) => core.scanAdoptCandidates(context));
  }

  adoptBatch(input: unknown): Promise<Result<core.BatchAdoptResult>> {
    return this.operation(inputs.adoptBatch, input, (context, { selections, ...options }, prefs) =>
      core.adoptBatch(context, selections, { ...options, ...scanOptions(prefs, options) }));
  }

  setSkillAgents(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.setSkillAgents>>>> {
    return this.operation(inputs.setSkillAgents, input, (context, { name, agents: targetAgents, ...options }, prefs) =>
      core.setSkillAgents(context, name, targetAgents, { ...options, ...scanOptions(prefs, options) }));
  }

  inspectDrift(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.inspectDrift>>>> {
    return this.operation(inputs.inspectDrift, input, (context, { name, ...options }, prefs) =>
      core.inspectDrift(context, name, { ...options, ...scanOptions(prefs, options) }));
  }

  resolveDrift(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.resolveDrift>>>> {
    return this.operation(inputs.resolveDrift, input, (context, { name, strategy, ...options }, prefs) =>
      core.resolveDrift(context, name, strategy, { ...options, ...scanOptions(prefs, options) }));
  }

  setSkillEnabled(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.setSkillEnabled>>>> {
    return this.operation(inputs.setSkillEnabled, input, (context, { name, enabled, ...options }, prefs) =>
      core.setSkillEnabled(context, name, enabled, { ...options, ...scanOptions(prefs, options) }));
  }

  listPresets(input: unknown = {}) {
    return this.operation(inputs.listPresets, input, (context) => core.listPresets(context));
  }

  savePreset(input: unknown) {
    return this.operation(inputs.savePreset, input, (context, { name, skills, dryRun }) =>
      core.savePreset(context, name, skills, { dryRun }));
  }

  deletePreset(input: unknown) {
    return this.operation(inputs.deletePreset, input, (context, { name, dryRun }) =>
      core.deletePreset(context, name, { dryRun }));
  }

  applyPreset(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.applyPreset>>>> {
    return this.operation(inputs.applyPreset, input, (context, { name, ...options }, prefs) =>
      core.applyPreset(context, name, { ...options, ...scanOptions(prefs, options) }));
  }

  updatePolicy(input: unknown) {
    return this.operation(inputs.updatePolicy, input, (context, { policy, dryRun }) =>
      core.updatePolicy(context, policy, { dryRun }));
  }

  checkUpdates(input: unknown = {}): Promise<Result<Awaited<ReturnType<typeof core.checkUpdates>>>> {
    return this.operation(inputs.checkUpdates, input, (context, options, prefs) =>
      core.checkUpdates(context, { ...options, ...scanOptions(prefs, options) }));
  }

  versions(input: unknown = {}) {
    return this.operation(inputs.versions, input, (context, { name }) => core.versions(context, name));
  }

  update(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.update>>>> {
    return this.operation(inputs.update, input, (context, { name, ...options }, prefs) =>
      core.update(context, name, { ...options, ...scanOptions(prefs, options) }));
  }

  rollback(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.rollback>>>> {
    return this.operation(inputs.rollback, input, (context, { name, ...options }, prefs) =>
      core.rollback(context, name, { ...options, ...scanOptions(prefs, options) }));
  }

  audit(input: unknown = {}): Promise<Result<Awaited<ReturnType<typeof core.audit>>>> {
    return this.operation(inputs.audit, input, (context, { name, ...options }, prefs) =>
      core.audit(context, name, scanOptions(prefs, options)));
  }

  exportAuditReport(input: unknown): Promise<Result<{ path: string; format: 'json' | 'sarif'; report: core.AuditReport }>> {
    return this.operation(inputs.exportAuditReport, input, async (context, { name, path, format, ...options }, prefs) => {
      const report = await core.audit(context, name, scanOptions(prefs, options));
      await core.writeAuditReport(path, format === 'sarif' ? core.auditSarif(report) : report);
      return { path, format, report };
    });
  }

  checkCiscoScanner(input: unknown = {}) {
    return this.run(inputs.checkCiscoScanner, input, async (_, prefs) => {
      const stage = await mkdtemp(join(tmpdir(), 'skillhub-desktop-scanner-'));
      try {
        const directory = join(stage, 'scanner-check');
        await mkdir(directory);
        await writeFile(join(directory, 'SKILL.md'), '---\nname: scanner-check\ndescription: Scanner availability check\n---\n');
        return await scanCisco(directory, join(stage, 'report.json'), 'scanner-check', prefs.scannerPath ?? undefined);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    });
  }

  discoverSearch(input: unknown): Promise<Result<core.DiscoverSearchResult>> {
    return this.run(inputs.discoverSearch, input, (options) =>
      core.discoverSearch(options.query, {
        limit: options.limit,
        owner: options.owner,
        timeoutMs: options.timeoutMs,
        ...(this.discoverSearcher && { searcher: this.discoverSearcher }),
      }));
  }

  discoverCatalog(input: unknown = {}): Promise<Result<core.DiscoverCatalogResult>> {
    return this.run(inputs.discoverCatalog, input, (options) =>
      core.discoverCatalog(options.category ?? 'featured', {
        limit: options.limit,
        timeoutMs: options.timeoutMs,
        ...(this.discoverSearcher && { searcher: this.discoverSearcher }),
      }));
  }

  discoverDescriptions(input: unknown): Promise<Result<Record<string, string>>> {
    return this.run(inputs.discoverDescriptions, input, (options) =>
      core.discoverDescriptions(options.items, { timeoutMs: options.timeoutMs }));
  }

  exportBundle(input: unknown): Promise<Result<core.ExportBundleResult>> {
    return this.operation(inputs.exportBundle, input, (context, { path, ...options }, prefs) =>
      core.exportBundle(context, path, { ...options, ...scanOptions(prefs, options) }));
  }

  inspectBundle(input: unknown): Promise<Result<core.BundleInspectResult>> {
    return this.operation(inputs.inspectBundle, input, (context, { file, ...options }, prefs) =>
      core.inspectBundle(context, file, { ...options, ...scanOptions(prefs, options) }));
  }

  importBundle(input: unknown): Promise<Result<core.BundleInspectResult>> {
    return this.operation(inputs.importBundle, input, (context, { file, ...options }, prefs) =>
      core.importBundle(context, file, { ...options, ...scanOptions(prefs, options) }));
  }

  discoverInspect(input: unknown): Promise<Result<core.InspectCandidateResult>> {
    return this.operation(inputs.discoverInspect, input, (context, { source, ...options }, prefs) =>
      core.inspectCandidateSource(context, source, {
        ...options,
        stage: options.stage ?? true,
        ...scanOptions(prefs, options),
      }));
  }

  discoverInstall(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.applyCandidateInstall>>>> {
    return this.operation(inputs.discoverInstall, input, (context, options, prefs) =>
      core.applyCandidateInstall(context, {
        ...options,
        ...scanOptions(prefs, options),
      }));
  }

  readCandidateFile(input: unknown): Promise<Result<Awaited<ReturnType<typeof core.readCandidateFile>>>> {
    return this.operation(inputs.readCandidateFile, input, (context, { digest, filePath, maxBytes }) =>
      core.readCandidateFile(context, digest, filePath, maxBytes));
  }
}
