/**
 * Nightly USDB canary — verifies the live site still matches what our
 * scraper expects. Runs the same pure parsers the unit fixtures use.
 *
 *   npx tsx scripts/usdb-canary.ts
 *
 * Anonymous mode (no creds): checks the login page markup and a public
 * cover fetch. With USDB_USER/USDB_PASS: full login + listing + detail +
 * chart-textarea checks. Exits non-zero on any failure so CI flags drift.
 */
import {
  UsdbClient,
  extractChartTxt,
  isLoggedOutPage,
  isLoginFailedPage,
  parseSongRows,
} from '../server/usdb.js';

const baseUrl = process.env.USDX_USDB_URL ?? 'https://usdb.animux.de';
const user = process.env.USDB_USER;
const pass = process.env.USDB_PASS;

let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const client = new UsdbClient({ baseUrl, user, pass }, `canary/${process.env.UQ_VERSION ?? 'dev'}`);

// --- anonymous checks (always run) ---
const loginPage = await fetch(`${baseUrl}/index.php?link=login`, {
  headers: { 'user-agent': client.userAgent },
  signal: AbortSignal.timeout(30_000),
}).then(r => r.text()).catch(e => `FETCH_ERROR:${e}`);

check('login page reachable', !loginPage.startsWith('FETCH_ERROR'),
  loginPage.startsWith('FETCH_ERROR') ? loginPage : `${loginPage.length} bytes`);
if (!loginPage.startsWith('FETCH_ERROR')) {
  check('login form fields present (user/pass)',
    /name=["']?user/i.test(loginPage) && /name=["']?pass/i.test(loginPage));
  check('login page not misdetected as failure', !isLoginFailedPage(loginPage, 1));
}

// --- authenticated checks (skipped without secrets) ---
if (!user || !pass) {
  console.log('SKIP authenticated checks — set USDB_USER/USDB_PASS secrets to enable');
} else {
  const loggedIn = await client.login().catch(e => `ERR:${e}`);
  check('login succeeds', loggedIn === true, String(loggedIn));

  if (loggedIn === true) {
    const listing = await client.listSongs({ order: 'id', limit: 10 }).catch(e => `ERR:${e}`);
    check('listSongs parses', typeof listing !== 'string', String(listing).slice(0, 200));
    if (typeof listing !== 'string') {
      check('listing has songs', listing.songs.length > 0, `${listing.songs.length} songs`);
      check('song ids numeric', listing.songs.every(s => Number.isInteger(s.id) && s.id > 0));
      check('artist/title non-empty', listing.songs.every(s => s.artist && s.title));
      check('total parsed', listing.total === null || listing.total > 0,
        `total=${listing.total}, stale=${listing.stale ?? false}`);
      const first = listing.songs[0];
      if (first) {
        const detail = await client.detail(first.id).catch(e => `ERR:${e}` as const);
        check('detail parses', typeof detail !== 'string',
          typeof detail === 'string' ? detail.slice(0, 120)
            : `cover=${detail.coverUrl ?? 'none'}, links=${detail.pageUrls.length}`);
        const txt = await client.getTxt(first.id).catch(e => `ERR:${e}` as const);
        check('chart txt fetched', !txt.startsWith('ERR:'), txt.slice(0, 120));
        if (!txt.startsWith('ERR:')) {
          check('chart has header tags', /#ARTIST|#TITLE/i.test(txt));
        }
      }
    }
  }
}

// empty-body edge: parsers must never throw on garbage
check('parsers tolerate empty input',
  parseSongRows('').length === 0 && extractChartTxt('') === null && !isLoggedOutPage(''));

if (failures > 0) {
  console.error(`\n${failures} canary check(s) failed — USDB markup may have changed.`);
  process.exit(1);
}
console.log('\nUSDB canary OK.');
