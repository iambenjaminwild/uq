import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import type { Song } from './types.js';

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wma': 'audio/x-ms-wma',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
};

export function mimeFor(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Resolve a media file inside a song's folder, guarding against traversal. */
export function resolveMedia(songsDir: string, song: Song, kind: 'audio' | 'cover' | 'background' | 'video', fileName?: string): string | null {
  const songDir = path.join(songsDir, song.path === '/' ? '' : song.path);
  const wanted = fileName ??
    (kind === 'audio' ? song.audio : kind === 'cover' ? song.cover : kind === 'background' ? song.background : song.video);
  if (!wanted) return null;
  const resolved = path.resolve(songDir, wanted);
  if (!resolved.startsWith(path.resolve(songDir) + path.sep) && resolved !== path.resolve(songDir)) {
    return null;
  }
  try {
    return fs.statSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Stream a file with HTTP Range support (needed for <audio> seeking).
 */
export function streamFile(req: Request, res: Response, filePath: string): void {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const type = mimeFor(filePath);
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'public, max-age=3600');

  const pipeRange = (opts?: { start: number; end: number }) => {
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = opts ? fs.createReadStream(filePath, opts) : fs.createReadStream(filePath);
    res.on('close', () => stream.destroy());
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
  };

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : NaN;
      let end = m[2] ? parseInt(m[2], 10) : NaN;
      if (Number.isNaN(start)) {
        // suffix range: bytes=-500
        const suffix = parseInt(m[2], 10);
        start = Math.max(0, size - suffix);
        end = size - 1;
      } else {
        if (Number.isNaN(end) || end >= size) end = size - 1;
      }
      if (start >= size || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', end - start + 1);
      pipeRange({ start, end });
      return;
    }
  }

  res.setHeader('Content-Length', size);
  pipeRange();
}
