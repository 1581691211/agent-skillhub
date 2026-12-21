import electron = require('electron');
import type { DesktopApi } from '../shared/api.js' with { 'resolution-mode': 'import' };

const { contextBridge, ipcRenderer } = electron;

// A sandboxed preload must not require other local JavaScript modules.
const api: DesktopApi = {
  getDataHome: () => ipcRenderer.invoke('skillhub:getDataHome'),
  getState: (input) => ipcRenderer.invoke('skillhub:getState', input),
  updatePreferences: (input) => ipcRenderer.invoke('skillhub:updatePreferences', input),
  addProject: (input) => ipcRenderer.invoke('skillhub:addProject', input),
  removeProject: (input) => ipcRenderer.invoke('skillhub:removeProject', input),
  switchProject: (input) => ipcRenderer.invoke('skillhub:switchProject', input),
  listSkills: (input) => ipcRenderer.invoke('skillhub:listSkills', input),
  inspectSkill: (input) => ipcRenderer.invoke('skillhub:inspectSkill', input),
  readSkillFile: (input) => ipcRenderer.invoke('skillhub:readSkillFile', input),
  projectSummary: (input) => ipcRenderer.invoke('skillhub:projectSummary', input),
  initialize: (input) => ipcRenderer.invoke('skillhub:initialize', input),
  addSkill: (input) => ipcRenderer.invoke('skillhub:addSkill', input),
  restore: (input) => ipcRenderer.invoke('skillhub:restore', input),
  removeSkill: (input) => ipcRenderer.invoke('skillhub:removeSkill', input),
  removeUntrackedSkill: (input) => ipcRenderer.invoke('skillhub:removeUntrackedSkill', input),
  verify: (input) => ipcRenderer.invoke('skillhub:verify', input),
  recover: (input) => ipcRenderer.invoke('skillhub:recover', input),
  importVercelLock: (input) => ipcRenderer.invoke('skillhub:importVercelLock', input),
  adoptSkill: (input) => ipcRenderer.invoke('skillhub:adoptSkill', input),
  setSkillAgents: (input) => ipcRenderer.invoke('skillhub:setSkillAgents', input),
  inspectDrift: (input) => ipcRenderer.invoke('skillhub:inspectDrift', input),
  resolveDrift: (input) => ipcRenderer.invoke('skillhub:resolveDrift', input),
  setSkillEnabled: (input) => ipcRenderer.invoke('skillhub:setSkillEnabled', input),
  listPresets: (input) => ipcRenderer.invoke('skillhub:listPresets', input),
  savePreset: (input) => ipcRenderer.invoke('skillhub:savePreset', input),
  deletePreset: (input) => ipcRenderer.invoke('skillhub:deletePreset', input),
  applyPreset: (input) => ipcRenderer.invoke('skillhub:applyPreset', input),
  updatePolicy: (input) => ipcRenderer.invoke('skillhub:updatePolicy', input),
  checkUpdates: (input) => ipcRenderer.invoke('skillhub:checkUpdates', input),
  versions: (input) => ipcRenderer.invoke('skillhub:versions', input),
  update: (input) => ipcRenderer.invoke('skillhub:update', input),
  rollback: (input) => ipcRenderer.invoke('skillhub:rollback', input),
  audit: (input) => ipcRenderer.invoke('skillhub:audit', input),
  exportAuditReport: (input) => ipcRenderer.invoke('skillhub:exportAuditReport', input),
  checkCiscoScanner: (input) => ipcRenderer.invoke('skillhub:checkCiscoScanner', input),
  discoverSearch: (input) => ipcRenderer.invoke('skillhub:discoverSearch', input),
  discoverCatalog: (input) => ipcRenderer.invoke('skillhub:discoverCatalog', input),
  discoverDescriptions: (input) => ipcRenderer.invoke('skillhub:discoverDescriptions', input),
  discoverInspect: (input) => ipcRenderer.invoke('skillhub:discoverInspect', input),
  discoverInstall: (input) => ipcRenderer.invoke('skillhub:discoverInstall', input),
  readCandidateFile: (input) => ipcRenderer.invoke('skillhub:readCandidateFile', input),
  chooseDirectory: (input) => ipcRenderer.invoke('skillhub:chooseDirectory', input),
  chooseFile: (input) => ipcRenderer.invoke('skillhub:chooseFile', input),
  openExternalUrl: (input) => ipcRenderer.invoke('skillhub:openExternalUrl', input),
};

contextBridge.exposeInMainWorld('skillhub', api);
