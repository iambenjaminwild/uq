#!/usr/bin/env node
/** Generates landing/roadmap.html from ROADMAP.md — runs in the docs deploy
 *  workflow so the public board always tracks the file; run by hand after
 *  adding a page. Writes to stdout or the path in argv[2]. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const md = readFileSync(join(ROOT, 'ROADMAP.md'), 'utf8');

/* ---- ROADMAP.md → model (mirrors web/src/roadmapMd.ts) ---- */
const stripMd = s => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1')
  .replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
const shippedTag = s => { const m = /Shipped\s+v?([\d.]+)/i.exec(s); return m ? `v${m[1]}` : undefined; };

function parse(src) {
  const doc = { title: 'Roadmap', sections: [] };
  let sec = null, item = null;
  const tail = b => {
    if (!sec) sec = { title: 'General', blocks: [] };
    const last = sec.blocks[sec.blocks.length - 1];
    if (last && last.type === b.type) return last;
    sec.blocks.push(b); return b;
  };
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^# /.test(line)) { doc.title = stripMd(line.slice(2)); continue; }
    if (/^## /.test(line)) { sec = { title: stripMd(line.slice(3)), blocks: [] }; doc.sections.push(sec); item = null; continue; }
    if (/^### /.test(line)) { if (!sec) sec = { title: 'General', blocks: [] }; sec.blocks.push({ type: 'group', title: stripMd(line.slice(4)) }); item = null; continue; }
    if (!line.trim()) { item = null; continue; }
    const cb = /^- \[([ xX])\]/.exec(line);
    if (cb) {
      const text = line.slice(line.indexOf(']') + 1).trim();
      item = { text, done: cb[1] !== ' ', subs: [], shipped: shippedTag(text) };
      tail({ type: 'items', items: [] }).items.push(item); continue;
    }
    const sub = /^\s{2,}- \s*(.*)$/.exec(raw);
    if (sub && item) { item.subs.push(sub[1].trim()); continue; }
    if (/^\|.*\|$/.test(line)) {
      const cells = line.slice(1, -1).split('|').map(c => c.trim());
      if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
      tail({ type: 'table', rows: [] }).rows.push(cells); item = null; continue;
    }
    if (/^\*\*[^*]+\*\*/.test(line) && !line.startsWith('- ')) {
      if (!sec) sec = { title: 'General', blocks: [] };
      sec.blocks.push({ type: 'group', title: stripMd(line) }); item = null; continue;
    }
    tail({ type: 'prose', lines: [] }).lines.push(line); item = null;
  }
  return doc;
}

/* ---- inline markdown → HTML ---- */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inl = s => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\*([^*]+)\*/g, '<em>$1</em>')
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');

const doc = parse(md);
let open = 0, done = 0;
for (const s of doc.sections) for (const b of s.blocks) if (b.type === 'items')
  for (const i of b.items) (i.done ? done++ : open++);

const card = i => `
      <li class="card${i.done ? ' done' : ''}">
        <span class="tick" aria-hidden="true">${i.done ? '<i class="bi bi-check-lg"></i>' : ''}</span>
        <span class="card-body">${inl(i.text)}
          ${i.subs.length ? `<ul class="subs">${i.subs.map(s => `<li>${inl(s)}</li>`).join('')}</ul>` : ''}
        </span>
        ${i.shipped ? `<span class="tag">${i.shipped}</span>` : ''}
      </li>`;

const cols = doc.sections.map(s => {
  const items = s.blocks.flatMap(b => b.type === 'items' ? b.items : []);
  const n = items.filter(i => i.done).length;
  const inner = s.blocks.map(b => {
    if (b.type === 'group') return `<h3 class="grp">${inl(b.title)}</h3>`;
    if (b.type === 'prose') return b.lines.map(l => `<p class="prose">${inl(l)}</p>`).join('\n');
    if (b.type === 'table') return `<table>${b.rows.map((r, ri) =>
      `<tr>${r.map(c => ri === 0 ? `<th>${inl(c)}</th>` : `<td>${inl(c)}</td>`).join('')}</tr>`).join('')}</table>`;
    return `<ul class="cards">${b.items.map(card).join('')}</ul>`;
  }).join('\n');
  return `    <section class="col">
      <h2>${inl(s.title)}<span class="n">${n}/${items.length}</span></h2>
      <div class="bar"><span style="width:${items.length ? Math.round(100 * n / items.length) : 0}%"></span></div>
${inner}
    </section>`;
}).join('\n');

const today = new Date().toISOString().slice(0, 10);

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Roadmap — UltraQueue</title>
<meta name="description" content="What shipped and what's next for UltraQueue — generated from ROADMAP.md in the repo.">
<link rel="canonical" href="https://ultraqueue.benjaminwild.co.uk/roadmap.html">
<meta name="theme-color" content="#0c0913" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#faf8fe" media="(prefers-color-scheme: light)">
<meta name="robots" content="index, follow">
<meta name="author" content="iambenjaminwild">
<meta property="og:type" content="website">
<meta property="og:site_name" content="UltraQueue">
<meta property="og:title" content="UltraQueue roadmap">
<meta property="og:description" content="What shipped and what's next — generated from ROADMAP.md.">
<meta property="og:url" content="https://ultraqueue.benjaminwild.co.uk/roadmap.html">
<meta property="og:image" content="https://ultraqueue.benjaminwild.co.uk/social-preview.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
  :root {
    --bg: #0c0913; --bg-2: #130f1f; --card: #181126; --card-2: #201637;
    --line: #2d2249; --text: #f4f0fd; --muted: #a99ecb;
    --accent: #ed29b5; --accent-2: #7100e8; --good: #34d399; --warn: #f0b469;
    --nav-bg: rgba(12,9,19,.72); --shadow: 0 18px 50px rgba(0,0,0,.45);
    --code-bg: #150f20; color-scheme: dark;
  }
  [data-theme="light"] {
    --bg: #faf8fe; --bg-2: #f1edfc; --card: #ffffff; --card-2: #f3eefb;
    --line: #e2d9f2; --text: #171021; --muted: #5e547d;
    --nav-bg: rgba(250,248,254,.72); --shadow: 0 18px 45px rgba(60,30,110,.14);
    --code-bg: #f3eefb; color-scheme: light;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
         background: var(--bg); color: var(--text); line-height: 1.6; }
  a { color: var(--accent); }
  code { background: var(--code-bg); border: 1px solid var(--line); border-radius: 6px;
         padding: 1px 6px; font-size: .88em; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .wrap { max-width: 1400px; margin: 0 auto; padding: 0 24px; }
  .site-nav { position: sticky; top: 0; z-index: 50; background: var(--nav-bg);
              backdrop-filter: blur(14px); border-bottom: 1px solid var(--line); }
  .site-nav .wrap { display: flex; align-items: center; justify-content: space-between; height: 62px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; text-decoration: none; color: var(--text); }
  .brand .brand-mark { font-weight: 900; font-size: 16px; letter-spacing: .04em; line-height: 1;
    padding: 7px 12px; color: #fff;
    background: linear-gradient(110deg, var(--accent) 0%, #a900e8 55%, var(--accent-2) 100%);
    clip-path: polygon(7px 0, 100% 0, calc(100% - 7px) 100%, 0 100%); }
  .nav-links { display: flex; align-items: center; gap: 18px; }
  .nav-links > a { color: var(--muted); text-decoration: none; font-size: 14.5px; }
  .nav-links > a:hover { color: var(--text); }
  .btn { display: inline-flex; align-items: center; gap: 8px; padding: 9px 18px; border-radius: 10px;
         font-weight: 600; font-size: 14px; text-decoration: none; border: 1px solid var(--line); color: var(--text); }
  .btn-primary { background: linear-gradient(120deg, var(--accent), var(--accent-2)); color: #fff; border: none; }
  .theme-btn, .burger { background: none; border: 1px solid var(--line); border-radius: 10px; color: var(--muted);
    width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
  .burger { display: none; }
  .scrim { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 60; opacity: 0; pointer-events: none; transition: opacity .2s; }
  .scrim.on { opacity: 1; pointer-events: auto; }
  .drawer { position: fixed; top: 0; right: 0; bottom: 0; width: 280px; z-index: 70;
    background: var(--bg-2); border-left: 1px solid var(--line); transform: translateX(100%); transition: transform .25s;
    display: flex; flex-direction: column; }
  .drawer.on { transform: none; }
  .d-head { display: flex; justify-content: flex-end; padding: 12px; }
  .d-close { background: none; border: 1px solid var(--line); border-radius: 10px; color: var(--muted); width: 38px; height: 38px; cursor: pointer; }
  .d-links { display: flex; flex-direction: column; padding: 8px 16px; gap: 4px; }
  .d-links a, .d-theme { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 10px;
    color: var(--text); text-decoration: none; font-size: 15px; background: none; border: none; cursor: pointer; }
  .d-links a:hover { background: var(--card); }
  .d-theme { width: 100%; text-align: left; font-size: 15px; }
  .d-foot { margin-top: auto; padding: 16px; font-size: 12.5px; color: var(--muted); border-top: 1px solid var(--line); }

  .hero { padding: 56px 0 10px; }
  .eyebrow { display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase;
    color: var(--accent); margin-bottom: 10px; }
  .hero h1 { font-size: clamp(30px, 5vw, 46px); line-height: 1.1; letter-spacing: -1px; }
  .hero .grad { background: linear-gradient(110deg, var(--accent), #a900e8 60%, var(--accent-2));
    -webkit-background-clip: text; background-clip: text; color: transparent; }
  .hero .sub { color: var(--muted); max-width: 640px; margin-top: 12px; font-size: 15.5px; }
  .stats { display: flex; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
  .stat { padding: 5px 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--card); font-size: 13px; }
  .stat b { color: var(--text); }
  .stat.open b { color: var(--warn); } .stat.done b { color: var(--good); }
  .gen { font-size: 12px; color: var(--muted); margin-top: 10px; }
  .gen a { color: var(--muted); }

  .board { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px;
    padding: 26px 0 50px; align-items: start; }
  .col { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px 16px 12px; }
  .col > h2 { font-size: 15px; display: flex; justify-content: space-between; align-items: baseline; letter-spacing: .01em; }
  .col > h2 .n { font-size: 11.5px; color: var(--muted); font-weight: 500; }
  .bar { height: 4px; border-radius: 2px; background: var(--card-2); margin: 8px 0 4px; overflow: hidden; }
  .bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--good), var(--accent)); }
  .grp { font-size: 12px; font-weight: 700; color: var(--accent); margin: 14px 0 6px; }
  .prose { font-size: 12.5px; color: var(--muted); margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .cards { list-style: none; display: flex; flex-direction: column; gap: 7px; margin: 8px 0; }
  .card { display: flex; gap: 9px; align-items: flex-start; background: var(--card-2);
    border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; font-size: 13px; line-height: 1.5; }
  .card.done { opacity: .58; }
  .card.done .card-body { text-decoration: line-through; text-decoration-color: var(--muted); }
  .tick { flex: 0 0 15px; height: 15px; margin-top: 2px; border: 1.5px solid var(--muted); border-radius: 4px;
    display: inline-flex; align-items: center; justify-content: center; font-size: 10px; color: var(--good); }
  .card.done .tick { border-color: var(--good); background: rgba(52,211,153,.14); }
  .card-body { flex: 1; min-width: 0; }
  .subs { list-style: none; margin-top: 5px; padding-left: 10px; border-left: 2px solid var(--line);
    font-size: 12px; color: var(--muted); }
  .subs li { margin: 3px 0; }
  .tag { flex-shrink: 0; font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 999px;
    background: rgba(52,211,153,.16); color: var(--good); margin-top: 1px; }

  footer { border-top: 1px solid var(--line); padding: 50px 0 30px; color: var(--muted); font-size: 13.5px; }
  .foot { display: flex; justify-content: space-between; gap: 40px; flex-wrap: wrap; }
  .foot-brand { max-width: 280px; }
  .foot-brand p { margin: 10px 0 14px; font-size: 13.5px; }
  .foot-brand .btn { margin-top: 4px; }
  .foot-gh { display: inline-flex; width: 34px; height: 34px; align-items: center; justify-content: center;
    border: 1px solid var(--line); border-radius: 10px; color: var(--muted); font-size: 17px; margin-right: 8px; }
  .foot-cols { display: flex; gap: 56px; flex-wrap: wrap; }
  .foot-cols h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .1em; color: var(--text); margin-bottom: 10px; }
  .foot-cols a, .flink { display: block; color: var(--muted); text-decoration: none; margin: 6px 0; font-size: 13.5px;
    background: none; border: none; padding: 0; cursor: pointer; font-family: inherit; }
  .foot-cols a:hover, .flink:hover { color: var(--text); }
  .foot-base { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px;
    border-top: 1px solid var(--line); margin-top: 38px; padding-top: 20px; font-size: 12.5px; }
  .foot-base a { color: var(--muted); text-decoration: none; margin-left: 14px; }
  .foot-base a:hover { color: var(--text); }
  .foot-base .ver i { color: var(--accent); }

  @media (max-width: 860px) {
    .nav-links > a, .nav-links > .theme-btn, .nav-links > .btn { display: none; }
    .burger { display: inline-flex; }
    .board { grid-template-columns: 1fr; }
    .foot { flex-direction: column; gap: 24px; }
    .foot-base a { margin-left: 0; margin-right: 14px; }
  }
</style>
</head>
<body>
<nav class="site-nav">
  <div class="wrap">
    <a class="brand" href="./"><span class="brand-mark">UQ</span><span class="brand-name">UltraQueue</span></a>
    <div class="nav-links">
      <a href="./">Home</a>
      <a href="uq.html">About</a>
      <a href="studio.html">Studio</a>
      <a href="/docs/">Docs</a>
      <a href="support.html">Support</a>
      <a href="https://play.benjaminwild.co.uk/" rel="noopener">Play Now</a>
      <button class="theme-btn" id="themeBtn" aria-label="Toggle dark / light mode" title="Toggle dark / light mode"><i class="bi bi-moon-fill"></i></button>
      <a class="btn btn-primary" href="download.html">Download</a>
      <button class="burger" id="burger" aria-label="Open menu" title="Menu"><i class="bi bi-list"></i></button>
    </div>
  </div>
</nav>

<div class="scrim" id="scrim"></div>
<aside class="drawer" id="drawer" aria-hidden="true">
  <div class="d-head">
    <button class="d-close" id="drawerClose" aria-label="Close menu"><i class="bi bi-x-lg"></i></button>
  </div>
  <nav class="d-links">
    <a href="./"><i class="bi bi-house"></i>Home</a>
    <a href="./#stage"><i class="bi bi-tv"></i>UQ Stage</a>
    <a href="studio.html"><i class="bi bi-soundwave"></i>Studio</a>
    <a href="uq.html"><i class="bi bi-info-circle"></i>About</a>
    <a href="support.html"><i class="bi bi-life-preserver"></i>Support</a>
    <a href="/docs/"><i class="bi bi-book"></i>Documentation</a>
    <a href="https://play.benjaminwild.co.uk/" rel="noopener"><i class="bi bi-controller"></i>Play Now</a>
    <button class="d-theme" id="themeBtnMobile" aria-label="Toggle dark / light mode"><i class="bi bi-moon-fill"></i><span>Dark mode</span></button>
  </nav>
  <div class="d-foot">UltraQueue · <a href="https://github.com/iambenjaminwild/uq/releases/latest">Latest release</a> · MIT licensed</div>
</aside>

<header class="hero">
  <div class="wrap">
    <span class="eyebrow">Where it's heading</span>
    <h1>The <span class="grad">roadmap</span></h1>
    <p class="sub">What shipped and what's next for UltraQueue — karaoke stage, Studio chart editor,
      UQ Play and the plumbing underneath. Items land in batches; checked cards are done.</p>
    <div class="stats">
      <span class="stat done"><b>${done}</b> shipped</span>
      <span class="stat open"><b>${open}</b> open</span>
      <span class="stat"><b>${open + done}</b> total</span>
    </div>
    <p class="gen">Generated ${today} from
      <a href="https://github.com/iambenjaminwild/uq/blob/main/ROADMAP.md">ROADMAP.md</a> — no second source of truth.</p>
  </div>
</header>

<main class="wrap">
  <div class="board">
${cols}
  </div>
</main>

<footer>
  <div class="wrap foot">
    <div class="foot-brand">
      <a class="brand" href="./"><span class="brand-mark">UQ</span><span class="brand-name">UltraQueue</span></a>
      <p>Self-hosted karaoke parties — on every phone in the room.</p>
      <a class="foot-gh" href="https://github.com/iambenjaminwild/uq" aria-label="UltraQueue on GitHub" title="GitHub"><i class="bi bi-github"></i></a>
      <a class="btn btn-primary" href="download.html"><i class="bi bi-download"></i>Download UQ Stage</a>
    </div>
    <div class="foot-cols">
      <div>
        <h4>Product</h4>
        <a href="./#stage">UQ Stage</a>
        <a href="download.html">Download</a>
        <a href="https://github.com/iambenjaminwild/uq/releases">Releases</a>
        <a href="https://github.com/iambenjaminwild/uq">GitHub</a>
      </div>
      <div>
        <h4>Docs &amp; help</h4>
        <a href="/docs/">Documentation</a>
        <a href="/docs/guide/stage/">UQ Stage guide</a>
        <a href="/docs/guide/online-join/">Online join</a>
        <a href="support.html">Support</a>
      </div>
      <div>
        <h4>Project</h4>
        <a href="uq.html">About</a>
        <a href="roadmap.html">Roadmap</a>
        <a href="https://github.com/iambenjaminwild/uq/blob/main/LICENSE">License</a>
        <a href="https://github.com/iambenjaminwild/uq/blob/main/CONTACT.md">Contact</a>
      </div>
    </div>
  </div>
  <div class="wrap foot-base">
    <span class="ver"><i class="bi bi-tag-fill"></i> © 2026 <a href="https://github.com/iambenjaminwild" style="color:var(--text);font-weight:600">@iambenjaminwild</a> · MIT licensed</span>
    <span>
      <a href="https://github.com/iambenjaminwild/uq/releases/latest">Latest release</a>
      <a href="/docs/licensing/">Licensing</a>
      <a href="privacy.html">Privacy</a>
      <a href="https://github.com/iambenjaminwild/uq/blob/main/CODE_OF_CONDUCT.md">Conduct</a>
    </span>
  </div>
</footer>

<script src="theme.js"></script>
<script>
  var drawer = document.getElementById('drawer'), scrim = document.getElementById('scrim');
  var burger = document.getElementById('burger'), dclose = document.getElementById('drawerClose');
  function setDrawer(on) { drawer.classList.toggle('on', on); scrim.classList.toggle('on', on); drawer.setAttribute('aria-hidden', String(!on)); }
  burger.addEventListener('click', function () { setDrawer(true); });
  dclose.addEventListener('click', function () { setDrawer(false); });
  scrim.addEventListener('click', function () { setDrawer(false); });
</script>
</body>
</html>
`;

const out = process.argv[2] || join(ROOT, 'landing', 'roadmap.html');
writeFileSync(out, html);
console.log(`roadmap page → ${out} (${done} shipped / ${open} open)`);
