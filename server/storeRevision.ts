import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Song } from './types.js';
import { upsertHeaderTag } from './usdb.js';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function describeChanges(before: string, after: string) {
  const tags = (text: string) => new Map([...text.matchAll(/^#([^:\r\n]+):(.*)$/gm)].map(m => [m[1].toUpperCase(), m[2]]));
  const old = tags(before), next = tags(after);
  const changes = [...new Set([...old.keys(), ...next.keys()])]
    .filter(k => old.get(k) !== next.get(k))
    .map(k => `#${k}: ${old.get(k) ?? '(missing)'} → ${next.get(k) ?? '(removed)'}`);
  const body = (text: string) => text.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  const a = body(before), b = body(after);
  const count = Math.max(a.length, b.length) - a.filter((line, i) => line === b[i]).length;
  if (count) changes.push(`${count} chart lines differ (notes, timing or lyrics)`);
  if (!changes.length && before !== after) changes.push('Formatting changed');
  return changes;
}

/** Compare against the downloaded source, not UQ's rewritten local media tags. */
export function storeRevision(file: string, song: Pick<Song, 'usdbId' | 'audio' | 'cover'>,
  remote: string, action: 'check' | 'upgrade' | 'replace', reviewed?: string) {
  const dir = path.dirname(file);
  const metadata = path.join(dir, '.ultraqueue-store.json');
  const raw = fs.readFileSync(metadata, 'utf8');
  const source = JSON.parse(raw);
  if (!song.usdbId || source.usdbId !== song.usdbId || source.chartFile !== path.basename(file) ||
      typeof source.sourceChart !== 'string' || hash(source.sourceChart) !== source.sourceHash)
    throw new Error('Missing or inconsistent Store history. Keep both instead.');
  if (!/^#TITLE:.+/im.test(remote) || !/^[:*FRG]\s+-?\d+\s+\d+/m.test(remote))
    throw new Error('No usable chart received from USDB');
  const local = fs.readFileSync(file);
  const edited = hash(local) !== source.installedHash;
  const changed = hash(remote) !== source.sourceHash;
  const revision = hash(hash(raw) + hash(local) + hash(remote));
  const changes = describeChanges(source.sourceChart, remote);
  if (action === 'check') return { changed, edited, revision, changes };
  if (reviewed !== revision) throw new Error('Chart changed since review. Check again.');
  if (action === 'upgrade' && !changed) throw new Error('No newer revision available');
  if (!song.audio) throw new Error('Missing local audio. Keep both to download a new copy.');

  let chart = upsertHeaderTag(remote, `#MP3:${song.audio}`);
  if (/^#AUDIO:/im.test(remote)) chart = upsertHeaderTag(chart, `#AUDIO:${song.audio}`);
  if (song.cover) chart = upsertHeaderTag(chart, `#COVER:${song.cover}`);
  const stamp = randomUUID();
  const preserved = edited && action === 'upgrade' ? `Studio edit ${stamp}.txt` : undefined;
  const backup = path.join(dir, preserved ?? `._uq-backup-${stamp}.bak`);
  const tmp = path.join(dir, `._uq-update-${stamp}`);
  const next = { ...source, sourceChart: remote, sourceHash: hash(remote), installedHash: hash(chart),
    downloadedAt: new Date().toISOString(), audioCheck: undefined };
  // Prepare both writes first. The original stays recoverable even across a host crash.
  try {
    fs.writeFileSync(tmp, chart, { flag: 'wx' });
    fs.writeFileSync(tmp + '.json', JSON.stringify(next, null, 1), { flag: 'wx' });
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp, file);
    try { fs.renameSync(tmp + '.json', metadata); }
    catch (error) { fs.renameSync(backup, file); throw error; }
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(tmp + '.json', { force: true });
  }
  return { changed: false, edited: false, revision: '', changes: [], preserved };
}
