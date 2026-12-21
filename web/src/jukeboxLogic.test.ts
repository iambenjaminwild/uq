import { describe, expect, it } from 'vitest';
import { JBX_HOT, JBX_PAGE, jbxClampPage, jbxCounter, jbxDecade, jbxFmtTime, jbxMarqueeText, jbxPages, jbxRow, jbxStripRect } from './jukeboxLogic';

const items = Array.from({ length: 37 }, (_, i) => ({ id: `s${i}` }));

describe('jukebox paging', () => {
  it('pages a shelf into rows of ten', () => {
    expect(jbxPages(0)).toBe(1);
    expect(jbxPages(JBX_PAGE)).toBe(1);
    expect(jbxPages(37)).toBe(4);
    expect(jbxRow(items, 0)).toHaveLength(10);
    expect(jbxRow(items, 3)).toHaveLength(7);
    expect(jbxRow(items, 3)[0].id).toBe('s30');
  });
  it('clamps the page when the shelf shrinks', () => {
    expect(jbxClampPage(3, 37)).toBe(3);
    expect(jbxClampPage(3, 12)).toBe(1);
    expect(jbxClampPage(0, 0)).toBe(0);
    expect(jbxClampPage(-2, 50)).toBe(0);
  });
});

describe('jukebox display helpers', () => {
  it('zero-pads the LCD and shows dashes when idle', () => {
    expect(jbxCounter(-1)).toBe('---');
    expect(jbxCounter(0)).toBe('001');
    expect(jbxCounter(6)).toBe('007');
    expect(jbxCounter(414)).toBe('415');
  });
  it('formats times and decades', () => {
    expect(jbxFmtTime(0)).toBe('0:00');
    expect(jbxFmtTime(215.4)).toBe('3:35');
    expect(jbxFmtTime(Number.NaN)).toBe('0:00');
    expect(jbxDecade('1987')).toBe('80s');
    expect(jbxDecade('2004')).toBe('00s');
    expect(jbxDecade('')).toBeNull();
    expect(jbxDecade(null)).toBeNull();
  });
});

describe('photoreal cabinet hotspots', () => {
  const rects = [JBX_HOT.record, JBX_HOT.lcd, JBX_HOT.marquee, JBX_HOT.coin, JBX_HOT.reject];
  it('keeps every overlay rect inside 0-100 percent', () => {
    for (const r of [...rects, ...Array.from({ length: JBX_PAGE }, (_, i) => jbxStripRect(i))]) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(100);
      expect(r.y + r.h).toBeLessThanOrEqual(100);
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
    }
  });
  it('lays strips out in two columns of five without overlap', () => {
    const rs = Array.from({ length: JBX_PAGE }, (_, i) => jbxStripRect(i));
    expect(new Set(rs.map(r => r.x)).size).toBe(2);
    for (let i = 0; i < 10; i++) {
      for (let j = i + 1; j < 10; j++) {
        const a = rs[i], b = rs[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
  });
});

describe('marquee text', () => {
  const cur = { artist: 'ABBA', title: 'Waterloo' };
  const hov = { artist: 'Queen', title: 'Bohemian Rhapsody' };
  it('shows the hovered strip, then the current song, then idle', () => {
    expect(jbxMarqueeText(cur, hov)).toBe('Queen — Bohemian Rhapsody');
    expect(jbxMarqueeText(cur, null)).toBe('ABBA — Waterloo');
    expect(jbxMarqueeText(null, hov)).toBe('Queen — Bohemian Rhapsody');
    expect(jbxMarqueeText(null, null)).toBe('SELECT YOUR TUNE');
  });
  it('keeps the pager out of the artwork box (unscaled in the stage)', () => {
    expect('pager' in JBX_HOT).toBe(false);
  });
});
