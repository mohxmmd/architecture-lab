import type { ComponentDefinition, Flow } from '../engine/types';
import { num, standard, str } from './common';

const SEARCH_PER_NODE: Record<string, number> = { small: 400, medium: 900, large: 2000 };
const INDEX_PER_NODE: Record<string, number> = { small: 3000, medium: 6000, large: 12000 };
const NODE_COST: Record<string, number> = { small: 180, medium: 360, large: 720 };

const isWrite = (cls: string) => cls === 'write' || cls === 'upload' || cls === 'realtime';

export const elasticsearch: ComponentDefinition = {
  kind: 'elasticsearch',
  role: 'search',
  label: 'Elasticsearch',
  category: 'Storage',
  icon: 'Search',
  color: '#00a9a5',
  description: 'Search engine: inverted indexes for full-text, filters, facets and relevance. Near-real-time (new documents appear after the refresh interval). Keep the source of truth in your database.',
  defaults: { dataNodes: 3, size: 'medium', replicas: 1, refreshInterval: '1s' },
  configSchema: [
    { key: 'dataNodes', label: 'Data nodes', type: 'number', min: 1, max: 200 },
    {
      key: 'size',
      label: 'Node size',
      type: 'select',
      options: [
        { value: 'small', label: 'Small (~400 searches/s)' },
        { value: 'medium', label: 'Medium (~900 searches/s)' },
        { value: 'large', label: 'Large (~2,000 searches/s)' },
      ],
    },
    { key: 'replicas', label: 'Replicas per shard', type: 'number', min: 0, max: 3, help: 'Survive node loss. Every replica indexes every document too.' },
    {
      key: 'refreshInterval',
      label: 'Refresh interval',
      type: 'select',
      options: [
        { value: '1s', label: '1 s (fresh results, costly indexing)' },
        { value: '30s', label: '30 s (cheaper indexing, staler results)' },
      ],
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'dataNodes', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'dataNodes', 1);
    const size = str(cfg, 'size', 'medium');
    const replicas = num(cfg, 'replicas', 1);
    const mods = ctx.runtime.mods;
    let searches = 0;
    let docs = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (!t) continue;
      if (isWrite(t.cls)) docs += inflow[id];
      else searches += inflow[id];
    }
    const searchCap = nodes * (SEARCH_PER_NODE[size] ?? 900) * mods.capacityMult;
    const indexCap = ((nodes * (INDEX_PER_NODE[size] ?? 6000)) / (1 + replicas)) * (str(cfg, 'refreshInterval') === '30s' ? 1 : 0.6) * mods.capacityMult;
    // Searching and indexing share the same CPU and heap.
    const resources = [{ name: 'Search + indexing CPU', used: searches / searchCap + docs / indexCap, capacity: 1 }];
    const writeShare = searches + docs > 0 ? docs / (searches + docs) : 0;
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 12 * (1 - writeShare) + 5 * writeShare, parallelism: nodes * 4, maxQueueSec: 0.3 });
    const events: string[] = [];
    if (Object.values(st.dropped).some((v) => v > 0)) events.push('SEARCH_REJECTED');
    if (mods.errorRate > 0.05) events.push('MISSING_SHARDS');
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, mods.errorRate),
      resources,
      instances: nodes,
      extra: { searchesPerSec: searches, docsPerSec: docs, freshnessSec: str(cfg, 'refreshInterval') === '30s' ? 30 : 1 },
      events,
    };
  },
  cost: (cfg) => [{ label: `Elasticsearch ${num(cfg, 'dataNodes', 1)} × ${str(cfg, 'size', 'medium')}`, usd: (NODE_COST[str(cfg, 'size', 'medium')] ?? 360) * num(cfg, 'dataNodes', 1) }],
  pricing:
    '≈ Amazon OpenSearch Service r6g.large / xlarge / 2xlarge.search data nodes (~$0.17 to $0.67 per hour) plus EBS storage. Dedicated master nodes and UltraWarm storage are extra.',
  tradeoffs: {
    pros: ['Full-text search, relevance ranking, facets, typo tolerance', 'Read capacity scales with nodes and replicas', 'Aggregations for analytics-style queries'],
    cons: ['Not a source of truth: index a copy of the data', 'Indexing lag (refresh interval)', 'Dual writes from the app can diverge: index from a queue or CDC', 'Heap pressure, mapping explosions, slow reindexing'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop'],
  redundant: (cfg) => num(cfg, 'dataNodes', 1) >= 2 && num(cfg, 'replicas', 0) >= 1,
  summary: (cfg) => `${num(cfg, 'dataNodes', 1)} × ${str(cfg, 'size', 'medium')} · ${num(cfg, 'replicas', 1)} rep · ${str(cfg, 'refreshInterval', '1s')}`,
};
