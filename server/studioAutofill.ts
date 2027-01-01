/** Studio intake auto-fill helpers (PR 3).
 *
 *  - LRCLIB lookup sends ONLY `artist_name` and `track_name` (and optional
 *    duration) to lrclib.net — never audio files.
 *  - Optional AI metadata tidy / language / genre guess only runs when Labs AI
 *    is explicitly enabled. All outputs are returned as suggestions awaiting
 *    explicit user acceptance. */

export type LyricsAutoFillState = 'synced' | 'plain' | 'none';

export interface LyricsAutoFillResult {
  state: LyricsAutoFillState;
  source: 'lrclib' | 'none';
  trackName?: string;
  artistName?: string;
  durationS?: number;
  syncedLyrics?: string;
  plainLyrics?: string;
  preview: string;
  lineCount: number;
  /** Explicit disclosure of what left the machine. */
  leavesMachine: string;
}

export interface AiTidySuggestion {
  title?: string;
  artist?: string;
  language?: string;
  genre?: string;
  notes?: string;
  leavesMachine: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

interface LrcLibRecord {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

function buildPreview(text: string, maxLines = 8): { preview: string; lineCount: number } {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return {
    preview: lines.slice(0, maxLines).join('\n'),
    lineCount: lines.length,
  };
}

/** Query lrclib.net using only title and artist (optional duration). */
export async function lookupLrclibForIntake(
  params: { artist: string; title: string; durationS?: number | null },
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): Promise<LyricsAutoFillResult> {
  const artist = params.artist.trim();
  const title = params.title.trim();
  const disclosure = 'Only the title and artist text were sent to lrclib.net. No audio left your machine.';

  if (!title) {
    return { state: 'none', source: 'none', preview: '', lineCount: 0, leavesMachine: disclosure };
  }

  const headers: Record<string, string> = { 'User-Agent': 'UQ-Studio/0.32 (https://github.com/iambenjaminwild/uq)' };

  const tryRecord = (rec: LrcLibRecord | null | undefined): LyricsAutoFillResult | null => {
    if (!rec) return null;
    if (rec.syncedLyrics && rec.syncedLyrics.trim()) {
      const { preview, lineCount } = buildPreview(rec.syncedLyrics);
      return {
        state: 'synced',
        source: 'lrclib',
        trackName: rec.trackName,
        artistName: rec.artistName,
        durationS: typeof rec.duration === 'number' ? rec.duration : undefined,
        syncedLyrics: rec.syncedLyrics,
        plainLyrics: rec.plainLyrics ?? undefined,
        preview,
        lineCount,
        leavesMachine: disclosure,
      };
    }
    if (rec.plainLyrics && rec.plainLyrics.trim()) {
      const { preview, lineCount } = buildPreview(rec.plainLyrics);
      return {
        state: 'plain',
        source: 'lrclib',
        trackName: rec.trackName,
        artistName: rec.artistName,
        durationS: typeof rec.duration === 'number' ? rec.duration : undefined,
        plainLyrics: rec.plainLyrics,
        preview,
        lineCount,
        leavesMachine: disclosure,
      };
    }
    return null;
  };

  // 1. Exact match via /api/get
  if (artist) {
    const qs = new URLSearchParams({ artist_name: artist, track_name: title });
    if (params.durationS && Number.isFinite(params.durationS)) qs.set('duration', String(Math.round(params.durationS)));
    try {
      const r = await fetchFn(`https://lrclib.net/api/get?${qs.toString()}`, { headers, signal: AbortSignal.timeout(8_000) });
      if (r.ok) {
        const hit = tryRecord(await r.json() as LrcLibRecord);
        if (hit) return hit;
      }
    } catch { /* fall through to search */ }
  }

  // 2. Fuzzy search via /api/search
  try {
    const q = new URLSearchParams({ track_name: title });
    if (artist) q.set('artist_name', artist);
    const r = await fetchFn(`https://lrclib.net/api/search?${q.toString()}`, { headers, signal: AbortSignal.timeout(8_000) });
    if (r.ok) {
      const arr = await r.json() as LrcLibRecord[];
      if (Array.isArray(arr)) {
        // Prefer synced match over plain
        for (const rec of arr) {
          const hit = tryRecord(rec);
          if (hit?.state === 'synced') return hit;
        }
        for (const rec of arr) {
          const hit = tryRecord(rec);
          if (hit) return hit;
        }
      }
    }
  } catch { /* return none */ }

  return { state: 'none', source: 'none', preview: '', lineCount: 0, leavesMachine: disclosure };
}

/** Deterministic metadata cleanup + lightweight language/genre guess when Labs AI is invoked. */
export function cleanMetadataValue(s: string): string {
  return s
    .replace(/\s*[\(\[](?:official\s*(?:music\s*)?video|lyric(?:s)?\s*video|audio|hd|4k|hq|visualizer)[\)\]]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function guessLanguageFromText(sample: string): string | undefined {
  if (!sample.trim()) return undefined;
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(sample)) return 'Japanese';
  if (/[\uac00-\ud7af]/.test(sample)) return 'Korean';
  if (/[\u0400-\u04ff]/.test(sample)) return 'Russian';
  if (/[äöüß]/i.test(sample)) return 'German';
  if (/[éèêàçœ]/i.test(sample)) return 'French';
  if (/[ñ¿¡]/i.test(sample)) return 'Spanish';
  if (/\b(the|and|you|that|with|love|never|know)\b/i.test(sample)) return 'English';
  return undefined;
}

export function buildAiTidySuggestions(input: {
  title?: string;
  artist?: string;
  genre?: string;
  lyricsSample?: string;
  labsAiEnabled: boolean;
}): { enabled: true; suggestions: AiTidySuggestion } | { enabled: false; reason: string } {
  if (!input.labsAiEnabled) {
    return { enabled: false, reason: 'Enable the AI assistant in Labs to use metadata tidy and language/genre guesses.' };
  }
  const cleanTitle = input.title ? cleanMetadataValue(input.title) : undefined;
  const cleanArtist = input.artist ? cleanMetadataValue(input.artist) : undefined;
  const language = guessLanguageFromText(`${input.title ?? ''} ${input.lyricsSample ?? ''}`);
  return {
    enabled: true,
    suggestions: {
      title: cleanTitle && cleanTitle !== input.title ? cleanTitle : undefined,
      artist: cleanArtist && cleanArtist !== input.artist ? cleanArtist : undefined,
      language,
      genre: input.genre?.trim() || undefined,
      notes: 'Suggestions are never applied until you click Accept.',
      leavesMachine: 'When Labs AI is on, only the title, artist, and a short lyric excerpt leave your machine (never audio).',
    },
  };
}
