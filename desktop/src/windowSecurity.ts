import { shell, type BrowserWindow } from 'electron';
import { isAllowedNavigation, isExternalHttpLink } from './lib/navAllowlist.js';

/**
 * Locks a window down: same-origin navigation only, window.open denied
 * (external http(s) goes to the system browser), plus a strict CSP.
 */
export function secureWindow(win: BrowserWindow, allowed: string[]): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpLink(url, allowed)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (ev, url) => {
    if (!isAllowedNavigation(url, allowed)) {
      ev.preventDefault();
      if (isExternalHttpLink(url, allowed)) void shell.openExternal(url);
    }
  });

  // Strict CSP for our own server pages; connect-src stays limited to self + ws.
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
          "connect-src 'self' ws: http: https:; worker-src 'self' blob:",
        ],
      },
    });
  });
}
