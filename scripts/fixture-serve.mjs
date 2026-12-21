/** Persistent fixture server for manual/shot iteration on :18671.
 *  node scripts/fixture-serve.mjs   (run in background)
 *  Creates a small song library + data dir under /tmp/uq-fixture and
 *  serves web/dist. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.FIXTURE_PORT || 18671);
const DIR = '/tmp/uq-fixture';
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

const SONGS = [
  ['A-ha', 'Take On Me', 16], ['ABBA', 'Waterloo', 24], ['Arctic Monkeys', 'Do I Wanna Know', 210],
  ['Beyoncé', 'Halo', 300], ['Blur', 'Song 2', 20], ['Bon Jovi', 'Livin on a Prayer', 8],
  ['Coldplay', 'Yellow', 50], ['Daft Punk', 'Get Lucky', 185], ['Dua Lipa', 'Levitating', 330],
  ['Eagles', 'Hotel California', 40], ['Elton John', 'Tiny Dancer', 45], ['Fleetwood Mac', 'Dreams', 90],
  ['Gloria Gaynor', 'I Will Survive', 280], ['Whitney Houston', 'I Wanna Dance with Somebody', 320],
  ['Journey', 'Dont Stop Believin', 200], ['Madonna', 'Like a Prayer', 270], ['Queen', 'Bohemian Rhapsody', 290],
  ['Rick Astley', 'Never Gonna Give You Up', 10], ['Spice Girls', 'Wannabe', 340], ['The Killers', 'Mr Brightside', 0],
  ['Toto', 'Africa', 180], ['Wham', 'Wake Me Up Before You Go-Go', 30], ['Cyndi Lauper', 'Girls Just Want to Have Fun', 140],
  ['Backstreet Boys', 'I Want It That Way', 230],
];

async function makeLibrary(dir) {
  for (const [artist, title, hue] of SONGS) {
    const d = path.join(dir, `${artist} - ${title}`);
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(SILENCE, path.join(d, 'song.mp3'));
    fs.writeFileSync(path.join(d, `${artist} - ${title}.txt`),
      [`#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3', '#COVER:cover.jpg', '#BPM:300', '#GAP:0',
       ': 0 4 60 Hel', ': 4 4 62 lo', '- 8', 'E', ''].join('\n'));
    const svg = `<svg width="600" height="600"><rect width="600" height="600" fill="hsl(${hue},70%,45%)"/></svg>`;
    await sharp(Buffer.from(svg)).jpeg().toFile(path.join(d, 'cover.jpg'));
  }
}

const songs = path.join(DIR, 'songs');
if (!fs.existsSync(songs)) await makeLibrary(songs);
fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });

console.log(`[fixture] :${PORT} lib=${songs} web=${WEB}`);
const server = spawn('npx', ['tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, UQ_LIBRARY_DIRS: songs, UQ_DATA_DIR: path.join(DIR, 'data'),
         UQ_CONFIG_PATH: path.join(DIR, 'config.json'), UQ_WEB_DIR: WEB, UQ_PORT: String(PORT),
         UQ_RELAY_ENABLED: 'false', UQ_VERSION: 'fixture' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
process.on('SIGINT', () => { server.kill('SIGINT'); process.exit(0); });
process.on('SIGTERM', () => { server.kill('SIGTERM'); process.exit(0); });
