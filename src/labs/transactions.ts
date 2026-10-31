/**
 * One checkout across three services (payment, inventory, shipping), run as a
 * two-phase commit or as an orchestrated saga, with a failure injected.
 */

export type TxMode = '2pc' | 'saga';
export type TxFailure = 'none' | 'inventory-rejects' | 'coordinator-crash' | 'shipping-timeout';

export const TX_FAILURES: { id: TxFailure; label: string; help: string }[] = [
  { id: 'none', label: 'Happy path', help: 'Every service succeeds.' },
  { id: 'inventory-rejects', label: 'Out of stock', help: 'Inventory refuses: the item sold out.' },
  { id: 'coordinator-crash', label: 'Coordinator crashes', help: 'The coordinator / orchestrator dies mid-transaction and restarts later.' },
  { id: 'shipping-timeout', label: 'Shipping times out', help: 'The shipping service stops answering.' },
];

export const SERVICES = ['Payment', 'Inventory', 'Shipping'] as const;
export type Service = (typeof SERVICES)[number];
export type TxLane = 'Coordinator' | Service;
export const TX_LANES: TxLane[] = ['Coordinator', ...SERVICES];

export interface TxConfig {
  mode: TxMode;
  failure: TxFailure;
  /** How long the crashed coordinator stays down. */
  recoveryMs: number;
}

export const DEFAULT_TX: TxConfig = { mode: '2pc', failure: 'none', recoveryMs: 3000 };

const NET = 10;
const WORK = 30;
const TIMEOUT = 400;
const SAGA_RETRIES = 2;

type Tone = 'info' | 'good' | 'warn' | 'bad' | 'muted';
export interface TxSpan {
  lane: TxLane;
  from: number;
  to: number;
  label: string;
  tone: Tone;
}
export interface TxMark {
  lane: TxLane;
  t: number;
  label: string;
  tone: Tone;
}
export interface TxArrow {
  from: TxLane;
  to: TxLane;
  t0: number;
  t1: number;
  label: string;
  tone: Tone;
}

export type FinalState = 'committed' | 'aborted' | 'compensated' | 'untouched';

export interface TxRun {
  spans: TxSpan[];
  marks: TxMark[];
  arrows: TxArrow[];
  final: Record<Service, FinalState>;
  outcome: 'order placed' | 'order cancelled';
  totalMs: number;
  /** Sum over services of time spent holding row locks other orders must wait for. */
  lockMs: number;
  /** Time during which another reader could see a half-finished order (e.g. a charge with no order). */
  inconsistentMs: number;
  /** Participants stuck in the prepared state, unable to decide alone. */
  blockedMs: number;
  messages: number;
}

export function runTx(cfg: TxConfig): TxRun {
  return cfg.mode === '2pc' ? twoPhase(cfg) : saga(cfg);
}

function twoPhase(cfg: TxConfig): TxRun {
  const spans: TxSpan[] = [];
  const marks: TxMark[] = [];
  const arrows: TxArrow[] = [];
  const final = {} as Record<Service, FinalState>;
  let messages = 0;
  const voteAt: Partial<Record<Service, number>> = {};
  const votes: Partial<Record<Service, boolean>> = {};

  for (const s of SERVICES) {
    arrows.push({ from: 'Coordinator', to: s, t0: 0, t1: NET, label: 'PREPARE', tone: 'info' });
    messages++;
    if (cfg.failure === 'shipping-timeout' && s === 'Shipping') {
      marks.push({ lane: s, t: NET, label: 'no answer', tone: 'bad' });
      continue;
    }
    const yes = !(cfg.failure === 'inventory-rejects' && s === 'Inventory');
    votes[s] = yes;
    voteAt[s] = NET + WORK;
    arrows.push({ from: s, to: 'Coordinator', t0: NET + WORK, t1: 2 * NET + WORK, label: yes ? 'YES' : 'NO', tone: yes ? 'good' : 'bad' });
    messages++;
  }
  const allIn = 2 * NET + WORK;
  const allYes = SERVICES.every((s) => votes[s] === true);
  let decideAt = allYes ? allIn : cfg.failure === 'shipping-timeout' ? TIMEOUT : allIn;
  let commit = allYes;
  let blockedFrom = 0;
  if (cfg.failure === 'shipping-timeout') marks.push({ lane: 'Coordinator', t: TIMEOUT, label: 'shipping timed out → ABORT', tone: 'warn' });
  if (cfg.failure === 'coordinator-crash') {
    // Crashes after collecting YES votes but before logging the decision. On restart, presumed abort.
    blockedFrom = allIn;
    spans.push({ lane: 'Coordinator', from: allIn, to: allIn + cfg.recoveryMs, label: 'crashed', tone: 'bad' });
    decideAt = allIn + cfg.recoveryMs;
    commit = false;
    marks.push({ lane: 'Coordinator', t: decideAt, label: 'restart: no decision logged → ABORT', tone: 'warn' });
  } else {
    marks.push({ lane: 'Coordinator', t: decideAt, label: commit ? 'all YES → COMMIT' : 'ABORT', tone: commit ? 'good' : 'warn' });
  }
  let lockMs = 0;
  let blockedMs = 0;
  for (const s of SERVICES) {
    if (votes[s] === undefined) {
      final[s] = 'aborted';
      continue;
    }
    if (votes[s] === false) {
      // A NO voter releases its locks right away; it knows the outcome.
      spans.push({ lane: s, from: NET, to: voteAt[s]!, label: 'locked', tone: 'muted' });
      lockMs += voteAt[s]! - NET;
      final[s] = 'aborted';
      continue;
    }
    arrows.push({ from: 'Coordinator', to: s, t0: decideAt, t1: decideAt + NET, label: commit ? 'COMMIT' : 'ABORT', tone: commit ? 'good' : 'warn' });
    messages++;
    const release = decideAt + NET;
    spans.push({ lane: s, from: NET, to: release, label: cfg.failure === 'coordinator-crash' ? 'prepared: locked, in doubt' : 'locked', tone: cfg.failure === 'coordinator-crash' ? 'bad' : 'muted' });
    lockMs += release - NET;
    if (cfg.failure === 'coordinator-crash') blockedMs += release - blockedFrom;
    final[s] = commit ? 'committed' : 'aborted';
  }
  const totalMs = decideAt + 2 * NET;
  return { spans, marks, arrows, final, outcome: commit ? 'order placed' : 'order cancelled', totalMs, lockMs, inconsistentMs: 0, blockedMs, messages };
}

function saga(cfg: TxConfig): TxRun {
  const spans: TxSpan[] = [];
  const marks: TxMark[] = [];
  const arrows: TxArrow[] = [];
  const final: Record<Service, FinalState> = { Payment: 'untouched', Inventory: 'untouched', Shipping: 'untouched' };
  const steps: Record<Service, [string, string]> = {
    Payment: ['charge card', 'refund'],
    Inventory: ['reserve item', 'release item'],
    Shipping: ['create shipment', 'cancel shipment'],
  };
  let t = 0;
  let messages = 0;
  let lockMs = 0;
  let firstCommit: number | null = null;
  const done: Service[] = [];
  let failed = false;

  const call = (s: Service, label: string, ok: boolean, tone: Tone = 'info') => {
    arrows.push({ from: 'Coordinator', to: s, t0: t, t1: t + NET, label, tone });
    messages += 2;
    spans.push({ lane: s, from: t + NET, to: t + NET + WORK, label: 'local tx', tone: 'muted' });
    lockMs += WORK;
    arrows.push({ from: s, to: 'Coordinator', t0: t + NET + WORK, t1: t + 2 * NET + WORK, label: ok ? 'ok' : 'failed', tone: ok ? 'good' : 'bad' });
    t += 2 * NET + WORK;
  };

  for (const s of SERVICES) {
    if (cfg.failure === 'coordinator-crash' && s === 'Inventory') {
      // The orchestrator persists each step in a saga log, so it resumes where it stopped.
      spans.push({ lane: 'Coordinator', from: t, to: t + cfg.recoveryMs, label: 'crashed (saga log on disk)', tone: 'bad' });
      t += cfg.recoveryMs;
      marks.push({ lane: 'Coordinator', t, label: 'restart: resume from saga log', tone: 'good' });
    }
    if (cfg.failure === 'shipping-timeout' && s === 'Shipping') {
      for (let i = 0; i <= SAGA_RETRIES; i++) {
        arrows.push({ from: 'Coordinator', to: s, t0: t, t1: t + NET, label: i ? `retry ${i}` : steps[s][0], tone: 'warn' });
        messages++;
        marks.push({ lane: 'Coordinator', t: t + TIMEOUT, label: 'timeout', tone: 'warn' });
        t += TIMEOUT;
      }
      failed = true;
      break;
    }
    const ok = !(cfg.failure === 'inventory-rejects' && s === 'Inventory');
    call(s, steps[s][0], ok);
    if (!ok) {
      final[s] = 'aborted';
      failed = true;
      break;
    }
    done.push(s);
    final[s] = 'committed';
    firstCommit ??= t;
    marks.push({ lane: s, t: t - NET, label: steps[s][0] === 'charge card' ? 'charged' : 'committed', tone: 'good' });
  }
  if (failed) {
    marks.push({ lane: 'Coordinator', t, label: 'compensate in reverse order', tone: 'warn' });
    for (const s of [...done].reverse()) {
      call(s, steps[s][1], true, 'warn');
      final[s] = 'compensated';
      marks.push({ lane: s, t: t - NET, label: steps[s][1] === 'refund' ? 'refunded' : 'compensated', tone: 'warn' });
    }
    if (final.Shipping === 'untouched' && cfg.failure === 'shipping-timeout') final.Shipping = 'aborted';
  }
  // From the first local commit until the saga finishes, other readers can see a partial order.
  const inconsistentMs = firstCommit === null ? 0 : t - (firstCommit - NET);
  return { spans, marks, arrows, final, outcome: failed ? 'order cancelled' : 'order placed', totalMs: t, lockMs, inconsistentMs, blockedMs: 0, messages };
}
