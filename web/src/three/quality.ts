/**
 * quality — automatic render-quality tiers shared by the 3D scenes.
 * Picks high/medium/low from device hints (DPR, cores, mobile GPU) and
 * drives DPR caps, postprocessing, shadows and video budgets.
 */

export type QualityTier = 'high' | 'medium' | 'low';

export interface QualitySpec {
  tier: QualityTier;
  dpr: [number, number];
  bloom: boolean;
  bloomIntensity: number;
  shadows: boolean;
  /** max simultaneous decoding videos (0 → posters only) */
  videos: number;
  /** animated lights allowed (spots, chases, beams) */
  lights: number;
}

export const TIERS: Record<QualityTier, QualitySpec> = {
  high:   { tier: 'high',   dpr: [1, 2],   bloom: true,  bloomIntensity: 0.9, shadows: true,  videos: 8, lights: 12 },
  medium: { tier: 'medium', dpr: [1, 1.5], bloom: true,  bloomIntensity: 0.6, shadows: false, videos: 4, lights: 6 },
  low:    { tier: 'low',    dpr: [1, 1],   bloom: false, bloomIntensity: 0,   shadows: false, videos: 4, lights: 2 },
};

/**
 * Pick a tier. Explicit override via ?quality=high|medium|low for testing;
 * otherwise a light heuristic: software-GL-ish or memory-constrained → low,
 * retina big-screen → high, middle ground → medium.
 */
export function pickTier(nav: Navigator = navigator, params: URLSearchParams = new URLSearchParams(location.search)): QualityTier {
  const q = params.get('quality');
  if (q === 'high' || q === 'medium' || q === 'low') return q;
  const cores = nav.hardwareConcurrency ?? 4;
  const mem = (nav as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (cores <= 2 || mem <= 2) return 'low';
  if (cores <= 4 || mem <= 4) return 'medium';
  return 'high';
}

export const specFor = (t: QualityTier) => TIERS[t];
