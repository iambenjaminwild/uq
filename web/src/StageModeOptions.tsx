import { useState } from 'react';
import { api, type StageModeOptions, type StageState, type StageTriviaFormat } from './api';

export type ModeOptionsTab = 'singing' | 'battle' | 'trivia' | 'pass-the-mic' | 'medley' | 'finish-lyric' | 'blind-bars' | 'hitlist' | 'tv';

const TABS: { id: ModeOptionsTab; label: string; icon: string }[] = [
  { id: 'tv', label: 'TV Display', icon: 'bi-tv-fill' },
  { id: 'singing', label: 'Solos · Duets · 1v1', icon: 'bi-mic-fill' },
  { id: 'battle', label: 'Battles & Brackets', icon: 'bi-trophy-fill' },
  { id: 'trivia', label: 'Music Trivia', icon: 'bi-music-note-beamed' },
  { id: 'pass-the-mic', label: 'Pass the Mic', icon: 'bi-fire' },
  { id: 'medley', label: 'Medley Blitz', icon: 'bi-lightning-charge-fill' },
  { id: 'finish-lyric', label: 'Finish the Lyric', icon: 'bi-chat-quote-fill' },
  { id: 'blind-bars', label: 'Blind Bars', icon: 'bi-eye-slash-fill' },
  { id: 'hitlist', label: 'The Hit List', icon: 'bi-boombox-fill' },
];

const FORMATS: { id: StageTriviaFormat; label: string }[] = [
  { id: 'audio', label: 'Audio' },
  { id: 'truefalse', label: 'True / False' },
  { id: 'cover', label: 'Album Art' },
  { id: 'video', label: 'Silent Video' },
  { id: 'spotle', label: 'Spotle' },
  { id: 'year', label: 'Year' },
];

const MEDLEY_FILTERS = [
  ['all', 'Any'], ['80s', "80s"], ['90s', '90s'], ['2000s', '00s'], ['2010s', '10s'], ['pop', 'Pop'], ['rock', 'Rock'],
] as const;

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="stage-mo-row">
      <div className="stage-mo-label"><strong>{title}</strong>{hint && <span>{hint}</span>}</div>
      <div className="stage-mo-chips">{children}</div>
    </div>
  );
}

function Toggle({ on, disabled, onClick }: { on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      className={`mo-switch${on ? ' on' : ''}`}
      onClick={onClick}
    >
      <span className="mo-switch-knob" />
    </button>
  );
}

function Chip({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" disabled={disabled} className={`stage-chip${on ? ' active' : ''}`} onClick={onClick}>
      {children}
    </button>
  );
}

/** Per-game-mode "Mode Options" drawer shared by the TV and the VIP phone. */
export function ModeOptionsDrawer({
  stage, canEdit, initialTab = 'singing', onClose,
}: { stage: StageState; canEdit: boolean; initialTab?: ModeOptionsTab; onClose: () => void }) {
  const [tab, setTab] = useState<ModeOptionsTab>(initialTab);
  const mo = stage.settings.modeOptions;
  if (!mo) return null;
  const set = <K extends keyof StageModeOptions>(group: K, patch: Partial<StageModeOptions[K]>) => {
    if (!canEdit) return;
    void api.stageSettings({ modeOptions: { [group]: patch } as never });
  };
  const toggleFormat = (f: StageTriviaFormat) => {
    const cur = mo.trivia.formats;
    const next = cur.includes(f) ? cur.filter(x => x !== f) : [...cur, f];
    if (next.length) set('trivia', { formats: next });
  };

  return (
    <div className="stage-mo-overlay" onClick={onClose}>
      <div className="stage-mo-drawer" onClick={e => e.stopPropagation()} role="dialog" aria-label="Mode Options">
        <div className="stage-mo-head">
          <div>
            <div className="stage-eyebrow">MODE OPTIONS</div>
            <strong>{canEdit ? 'Tweak each game mode' : 'Only the VIP can change these'}</strong>
          </div>
          <button type="button" className="stage-hdr-btn" onClick={onClose}><i className="bi bi-x-lg" /> Done</button>
        </div>
        <div className="stage-mo-tabs">
          {TABS.map(t => (
            <button key={t.id} type="button" className={`stage-mo-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
              <i className={`bi ${t.icon}`} /> {t.label}
            </button>
          ))}
        </div>
        <div className="stage-mo-body">
          {tab === 'tv' && (
            <>
              <Row title="Enabled game modes" hint="Killed modes vanish from mode-select instantly — no redeploy needed">
                {([['karaoke', 'Solos'], ['duets', 'Duets'], ['duel', '1v1 Duel'], ['battle', 'Battles'], ['minigames', 'Mini-Games'], ['uqlive', 'UQ LIVE'], ['practice', 'Practice']] as const).map(([id, label]) => {
                  const cur = stage.settings.disabledModes ?? [];
                  const off = cur.includes(id);
                  return (
                    <Chip key={id} on={!off} disabled={!canEdit}
                      onClick={() => void api.stageSettings({ disabledModes: off ? cur.filter(m => m !== id) : [...cur, id] })}>
                      {label}
                    </Chip>
                  );
                })}
              </Row>
              <Row title="Text size on the TV" hint="Scale up all on-screen text and controls for big rooms">
                {([[1, 'Standard'], [1.15, 'Large'], [1.3, 'Huge']] as const).map(([v, label]) => (
                  <Chip key={v} on={(stage.settings.tvTextScale ?? 1) === v} disabled={!canEdit} onClick={() => void api.stageSettings({ tvTextScale: v })}>{label}</Chip>
                ))}
              </Row>
              <Row title="Streamer mode" hint="Hides or blurs the join code so stream viewers can't join">
                <Chip on={(stage.settings.streamMode ?? 'off') === 'off'} disabled={!canEdit} onClick={() => void api.stageSettings({ streamMode: 'off' })}>Off</Chip>
                <Chip on={stage.settings.streamMode === 'blur'} disabled={!canEdit} onClick={() => void api.stageSettings({ streamMode: 'blur' })}>Blur code</Chip>
                <Chip on={stage.settings.streamMode === 'hide'} disabled={!canEdit} onClick={() => void api.stageSettings({ streamMode: 'hide' })}>Hide code</Chip>
              </Row>
            </>
          )}
          {tab === 'singing' && (
            <>
              <Row title="Default Difficulty">
                {(['easy', 'medium', 'hard'] as const).map(d => (
                  <Chip key={d} on={mo.singing.difficulty === d} disabled={!canEdit} onClick={() => { set('singing', { difficulty: d }); void api.stageMode(stage.mode, d); }}>
                    {d[0].toUpperCase() + d.slice(1)}
                  </Chip>
                ))}
              </Row>
              <Row title="Vocal mix" hint="Instrumental strips the guide vocals for real karaoke">
                <Chip on={(stage.settings.trackMode ?? 'original') === 'original'} disabled={!canEdit} onClick={() => void api.stageSettings({ trackMode: 'original' })}>Original</Chip>
                <Chip on={stage.settings.trackMode === 'instrumental'} disabled={!canEdit} onClick={() => void api.stageSettings({ trackMode: 'instrumental' })}>Instrumental</Chip>
                <Chip on={stage.settings.trackMode === 'guide'} disabled={!canEdit} onClick={() => void api.stageSettings({ trackMode: 'guide' })}>Guide vocals</Chip>
              </Row>
              <Row title="Censor explicit lyrics" hint="What to do with masked '*' syllables in the audio">
                <Chip on={(stage.settings.censorAudio ?? 'off') === 'off'} disabled={!canEdit} onClick={() => void api.stageSettings({ censorAudio: 'off' })}>Off</Chip>
                <Chip on={stage.settings.censorAudio === 'mute'} disabled={!canEdit} onClick={() => void api.stageSettings({ censorAudio: 'mute' })}>Mute</Chip>
                <Chip on={stage.settings.censorAudio === 'beep'} disabled={!canEdit} onClick={() => void api.stageSettings({ censorAudio: 'beep' })}>Beep</Chip>
              </Row>
              <Row title="Auto-rotate singers" hint="Next player is lined up after each song">
                <Toggle on={mo.singing.autoRotate} disabled={!canEdit} onClick={() => set('singing', { autoRotate: !mo.singing.autoRotate })} />
              </Row>
              <Row title="No-Fail / Party Scoring" hint="Forgiving pitch window so everyone gets a big score">
                <Toggle on={mo.singing.noFail} disabled={!canEdit} onClick={() => set('singing', { noFail: !mo.singing.noFail })} />
              </Row>
            </>
          )}
          {tab === 'battle' && (
            <>
              <Row title="Vote countdown">
                {[10, 15, 25].map(n => <Chip key={n} on={mo.battle.voteSecs === n} disabled={!canEdit} onClick={() => set('battle', { voteSecs: n })}>{n}s</Chip>)}
              </Row>
              <Row title="Songs per vote">
                {[2, 3].map(n => <Chip key={n} on={mo.battle.optionsPerVote === n} disabled={!canEdit} onClick={() => set('battle', { optionsPerVote: n })}>{n} options</Chip>)}
              </Row>
              <Row title="Bracket size">
                {[4, 8].map(n => <Chip key={n} on={mo.battle.bracketSize === n} disabled={!canEdit} onClick={() => set('battle', { bracketSize: n })}>{n} singers</Chip>)}
              </Row>
            </>
          )}
          {tab === 'trivia' && (
            <>
              <Row title="Rounds">
                {[6, 8, 10, 12].map(n => <Chip key={n} on={mo.trivia.rounds === n} disabled={!canEdit} onClick={() => set('trivia', { rounds: n })}>{n}</Chip>)}
              </Row>
              <Row title="Time per question">
                {[15, 22, 30].map(n => <Chip key={n} on={mo.trivia.secondsPerQuestion === n} disabled={!canEdit} onClick={() => set('trivia', { secondsPerQuestion: n })}>{n}s</Chip>)}
              </Row>
              <Row title="Question formats" hint="At least one stays on">
                {FORMATS.map(f => <Chip key={f.id} on={mo.trivia.formats.includes(f.id)} disabled={!canEdit} onClick={() => toggleFormat(f.id)}>{f.label}</Chip>)}
              </Row>
              <Row title="Tony's close-miss clip" hint="Plays full screen when a Spotle guess has the same genre and era as the answer">
                <Toggle on={mo.trivia.closeMissClip} disabled={!canEdit} onClick={() => set('trivia', { closeMissClip: !mo.trivia.closeMissClip })} />
              </Row>
              <Row title="Name That Tune clips" hint="Backwards plays the ~9s clip reversed — guess the backwards song">
                <Chip on={!mo.trivia.backwardsAudio} disabled={!canEdit} onClick={() => set('trivia', { backwardsAudio: false })}>Forward</Chip>
                <Chip on={mo.trivia.backwardsAudio} disabled={!canEdit} onClick={() => set('trivia', { backwardsAudio: true })}>Backwards</Chip>
              </Row>
            </>
          )}
          {tab === 'pass-the-mic' && (
            <>
              <Row title="Swap interval">
                {[10, 16, 24].map(n => <Chip key={n} on={mo.passTheMic.intervalSec === n} disabled={!canEdit} onClick={() => set('passTheMic', { intervalSec: n })}>{n}s</Chip>)}
                <Chip on={mo.passTheMic.intervalSec === 0} disabled={!canEdit} onClick={() => set('passTheMic', { intervalSec: 0 })}>Random Chaos 8–20s</Chip>
              </Row>
              <Row title="Who's next">
                <Chip on={mo.passTheMic.order === 'fixed'} disabled={!canEdit} onClick={() => set('passTheMic', { order: 'fixed' })}>Fixed order</Chip>
                <Chip on={mo.passTheMic.order === 'random'} disabled={!canEdit} onClick={() => set('passTheMic', { order: 'random' })}>Random spotlight</Chip>
              </Row>
            </>
          )}
          {tab === 'medley' && (
            <>
              <Row title="Songs in the medley">
                {[3, 4, 6].map(n => <Chip key={n} on={mo.medley.songs === n} disabled={!canEdit} onClick={() => set('medley', { songs: n })}>{n}</Chip>)}
              </Row>
              <Row title="Slice duration">
                {[30, 40, 60].map(n => <Chip key={n} on={mo.medley.sliceSec === n} disabled={!canEdit} onClick={() => set('medley', { sliceSec: n })}>{n}s</Chip>)}
              </Row>
              <Row title="Genre / decade" hint="Falls back to any song if too few match">
                {MEDLEY_FILTERS.map(([id, label]) => <Chip key={id} on={mo.medley.filter === id} disabled={!canEdit} onClick={() => set('medley', { filter: id })}>{label}</Chip>)}
              </Row>
            </>
          )}
          {tab === 'finish-lyric' && (
            <>
              <Row title="Drop-out frequency">
                {[3, 4, 5].map(n => <Chip key={n} on={mo.finishLyric.everyNth === n} disabled={!canEdit} onClick={() => set('finishLyric', { everyNth: n })}>Every {n}{n === 3 ? 'rd' : 'th'} phrase</Chip>)}
              </Row>
              <Row title="Vocals during the blank">
                <Chip on={mo.finishLyric.vocals === 'mute'} disabled={!canEdit} onClick={() => set('finishLyric', { vocals: 'mute' })}>Mute completely</Chip>
                <Chip on={mo.finishLyric.vocals === 'faint'} disabled={!canEdit} onClick={() => set('finishLyric', { vocals: 'faint' })}>Faint guide</Chip>
              </Row>
              <Row title="Tony's queue" hint="Songs per run when Tony builds the queue">
                {[2, 3, 4, 5].map(n => <Chip key={n} on={mo.finishLyric.songs === n} disabled={!canEdit} onClick={() => set('finishLyric', { songs: n })}>{n} songs</Chip>)}
              </Row>
            </>
          )}
          {tab === 'blind-bars' && (
            <Row title="Difficulty">
              <Chip on={mo.blindBars.difficulty === 'mild'} disabled={!canEdit} onClick={() => set('blindBars', { difficulty: 'mild' })}>Mild · 6s</Chip>
              <Chip on={mo.blindBars.difficulty === 'standard'} disabled={!canEdit} onClick={() => set('blindBars', { difficulty: 'standard' })}>Standard · 10s</Chip>
              <Chip on={mo.blindBars.difficulty === 'hardcore'} disabled={!canEdit} onClick={() => set('blindBars', { difficulty: 'hardcore' })}>Hardcore · whole chorus</Chip>
            </Row>
          )}
          {tab === 'hitlist' && mo.hitlist && (
            <>
              <Row title="Teams" hint="Teams mode lets phones pick a side in the lobby">
                <Chip on={mo.hitlist.teamMode === 'solo'} disabled={!canEdit} onClick={() => set('hitlist', { teamMode: 'solo' })}>Everyone solo</Chip>
                <Chip on={mo.hitlist.teamMode === 'pairs'} disabled={!canEdit} onClick={() => set('hitlist', { teamMode: 'pairs' })}>Pairs</Chip>
                <Chip on={mo.hitlist.teamMode === 'teams'} disabled={!canEdit} onClick={() => set('hitlist', { teamMode: 'teams' })}>Pick teams</Chip>
              </Row>
              <Row title="Chart Rundown" hint="Rapid-fire finale — points fall after 5s">
                {[5, 8, 10].map(n => <Chip key={n} on={mo.hitlist.chartSongs === n} disabled={!canEdit} onClick={() => set('hitlist', { chartSongs: n })}>{n} songs</Chip>)}
              </Row>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
