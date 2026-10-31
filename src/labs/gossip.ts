import { erf, Rng } from '../engine/rng';

/**
 * Gossip membership with failure detection. Every node bumps its own heartbeat
 * once a second and pushes its whole table to `fanout` random peers. Each node
 * judges every other node with a fixed timeout and with a phi accrual detector.
 */

export interface GossipConfig {
  nodes: number;
  fanout: number;
  /** Mean extra network delay (exponentially distributed), ms. */
  jitterMs: number;
  lossRate: number;
  /** Fixed-timeout detector: suspect after this long without a newer heartbeat. */
  timeoutMs: number;
  /** Phi accrual detector threshold (Cassandra uses 8). */
  phiThreshold: number;
}

export const DEFAULT_GOSSIP: GossipConfig = { nodes: 12, fanout: 3, jitterMs: 100, lossRate: 0.02, timeoutMs: 5000, phiThreshold: 8 };

interface View {
  heartbeat: number;
  lastSeen: number;
  /** Recent inter-arrival times of new heartbeats (ms). */
  intervals: number[];
}

export interface GossipNode {
  id: number;
  up: boolean;
  heartbeat: number;
  nextRound: number;
  table: View[];
  rumor: boolean;
}

export interface Msg {
  from: number;
  sent: number;
  to: number;
  at: number;
  table: { heartbeat: number }[];
  rumor: boolean;
}

export interface GossipFacts {
  falseSuspicionsTimeout: number;
  falseSuspicionsPhi: number;
  /** Time from a crash until every live node suspects the dead one, per detector. */
  detectTimeoutMs: number | null;
  detectPhiMs: number | null;
  rumorRounds: number | null;
}

export interface GossipState {
  t: number;
  config: GossipConfig;
  nodes: GossipNode[];
  msgs: Msg[];
  rng: Rng;
  facts: GossipFacts;
  crashedAt: number | null;
  crashedId: number | null;
  rumorAt: number | null;
  /** Infected count sampled once per round after a rumor starts. */
  rumorCurve: number[];
  /** Currently suspected live pairs, so each false suspicion is counted once. */
  suspicions: Set<string>;
}

const ROUND_MS = 1000;
const BASE_LATENCY_MS = 20;
const STEP_MS = 50;

export function createGossip(config: GossipConfig = DEFAULT_GOSSIP, seed = 9): GossipState {
  const rng = new Rng(seed);
  const nodes: GossipNode[] = Array.from({ length: config.nodes }, (_, id) => ({
    id,
    up: true,
    heartbeat: 0,
    nextRound: rng.next() * ROUND_MS,
    table: Array.from({ length: config.nodes }, () => ({ heartbeat: 0, lastSeen: 0, intervals: [] })),
    rumor: false,
  }));
  return {
    t: 0,
    config,
    nodes,
    msgs: [],
    rng,
    facts: { falseSuspicionsTimeout: 0, falseSuspicionsPhi: 0, detectTimeoutMs: null, detectPhiMs: null, rumorRounds: null },
    crashedAt: null,
    crashedId: null,
    rumorAt: null,
    rumorCurve: [],
    suspicions: new Set(),
  };
}

/** Phi = −log10(P(no heartbeat yet | history)), with a normal model of inter-arrival times. */
export function phi(v: View, now: number): number {
  if (v.intervals.length < 3) return 0;
  const n = v.intervals.length;
  const mean = v.intervals.reduce((a, b) => a + b, 0) / n;
  // Gossip arrivals are heavy-tailed (news travels over several hops), so never assume a spread below the mean.
  const sd = Math.max(100, mean, Math.sqrt(v.intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / n));
  const z = (now - v.lastSeen - mean) / sd;
  const pLater = 0.5 * (1 - erf(z / Math.SQRT2));
  return -Math.log10(Math.max(pLater, 1e-12));
}

export const suspectsTimeout = (s: GossipState, observer: GossipNode, target: number) => s.t - observer.table[target].lastSeen > s.config.timeoutMs;
export const suspectsPhi = (s: GossipState, observer: GossipNode, target: number) => phi(observer.table[target], s.t) > s.config.phiThreshold;

export function stepGossip(s: GossipState, ms: number) {
  const end = s.t + ms;
  while (s.t < end) {
    s.t += STEP_MS;
    deliver(s);
    for (const n of s.nodes) {
      if (!n.up || s.t < n.nextRound) continue;
      n.nextRound += ROUND_MS;
      n.heartbeat++;
      n.table[n.id] = { heartbeat: n.heartbeat, lastSeen: s.t, intervals: [] };
      const peers = s.nodes.filter((p) => p.id !== n.id);
      for (let k = 0; k < s.config.fanout && peers.length; k++) {
        const peer = peers.splice(Math.floor(s.rng.next() * peers.length), 1)[0];
        const drop = s.rng.next() < s.config.lossRate;
        const delay = BASE_LATENCY_MS - s.config.jitterMs * Math.log(Math.max(1e-9, s.rng.next()));
        if (!drop) s.msgs.push({ from: n.id, sent: s.t, to: peer.id, at: s.t + delay, table: n.table.map((v) => ({ heartbeat: v.heartbeat })), rumor: n.rumor });
      }
    }
    observe(s);
  }
}

function deliver(s: GossipState) {
  const due = s.msgs.filter((m) => m.at <= s.t);
  if (!due.length) return;
  s.msgs = s.msgs.filter((m) => m.at > s.t);
  for (const m of due) {
    const n = s.nodes[m.to];
    if (!n.up) continue;
    if (m.rumor) n.rumor = true;
    m.table.forEach((v, i) => {
      if (i === n.id) return;
      const mine = n.table[i];
      if (v.heartbeat > mine.heartbeat) {
        if (mine.lastSeen > 0) mine.intervals = [...mine.intervals.slice(-19), s.t - mine.lastSeen];
        mine.heartbeat = v.heartbeat;
        mine.lastSeen = s.t;
      }
    });
  }
}

function observe(s: GossipState) {
  const live = s.nodes.filter((n) => n.up);
  if (s.rumorAt !== null) {
    const round = Math.floor((s.t - s.rumorAt) / ROUND_MS);
    const infected = live.filter((n) => n.rumor).length;
    const done = s.facts.rumorRounds !== null && s.rumorCurve.length >= s.facts.rumorRounds + 2;
    if (round >= s.rumorCurve.length && !done) s.rumorCurve.push(infected);
    if (s.facts.rumorRounds === null && infected === live.length) s.facts.rumorRounds = Math.max(1, round + 1);
  }
  // Warm-up: let every node hear from every other a few times first.
  if (s.t < 5 * ROUND_MS) return;
  for (const o of live) {
    for (const target of live) {
      if (target.id === o.id) continue;
      for (const [kind, fn] of [
        ['timeout', suspectsTimeout],
        ['phi', suspectsPhi],
      ] as const) {
        const key = `${kind}:${o.id}:${target.id}`;
        const suspect = fn(s, o, target.id);
        if (suspect && !s.suspicions.has(key)) {
          s.suspicions.add(key);
          if (kind === 'timeout') s.facts.falseSuspicionsTimeout++;
          else s.facts.falseSuspicionsPhi++;
        } else if (!suspect) s.suspicions.delete(key);
      }
    }
  }
  if (s.crashedAt !== null && s.crashedId !== null) {
    const dead = s.crashedId;
    if (s.facts.detectTimeoutMs === null && live.every((o) => suspectsTimeout(s, o, dead))) s.facts.detectTimeoutMs = s.t - s.crashedAt;
    if (s.facts.detectPhiMs === null && live.every((o) => suspectsPhi(s, o, dead))) s.facts.detectPhiMs = s.t - s.crashedAt;
  }
}

export function crashNode(s: GossipState, id: number) {
  const n = s.nodes[id];
  if (!n.up) return;
  n.up = false;
  s.crashedAt = s.t;
  s.crashedId = id;
  s.facts.detectTimeoutMs = null;
  s.facts.detectPhiMs = null;
}

export function reviveNode(s: GossipState, id: number) {
  const n = s.nodes[id];
  if (n.up) return;
  n.up = true;
  n.nextRound = s.t + ROUND_MS;
  if (s.crashedId === id) {
    s.crashedAt = null;
    s.crashedId = null;
  }
}

export function startRumor(s: GossipState, from = 0) {
  for (const n of s.nodes) n.rumor = false;
  s.nodes[from].rumor = true;
  s.rumorAt = s.t;
  s.rumorCurve = [];
  s.facts.rumorRounds = null;
}

export function setGossipConfig(s: GossipState, patch: Partial<GossipConfig>) {
  s.config = { ...s.config, ...patch };
}
