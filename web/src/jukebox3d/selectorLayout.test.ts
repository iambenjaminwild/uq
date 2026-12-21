/** selectorLayout — the 20-slot strip grid (4 cols x 5 rows) and the
 *  spatial nav that walks it, including the page-edge flips. */
import { describe, expect, it } from 'vitest';
import {
  SEL, GLB_SEL, SEL_ROWS, SEL_COLS, SEL_SLOTS,
  stripPos, glbStripPos, stripWorld, stripNav,
} from './selectorLayout';

describe('strip grid', () => {
  it('lays out 20 unique non-overlapping slots (glb + procedural)', () => {
    for (const [L, pos] of [[GLB_SEL, glbStripPos], [SEL, stripPos]] as const) {
      const seen = new Set<string>();
      for (let i = 0; i < SEL_SLOTS; i++) {
        const [x, y] = pos(i);
        seen.add(`${x.toFixed(4)},${y.toFixed(4)}`);
        // inside the panel horizontally
        expect(Math.abs(x) + L.colW / 2).toBeLessThanOrEqual(L.width / 2 + 0.001);
        expect(Math.abs(y) + L.rowH / 2).toBeLessThanOrEqual(L.height / 2 + 0.02);
      }
      expect(seen.size).toBe(SEL_SLOTS);
    }
  });

  it('numbers down each column left to right', () => {
    // col 0 = leftmost (most negative x), top row = highest y
    const [x0] = glbStripPos(0);
    const [x5] = glbStripPos(5);
    const [x10] = glbStripPos(10);
    const [x15] = glbStripPos(15);
    expect(x0).toBeLessThan(x5);
    expect(x5).toBeLessThan(0);
    expect(x10).toBeGreaterThan(0);
    expect(x10).toBeLessThan(x15);
    const [, yTop] = glbStripPos(0);
    const [, yBottom] = glbStripPos(4);
    expect(yTop).toBeGreaterThan(yBottom);
    // same row shares y across columns
    expect(glbStripPos(7)[1]).toBeCloseTo(glbStripPos(17)[1], 6);
  });

  it('stays inside the panel for all 20 slots', () => {
    for (let i = 0; i < SEL_SLOTS; i++) {
      const [x, ,] = stripWorld(i);
      expect(Math.abs(x)).toBeLessThanOrEqual(SEL.width / 2 + 0.01);
    }
  });
});

describe('stripNav', () => {
  it('moves ±1 vertically and ±5 horizontally inside the grid', () => {
    expect(stripNav(6, 'ArrowDown', 0, 2)).toEqual({ focus: 7, pageDelta: 0 });
    expect(stripNav(6, 'ArrowUp', 0, 2)).toEqual({ focus: 5, pageDelta: 0 });
    expect(stripNav(6, 'ArrowRight', 0, 2)).toEqual({ focus: 11, pageDelta: 0 });
    expect(stripNav(11, 'ArrowLeft', 0, 2)).toEqual({ focus: 6, pageDelta: 0 });
    expect(stripNav(0, 'ArrowUp', 0, 2)).toEqual({ focus: 0, pageDelta: 0 });
  });

  it('flips to the next page from the last column, keeping the row', () => {
    expect(stripNav(17, 'ArrowRight', 0, 2)).toEqual({ focus: 2, pageDelta: 1 });
    // on the last page it stays put
    expect(stripNav(17, 'ArrowRight', 1, 2)).toEqual({ focus: 17, pageDelta: 0 });
  });

  it('flips to the previous page from the first column, keeping the row', () => {
    expect(stripNav(2, 'ArrowLeft', 1, 2)).toEqual({ focus: 17, pageDelta: -1 });
    expect(stripNav(2, 'ArrowLeft', 0, 2)).toEqual({ focus: 2, pageDelta: 0 });
  });

  it('starts at an edge when nothing is focused', () => {
    expect(stripNav(-1, 'ArrowDown', 0, 2).focus).toBe(0);
    expect(stripNav(-1, 'ArrowRight', 0, 2).focus).toBe(0);
    expect(stripNav(-1, 'ArrowUp', 0, 2).focus).toBe(SEL_SLOTS - 1);
    expect(stripNav(-1, 'ArrowLeft', 0, 2).focus).toBe(SEL_SLOTS - 1);
  });

  it('grid shape is 4 columns x 5 rows', () => {
    expect(SEL_ROWS * SEL_COLS).toBe(SEL_SLOTS);
  });
});
