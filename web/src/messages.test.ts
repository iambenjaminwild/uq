import { describe, expect, it } from 'vitest';
import { MESSAGES, t } from './messages';

describe('messages catalogue', () => {
  it('returns plain strings for static keys', () => {
    expect(t('player.singThisNext')).toBe('Sing this next');
    expect(t('updater.upToDate')).toBe('UltraQueue is up to date');
  });

  it('interpolates named parameters and preserves unknown placeholders', () => {
    expect(t('player.chartQuality', { score: 92 })).toBe('Chart quality 92');
    expect(t('player.addedFav', { title: 'Roses' })).toBe('Added "Roses" to favourites');
    expect(t('updater.refreshingIn', { seconds: 14 })).toBe('Refreshing in 14s');
    expect(t('updater.available')).toBe('Update available — {tag}');
  });

  it('keeps every catalogue entry non-empty', () => {
    for (const [k, v] of Object.entries(MESSAGES)) {
      expect(v.trim().length, k).toBeGreaterThan(0);
    }
  });
});
