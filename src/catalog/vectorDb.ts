import type { ComponentDefinition, Flow } from '../engine/types';
import { num, standard, str } from './common';

/** Queries/s per node, recall, and median latency per index type and search breadth. */
const PROFILE: Record<string, { qps: number; recall: number; ms: number }> = {
  'hnsw:low': { qps: 3000, recall: 0.9, ms: 4 },
  'hnsw:medium': { qps: 1500, recall: 0.97, ms: 8 },
  'hnsw:high': { qps: 600, recall: 0.995, ms: 18 },
  'ivf:low': { qps: 1600, recall: 0.85, ms: 10 },
  'ivf:medium': { qps: 800, recall: 0.93, ms: 20 },
  'ivf:high': { qps: 300, recall: 0.98, ms: 45 },
  flat: { qps: 40, recall: 1, ms: 250 },
};

export function vectorProfile(index: string, breadth: string) {
  return index === 'flat' ? PROFILE.flat : (PROFILE[`${index}:${breadth}`] ?? PROFILE['hnsw:medium']);
}

const isWrite = (cls: string) => cls === 'write' || cls === 'upload' || cls === 'realtime';

export const vectorDb: ComponentDefinition = {
  kind: 'vectorDb',
  role: 'search',
  label: 'Vector Database',
  category: 'Storage',
  icon: 'Sparkles',
  color: '#e879f9',
  description: 'Approximate nearest-neighbor search over embeddings (Pinecone, Weaviate, pgvector with HNSW). Trades recall for speed: the index and search breadth decide both.',
  defaults: { nodes: 2, replicas: 1, index: 'hnsw', breadth: 'medium' },
  configSchema: [
    { key: 'nodes', label: 'Nodes (shards)', type: 'number', min: 1, max: 100 },
    { key: 'replicas', label: 'Replicas', type: 'number', min: 0, max: 3, help: 'More query capacity and survives node loss; every replica holds the full index in memory.' },
    {
      key: 'index',
      label: 'Index',
      type: 'select',
      options: [
        { value: 'hnsw', label: 'HNSW graph (fast, memory hungry)' },
        { value: 'ivf', label: 'IVF clusters (less memory, lower recall)' },
        { value: 'flat', label: 'Flat / brute force (exact, very slow)' },
      ],
    },
    {
      key: 'breadth',
      label: 'Search breadth (ef / nprobe)',
      type: 'select',
      options: [
        { value: 'low', label: 'Low: fastest, misses more neighbors' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High: best recall, slowest' },
      ],
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'nodes', 1) * (1 + num(cfg, 'replicas', 0)),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const copies = num(cfg, 'nodes', 1) * (1 + num(cfg, 'replicas', 0));
    const prof = vectorProfile(str(cfg, 'index', 'hnsw'), str(cfg, 'breadth', 'medium'));
    let queries = 0;
    let upserts = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (!t) continue;
      if (isWrite(t.cls)) upserts += inflow[id];
      else queries += inflow[id];
    }
    // Upserts update the index on every replica (graph inserts are expensive).
    const used = queries / (prof.qps * copies) + (upserts * (1 + num(cfg, 'replicas', 0))) / (2000 * num(cfg, 'nodes', 1));
    const resources = [{ name: 'Query + index CPU', used: used * (1 / ctx.runtime.mods.capacityMult), capacity: 1 }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: prof.ms, parallelism: copies * 4, maxQueueSec: 0.3 });
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, ctx.runtime.mods.errorRate),
      resources,
      instances: copies,
      extra: { recall: prof.recall, queriesPerSec: queries },
      events: Object.values(st.dropped).some((v) => v > 0) ? ['SEARCH_REJECTED'] : [],
    };
  },
  cost: (cfg) => [{ label: `Vector DB ${num(cfg, 'nodes', 1)} × (1+${num(cfg, 'replicas', 0)}) memory-optimized nodes`, usd: 400 * num(cfg, 'nodes', 1) * (1 + num(cfg, 'replicas', 0)) * (str(cfg, 'index') === 'ivf' ? 0.6 : 1) }],
  pricing:
    'About $400 per node: a memory-optimized instance (r7g.2xlarge, 64 GB, ~$0.43/hour) plus a managed-service margin. Managed vector databases (Pinecone, Weaviate Cloud, OpenSearch k-NN) also bill per stored vector and per query.',
  tradeoffs: {
    pros: ['Semantic search: finds meaning, not keywords', 'Millisecond ANN queries over millions of vectors', 'Tunable recall vs speed'],
    cons: ['Approximate: some true neighbors are missed', 'Indexes live in RAM (HNSW): expensive at scale', 'Re-embedding everything when the model changes', 'Filtering + ANN together is hard to do fast'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop'],
  redundant: (cfg) => num(cfg, 'replicas', 0) >= 1,
  summary: (cfg) => `${num(cfg, 'nodes', 1)}×${1 + num(cfg, 'replicas', 0)} · ${str(cfg, 'index', 'hnsw')}${str(cfg, 'index') === 'flat' ? '' : ` ${str(cfg, 'breadth', 'medium')}`}`,
};
