/**
 * Conflict-free replicated data types next to their naive equivalents. Three
 * replicas apply operations locally (no coordination) and merge when they sync.
 * Each replica keeps both a naive state and a CRDT state for the same operations.
 */

export type CrdtKind = 'counter' | 'set';
export const REPLICAS = ['A', 'B', 'C'] as const;
export type ReplicaId = (typeof REPLICAS)[number];

/** Naive replicated value: last writer wins by the replica's wall clock (which can be skewed). */
interface Lww<T> {
  value: T;
  ts: number;
  by: ReplicaId;
}

export interface CounterReplica {
  naive: Lww<number>;
  /** PN-counter: per-replica increments and decrements. */
  p: Record<ReplicaId, number>;
  n: Record<ReplicaId, number>;
}

export interface SetReplica {
  /** Naive: a LWW timestamp per element for add and for remove. */
  naive: Record<string, { add: number; remove: number }>;
  /** OR-Set: unique tag per add; a remove tombstones only the tags it has seen. */
  adds: Record<string, string[]>;
  removed: string[];
}

export interface CrdtState {
  t: number;
  /** Wall-clock skew per replica, ms. */
  skew: Record<ReplicaId, number>;
  counter: Record<ReplicaId, CounterReplica>;
  set: Record<ReplicaId, SetReplica>;
  /** Total increments minus decrements actually applied anywhere: the right answer. */
  trueCount: number;
  tagSeq: number;
  log: { t: number; text: string }[];
  facts: { lostIncrements: boolean; counterConverged: boolean; addWins: boolean; naiveRemoveWon: boolean };
  /** Concurrent add/remove pairs observed (item → replica that added, replica that removed). */
  concurrentAddRemove: string[];
}

const zero = (): Record<ReplicaId, number> => ({ A: 0, B: 0, C: 0 });

export function createCrdt(): CrdtState {
  const counterOf = (r: ReplicaId): CounterReplica => ({ naive: { value: 0, ts: 0, by: r }, p: zero(), n: zero() });
  const setOf = (): SetReplica => ({ naive: {}, adds: {}, removed: [] });
  const counter = { A: counterOf('A'), B: counterOf('B'), C: counterOf('C') };
  const set = { A: setOf(), B: setOf(), C: setOf() };
  return {
    t: 1000,
    skew: { A: 0, B: -500, C: 0 },
    counter,
    set,
    trueCount: 0,
    tagSeq: 0,
    log: [],
    facts: { lostIncrements: false, counterConverged: false, addWins: false, naiveRemoveWon: false },
    concurrentAddRemove: [],
  };
}

const clock = (s: CrdtState, r: ReplicaId) => s.t + s.skew[r];
const say = (s: CrdtState, text: string) => s.log.push({ t: s.t, text });

export const counterValue = (c: CounterReplica) => REPLICAS.reduce((a, r) => a + c.p[r] - c.n[r], 0);
export const setValue = (x: SetReplica) => Object.keys(x.adds).filter((k) => x.adds[k].some((tag) => !x.removed.includes(tag))).sort();
export const naiveSetValue = (x: SetReplica) => Object.keys(x.naive).filter((k) => x.naive[k].add > x.naive[k].remove).sort();

export function increment(s: CrdtState, r: ReplicaId, by = 1) {
  s.t += 100;
  const c = s.counter[r];
  // Naive: read-modify-write of a single number, stamped with the local clock.
  c.naive = { value: c.naive.value + by, ts: clock(s, r), by: r };
  if (by >= 0) c.p[r] += by;
  else c.n[r] += -by;
  s.trueCount += by;
  say(s, `${r}: ${by >= 0 ? '+' : ''}${by}`);
}

export function addItem(s: CrdtState, r: ReplicaId, item: string) {
  s.t += 100;
  const x = s.set[r];
  const e = (x.naive[item] ??= { add: 0, remove: 0 });
  e.add = clock(s, r);
  const tag = `${r}${++s.tagSeq}`;
  (x.adds[item] ??= []).push(tag);
  say(s, `${r}: add "${item}"`);
}

export function removeItem(s: CrdtState, r: ReplicaId, item: string) {
  s.t += 100;
  const x = s.set[r];
  const e = (x.naive[item] ??= { add: 0, remove: 0 });
  e.remove = clock(s, r);
  // OR-Set: only the add-tags this replica has seen are removed.
  for (const tag of x.adds[item] ?? []) if (!x.removed.includes(tag)) x.removed.push(tag);
  say(s, `${r}: remove "${item}"`);
}

/** Two-way sync between replicas a and b (state-based merge). */
export function sync(s: CrdtState, a: ReplicaId, b: ReplicaId) {
  s.t += 100;
  // Counter.
  const ca = s.counter[a];
  const cb = s.counter[b];
  const naive = ca.naive.ts >= cb.naive.ts ? ca.naive : cb.naive;
  ca.naive = { ...naive };
  cb.naive = { ...naive };
  for (const r of REPLICAS) {
    const p = Math.max(ca.p[r], cb.p[r]);
    const n = Math.max(ca.n[r], cb.n[r]);
    ca.p[r] = cb.p[r] = p;
    ca.n[r] = cb.n[r] = n;
  }
  // Set.
  const sa = s.set[a];
  const sb = s.set[b];
  const items = new Set([...Object.keys(sa.naive), ...Object.keys(sb.naive), ...Object.keys(sa.adds), ...Object.keys(sb.adds)]);
  for (const item of items) {
    const ea = sa.naive[item] ?? { add: 0, remove: 0 };
    const eb = sb.naive[item] ?? { add: 0, remove: 0 };
    const merged = { add: Math.max(ea.add, eb.add), remove: Math.max(ea.remove, eb.remove) };
    sa.naive[item] = { ...merged };
    sb.naive[item] = { ...merged };
    // A concurrent add (tag unseen by the remover) and remove, now meeting: the add survives.
    const unseenA = (sa.adds[item] ?? []).filter((tag) => !(sb.adds[item] ?? []).includes(tag) && !sb.removed.includes(tag));
    const unseenB = (sb.adds[item] ?? []).filter((tag) => !(sa.adds[item] ?? []).includes(tag) && !sa.removed.includes(tag));
    const removedSomewhere = sa.removed.some((tag) => (sa.adds[item] ?? []).includes(tag)) || sb.removed.some((tag) => (sb.adds[item] ?? []).includes(tag));
    if ((unseenA.length || unseenB.length) && removedSomewhere) s.concurrentAddRemove.push(item);
    const adds = Array.from(new Set([...(sa.adds[item] ?? []), ...(sb.adds[item] ?? [])]));
    sa.adds[item] = [...adds];
    sb.adds[item] = [...adds];
  }
  const removed = Array.from(new Set([...sa.removed, ...sb.removed]));
  sa.removed = [...removed];
  sb.removed = [...removed];
  say(s, `sync ${a} ↔ ${b}`);
  updateFacts(s);
}

function updateFacts(s: CrdtState) {
  const naive = REPLICAS.map((r) => s.counter[r].naive.value);
  const crdt = REPLICAS.map((r) => counterValue(s.counter[r]));
  const naiveAgree = naive.every((v) => v === naive[0]);
  const crdtAgree = crdt.every((v) => v === crdt[0]);
  if (naiveAgree && naive[0] !== s.trueCount) s.facts.lostIncrements = true;
  if (crdtAgree && crdt[0] === s.trueCount && s.trueCount !== 0 && s.facts.lostIncrements) s.facts.counterConverged = true;
  for (const item of s.concurrentAddRemove) {
    const allHave = REPLICAS.every((r) => setValue(s.set[r]).includes(item));
    if (allHave) s.facts.addWins = true;
    if (REPLICAS.every((r) => !naiveSetValue(s.set[r]).includes(item))) s.facts.naiveRemoveWon = true;
  }
}

export const syncAll = (s: CrdtState) => {
  sync(s, 'A', 'B');
  sync(s, 'B', 'C');
  sync(s, 'A', 'B');
};
