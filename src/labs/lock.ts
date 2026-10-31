/**
 * A lease-based distributed lock and the classic way it breaks: client A holds
 * the lock, stalls (GC pause, VM migration, slow disk), its lease expires, B takes
 * the lock, and A wakes up and writes anyway. Fencing tokens let storage reject A.
 */

export interface LockConfig {
  leaseMs: number;
  /** How long client A is frozen. */
  pauseMs: number;
  /** A asks the lock service whether it still holds the lease before writing. */
  checkBeforeWrite: boolean;
  /** The pause happens after the lease check (the check passed, then A froze). */
  pauseAfterCheck: boolean;
  /** Storage rejects writes whose token is lower than one it has already seen. */
  fencing: boolean;
}

export const DEFAULT_LOCK: LockConfig = { leaseMs: 1000, pauseMs: 1500, checkBeforeWrite: false, pauseAfterCheck: true, fencing: false };

export type Lane = 'Client A' | 'Lock service' | 'Client B' | 'Storage';
export const LOCK_LANES: Lane[] = ['Client A', 'Lock service', 'Client B', 'Storage'];

export interface Span {
  lane: Lane;
  from: number;
  to: number;
  label: string;
  tone: 'info' | 'good' | 'warn' | 'bad' | 'muted';
}

export interface Mark {
  lane: Lane;
  t: number;
  label: string;
  tone: Span['tone'];
}

export interface Arrow {
  from: Lane;
  to: Lane;
  t0: number;
  t1: number;
  label: string;
  tone: Span['tone'];
}

export type LockOutcome = 'safe' | 'aborted' | 'fenced' | 'corrupted';

export interface LockRun {
  spans: Span[];
  marks: Mark[];
  arrows: Arrow[];
  outcome: LockOutcome;
  finalValue: string;
  explanation: string;
  endMs: number;
}

const WORK_MS = 200;
const NET_MS = 20;
const B_FIRST_TRY = 300;
const B_RETRY = 200;
const B_WORK = 100;

export function runLock(cfg: LockConfig): LockRun {
  const spans: Span[] = [];
  const marks: Mark[] = [];
  const arrows: Arrow[] = [];
  const tokenA = 33;
  const tokenB = 34;
  const leaseEndA = cfg.leaseMs;

  marks.push({ lane: 'Lock service', t: 0, label: `grant A (token ${tokenA})`, tone: 'good' });
  spans.push({ lane: 'Client A', from: 0, to: WORK_MS, label: 'work', tone: 'info' });

  // Client A's timeline up to its write (or abort).
  let t = WORK_MS;
  let aWrite: number | null = null;
  let aborted = false;
  const check = (at: number) => {
    const ok = at < leaseEndA;
    arrows.push({ from: 'Client A', to: 'Lock service', t0: at, t1: at + NET_MS / 2, label: ok ? 'still mine? yes' : 'still mine? no', tone: ok ? 'good' : 'warn' });
    return ok;
  };
  const pause = (at: number) => {
    spans.push({ lane: 'Client A', from: at, to: at + cfg.pauseMs, label: `frozen ${cfg.pauseMs} ms (GC pause)`, tone: 'warn' });
    return at + cfg.pauseMs;
  };
  if (cfg.checkBeforeWrite && cfg.pauseAfterCheck) {
    const ok = check(t);
    t += NET_MS;
    if (!ok) aborted = true;
    else {
      t = pause(t);
      aWrite = t;
    }
  } else if (cfg.checkBeforeWrite) {
    t = pause(t);
    if (!check(t)) aborted = true;
    else aWrite = t + NET_MS;
  } else {
    t = pause(t);
    aWrite = t;
  }

  // When does the lock become free? Lease expiry, or A's release after its write is acknowledged.
  const aAck = aWrite !== null ? aWrite + 2 * NET_MS : null;
  const aReleased = aAck !== null && aAck <= leaseEndA ? aAck : aborted ? t : Infinity;
  const free = Math.min(leaseEndA, aReleased);
  spans.push({ lane: 'Lock service', from: 0, to: free, label: `held by A (lease ${cfg.leaseMs} ms)`, tone: 'info' });
  if (leaseEndA <= aReleased) marks.push({ lane: 'Lock service', t: leaseEndA, label: 'A\'s lease expired', tone: 'warn' });

  let bAcquire = B_FIRST_TRY;
  while (bAcquire < free) {
    arrows.push({ from: 'Client B', to: 'Lock service', t0: bAcquire, t1: bAcquire + NET_MS / 2, label: 'acquire? busy', tone: 'muted' });
    bAcquire += B_RETRY;
  }
  arrows.push({ from: 'Client B', to: 'Lock service', t0: bAcquire, t1: bAcquire + NET_MS / 2, label: `granted (token ${tokenB})`, tone: 'good' });
  spans.push({ lane: 'Lock service', from: bAcquire, to: bAcquire + cfg.leaseMs, label: 'held by B', tone: 'info' });
  spans.push({ lane: 'Client B', from: bAcquire, to: bAcquire + B_WORK, label: 'work', tone: 'info' });
  const bWrite = bAcquire + B_WORK;

  // Storage applies writes in arrival order.
  const writes = [
    ...(aWrite !== null ? [{ who: 'A', token: tokenA, sent: aWrite, at: aWrite + NET_MS, lane: 'Client A' as Lane, stale: aWrite + NET_MS >= leaseEndA }] : []),
    { who: 'B', token: tokenB, sent: bWrite, at: bWrite + NET_MS, lane: 'Client B' as Lane, stale: false },
  ].sort((a, b) => a.at - b.at);
  let maxToken = 0;
  let value = 'v0';
  let staleAccepted = false;
  let fenced = false;
  for (const w of writes) {
    const reject = cfg.fencing && w.token < maxToken;
    arrows.push({ from: w.lane, to: 'Storage', t0: w.sent, t1: w.at, label: `write ${w.who} (token ${w.token})`, tone: reject ? 'muted' : w.stale ? 'bad' : 'good' });
    if (reject) {
      fenced = true;
      marks.push({ lane: 'Storage', t: w.at, label: `rejected: ${w.token} < ${maxToken}`, tone: 'good' });
      continue;
    }
    maxToken = Math.max(maxToken, w.token);
    value = `${w.who}'s update`;
    if (w.stale) staleAccepted = true;
    marks.push({ lane: 'Storage', t: w.at, label: `= ${value}${w.stale ? ' (stale holder!)' : ''}`, tone: w.stale ? 'bad' : 'good' });
  }
  if (aborted) marks.push({ lane: 'Client A', t, label: 'lost the lease: abort', tone: 'good' });

  const outcome: LockOutcome = staleAccepted ? 'corrupted' : fenced ? 'fenced' : aborted ? 'aborted' : 'safe';
  const explanation = {
    corrupted:
      writes[writes.length - 1].who === 'A'
        ? 'A wrote after its lease had expired and B had already written. B\'s update is silently lost, and both clients believe they did the right thing.'
        : 'A wrote while B held the lock. Two clients were inside the critical section at the same time.',
    fenced: `Storage had already seen token ${tokenB} from B, so it rejected A's write with token ${tokenA}. The lock service could not stop A, but the resource could.`,
    aborted: 'A checked the lease after its pause, saw it had lost the lock, and backed off. This only works because the pause happened before the check.',
    safe: 'A finished well inside its lease. Nothing went wrong this time; try a longer pause.',
  }[outcome];
  const endMs = Math.max(bWrite + 3 * NET_MS, ...(aWrite !== null ? [aWrite + 3 * NET_MS] : []), t + NET_MS, leaseEndA) + 100;
  return { spans, marks, arrows, outcome, finalValue: value, explanation, endMs };
}
