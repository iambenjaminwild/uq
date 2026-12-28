import { describe, expect, it } from 'vitest';
import {
  clipMediaSec,
  deleteClip,
  splitClip,
  updateClip,
  STUDIO_TIMELINE_V,
  TRACK_ORDER,
  clipVideoGapSec,
  defaultTimeline,
  migrateTimeline,
  originalClip,
  seedMediaClips,
  songBoundsSec,
  videoClip,
} from '../../web/src/studioTimeline';

const LEGACY_MARKERS = [
  { id: 'm-1', label: 'Verse', startBeat: 0, endBeat: 32, color: '#4d8dff' },
  { id: 'm-2', label: 'Chorus', startBeat: 32, endBeat: 64, color: '#4d8dff' },
];

describe('defaultTimeline', () => {
  it('builds the seven canonical tracks in canonical order', () => {
    const tl = defaultTimeline();
    expect(tl.v).toBe(STUDIO_TIMELINE_V);
    expect(tl.tracks.map(t => t.type)).toEqual(TRACK_ORDER);
    expect(tl.tracks.every(t => !t.mute && !t.solo && !t.lock)).toBe(true);
    expect(tl.mix.strips.map(s => s.trackId)).toEqual(tl.tracks.map(t => t.id));
    expect(tl.mix.buses.map(b => b.id)).toEqual(['singer', 'preview', 'master']);
    expect(tl.mix.buses[0].guideLevel).toBe(0.15);
    expect(tl.mix.buses[2].targetLufs).toBe(-14);
  });

  it('folds the legacy marker seed into timeline.markers', () => {
    const tl = defaultTimeline({ markers: LEGACY_MARKERS });
    expect(tl.markers).toEqual(LEGACY_MARKERS);
  });

  it('maps VIDEOGAP onto the primary video clip and START/END onto the original clip', () => {
    const tl = defaultTimeline({
      video: 'video.mp4', videoGapSec: 1.5, audio: 'song.mp3',
      startSec: 0.4, endSec: 210, durSec: 220,
    });
    const vc = videoClip(tl)!;
    expect(vc.mediaId).toBe('video.mp4');
    expect(clipVideoGapSec(vc)).toBe(1.5);
    const oc = originalClip(tl)!;
    expect(oc.mediaId).toBe('song.mp3');
    expect(songBoundsSec(tl)).toEqual({ startSec: 0.4, endSec: 210 });
  });
});

describe('migrateTimeline', () => {
  it('migrates a legacy project record (no timeline) from the seed', () => {
    const tl = migrateTimeline(undefined, { markers: LEGACY_MARKERS });
    expect(tl.tracks).toHaveLength(7);
    expect(tl.markers).toEqual(LEGACY_MARKERS);
  });

  it('round-trips a serialised timeline to a fixed point', () => {
    const tl = defaultTimeline({ markers: LEGACY_MARKERS, video: 'v.mp4', videoGapSec: 2, audio: 'a.mp3' });
    tl.tracks[2].mute = true;
    tl.tracks[3].height = 84;
    tl.mix.strips[2].gain = 0.7;
    tl.mix.strips[4].eq = [1, -2, 3, 0, 0, -1];
    tl.mix.buses[0].guideLevel = 0.3;
    const revived = migrateTimeline(JSON.parse(JSON.stringify(tl)));
    expect(revived).toEqual(tl);
  });

  it('repairs a stored timeline: drops unknown tracks, re-inserts missing canonical ones in order', () => {
    const tl = defaultTimeline();
    tl.tracks = tl.tracks.filter(t => t.type !== 'pitch');
    tl.tracks.push({ id: 't-x', type: 'bogus' as never, name: 'X', color: '#fff', mute: false, solo: false, lock: false, height: 0 });
    const revived = migrateTimeline(JSON.parse(JSON.stringify(tl)));
    expect(revived.tracks.map(t => t.type)).toEqual(TRACK_ORDER);
    expect(revived.tracks.some(t => t.id === 't-x')).toBe(false);
    // strips were rebuilt for the re-inserted track
    expect(revived.mix.strips.find(s => s.trackId === 'pitch')).toEqual({ trackId: 'pitch', gain: 1, pan: 0, eq: [0, 0, 0, 0, 0, 0] });
  });

  it('drops clips pointing at removed tracks and fills clip defaults', () => {
    const tl = defaultTimeline({ video: 'v.mp4' });
    tl.clips.push({ id: 'c-orphan', trackId: 't-gone', mediaId: 'x', start: 0, in: 0, out: 5, offset: 0 });
    const raw = JSON.parse(JSON.stringify(tl));
    delete raw.clips[0].offset;
    delete raw.clips[0].in;
    const revived = migrateTimeline(raw);
    expect(revived.clips.map(c => c.id)).toEqual(['clip-video-0']);
    expect(revived.clips[0].in).toBe(0);
    expect(revived.clips[0].offset).toBe(0);
  });

  it('clamps strip/bus values and pads the EQ to six bands', () => {
    const tl = defaultTimeline();
    tl.mix.strips[0].gain = 9;
    tl.mix.strips[0].pan = -4;
    tl.mix.strips[0].eq = [30, -40];
    tl.mix.buses[0].guideLevel = 7;
    const revived = migrateTimeline(JSON.parse(JSON.stringify(tl)));
    expect(revived.mix.strips[0].gain).toBe(1.5);
    expect(revived.mix.strips[0].pan).toBe(-1);
    expect(revived.mix.strips[0].eq).toEqual([12, -12, 0, 0, 0, 0]);
    expect(revived.mix.buses[0].guideLevel).toBe(1);
  });

  it('rejects a wrong-version or malformed timeline entirely', () => {
    expect(migrateTimeline({ v: 99, tracks: [] })).toEqual(defaultTimeline({}));
    expect(migrateTimeline('junk')).toEqual(defaultTimeline({}));
  });

  it('keeps client edits the PUT handler sends back (non-destructive save)', () => {
    const tl = defaultTimeline({ markers: LEGACY_MARKERS });
    const sent = JSON.parse(JSON.stringify(tl));
    sent.clips.push({ id: 'c-user', trackId: 'video', mediaId: 'clip2.mp4', start: 12, in: 1, out: 30, offset: -0.2 });
    sent.tracks.find((t: { type: string }) => t.type === 'video').solo = true;
    const revived = migrateTimeline(sent);
    expect(revived.clips).toHaveLength(1 + tl.clips.length);
    expect(revived.clips.find(c => c.id === 'c-user')).toMatchObject({ start: 12, in: 1, out: 30, offset: -0.2 });
    expect(revived.tracks.find(t => t.type === 'video')!.solo).toBe(true);
  });
});

describe('seedMediaClips', () => {
  it('adds song media as clips without disturbing existing ones', () => {
    const tl = defaultTimeline({ audio: 'song.mp3', endSec: 200 });
    seedMediaClips(tl, { video: 'v.mp4', videoGapSec: 3.2 });
    const vc = videoClip(tl)!;
    expect(vc.mediaId).toBe('v.mp4');
    expect(clipVideoGapSec(vc)).toBe(3.2);
    // second call is idempotent — no duplicate clip
    seedMediaClips(tl, { video: 'v.mp4', videoGapSec: 9 });
    expect(tl.clips.filter(c => c.mediaId === 'v.mp4')).toHaveLength(1);
    expect(clipVideoGapSec(videoClip(tl)!)).toBe(3.2);
  });

  it('fills #START/#END only while the original clip is untrimmed', () => {
    const tl = defaultTimeline({ audio: 'song.mp3' });
    const oc = originalClip(tl)!;
    oc.in = 5; // user already trimmed — seed must not overwrite
    seedMediaClips(tl, { audio: 'song.mp3', startSec: 1, endSec: 190 });
    expect(oc.in).toBe(5);
    expect(oc.out).toBe(190);
  });
});

describe('clip editing (PR4)', () => {
  it('encodes a negative #VIDEOGAP as a delayed clip start', () => {
    const tl = defaultTimeline({ video: 'v.mp4', videoGapSec: -0.5, durSec: 180 });
    const vc = videoClip(tl)!;
    expect(vc.start).toBe(0.5);
    expect(vc.in).toBe(0);
    expect(clipVideoGapSec(vc)).toBe(-0.5);
  });

  it('encodes a positive #VIDEOGAP as a source trim-in', () => {
    const tl = defaultTimeline({ video: 'v.mp4', videoGapSec: 2.5, durSec: 180 });
    const vc = videoClip(tl)!;
    expect(vc.start).toBe(0);
    expect(vc.in).toBe(2.5);
    expect(clipVideoGapSec(vc)).toBe(2.5);
  });

  it('clipMediaSec maps song time through trim + slip', () => {
    const clip = { id: 'c', trackId: 'video', mediaId: 'v', start: 4, in: 2, out: 30, offset: 0.5 };
    // mediaT = in + (t - start) + offset
    expect(clipMediaSec(clip, 4)).toBe(2.5);
    expect(clipMediaSec(clip, 10)).toBe(8.5);
  });

  it('splitClip divides media range at the split point', () => {
    const tl = defaultTimeline({ video: 'v.mp4', durSec: 100 });
    const vc = videoClip(tl)!;
    const tl2 = splitClip(tl, vc.id, 40);
    expect(tl2.clips).toHaveLength(2);
    const [l, r] = tl2.clips;
    expect(l).toMatchObject({ id: vc.id, start: 0, in: 0, out: 40 });
    expect(r).toMatchObject({ start: 40, in: 40, out: 100 });
    // outside the clip → no-op
    expect(splitClip(tl, vc.id, 0)).toBe(tl);
    expect(splitClip(tl, vc.id, 99.999)).toBe(tl);
  });

  it('updateClip keeps edges ordered and non-negative', () => {
    const tl = defaultTimeline({ video: 'v.mp4', durSec: 100 });
    const vc = videoClip(tl)!;
    const tl2 = updateClip(tl, vc.id, { start: -3, in: -1 });
    const c = tl2.clips[0];
    expect(c.start).toBe(0);
    expect(c.in).toBe(0);
    const tl3 = updateClip(tl, vc.id, { out: 0.001 });
    expect(tl3.clips[0].out).toBeGreaterThan(tl3.clips[0].in);
  });

  it('deleteClip removes only the target', () => {
    const tl = defaultTimeline({ video: 'v.mp4', audio: 'a.mp3', durSec: 100 });
    const vc = videoClip(tl)!;
    const tl2 = deleteClip(tl, vc.id);
    expect(tl2.clips).toHaveLength(1);
    expect(videoClip(tl2)).toBeUndefined();
    expect(originalClip(tl2)).toBeTruthy();
  });
});
