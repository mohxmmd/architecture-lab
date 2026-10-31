import { Rng } from './rng';

export type TrafficPattern =
  | { kind: 'constant' }
  | { kind: 'ramp'; toMult: number; durationSec: number }
  | { kind: 'flash'; peakMult: number; riseSec: number; holdSec: number }
  | { kind: 'viral' }
  | { kind: 'periodic'; amplitude: number; periodSec: number }
  | { kind: 'random'; volatility: number }
  | { kind: 'keyframes'; points: [number, number][] };

export interface TrafficSettings {
  baseRps: number;
  pattern: TrafficPattern;
}

export const TRAFFIC_PRESETS: { label: string; rps: number }[] = [
  { label: '100', rps: 100 },
  { label: '1K', rps: 1_000 },
  { label: '10K', rps: 10_000 },
  { label: '100K', rps: 100_000 },
  { label: '1M', rps: 1_000_000 },
  { label: '10M', rps: 10_000_000 },
  { label: '100M', rps: 100_000_000 },
];

export const PATTERN_PRESETS: { id: string; label: string; description: string; pattern: TrafficPattern }[] = [
  { id: 'constant', label: 'Constant', description: 'Steady load at the base rate.', pattern: { kind: 'constant' } },
  { id: 'ramp', label: 'Ramp ×10', description: 'Linear growth to 10× over 60s.', pattern: { kind: 'ramp', toMult: 10, durationSec: 60 } },
  { id: 'flash', label: 'Flash crowd', description: '×20 in 10 seconds, holds 30s, then decays.', pattern: { kind: 'flash', peakMult: 20, riseSec: 10, holdSec: 30 } },
  { id: 'viral', label: 'Viral spike', description: '1× → 50× → 200× → 5× over two minutes.', pattern: { kind: 'viral' } },
  { id: 'periodic', label: 'Periodic', description: 'Daily-like wave, ±60% every 60s.', pattern: { kind: 'periodic', amplitude: 0.6, periodSec: 60 } },
  { id: 'random', label: 'Random', description: 'Stochastic walk with bursts (seeded).', pattern: { kind: 'random', volatility: 0.25 } },
];

/** Linear interpolation over [t, value] keyframes. */
export function interpolate(points: [number, number][], t: number): number {
  if (points.length === 0) return 1;
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    const [t0, v0] = points[i - 1];
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / Math.max(t1 - t0, 1e-9);
  }
  return points[points.length - 1][1];
}

const VIRAL: [number, number][] = [
  [0, 1],
  [20, 1],
  [35, 50],
  [60, 200],
  [90, 60],
  [120, 5],
];

/** Creates a deterministic rps(t) function for traffic settings. */
export function makeTrafficFn(settings: TrafficSettings, seed = 7): (t: number) => number {
  const { baseRps, pattern } = settings;
  switch (pattern.kind) {
    case 'constant':
      return () => baseRps;
    case 'ramp':
      return (t) => baseRps * (1 + (pattern.toMult - 1) * Math.min(1, t / pattern.durationSec));
    case 'flash':
      return (t) => {
        const { peakMult, riseSec, holdSec } = pattern;
        if (t < 5) return baseRps;
        const tt = t - 5;
        if (tt < riseSec) return baseRps * (1 + (peakMult - 1) * (tt / riseSec));
        if (tt < riseSec + holdSec) return baseRps * peakMult;
        const decay = Math.exp(-(tt - riseSec - holdSec) / 20);
        return baseRps * (1 + (peakMult - 1) * decay);
      };
    case 'viral':
      return (t) => baseRps * interpolate(VIRAL, t);
    case 'periodic':
      return (t) => baseRps * (1 + pattern.amplitude * Math.sin((2 * Math.PI * t) / pattern.periodSec));
    case 'random': {
      // Precompute a seeded walk at 1s resolution so rps(t) is a pure function of t.
      const rng = new Rng(seed);
      const walk: number[] = [1];
      for (let i = 1; i < 3600; i++) {
        const prev = walk[i - 1];
        let next = prev * Math.exp(pattern.volatility * 0.3 * rng.normal());
        if (rng.next() < 0.02) next *= 2 + rng.next() * 3; // burst
        next = next + (1 - next) * 0.08; // mean reversion
        walk.push(Math.min(Math.max(next, 0.2), 8));
      }
      return (t) => {
        const i = Math.floor(t);
        const f = t - i;
        const a = walk[Math.min(i, walk.length - 1)];
        const b = walk[Math.min(i + 1, walk.length - 1)];
        return baseRps * (a + (b - a) * f);
      };
    }
    case 'keyframes':
      return (t) => baseRps * interpolate(pattern.points, t);
  }
}

export function formatRps(rps: number): string {
  if (rps >= 1e9) return `${(rps / 1e9).toFixed(1)}B`;
  if (rps >= 1e6) return `${(rps / 1e6).toFixed(rps >= 1e7 ? 0 : 1)}M`;
  if (rps >= 1e3) return `${(rps / 1e3).toFixed(rps >= 1e4 ? 0 : 1)}K`;
  return rps.toFixed(rps >= 10 ? 0 : 1);
}
