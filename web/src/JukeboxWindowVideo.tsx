/**
 * JukeboxWindowVideo — the mechanism video inside the photo cabinet's
 * punched dome window. Fills .jbp-scene (the mask bbox rect), clipped to the
 * glass shape by window-scene-mask.png.
 *
 * The mask lives on .jbp-winvid-mask (fixed), the video inside is oversized
 * ±2.5% and drifts with the --px/--py parallax vars — the interior slides
 * behind the glass edge without ever exposing its frame edge.
 *
 * The clip state machine lives in Jukebox.tsx (jbxClipReduce); this layer is
 * presentational: it plays the clip for `clip`, reports `ended`, preloads
 * the likely next clip, and always keeps the poster painted — before the
 * first frame arrives, after an error, and outright for reduced-motion
 * (stills only, no <video>).
 *
 * `paused` freezes the running clip mid-frame (the platter visibly stops
 * when the song is paused). A watchdog re-arms on every `timeupdate` and
 * synthesises `ended` after JBX_CLIP_MS * 1.6 without progress, so a
 * stalled/dead clip can't deadlock the machine.
 */
import { useEffect, useRef, useState } from 'react';
import { JBX_CLIP_FILE, JBX_CLIP_MS, useReducedMotion, type JbxClip } from './jukeboxLogic';

export type JukeboxWindowVideoProps = {
  clip: JbxClip;
  /** clip to keep warm with preload="auto" (jbxClipNext) */
  next: JbxClip | null;
  /** freeze the clip mid-frame (song paused) */
  paused?: boolean;
  onEnded: () => void;
};

const LOOPS: ReadonlySet<JbxClip> = new Set(['idle', 'play']);
const url = (clip: JbxClip, ext: string) => `/jukebox/video/${JBX_CLIP_FILE[clip]}.${ext}`;

function Clip({ name, paused, onEnded }: { name: JbxClip; paused: boolean; onEnded: () => void }) {
  const [failed, setFailed] = useState(false);
  const vRef = useRef<HTMLVideoElement>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  /* stall watchdog: a clip that stops progressing past 1.6x its duration
     reports `ended` itself; every timeupdate re-arms it */
  useEffect(() => {
    if (LOOPS.has(name)) return;
    let t = 0;
    const arm = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => onEndedRef.current(), JBX_CLIP_MS[name] * 1.6);
    };
    arm();
    const v = vRef.current;
    v?.addEventListener('timeupdate', arm);
    return () => { window.clearTimeout(t); v?.removeEventListener('timeupdate', arm); };
  }, [name]);

  /* pause freezes the frame (needle stays down, platter stops) */
  useEffect(() => {
    const v = vRef.current;
    if (!v) return;
    if (paused) v.pause();
    else void v.play().catch(() => {});
  }, [paused]);

  if (failed) return <img className="jbp-winvid" src={url(name, 'jpg')} alt="" />;
  return (
    <video
      ref={vRef}
      className="jbp-winvid"
      poster={url(name, 'jpg')}
      muted
      playsInline
      autoPlay
      preload="auto"
      loop={LOOPS.has(name)}
      disablePictureInPicture
      disableRemotePlayback
      onEnded={onEnded}
      onError={() => setFailed(true)}
      aria-hidden="true"
    >
      <source src={url(name, 'webm')} type="video/webm" />
      <source src={url(name, 'mp4')} type="video/mp4" />
    </video>
  );
}

export default function JukeboxWindowVideo({ clip, next, paused = false, onEnded }: JukeboxWindowVideoProps) {
  const reduced = useReducedMotion();
  return (
    <div className="jbp-winvid-mask">
      {reduced
        ? <img className="jbp-winvid" src={url(clip, 'jpg')} alt="" />
        : <Clip key={clip} name={clip} paused={paused} onEnded={onEnded} />}
      {!reduced && next && next !== clip && (
        <video className="jbp-winvid-pre" key={`pre-${next}`} muted playsInline preload="auto" disablePictureInPicture disableRemotePlayback aria-hidden="true">
          <source src={url(next, 'webm')} type="video/webm" />
          <source src={url(next, 'mp4')} type="video/mp4" />
        </video>
      )}
    </div>
  );
}
