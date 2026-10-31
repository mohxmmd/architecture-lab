/**
 * Ordering events across machines. Three processes write the same key; their
 * wall clocks are skewed. Compares last-write-wins by wall clock, by Lamport
 * timestamp, and conflict detection with vector clocks.
 */

export interface ClockConfig {
  /** Wall-clock offset of each process in ms (P1, P2, P3). */
  skew: [number, number, number];
  /** P3 also writes, without having seen the other writes. */
  concurrent: boolean;
}

export const DEFAULT_CLOCKS: ClockConfig = { skew: [0, 0, 0], concurrent: false };

export type EventKind = 'write' | 'send' | 'recv';

export interface ClockEvent {
  id: string;
  p: number;
  /** True time, which no process can observe. */
  real: number;
  kind: EventKind;
  value?: number;
  msg?: string;
  wall: number;
  lamport: number;
  vector: number[];
}

export interface Message {
  id: string;
  send: string;
  recv: string;
}

const SCRIPT: { id: string; p: number; real: number; kind: EventKind; value?: number; msg?: string; concurrentOnly?: boolean }[] = [
  { id: 'a', p: 0, real: 100, kind: 'write', value: 1 },
  { id: 'b', p: 0, real: 110, kind: 'send', msg: 'm1' },
  { id: 'c', p: 1, real: 135, kind: 'recv', msg: 'm1' },
  { id: 'd', p: 1, real: 150, kind: 'write', value: 2 },
  { id: 'e', p: 2, real: 160, kind: 'write', value: 3, concurrentOnly: true },
];

export const MESSAGES: Message[] = [{ id: 'm1', send: 'b', recv: 'c' }];

export function runClocks(cfg: ClockConfig): ClockEvent[] {
  const lamport = [0, 0, 0];
  const vector = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const sent: Record<string, { lamport: number; vector: number[] }> = {};
  const out: ClockEvent[] = [];
  for (const s of SCRIPT) {
    if (s.concurrentOnly && !cfg.concurrent) continue;
    const v = vector[s.p];
    if (s.kind === 'recv') {
      const m = sent[s.msg!];
      lamport[s.p] = Math.max(lamport[s.p], m.lamport) + 1;
      for (let i = 0; i < 3; i++) v[i] = Math.max(v[i], m.vector[i]);
    } else {
      lamport[s.p] += 1;
    }
    v[s.p] += 1;
    const ev: ClockEvent = { id: s.id, p: s.p, real: s.real, kind: s.kind, value: s.value, msg: s.msg, wall: s.real + cfg.skew[s.p], lamport: lamport[s.p], vector: [...v] };
    if (s.kind === 'send') sent[s.msg!] = { lamport: ev.lamport, vector: ev.vector };
    out.push(ev);
  }
  return out;
}

/** a happened before b, by vector clock. */
export const happenedBefore = (a: number[], b: number[]) => a.every((x, i) => x <= b[i]) && a.some((x, i) => x < b[i]);

export type Strategy = 'wall' | 'lamport' | 'vector';

export interface Resolution {
  strategy: Strategy;
  label: string;
  /** Values kept. More than one means a conflict the application must resolve. */
  kept: number[];
  /** Writes thrown away even though nothing came after them causally. */
  lost: number[];
  /** A write was discarded in favor of one that happened before it. */
  causalViolation: boolean;
}

export function resolve(events: ClockEvent[]): Resolution[] {
  const writes = events.filter((e) => e.kind === 'write');
  // A write is legitimately superseded only by a write that causally follows it.
  const superseded = (w: ClockEvent) => writes.some((o) => o !== w && happenedBefore(w.vector, o.vector));
  const make = (strategy: Strategy, label: string, kept: ClockEvent[]): Resolution => {
    const lost = writes.filter((w) => !kept.includes(w) && !superseded(w)).map((w) => w.value!);
    const causalViolation = kept.some((k) => writes.some((o) => o !== k && happenedBefore(k.vector, o.vector)));
    return { strategy, label, kept: kept.map((k) => k.value!), lost, causalViolation };
  };
  const byWall = [...writes].sort((a, b) => b.wall - a.wall || b.p - a.p)[0];
  const byLamport = [...writes].sort((a, b) => b.lamport - a.lamport || b.p - a.p)[0];
  const siblings = writes.filter((w) => !superseded(w));
  return [
    make('wall', 'Last write wins (wall clock)', [byWall]),
    make('lamport', 'Last write wins (Lamport)', [byLamport]),
    make('vector', 'Vector clocks (keep siblings)', siblings),
  ];
}

/** The receive appears to happen before the send if you trust wall clocks. */
export function receiveBeforeSend(events: ClockEvent[]): boolean {
  return MESSAGES.some((m) => {
    const s = events.find((e) => e.id === m.send);
    const r = events.find((e) => e.id === m.recv);
    return !!s && !!r && r.wall < s.wall;
  });
}
