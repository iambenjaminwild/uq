/** Feature-detected TV / speaker cast sender helpers.
 *  Zero third-party SDK dependencies: uses standard browser AirPlay,
 *  Remote Playback API, and Presentation API (Chromium) when present. */

export type CastMethod = 'airplay' | 'remote-playback' | 'presentation' | 'none';

export interface CastCapabilities {
  airplay: boolean;
  remotePlayback: boolean;
  presentation: boolean;
  preferred: CastMethod;
}

interface AirPlayMediaElement {
  webkitShowPlaybackTargetPicker?: () => void;
}

interface RemotePlaybackMediaElement {
  remote?: {
    prompt?: () => Promise<void>;
    state?: 'connecting' | 'connected' | 'disconnected';
  };
}

interface PresentationWindow {
  PresentationRequest?: new (urls: string[]) => {
    start: () => Promise<unknown>;
  };
}

export function detectCastCapabilities(
  mediaEl?: (AirPlayMediaElement & RemotePlaybackMediaElement) | null,
  win: PresentationWindow | null = typeof window !== 'undefined' ? (window as unknown as PresentationWindow) : null,
): CastCapabilities {
  const airplay = typeof mediaEl?.webkitShowPlaybackTargetPicker === 'function';
  const remotePlayback = typeof mediaEl?.remote?.prompt === 'function';
  const presentation = typeof win?.PresentationRequest === 'function';
  const preferred: CastMethod = presentation
    ? 'presentation'
    : airplay
      ? 'airplay'
      : remotePlayback
        ? 'remote-playback'
        : 'none';
  return { airplay, remotePlayback, presentation, preferred };
}

export function buildCastReceiverUrl(baseUrl: string, roomCode?: string, lite = true): string {
  const clean = baseUrl.replace(/\/$/, '');
  const params = new URLSearchParams();
  if (lite) params.set('lite', '1');
  if (roomCode) params.set('code', roomCode.trim().toUpperCase());
  const qs = params.toString();
  return `${clean}/#stage${qs ? `?${qs}` : ''}`;
}

export async function promptCastSession(
  method: CastMethod,
  opts: {
    mediaEl?: (AirPlayMediaElement & RemotePlaybackMediaElement) | null;
    receiverUrl?: string;
    win?: PresentationWindow | null;
  } = {},
): Promise<'started' | 'unsupported' | 'cancelled'> {
  try {
    if (method === 'airplay' && opts.mediaEl?.webkitShowPlaybackTargetPicker) {
      opts.mediaEl.webkitShowPlaybackTargetPicker();
      return 'started';
    }
    if (method === 'remote-playback' && opts.mediaEl?.remote?.prompt) {
      await opts.mediaEl.remote.prompt();
      return 'started';
    }
    const win = opts.win ?? (typeof window !== 'undefined' ? (window as unknown as PresentationWindow) : null);
    if (method === 'presentation' && win?.PresentationRequest && opts.receiverUrl) {
      const req = new win.PresentationRequest([opts.receiverUrl]);
      await req.start();
      return 'started';
    }
    return 'unsupported';
  } catch {
    return 'cancelled';
  }
}
