import { describe, expect, it } from 'vitest';
import { flattenPlan } from '../studioRender';
import { defaultTimeline, trackOf } from '../../web/src/studioTimeline';

function tlWithVideo(clips: { mediaId: string; start: number; in: number; out: number; offset?: number }[]) {
  const tl = defaultTimeline();
  const vt = trackOf(tl, 'video')!;
  tl.clips.push(...clips.map((c, i) => ({
    id: `c-${i}`, trackId: vt.id, mediaId: c.mediaId,
    start: c.start, in: c.in, out: c.out, offset: c.offset ?? 0,
  })));
  return tl;
}

describe('flattenPlan', () => {
  it('returns null when the timeline has no video clips', () => {
    expect(flattenPlan(defaultTimeline())).toBeNull();
  });

  it('single clip from zero → one media segment, no fill', () => {
    const plan = flattenPlan(tlWithVideo([{ mediaId: 'a.mp4', start: 0, in: 2, out: 12 }]))!;
    expect(plan.segs).toEqual([{ kind: 'media', srcIdx: 0, a: 2, b: 12, dur: 10 }]);
    expect(plan.mediaIds).toEqual(['a.mp4']);
    expect(plan.totalSec).toBe(10);
  });

  it('head gap before the first clip becomes a fill segment', () => {
    const plan = flattenPlan(tlWithVideo([{ mediaId: 'a.mp4', start: 4.5, in: 0, out: 30 }]))!;
    expect(plan.segs.map(s => s.kind)).toEqual(['fill', 'media']);
    expect(plan.segs[0].dur).toBeCloseTo(4.5);
    expect(plan.totalSec).toBeCloseTo(34.5);
  });

  it('a slip offset shifts the media window', () => {
    const plan = flattenPlan(tlWithVideo([{ mediaId: 'a.mp4', start: 0, in: 2, out: 12, offset: 5 }]))!;
    const seg = plan.segs[0];
    expect(seg.a).toBe(7);
    expect(seg.b).toBe(17);
  });

  it('gaps between clips fill; distinct media files get distinct inputs', () => {
    const plan = flattenPlan(tlWithVideo([
      { mediaId: 'a.mp4', start: 0, in: 0, out: 10 },
      { mediaId: 'b.mp4', start: 15, in: 5, out: 20 },
    ]))!;
    expect(plan.segs.map(s => s.kind)).toEqual(['media', 'fill', 'media']);
    expect(plan.segs[1].dur).toBeCloseTo(5);
    expect(plan.mediaIds).toEqual(['a.mp4', 'b.mp4']);
    expect(plan.segs[2].srcIdx).toBe(1);
    expect(plan.totalSec).toBe(30);
  });

  it('same mediaId reused across split clips shares one input', () => {
    const plan = flattenPlan(tlWithVideo([
      { mediaId: 'a.mp4', start: 0, in: 0, out: 5 },
      { mediaId: 'a.mp4', start: 5, in: 5, out: 12 },
    ]))!;
    expect(plan.mediaIds).toEqual(['a.mp4']);
    expect(plan.segs).toHaveLength(2);
    expect(plan.segs.every(s => s.kind === 'media' && s.srcIdx === 0)).toBe(true);
  });

  it('fallback clips become fill segments', () => {
    const plan = flattenPlan(tlWithVideo([
      { mediaId: 'a.mp4', start: 0, in: 0, out: 8 },
      { mediaId: 'fallback:cover', start: 8, in: 0, out: 20 },
    ]))!;
    expect(plan.segs[1].kind).toBe('fill');
    expect(plan.segs[1].dur).toBe(20);
    expect(plan.mediaIds).toEqual(['a.mp4']);
  });

  it('zero-length clips are dropped', () => {
    const plan = flattenPlan(tlWithVideo([
      { mediaId: 'a.mp4', start: 0, in: 0, out: 0 },
      { mediaId: 'a.mp4', start: 3, in: 0, out: 9 },
    ]))!;
    expect(plan.segs).toHaveLength(2); // fill + media
    expect(plan.segs[1].kind).toBe('media');
  });
});
