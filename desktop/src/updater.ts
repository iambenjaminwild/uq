/**
 * Auto-update via electron-updater → GitHub Releases feed (app-update.yml
 * is generated into the bundle by electron-builder's publish config).
 * Dev builds skip silently — there is no update feed outside a package.
 */
import { app, dialog } from 'electron';
import electronUpdater from 'electron-updater';
import type { UpdateInfo } from 'electron-updater';
// NOTE: autoUpdater is a lazy getter — only touch it after app 'ready'
// (accessed via electronUpdater.autoUpdater inside each function).
import type { FileLogger } from './lib/logs.js';

let logger: FileLogger | null = null;

export function initUpdater(log: FileLogger): void {
  logger = log;
  const autoUpdater = electronUpdater.autoUpdater;
  autoUpdater.logger = null; // we log events ourselves, below
  autoUpdater.autoDownload = true;
  autoUpdater.on('checking-for-update', () => log.log('updater', 'checking'));
  autoUpdater.on('update-available', (i: UpdateInfo) => log.log('updater', `update ${i.version} downloading`));
  autoUpdater.on('update-not-available', () => log.log('updater', 'up to date'));
  autoUpdater.on('error', err => log.log('updater', `error: ${err.message}`));
  autoUpdater.on('update-downloaded', async (i: UpdateInfo) => {
    log.log('updater', `update ${i.version} ready`);
    const r = await dialog.showMessageBox({
      type: 'info',
      title: 'Update ready',
      message: `UQ Stage ${i.version} is ready to install.`,
      detail: 'Restart now to finish the update. The Stage will restart automatically.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
}

/** One-shot check; returns a user-facing status string for menu feedback. */
export async function checkForUpdates(): Promise<string> {
  if (!app.isPackaged) return 'Updates are only available in packaged builds.';
  try {
    const r = await electronUpdater.autoUpdater.checkForUpdates();
    return r?.updateInfo && r.updateInfo.version !== app.getVersion()
      ? `Update ${r.updateInfo.version} is downloading…`
      : 'UQ Stage is up to date.';
  } catch (e) {
    logger?.log('updater', `check failed: ${e instanceof Error ? e.message : e}`);
    return 'Update check failed — see logs.';
  }
}

/** Fire-and-forget boot check (packaged builds only). */
export function checkOnBoot(): void {
  if (!app.isPackaged) return;
  void electronUpdater.autoUpdater.checkForUpdates().catch(e =>
    logger?.log('updater', `boot check failed: ${e instanceof Error ? e.message : e}`));
}
