import type { ComponentDefinition, Config, Flow, ResourceUse } from '../engine/types';
import { hotShardRho, hotShare, hottestFraction, MONTH_SEC, num, standard, str } from './common';
import { CASSANDRA_ON_DEMAND_FACTOR, computePrice, CROSS_AZ_PER_GB, fmtTB } from './pricing';

const WRITES_PER_NODE = 25_000;
const READS_PER_NODE = 10_000;

/** Replicas a request must reach at the configured consistency level. */
export function cassandraAcks(cfg: Config): number {
  const rf = num(cfg, 'replicationFactor', 3);
  const cl = str(cfg, 'consistency', 'quorum');
  return cl === 'one' ? 1 : cl === 'all' ? rf : Math.floor(rf / 2) + 1;
}

const isWrite = (cls: string) => cls === 'write' || cls === 'upload' || cls === 'realtime';

export const cassandra: ComponentDefinition = {
  kind: 'cassandra',
  role: 'db',
  label: 'Cassandra',
  category: 'Storage',
  icon: 'Layers',
  color: '#1d9bd1',
  description: 'Leaderless wide-column store. Every node accepts writes; data is replicated RF times around a token ring. Writes are cheap (LSM), throughput grows linearly with nodes.',
  defaults: { nodes: 6, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' },
  configSchema: [
    { key: 'nodes', label: 'Nodes', type: 'number', min: 1, max: 500, help: '~25K writes/s and ~10K reads/s per node, divided by the replicas each request touches.' },
    { key: 'replicationFactor', label: 'Replication factor', type: 'number', min: 1, max: 5, help: 'Copies of every row. RF=3 survives a node loss at QUORUM.' },
    {
      key: 'consistency',
      label: 'Consistency level',
      type: 'select',
      options: [
        { value: 'one', label: 'ONE (fastest, may read stale data)' },
        { value: 'quorum', label: 'QUORUM (R + W > RF: reads see the latest write)' },
        { value: 'all', label: 'ALL (one dead replica fails the request)' },
      ],
    },
    {
      key: 'partitionKey',
      label: 'Partition key',
      type: 'select',
      options: [
        { value: 'coarse', label: 'Coarse (tenant / device type / day)' },
        { value: 'fine', label: 'Fine (device id + time bucket)' },
      ],
      help: 'All rows of a partition live on the same RF nodes: a coarse key makes hot partitions.',
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'nodes', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'nodes', 1);
    const rf = Math.min(num(cfg, 'replicationFactor', 3), nodes);
    const acks = Math.min(cassandraAcks(cfg), rf);
    const mods = ctx.runtime.mods;
    let reads = 0;
    let writes = 0;
    let hotOps = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (!t) continue;
      if (isWrite(t.cls)) writes += inflow[id];
      else reads += inflow[id];
      hotOps += inflow[id] * hotShare(t, str(cfg, 'partitionKey') === 'fine', mods.hotKeyBoost);
    }
    const ops = reads + writes;
    // A partition lives on RF nodes, so the ring has nodes/RF independent replica groups.
    const groups = Math.max(1, nodes / rf);
    const hotFrac = hottestFraction(ops > 0 ? hotOps / ops : 0, groups);
    const writeCap = ((WRITES_PER_NODE * nodes) / rf) * mods.capacityMult;
    const readCap = ((READS_PER_NODE * nodes) / acks) * mods.capacityMult;
    const rhoAvg = writes / writeCap + reads / readCap;
    const skew = groups > 1 ? hotFrac * groups : 1;
    const rhoHot = rhoAvg * skew;
    const resources: ResourceUse[] = [{ name: groups > 1 ? 'Hottest replica set' : 'Cluster capacity', used: rhoHot, capacity: 1 }];
    const clSlow = acks === 1 ? 1 : acks >= rf ? 1.8 : 1.3; // waiting for more replicas = waiting for slower ones
    const writeShare = ops > 0 ? writes / ops : 0;
    const st = standard(inflow, resources, ctx, {
      baseLatencyMs: (2 * writeShare + 4 * (1 - writeShare)) * clSlow,
      parallelism: nodes * 4,
      maxQueueSec: 0.5,
      effectiveRho: hotShardRho(rhoHot, hotFrac, groups),
    });
    const events: string[] = [];
    if (groups > 1 && hotFrac > 2 / groups && rhoHot > 0.8) events.push('HOT_PARTITION');
    if (mods.errorRate > 0.05) events.push('UNAVAILABLE');
    // At ONE, a read can hit a replica the latest write has not reached yet.
    const staleReads = acks === 1 && rf > 1 ? reads * 0.03 : 0;
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, mods.errorRate),
      resources,
      instances: nodes,
      extra: { readsPerSec: reads, writesPerSec: writes, hottestShardPct: groups > 1 ? hotFrac : 1 },
      events,
      staleReads,
    };
  },
  cost(cfg, u) {
    const p = computePrice(450 * num(cfg, 'nodes', 1), u.pricingModel, CASSANDRA_ON_DEMAND_FACTOR);
    const lines = [{ label: `Cassandra nodes ×${num(cfg, 'nodes', 1)} (local NVMe)${p.note}`, usd: p.usd }];
    // Replicas live in other availability zones: each write crosses an AZ boundary once per extra copy (at most 2 with 3 AZs).
    const crossings = Math.min(2, Math.max(0, num(cfg, 'replicationFactor', 1) - 1));
    let kbps = 0;
    for (const k in u.servedFlow) {
      const t = u.types[k];
      if (t && (t.cls === 'write' || t.cls === 'realtime' || t.cls === 'upload')) kbps += u.servedFlow[k] * t.reqKB;
    }
    const gb = (kbps * crossings * MONTH_SEC) / 1e6;
    if (gb >= 1) lines.push({ label: `Cross-AZ replication (${fmtTB(gb)})`, usd: gb * CROSS_AZ_PER_GB });
    return lines;
  },
  pricing:
    'Self-managed on storage-optimized instances like i4i.2xlarge (8 vCPU, 64 GB RAM, 1.9 TB local NVMe): ~$0.69/hour (~$500/month) on demand, ~$450 with a commitment. Managed options: Amazon Keyspaces (per request), DataStax Astra, ScyllaDB Cloud.',
  tradeoffs: {
    pros: ['Writes scale linearly: add nodes', 'No primary: any node takes writes, no failover', 'Tunable consistency per query', 'Multi-datacenter replication built in'],
    cons: ['Query-first modeling: no joins, no ad-hoc queries', 'A bad partition key makes hot partitions', 'Reads cost more than writes (compaction)', 'Stale reads at ONE', 'Operationally heavy: repair, compaction, tombstones'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop', 'hot_key'],
  redundant: (cfg) => num(cfg, 'nodes', 1) >= 3 && num(cfg, 'replicationFactor', 1) >= 2 && cassandraAcks(cfg) < num(cfg, 'replicationFactor', 1),
  summary: (cfg) => `${num(cfg, 'nodes', 1)} nodes · RF${num(cfg, 'replicationFactor', 3)} · ${str(cfg, 'consistency', 'quorum').toUpperCase()}`,
};
