import { Rng } from '../engine/rng';

/**
 * Leaderless (Dynamo-style) quorum replication. A write is acknowledged once W
 * replicas store it; the other live replicas get it after a replication lag.
 * A read asks R replicas and returns the highest version it sees.
 */

export interface QuorumConfig {
  n: number;
  r: number;
  w: number;
  lagMs: number;
  readRepair: boolean;
}

export const DEFAULT_QUORUM: QuorumConfig = { n: 3, r: 1, w: 1, lagMs: 3000, readRepair: false };

export interface Versioned {
  version: number;
  value: string;
}

export interface Replica extends Versioned {
  id: number;
  up: boolean;
  pending: (Versioned & { applyAt: number; sentAt: number })[];
}

export interface QuorumEvent {
  t: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

export interface QuorumFacts {
  staleReads: number;
  freshReadsDuringLag: number;
  rejectedWrites: number;
  rejectedReads: number;
  repaired: number;
}

export interface QuorumState {
  t: number;
  config: QuorumConfig;
  replicas: Replica[];
  /** The last acknowledged write: what a "correct" read should return. */
  latest: Versioned;
  events: QuorumEvent[];
  facts: QuorumFacts;
  rng: Rng;
  /** Replicas touched by the last operation, for highlighting. */
  lastOp: { kind: 'read' | 'write'; ids: number[]; ok: boolean; stale?: boolean } | null;
}

const WORDS = ['apple', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'iris', 'juniper', 'kelp', 'lumen'];

export function createQuorum(config: QuorumConfig = DEFAULT_QUORUM, seed = 11): QuorumState {
  return {
    t: 0,
    config,
    replicas: Array.from({ length: config.n }, (_, id) => ({ id, up: true, version: 0, value: '∅', pending: [] })),
    latest: { version: 0, value: '∅' },
    events: [],
    facts: { staleReads: 0, freshReadsDuringLag: 0, rejectedWrites: 0, rejectedReads: 0, repaired: 0 },
    rng: new Rng(seed),
    lastOp: null,
  };
}

/** Changes N/R/W/lag. Changing N rebuilds the replica set; the rest keeps the data. */
export function configureQuorum(s: QuorumState, config: QuorumConfig): QuorumState {
  if (config.n !== s.config.n) return { ...createQuorum(config), facts: s.facts };
  s.config = config;
  return s;
}

const name = (id: number) => `R${id + 1}`;

function log(s: QuorumState, text: string, tone: QuorumEvent['tone'] = 'info') {
  s.events.push({ t: s.t, text, tone });
  if (s.events.length > 200) s.events.splice(0, s.events.length - 200);
}

function sample<T>(rng: Rng, items: T[], k: number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < k && pool.length) out.push(pool.splice(Math.floor(rng.next() * pool.length), 1)[0]);
  return out;
}

function apply(r: Replica, v: Versioned) {
  if (v.version > r.version) {
    r.version = v.version;
    r.value = v.value;
  }
}

export function advanceQuorum(s: QuorumState, ms: number) {
  s.t += ms;
  for (const r of s.replicas) {
    if (!r.up) continue;
    const due = r.pending.filter((p) => p.applyAt <= s.t);
    if (!due.length) continue;
    r.pending = r.pending.filter((p) => p.applyAt > s.t);
    for (const p of due) apply(r, p);
  }
}

export function writeQuorum(s: QuorumState, value?: string): boolean {
  const { w, lagMs } = s.config;
  const up = s.replicas.filter((r) => r.up);
  const v: Versioned = { version: s.latest.version + 1, value: value ?? WORDS[s.latest.version % WORDS.length] };
  if (up.length < w) {
    s.facts.rejectedWrites++;
    s.lastOp = { kind: 'write', ids: [], ok: false };
    log(s, `Write "${v.value}" rejected: only ${up.length} replica${up.length === 1 ? '' : 's'} up, W=${w} needed`, 'bad');
    return false;
  }
  const acks = sample(s.rng, up, w);
  for (const r of acks) apply(r, v);
  for (const r of up) {
    if (acks.includes(r)) continue;
    r.pending.push({ ...v, sentAt: s.t, applyAt: s.t + lagMs * (0.6 + 0.8 * s.rng.next()) });
  }
  s.latest = v;
  s.lastOp = { kind: 'write', ids: acks.map((r) => r.id), ok: true };
  const missed = s.replicas.filter((r) => !r.up).map((r) => name(r.id));
  log(s, `Write "${v.value}" v${v.version} acked by ${acks.map((r) => name(r.id)).join(', ')}${missed.length ? `; ${missed.join(', ')} down and will miss it` : ''}`);
  return true;
}

export interface ReadResult {
  ok: boolean;
  value?: Versioned;
  stale?: boolean;
  contacted: number[];
}

export function readQuorum(s: QuorumState): ReadResult {
  const { r, readRepair } = s.config;
  const up = s.replicas.filter((x) => x.up);
  if (up.length < r) {
    s.facts.rejectedReads++;
    s.lastOp = { kind: 'read', ids: [], ok: false };
    log(s, `Read rejected: only ${up.length} replica${up.length === 1 ? '' : 's'} up, R=${r} needed`, 'bad');
    return { ok: false, contacted: [] };
  }
  const asked = sample(s.rng, up, r);
  const best = asked.reduce((a, b) => (b.version > a.version ? b : a));
  const result: Versioned = { version: best.version, value: best.value };
  const stale = result.version < s.latest.version;
  const lagging = s.replicas.some((x) => x.version < s.latest.version);
  if (stale) s.facts.staleReads++;
  else if (lagging && s.latest.version > 0 && r + s.config.w > s.config.n) s.facts.freshReadsDuringLag++;
  let repairedHere = 0;
  if (readRepair) {
    for (const x of asked) {
      if (x.version < result.version) {
        apply(x, result);
        repairedHere++;
      }
    }
    s.facts.repaired += repairedHere;
  }
  s.lastOp = { kind: 'read', ids: asked.map((x) => x.id), ok: true, stale };
  const from = asked.map((x) => `${name(x.id)}=v${x.version}`).join(', ');
  log(
    s,
    stale
      ? `STALE read: got "${result.value}" v${result.version} from {${from}}, but v${s.latest.version} "${s.latest.value}" was already acknowledged`
      : `Read "${result.value}" v${result.version} from {${from}}${repairedHere ? `; read repair fixed ${repairedHere} replica${repairedHere === 1 ? '' : 's'}` : ''}`,
    stale ? 'bad' : 'good',
  );
  return { ok: true, value: result, stale, contacted: asked.map((x) => x.id) };
}

export function setReplicaUp(s: QuorumState, id: number, up: boolean) {
  const r = s.replicas[id];
  if (r.up === up) return;
  r.up = up;
  if (!up) {
    // In-flight replication to a dead node is lost; it will be stale when it comes back.
    r.pending = [];
    log(s, `${name(id)} went down`, 'bad');
  } else {
    log(s, `${name(id)} is back at v${r.version}${r.version < s.latest.version ? ' (stale: it missed writes while down)' : ''}`, r.version < s.latest.version ? 'warn' : 'info');
  }
}

/** Background anti-entropy (Merkle-tree sync in Cassandra/Dynamo): every live replica catches up. */
export function antiEntropy(s: QuorumState) {
  const up = s.replicas.filter((r) => r.up);
  const best = up.reduce<Versioned>((a, b) => (b.version > a.version ? b : a), { version: 0, value: '∅' });
  let fixed = 0;
  for (const r of up) {
    if (r.version < best.version) fixed++;
    apply(r, best);
    r.pending = [];
  }
  log(s, `Anti-entropy sync brought ${fixed} replica${fixed === 1 ? '' : 's'} up to v${best.version}`, 'good');
}

export interface QuorumCell {
  r: number;
  w: number;
  staleRate: number;
  readAvailable: boolean;
  writeAvailable: boolean;
  readP99Ms: number;
  writeP99Ms: number;
}

export interface MatrixOptions {
  n: number;
  failed: number;
  lagMs: number;
  /** Mean gap between a write and the next read. */
  gapMs: number;
  ops?: number;
  seed?: number;
}

/** Median and sigma of one replica's response time. */
const REPLICA_MEDIAN_MS = 4;
const REPLICA_SIGMA = 0.9;

/** p99 of waiting for the k-th fastest of `live` replicas. */
function kthP99(rng: Rng, live: number, k: number, samples = 4000): number {
  if (k > live) return Infinity;
  const out: number[] = [];
  for (let i = 0; i < samples; i++) {
    const xs = Array.from({ length: live }, () => rng.lognormal(REPLICA_MEDIAN_MS, REPLICA_SIGMA)).sort((a, b) => a - b);
    out.push(xs[k - 1]);
  }
  out.sort((a, b) => a - b);
  return out[Math.floor(out.length * 0.99)];
}

/** Every R/W combination for N replicas: stale-read rate, availability with `failed` replicas down, and quorum latency. */
export function quorumMatrix(o: MatrixOptions): QuorumCell[] {
  const ops = o.ops ?? 400;
  const live = o.n - o.failed;
  const cells: QuorumCell[] = [];
  const latency = new Rng(o.seed ?? 3);
  const readP99 = Array.from({ length: o.n + 1 }, (_, k) => (k === 0 ? 0 : kthP99(latency, live, k)));
  for (let w = 1; w <= o.n; w++) {
    for (let r = 1; r <= o.n; r++) {
      const s = createQuorum({ n: o.n, r, w, lagMs: o.lagMs, readRepair: false }, o.seed ?? 3);
      for (let i = 0; i < o.failed; i++) s.replicas[i].up = false;
      let reads = 0;
      let stale = 0;
      if (live >= w && live >= r) {
        for (let i = 0; i < ops; i++) {
          writeQuorum(s);
          advanceQuorum(s, -o.gapMs * Math.log(Math.max(1e-9, s.rng.next())));
          const res = readQuorum(s);
          reads++;
          if (res.stale) stale++;
          advanceQuorum(s, o.lagMs * 2);
        }
      }
      cells.push({
        r,
        w,
        staleRate: reads ? stale / reads : 0,
        readAvailable: live >= r,
        writeAvailable: live >= w,
        readP99Ms: readP99[r] ?? Infinity,
        writeP99Ms: readP99[w] ?? Infinity,
      });
    }
  }
  return cells;
}
