import { contextBridge, ipcRenderer } from 'electron';

/**
 * Minimal IPC allowlist — the only surface a page can reach. No generic
 * invoke/send passthrough on purpose.
 */
const api = {
  // wizard + settings
  chooseFolders: () => ipcRenderer.invoke('dialog:choose-folders'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: unknown) => ipcRenderer.invoke('settings:save', patch),
  finishWizard: (result: unknown) => ipcRenderer.invoke('wizard:finish', result),
  // server info
  getServerInfo: () => ipcRenderer.invoke('server:info'),
  copyJoinLink: () => ipcRenderer.invoke('server:copy-join-link'),
  restartServer: () => ipcRenderer.invoke('server:restart'),
  reconfigure: () => ipcRenderer.invoke('app:reconfigure'),
  // diagnostics
  copyLogs: () => ipcRenderer.invoke('logs:copy'),
  openDataFolder: () => ipcRenderer.invoke('shell:open-data'),
  openLogs: () => ipcRenderer.invoke('shell:open-logs'),
  // app lifecycle — the desktop shell is a stage appliance: leaving the
  // stage UI exits the whole app rather than landing on the UQ queue UI
  quitApp: () => ipcRenderer.invoke('app:quit'),
  // tv mode
  enterTvMode: (displayId?: number) => ipcRenderer.invoke('tv:enter', displayId),
  exitTvMode: () => ipcRenderer.invoke('tv:exit'),
  listDisplays: () => ipcRenderer.invoke('tv:displays'),
};

export type UqStageApi = typeof api;
contextBridge.exposeInMainWorld('uqStage', api);
