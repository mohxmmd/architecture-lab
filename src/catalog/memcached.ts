import type { ComponentDefinition, Flow, PeekView, ResourceUse } from '../engine/types';
import { hotShardRho, hotShare, hottestFraction, num, standard, str } from './common';
import { MEMCACHED_PER_GB } from './pricing';
import { cacheHitRatio } from './redis';

const OPS_PER_NODE = 400_000;

export const memcached: ComponentDefinition = {
  kind: 'memcached',
  role: 'cache',
  label: 'Memcached',
  category: 'Storage',
  icon: 'MemoryStick',
  color: '#0ea5e9',
  description: 'Plain multi-threaded key/value cache. ~400K ops/s per node; the client hashes keys to nodes. No replication, persistence or data structures.',
  // `shards` is the node count, so cache-aside callers size hit ratios the same way as for Redis.
  defaults: { shards: 2, memoryGB: 16, hashing: 'consistent' },
  configSchema: [
    { key: 'shards', label: 'Nodes', type: 'number', min: 1, max: 200, help: '~400K ops/s each. Keys are spread across nodes by the client library.' },
    { key: 'memoryGB', label: 'Memory per node (GB)', type: 'number', min: 1, max: 512, help: 'Hit ratio drops when the working set does not fit.' },
    {
      key: 'hashing',
      label: 'Key → node mapping',
      type: 'select',
      options: [
        { value: 'consistent', label: 'Consistent hashing (ketama)' },
        { value: 'modulo', label: 'hash(key) mod N' },
      ],
      help: 'With mod N, losing or adding one node remaps almost every key: the whole cache goes cold.',
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'shards', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'shards', 1);
    let ops = 0;
    let hotOps = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      ops += inflow[id];
      if (t) hotOps += inflow[id] * hotShare(t, false, ctx.runtime.mods.hotKeyBoost);
    }
    const hotFrac = hottestFraction(ops > 0 ? hotOps / ops : 0, nodes);
    const cap = OPS_PER_NODE * ctx.runtime.mods.capacityMult;
    const used = ops * (nodes > 1 ? hotFrac : 1);
    const memory = num(cfg, 'memoryGB', 16) * nodes;
    const resources: ResourceUse[] = [
      { name: nodes > 1 ? 'Hottest node ops/s' : 'Ops/s', used, capacity: cap },
      { name: 'Memory', used: Math.min(ctx.scenario.workingSetGB, memory), capacity: memory, info: true },
    ];
    const st = standard(inflow, resources.slice(0, 1), ctx, { baseLatencyMs: 0.4, parallelism: nodes * 4, maxQueueSec: 0.2, effectiveRho: hotShardRho(used / cap, hotFrac, nodes) });
    const view: PeekView = { node: ctx.node, def: ctx.def, runtime: ctx.runtime };
    let hw = 0;
    let hr = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (t?.cacheable && t.cls === 'read') {
        hw += inflow[id] * cacheHitRatio(view, t, ctx.scenario.workingSetGB);
        hr += inflow[id];
      }
    }
    const events: string[] = [];
    if (ctx.runtime.mods.warmness < 0.7) events.push('COLD_CACHE');
    if (memory < ctx.scenario.workingSetGB) events.push('EVICTIONS');
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      resources,
      instances: nodes,
      extra: { hitRatio: hr > 0 ? hw / hr : 0, hottestShardPct: nodes > 1 ? hotFrac : 1, memoryGB: memory },
      events,
    };
  },
  cost: (cfg) => [{ label: `Memcached ${num(cfg, 'shards', 1)} × ${num(cfg, 'memoryGB', 16)}GB`, usd: num(cfg, 'memoryGB', 16) * MEMCACHED_PER_GB * num(cfg, 'shards', 1) }],
  pricing:
    'ElastiCache for Memcached on the same r7g nodes, ~$12 per GB per node. There are no replicas: losing a node loses its share of the cache.',
  tradeoffs: {
    pros: ['Multi-threaded: several times Redis throughput per node', 'Simple and predictable', 'Cheaper per GB (no replicas)'],
    cons: ['No replication: a dead node is a cold slice of the keyspace', 'No persistence', 'Only get/set: no structures, pub/sub, locks or counters', 'One hot key still lands on one node'],
  },
  failureModes: ['node_down', 'cache_flush', 'hot_key', 'cache_stampede'],
  redundant: (cfg) => num(cfg, 'shards', 1) >= 2,
  summary: (cfg) => `${num(cfg, 'shards', 1)} nodes · ${num(cfg, 'memoryGB', 16)}GB${str(cfg, 'hashing') === 'modulo' ? ' · mod N' : ''}`,
};
