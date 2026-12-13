import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { bool, byRole, MONTH_SEC, num, standard, str } from './common';
import { cpuWeight, perInstanceRate } from './compute';

const FIFO_LIMIT = 3000;

export const sqs: ComponentDefinition = {
  kind: 'sqs',
  role: 'queue',
  label: 'Message Queue (SQS)',
  category: 'Messaging',
  icon: 'Inbox',
  color: '#e8833a',
  description: 'Managed work queue. Consumers compete for messages (each message goes to one worker), so parallelism is just the number of workers. At-least-once delivery; no replay.',
  defaults: { queueType: 'standard', dlq: true, visibilityTimeoutSec: 30 },
  configSchema: [
    {
      key: 'queueType',
      label: 'Queue type',
      type: 'select',
      options: [
        { value: 'standard', label: 'Standard (unlimited throughput, rare duplicates, no ordering)' },
        { value: 'fifo', label: 'FIFO (ordered, exactly-once processing, 3K msgs/s)' },
      ],
    },
    { key: 'dlq', label: 'Dead-letter queue', type: 'boolean', help: 'After 3 failed receives, park the message instead of retrying forever.' },
    { key: 'visibilityTimeoutSec', label: 'Visibility timeout (s)', type: 'number', min: 1, max: 43200, help: 'A failed message reappears after this long.' },
  ],
  connectsTo: ['worker', 'compute'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const fifo = str(cfg, 'queueType') === 'fifo';
    const state = ctx.runtime.state;
    let ingest = 0;
    for (const id in inflow) ingest += inflow[id];
    const resources = [{ name: fifo ? 'FIFO throughput' : 'API requests', used: ingest, capacity: (fifo ? FIFO_LIMIT : 10_000_000) * ctx.runtime.mods.capacityMult }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 12, parallelism: 64, maxQueueSec: 0.1 });
    for (const id in st.served) state[`q:${id}`] = (state[`q:${id}`] ?? 0) + st.served[id] * ctx.dt;
    let depth = 0;
    let weight = 0;
    for (const k in state) {
      if (!k.startsWith('q:')) continue;
      depth += state[k];
      weight += state[k] * cpuWeight(ctx.types[k.slice(2)], true, {});
    }
    // Competing consumers: total capacity is the sum over every consumer.
    const consumers = byRole(ctx.out, 'worker', 'compute').map((c) => {
      const v = ctx.peek(c.id);
      const cap = v && !v.runtime.mods.down ? perInstanceRate(v, depth > 0 ? weight / depth : 1) * Math.max(1, v.runtime.instances) : 0;
      const ok = v?.runtime.state.successRate ?? 1;
      return { c, cap, ok, idempotent: c.config.idempotencyKeys === true };
    });
    const capacity = consumers.reduce((a, x) => a + x.cap, 0);
    const pull = Math.min(depth / ctx.dt, capacity);
    const forwards: Forward[] = [];
    let duplicates = 0;
    for (const k of Object.keys(state)) {
      if (!k.startsWith('q:') || depth <= 0) continue;
      const type = k.slice(2);
      const take = (pull * state[k]) / depth;
      state[k] = Math.max(0, state[k] - take * ctx.dt);
      for (const x of consumers) {
        if (x.cap <= 0 || take <= 0) continue;
        const r = (take * x.cap) / capacity;
        forwards.push({ target: x.c.id, type, rate: r, mode: 'async' });
        const failed = r * (1 - x.ok) * ctx.dt;
        // A failed message becomes visible again; after 3 receives it goes to the DLQ (if any).
        if (bool(cfg, 'dlq')) {
          state.dlq = (state.dlq ?? 0) + failed / 3;
          state[k] += (failed * 2) / 3;
        } else state[k] += failed;
        // Standard queues occasionally deliver a message twice.
        if (!fifo && !x.idempotent && ctx.types[type]?.sideEffect) duplicates += r * 0.001;
      }
    }
    let after = 0;
    for (const k in state) if (k.startsWith('q:')) after += state[k];
    const delay = after > 0 ? after / Math.max(pull, ingest, 1) + (after > 1000 ? num(cfg, 'visibilityTimeoutSec', 30) * 0.1 : 0) : 0;
    const events: string[] = [];
    if (after > ingest * 5 && after > 1000) events.push('CONSUMER_LAG');
    if (!consumers.length && ingest > 0) events.push('NO_CONSUMERS');
    if ((state.dlq ?? 0) > 0) events.push('DLQ_GROWING');
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards,
      latencyMs: st.latencyMs,
      resources,
      instances: 1,
      extra: { lag: after, asyncDelaySec: consumers.length ? delay : after > 0 ? 3600 : 0, consumeRps: pull, dlq: state.dlq ?? 0 },
      events,
      duplicates,
    };
  },
  cost(cfg, u) {
    const ingest = Object.values(u.avgFlow).reduce((a, b) => a + b, 0);
    const perM = str(cfg, 'queueType') === 'fifo' ? 0.5 : 0.4;
    // Send + receive + delete per message.
    return [{ label: 'Queue requests (send/receive/delete)', usd: ((ingest * 3 * MONTH_SEC) / 1e6) * perM }];
  },
  learn: {
    why: 'Some work does not have to finish before you answer the user. A queue holds that work safely until a worker is ready for it.',
    scaling: 'Absorbs bursts and outages downstream: messages wait instead of failing. Delivery is at-least-once, so consumers must tolerate duplicates.',
    realWorld: 'Amazon SQS, Google Pub/Sub, Azure Service Bus, RabbitMQ.',
    pairsWith: 'Workers that pull messages and do the work at a steady pace.',
  },
  pricing:
    'Amazon SQS: $0.40 per million requests (standard) or $0.50 (FIFO); the first million a month are free. Each message costs about three requests: send, receive and delete. Batching up to 10 messages per call cuts that by up to 10×.',
  tradeoffs: {
    pros: ['Nothing to operate; scales on its own', 'Competing consumers: add workers, get throughput', 'Visibility timeout + DLQ handle poison messages'],
    cons: ['No replay and one consumer per message (no fan-out to many groups)', 'Standard: no ordering, rare duplicates', 'FIFO: ordered but capped throughput', 'Per-request pricing at high volume'],
  },
  failureModes: ['slow'],
  redundant: () => true,
  summary: (cfg) => `${str(cfg, 'queueType') === 'fifo' ? 'FIFO' : 'standard'}${bool(cfg, 'dlq') ? ' · DLQ' : ''}`,
};
