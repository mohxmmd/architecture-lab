import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { bool, byRole, hotShare, hottestFraction, num, standard, str } from './common';
import { cpuWeight, perInstanceRate } from './compute';

const PER_BROKER = 150_000;
const PER_PARTITION = 30_000;

export const kafka: ComponentDefinition = {
  kind: 'kafka',
  role: 'queue',
  label: 'Kafka',
  category: 'Messaging',
  icon: 'ListOrdered',
  color: '#f59e0b',
  description: 'Durable, partitioned log. Absorbs spikes and decouples producers from consumers. Consumer parallelism = min(consumers, partitions).',
  defaults: { brokers: 3, partitions: 12, replicationFactor: 3, dlq: false, partitionKey: 'coarse' },
  configSchema: [
    { key: 'brokers', label: 'Brokers', type: 'number', min: 1, max: 100, help: '~150K msgs/s ingest per broker.' },
    { key: 'partitions', label: 'Partitions', type: 'number', min: 1, max: 1000, help: 'Max consumer parallelism; ~30K msgs/s per partition.' },
    { key: 'replicationFactor', label: 'Replication factor', type: 'number', min: 1, max: 5, help: 'RF=1 loses data when a broker dies.' },
    { key: 'dlq', label: 'Dead-letter queue', type: 'boolean', help: 'Park messages that keep failing instead of redelivering them forever.' },
    {
      key: 'partitionKey',
      label: 'Partition key',
      type: 'select',
      options: [
        { value: 'coarse', label: 'Coarse (city / tenant / channel)' },
        { value: 'fine', label: 'Fine-grained (entity id / geohash)' },
      ],
      help: 'Ordering is per partition: a coarse key keeps related events ordered but concentrates load.',
    },
  ],
  connectsTo: ['worker', 'compute'],
  instances: (cfg) => num(cfg, 'brokers', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const brokers = num(cfg, 'brokers', 1);
    const partitions = num(cfg, 'partitions', 1);
    const mods = ctx.runtime.mods;
    let ingest = 0;
    let hotIn = 0;
    for (const id in inflow) {
      ingest += inflow[id];
      const t = ctx.types[id];
      if (t) hotIn += inflow[id] * hotShare(t, str(cfg, 'partitionKey') === 'fine', mods.hotKeyBoost);
    }
    const hot = ingest > 0 ? hotIn / ingest : 0;
    const hotFrac = hottestFraction(hot, partitions);
    const resources = [
      { name: 'Broker ingest', used: ingest, capacity: PER_BROKER * brokers * mods.capacityMult },
      { name: 'Hottest partition', used: ingest * hotFrac, capacity: PER_PARTITION * mods.capacityMult },
    ];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 4, parallelism: brokers * 4, maxQueueSec: 0.3 });
    const state = ctx.runtime.state;
    const consumers = byRole(ctx.out, 'worker', 'compute');
    const forwards: Forward[] = [];
    let maxLag = 0;
    let maxDelay = 0;
    let consumeTotal = 0;
    const events: string[] = [];
    for (const c of consumers) {
      // Each downstream consumer is its own consumer group and receives every message.
      const keyOf = (type: string) => `lag:${c.id}:${type}`;
      let lag = 0;
      let weightSum = 0;
      for (const id in st.served) state[keyOf(id)] = (state[keyOf(id)] ?? 0) + st.served[id] * ctx.dt;
      for (const k in state) if (k.startsWith(`lag:${c.id}:`)) lag += state[k];
      for (const k in state) {
        if (!k.startsWith(`lag:${c.id}:`)) continue;
        const type = k.slice(`lag:${c.id}:`.length);
        weightSum += state[k] * cpuWeight(ctx.types[type], true, c.config);
      }
      const view = ctx.peek(c.id);
      let capacity = 0;
      if (view && !view.runtime.mods.down) {
        const avgW = lag > 0 ? weightSum / lag : 1;
        const rate = perInstanceRate(view, avgW);
        const effConsumers = Math.min(Math.max(1, view.runtime.instances), partitions);
        capacity = Math.min(rate * effConsumers, rate / Math.max(hotFrac, 1 / partitions));
      }
      const pull = Math.min(lag / ctx.dt, capacity);
      const failRate = view ? 1 - (view.runtime.state.successRate ?? 1) : 0;
      for (const k of Object.keys(state)) {
        if (!k.startsWith(`lag:${c.id}:`) || lag <= 0) continue;
        const type = k.slice(`lag:${c.id}:`.length);
        const share = state[k] / lag;
        const take = pull * share;
        if (take > 0) forwards.push({ target: c.id, type, rate: take, mode: 'async' });
        state[k] = Math.max(0, state[k] - take * ctx.dt);
        // Failed messages: redelivered (back into the log) unless a DLQ parks them.
        const failed = take * failRate * ctx.dt;
        if (bool(cfg, 'dlq')) state.dlq = (state.dlq ?? 0) + failed;
        else state[k] += failed;
      }
      const lagAfter = Object.keys(state).filter((k) => k.startsWith(`lag:${c.id}:`)).reduce((a, k) => a + state[k], 0);
      maxLag = Math.max(maxLag, lagAfter);
      const drainRef = Math.max(ingest, pull, 1);
      maxDelay = Math.max(maxDelay, capacity > 0 || ingest > 0 ? lagAfter / drainRef : lagAfter > 0 ? 3600 : 0);
      consumeTotal += pull;
    }
    if (maxLag > ingest * 5 && maxLag > 1000) events.push('CONSUMER_LAG');
    if (partitions > 1 && hotFrac > 3 / partitions && ingest * hotFrac > PER_PARTITION * 0.8) events.push('HOT_PARTITION');
    if (consumers.length === 0 && ingest > 0) events.push('NO_CONSUMERS');
    if ((state.dlq ?? 0) > 0) events.push('DLQ_GROWING');
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards,
      latencyMs: st.latencyMs * (num(cfg, 'replicationFactor', 3) >= 3 ? 1 : 0.7),
      resources,
      instances: brokers,
      extra: { lag: maxLag, asyncDelaySec: maxDelay, consumeRps: consumeTotal, dlq: state.dlq ?? 0, hottestPartitionPct: hotFrac },
      events,
      lost: num(cfg, 'replicationFactor', 3) < 2 && mods.down ? ingest : 0,
    };
  },
  cost: (cfg) => [{ label: `Kafka brokers ×${num(cfg, 'brokers', 1)}`, usd: 250 * num(cfg, 'brokers', 1) * Math.max(1, num(cfg, 'replicationFactor', 3) / 3) }],
  pricing:
    'About $250 per broker per month: between Amazon MSK kafka.m7g.large ($0.20/hour) and m7g.xlarge ($0.41/hour), with some storage ($0.10/GB-month). MSK Serverless and Confluent Cloud bill per partition-hour and per GB instead.',
  tradeoffs: {
    pros: ['Absorbs spikes (buffer)', 'Durable + replayable', 'Very high throughput', 'Many consumer groups read the same stream'],
    cons: ['Operational complexity', 'Ordering only within a partition', 'Consumer parallelism ≤ partitions', 'Async adds delay; consumer lag'],
  },
  failureModes: ['node_down', 'hot_key'],
  redundant: (cfg) => num(cfg, 'brokers', 1) >= 3 && num(cfg, 'replicationFactor', 1) >= 2,
  summary: (cfg) => `${num(cfg, 'brokers', 1)} brokers · ${num(cfg, 'partitions', 1)} parts${bool(cfg, 'dlq') ? ' · DLQ' : ''}`,
};
