#!/usr/bin/env node
/** Generates landing/roadmap.html from ROADMAP.md — runs in the docs deploy
 *  workflow so the public board always tracks the file; run by hand after
 *  adding a page. Writes to stdout or the path in argv[2].
 *  Chrome (nav/drawer/footer/cookie) mirrors landing/index.html. */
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
      item = { text, done: cb[1] !== ' ', subs: [], shipped: shippedTag(text), public: undefined };
      tail({ type: 'items', items: [] }).items.push(item); continue;
    }
    const sub = /^\s{2,}- \s*(.*)$/.exec(raw);
    if (sub && item) {
      const t = sub[1].trim();
      const pub = /^public:\s*(.+)$/i.exec(t);
      if (pub) { item.public = pub[1].trim(); continue; }
      if (/^internal:/i.test(t)) { item.internal = true; continue; }
      item.subs.push(t);
      continue;
    }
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
// The standing-backlog section stays in ROADMAP.md for the repo but isn't
// part of the public board.
const PUBLIC_SECTIONS = doc.sections.filter(s => !/^standing backlog/i.test(s.title));
let open = 0, done = 0;
for (const s of PUBLIC_SECTIONS) for (const b of s.blocks) if (b.type === 'items')
  for (const i of b.items) if (!i.internal) (i.done ? done++ : open++);

const leadSplit = t => {
  const m = /^\*\*([^*]+)\*\*[.:]?\s*(.*)$/.exec(t);
  return m ? { lead: m[1].trim(), rest: m[2].trim() } : { lead: null, rest: t };
};
// Public cards stay short: title + the `public:` one-liner (or a trimmed first
// sentence when no public line exists). Internal notes + sub-bullets never
// reach the page — they carry file paths and internals users shouldn't see.
const trimDetail = s => {
  const first = s.split(/(?<=[.!?])\s+/)[0] ?? s;
  return first.length > 160 ? first.slice(0, 157).trimEnd() + '…' : first;
};
const card = i => {
  const { lead, rest } = leadSplit(i.text);
  const detail = i.public !== undefined ? i.public : trimDetail(rest);
  const body = lead
    ? `<strong class="card-title">${inl(lead)}</strong>${detail ? `<span class="card-detail">${inl(detail)}</span>` : ''}`
    : `<span class="card-text">${inl(detail)}</span>`;
  return `
      <li class="card${i.done ? ' done' : ''}">
        <span class="tick" aria-hidden="true">${i.done ? '<i class="bi bi-check-lg"></i>' : ''}</span>
        <span class="card-body">${body}</span>
        ${i.shipped ? `<span class="tag">${i.shipped}</span>` : ''}
      </li>`;
};

const cols = PUBLIC_SECTIONS.map(s => {
  const items = s.blocks.flatMap(b => b.type === 'items' ? b.items.filter(i => !i.internal) : []);
  const n = items.filter(i => i.done).length;
  const inner = s.blocks.map(b => {
    if (b.type === 'group') return `<h3 class="grp">${inl(b.title)}</h3>`;
    if (b.type === 'prose') return b.lines.map(l => `<p class="prose">${inl(l)}</p>`).join('\n');
    if (b.type === 'table') return `<table>${b.rows.map((r, ri) =>
      `<tr>${r.map(c => ri === 0 ? `<th>${inl(c)}</th>` : `<td>${inl(c)}</td>`).join('')}</tr>`).join('')}</table>`;
    // Open items float to the top of each block; done cards sink (stable —
    // source order is preserved within each half and within group sections).
    const cards = b.items.filter(i => !i.internal).sort((a, c) => Number(a.done) - Number(c.done));
    return `<ul class="cards">${cards.map(card).join('')}</ul>`;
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
<meta name="theme-color" content="#0e0b14" media="(prefers-color-scheme: dark)">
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
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
  :root {
    --bg: #0c0913;
    --bg-2: #130f1f;
    --card: #181126;
    --card-2: #201637;
    --line: #2d2249;
    --text: #f4f0fd;
    --muted: #a99ecb;
    --accent: #ed29b5;
    --accent-2: #7100e8;
    --good: #34d399;
    --warn: #f0b469;
    --nav-bg: rgba(12,9,19,.72);
    --glow: rgba(237,41,181,.16);
    --glow-2: rgba(122,0,232,.19);
    --shadow: 0 18px 50px rgba(0,0,0,.45);
    --code-bg: #150f20;
    color-scheme: dark;
  }
  [data-theme="light"] {
    --bg: #faf8fe;
    --bg-2: #f1edfc;
    --card: #ffffff;
    --card-2: #f3eefb;
    --line: #e2d9f2;
    --text: #171021;
    --muted: #5e547d;
    --nav-bg: rgba(250,248,254,.72);
    --glow: rgba(237,41,181,.09);
    --glow-2: rgba(122,0,232,.12);
    --shadow: 0 18px 45px rgba(60,30,110,.14);
    --code-bg: #f3eefb;
    color-scheme: light;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.6;
    -webkit-font-smoothing: antialiased;
    transition: background .25s ease, color .25s ease;
    cursor: url("cursor.svg") 4 4, auto;
  }
  a, button, .btn, .copy, .theme-btn, input, select, textarea, summary, [role="button"] {
    cursor: url("cursor.svg") 4 4, pointer;
  }
  a { color: var(--accent); }
  code { background: var(--code-bg); border: 1px solid var(--line); border-radius: 6px;
         padding: 1px 6px; font-size: .88em; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 0 24px; }
  .board-wrap { max-width: 1100px; margin: 0 auto; padding: 0 24px; }

  /* nav */
  .site-nav {
    position: sticky; top: 0; z-index: 50;
    backdrop-filter: blur(14px);
    background: var(--nav-bg);
    border-bottom: 1px solid var(--line);
  }
  .site-nav .wrap { display: flex; align-items: center; justify-content: space-between; height: 62px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; text-decoration: none; color: var(--text); }
  .brand .brand-mark {
    font-weight: 900; font-size: 16px; letter-spacing: .04em; line-height: 1;
    padding: 7px 12px; color: #fff;
    background: linear-gradient(110deg, var(--accent) 0%, #a900e8 55%, var(--accent-2) 100%);
    clip-path: polygon(7px 0, 100% 0, calc(100% - 7px) 100%, 0 100%);
  }
  .brand .brand-name { font-weight: 800; letter-spacing: -.01em; }
  .nav-links { display: flex; gap: 18px; align-items: center; }
  .nav-links a { color: var(--muted); text-decoration: none; font-size: 14px; font-weight: 500; transition: color .15s; }
  .nav-links a:hover { color: var(--text); }
  .nav-links a.btn-primary { color: #fff; }
  .burger {
    display: none; place-items: center; width: 36px; height: 36px;
    border: 1px solid var(--line); border-radius: 10px; background: transparent;
    color: var(--muted); font-size: 19px; line-height: 1;
    transition: color .15s, border-color .15s;
  }
  .burger:hover { color: var(--text); border-color: var(--accent); }
  .theme-btn {
    display: grid; place-items: center; width: 36px; height: 36px;
    border: 1px solid var(--line); border-radius: 10px; background: transparent;
    color: var(--muted); font-size: 16px;
    transition: color .15s, border-color .15s;
  }
  .theme-btn:hover { color: var(--text); border-color: var(--accent); }

  .btn {
    display: inline-flex; align-items: center; gap: 8px; padding: 11px 22px; border-radius: 0;
    font-weight: 800; font-size: 13px; letter-spacing: .07em; text-transform: uppercase; text-decoration: none;
    clip-path: polygon(9px 0, 100% 0, calc(100% - 9px) 100%, 0 100%);
    transition: transform .15s, box-shadow .15s, filter .15s;
  }
  .btn:active { transform: scale(.97); }
  .btn-primary {
    background: linear-gradient(110deg, var(--accent) 0%, #a900e8 55%, var(--accent-2) 100%);
    color: #fff; box-shadow: 0 8px 22px var(--glow);
  }
  .btn-primary:hover { transform: translateY(-1px); box-shadow: 0 10px 30px var(--glow); filter: brightness(1.06); }
  .btn-ghost { color: var(--text); box-shadow: inset 0 0 0 1.5px var(--line); }
  .btn-ghost:hover { box-shadow: inset 0 0 0 1.5px var(--accent); }

  /* side drawer */
  .scrim {
    position: fixed; inset: 0; z-index: 90;
    background: rgba(10,6,18,.55);
    opacity: 0; pointer-events: none; transition: opacity .25s;
  }
  .scrim.open { opacity: 1; pointer-events: auto; }
  .drawer {
    position: fixed; top: 0; right: 0; bottom: 0; z-index: 100;
    width: min(320px, 84vw);
    background: var(--bg); border-left: 1px solid var(--line);
    transform: translateX(105%);
    transition: transform .32s cubic-bezier(.32,.72,.28,1);
    padding: 26px 28px 30px;
    box-shadow: -18px 0 50px rgba(0,0,0,.35);
    display: flex; flex-direction: column;
  }
  .drawer.open { transform: translateX(0); }
  .drawer .d-head { display: flex; justify-content: flex-end; margin-bottom: 20px; }
  .drawer .d-close {
    background: var(--bg-2); border: 1px solid var(--line); color: var(--text);
    width: 36px; height: 36px; border-radius: 10px; font-size: 17px;
    display: grid; place-items: center;
  }
  .drawer nav.d-links { display: flex; flex-direction: column; }
  .drawer a {
    display: flex; align-items: center; gap: 12px;
    color: var(--text); text-decoration: none;
    font-size: 15px; font-weight: 600; padding: 10px 0;
    opacity: .93; transition: opacity .15s, padding-left .15s;
  }
  .drawer a i { font-size: 14px; color: var(--muted); }
  .drawer a:hover { opacity: 1; padding-left: 6px; color: var(--accent); }
  .drawer .d-foot { margin-top: auto; font-size: 12.5px; color: var(--muted); }
  .drawer .d-foot a { display: inline; font-size: 12.5px; font-weight: 600; padding: 2px 0; color: var(--accent); }
  .drawer .d-theme {
    display: flex; align-items: center; gap: 12px;
    color: var(--text); background: none; border: none; font: inherit;
    font-size: 15px; font-weight: 600; padding: 10px 0;
    opacity: .93; transition: opacity .15s, padding-left .15s;
    text-align: left;
  }
  .drawer .d-theme i { font-size: 14px; color: var(--muted); }
  .drawer .d-theme:hover { opacity: 1; padding-left: 6px; color: var(--accent); }

  /* hero — board-specific */
  .hero { padding: 56px 0 10px; position: relative; overflow: hidden; }
  .hero::before {
    content: ""; position: absolute; inset: 0;
    background:
      radial-gradient(640px 320px at 18% -5%, var(--glow), transparent 62%),
      radial-gradient(640px 320px at 82% -5%, var(--glow-2), transparent 62%);
    pointer-events: none;
  }
  .hero .wrap { position: relative; }
  .eyebrow { display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase;
    color: var(--accent); margin-bottom: 10px; }
  .hero h1 { font-size: clamp(30px, 5vw, 46px); line-height: 1.1; letter-spacing: -1px; }
  .hero .grad { background: linear-gradient(110deg, var(--accent), #a900e8 60%, var(--accent-2));
    -webkit-background-clip: text; background-clip: text; color: transparent; }
  .hero .sub { color: var(--muted); max-width: 640px; margin-top: 12px; font-size: 15.5px; }
  .stats { display: flex; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
  .hero-cta { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; }
  .hero-cta .btn { text-decoration: none; }
  .stat { padding: 5px 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--card); font-size: 13px; }
  .stat b { color: var(--text); }
  .stat.open b { color: var(--warn); } .stat.done b { color: var(--good); }
  .gen { font-size: 12px; color: var(--muted); margin-top: 10px; }
  .gen a { color: var(--muted); }

  /* board — masonry: sections pack into as many ~330px columns as fit, so a
     very long column no longer sits beside mostly-empty ones (dead space
     only ever remains under the last short column). DOM order flows down
     each column then across. */
  .board { columns: 330px; column-gap: 14px; padding: 26px 0 50px; }
  .col { break-inside: avoid; margin-bottom: 14px;
    background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px 16px 12px; }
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
  .card-title { display: block; font-weight: 650; }
  .card-detail { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
    overflow: hidden; margin-top: 2px; font-size: 12px; color: var(--muted); font-weight: 400; }
  .card-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .tag { flex-shrink: 0; font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 999px;
    background: rgba(52,211,153,.16); color: var(--good); margin-top: 1px; }

  footer { border-top: 1px solid var(--line); padding: 50px 0 30px; color: var(--muted); font-size: 13.5px; }
  .foot { display: grid; grid-template-columns: 280px 1fr; gap: 48px; }
  .foot-brand p { margin: 14px 0 18px; }
  .foot-gh {
    display: inline-grid; place-items: center; width: 38px; height: 38px;
    border: 1px solid var(--line); border-radius: 11px; color: var(--text);
    font-size: 17px; margin: 0 0 18px; text-decoration: none;
    transition: border-color .15s, color .15s;
  }
  .foot-gh:hover { border-color: var(--accent); color: var(--accent); }
  .foot-cols { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 26px; }
  .foot-cols h4 { font-size: 11.5px; text-transform: uppercase; letter-spacing: .1em; color: var(--muted); margin-bottom: 10px; }
  .foot-cols a, .foot-cols button.flink {
    display: block; color: var(--text); text-decoration: none; font-size: 13.5px;
    padding: 4px 0; background: none; border: 0; font: inherit; text-align: left;
  }
  .foot-cols a:hover, .foot-cols button.flink:hover { color: var(--accent); }
  .foot-base { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; border-top: 1px solid var(--line); margin-top: 38px; padding-top: 20px; font-size: 12.5px; }
  .foot-base a { color: var(--muted); text-decoration: none; margin-left: 14px; }
  .foot-base a:hover { color: var(--text); }
  .foot-base .ver i { color: var(--accent); }

  /* cookie consent — same shape as the other landing pages */
  .cookie-banner {
    position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%);
    width: min(560px, calc(100vw - 24px));
    background: var(--card); color: var(--text);
    border: 1px solid var(--line); border-radius: 14px;
    padding: 14px 16px; z-index: 60;
    box-shadow: var(--shadow), 0 12px 40px var(--glow-2);
  }
  .cookie-banner p { margin: 0 0 10px; font-size: 13.5px; line-height: 1.45; color: var(--muted); }
  .cookie-banner p strong { color: var(--text); }
  .cookie-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .cookie-actions .btn {
    min-height: 40px; padding: 9px 14px; font-size: 12.5px; flex: 1 1 auto;
    border: 0; border-radius: 9px; font-weight: 600; clip-path: none;
    text-transform: none; letter-spacing: 0;
    background: linear-gradient(110deg, var(--accent) 0%, #a900e8 55%, var(--accent-2) 100%); color: #fff;
  }
  .cookie-actions .btn.ghost {
    background: transparent; color: var(--text);
    border: 1px solid var(--line); box-shadow: none;
  }
  .cookie-modal-backdrop {
    position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55);
    display: flex; align-items: center; justify-content: center; z-index: 70;
  }
  .cookie-modal {
    width: min(480px, calc(100vw - 32px));
    background: var(--card); color: var(--text);
    border: 1px solid var(--line); border-radius: 14px;
    padding: 20px; box-shadow: var(--shadow), 0 18px 60px var(--glow-2);
  }
  .cookie-modal h3 { margin: 0 0 14px; }
  .cookie-row {
    display: flex; align-items: center; justify-content: space-between;
    gap: 14px; padding: 10px 0; border-top: 1px solid var(--line);
  }
  .cookie-row p { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
  .cookie-state {
    font-size: 11.5px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.05em; padding: 4px 10px; border-radius: 20px;
    background: var(--card-2); color: var(--muted); white-space: nowrap;
  }
  .cookie-state.on { background: linear-gradient(110deg, var(--accent), var(--accent-2)); color: #fff; }
  .cookie-modal .cookie-actions { margin-top: 16px; }
  [hidden] { display: none !important; }

  @media (max-width: 820px) {
    .foot { grid-template-columns: 1fr; gap: 30px; }
    .foot-cols { grid-template-columns: repeat(2, minmax(0,1fr)); }
  }
  @media (max-width: 760px) {
    .board { columns: 1; }
  }
  @media (max-width: 640px) {
    .nav-links a:not(.btn) { display: none; }
    .nav-links .theme-btn { display: none; }
    .burger { display: grid; }
    .foot-base a { margin-left: 0; margin-right: 14px; }
  }
</style>
<script src="theme.js"></script>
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
    <a href="roadmap.html"><i class="bi bi-map"></i>Roadmap</a>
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
    <div class="hero-cta">
      <a class="btn btn-primary" href="https://github.com/iambenjaminwild/uq/issues/new?labels=enhancement"><i class="bi bi-lightbulb"></i>Request a feature</a>
      <a class="btn" href="https://github.com/iambenjaminwild/uq/issues/new?labels=bug"><i class="bi bi-bug"></i>Report an issue</a>
    </div>
    <p class="gen">Generated ${today} from
      <a href="https://github.com/iambenjaminwild/uq/blob/main/ROADMAP.md">ROADMAP.md</a> — no second source of truth.
      Requests and bug reports become GitHub issues we triage into this board.</p>
  </div>
</header>

<main class="board-wrap">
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
        <button type="button" class="flink" id="cookiesLink">Cookies</button>
      </div>
    </div>
  </div>
  <div class="wrap foot-base">
    <span><i class="bi bi-tag-fill ver-i" style="color:var(--accent)"></i> © 2026 <a href="https://github.com/iambenjaminwild" style="color:var(--text);font-weight:600">@iambenjaminwild</a> · MIT licensed</span>
    <span>
      <a href="https://github.com/iambenjaminwild/uq/releases/latest">Latest release</a>
      <a href="/docs/licensing/">Licensing</a>
      <a href="privacy.html">Privacy</a>
      <a href="https://github.com/iambenjaminwild/uq/blob/main/CODE_OF_CONDUCT.md">Conduct</a>
    </span>
  </div>
</footer>

<div class="cookie-banner" id="cookieBanner" role="dialog" aria-label="Cookie settings" hidden>
  <p>
    <strong>Cookies &amp; storage.</strong> This page stores your theme
    preference in your browser so it sticks between visits. No trackers, no
    ads, nothing leaves your device.
  </p>
  <div class="cookie-actions">
    <button type="button" class="btn ghost" id="cookieSettingsBtn">Cookie settings</button>
    <button type="button" class="btn ghost" id="cookieEssentialBtn">Essential only</button>
    <button type="button" class="btn" id="cookieAcceptBtn">Accept all</button>
  </div>
</div>
<div class="cookie-modal-backdrop" id="cookieModal" hidden>
  <div class="cookie-modal" role="dialog" aria-modal="true" aria-label="Cookie settings">
    <h3>Cookie settings</h3>
    <div class="cookie-row">
      <div>
        <strong>Essential</strong>
        <p>Theme preference (dark / light) remembered on this device.</p>
      </div>
      <span class="cookie-state on">Always on</span>
    </div>
    <div class="cookie-row">
      <div>
        <strong>Optional</strong>
        <p>This page stores nothing else — no analytics, no trackers.</p>
      </div>
      <span class="cookie-state" id="cookieOptionalState">Off</span>
    </div>
    <div class="cookie-actions">
      <button type="button" class="btn ghost" id="cookieModalEssential">Essential only</button>
      <button type="button" class="btn" id="cookieModalAccept">Accept all</button>
    </div>
  </div>
</div>

<script>
// cookie consent — same shape as the uq-play controller (banner + settings)
(function () {
  const KEY = 'uq-consent';
  const get = () => { const v = localStorage.getItem(KEY); return v === 'all' || v === 'essential' ? v : null; };
  const banner = document.getElementById('cookieBanner');
  const modal = document.getElementById('cookieModal');
  const optState = document.getElementById('cookieOptionalState');
  const refresh = () => {
    optState.textContent = get() === 'all' ? 'On' : 'Off';
    optState.classList.toggle('on', get() === 'all');
  };
  const choose = c => {
    try { localStorage.setItem(KEY, c); } catch { /* private mode */ }
    banner.hidden = true; modal.hidden = true; refresh();
  };
  const openSettings = () => { refresh(); modal.hidden = false; };
  if (!get()) banner.hidden = false;
  document.getElementById('cookieSettingsBtn').onclick = openSettings;
  document.getElementById('cookieEssentialBtn').onclick = () => choose('essential');
  document.getElementById('cookieAcceptBtn').onclick = () => choose('all');
  document.getElementById('cookieModalEssential').onclick = () => choose('essential');
  document.getElementById('cookieModalAccept').onclick = () => choose('all');
  document.getElementById('cookiesLink').onclick = e => { e.preventDefault(); openSettings(); };
  modal.onclick = e => { if (e.target === modal) modal.hidden = true; };
})();
</script>
<script>
const drawer = document.getElementById('drawer');
const scrim = document.getElementById('scrim');
function setDrawer(open) {
  drawer.classList.toggle('open', open);
  scrim.classList.toggle('open', open);
  drawer.setAttribute('aria-hidden', String(!open));
}
document.getElementById('burger').addEventListener('click', () => setDrawer(true));
document.getElementById('drawerClose').addEventListener('click', () => setDrawer(false));
scrim.addEventListener('click', () => setDrawer(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape') setDrawer(false); });
drawer.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setDrawer(false)));
</script>
</body>
</html>
`;

const out = process.argv[2] || join(ROOT, 'landing', 'roadmap.html');
writeFileSync(out, html);
console.log('wrote', out);
