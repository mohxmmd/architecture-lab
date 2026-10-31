import { Rng } from '../engine/rng';

/**
 * A Kafka topic in slow motion: partitions replicated across brokers with a
 * leader and an in-sync replica set (ISR), a keyed producer with acks, and one
 * consumer group that rebalances when members join or leave.
 */

export type Acks = '0' | '1' | 'all';
export type Protocol = 'eager' | 'cooperative';

export interface KafkaConfig {
  brokers: number;
  partitions: number;
  rf: number;
  produceRate: number;
  /** Share of messages that carry the single hottest key. */
  hotKeyShare: number;
  acks: Acks;
  minIsr: number;
  uncleanElection: boolean;
  /** Messages per second one consumer can process. */
  consumerRate: number;
  protocol: Protocol;
}

export const DEFAULT_KAFKA: KafkaConfig = {
  brokers: 3,
  partitions: 6,
  rf: 3,
  produceRate: 600,
  hotKeyShare: 0,
  acks: 'all',
  minIsr: 2,
  uncleanElection: false,
  consumerRate: 400,
  protocol: 'eager',
};

export interface Partition {
  id: number;
  /** Broker ids holding a replica; the first live in-sync one leads. */
  replicas: number[];
  leader: number | null;
  isr: number[];
  /** Log end offset per broker replica. */
  leo: Record<number, number>;
  /** High watermark: offsets below it are on every ISR member and visible to consumers. */
  hw: number;
  committed: number;
  /** Highest offset acknowledged to the producer (for detecting lost acknowledged writes). */
  acked: number;
}

export interface Consumer {
  id: number;
  alive: boolean;
}

export interface KafkaEvent {
  t: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

export interface KafkaFacts {
  idleConsumers: boolean;
  hotPartitionLag: boolean;
  lostAcked: number;
  rejectedProduce: number;
  rebalancePauseSec: number;
  cooperativeRebalance: boolean;
}

export interface KafkaState {
  t: number;
  config: KafkaConfig;
  brokersUp: boolean[];
  partitions: Partition[];
  consumers: Consumer[];
  assignment: Record<number, number[]>;
  /** Partitions paused by an in-progress rebalance, and until when. */
  pausedUntil: Record<number, number>;
  events: KafkaEvent[];
  facts: KafkaFacts;
  rng: Rng;
  produced: number;
  consumedRate: number;
  /** Fractional message carry per partition, so low rates still produce whole messages. */
  carry: number[];
  nextConsumerId: number;
}

const REBALANCE_SEC = 3;
/** Followers fetch from the leader on this interval: they trail by this much traffic. */
const FETCH_SEC = 0.5;
/** A follower more than this many seconds behind drops out of the ISR. */
const ISR_LAG_SEC = 3;

export function createKafka(config: KafkaConfig = DEFAULT_KAFKA, seed = 5): KafkaState {
  const brokers = Math.max(1, config.brokers);
  const rf = Math.min(config.rf, brokers);
  const partitions: Partition[] = Array.from({ length: config.partitions }, (_, id) => {
    const replicas = Array.from({ length: rf }, (_, k) => (id + k) % brokers);
    return { id, replicas, leader: replicas[0], isr: [...replicas], leo: Object.fromEntries(replicas.map((b) => [b, 0])), hw: 0, committed: 0, acked: 0 };
  });
  const s: KafkaState = {
    t: 0,
    config: { ...config, rf },
    brokersUp: Array(brokers).fill(true),
    partitions,
    consumers: [
      { id: 1, alive: true },
      { id: 2, alive: true },
    ],
    assignment: {},
    pausedUntil: {},
    events: [],
    facts: { idleConsumers: false, hotPartitionLag: false, lostAcked: 0, rejectedProduce: 0, rebalancePauseSec: 0, cooperativeRebalance: false },
    rng: new Rng(seed),
    produced: 0,
    consumedRate: 0,
    carry: Array(config.partitions).fill(0),
    nextConsumerId: 3,
  };
  s.assignment = assign(s);
  return s;
}

function log(s: KafkaState, text: string, tone: KafkaEvent['tone'] = 'info') {
  s.events.push({ t: s.t, text, tone });
  if (s.events.length > 200) s.events.splice(0, s.events.length - 200);
}

/** Range assignment: partitions split into contiguous chunks over live consumers. */
function assign(s: KafkaState): Record<number, number[]> {
  const live = s.consumers.filter((c) => c.alive);
  const out: Record<number, number[]> = Object.fromEntries(live.map((c) => [c.id, []]));
  const P = s.partitions.length;
  live.forEach((c, i) => {
    const per = Math.floor(P / live.length);
    const extra = i < P % live.length ? 1 : 0;
    const start = i * per + Math.min(i, P % live.length);
    for (let p = start; p < start + per + extra; p++) out[c.id].push(p);
  });
  return out;
}

function rebalance(s: KafkaState, reason: string) {
  const before = s.assignment;
  const after = assign(s);
  const owner = (a: Record<number, number[]>, p: number) => Object.keys(a).find((c) => a[Number(c)].includes(p));
  const moved = s.partitions.filter((p) => owner(before, p.id) !== owner(after, p.id)).map((p) => p.id);
  // Eager: every member gives up every partition until the group agrees. Cooperative: only moved partitions pause.
  const paused = s.config.protocol === 'eager' ? s.partitions.map((p) => p.id) : moved;
  for (const p of paused) s.pausedUntil[p] = s.t + REBALANCE_SEC;
  s.assignment = after;
  s.facts.rebalancePauseSec += (paused.length / s.partitions.length) * REBALANCE_SEC;
  if (s.config.protocol === 'cooperative' && moved.length < s.partitions.length) s.facts.cooperativeRebalance = true;
  const idle = Object.values(after).filter((ps) => ps.length === 0).length;
  if (idle > 0) s.facts.idleConsumers = true;
  log(s, `Rebalance (${reason}): ${paused.length}/${s.partitions.length} partitions paused for ${REBALANCE_SEC}s${idle ? `; ${idle} consumer${idle > 1 ? 's' : ''} idle (more consumers than partitions)` : ''}`, 'warn');
}

export function addConsumer(s: KafkaState) {
  s.consumers.push({ id: s.nextConsumerId++, alive: true });
  rebalance(s, 'consumer joined');
}

export function removeConsumer(s: KafkaState) {
  const live = s.consumers.filter((c) => c.alive);
  if (live.length <= 1) return;
  live[live.length - 1].alive = false;
  rebalance(s, 'consumer left');
}

export function setConfig(s: KafkaState, patch: Partial<KafkaConfig>) {
  s.config = { ...s.config, ...patch };
}

function electLeader(s: KafkaState, p: Partition) {
  const live = (b: number) => s.brokersUp[b];
  const inSync = p.isr.filter(live);
  if (inSync.length) {
    p.leader = inSync[0];
    return;
  }
  const anyLive = p.replicas.filter(live);
  if (anyLive.length && s.config.uncleanElection) {
    // Unclean: an out-of-sync replica becomes leader; everything it lacks is gone.
    const newLeader = anyLive.sort((a, b) => p.leo[b] - p.leo[a])[0];
    const lost = Math.max(0, p.acked - p.leo[newLeader]);
    p.leader = newLeader;
    p.isr = [newLeader];
    p.hw = Math.min(p.hw, p.leo[newLeader]);
    for (const b of p.replicas) p.leo[b] = Math.min(p.leo[b], p.leo[newLeader]);
    if (lost > 0) {
      s.facts.lostAcked += lost;
      log(s, `P${p.id}: unclean election to broker ${newLeader + 1}; ${lost} acknowledged messages lost`, 'bad');
    }
    p.acked = Math.min(p.acked, p.leo[newLeader]);
    return;
  }
  p.leader = null;
  log(s, `P${p.id} is offline: no in-sync replica is alive${s.config.uncleanElection ? '' : ' (unclean election disabled)'}`, 'bad');
}

export function crashBroker(s: KafkaState, b: number) {
  if (!s.brokersUp[b]) return;
  s.brokersUp[b] = false;
  log(s, `Broker ${b + 1} crashed`, 'bad');
  for (const p of s.partitions) {
    if (!p.replicas.includes(b)) continue;
    p.isr = p.isr.filter((x) => x !== b);
    if (p.leader === b) {
      const clean = p.isr.some((x) => s.brokersUp[x]);
      electLeader(s, p);
      if (p.leader !== null && clean) {
        const leader = p.leader;
        // The new leader's log is authoritative: followers truncate to it, and acked messages it never got are gone.
        for (const r of p.replicas) if (r !== b) p.leo[r] = Math.min(p.leo[r], p.leo[leader]);
        const lost = Math.max(0, p.acked - p.leo[leader]);
        if (lost > 0) {
          s.facts.lostAcked += lost;
          p.acked = p.leo[leader];
          log(s, `P${p.id}: new leader broker ${leader + 1} is missing ${lost} acknowledged messages (acks=${s.config.acks})`, 'bad');
        } else log(s, `P${p.id}: broker ${leader + 1} is the new leader`);
      }
    }
  }
}

export function restartBroker(s: KafkaState, b: number) {
  if (s.brokersUp[b]) return;
  s.brokersUp[b] = true;
  log(s, `Broker ${b + 1} restarted and is catching up`, 'good');
  for (const p of s.partitions) {
    if (!p.replicas.includes(b)) continue;
    // A returning replica truncates to the high watermark, then fetches from the leader.
    p.leo[b] = Math.min(p.leo[b], p.hw);
    if (p.leader === null) electLeader(s, p);
  }
}

/** Advances the topic by `sec` seconds in 0.1 s steps. */
export function stepKafka(s: KafkaState, sec: number) {
  const dt = 0.1;
  for (let k = 0; k < Math.round(sec / dt); k++) {
    s.t = Math.round((s.t + dt) * 10) / 10;
    produce(s, dt);
    replicate(s, dt);
    consume(s, dt);
  }
  const lags = s.partitions.map((p) => p.hw - p.committed);
  const others = lags.slice(1);
  const avgOthers = others.length ? others.reduce((a, b) => a + b, 0) / others.length : 0;
  if (s.config.hotKeyShare > 0 && lags[0] > 200 && lags[0] > 10 * Math.max(avgOthers, 1)) s.facts.hotPartitionLag = true;
}

function produce(s: KafkaState, dt: number) {
  const { produceRate, hotKeyShare, acks, minIsr } = s.config;
  const n = produceRate * dt;
  const perPartition = s.partitions.map(() => 0);
  perPartition[0] += n * hotKeyShare;
  const spread = n * (1 - hotKeyShare);
  for (let i = 0; i < s.partitions.length; i++) perPartition[i] += spread / s.partitions.length;
  for (const p of s.partitions) {
    s.carry[p.id] += perPartition[p.id];
    const msgs = Math.floor(s.carry[p.id]);
    if (msgs <= 0) continue;
    s.carry[p.id] -= msgs;
    if (p.leader === null) {
      s.facts.rejectedProduce += msgs;
      continue;
    }
    if (acks === 'all' && p.isr.length < minIsr) {
      // NotEnoughReplicasException: refuse rather than accept a write that might be lost.
      s.facts.rejectedProduce += msgs;
      continue;
    }
    p.leo[p.leader] += msgs;
    s.produced += msgs;
    if (acks === '1' || acks === '0') p.acked = p.leo[p.leader];
  }
}

function replicate(s: KafkaState, dt: number) {
  const rate = s.config.produceRate;
  for (const p of s.partitions) {
    if (p.leader === null) continue;
    const leaderLeo = p.leo[p.leader];
    for (const b of p.replicas) {
      if (b === p.leader || !s.brokersUp[b]) continue;
      // Followers fetch in batches; they converge on the leader within about FETCH_SEC.
      const gap = leaderLeo - p.leo[b];
      p.leo[b] += Math.ceil(gap * Math.min(1, dt / FETCH_SEC));
      const lagSec = gap / Math.max(1, rate / s.partitions.length);
      const inIsr = p.isr.includes(b);
      if (inIsr && lagSec > ISR_LAG_SEC) {
        p.isr = p.isr.filter((x) => x !== b);
        log(s, `P${p.id}: broker ${b + 1} fell out of the ISR`, 'warn');
      } else if (!inIsr && lagSec <= FETCH_SEC * 2) {
        p.isr = [...p.isr, b];
        log(s, `P${p.id}: broker ${b + 1} rejoined the ISR`, 'good');
      }
    }
    p.isr = p.isr.filter((b) => s.brokersUp[b]);
    p.hw = Math.min(...p.isr.map((b) => p.leo[b]));
    if (s.config.acks === 'all') p.acked = Math.max(p.acked, p.hw);
  }
}

function consume(s: KafkaState, dt: number) {
  let total = 0;
  for (const c of s.consumers) {
    if (!c.alive) continue;
    const mine = (s.assignment[c.id] ?? []).map((i) => s.partitions[i]).filter((p) => (s.pausedUntil[p.id] ?? 0) <= s.t);
    if (!mine.length) continue;
    let budget = s.config.consumerRate * dt;
    // Round-robin the consumer's capacity over its partitions that have messages.
    for (let pass = 0; pass < 3 && budget > 0.01; pass++) {
      const busy = mine.filter((p) => p.hw - p.committed > 0);
      if (!busy.length) break;
      const share = budget / busy.length;
      for (const p of busy) {
        const take = Math.min(share, p.hw - p.committed);
        p.committed += take;
        budget -= take;
        total += take;
      }
    }
  }
  s.consumedRate = total / dt;
}

export const lagOf = (p: Partition) => Math.max(0, p.hw - p.committed);
