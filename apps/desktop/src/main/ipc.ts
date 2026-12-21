import { dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { inputs } from '../backend/inputs.js';
import { desktopDataHome } from '../backend/preferences.js';
import { DesktopService, failure, type Result } from '../backend/service.js';
import type { DesktopApi } from '../shared/api.js';

type Selection = 'project' | 'source' | 'lock' | 'scanner' | 'bundle';
type Handler = (input: unknown) => Promise<Result<unknown>>;

export function registerIpc(window: BrowserWindow, rendererUrl: string, service: DesktopService) {
  const selections: Record<Selection, Set<string>> = {
    project: new Set(), source: new Set(), lock: new Set(), scanner: new Set(), bundle: new Set(),
  };

  function requireSelection(purpose: Selection, path: string) {
    if (!selections[purpose].has(path)) throw new Error('Select this path using the native dialog first');
  }

  function validateSourceOrSelection(rawSource: string): string {
    const trimmed = rawSource.trim();
    const shorthand = /^([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)?)$/.exec(trimmed);
    if (shorthand) return 'github:' + shorthand[1]!;
    if (/^(?:github:|https:\/\/github\.com\/)[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\.git)?(?:@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)?$/.test(trimmed)) {
      return trimmed;
    }
    requireSelection('source', rawSource);
    return rawSource;
  }

  const handlers = {
    getDataHome: async (input) => {
      inputs.getState.parse(input ?? {});
      return { ok: true, data: desktopDataHome() };
    },
    getState: (input) => service.getState(input),
    updatePreferences: async (input) => {
      const value = inputs.updatePreferences.parse(input);
      if (value.scannerPath) {
        const state = await service.getState();
        if (!state.ok) return state;
        if (state.data.scannerPath !== value.scannerPath) requireSelection('scanner', value.scannerPath);
      }
      return service.updatePreferences(value);
    },
    addProject: async (input) => {
      const value = inputs.addProject.parse(input);
      requireSelection('project', value.path);
      return service.addProject(value);
    },
    removeProject: (input) => service.removeProject(input),
    switchProject: (input) => service.switchProject(input),
    listSkills: (input) => service.listSkills(input),
    inspectSkill: (input) => service.inspectSkill(input),
    readSkillFile: (input) => service.readSkillFile(input),
    projectSummary: (input) => service.projectSummary(input),
    initialize: (input) => service.initialize(input),
    addSkill: async (input) => {
      const value = inputs.addSkill.parse(input);
      value.source = validateSourceOrSelection(value.source);
      return service.addSkill(value);
    },
    restore: (input) => service.restore(input),
    removeSkill: (input) => service.removeSkill(input),
    removeUntrackedSkill: (input) => service.removeUntrackedSkill(input),
    verify: (input) => service.verify(input),
    recover: (input) => service.recover(input),
    importVercelLock: async (input) => {
      const value = inputs.importVercelLock.parse(input ?? {});
      if (value.file) requireSelection('lock', value.file);
      return service.importVercelLock(value);
    },
    adoptSkill: (input) => service.adoptSkill(input),
    scanAdoptCandidates: (input) => service.scanAdoptCandidates(input),
    adoptBatch: (input) => service.adoptBatch(input),
    setSkillAgents: (input) => service.setSkillAgents(input),
    inspectDrift: (input) => service.inspectDrift(input),
    resolveDrift: (input) => service.resolveDrift(input),
    setSkillEnabled: (input) => service.setSkillEnabled(input),
    listPresets: (input) => service.listPresets(input),
    savePreset: (input) => service.savePreset(input),
    deletePreset: (input) => service.deletePreset(input),
    applyPreset: (input) => service.applyPreset(input),
    updatePolicy: (input) => service.updatePolicy(input),
    checkUpdates: (input) => service.checkUpdates(input),
    versions: (input) => service.versions(input),
    update: (input) => service.update(input),
    rollback: (input) => service.rollback(input),
    audit: (input) => service.audit(input),
    exportAuditReport: async (input) => {
      const value = inputs.exportAuditReport.omit({ path: true }).parse(input);
      const extension = value.format === 'sarif' ? 'sarif' : 'json';
      const result = await dialog.showSaveDialog(window, {
        defaultPath: 'skillhub-audit.' + extension,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (result.canceled || !result.filePath) return {
        ok: false, error: { code: 'CANCELLED', message: 'Audit export cancelled' },
      };
      return service.exportAuditReport({ ...value, path: result.filePath });
    },
    checkCiscoScanner: (input) => service.checkCiscoScanner(input),
    discoverSearch: (input) => service.discoverSearch(input),
    discoverCatalog: (input) => service.discoverCatalog(input),
    discoverDescriptions: (input) => service.discoverDescriptions(input),
    exportBundle: async (input) => {
      const value = inputs.exportBundle.omit({ path: true }).parse(input ?? {});
      const result = await dialog.showSaveDialog(window, {
        defaultPath: 'workspace.skillhub.zip',
        filters: [{ name: 'SkillHub Bundle', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePath) {
        return { ok: false, error: { code: 'CANCELLED', message: 'Bundle export cancelled' } };
      }
      return service.exportBundle({ ...value, path: result.filePath, overwrite: true });
    },
    inspectBundle: async (input) => {
      const value = inputs.inspectBundle.parse(input);
      requireSelection('bundle', value.file);
      return service.inspectBundle(value);
    },
    importBundle: async (input) => {
      const value = inputs.importBundle.parse(input);
      requireSelection('bundle', value.file);
      return service.importBundle(value);
    },
    discoverInspect: async (input) => {
      const value = inputs.discoverInspect.parse(input);
      value.source = validateSourceOrSelection(value.source);
      return service.discoverInspect(value);
    },
    discoverInstall: async (input) => {
      const value = inputs.discoverInstall.parse(input);
      value.source = validateSourceOrSelection(value.source);
      return service.discoverInstall(value);
    },
    readCandidateFile: (input) => service.readCandidateFile(input),
    chooseDirectory: async (input) => {
      const { purpose } = z.strictObject({ purpose: z.enum(['project', 'source']) }).parse(input);
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      const path = result.canceled ? null : result.filePaths[0] ?? null;
      if (path) selections[purpose].add(path);
      return { ok: true, data: path };
    },
    chooseFile: async (input) => {
      const { purpose } = z.strictObject({ purpose: z.enum(['lock', 'scanner', 'bundle']) }).parse(input);
      const result = await dialog.showOpenDialog(window, {
        properties: ['openFile'],
        ...(purpose === 'lock' ? { filters: [{ name: 'JSON', extensions: ['json'] }] } : {}),
        ...(purpose === 'bundle' ? { filters: [{ name: 'SkillHub Bundle', extensions: ['zip'] }] } : {}),
      });
      const path = result.canceled ? null : result.filePaths[0] ?? null;
      if (path) selections[purpose].add(path);
      return { ok: true, data: path };
    },
    openExternalUrl: async (input) => {
      const { url } = z.strictObject({ url: z.string().max(4096).url().refine((value) => /^https?:\/\//i.test(value)) }).parse(input);
      const external = new URL(url);
      if (!['http:', 'https:'].includes(external.protocol)) throw new Error('Unsupported external URL');
      await shell.openExternal(external.href);
      return { ok: true, data: undefined };
    },
  } satisfies Record<keyof DesktopApi, Handler>;

  const channels = Object.entries<Handler>(handlers);
  for (const [name, handler] of channels) {
    ipcMain.handle('skillhub:' + name, async (event, input: unknown) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
          event.senderFrame?.url !== rendererUrl) {
        return { ok: false, error: { code: 'VALIDATION', message: 'Untrusted IPC sender' } };
      }
      try {
        return await handler(input);
      } catch (error) {
        return failure(error);
      }
    });
  }

  window.once('closed', () => {
    for (const [name] of channels) ipcMain.removeHandler('skillhub:' + name);
  });
}
