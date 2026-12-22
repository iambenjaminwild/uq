/**
 * useJukeboxCamera — drives drei CameraControls through the zone system.
 *
 * - intent(zone): 180ms hover/focus intent delay → transition (500-700ms ease)
 * - keys 1-4 select zones, 0/Esc returns to full, double-click resets
 * - song start → 2s push-in on the window, then back unless interacting
 * - 3s idle → full view; slow ±2° sway while idle at full
 * - orbit limits azimuth ±40° / polar ±12° around the current pose,
 *   wheel dolly within min/maxDistance, camera never clips the model
 * - catalogue open → camera-controls setViewport squeezes the render into
 *   the free area right of the drawer (closing restores it)
 * - prefers-reduced-motion → no sway, no push-in, instant zone moves
 */
import { useCallback, useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { CameraControls } from '@react-three/drei';
import * as THREE from 'three';
import { CAM, orbitLimits, zonePose, ZONE_KEYS, type ZoneName } from './cameraZones';
import { prefersReducedMotion } from '../three/animation';

export type { ZoneName };

const INTENT_MS = 180;
const IDLE_MS = 3000;
const PUSHIN_MS = 2000;
const JB_DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbdebug');

export function useJukeboxCamera(p: {
  controls: React.RefObject<CameraControls | null>;
  glb: boolean;
  current: unknown;
  playing?: boolean;
  catalogueOpen?: boolean;
  onZone?: (z: ZoneName) => void;
}) {
  const { size } = useThree();
  const zone = useRef<ZoneName>('full');
  const intentT = useRef<number | null>(null);
  const idleT = useRef<number | null>(null);
  const pushT = useRef<number | null>(null);
  const interacting = useRef(0); // epoch ms of last user interaction
  const swayPhase = useRef(0);
  const reduced = useRef(prefersReducedMotion());
  const glbRef = useRef(p.glb);
  glbRef.current = p.glb;

  const goTo = useCallback((z: ZoneName, instant = false) => {
    const c = p.controls.current;
    if (!c) return;
    zone.current = z;
    p.onZone?.(z);
    const pose = zonePose(z, glbRef.current, size.width / size.height);
    const lim = orbitLimits(pose);
    c.minAzimuthAngle = lim.minAz; c.maxAzimuthAngle = lim.maxAz;
    c.minPolarAngle = lim.minPol; c.maxPolarAngle = lim.maxPol;
    c.minDistance = lim.minDist; c.maxDistance = lim.maxDist;
    c.setLookAt(...pose.position, ...pose.target, reduced.current || instant ? false : true);
  }, [p.controls, size]);

  const poke = useCallback(() => { interacting.current = performance.now(); }, []);

  /* initial pose — CameraControls' target defaults to (0,0,0), which frames
   * the cabinet floating high above the floor; snap to 'full' on mount */
  useEffect(() => { goTo('full', true); }, [goTo]);

  /** 180ms intent delay before a hover/focus zoom. */
  const intent = useCallback((z: ZoneName | null) => {
    if (intentT.current) window.clearTimeout(intentT.current);
    intentT.current = null;
    if (!z) return;
    poke();
    intentT.current = window.setTimeout(() => goTo(z), INTENT_MS);
  }, [goTo, poke]);

  /* keyboard: 1-4 zones, 0/Esc full */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      const z = ZONE_KEYS[e.key];
      if (z) { poke(); goTo(z); e.preventDefault(); }
      else if (e.key === '0' || e.key === 'Escape') { poke(); goTo('full'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goTo, poke]);

  /* idle → full (disabled under ?jbdebug so zone screenshots don't race it) */
  useEffect(() => {
    if (new URLSearchParams(location.search).has('jbdebug')) return;
    const iv = window.setInterval(() => {
      if (zone.current !== 'full' && performance.now() - interacting.current > IDLE_MS) goTo('full');
    }, 500);
    return () => window.clearInterval(iv);
  }, [goTo]);

  /* song start → push-in on the window (skip when interacting, reduced-motion,
     * or ?jbdebug so zone screenshots stay put) */
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (JB_DEBUG) return;
    if (!p.current || reduced.current) return;
    if (performance.now() - interacting.current < 500) return;
    goTo('window');
    if (pushT.current) window.clearTimeout(pushT.current);
    pushT.current = window.setTimeout(() => {
      if (performance.now() - interacting.current > 1500) goTo('full');
    }, PUSHIN_MS);
    return () => { if (pushT.current) window.clearTimeout(pushT.current); };
  }, [p.current, goTo]); // eslint-disable-line react-hooks/exhaustive-deps

  /* catalogue drawer → squeeze the render into the free area on the right */
  useEffect(() => {
    const c = p.controls.current;
    if (!c) return;
    if (p.catalogueOpen) {
      const free = size.width - Math.min(440, size.width * 0.34);
      c.setViewport(Math.round(size.width - free), 0, Math.round(free), size.height);
    } else {
      c.setViewport(0, 0, size.width, size.height);
    }
  }, [p.catalogueOpen, p.controls, size]);

  /* idle sway + keep azimuth ease after setLookAt */
  const cam3 = useThree(s => s.camera);
  useFrame((_s, dt) => {
    const c = p.controls.current;
    if (JB_DEBUG) {
      (window as unknown as Record<string, unknown>).__jbcam = c ? {
        zone: zone.current, pos: cam3.position.toArray().map(n => +n.toFixed(2)),
        targ: c.getTarget(new THREE.Vector3()).toArray().map(n => +n.toFixed(2)),
      } : { zone: 'no-controls' };
      (window as unknown as Record<string, unknown>).__jbcontrols = c;
      (window as unknown as Record<string, unknown>).__jbcam3 = cam3;
      (window as unknown as Record<string, unknown>).__jbTHREE = THREE;
    }
    if (!c || reduced.current) return;
    // sway only while a record spins — under frameloop="demand" an idle sway
    // would self-sustain the render loop forever and never sleep
    const idle = performance.now() - interacting.current > IDLE_MS;
    if (zone.current === 'full' && idle && p.playing) {
      swayPhase.current += Math.min(dt, 0.1) * 0.35;
      const baseAz = Math.atan2(CAM.fullPos.x - CAM.fullTarget.x, CAM.fullPos.z - CAM.fullTarget.z);
      c.azimuthAngle = baseAz + Math.sin(swayPhase.current) * THREE.MathUtils.degToRad(2);
    }
  });

  return { goTo, intent, poke, zone };
}
