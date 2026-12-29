/** The Mix page — Resolve/Fairlight-style channel strips over the shared
 *  project timeline. Strips mirror the track headers (same tracks, same
 *  M/S/lock state); buses map to karaoke (Singer = what a Stage singer
 *  hears, Preview = the editor monitor, Master = loudness target). All
 *  edits write project.timeline.mix via the callbacks. */
import { useEffect, useState } from 'react';
import {
  EQ_BANDS, busFor, stripFor, trackOf,
  type StudioBus, type StudioMixStrip, type StudioTimeline, type StudioTrack,
} from './studioTimeline';
import { gainForLufs } from './studioLogic';

const AUDIO_TRACKS = ['vocalStem', 'instrumental', 'original', 'video'] as const;

const gainDb = (g: number) => (g <= 0 ? '-∞' : `${20 * Math.log10(g) >= 0 ? '+' : ''}${(20 * Math.log10(g)).toFixed(1)}`);
const fmtBand = (hz: number) => (hz >= 1000 ? `${hz / 1000}k` : `${hz}`);

interface MixProps {
  timeline: StudioTimeline;
  /** post-mix RMS 0–~1 from the monitor graph — polled each frame */
  meter?: () => number;
  /** measured song loudness (LUFS) for the master readout */
  lufs?: number | null;
  onStrip: (trackId: string, patch: Partial<Omit<StudioMixStrip, 'trackId'>>) => void;
  onTrack: (type: StudioTrack['type'], patch: Partial<StudioTrack>) => void;
  onBus: (id: StudioBus['id'], patch: Partial<Omit<StudioBus, 'id'>>) => void;
}

function MeterBar({ level }: { level: number }) {
  // map ~[-60,0] dBFS to 0–100%
  const pct = Math.max(0, Math.min(100, (20 * Math.log10(Math.max(1e-6, level)) + 60) * (100 / 60)));
  return <div className="mix-meter" aria-hidden="true"><div className="mix-meter-fill" style={{ height: `${pct}%` }} /></div>;
}

function EqKnobs({ strip, onStrip }: { strip: StudioMixStrip; onStrip: MixProps['onStrip'] }) {
  return (
    <div className="mix-eq" role="group" aria-label="EQ bands">
      {EQ_BANDS.map((hz, i) => (
        <label key={hz} className="mix-eq-band" title={`${fmtBand(hz)} Hz — ${strip.eq[i] > 0 ? '+' : ''}${strip.eq[i]} dB`}>
          <input type="range" min={-12} max={12} step={1} value={strip.eq[i] ?? 0}
            onChange={e => {
              const eq = [...strip.eq];
              eq[i] = Number(e.target.value);
              onStrip(strip.trackId, { eq });
            }} />
          <span className="mix-eq-label">{fmtBand(hz)}</span>
        </label>
      ))}
    </div>
  );
}

function ChannelStrip({ track, strip, level, onStrip, onTrack }: {
  track: StudioTrack; strip: StudioMixStrip; level: number;
  onStrip: MixProps['onStrip']; onTrack: MixProps['onTrack'];
}) {
  return (
    <div className="mix-strip" data-track={track.type}>
      <div className="mix-strip-name" style={{ borderTopColor: track.color }} title={track.name}>{track.name}</div>
      <EqKnobs strip={strip} onStrip={onStrip} />
      <label className="mix-pan" title={`Pan ${strip.pan > 0 ? 'R' : strip.pan < 0 ? 'L' : 'C'}${Math.abs(strip.pan).toFixed(2)}`}>
        <input type="range" min={-1} max={1} step={0.05} value={strip.pan}
          onChange={e => onStrip(strip.trackId, { pan: Number(e.target.value) })} />
        <span className="mix-eq-label">{strip.pan === 0 ? 'C' : `${Math.abs(strip.pan).toFixed(1)}${strip.pan > 0 ? 'R' : 'L'}`}</span>
      </label>
      <div className="mix-strip-ms">
        <button type="button" className={`studio-rail-btn lt${track.mute ? ' on' : ''}`}
          title={track.mute ? 'Unmute' : 'Mute'} onClick={() => onTrack(track.type, { mute: !track.mute })}>M</button>
        <button type="button" className={`studio-rail-btn lt${track.solo ? ' on' : ''}`}
          title={track.solo ? 'Unsolo' : 'Solo'} onClick={() => onTrack(track.type, { solo: !track.solo })}>S</button>
      </div>
      <div className="mix-strip-fader">
        <input className="mix-fader" type="range" min={0} max={1.5} step={0.02} value={strip.gain}
          title={`Gain ${gainDb(strip.gain)} dB`}
          onChange={e => onStrip(strip.trackId, { gain: Number(e.target.value) })} />
        <MeterBar level={level * strip.gain} />
      </div>
      <div className="mix-strip-gain">{gainDb(strip.gain)} dB</div>
    </div>
  );
}

function BusStrip({ bus, label, level, lufs, onBus }: {
  bus: StudioBus; label: string; level: number; lufs?: number | null; onBus: MixProps['onBus'];
}) {
  const est = lufs != null ? lufs + 20 * Math.log10(Math.max(0.01, bus.gain)) : null;
  const over = est != null && bus.targetLufs != null && est > bus.targetLufs;
  return (
    <div className="mix-strip mix-bus" data-bus={bus.id}>
      <div className="mix-strip-name bus" title={label}>{label}</div>
      {bus.id === 'singer' && (
        <label className="mix-pan" title={`Guide vocal level ${(bus.guideLevel ?? 0).toFixed(2)}`}>
          <span className="mix-eq-label">Guide {(bus.guideLevel ?? 0).toFixed(2)}</span>
          <input type="range" min={0} max={1} step={0.02} value={bus.guideLevel ?? 0}
            onChange={e => onBus(bus.id, { guideLevel: Number(e.target.value) })} />
        </label>
      )}
      {bus.id === 'master' && (
        <>
          <div className={`mix-lufs${over ? ' over' : ''}`} title={est != null ? `Estimated ${est.toFixed(1)} LUFS` : 'No loudness measurement for this song'}>
            {est != null ? `${est.toFixed(1)} LUFS` : '— LUFS'}
          </div>
          {lufs != null && (
            <button type="button" className="btn ghost small mix-norm"
              title={`Set the master gain so the song lands on ${(bus.targetLufs ?? -14).toFixed(0)} LUFS`}
              onClick={() => onBus(bus.id, { gain: gainForLufs(lufs, bus.targetLufs ?? -14) })}>
              → {(bus.targetLufs ?? -14).toFixed(0)} LUFS
            </button>
          )}
          <label className="mix-pan" title="Loudness target">
            <span className="mix-eq-label">Target {(bus.targetLufs ?? -14).toFixed(0)}</span>
            <input type="range" min={-30} max={-6} step={1} value={bus.targetLufs ?? -14}
              onChange={e => onBus(bus.id, { targetLufs: Number(e.target.value) })} />
          </label>
        </>
      )}
      <div className="mix-strip-fader">
        <input className="mix-fader" type="range" min={0} max={1.5} step={0.02} value={bus.gain}
          title={`Gain ${gainDb(bus.gain)} dB`}
          onChange={e => onBus(bus.id, { gain: Number(e.target.value) })} />
        <MeterBar level={level * bus.gain} />
      </div>
      <div className="mix-strip-gain">{gainDb(bus.gain)} dB</div>
    </div>
  );
}

export interface SectionLufs { id: string; label: string; startS: number; endS: number; lufs: number | null; peakDb: number | null }

export function StudioMixPage({ timeline, meter, lufs, onStrip, onTrack, onBus, sections, secBusy, onMeasureSections }: MixProps & {
  /** Marker-section loudness check — measured server-side on demand. */
  sections?: SectionLufs[] | null;
  secBusy?: boolean;
  onMeasureSections?: () => void;
}) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!meter) return;
    let raf = 0;
    const tick = () => { setLevel(meter()); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [meter]);
  const strips = AUDIO_TRACKS
    .map(type => trackOf(timeline, type))
    .filter((t): t is StudioTrack => !!t);
  return (
    <div className="studio-main studio-mix" role="region" aria-label="Mix page">
      <div className="mix-console">
        <div className="mix-strips">
          {strips.map(track => (
            <ChannelStrip key={track.id} track={track}
              strip={stripFor(timeline, track.id) ?? { trackId: track.id, gain: 1, pan: 0, eq: [0, 0, 0, 0, 0, 0] }}
              level={level} onStrip={onStrip} onTrack={onTrack} />
          ))}
        </div>
        <div className="mix-buses">
          {(['singer', 'preview', 'master'] as const).map(id => {
            const bus = busFor(timeline, id);
            if (!bus) return null;
            const label = id === 'singer' ? 'Singer' : id === 'preview' ? 'Preview' : 'Master';
            return <BusStrip key={id} bus={bus} label={label} level={level} lufs={lufs} onBus={onBus} />;
          })}
        </div>
      </div>
      <p className="mix-hint muted small">
        Strips mirror the track headers — M/S state is shared. Singer is what a Stage
        singer hears (instrumental + guide vocal); Preview is the editor monitor.
        The mix saves with the project.
      </p>
      <div className="mix-sections">
        <div className="mix-sections-head">
          <span className="mix-sections-label">Section loudness</span>
          <button type="button" className="btn ghost small" disabled={secBusy || !timeline.markers.length || !onMeasureSections}
            title={timeline.markers.length ? 'Measure integrated LUFS per marker section' : 'Add markers on the timeline first'}
            onClick={onMeasureSections}>
            <i className={`bi ${secBusy ? 'bi-arrow-repeat spin' : 'bi-speedometer2'}`} />
            {secBusy ? ' Measuring…' : sections ? ' Re-measure' : ' Measure sections'}
          </button>
        </div>
        {!!sections?.length && (
          <table className="mix-sections-table">
            <thead><tr><th>Section</th><th>Range</th><th>LUFS</th><th>Δ target</th></tr></thead>
            <tbody>
              {sections.map(s => {
                const target = busFor(timeline, 'master')?.targetLufs ?? -14;
                const delta = s.lufs != null ? s.lufs - target : null;
                return (
                  <tr key={s.id} className={delta != null && Math.abs(delta) > 2 ? 'off' : ''}>
                    <td>{s.label}</td>
                    <td className="muted">{fmtSec2(s.startS)}–{fmtSec2(s.endS)}</td>
                    <td>{s.lufs != null ? s.lufs.toFixed(1) : '—'}</td>
                    <td className={delta != null && Math.abs(delta) > 2 ? 'warn' : 'muted'}>
                      {delta != null ? `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}` : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const fmtSec2 = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Compact popover — level + M/S per audio track, for Pitch and Video pages.
 *  Rendered `position: fixed` under the anchor because the transport bar
 *  clips overflow-x (and therefore overflow-y) — an absolute popover would
 *  be hidden inside it. */
export function MiniMixer({ timeline, anchor, onStrip, onTrack, onClose }: {
  timeline: StudioTimeline;
  /** viewport rect of the toggle button — popover drops below its right edge */
  anchor: { top: number; right: number };
  onStrip: MixProps['onStrip'];
  onTrack: MixProps['onTrack'];
  onClose: () => void;
}) {
  const strips = AUDIO_TRACKS
    .map(type => trackOf(timeline, type))
    .filter((t): t is StudioTrack => !!t);
  return (
    <div className="mini-mix" role="dialog" aria-label="Mini mixer"
      style={{ top: anchor.top + 6, right: anchor.right }}>
      <div className="mini-mix-head">
        <strong>Mixer</strong>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close mixer"><i className="bi bi-x" /></button>
      </div>
      {strips.map(track => {
        const strip = stripFor(timeline, track.id) ?? { trackId: track.id, gain: 1, pan: 0, eq: [0, 0, 0, 0, 0, 0] };
        return (
          <div key={track.id} className="mini-mix-row">
            <span className="mini-mix-name" style={{ color: track.color }} title={track.name}>{track.name}</span>
            <button type="button" className={`studio-rail-btn lt${track.mute ? ' on' : ''}`}
              title={track.mute ? 'Unmute' : 'Mute'} onClick={() => onTrack(track.type, { mute: !track.mute })}>M</button>
            <button type="button" className={`studio-rail-btn lt${track.solo ? ' on' : ''}`}
              title={track.solo ? 'Unsolo' : 'Solo'} onClick={() => onTrack(track.type, { solo: !track.solo })}>S</button>
            <input type="range" min={0} max={1.5} step={0.02} value={strip.gain}
              title={`Gain ${gainDb(strip.gain)} dB`}
              onChange={e => onStrip(track.id, { gain: Number(e.target.value) })} />
            <span className="mini-mix-val">{gainDb(strip.gain)}</span>
          </div>
        );
      })}
    </div>
  );
}
