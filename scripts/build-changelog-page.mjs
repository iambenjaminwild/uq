#!/usr/bin/env node
/** Generate a static landing changelog from public GitHub release notes. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LANDING = join(ROOT, 'landing');
const OUT = resolve(process.argv[2] || join(LANDING, 'changelog.html'));
const REPO = 'iambenjaminwild/uq';

const escapeHtml = value => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function inlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
}

function renderBody(markdown) {
  const out = [];
  let paragraph = [];
  let list = [];
  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list.length) out.push(`<ul>${list.map(item => `<li>${inlineMarkdown(item)}</li>`).join('')}</ul>`);
    list = [];
  };

  for (const line of String(markdown || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    const heading = /^#{1,4}\s+(.+)$/.exec(trimmed);
    const bullet = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (!trimmed) { flushParagraph(); flushList(); continue; }
    if (heading) {
      flushParagraph(); flushList();
      out.push(`<h3>${inlineMarkdown(heading[1])}</h3>`);
    } else if (bullet) {
      flushParagraph(); list.push(bullet[1]);
    } else {
      flushList(); paragraph.push(trimmed);
    }
  }
  flushParagraph(); flushList();
  return out.join('\n');
}

const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers });
if (!response.ok) throw new Error(`GitHub releases API returned ${response.status}`);
const releases = (await response.json()).filter(release => !release.draft).slice(0, 15);
if (!releases.length) throw new Error('GitHub returned no published releases');

const cards = releases.map(release => {
  const title = release.name || release.tag_name;
  const published = release.published_at ? new Date(release.published_at) : null;
  const date = published && !Number.isNaN(published.valueOf())
    ? published.toISOString().slice(0, 10) : '';
  const dateLabel = date ? `<time datetime="${date}">${date}</time>` : '';
  const pre = release.prerelease ? '<span class="release-tag">Pre-release</span>' : '';
  const body = renderBody(release.body || 'Release notes are available on GitHub.');
  return `<details class="release-card">
  <summary class="release-head"><h2>${escapeHtml(title)}</h2>${pre}${dateLabel}</summary>
  <div class="release-body"><p><a href="${escapeHtml(release.html_url)}" rel="noopener">View release on GitHub &rarr;</a></p>${body}</div>
</details>`;
}).join('\n');

const partial = name => readFileSync(join(LANDING, '_partials', `${name}.html`), 'utf8').trimEnd();
const template = readFileSync(join(LANDING, '_partials', 'changelog-template.html'), 'utf8');
const page = template
  .replace('{{NAV}}', partial('nav'))
  .replace('{{DRAWER}}', partial('drawer'))
  .replace('{{FOOTER}}', partial('footer'))
  .replace('{{MODAL}}', partial('storage-modal'))
  .replace('{{RELEASES}}', cards);
writeFileSync(OUT, page);
console.log(`changelog → ${OUT} (${releases.length} releases)`);
