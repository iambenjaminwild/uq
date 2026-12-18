import { screen, type BrowserWindow, type Display } from 'electron';
import type { SettingsStore } from './lib/settingsStore.js';

/**
 * TV mode: fullscreen the stage window — optionally on a chosen display.
 * The chosen display id is remembered in settings.
 */
export function enterTvMode(win: BrowserWindow, store: SettingsStore, displayId?: number): void {
  const displays = screen.getAllDisplays();
  const target = pickDisplay(displays, displayId ?? store.get().tvDisplayId);
  if (target) {
    win.setBounds({
      x: target.bounds.x + 50,
      y: target.bounds.y + 50,
      width: Math.min(1280, target.bounds.width - 100),
      height: Math.min(800, target.bounds.height - 100),
    });
    if (displayId !== undefined) store.update({ tvDisplayId: target.id });
  }
  win.setFullScreen(true);
  win.setAlwaysOnTop(true, 'screen-saver');
}

export function exitTvMode(win: BrowserWindow): void {
  win.setAlwaysOnTop(false);
  win.setFullScreen(false);
}

export function toggleTvMode(win: BrowserWindow, store: SettingsStore): void {
  if (win.isFullScreen()) exitTvMode(win);
  else enterTvMode(win, store);
}

export function pickDisplay(displays: Display[], wantedId?: number): Display | undefined {
  if (!displays.length) return undefined;
  if (wantedId === undefined) return screen.getPrimaryDisplay();
  return displays.find(d => d.id === wantedId) ?? screen.getPrimaryDisplay();
}

export function displayMenuItems(): { id: number; label: string }[] {
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `Display ${i + 1} — ${d.size.width}×${d.size.height}`,
  }));
}
