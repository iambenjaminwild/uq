// Self-update against the GitHub releases feed.
// Checkouts update via `git pull`; source-free deploys (Docker, copied trees)
// fall back to downloading the release tarball over the working tree.
// Either way: npm ci, vite build, then process.exit(0) so the supervisor
// (docker `restart: unless-stopped`, systemd, pm2) brings it back up.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeJsonAtomic } from './atomicWrite.js';

const run = promisify(execFile);

export const REPO = 'iambenjaminwild/uq';
export const REPO_URL = `https://github.com/${REPO}`;
const CHECK_TTL_MS = 10 * 60 * 1000;

export interface ReleaseInfo {
  tag: string;
  name: string;
  publishedAt: string;
  notes: string;
  url: string;
  tarball: string;
}

export interface UpdateCheck {
  current: string;
  latest: ReleaseInfo | null;
  upToDate: boolean;
  checkedAt: number;
  error?: string;
}

export type UpdateJobState = 'idle' | 'running' | 'needs-restart' | 'error';
export interface UpdateJob {
  state: UpdateJobState;
  step: string;
  version?: string;
  log: string[];
  error?: string;
  startedAt: number | null;
}

let cached: { at: number; data: UpdateCheck } | null = null;
const job: UpdateJob = { state: 'idle', step: '', log: [], startedAt: null };

const repoRoot = () => process.cwd();

export function currentVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot(), 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const nums = (v: string) => v.trim().replace(/^v/i, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
function isNewer(latest: string, current: string) {
  const a = nums(latest), b = nums(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

function archiveTarballUrl(tag: string): string {
  return `https://github.com/${REPO}/archive/refs/tags/${encodeURIComponent(tag)}.tar.gz`;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripHtmlToNotes(html: string): string {
  return html
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Rate-limit-free fallback using GitHub's public Atom feed & /releases/latest redirect. */
async function fetchReleaseFallback(current: string): Promise<ReleaseInfo> {
  const ua = { 'User-Agent': `ultraqueue/${current}` };

  // 1. Public Atom feed (includes tag, title, date, and release notes; no API rate limit)
  try {
    const atomRes = await fetch(`https://github.com/${REPO}/releases.atom`, {
      headers: { ...ua, Accept: 'application/atom+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(12_000),
    });
    if (atomRes.ok) {
      const xml = await atomRes.text();
      const entry = /<entry>([\s\S]*?)<\/entry>/i.exec(xml)?.[1];
      if (entry) {
        const href = /<link[^>]+href="([^"]+)"/i.exec(entry)?.[1] ?? '';
        const tagFromHref = /\/releases\/tag\/([^/?#"]+)/i.exec(href)?.[1];
        const titleRaw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry)?.[1] ?? '';
        const updatedRaw = /<updated>([\s\S]*?)<\/updated>/i.exec(entry)?.[1] ?? '';
        const contentRaw = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(entry)?.[1] ?? '';
        const tag = decodeURIComponent(tagFromHref || '').trim();
        if (tag) {
          return {
            tag,
            name: decodeXmlEntities(titleRaw).trim() || tag,
            publishedAt: updatedRaw.trim() || new Date().toISOString(),
            notes: stripHtmlToNotes(decodeXmlEntities(contentRaw)),
            url: href || `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
            tarball: archiveTarballUrl(tag),
          };
        }
      }
    }
  } catch { /* fall through to redirect check */ }

  // 2. Direct /releases/latest redirect (also no API rate limit)
  const redir = await fetch(`https://github.com/${REPO}/releases/latest`, {
    headers: ua,
    redirect: 'follow',
    signal: AbortSignal.timeout(12_000),
  });
  if (!redir.ok) throw new Error(`GitHub releases HTTP ${redir.status}`);
  const m = /\/releases\/tag\/([^/?#]+)/i.exec(redir.url);
  if (!m) throw new Error('Could not determine latest release tag from GitHub');
  const tag = decodeURIComponent(m[1]).trim();
  return {
    tag,
    name: tag,
    publishedAt: new Date().toISOString(),
    notes: '',
    url: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
    tarball: archiveTarballUrl(tag),
  };
}

export async function checkUpdates(force = false): Promise<UpdateCheck> {
  if (!force && cached && Date.now() - cached.at < CHECK_TTL_MS) return cached.data;
  const current = currentVersion();
  try {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
    const headers: Record<string, string> = {
      'User-Agent': `ultraqueue/${current}`,
      Accept: 'application/vnd.github+json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    let latest: ReleaseInfo | null = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const r = (await res.json()) as Record<string, string>;
        const tag = r.tag_name;
        if (tag) {
          latest = {
            tag,
            name: r.name || tag,
            publishedAt: r.published_at || new Date().toISOString(),
            notes: r.body ?? '',
            url: r.html_url || `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
            // Always use direct github.com archive URL so tarball downloads never hit API rate limits
            tarball: archiveTarballUrl(tag),
          };
        }
      }
    } catch { /* fall back below */ }

    if (!latest) {
      latest = await fetchReleaseFallback(current);
    }

    const data: UpdateCheck = { current, latest, upToDate: !isNewer(latest.tag, current), checkedAt: Date.now() };
    cached = { at: Date.now(), data };
    return data;
  } catch (e) {
    return {
      ...(cached?.data ?? { current, latest: null, upToDate: true, checkedAt: Date.now() }),
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export const updateJob = () => job;

const push = (line: string) => {
  job.log.push(line);
  if (job.log.length > 200) job.log.shift();
};

async function step(name: string, file: string, args: string[]) {
  job.step = name;
  push(`$ ${file} ${args.join(' ')}`);
  const { stdout, stderr } = await run(file, args, {
    cwd: repoRoot(),
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: 'true' },
  });
  for (const line of (stdout + '\n' + stderr).split('\n').map(l => l.trim()).filter(Boolean).slice(-8))
    push(line);
}

/* --------------------------- update rollback ---------------------------- */

interface RollbackPoint { version: string; tag: string; sha?: string; at: number }

// Lives in the repo root so it survives git checkouts AND tarball overlays —
// both update paths leave unknown files alone.
const rollbackPath = () => path.join(repoRoot(), '.uq-rollback.json');

export interface RollbackInfo {
  available: boolean;
  sha?: string;
  tag?: string;
  version?: string;
  at?: number;
  reason?: string;
}

export function rollbackInfo(): RollbackInfo {
  let point: RollbackPoint | null = null;
  try {
    const p = JSON.parse(fs.readFileSync(rollbackPath(), 'utf8')) as Partial<RollbackPoint>;
    // legacy points have no tag — derive from the version (v0.12.0-style tags)
    if (p?.version) point = { tag: `v${p.version}`, ...p } as RollbackPoint;
  } catch { /* no snapshot yet */ }
  if (!point) return { available: false, reason: 'No pre-update snapshot yet — install one update first.' };
  return { available: true, sha: point.sha, tag: point.tag, version: point.version, at: point.at };
}

async function recordRollbackPoint(): Promise<void> {
  try {
    const version = currentVersion();
    let sha: string | undefined;
    try {
      const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd: repoRoot() });
      sha = stdout.trim();
    } catch { /* non-git install — the tag tarball path still rolls back */ }
    const point: RollbackPoint = { sha, version, tag: `v${version}`, at: Date.now() };
    writeJsonAtomic(rollbackPath(), point);
  } catch { /* unwritable tree — rollback won't be offered */ }
}

/** Download a release tarball and overlay it on the working tree. */
async function overlayRelease(tarball: string) {
  job.step = 'download';
  push(`downloading ${tarball}`);
  const res = await fetch(tarball);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const tmp = path.join(repoRoot(), '.uq-update.tgz');
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  await step('extract', 'tar', ['-xzf', tmp, '--strip-components=1', '-C', repoRoot()]);
  fs.rmSync(tmp, { force: true });
}

export async function rollbackUpdate(): Promise<{ started: boolean; error?: string }> {
  if (job.state === 'running') return { started: false, error: 'already-running' };
  const info = rollbackInfo();
  if (!info.available || !info.sha) return { started: false, error: info.reason ?? 'no restore point' };
  job.state = 'running';
  job.step = 'starting';
  job.log = [];
  job.error = undefined;
  job.version = info.version;
  job.startedAt = Date.now();
  try {
    push(`rolling back to ${info.version ?? info.sha?.slice(0, 7) ?? 'previous release'}`);
    if (info.sha && fs.existsSync(path.join(repoRoot(), '.git'))) {
      await step('git reset', 'git', ['reset', '--hard', info.sha]);
    } else if (info.tag) {
      // Docker / tarball installs have no git checkout — overlay the previous
      // release tarball instead (same path installUpdate takes).
      await overlayRelease(archiveTarballUrl(info.tag));
    } else {
      throw new Error('snapshot has no sha or release tag to restore');
    }
    await step('installing dependencies', 'npm', ['ci', '--include=dev']);
    await step('building web app', 'npm', ['run', 'build']);
    job.state = 'needs-restart';
    job.step = 'restart';
    push(`rolled back to ${job.version} — restarting…`);
    setTimeout(() => process.exit(0), 1500);
    return { started: true };
  } catch (e) {
    job.state = 'error';
    job.error = e instanceof Error ? e.message : String(e);
    push(`ERROR: ${job.error}`);
    return { started: false, error: job.error };
  }
}

export async function installUpdate(): Promise<{ started: boolean; error?: string }> {
  if (job.state === 'running') return { started: false, error: 'already-running' };
  job.state = 'running';
  job.step = 'starting';
  job.log = [];
  job.error = undefined;
  job.startedAt = Date.now();
  try {
    const check = await checkUpdates(true);
    const rel = check.latest;
    if (!rel) throw new Error('no release info from GitHub');
    job.version = rel.tag.replace(/^v/, '');

    // snapshot where we are NOW so the backup tab can roll this update back
    await recordRollbackPoint();

    if (fs.existsSync(path.join(repoRoot(), '.git'))) {
      await step('git pull', 'git', ['pull', '--ff-only']);
    } else {
      await overlayRelease(rel.tarball);
    }

    // --include=dev: vite/tsc are devDeps but the build needs them, and
    // containers run with NODE_ENV=production which would silently skip them
    await step('installing dependencies', 'npm', ['ci', '--include=dev']);
    await step('building web app', 'npm', ['run', 'build']);

    job.state = 'needs-restart';
    job.step = 'restart';
    push(`updated to ${rel.tag} — restarting…`);
    // Give the HTTP response a moment to flush, then let the supervisor restart us.
    setTimeout(() => process.exit(0), 1500);
    return { started: true };
  } catch (e) {
    job.state = 'error';
    job.error = e instanceof Error ? e.message : String(e);
    push(`ERROR: ${job.error}`);
    return { started: false, error: job.error };
  }
}
