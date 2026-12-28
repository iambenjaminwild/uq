/** The one store every Studio page shares — transport, visible range,
 *  selection, undo history and the project timeline. Lives in a hook above
 *  the page views so switching pages keeps all of it; pages receive the
 *  same object (or destructure) rather than re-owning state. */
import { useState } from 'react';
import type { ChartPhrase } from './api.js';
import { defaultTimeline, type StudioTimeline } from './studioTimeline.js';

/** Undo/redo unit — smart tools can change bpm/gap alongside notes. */
export interface Snapshot {
  phrases: ChartPhrase[];
  bpm: number;
  gapMs: number;
  label?: string;
}

export function useStudioShared() {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [pxSec, setPxSec] = useState(72);
  const [scrollS, setScrollS] = useState(0);
  const [playT, setPlayT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loopS, setLoopS] = useState<{ a: number; b: number } | null>(null);
  /** project.timeline — always populated (default when no project is
   *  linked) so track headers are one control surface on every page */
  const [timeline, setTimeline] = useState<StudioTimeline>(() => defaultTimeline());
  return {
    sel, setSel,
    past, setPast,
    future, setFuture,
    pxSec, setPxSec,
    scrollS, setScrollS,
    playT, setPlayT,
    playing, setPlaying,
    loopS, setLoopS,
    timeline, setTimeline,
  };
}

export type StudioShared = ReturnType<typeof useStudioShared>;
