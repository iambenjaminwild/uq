import { describe, expect, it } from 'vitest';
import { StageRoom } from '../index.js';

const room = () => new StageRoom(() => {});

describe('USB mic slots (tv-p*)', () => {
  it('seeds mic-only singers that show in the lobby roster', () => {
    const r = room();
    r.setPlayStyle('manual');
    const st = r.ensureLocalSingers(2);
    const slots = st.players.filter(p => p.id.startsWith('tv-p'));
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ role: 'player', ready: true, micMode: 'tv-1' });
    expect(slots[1].micMode).toBe('tv-2');
  });

  it('does not double-VIP when a real player already holds it', () => {
    const r = room();
    const j = r.join({ name: 'Ash', bypassCode: true });
    if (!j.ok) throw new Error('join failed');
    const pid = j.player.id;
    r.setPlayStyle('manual');
    r.ensureLocalSingers(2);
    const st = r.state.players;
    expect(st.filter(p => p.vip)).toHaveLength(1);
    expect(st.find(p => p.vip)?.id).toBe(pid);
  });

  it('leaving manual mode keeps real players assigned a USB mic', () => {
    const r = room();
    const j = r.join({ name: 'Sam', bypassCode: true });
    if (!j.ok) throw new Error('join failed');
    r.updatePlayer(j.player.id, { micMode: 'tv-2' });
    r.setPlayStyle('manual');
    r.setPlayStyle('party');
    const p = r.state.players.find(x => x.id === j.player.id);
    expect(p).toBeTruthy();
    expect(p?.micMode).toBe('tv-2'); // kept their assigned USB mic
  });

  it('dropping mic count prunes extra seeded slots only', () => {
    const r = room();
    r.setPlayStyle('manual');
    r.ensureLocalSingers(3);
    r.join({ name: 'Jo', bypassCode: true });
    const st = r.ensureLocalSingers(1);
    expect(st.players.filter(p => p.id.startsWith('tv-p'))).toHaveLength(1);
    expect(st.players.some(p => p.name === 'Jo')).toBe(true);
  });

  it('re-seats a mic slot that was demoted to Audience', () => {
    const r = room();
    r.setPlayStyle('manual');
    r.ensureLocalSingers(2);
    r.setPlayerRole('tv-p2', 'audience');
    const st = r.ensureLocalSingers(2);
    const slot = st.players.find(p => p.id === 'tv-p2');
    expect(slot).toMatchObject({ role: 'player', micMode: 'tv-2', ready: true });
  });

  it('promoting a demoted slot restores its USB mic, not a phone', () => {
    const r = room();
    r.setPlayStyle('manual');
    r.ensureLocalSingers(2);
    r.setPlayerRole('tv-p2', 'audience');
    r.setPlayerRole('tv-p2', 'player');
    const slot = r.state.players.find(p => p.id === 'tv-p2');
    expect(slot?.micMode).toBe('tv-2');
    expect(slot?.ready).toBe(true);
  });
});
