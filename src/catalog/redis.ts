import type { ComponentDefinition, Flow, PeekView, RequestType, ResourceUse } from '../engine/types';
import { bool, hotShardRho, hotShare, hottestFraction, num, standard, str } from './common';
import { REDIS_PER_GB } from './pricing';

const OPS_PER_SHARD = 100_000;
const READ_OPS_PER_REPLICA = 80_000;
const MAX_HIT = 0.95;

/** Effective hit ratio of a cache node for a request type (used by callers to size DB traffic). */
export function cacheHitRatio(view: PeekView, t: RequestType, workingSetGB: number): number {
  const cfg = view.node.config;
  const mods = view.runtime.mods;
  if (mods.down) return 0;
  const memory = num(cfg, 'memoryGB', 8) * num(cfg, 'shards', 1);
  const coverage = workingSetGB > 0 ? Math.min(1, memory / workingSetGB) : 1;
  let hit = MAX_HIT * Math.sqrt(coverage) * mods.warmness;
  if (mods.hotKeyExpired && !bool(cfg, 'coalescing') && !bool(cfg, 'staleWhileRevalidate')) {
    // Thundering herd: every request for the expired hot key misses at the same moment.
    hit *= 1 - Math.min(1, (t.hotKeyShare ?? 0) + mods.hotKeyBoost);
  }
  return Math.max(0, hit);
}

export const redis: ComponentDefinition = {
  kind: 'redis',
  role: 'cache',
  label: 'Redis',
  category: 'Storage',
  icon: 'Zap',
  color: '#ef4444',
  description: 'In-memory cache / KV / pub-sub. ~100K ops/s per shard, sub-millisecond. Single-threaded per shard: a hot key overloads one shard.',
  defaults: { shards: 1, replicas: 0, memoryGB: 8, coalescing: false, staleWhileRevalidate: false, ttlJitter: true, partitionKey: 'coarse' },
  configSchema: [
    { key: 'shards', label: 'Shards (cluster)', type: 'number', min: 1, max: 100, help: '100K ops/s each. Keys hash to one shard.' },
    { key: 'replicas', label: 'Replicas per shard', type: 'number', min: 0, max: 5, help: 'Failover + extra read capacity (80K reads/s each).' },
    { key: 'memoryGB', label: 'Memory per shard (GB)', type: 'number', min: 1, max: 512, help: 'Hit ratio drops when the working set does not fit.' },
    { key: 'coalescing', label: 'Request coalescing', type: 'boolean', help: 'Only one request per key recomputes on a miss; others wait for it.' },
    { key: 'staleWhileRevalidate', label: 'Stale-while-revalidate', type: 'boolean', help: 'Serve the stale value while refreshing in the background.' },
    { key: 'ttlJitter', label: 'Jittered TTLs', type: 'boolean', help: 'Randomize expiry so keys do not expire together (cache avalanche).' },
    {
      key: 'partitionKey',
      label: 'Key design',
      type: 'select',
      options: [
        { value: 'coarse', label: 'Coarse keys (e.g. city, user)' },
        { value: 'fine', label: 'Fine-grained keys (e.g. geohash cell)' },
      ],
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'shards', 1) * (1 + num(cfg, 'replicas', 0)),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const shards = num(cfg, 'shards', 1);
    const replicas = num(cfg, 'replicas', 0);
    const fine = str(cfg, 'partitionKey') === 'fine';
    let ops = 0;
    let hotOps = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      ops += inflow[id];
      if (t) hotOps += inflow[id] * hotShare(t, fine, ctx.runtime.mods.hotKeyBoost);
    }
    const hot = ops > 0 ? hotOps / ops : 0;
    const hotFrac = hottestFraction(hot, shards);
    const shardCap = (OPS_PER_SHARD + replicas * READ_OPS_PER_REPLICA * 0.8) * ctx.runtime.mods.capacityMult;
    const rhoHot = (ops * (shards > 1 ? hotFrac : 1)) / shardCap;
    const resources: ResourceUse[] = [{ name: shards > 1 ? 'Hottest shard ops/s' : 'Ops/s (single thread)', used: ops * (shards > 1 ? hotFrac : 1), capacity: shardCap }];
    const memory = num(cfg, 'memoryGB', 8) * shards;
    resources.push({ name: 'Memory', used: Math.min(ctx.scenario.workingSetGB, memory), capacity: memory, info: true });
    const st = standard(inflow, resources.slice(0, 1), ctx, {
      baseLatencyMs: 0.5,
      parallelism: shards,
      maxQueueSec: 0.2,
      effectiveRho: hotShardRho(rhoHot, hotFrac, shards),
    });
    // Average hit ratio across cacheable read types, for display.
    let hw = 0;
    let hr = 0;
    const view: PeekView = { node: ctx.node, def: ctx.def, runtime: ctx.runtime };
    for (const id in inflow) {
      const t = ctx.types[id];
      if (t?.cacheable && t.cls === 'read') {
        hw += inflow[id] * cacheHitRatio(view, t, ctx.scenario.workingSetGB);
        hr += inflow[id];
      }
    }
    const events: string[] = [];
    if (ctx.runtime.mods.hotKeyExpired && !bool(cfg, 'coalescing') && !bool(cfg, 'staleWhileRevalidate')) events.push('HOT_KEY_MISS_STORM');
    if (ctx.runtime.mods.warmness < 0.7) events.push('COLD_CACHE');
    if (shards > 1 && hotFrac > 2 / shards && rhoHot > 0.8) events.push('HOT_SHARD');
    if (memory < ctx.scenario.workingSetGB) events.push('EVICTIONS');
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      resources,
      instances: shards,
      extra: { hitRatio: hr > 0 ? hw / hr : 0, hottestShardPct: shards > 1 ? hotFrac : 1, memoryGB: memory },
      events,
    };
  },
  cost: (cfg) => [
    {
      label: `Redis ${num(cfg, 'shards', 1)}×(1+${num(cfg, 'replicas', 0)}) × ${num(cfg, 'memoryGB', 8)}GB`,
      usd: num(cfg, 'memoryGB', 8) * REDIS_PER_GB * num(cfg, 'shards', 1) * (1 + num(cfg, 'replicas', 0)),
    },
  ],
  learn: {
    why: 'Most reads ask for the same few things. Answering them from memory takes about a millisecond and spares the database.',
    scaling: 'Add memory for a bigger working set, shards for more throughput and replicas so a node failure does not empty the cache.',
    realWorld: 'Redis or Memcached, managed as ElastiCache, Memorystore or Azure Cache.',
    pairsWith: 'A database behind it as the source of truth (cache-aside: read the cache, fall back to the DB on a miss).',
  },
  pricing:
    'Amazon ElastiCache for Redis OSS / Valkey on r7g nodes: cache.r7g.large holds 13 GB for $0.219/hour (~$160/month), about $12–13 per GB. Every replica is a full copy. Valkey nodes are ~20% cheaper; ElastiCache Serverless bills per GB-hour (~$90/GB-month for Redis OSS) and suits spiky, small caches.',
  tradeoffs: {
    pros: ['Sub-millisecond reads', 'Absorbs most read traffic', 'Counters, pub/sub, geo, locks'],
    cons: ['Memory is expensive', 'One hot key = one hot shard', 'Cache invalidation and stampedes', 'Without replicas a node loss empties the cache'],
  },
  failureModes: ['node_down', 'cache_stampede', 'cache_flush', 'hot_key'],
  redundant: (cfg) => num(cfg, 'replicas', 0) >= 1,
  summary: (cfg) => `${num(cfg, 'shards', 1)} shard${num(cfg, 'shards', 1) > 1 ? 's' : ''} · ${num(cfg, 'memoryGB', 8)}GB${bool(cfg, 'coalescing') ? ' · coalesce' : ''}`,
};
