import type { Simulator } from '../engine/simulator';
import type { Design, RequestType, Role, SimFrame } from '../engine/types';
import type { DiagnosisOption } from '../scenarios/schema';
import { completeAction, startAction, type ActionKind, type PendingAction } from './runbook';

/**
 * An on-call shift: you inherit a running system, something breaks, and you must
 * restore the SLO and keep it there until the shift ends. Mitigations are runbook
 * actions and live design changes.
 */

export interface ShiftEvent {
  atSec: number;
  failure: string;
  target: string;
  params?: Record<string, number | string>;
  /** 0 = lasts until something fixes it. */
  durationSec: number;
}

export interface Slo {
  /** Max error rate, as a fraction. */
  errorRate: number;
  p99Ms: number;
  /** Max delay of asynchronous work (queue lag), seconds. */
  asyncDelaySec?: number;
}

export interface KillSwitch {
  id: string;
  label: string;
  help: string;
  /** Request type the feature sends; turning it off stops that traffic. */
  type: string;
}

export type PlanStep = { atSec: number } & ({ action: ActionKind; nodeId: string } | { design: (d: Design) => Design; note: string } | { flag: string });

export interface Shift {
  id: string;
  title: string;
  tagline: string;
  concepts: string[];
  /** Borrows request types and context from this scenario. */
  scenarioId: string;
  /** Replaces the scenario's request mix. */
  types?: RequestType[];
  /** Constant traffic, as a multiple of the scenario's peak. */
  trafficScale: number;
  design: () => Design;
  page: { title: string; body: string };
  /** Later pages for shifts with more than one incident. */
  morePages?: { atSec: number; title: string; body: string }[];
  flags?: KillSwitch[];
  /** A false alarm: the right response is to watch, not act. Any action fails the shift. */
  expectNoAction?: boolean;
  /** Deploys and config changes visible to the investigation. */
  changes: { atSec: number; text: string }[];
  events: ShiftEvent[];
  slo: Slo;
  /** The SLO must hold for this long at the end of the shift. */
  holdSec: number;
  durationSec: number;
  diagnosis: DiagnosisOption[];
  rootCause: string;
  lesson: { mitigation: string; followUps: string[] };
  /** A plan that resolves the shift. The tests run it. */
  solution: PlanStep[];
}

export interface LogEntry {
  t: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

export interface SecondSample {
  t: number;
  errorRate: number;
  p99: number;
  asyncDelaySec: number;
  attempted: number;
  good: number;
  healthy: boolean;
}

export interface ShiftSession {
  shift: Shift;
  fired: number;
  pending: PendingAction[];
  log: LogEntry[];
  samples: SecondSample[];
  incidentAt: number | null;
  diagnosisAttempts: string[];
  flagsOff: string[];
  finished: boolean;
}

export function createShiftSession(shift: Shift): ShiftSession {
  return { shift, fired: 0, pending: [], log: [], samples: [], incidentAt: null, diagnosisAttempts: [], flagsOff: [], finished: false };
}

/** Runs before every simulator tick: fires scripted events and completes due actions. */
export function shiftBeforeTick(s: ShiftSession, sim: Simulator) {
  const events = s.shift.events;
  while (s.fired < events.length && sim.t >= events[s.fired].atSec) {
    const e = events[s.fired++];
    sim.injectFailure(e.failure, e.target, e.params ?? {}, e.durationSec);
    s.incidentAt ??= e.atSec;
  }
  const due = s.pending.filter((a) => sim.t >= a.completesAt);
  if (due.length) {
    s.pending = s.pending.filter((a) => sim.t < a.completesAt);
    for (const a of due) s.log.push({ t: sim.t, text: completeAction(sim, a), tone: 'info' });
  }
}

export const meetsSlo = (f: Pick<SimFrame, 'errorRate' | 'p99'> & { asyncDelaySec?: number }, slo: Slo) =>
  f.errorRate <= slo.errorRate && f.p99 <= slo.p99Ms && (slo.asyncDelaySec === undefined || (f.asyncDelaySec ?? 0) <= slo.asyncDelaySec);

/** Runs after every simulated second. Returns 'stop' when the shift is over. */
export function shiftAfterSecond(s: ShiftSession, frame: SimFrame): 'stop' | void {
  s.samples.push({
    t: Math.round(frame.t),
    errorRate: frame.errorRate,
    p99: frame.p99,
    asyncDelaySec: frame.asyncDelaySec,
    attempted: frame.attemptedRps,
    good: frame.goodputRps,
    healthy: meetsSlo(frame, s.shift.slo),
  });
  if (frame.t >= s.shift.durationSec - 1e-6) {
    s.finished = true;
    return 'stop';
  }
}

export function runAction(s: ShiftSession, sim: Simulator, design: Design, kind: ActionKind, nodeId: string, role: Role, label: string) {
  if (s.pending.some((a) => a.nodeId === nodeId)) {
    s.log.push({ t: sim.t, text: `${label} is already busy with another action.`, tone: 'warn' });
    return;
  }
  const r = startAction(sim, design, kind, nodeId, role);
  if (r.pending) s.pending.push(r.pending);
  s.log.push({ t: sim.t, text: `${label}: ${r.message}`, tone: 'warn' });
}

/** Flips a kill switch: the feature's requests stop (or resume). */
export function toggleFlag(s: ShiftSession, sim: Simulator, design: Design, flagId: string) {
  const flag = s.shift.flags?.find((f) => f.id === flagId);
  const client = design.nodes.find((n) => n.kind === 'client');
  if (!flag || !client) return;
  if (s.flagsOff.includes(flagId)) {
    for (const f of sim.activeFailures.filter((x) => x.kind === 'feature_off' && x.params.type === flag.type)) sim.clearFailure(f.id);
    s.flagsOff = s.flagsOff.filter((x) => x !== flagId);
    s.log.push({ t: sim.t, text: `Kill switch: ${flag.label} back ON`, tone: 'warn' });
  } else {
    sim.injectFailure('feature_off', client.id, { type: flag.type }, 0);
    s.flagsOff.push(flagId);
    s.log.push({ t: sim.t, text: `Kill switch: ${flag.label} turned OFF`, tone: 'warn' });
  }
}

export function logDesignChange(s: ShiftSession, t: number, text: string) {
  const last = s.log[s.log.length - 1];
  // Coalesce bursts of edits (typing a number) into one entry.
  if (last && last.text === text && t - last.t < 5) return;
  s.log.push({ t, text, tone: 'info' });
}

export interface ShiftResult {
  passed: boolean;
  score: number;
  /** Seconds from the incident to the start of the final healthy streak. */
  mttrSec: number | null;
  breachSec: number;
  failedRequests: number;
  failedShare: number;
  diagnosedFirstTry: boolean;
  diagnosed: boolean;
  actions: number;
  /** Took action during a false alarm. */
  actedOnFalseAlarm: boolean;
}

export function scoreShift(s: ShiftSession): ShiftResult {
  const { samples, shift } = s;
  const start = s.incidentAt ?? 0;
  let streakStart: number | null = null;
  for (let i = samples.length - 1; i >= 0 && samples[i].healthy; i--) streakStart = samples[i].t;
  const tail = samples.slice(-shift.holdSec);
  // Every runbook action, kill switch and design change counts as acting.
  const acted = s.log.some((l) => l.tone === 'warn' || l.text.startsWith('Design change'));
  const passed = s.finished && tail.length >= shift.holdSec && tail.every((x) => x.healthy) && !(shift.expectNoAction && acted);
  const mttrSec = passed && streakStart !== null ? Math.max(0, streakStart - start) : null;
  const after = samples.filter((x) => x.t >= start);
  const breachSec = after.filter((x) => !x.healthy).length;
  const attempted = after.reduce((a, x) => a + x.attempted, 0);
  const failedRequests = after.reduce((a, x) => a + Math.max(0, x.attempted - x.good), 0);
  const failedShare = attempted ? failedRequests / attempted : 0;
  const correct = shift.diagnosis.find((d) => d.correct)?.id;
  const diagnosed = !!correct && s.diagnosisAttempts.includes(correct);
  const diagnosedFirstTry = diagnosed && s.diagnosisAttempts[0] === correct;
  const window = shift.durationSec - start;
  let score = 0;
  if (passed) {
    score += 50;
    score += Math.round(25 * Math.max(0, 1 - (mttrSec ?? window) / Math.max(1, window - shift.holdSec)));
  }
  score += Math.round(15 * Math.max(0, 1 - failedShare / 0.1));
  score += diagnosedFirstTry ? 10 : diagnosed ? 5 : 0;
  const actions = s.log.filter((l) => l.tone === 'warn').length;
  return { passed, score: Math.min(100, score), mttrSec, breachSec, failedRequests, failedShare, diagnosedFirstTry, diagnosed, actions, actedOnFalseAlarm: !!shift.expectNoAction && acted };
}
