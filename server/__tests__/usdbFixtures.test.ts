import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractChartTxt,
  isLoggedOutPage,
  isLoginFailedPage,
  parseDetailHtml,
  parseListingTotal,
  parseSongRows,
} from '../usdb.js';

const fixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('USDB HTML fixtures', () => {
  const list = fixture('usdb-list.html');

  it('parses list rows into songs with all columns', () => {
    const songs = parseSongRows(list);
    expect(songs).toHaveLength(2);
    expect(songs[0]).toMatchObject({
      id: 16534, artist: 'Queen', title: "Don't Stop Me Now",
      genre: 'Rock', year: '1978', language: 'English',
      creator: 'chartmaker42', rating: '★★★★☆', goldenNotes: 'Yes',
    });
    expect(songs[0].sampleUrl).toContain('16534.jpg');
    expect(songs[0].audioUrl).toContain('16534.mp3');
  });

  it('detects duet and video flags', () => {
    const songs = parseSongRows(list);
    expect(songs[0].duet).toBe(false);
    expect(songs[1].duet).toBe(true); // [Duet] in title
    expect(songs[1].video).toBe(true); // data-video="1"
  });

  it('parses the result count', () => {
    expect(parseListingTotal(list)).toBe(2);
    expect(parseListingTotal('<p>no results</p>')).toBeNull();
  });

  it('parses detail pages for cover and comment video links', () => {
    const detail = parseDetailHtml(fixture('usdb-detail.html'), 'https://usdb.animux.de');
    expect(detail.coverUrl).toBe('https://usdb.animux.de/data/cover/16534.jpg');
    // dedupes repeats, ignores unrelated links
    expect(detail.pageUrls).toEqual([
      'https://www.youtube.com/watch?v=HgzGwKwLmgM',
      'https://youtu.be/dQw4w9WgXcQ',
    ]);
  });

  it('rejects nocover placeholder as a cover', () => {
    expect(parseDetailHtml('<img src="/data/cover/nocover.png">', 'https://usdb.animux.de').coverUrl).toBeNull();
  });

  it('extracts and decodes the chart textarea', () => {
    const txt = extractChartTxt(fixture('usdb-editsongs.html'));
    expect(txt).toContain("#TITLE:Don't Stop Me Now");
    expect(txt).toContain('#BPM:358');
    expect(txt).toContain(": 0 4 72 Don't");
    expect(extractChartTxt('<p>no textarea</p>')).toBeNull();
  });

  it('detects failed logins and logged-out pages', () => {
    expect(isLoginFailedPage(fixture('usdb-login-fail.html'), 0)).toBe(true);
    expect(isLoginFailedPage(fixture('usdb-login-fail.html'), 2)).toBe(true); // "incorrect" text
    expect(isLoginFailedPage('<p>welcome back</p>', 2)).toBe(false);
    expect(isLoggedOutPage(fixture('usdb-not-logged-in.html'))).toBe(true);
    expect(isLoggedOutPage(list)).toBe(false);
  });
});
