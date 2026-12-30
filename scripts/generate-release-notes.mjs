#!/usr/bin/env node
/**
 * Generate rich, categorized Markdown release notes for a git tag.
 *
 *   node scripts/generate-release-notes.mjs v0.21.2
 *
 * Combines:
 *   1. Any hand-written annotation body on the tag (excluding trailers)
 *   2. Every commit between the previous v* tag and this tag, grouped into
 *      Features / Bug Fixes / Performance / Documentation / Maintenance / Other
 *   3. A Full Changelog compare link
 *
 * Zero dependencies — runs safely in CI and locally.
 */
import { execFileSync } from 'node:child_process';

const tag = process.argv[2]?.trim();
if (!tag) {
  console.error('usage: node scripts/generate-release-notes.mjs <tag>');
  process.exit(1);
}

const git = (args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

function cleanBody(raw) {
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^Generated with \[Devin\]/i.test(line)) break;
    if (/^Co-authored-by:/i.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const remote = git(['remote', 'get-url', 'origin']);
  const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
  return m ? m[1] : 'iambenjaminwild/uq';
}

// Find the previous version tag strictly before `tag`
const allTags = git(['tag', '--list', 'v*', '--sort=-creatordate'])
  .split('\n')
  .map(t => t.trim())
  .filter(Boolean);
const tagIdx = allTags.indexOf(tag);
const prevTag = tagIdx >= 0 ? allTags[tagIdx + 1] : allTags.find(t => t !== tag) || '';

// 1. Tag annotation body (skip subject line)
const rawTagContents = git(['for-each-ref', `refs/tags/${tag}`, '--format=%(contents)']);
const tagLines = rawTagContents.split(/\r?\n/);
const tagBody = cleanBody(tagLines.slice(1).join('\n'));

// 2. Collect commits since prevTag (excluding bare release bump commits)
const range = prevTag ? `${prevTag}..${tag}` : tag;
const rawCommits = git(['log', range, '--no-merges', '--format=%h\t%s']);
const sections = {
  feat: { title: 'Features', items: [] },
  fix: { title: 'Bug Fixes', items: [] },
  perf: { title: 'Performance', items: [] },
  docs: { title: 'Documentation', items: [] },
  maint: { title: 'Maintenance & Dependencies', items: [] },
  other: { title: 'Other Changes', items: [] },
};

for (const line of rawCommits.split('\n')) {
  if (!line.trim()) continue;
  const tab = line.indexOf('\t');
  if (tab === -1) continue;
  const hash = line.slice(0, tab);
  const subject = line.slice(tab + 1).trim();
  // Skip bare version-bump commits so notes stay signal-rich
  if (/^release:\s*bump\s+uq\s+to\s+v?\d+\.\d+\.\d+/i.test(subject)) continue;

  const entry = `- ${subject} (\`${hash}\`)`;
  if (/^feat(\(|!|:)/i.test(subject)) sections.feat.items.push(entry);
  else if (/^fix(\(|!|:)/i.test(subject)) sections.fix.items.push(entry);
  else if (/^perf(\(|!|:)/i.test(subject)) sections.perf.items.push(entry);
  else if (/^docs(\(|!|:)/i.test(subject)) sections.docs.items.push(entry);
  else if (/^(chore|build|ci|deps|refactor|style|test)(\(|!|:)/i.test(subject) || /\bdependabot\b|\bbump\b/i.test(subject)) {
    sections.maint.items.push(entry);
  } else {
    sections.other.items.push(entry);
  }
}

const parts = [];
if (tagBody) {
  parts.push(tagBody);
}

const changelogBlocks = [];
for (const sec of Object.values(sections)) {
  if (sec.items.length > 0) {
    changelogBlocks.push(`### ${sec.title}\n${sec.items.join('\n')}`);
  }
}

if (changelogBlocks.length > 0) {
  parts.push(tagBody ? `## Changes in ${tag}\n\n${changelogBlocks.join('\n\n')}` : changelogBlocks.join('\n\n'));
} else if (!tagBody) {
  parts.push(`Release ${tag}.`);
}

if (prevTag) {
  parts.push(`**Full Changelog**: https://github.com/${repoSlug()}/compare/${prevTag}...${tag}`);
}

process.stdout.write(parts.join('\n\n') + '\n');
