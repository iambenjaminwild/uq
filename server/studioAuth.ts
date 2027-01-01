import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type StudioRole = 'editor' | 'viewer';

export interface StudioAuthConfig {
  editorToken?: string;
  viewerToken?: string;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

export function readStudioAuthConfig(env: NodeJS.ProcessEnv = process.env): StudioAuthConfig {
  const editorToken = env.UQ_STUDIO_TOKEN?.trim() || undefined;
  const viewerToken = env.UQ_STUDIO_READONLY_TOKEN?.trim() || undefined;
  return { editorToken, viewerToken };
}

export function studioAuthEnabled(cfg: StudioAuthConfig): boolean {
  return Boolean(cfg.editorToken || cfg.viewerToken);
}

function extractToken(req: Pick<Request, 'headers'>): { token: string; viaCookie: boolean } | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return { token, viaCookie: false };
  }
  const hdr = req.headers['x-studio-token'];
  if (typeof hdr === 'string' && hdr.trim()) {
    return { token: hdr.trim(), viaCookie: false };
  }
  const cookie = parseCookie(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined, 'uq_studio_token');
  if (cookie) return { token: cookie, viaCookie: true };
  return null;
}

function sameOrigin(req: Pick<Request, 'headers'>): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== 'string' || typeof host !== 'string') return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export interface StudioAuthRequest extends Request {
  studioRole?: StudioRole;
}

/** Opt-in access-control middleware for `/api/studio/*`.
 *  Strictly disabled (pass-through) when neither UQ_STUDIO_TOKEN nor
 *  UQ_STUDIO_READONLY_TOKEN is set so localhost usage stays unchanged. */
export function createStudioAuthMiddleware(cfg: StudioAuthConfig = readStudioAuthConfig()) {
  return (req: StudioAuthRequest, res: Response, next: NextFunction): void => {
    if (!studioAuthEnabled(cfg)) {
      next();
      return;
    }
    const found = extractToken(req);
    if (!found) {
      res.status(401).json({ error: 'Studio authentication required' });
      return;
    }
    let role: StudioRole | null = null;
    if (cfg.editorToken && safeEqual(found.token, cfg.editorToken)) role = 'editor';
    else if (cfg.viewerToken && safeEqual(found.token, cfg.viewerToken)) role = 'viewer';

    if (!role) {
      res.status(401).json({ error: 'Invalid Studio token' });
      return;
    }
    req.studioRole = role;

    const method = (req.method || 'GET').toUpperCase();
    if (!SAFE_METHODS.has(method)) {
      if (role !== 'editor') {
        res.status(403).json({ error: 'Studio read-only token cannot modify data', role });
        return;
      }
      if (found.viaCookie) {
        const csrfHeader = req.headers['x-uq-csrf'];
        const hasCsrfHeader = typeof csrfHeader === 'string' && csrfHeader.trim().length > 0;
        if (!hasCsrfHeader && !sameOrigin(req)) {
          res.status(403).json({ error: 'CSRF check failed for cookie-authenticated Studio request' });
          return;
        }
      }
    }
    next();
  };
}
