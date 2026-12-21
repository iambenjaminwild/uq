import { describe, expect, it } from 'vitest';
import { JBX_PAGE, jbxClampPage, jbxCounter, jbxDecade, jbxFmtTime, jbxPages, jbxRow } from './jukeboxLogic';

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
