import { Rng } from '../engine/rng';

/**
 * Session consistency guarantees on top of asynchronous replication.
 * Posts and replies live on different shards; each shard has a primary in a
 * remote region and three local read replicas with different replication lag.
 */

export type Level = 'eventual' | 'ryw' | 'monotonic' | 'causal' | 'strong';

export const LEVELS: { id: Level; label: string; rule: string }[] = [
  { id: 'eventual', label: 'Eventual', rule: 'Read any replica. Fast, but anything goes until replication catches up.' },
  { id: 'ryw', label: 'Read-your-writes', rule: 'If the replica is older than your own last write to that key, read the primary.' },
  { id: 'monotonic', label: 'Monotonic reads', rule: 'If the replica is older than what this session already saw, read the primary.' },
  { id: 'causal', label: 'Causal', rule: 'Track your writes, what you saw, and what those items depended on. Read the primary if a replica is behind any of them.' },
  { id: 'strong', label: 'Strong (primary only)', rule: 'Every read goes to the primary. Always fresh, always slow, and the primary takes all the load.' },
];

export type Key = 'post' | 'reply';
export type Session = 'Alice' | 'Bob' | 'Carol';
type Shard = 'posts' | 'replies';
const SHARD_OF: Record<Key, Shard> = { post: 'posts', reply: 'replies' };

/** Replication lag of each replica, as a multiple of the base lag. Posts replicate slower than replies. */
export const LAG_FACTOR: Record<Shard, number[]> = { posts: [0.1, 1, 3], replies: [0.1, 0.2, 0.5] };

export const REPLICA_READ_MS = 3;
export const PRIMARY_READ_MS = 80;

export interface Op {
  t: number;
  session: Session;
  kind: 'read' | 'write';
  key: Key;
  value?: string;
  /** Replica index the load balancer would send this read to. */
  replica?: number;
  note?: string;
}

export type Anomaly = 'read-your-writes' | 'monotonic' | 'causal' | 'stale';

export interface OpResult {
  op: Op;
  /** Version returned (0 = not found). For writes, the version created. */
  version: number;
  value: string | null;
  source: 'primary' | `replica ${number}` | 'write';
  redirected: boolean;
  latencyMs: number;
  anomaly: Anomaly | null;
  latestVersion: number;
}

interface Version {
  version: number;
  value: string;
  writtenAt: number;
  deps: Partial<Record<Key, number>>;
}

type Clock = Partial<Record<Key, number>>;
const merge = (a: Clock, b: Clock): Clock => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b) as [Key, number][]) out[k] = Math.max(out[k] ?? 0, v);
  return out;
};

export function run(ops: Op[], level: Level, baseLagMs: number): OpResult[] {
  const store: Record<Key, Version[]> = { post: [], reply: [] };
  const sessions: Record<string, { written: Clock; seen: Clock; deps: Clock }> = {};
  const results: OpResult[] = [];
  for (const op of [...ops].sort((a, b) => a.t - b.t)) {
    const s = (sessions[op.session] ??= { written: {}, seen: {}, deps: {} });
    const versions = store[op.key];
    const latest = versions[versions.length - 1];
    if (op.kind === 'write') {
      // A write causally depends on everything the session has read or written.
      const v: Version = { version: (latest?.version ?? 0) + 1, value: op.value ?? '', writtenAt: op.t, deps: merge(merge(s.seen, s.written), s.deps) };
      versions.push(v);
      s.written[op.key] = v.version;
      results.push({ op, version: v.version, value: v.value, source: 'write', redirected: false, latencyMs: PRIMARY_READ_MS, anomaly: null, latestVersion: v.version });
      continue;
    }
    const required =
      level === 'ryw' ? (s.written[op.key] ?? 0)
      : level === 'monotonic' ? (s.seen[op.key] ?? 0)
      : level === 'causal' ? Math.max(s.written[op.key] ?? 0, s.seen[op.key] ?? 0, s.deps[op.key] ?? 0)
      : 0;
    const replica = op.replica ?? 0;
    const lag = baseLagMs * LAG_FACTOR[SHARD_OF[op.key]][replica];
    const onReplica = [...versions].reverse().find((v) => v.writtenAt + lag <= op.t);
    let got: Version | undefined;
    let source: OpResult['source'];
    let redirected = false;
    if (level === 'strong') {
      got = latest;
      source = 'primary';
    } else if ((onReplica?.version ?? 0) < required) {
      got = latest;
      source = 'primary';
      redirected = true;
    } else {
      got = onReplica;
      source = `replica ${replica + 1}`;
    }
    const version = got?.version ?? 0;
    const anomaly: Anomaly | null =
      version < (s.written[op.key] ?? 0) ? 'read-your-writes'
      : version < (s.seen[op.key] ?? 0) ? 'monotonic'
      : version < (s.deps[op.key] ?? 0) ? 'causal'
      : version < (latest?.version ?? 0) ? 'stale'
      : null;
    if (got) {
      s.seen[op.key] = Math.max(s.seen[op.key] ?? 0, version);
      s.deps = merge(s.deps, got.deps);
    }
    results.push({
      op,
      version,
      value: got?.value ?? null,
      source,
      redirected,
      latencyMs: source === 'primary' ? PRIMARY_READ_MS + (redirected ? REPLICA_READ_MS : 0) : REPLICA_READ_MS,
      anomaly,
      latestVersion: latest?.version ?? 0,
    });
  }
  return results;
}

/**
 * The scripted story. Reads are load-balanced round-robin per session, so the
 * replica each read hits is fixed and the outcome is easy to follow.
 */
export function story(): Op[] {
  const rr: Record<Session, number> = { Alice: 1, Bob: 0, Carol: 1 };
  const read = (t: number, session: Session, key: Key, note: string): Op => ({ t, session, kind: 'read', key, replica: rr[session]++ % 3, note });
  return [
    { t: 0, session: 'Alice', kind: 'write', key: 'post', value: 'I got the job!', note: 'Alice posts' },
    read(150, 'Alice', 'post', 'Alice reloads her post'),
    read(300, 'Bob', 'post', 'Bob opens his feed'),
    { t: 500, session: 'Bob', kind: 'write', key: 'reply', value: 'Congrats!!', note: 'Bob replies to the post he saw' },
    read(700, 'Carol', 'reply', 'Carol gets a notification and opens the reply'),
    read(750, 'Carol', 'post', 'Carol taps through to the post it answers'),
    { t: 900, session: 'Alice', kind: 'write', key: 'post', value: 'I got the job! (starting Monday)', note: 'Alice edits her post' },
    read(1000, 'Bob', 'post', 'Bob scrolls'),
    read(1100, 'Bob', 'post', 'Bob pulls to refresh'),
    read(1200, 'Bob', 'post', 'Bob refreshes again'),
  ];
}

/** Many story-like episodes with random timing and random replica choice. */
export function randomWorkload(episodes = 300, seed = 21): Op[][] {
  const rng = new Rng(seed);
  const out: Op[][] = [];
  for (let e = 0; e < episodes; e++) {
    const jitter = () => 0.4 + 1.2 * rng.next();
    const pick = () => Math.floor(rng.next() * 3);
    out.push(
      story().map((op) => ({ ...op, t: op.t * jitter(), replica: op.kind === 'read' ? pick() : undefined })),
    );
  }
  return out;
}

export interface LevelSummary {
  level: Level;
  reads: number;
  anomalies: Record<Anomaly, number>;
  primaryShare: number;
  avgReadMs: number;
}

export function summarize(level: Level, runs: OpResult[][]): LevelSummary {
  const anomalies: Record<Anomaly, number> = { 'read-your-writes': 0, monotonic: 0, causal: 0, stale: 0 };
  let reads = 0;
  let primary = 0;
  let latency = 0;
  for (const r of runs.flat()) {
    if (r.op.kind !== 'read') continue;
    reads++;
    if (r.source === 'primary') primary++;
    latency += r.latencyMs;
    if (r.anomaly) anomalies[r.anomaly]++;
  }
  return { level, reads, anomalies, primaryShare: reads ? primary / reads : 0, avgReadMs: reads ? latency / reads : 0 };
}

export function compareLevels(baseLagMs: number, episodes = 300): LevelSummary[] {
  const workload = randomWorkload(episodes);
  return LEVELS.map((l) => summarize(l.id, workload.map((ops) => run(ops, l.id, baseLagMs))));
}
