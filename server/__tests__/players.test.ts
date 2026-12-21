import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Players } from '../players';

function fresh(): Players {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-players-'));
  return new Players(path.join(dir, 'songs'), dir);
}

describe('Players.canonical / namesFor', () => {
  it('matches name, usdxName and aliases case-insensitively', () => {
    const players = fresh();
    const p = players.create('Ben');
    players.update(p.id, { usdxName: 'BENJAMIN' });
    players.addAlias(p.id, 'Benjamin Wild');

    expect(players.canonical('ben')?.id).toBe(p.id);
    expect(players.canonical('benjamin')?.id).toBe(p.id);
    expect(players.canonical('Benjamin Wild')?.id).toBe(p.id);
    expect(players.canonical('nobody')).toBeUndefined();

    const names = players.namesFor('Ben');
    expect(names.has('ben')).toBe(true);
    expect(names.has('benjamin')).toBe(true);
    expect(names.has('benjamin wild')).toBe(true);
  });
});

describe('Players.merge', () => {
  it('sums stats, unions favourites and keeps the survivor\'s identity', () => {
    const players = fresh();
    const keep = players.create('Bethany');
    const dup = players.create('Bethany wild');
    players.update(keep.id, { favorites: ['s1', 's2'], signature: 's1' });
    players.update(dup.id, { favorites: ['s2', 's3'], usdxName: 'BethW' });
    players.bump(dup.id, 'votes', 3);
    players.bump(keep.id, 'votes', 1);

    const r = players.merge(keep.id, dup.id);
    expect(r).not.toBeNull();
    const out = r!.keep;
    expect(out.stats.votes).toBe(4);
    expect(new Set(out.favorites)).toEqual(new Set(['s1', 's2', 's3']));
    expect(out.signature).toBe('s1');
    expect(out.usdxName).toBe('BethW');
    expect(out.aliases).toContain('Bethany wild');
    expect(players.get(dup.id)).toBeUndefined();
    expect(players.canonical('bethany wild')?.id).toBe(keep.id);
  });

  it('keeps the survivor\'s usdxName when it already has one', () => {
    const players = fresh();
    const keep = players.create('Ben');
    const dup = players.create('Benjamin Wild');
    players.update(keep.id, { usdxName: 'BenW' });
    players.update(dup.id, { usdxName: 'BW' });

    const r = players.merge(keep.id, dup.id);
    expect(r!.keep.usdxName).toBe('BenW');
    // the merged-away usdx name survives as an alias so scores still attribute
    expect(players.canonical('bw')?.id).toBe(keep.id);
  });

  it('rejects self-merge and unknown ids', () => {
    const players = fresh();
    const p = players.create('A');
    expect(players.merge(p.id, p.id)).toBeNull();
    expect(players.merge(p.id, 'nope')).toBeNull();
    expect(players.merge('nope', p.id)).toBeNull();
    expect(players.list()).toHaveLength(1);
  });
});

describe('Players.addAlias', () => {
  it('attaches a bare name and resolves it canonically', () => {
    const players = fresh();
    const p = players.create('Ben');
    players.addAlias(p.id, 'Benjamin Wild');
    expect(players.canonical('benjamin wild')?.id).toBe(p.id);
  });

  it('ignores the player\'s own name/usdxName and empty input', () => {
    const players = fresh();
    const p = players.create('Ben');
    players.update(p.id, { usdxName: 'BenW' });
    players.addAlias(p.id, 'ben');
    players.addAlias(p.id, 'BENW');
    players.addAlias(p.id, '   ');
    expect(p.aliases ?? []).toHaveLength(0);
  });
});
