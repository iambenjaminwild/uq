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
 */
import { useState } from 'react';
import { JBX_CLIP_FILE, type JbxClip } from './jukeboxLogic';

export type JukeboxWindowVideoProps = {
  clip: JbxClip;
  /** clip to keep warm with preload="auto" (jbxClipNext) */
  next: JbxClip | null;
  onEnded: () => void;
};

const REDUCED = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const LOOPS: ReadonlySet<JbxClip> = new Set(['idle', 'play']);
const url = (clip: JbxClip, ext: string) => `/jukebox/video/${JBX_CLIP_FILE[clip]}.${ext}`;

function Clip({ name, onEnded }: { name: JbxClip; onEnded: () => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <img className="jbp-winvid" src={url(name, 'jpg')} alt="" />;
  return (
    <video
      className="jbp-winvid"
      poster={url(name, 'jpg')}
      muted
      playsInline
      autoPlay
      preload="auto"
      loop={LOOPS.has(name)}
      onEnded={onEnded}
      onError={() => setFailed(true)}
      aria-hidden="true"
    >
      <source src={url(name, 'webm')} type="video/webm" />
      <source src={url(name, 'mp4')} type="video/mp4" />
    </video>
  );
}

export default function JukeboxWindowVideo({ clip, next, onEnded }: JukeboxWindowVideoProps) {
  return (
    <div className="jbp-winvid-mask">
      {REDUCED
        ? <img className="jbp-winvid" src={url(clip, 'jpg')} alt="" />
        : <Clip key={clip} name={clip} onEnded={onEnded} />}
      {!REDUCED && next && next !== clip && (
        <video className="jbp-winvid-pre" key={`pre-${next}`} muted playsInline preload="auto" aria-hidden="true">
          <source src={url(next, 'webm')} type="video/webm" />
          <source src={url(next, 'mp4')} type="video/mp4" />
        </video>
      )}
    </div>
  );
}
