import fs from 'node:fs';
import path from 'node:path';
import type { Playlist, PlaylistEntry, Song } from './types.js';

/**
 * USDX playlist format (.upl):
 *   ######################################
 *   #Ultrastar Deluxe Playlist Format v1.0
 *   #Playlist "Name" with N Songs.
 *   ######################################
 *   #Name: Display Name
 *   #FixedOrder: On|Off
 *   #Songs:
 *   Artist : Title
 *   ...
 * Entries are matched by USDX against song Artist/Title tags.
 */

export function parsePlaylist(filePath: string, songsByArtistTitle: Map<string, Song>): Playlist | null {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  } catch {
    return null;
  }
  const file = path.basename(filePath);
  let name = file.replace(/\.upl$/i, '');
  let fixedOrder = false;
  const entries: PlaylistEntry[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = /^#\s*([^:]+):\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1].trim().toUpperCase();
      const value = m[2].trim();
      if (key === 'NAME') name = value || name;
      else if (key === 'FIXEDORDER') fixedOrder = value.toUpperCase() === 'ON';
      continue;
    }
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const artist = line.slice(0, idx).trim();
    const title = line.slice(idx + 1).trim();
    if (artist || title) entries.push({ artist, title });
  }

  const songs = entries.map(e => songsByArtistTitle.get(`${e.artist} : ${e.title}`) ?? null);
  return { file, name, fixedOrder, entries, songs };
}

export function listPlaylists(dir: string, songsByArtistTitle: Map<string, Song>): Playlist[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.upl'));
  } catch {
    return [];
  }
  return files
    .map(f => parsePlaylist(path.join(dir, f), songsByArtistTitle))
    .filter((p): p is Playlist => p !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function serializePlaylist(name: string, fixedOrder: boolean, entries: PlaylistEntry[]): string {
  const size = entries.length === 1 ? '1 Song.' : `${entries.length} Songs.`;
  const lines = [
    '######################################',
    '#Ultrastar Deluxe Playlist Format v1.0',
    `#Playlist "${name}" with ${size}`,
    '######################################',
    `#Name: ${name}`,
    `#FixedOrder: ${fixedOrder ? 'On' : 'Off'}`,
    '#Songs:',
    ...entries.map(e => `${e.artist} : ${e.title}`),
  ];
  return lines.join('\r\n') + '\r\n';
}

export function writePlaylist(dir: string, file: string, name: string, fixedOrder: boolean, entries: PlaylistEntry[]): void {
  fs.writeFileSync(path.join(dir, file), serializePlaylist(name, fixedOrder, entries), 'utf8');
}

/** Sanitize a playlist display name into a safe .upl file name. */
export function playlistFileName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|]/g, '').trim() || 'playlist';
  return base.toLowerCase().endsWith('.upl') ? base : `${base}.upl`;
}
