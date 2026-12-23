/**
 * JukeboxScene — the fullscreen video stage (video mode). Two crossfading
 * channels stacked in DOM order:
 *
 *   mech  (bottom) — the live mechanism, always mounted and always playing
 *          the JbxClip machine's current clip. Its one-shots report `ended`
 *          even while covered, so a song keeps loading → dropping → playing
 *          behind a zone view and is already spinning when the cover lifts.
 *   cover (top)   — zone camera-move approaches (`to-*` one-shots) and
 *          ambience loops (`speaker`, `arch`), plus the `wide` orbit while
 *          the machine idles. A null cover fades out to reveal the mech.
 *
 * Each channel double-buffers its <video>: the incoming clip loads on the
 * hidden layer and fades in over ~450ms. One-shots carry a stall watchdog
 * (no timeupdate for 1.6x the clip's own duration → synthesise `ended`).
 * `paused` freezes every layer mid-frame. Reduced motion gets the poster.
 */
import { useEffect, useRef, useState } from 'react';
import {
  JBX_SCENE_FILE, JBX_SCENE_LOOP, jbxSceneMs, useReducedMotion,
  type JbxClip, type JbxCoverScene, type JbxScene,
} from './jukeboxLogic';

export type JukeboxSceneProps = {
  /** mechanism clip — the JbxClip machine's current state */
  mech: JbxClip;
  /** mech clip to keep warm with preload="auto" (jbxClipNext) */
  mechNext?: JbxClip | null;
  /** zone cover clip, or null to reveal the mechanism */
  cover: JbxCoverScene | null;
  /** cover clip to keep warm (jbxCoverNext) */
  coverNext?: JbxCoverScene | null;
  /** freeze every layer mid-frame (song paused) */
  paused?: boolean;
  /** mech one-shot finished → advance the clip machine */
  onMechEnded: (scene: JbxScene) => void;
  /** cover one-shot finished (an approach landed) */
  onCoverEnded: (scene: JbxCoverScene) => void;
};

const url = (scene: JbxScene, ext: string) => `/jukebox/scene/${JBX_SCENE_FILE[scene]}.${ext}`;

function Layer({ scene, live, paused, onEnded, onError }: {
  scene: JbxScene;
  /** this layer is the channel's current clip */
  live: boolean;
  paused: boolean;
  onEnded: (scene: JbxScene) => void;
  onError: () => void;
}) {
  const vRef = useRef<HTMLVideoElement>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const loop = JBX_SCENE_LOOP.has(scene);

  /* stall watchdog for one-shots: no timeupdate for 1.6x the clip's own
     duration → report ended so the channel advances */
  useEffect(() => {
    if (loop || !live) return;
    const v = vRef.current;
    let t = 0;
    const arm = () => {
      window.clearTimeout(t);
      const ms = (v && Number.isFinite(v.duration) ? v.duration * 1600 : jbxSceneMs(scene) * 1.6) + 500;
      t = window.setTimeout(() => onEndedRef.current(scene), ms);
    };
    arm();
    v?.addEventListener('timeupdate', arm);
    v?.addEventListener('loadedmetadata', arm);
    return () => { window.clearTimeout(t); v?.removeEventListener('timeupdate', arm); v?.removeEventListener('loadedmetadata', arm); };
  }, [scene, loop, live]);

  /* hidden layers keep playing through the crossfade, then park */
  useEffect(() => {
    const v = vRef.current;
    if (!v) return;
    if (live) {
      if (paused) v.pause();
      else void v.play().catch(() => {});
      return;
    }
    const t = window.setTimeout(() => v.pause(), 520);
    return () => window.clearTimeout(t);
  }, [paused, live]);

  return (
    <video
      /* key per scene: a media element never picks up changed <source>
         children without an explicit load() — remount instead so every
         clip actually plays (and `ended` fires) for its own footage */
      key={scene}
      ref={vRef}
      className={`jbv-clip${live ? ' on' : ''}`}
      poster={url(scene, 'jpg')}
      muted
      playsInline
      preload="auto"
      loop={loop}
      disablePictureInPicture
      disableRemotePlayback
      onEnded={() => { if (live) onEndedRef.current(scene); }}
      onError={() => { if (live) onError(); }}
      aria-hidden="true"
    >
      <source src={url(scene, 'webm')} type="video/webm" />
      <source src={url(scene, 'mp4')} type="video/mp4" />
    </video>
  );
}

/** One crossfading channel: two buffered layers + a warm preload slot. A
 *  null `scene` fades the whole channel out; the last clip lingers through
 *  the fade then unmounts. */
function Channel({ scene, next, paused, onEnded, onError }: {
  scene: JbxScene | null;
  next?: JbxScene | null;
  paused: boolean;
  onEnded: (scene: JbxScene) => void;
  onError: () => void;
}) {
  const [a, setA] = useState<JbxScene | null>(scene);
  const [b, setB] = useState<JbxScene | null>(null);
  const [live, setLive] = useState<'a' | 'b'>('a');
  const liveRef = useRef<'a' | 'b'>('a');
  const sceneRef = useRef<JbxScene | null>(scene);
  /* the clip that stays mounted through a fade-out */
  const [shown, setShown] = useState<JbxScene | null>(scene);

  /* scene change → load it on the hidden layer, then flip live (the CSS
     fade reveals it whenever frames arrive; posters underlay) */
  useEffect(() => {
    if (scene === sceneRef.current) return;
    sceneRef.current = scene;
    if (scene) {
      setShown(scene);
      const other = liveRef.current === 'a' ? 'b' : 'a';
      if (other === 'a') setA(scene); else setB(scene);
      const id = window.setTimeout(() => { liveRef.current = other; setLive(other); }, 30);
      return () => window.clearTimeout(id);
    }
    /* scene cleared → fade the channel out, then unmount */
    const t = window.setTimeout(() => { setShown(null); setA(null); setB(null); }, 620);
    return () => window.clearTimeout(t);
  }, [scene]);

  if (!shown) return null;
  return (
    <div className={`jbv-ch${scene ? '' : ' off'}`} aria-hidden="true">
      {a && <Layer scene={a} live={live === 'a'} paused={paused && live === 'a'} onEnded={onEnded} onError={onError} />}
      {b && <Layer scene={b} live={live === 'b'} paused={paused && live === 'b'} onEnded={onEnded} onError={onError} />}
      {next && next !== scene && next !== a && next !== b && (
        <video className="jbv-pre" key={`pre-${next}`} muted playsInline preload="auto" disablePictureInPicture disableRemotePlayback>
          <source src={url(next, 'webm')} type="video/webm" />
          <source src={url(next, 'mp4')} type="video/mp4" />
        </video>
      )}
    </div>
  );
}

export default function JukeboxScene({
  mech, mechNext = null, cover, coverNext = null, paused = false, onMechEnded, onCoverEnded,
}: JukeboxSceneProps) {
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState(false);
  const mechScene: JbxScene = `mech-${mech}`;
  const mechWarm: JbxScene | null = mechNext ? `mech-${mechNext}` : null;

  if (reduced || failed) {
    const still = cover ?? mechScene;
    return <div className="jbv-stack"><img className="jbv-clip on" src={url(still, 'jpg')} alt="" /></div>;
  }
  return (
    <div className="jbv-stack" aria-hidden="true">
      <Channel
        scene={mechScene}
        next={mechWarm}
        paused={paused}
        onEnded={onMechEnded}
        onError={() => setFailed(true)}
      />
      <Channel
        scene={cover}
        next={coverNext}
        paused={paused}
        onEnded={s => onCoverEnded(s as JbxCoverScene)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}
