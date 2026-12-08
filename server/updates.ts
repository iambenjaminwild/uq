// Self-update against the GitHub releases feed.
// Checkouts update via `git pull`; source-free deploys (Docker, copied trees)
// fall back to downloading the release tarball over the working tree.
// Either way: npm ci, vite build, then process.exit(0) so the supervisor
// (docker `restart: unless-stopped`, systemd, pm2) brings it back up.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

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

export async function checkUpdates(force = false): Promise<UpdateCheck> {
  if (!force && cached && Date.now() - cached.at < CHECK_TTL_MS) return cached.data;
  const current = currentVersion();
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': `ultraqueue/${current}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const r = (await res.json()) as Record<string, string>;
    const latest: ReleaseInfo = {
      tag: r.tag_name,
      name: r.name,
      publishedAt: r.published_at,
      notes: r.body ?? '',
      url: r.html_url,
      tarball: r.tarball_url,
    };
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
    job.version = rel.tag;

    if (fs.existsSync(path.join(repoRoot(), '.git'))) {
      await step('git pull', 'git', ['pull', '--ff-only']);
    } else {
      job.step = 'download';
      push(`downloading ${rel.tarball}`);
      const res = await fetch(rel.tarball);
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      const tmp = path.join(repoRoot(), '.uq-update.tgz');
      fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      await step('extract', 'tar', ['-xzf', tmp, '--strip-components=1', '-C', repoRoot()]);
      fs.rmSync(tmp, { force: true });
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
