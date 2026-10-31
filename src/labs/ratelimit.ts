import { Rng } from '../engine/rng';

/** Five rate-limiting algorithms run against the same arrival sequence for one client. */

export type Algo = 'fixed' | 'slidingLog' | 'slidingCounter' | 'tokenBucket' | 'leakyBucket';

export const ALGOS: { id: Algo; label: string; short: string }[] = [
  { id: 'fixed', label: 'Fixed window counter', short: 'Fixed window' },
  { id: 'slidingLog', label: 'Sliding window log', short: 'Sliding log' },
  { id: 'slidingCounter', label: 'Sliding window counter', short: 'Sliding counter' },
  { id: 'tokenBucket', label: 'Token bucket', short: 'Token bucket' },
  { id: 'leakyBucket', label: 'Leaky bucket (queue)', short: 'Leaky bucket' },
];

export interface LimitConfig {
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
  /** Token bucket capacity, and leaky bucket queue size. */
  burst: number;
}

export const DEFAULT_LIMIT: LimitConfig = { limit: 10, windowMs: 1000, burst: 10 };

export type PatternId = 'steady' | 'boundary' | 'bursty' | 'overload';

export const PATTERNS: { id: PatternId; label: string; help: string }[] = [
  { id: 'steady', label: 'Steady, under the limit', help: '80% of the limit, random (Poisson) arrivals.' },
  { id: 'boundary', label: 'Burst at a window boundary', help: 'A full limit just before a window ends and another just after.' },
  { id: 'bursty', label: 'Bursty client', help: '1.5× the limit packed into 100 ms at the start of each second, idle otherwise.' },
  { id: 'overload', label: 'Sustained overload', help: '2× the limit, all the time.' },
];

export const DURATION_MS = 5000;

function poisson(rng: Rng, ratePerMs: number, from: number, to: number, out: number[]) {
  if (ratePerMs <= 0) return;
  let t = from;
  for (;;) {
    t += -Math.log(Math.max(1e-12, rng.next())) / ratePerMs;
    if (t >= to) return;
    out.push(t);
  }
}

/** Packs `count` requests evenly into [from, to). */
function packed(count: number, from: number, to: number, out: number[]) {
  for (let i = 0; i < count; i++) out.push(from + ((i + 0.5) * (to - from)) / count);
}

export function arrivals(pattern: PatternId, cfg: LimitConfig, seed = 5): number[] {
  const rng = new Rng(seed);
  const rate = cfg.limit / cfg.windowMs;
  const W = cfg.windowMs;
  const out: number[] = [];
  switch (pattern) {
    case 'steady':
      poisson(rng, rate * 0.8, 0, DURATION_MS, out);
      break;
    case 'overload':
      poisson(rng, rate * 2, 0, DURATION_MS, out);
      break;
    case 'bursty':
      for (let s = 0; s < DURATION_MS; s += W) packed(Math.round(cfg.limit * 1.5), s, s + 100, out);
      break;
    case 'boundary': {
      // Quiet background, then a full limit in the last 100 ms of window 2 and another in the first 100 ms of window 3.
      poisson(rng, rate * 0.3, 0, W, out);
      packed(cfg.limit, 2 * W - 100, 2 * W, out);
      packed(cfg.limit, 2 * W, 2 * W + 100, out);
      poisson(rng, rate * 0.3, 3 * W + 500, DURATION_MS, out);
      break;
    }
  }
  return out.sort((a, b) => a - b);
}

export interface Decision {
  t: number;
  allowed: boolean;
  /** When the request is actually let through (later than t for a queued request). */
  releasedAt: number;
}

export interface AlgoResult {
  algo: Algo;
  decisions: Decision[];
  allowed: number;
  rejected: number;
  /** Most requests let through in any sliding window of windowMs. Above `limit` means the limit leaked. */
  maxInAnyWindow: number;
  avgDelayMs: number;
  /** Largest number of values the limiter had to store for this client. */
  peakState: number;
}

export function runLimiter(algo: Algo, cfg: LimitConfig, times: number[]): AlgoResult {
  const { limit, windowMs: W, burst } = cfg;
  const decisions: Decision[] = [];
  let peakState = 0;

  switch (algo) {
    case 'fixed': {
      let win = -1;
      let count = 0;
      for (const t of times) {
        const w = Math.floor(t / W);
        if (w !== win) {
          win = w;
          count = 0;
        }
        const ok = count < limit;
        if (ok) count++;
        decisions.push({ t, allowed: ok, releasedAt: t });
      }
      peakState = 2; // window id + counter
      break;
    }
    case 'slidingLog': {
      const logTimes: number[] = [];
      for (const t of times) {
        while (logTimes.length && logTimes[0] <= t - W) logTimes.shift();
        const ok = logTimes.length < limit;
        if (ok) logTimes.push(t);
        peakState = Math.max(peakState, logTimes.length);
        decisions.push({ t, allowed: ok, releasedAt: t });
      }
      break;
    }
    case 'slidingCounter': {
      let win = -1;
      let cur = 0;
      let prev = 0;
      for (const t of times) {
        const w = Math.floor(t / W);
        if (w !== win) {
          prev = w === win + 1 ? cur : 0;
          cur = 0;
          win = w;
        }
        // Weight the previous window by how much of it still overlaps the sliding window.
        const overlap = 1 - (t - w * W) / W;
        const ok = prev * overlap + cur < limit;
        if (ok) cur++;
        decisions.push({ t, allowed: ok, releasedAt: t });
      }
      peakState = 3; // window id + two counters
      break;
    }
    case 'tokenBucket': {
      const refillPerMs = limit / W;
      let tokens = burst;
      let last = 0;
      for (const t of times) {
        tokens = Math.min(burst, tokens + (t - last) * refillPerMs);
        last = t;
        const ok = tokens >= 1;
        if (ok) tokens -= 1;
        decisions.push({ t, allowed: ok, releasedAt: t });
      }
      peakState = 2; // tokens + last refill time
      break;
    }
    case 'leakyBucket': {
      const gap = W / limit;
      const releases: number[] = [];
      let lastRelease = -Infinity;
      for (const t of times) {
        while (releases.length && releases[0] <= t) releases.shift();
        const ok = releases.length < burst;
        if (ok) {
          lastRelease = Math.max(t, lastRelease + gap);
          releases.push(lastRelease);
        }
        peakState = Math.max(peakState, releases.length);
        decisions.push({ t, allowed: ok, releasedAt: ok ? lastRelease : t });
      }
      break;
    }
  }

  const passed = decisions.filter((d) => d.allowed);
  const out = passed.map((d) => d.releasedAt).sort((a, b) => a - b);
  let maxIn = 0;
  for (let i = 0, j = 0; i < out.length; i++) {
    while (out[i] - out[j] >= W) j++;
    maxIn = Math.max(maxIn, i - j + 1);
  }
  const delay = passed.reduce((a, d) => a + (d.releasedAt - d.t), 0);
  return {
    algo,
    decisions,
    allowed: passed.length,
    rejected: decisions.length - passed.length,
    maxInAnyWindow: maxIn,
    avgDelayMs: passed.length ? delay / passed.length : 0,
    peakState,
  };
}

export const runAll = (cfg: LimitConfig, pattern: PatternId) => {
  const times = arrivals(pattern, cfg);
  return ALGOS.map((a) => runLimiter(a.id, cfg, times));
};
