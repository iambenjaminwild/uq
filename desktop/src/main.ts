import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, powerSaveBlocker, screen, shell,
} from 'electron';
import type { BrowserWindow as BrowserWindowT } from 'electron';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildServerEnv, type DesktopPaths } from './lib/env.js';
import { FileLogger } from './lib/logs.js';
import { allowedOrigins } from './lib/navAllowlist.js';
import { SettingsStore } from './lib/settingsStore.js';
import { startServer, type ServerHandle } from './serverProcess.js';
import { createTray } from './tray.js';
import { displayMenuItems, enterTvMode, exitTvMode, pickDisplay, toggleTvMode } from './tvMode.js';
import { checkForUpdates, checkOnBoot, initUpdater } from './updater.js';
import { secureWindow } from './windowSecurity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..');

app.setName('UQ Stage');
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let logger: FileLogger;
let store: SettingsStore;
let server: ServerHandle | null = null;
let win: BrowserWindowT | null = null;
let wizardWin: BrowserWindowT | null = null;
let sleepBlockerId: number | null = null;
let quitting = false;
/** true between the wizard closing and the main window opening — without
 *  this, window-all-closed would quit the app mid-handoff on first run */
let windowHandoff = false;

function paths(): DesktopPaths {
  const userData = app.getPath('userData');
  return app.isPackaged
    ? {
        userData,
        webDir: path.join(process.resourcesPath, 'web'),
        serverEntry: path.join(process.resourcesPath, 'server', 'server.mjs'),
        binDir: path.join(process.resourcesPath, 'bin'),
      }
    : {
        userData,
        webDir: path.join(REPO_ROOT, 'web', 'dist'),
        serverEntry: path.join(DESKTOP_DIR, 'dist', 'server.mjs'),
        binDir: path.join(DESKTOP_DIR, 'bin'),
      };
}

function lanAddress(port: number): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) return `http://${ni.address}:${port}`;
    }
  }
  return `http://127.0.0.1:${port}`;
}

async function boot(): Promise<void> {
  try {
    const s = store.get();
    const env = buildServerEnv(paths(), {
      libraryDirs: s.libraryDirs,
      port: s.preferredPort,
      appVersion: app.getVersion(),
      onlineJoin: s.onlineJoin,
      joinMode: s.joinMode,
      stageName: s.stageName,
    });
    server = await startServer(paths().serverEntry, env, logger, err => {
      logger.log('main', `server error: ${err}`);
      if (!quitting) showError(err);
    });
    createMainWindow();
    startSleepBlocker();
  } catch (e) {
    showError(e instanceof Error ? e.message : String(e));
  }
}

function createMainWindow(): void {
  if (!server) return;
  // server restart while a window is up (folder change, Retry) — reload the
  // existing window onto the fresh server instead of stacking a second one
  if (win) { void win.loadURL(`${server.baseUrl}/#stage`); return; }
  const bounds = store.get().windowBounds;
  win = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 800,
    x: bounds?.x,
    y: bounds?.y,
    title: 'UQ Stage',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  secureWindow(win, allowedOrigins(server.port));
  // standalone UQ Stage app — the full UQ companion UI at '/' never shows
  // inside this shell; any in-app navigation to it bounces back to #stage
  win.webContents.on('will-navigate', (ev, url) => {
    if (url.startsWith(server!.baseUrl) && !url.includes('#stage')) {
      ev.preventDefault();
      void win?.loadURL(`${server!.baseUrl}/#stage`);
    }
  });
  win.on('page-title-updated', e => e.preventDefault());
  win.on('close', () => {
    const fs = win?.isFullScreen() ?? false;
    store.update({
      windowFullscreen: fs,
      ...(fs ? {} : { windowBounds: win!.getBounds() }),
    });
  });
  win.on('closed', () => { win = null; });
  // installs open fullscreen (TV-style) — persisted, so exiting fullscreen once
  // means the next launch stays windowed. If TV mode remembered a display,
  // fullscreen there rather than wherever the window happened to open.
  if (store.get().windowFullscreen !== false) {
    const target = pickDisplay(screen.getAllDisplays(), store.get().tvDisplayId);
    if (target) win.setBounds({ x: target.bounds.x + 50, y: target.bounds.y + 50, width: 1280, height: 800 });
    win.setFullScreen(true);
  }
  windowHandoff = false;
  void win.loadURL(`${server.baseUrl}/#stage`);
}

function showError(message: string): void {
  const w = new BrowserWindow({
    width: 640, height: 480, title: 'UQ Stage — startup problem',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  w.removeMenu();
  const url = `data:text/html,${encodeURIComponent(errorPage(message))}`;
  void w.loadURL(url);
}

function errorPage(message: string): string {
  return `<!doctype html><html><body style="font-family:sans-serif;background:#1a1025;color:#eee;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0">
  <h2>UQ Stage could not start</h2>
  <p style="max-width:480px;color:#c99">${message.replace(/</g, '&lt;')}</p>
  <p style="max-width:480px">Check that a songs folder is configured and no other instance is running.</p>
  <div>
    <button onclick="uqStage.copyLogs()">Copy logs</button>
    <button onclick="uqStage.openLogs()">Open logs folder</button>
    <button onclick="uqStage.restartServer()">Retry</button>
  </div></body></html>`;
}

function startSleepBlocker(): void {
  if (sleepBlockerId === null) {
    sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
    logger.log('main', 'display sleep blocked while stage session is active');
  }
}

function runWizard(): Promise<void> {
  return new Promise(resolve => {
    wizardWin = new BrowserWindow({
      width: 720, height: 640, title: 'UQ Stage — first run',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false,
      },
    });
    wizardWin.removeMenu();
    const finish = (_ev: Electron.IpcMainInvokeEvent, result: { libraryDirs: string[]; stageName: string; onlineJoin?: boolean; joinMode?: string }) => {
      const joinMode = ['online', 'offline', 'both'].includes(String(result.joinMode))
        ? result.joinMode as 'online' | 'offline' | 'both'
        : (result.onlineJoin ? 'both' : 'offline');
      store.update({
        firstRunDone: true,
        libraryDirs: result.libraryDirs ?? [],
        stageName: String(result.stageName ?? '').slice(0, 60),
        onlineJoin: joinMode !== 'offline',
        joinMode,
      });
      windowHandoff = true;
      wizardWin?.close();
      resolve();
    };
    ipcMain.handleOnce('wizard:finish', finish);
    wizardWin.on('closed', () => {
      wizardWin = null;
      if (!store.get().firstRunDone) { app.quit(); }
      resolve();
    });
    void wizardWin.loadFile(path.join(DESKTOP_DIR, 'assets', 'wizard.html'));
  });
}

function buildMenu(): void {
  const displays = displayMenuItems();
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'TV mode', accelerator: 'F11', click: () => win && toggleTvMode(win, store) },
        {
          label: 'Show Stage on display…',
          submenu: displays.length
            ? displays.map(d => ({
                label: d.label,
                click: () => win && enterTvMode(win, store, d.id),
              }))
            : [{ label: 'No displays found', enabled: false }],
        },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' },
      ],
    },
    { role: 'windowMenu' },
    {
      label: 'Stage',
      submenu: [
        { label: 'Open data folder', click: () => shell.openPath(paths().userData) },
        { label: 'Open logs', click: () => shell.openPath(logger.dir) },
        {
          label: 'Copy diagnostics',
          click: async () => {
            clipboard.writeText(await buildDiagnostics());
            void dialog.showMessageBox({ message: 'Diagnostics copied — paste them into your bug report.' });
          },
        },
        { label: 'Copy join link', click: copyJoinLink },
        { type: 'separator' },
        {
          label: 'Check for updates…',
          click: async () => {
            const msg = await checkForUpdates();
            void dialog.showMessageBox({ message: msg });
          },
        },
        {
          label: 'Settings…',
          click: () => { store.update({ firstRunDone: false }); void runWizard().then(boot); },
        },
        { type: 'separator' },
        {
          label: 'About UQ Stage',
          click: () => dialog.showMessageBox({
            title: 'About UQ Stage',
            message: `UQ Stage ${app.getVersion()}`,
            detail: 'UltraQueue desktop server + Stage TV. Licenses: see THIRD-PARTY-LICENSES in the app bundle.',
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function copyJoinLink(): void {
  if (!server) return;
  clipboard.writeText(lanAddress(server.port));
}

function startIpc(): void {
  ipcMain.handle('dialog:choose-folders', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Choose your songs folder',
      properties: ['openDirectory', 'multiSelections', 'createDirectory'],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('settings:get', () => store.get());
  ipcMain.handle('settings:save', (_e, patch) => store.update(patch as object));
  ipcMain.handle('server:info', () => ({
    port: server?.port ?? null,
    lanUrl: server ? lanAddress(server.port) : null,
    joinUrl: server ? `${lanAddress(server.port)}/#stage` : null,
  }));
  ipcMain.handle('server:copy-join-link', copyJoinLink);
  ipcMain.handle('server:restart', async () => { await restartServer(); });
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('logs:copy', () => { clipboard.writeText(logger.tail()); });
  ipcMain.handle('diagnostics:copy', async () => { clipboard.writeText(await buildDiagnostics()); });
  ipcMain.handle('shell:open-data', () => shell.openPath(paths().userData));
  ipcMain.handle('shell:open-logs', () => shell.openPath(logger.dir));
  ipcMain.handle('tv:enter', (_e, id?: number) => win && enterTvMode(win, store, id));
  ipcMain.handle('tv:exit', () => win && exitTvMode(win));
  ipcMain.handle('tv:displays', () => screen.getAllDisplays());
}

/** Paste-ready bug-report bundle: versions, settings, server state, log tail. */
async function buildDiagnostics(): Promise<string> {
  const s = store.get();
  const lines = [
    '## UQ Stage diagnostics',
    `app: ${app.getVersion()} (electron ${process.versions.electron}, chrome ${process.versions.chrome}, node ${process.versions.node})`,
    `os: ${os.type()} ${os.release()} ${os.arch()}`,
    `settings: ${JSON.stringify({ stageName: s.stageName, joinMode: s.joinMode ?? (s.onlineJoin ? 'both' : 'offline'), libraryDirs: s.libraryDirs, preferredPort: s.preferredPort, launchAtLogin: s.launchAtLogin })}`,
    `server: ${server ? server.baseUrl : 'not running'}`,
  ];
  if (server) {
    try {
      const r = await fetch(`${server.baseUrl}/api/diagnostics`, { signal: AbortSignal.timeout(5000) });
      lines.push(`server diagnostics: ${await r.text()}`);
    } catch (e) {
      lines.push(`server diagnostics: fetch failed — ${e instanceof Error ? e.message : e}`);
    }
  }
  lines.push('', '### log tail', '```', logger.tail(48 * 1024), '```');
  return lines.join('\n');
}

async function restartServer(): Promise<void> {
  await server?.stop().catch(() => {});
  server = null;
  await boot();
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.on('window-all-closed', () => {
  // appliance app: closing the last window ends the session, macOS included —
  // the tray is for reopening while it runs, not for keeping a dead window alive
  if (!windowHandoff) app.quit();
});

app.on('before-quit', ev => {
  if (quitting || !server) return;
  quitting = true;
  ev.preventDefault();
  void server.stop().finally(() => { logger.close(); app.quit(); });
});

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  logger = new FileLogger(userData);
  store = new SettingsStore(userData);
  // only packaged, signed builds can register login items — unsigned/dev
  // builds throw "operation not permitted"
  if (app.isPackaged && store.get().launchAtLogin) {
    try { app.setLoginItemSettings({ openAtLogin: true }); } catch { /* unsigned build */ }
  }
  initUpdater(logger);
  checkOnBoot();
  buildMenu();
  startIpc();
  createTray({
    iconPath: path.join(REPO_ROOT, 'web', 'public', 'icon-512.png'),
    onOpen: () => { if (win) win.show(); else if (server) createMainWindow(); },
    onTvMode: () => win && toggleTvMode(win, store),
    onCopyJoinLink: copyJoinLink,
    getWindow: () => win,
  });

  // drop stored song folders that no longer exist (e.g. settings carried
  // over from another machine) — an empty result re-triggers the wizard
  const dirs = store.get().libraryDirs.filter(d => {
    try { return fs.statSync(d).isDirectory(); } catch { return false; }
  });
  if (dirs.length !== store.get().libraryDirs.length) store.update({ libraryDirs: dirs });
  if (!store.get().firstRunDone || !dirs.length) {
    await runWizard();
  }
  await boot();
});
