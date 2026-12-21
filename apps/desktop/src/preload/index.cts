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
  verify: (input) => ipcRenderer.invoke('skillhub:verify', input),
  recover: (input) => ipcRenderer.invoke('skillhub:recover', input),
  importVercelLock: (input) => ipcRenderer.invoke('skillhub:importVercelLock', input),
  versions: (input) => ipcRenderer.invoke('skillhub:versions', input),
  update: (input) => ipcRenderer.invoke('skillhub:update', input),
  rollback: (input) => ipcRenderer.invoke('skillhub:rollback', input),
  audit: (input) => ipcRenderer.invoke('skillhub:audit', input),
  exportAuditReport: (input) => ipcRenderer.invoke('skillhub:exportAuditReport', input),
  checkCiscoScanner: (input) => ipcRenderer.invoke('skillhub:checkCiscoScanner', input),
  chooseDirectory: (input) => ipcRenderer.invoke('skillhub:chooseDirectory', input),
  chooseFile: (input) => ipcRenderer.invoke('skillhub:chooseFile', input),
  openExternalUrl: (input) => ipcRenderer.invoke('skillhub:openExternalUrl', input),
};

contextBridge.exposeInMainWorld('skillhub', api);
