import { lognormalTail, Rng } from '../engine/rng';
import { DT, type Simulator } from '../engine/simulator';
import type { Design, SimFrame } from '../engine/types';
import type { LogEntry, Slo } from './shift';

/**
 * Deploy drills: ship a new version of the app with a rollout strategy, compare
 * the new version's metrics with the old one's, then promote it or roll it back.
 * The new version runs as a `bad_deploy` failure whose `fraction` the rollout
 * moves live (a good release is a bad_deploy with no bug).
 */

export type Strategy = 'rolling' | 'bluegreen' | 'canary';

export const STRATEGIES: { id: Strategy; label: string; how: string; rollback: string }[] = [
  { id: 'rolling', label: 'Rolling update', how: 'Replaces 20% of instances every 15 s until all run v2. No extra capacity needed.', rollback: 'Rolling back redeploys v1 batch by batch (25% every 5 s).' },
  { id: 'bluegreen', label: 'Blue / green', how: 'Boots a full second fleet (green) in ~20 s, then you switch all traffic at once. Doubles the fleet while both exist.', rollback: 'Instant: switch traffic back to blue.' },
  { id: 'canary', label: 'Canary', how: 'Sends 1% of traffic to v2, then 5%, 25%, 50%, 100% each time you promote.', rollback: 'Instant: route the canary share back to v1.' },
];

export const CANARY_STEPS = [0.01, 0.05, 0.25, 0.5, 1];
const ROLL_STEP = 0.2;
const ROLL_EVERY = 15;
const UNROLL_STEP = 0.25;
const UNROLL_EVERY = 5;
const GREEN_BOOT = 20;

export interface Bug {
  errorRate: number;
  latency: number;
  leakPerMin: number;
}

export type DrillStep = { atSec: number; command: DrillCommand };
export type DrillCommand = { kind: 'start'; strategy: Strategy } | { kind: 'promote' } | { kind: 'pause' } | { kind: 'resume' } | { kind: 'rollback' };

export interface Drill {
  id: string;
  title: string;
  tagline: string;
  concepts: string[];
  scenarioId: string;
  trafficScale: number;
  design: () => Design;
  /** The service being deployed. */
  target: string;
  version: string;
  releaseNotes: string[];
  /** Null = a good release. */
  bug: Bug | null;
  /** Background error rate on the service (both versions), so small canaries look noisy. */
  baselineErrorRate: number;
  slo: Slo;
  durationSec: number;
  /** Bad requests caused by v2 that are acceptable, as a share of all requests in the drill. */
  budgetShare: number;
  lesson: { verdict: string; followUps: string[] };
  /** Plays well; the tests run it. */
  solution: DrillStep[];
}

export interface DrillSample {
  t: number;
  fraction: number;
  /** Null when that version has no traffic. */
  v1Err: number | null;
  v2Err: number | null;
  v1P99: number | null;
  v2P99: number | null;
}

export interface DrillSession {
  drill: Drill;
  strategy: Strategy | null;
  fraction: number;
  stage: number;
  paused: boolean;
  rollingBack: boolean;
  startedAt: number | null;
  lastMoveAt: number;
  greenReadyAt: number | null;
  failureId: string | null;
  baseline: { p50: number; p99: number; n: number };
  log: LogEntry[];
  samples: DrillSample[];
  badRequests: number;
  totalRequests: number;
  rng: Rng;
  pending: DrillCommand[];
  finished: boolean;
}

export function createDrillSession(drill: Drill): DrillSession {
  return {
    drill,
    strategy: null,
    fraction: 0,
    stage: -1,
    paused: false,
    rollingBack: false,
    startedAt: null,
    lastMoveAt: 0,
    greenReadyAt: null,
    failureId: null,
    baseline: { p50: 0, p99: 0, n: 0 },
    log: [],
    samples: [],
    badRequests: 0,
    totalRequests: 0,
    rng: new Rng(17),
    pending: [],
    finished: false,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Queues a player command; it is applied at the next tick so the simulator owns timing. */
export function drillCommand(s: DrillSession, c: DrillCommand) {
  s.pending.push(c);
}

/** What the player may do right now. */
export function drillOptions(s: DrillSession, t: number) {
  const started = s.strategy !== null;
  return {
    start: !started,
    promote:
      started &&
      !s.rollingBack &&
      ((s.strategy === 'canary' && s.fraction > 0 && s.fraction < 1) || (s.strategy === 'bluegreen' && s.fraction === 0 && s.greenReadyAt !== null && t >= s.greenReadyAt)),
    pause: started && s.strategy === 'rolling' && !s.paused && !s.rollingBack && s.fraction < 1,
    resume: started && s.strategy === 'rolling' && s.paused && !s.rollingBack,
    rollback: started && !s.rollingBack && (s.fraction > 0 || (s.strategy === 'bluegreen' && s.greenReadyAt !== null)),
  };
}

function apply(s: DrillSession, sim: Simulator, c: DrillCommand) {
  const t = sim.t;
  const ok = drillOptions(s, t);
  const say = (text: string, tone: LogEntry['tone'] = 'info') => s.log.push({ t, text, tone });
  switch (c.kind) {
    case 'start': {
      if (!ok.start) return;
      const bug = s.drill.bug;
      s.strategy = c.strategy;
      s.startedAt = t;
      s.lastMoveAt = t;
      const f = sim.injectFailure('bad_deploy', s.drill.target, { errorRate: bug?.errorRate ?? 0, latency: bug?.latency ?? 1, leakPerMin: bug?.leakPerMin ?? 0, fraction: 0 }, 0);
      s.failureId = f.id;
      if (c.strategy === 'canary') {
        s.stage = 0;
        s.fraction = CANARY_STEPS[0];
        say(`Canary started: ${pct(s.fraction)} of traffic on ${s.drill.version}`);
      } else if (c.strategy === 'bluegreen') {
        s.greenReadyAt = t + GREEN_BOOT;
        say(`Booting the green fleet with ${s.drill.version} (~${GREEN_BOOT} s)`);
      } else {
        s.fraction = ROLL_STEP;
        say(`Rolling update started: ${pct(s.fraction)} of instances on ${s.drill.version}`);
      }
      return;
    }
    case 'promote':
      if (!ok.promote) return;
      if (s.strategy === 'canary') {
        s.stage++;
        s.fraction = CANARY_STEPS[s.stage];
        say(`Promoted canary to ${pct(s.fraction)}`, 'good');
      } else {
        s.fraction = 1;
        say(`Switched all traffic to green (${s.drill.version})`, 'good');
      }
      return;
    case 'pause':
      if (!ok.pause) return;
      s.paused = true;
      say(`Rollout paused at ${pct(s.fraction)}`);
      return;
    case 'resume':
      if (!ok.resume) return;
      s.paused = false;
      s.lastMoveAt = t;
      say('Rollout resumed');
      return;
    case 'rollback':
      if (!ok.rollback) return;
      if (s.strategy === 'rolling') {
        s.rollingBack = true;
        s.lastMoveAt = t;
        say(`Rolling back from ${pct(s.fraction)}`, 'warn');
      } else {
        s.fraction = 0;
        s.rollingBack = true;
        say(s.strategy === 'bluegreen' ? 'Switched traffic back to blue' : 'Canary rolled back: all traffic on the old version', 'warn');
      }
      return;
  }
}

/** Runs before every simulator tick. */
export function drillBeforeTick(s: DrillSession, sim: Simulator) {
  for (const c of s.pending.splice(0)) apply(s, sim, c);
  const t = sim.t;
  if (s.strategy === 'rolling' && !s.paused) {
    if (s.rollingBack && s.fraction > 0 && t - s.lastMoveAt >= UNROLL_EVERY) {
      s.fraction = Math.max(0, s.fraction - UNROLL_STEP);
      s.lastMoveAt = t;
      s.log.push({ t, text: s.fraction === 0 ? 'Rollback complete: all instances on the old version' : `Rolled back to ${pct(s.fraction)}`, tone: 'warn' });
    } else if (!s.rollingBack && s.fraction < 1 && t - s.lastMoveAt >= ROLL_EVERY) {
      s.fraction = Math.min(1, s.fraction + ROLL_STEP);
      s.lastMoveAt = t;
      s.log.push({ t, text: s.fraction === 1 ? `Rollout complete: all instances on ${s.drill.version}` : `Rolled to ${pct(s.fraction)}`, tone: 'info' });
    }
  }
  if (s.strategy === 'bluegreen' && s.greenReadyAt !== null && t >= s.greenReadyAt && t - DT < s.greenReadyAt) {
    s.log.push({ t, text: 'Green fleet is up and passing health checks. Ready to switch.', tone: 'good' });
  }
  const f = sim.activeFailures.find((x) => x.id === s.failureId);
  if (f) f.params.fraction = s.fraction;
}

/** The new version's current latency multiplier (a leak grows it over time). */
function v2LatencyMult(s: DrillSession, t: number) {
  const bug = s.drill.bug;
  if (!bug || s.startedAt === null) return 1;
  return bug.latency * (1 + (bug.leakPerMin * (t - s.startedAt)) / 60);
}

/** Binomially noisy observed error rate over n requests. */
function observe(rng: Rng, p: number, n: number) {
  if (n < 1) return p;
  const k = Math.max(0, Math.round(n * p + Math.sqrt(n * p * (1 - p)) * rng.normal()));
  return Math.min(1, k / n);
}

/** Runs after every simulated second. Returns 'stop' when the drill is over. */
export function drillAfterSecond(s: DrillSession, frame: SimFrame): 'stop' | void {
  const t = Math.round(frame.t);
  const rps = frame.attemptedRps;
  const f = s.fraction;
  const bug = s.drill.bug;
  const mult = v2LatencyMult(s, frame.t);
  if (f < 1) {
    // Learn v1's latency profile, removing v2's share of the slowdown (the engine mixes versions the same way).
    const mix = 1 + f * (mult - 1);
    const b = s.baseline;
    b.p50 = (b.p50 * b.n + frame.p50 / mix) / (b.n + 1);
    b.p99 = (b.p99 * b.n + frame.p99 / mix) / (b.n + 1);
    b.n = Math.min(b.n + 1, 30);
  }
  const baseErr = Math.max(0, frame.errorRate - f * (bug?.errorRate ?? 0));
  const n2 = rps * f;
  const n1 = rps - n2;
  const v2True = baseErr + (bug?.errorRate ?? 0);
  const sigma = Math.max(0.2, Math.log(Math.max(s.baseline.p99, 1) / Math.max(s.baseline.p50, 1)) / 2.326);
  const p99Noise = (n: number) => Math.exp((0.25 * s.rng.normal()) / Math.sqrt(Math.max(1, n / 200)));
  s.samples.push({
    t,
    fraction: f,
    v1Err: f < 1 ? observe(s.rng, baseErr, n1) : null,
    v2Err: f > 0 ? observe(s.rng, v2True, n2) : null,
    v1P99: f < 1 ? s.baseline.p99 * p99Noise(n1) : null,
    v2P99: f > 0 ? s.baseline.p99 * mult * p99Noise(n2) : null,
  });
  // Requests the new version made worse: extra errors plus extra requests slower than the SLO.
  if (f > 0 && bug) {
    const slowBase = lognormalTail(s.baseline.p50, sigma, s.drill.slo.p99Ms);
    const slowV2 = lognormalTail(s.baseline.p50 * mult, sigma, s.drill.slo.p99Ms);
    const badV2 = bug.errorRate + (1 - bug.errorRate) * slowV2;
    s.badRequests += n2 * Math.max(0, badV2 - slowBase);
  }
  s.totalRequests += rps;
  if (frame.t >= s.drill.durationSec - 1e-6) {
    s.finished = true;
    return 'stop';
  }
}

export interface DrillResult {
  passed: boolean;
  score: number;
  outcome: 'shipped' | 'rolled back' | 'unfinished';
  correct: boolean;
  budget: number;
  badRequests: number;
  budgetUsed: number;
  verdict: string;
}

export function scoreDrill(s: DrillSession): DrillResult {
  const outcome = s.fraction === 1 && !s.rollingBack ? 'shipped' : s.fraction === 0 && s.rollingBack ? 'rolled back' : 'unfinished';
  const good = s.drill.bug === null;
  const correct = good ? outcome === 'shipped' : outcome === 'rolled back';
  const budget = s.drill.budgetShare * Math.max(s.totalRequests, 1);
  const budgetUsed = s.badRequests / Math.max(budget, 1);
  const passed = s.finished && correct && budgetUsed <= 1;
  let score = 0;
  if (correct) score += 55 + Math.round(30 * Math.max(0, 1 - budgetUsed));
  if (passed) score += 15;
  const verdict = !s.finished
    ? 'The drill is still running.'
    : outcome === 'unfinished'
      ? 'Time ran out with the rollout half done. Users are on two versions and nobody decided.'
      : correct && budgetUsed <= 1
        ? good
          ? 'Shipped a healthy release. The noise in a small canary did not scare you off.'
          : 'Caught the bad release and rolled it back before it burned the error budget.'
        : correct
          ? 'Right call, but too late: the bad version hurt more users than the error budget allows.'
          : good
            ? 'You rolled back a healthy release. The difference you saw was noise from a tiny sample.'
            : 'The bad release reached users and stayed there.';
  return { passed, score: Math.min(100, score), outcome, correct, budget, badRequests: s.badRequests, budgetUsed, verdict };
}
