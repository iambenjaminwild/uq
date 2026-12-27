import { describe, expect, it, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fingerprintSimilarity, findDupeGroups, initFingerprint,
  cachedFingerprint, storeFingerprint,
} from '../fingerprint.js';

const rand = (n: number, seed = 1): number[] => {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < n; i++) {
    // xorshift32 — deterministic pseudo-random int32s
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    out.push(x | 0);
  }
  return out;
};

const perturbed = (fp: number[], flips: number): number[] =>
  fp.map((v, i) => (i % Math.floor(fp.length / flips) === 0 ? v ^ 1 : v));

describe('fingerprintSimilarity', () => {
  it('identical fingerprints score 1', () => {
    const fp = rand(200);
    expect(fingerprintSimilarity(fp, [...fp])).toBe(1);
  });

  it('small bit corruption still scores as a match', () => {
    const fp = rand(400);
    expect(fingerprintSimilarity(fp, perturbed(fp, 40))).toBeGreaterThan(0.9);
  });

  it('tolerates a one-element offset (boundary shift)', () => {
    const fp = rand(300);
    const shifted = [rand(1, 99)[0], ...fp.slice(0, -1)];
    expect(fingerprintSimilarity(fp, shifted)).toBeGreaterThan(0.9);
  });

  it('unrelated audio scores low', () => {
    expect(fingerprintSimilarity(rand(300, 7), rand(300, 42))).toBeLessThan(0.7);
  });

  it('rejects very different lengths', () => {
    expect(fingerprintSimilarity(rand(100), rand(400))).toBe(0);
  });
});

describe('findDupeGroups', () => {
  it('groups matching fingerprints and leaves unique songs alone', () => {
    const a = rand(300, 1), b = perturbed(a, 60), c = rand(300, 2), d = rand(300, 3);
    const groups = findDupeGroups(new Map([['s1', a], ['s2', b], ['s3', c], ['s4', d]]));
    expect(groups).toHaveLength(1);
    expect(groups[0].sort()).toEqual(['s1', 's2']);
  });
});

describe('fingerprint cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-fp-'));
  let audio: string;

  beforeAll(() => {
    initFingerprint(dir);
    audio = path.join(dir, 'song.mp3');
    fs.writeFileSync(audio, 'fake-audio');
  });

  it('stores and validates by file+mtime', () => {
    const fp = { fp: rand(50), duration: 180, at: Date.now() };
    storeFingerprint('song/x.txt', fp, audio);
    const back = cachedFingerprint('song/x.txt', audio);
    expect(back?.fp).toEqual(fp.fp);
    expect(back?.duration).toBe(180);
  });

  it('misses for unknown songs and wrong paths', () => {
    expect(cachedFingerprint('nobody/x.txt', audio)).toBeNull();
    const fp = { fp: rand(50), duration: 180, at: Date.now() };
    storeFingerprint('song/y.txt', fp, audio);
    expect(cachedFingerprint('song/y.txt', path.join(dir, 'other.mp3'))).toBeNull();
  });
});
