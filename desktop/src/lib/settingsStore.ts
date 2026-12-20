/**
 * Desktop settings persisted as JSON in <userData>/desktop-settings.json.
 * Electron-free so it can be unit-tested against a temp dir.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface WindowBounds { x?: number; y?: number; width: number; height: number }

export interface DesktopSettings {
  /** first-run wizard completed */
  firstRunDone: boolean;
  /** user-chosen song folder(s) — only the first is used by the server today */
  libraryDirs: string[];
  /** display name shown on the hosted join page (relay host name) */
  stageName: string;
  /** opt-in online join via the uq-play relay */
  onlineJoin: boolean;
  /** guest join mode: 'online' = relay only, 'offline' = LAN only,
   *  'both' = LAN + relay. Derived from onlineJoin for pre-joinMode files. */
  joinMode?: 'online' | 'offline' | 'both';
  /** remembered listen port; 0 = auto */
  preferredPort: number;
  launchAtLogin: boolean;
  windowBounds?: WindowBounds;
  /** launch fullscreen — default on; remembered across restarts */
  windowFullscreen?: boolean;
  /** display id the TV mode should use (0/undefined = current) */
  tvDisplayId?: number;
}

export const DEFAULT_SETTINGS: DesktopSettings = {
  firstRunDone: false,
  libraryDirs: [],
  stageName: '',
  onlineJoin: false,
  preferredPort: 0,
  launchAtLogin: false,
};

export class SettingsStore {
  readonly file: string;
  private data: DesktopSettings;

  constructor(userDataDir: string) {
    this.file = path.join(userDataDir, 'desktop-settings.json');
    this.data = this.load();
  }

  private load(): DesktopSettings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<DesktopSettings>;
      const merged = { ...DEFAULT_SETTINGS, ...raw };
      if (!merged.joinMode) merged.joinMode = merged.onlineJoin ? 'both' : 'offline';
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  get(): DesktopSettings {
    return { ...this.data };
  }

  update(patch: Partial<DesktopSettings>): DesktopSettings {
    this.data = { ...this.data, ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}
