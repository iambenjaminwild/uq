import { app, Menu, nativeImage, Tray, type BrowserWindow, type Tray as TrayT } from 'electron';
import path from 'node:path';

export interface TrayDeps {
  iconPath: string;
  onOpen: () => void;
  onTvMode: () => void;
  onCopyJoinLink: () => void;
  getWindow: () => BrowserWindow | null;
}

/** Menu-bar / system-tray icon: Open, TV mode, Copy join link, Quit. */
export function createTray(deps: TrayDeps): TrayT {
  let image = nativeImage.createFromPath(deps.iconPath);
  if (image.isEmpty()) image = nativeImage.createEmpty();
  const tray = new Tray(process.platform === 'darwin' ? image.resize({ width: 18 }) : image.resize({ width: 16 }));
  tray.setToolTip('UQ Stage');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open UQ Stage', click: deps.onOpen },
    { label: 'TV mode', accelerator: 'F11', click: deps.onTvMode },
    { label: 'Copy join link', click: deps.onCopyJoinLink },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
  tray.on('click', deps.onOpen);
  return tray;
}
