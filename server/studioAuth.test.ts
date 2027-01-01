import { describe, expect, it } from 'vitest';
import { createStudioAuthMiddleware, readStudioAuthConfig, studioAuthEnabled, type StudioAuthRequest } from './studioAuth.js';

function run(
  mw: ReturnType<typeof createStudioAuthMiddleware>,
  method: string,
  headers: Record<string, string> = {},
) {
  let statusCode = 200;
  let body: unknown;
  let nextCalled = false;
  const req = { method, headers } as unknown as StudioAuthRequest;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json(payload: unknown) { body = payload; return this; },
  } as unknown as Parameters<typeof mw>[1];
  mw(req, res, () => { nextCalled = true; });
  return { statusCode, body, nextCalled, role: req.studioRole };
}

describe('studioAuth', () => {
  it('passes through when neither token env var is set', () => {
    const cfg = readStudioAuthConfig({});
    expect(studioAuthEnabled(cfg)).toBe(false);
    const r = run(createStudioAuthMiddleware(cfg), 'POST');
    expect(r.nextCalled).toBe(true);
  });

  it('rejects missing or wrong tokens with 401', () => {
    const mw = createStudioAuthMiddleware({ editorToken: 'secret-edit', viewerToken: 'secret-view' });
    expect(run(mw, 'GET').statusCode).toBe(401);
    expect(run(mw, 'GET', { authorization: 'Bearer wrong' }).statusCode).toBe(401);
    expect(run(mw, 'GET', { 'x-studio-token': 'nope' }).statusCode).toBe(401);
  });

  it('grants editor full access via Bearer or x-studio-token', () => {
    const mw = createStudioAuthMiddleware({ editorToken: 'secret-edit' });
    const a = run(mw, 'GET', { authorization: 'Bearer secret-edit' });
    expect(a.nextCalled).toBe(true);
    expect(a.role).toBe('editor');
    const b = run(mw, 'DELETE', { 'x-studio-token': 'secret-edit' });
    expect(b.nextCalled).toBe(true);
    expect(b.role).toBe('editor');
  });

  it('restricts viewer token to read-only methods', () => {
    const mw = createStudioAuthMiddleware({ editorToken: 'edit', viewerToken: 'view' });
    const ok = run(mw, 'GET', { authorization: 'Bearer view' });
    expect(ok.nextCalled).toBe(true);
    expect(ok.role).toBe('viewer');
    const blocked = run(mw, 'PUT', { authorization: 'Bearer view' });
    expect(blocked.nextCalled).toBe(false);
    expect(blocked.statusCode).toBe(403);
  });

  it('enforces CSRF same-origin or x-uq-csrf header on cookie-authenticated mutations', () => {
    const mw = createStudioAuthMiddleware({ editorToken: 'edit' });
    expect(run(mw, 'GET', { cookie: 'uq_studio_token=edit' }).nextCalled).toBe(true);
    expect(run(mw, 'POST', { cookie: 'uq_studio_token=edit', host: 'nas:8484' }).statusCode).toBe(403);
    expect(run(mw, 'POST', { cookie: 'uq_studio_token=edit', host: 'nas:8484', origin: 'https://evil.example' }).statusCode).toBe(403);
    expect(run(mw, 'POST', { cookie: 'uq_studio_token=edit', host: 'nas:8484', origin: 'http://nas:8484' }).nextCalled).toBe(true);
    expect(run(mw, 'POST', { cookie: 'uq_studio_token=edit', host: 'nas:8484', 'x-uq-csrf': '1' }).nextCalled).toBe(true);
  });
});
