// Shared types extracted from index.ts for route modules.
import type * as importer from '../importer.js';

export interface ArtistInfo { title: string; extract: string; thumbnail?: string; artist: string }

export interface StudioProject {
  v: 1;
  name: string;
  folder: string;
  songId: string | null;
  bpm: number;
  gapMs: number;
  duet: boolean;
  duetP1: string;
  duetP2: string;
  meta: Record<string, string>;
  phrases: importer.ChartPhrase[];
  createdAt: number;
  updatedAt: number;
  /** Fingerprint of the phrases at last publish — compared against the live
   *  chart to tell "Published" from "Edited since publish" on the dashboard. */
  publishedFp?: string;
  publishGate?: { at: number; reason: string }[];
  markers?: { id: string; label: string; startBeat: number; endBeat: number; color: string }[];
  /** Named chart snapshots (max 20) — "Save version" freezes the current
   *  phrases; publish auto-snapshots so every release is recoverable. */
  versions?: {
    id: string; name: string; at: number; notes: number;
    phrases: importer.ChartPhrase[];
    markers?: { id: string; label: string; startBeat: number; endBeat: number; color: string }[];
  }[];
}
