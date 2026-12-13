import type { ComponentDefinition, Flow, ResourceUse } from '../engine/types';
import { bool, hotShardRho, hotShare, hottestFraction, num, standard, str } from './common';
import { fmtTB, GP3_PER_GB } from './pricing';

const READ_CAP: Record<string, number> = { small: 5_000, medium: 10_000, large: 20_000, xlarge: 40_000 };
const WRITE_CAP: Record<string, number> = { small: 1_500, medium: 3_000, large: 6_000, xlarge: 12_000 };
const NODE_COST: Record<string, number> = { small: 180, medium: 360, large: 720, xlarge: 1440 };

const isWrite = (cls: string) => cls === 'write' || cls === 'upload' || cls === 'realtime';

export const postgres: ComponentDefinition = {
  kind: 'postgres',
  role: 'db',
  label: 'PostgreSQL',
  category: 'Storage',
  icon: 'Database',
  color: '#3b82f6',
  description: 'Relational database with transactions and strong consistency. Writes go to one primary per shard; replicas add read capacity but lag.',
  defaults: { size: 'medium', readReplicas: 0, shards: 1, maxConnections: 500, pooler: false, standby: false, partitionKey: 'coarse' },
  configSchema: [
    {
      key: 'size',
      label: 'Instance size',
      type: 'select',
      options: [
        { value: 'small', label: 'Small: 5K reads / 1.5K writes per s' },
        { value: 'medium', label: 'Medium: 10K reads / 3K writes per s' },
        { value: 'large', label: 'Large: 20K reads / 6K writes per s' },
        { value: 'xlarge', label: 'XLarge: 40K reads / 12K writes per s' },
      ],
      help: 'Vertical scaling doubles cost per step.',
    },
    { key: 'readReplicas', label: 'Read replicas / shard', type: 'number', min: 0, max: 15, help: 'More read capacity; replicas lag behind the primary.' },
    { key: 'shards', label: 'Shards', type: 'number', min: 1, max: 64, help: 'Splits writes and reads across primaries by partition key.' },
    { key: 'maxConnections', label: 'max_connections', type: 'number', min: 50, max: 5000, step: 50, help: 'Each connection is a backend process using memory.' },
    { key: 'pooler', label: 'Connection pooler (PgBouncer)', type: 'boolean', help: 'Multiplexes many client connections onto few server connections.' },
    { key: 'standby', label: 'Standby (Multi-AZ failover)', type: 'boolean', help: 'Automatic failover in ~30s. Doubles primary cost.' },
    { key: 'crossRegionReplica', label: 'Cross-region replica', type: 'boolean', help: 'Async copy in another region: survives a region outage (promote in ~60 s), losing the last seconds of writes.' },
    {
      key: 'partitionKey',
      label: 'Partition key',
      type: 'select',
      options: [
        { value: 'coarse', label: 'Coarse (tenant / city / user)' },
        { value: 'fine', label: 'Fine-grained (hashed id / geohash cell)' },
      ],
    },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'shards', 1) * (1 + num(cfg, 'readReplicas', 0)),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const size = str(cfg, 'size', 'medium');
    const shards = num(cfg, 'shards', 1);
    const replicas = num(cfg, 'readReplicas', 0);
    const fine = str(cfg, 'partitionKey') === 'fine';
    const mods = ctx.runtime.mods;
    let reads = 0;
    let writes = 0;
    let hotOps = 0;
    let ops = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (!t) continue;
      const r = inflow[id];
      if (isWrite(t.cls)) writes += r * (t.cls === 'upload' ? 1 + t.reqKB / 50 : 1);
      else reads += r * (t.cls === 'media' ? 1 + t.respKB / 100 : 1);
      ops += r;
      hotOps += r * hotShare(t, fine, mods.hotKeyBoost);
    }
    const hot = ops > 0 ? hotOps / ops : 0;
    const hotFrac = hottestFraction(hot, shards);
    const shardShare = shards > 1 ? hotFrac : 1;
    // Connections: every upstream instance opens a pool to the database.
    let demand = 0;
    for (const u of ctx.upstream) demand += Math.max(1, u.runtime.instances) * num(u.node.config, 'dbPoolSize', 10);
    const maxConn = num(cfg, 'maxConnections', 500);
    const pooler = bool(cfg, 'pooler');
    const serverConns = pooler ? Math.min(demand, maxConn * 0.5) : demand;
    const connOverhead = 1 - Math.min(0.35, (Math.min(serverConns, maxConn) / maxConn) * 0.15);
    const readCap = (READ_CAP[size] ?? 10_000) * mods.capacityMult * connOverhead;
    const writeCap = (WRITE_CAP[size] ?? 3_000) * mods.capacityMult * connOverhead;
    const wHot = writes * shardShare;
    const rHot = reads * shardShare;
    const primaryLoad = wHot / writeCap + (replicas > 0 ? rHot * 0.1 : rHot) / readCap;
    const replicaLoad = replicas > 0 ? (rHot * 0.9) / (readCap * replicas) : 0;
    const rhoHot = Math.max(primaryLoad, replicaLoad);
    const resources: ResourceUse[] = [
      { name: shards > 1 ? 'Hottest shard primary (writes+reads)' : 'Primary CPU (writes+reads)', used: primaryLoad, capacity: 1 },
      { name: 'Connections', used: pooler ? serverConns : demand, capacity: maxConn, info: true },
    ];
    if (replicas > 0) resources.splice(1, 0, { name: 'Read replicas CPU', used: replicaLoad, capacity: 1 });
    const writeShare = reads + writes > 0 ? writes / (reads + writes) : 0;
    const st = standard(inflow, [{ name: 'db', used: rhoHot, capacity: 1 }], ctx, {
      baseLatencyMs: 2 + 3 * writeShare + (pooler ? 0.5 : 0),
      parallelism: 8,
      maxQueueSec: 0.5,
      effectiveRho: hotShardRho(rhoHot, hotFrac, shards),
    });
    const events: string[] = [];
    let failProb = mods.errorRate;
    if (!pooler && demand > maxConn) {
      failProb += 1 - maxConn / demand;
      events.push('TOO_MANY_CLIENTS');
    }
    if (shards > 1 && hotFrac > 2 / shards && rhoHot > 0.8) events.push('HOT_PARTITION');
    if (rhoHot > 0.9) events.push('SLOW_QUERIES');
    // Replication lag grows when writes per shard exceed what replicas can apply.
    const st8 = ctx.runtime.state;
    let lag = st8.replLagSec ?? 0;
    let staleReads = 0;
    if (replicas > 0) {
      const apply = writeCap * 0.9 * mods.replicaApplyMult;
      lag = wHot > apply ? lag + ctx.dt * (wHot / apply - 1) : Math.max(0, lag - ctx.dt * 2 * (1 - wHot / apply));
      st8.replLagSec = lag;
      staleReads = reads * 0.9 * Math.min(1, lag);
      if (lag > 1) events.push('REPLICATION_LAG');
    }
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, failProb),
      resources,
      instances: shards * (1 + replicas),
      // Writes at risk if this region is lost: async cross-region lag, or everything since the last backup.
      extra: { readsPerSec: reads, writesPerSec: writes, connections: demand, replLagSec: lag, hottestShardPct: shardShare, rpoSec: bool(cfg, 'crossRegionReplica') ? Math.max(1, lag + 1) : 3600 },
      events,
      staleReads,
    };
  },
  cost(cfg, u) {
    const shards = num(cfg, 'shards', 1);
    const node = NODE_COST[str(cfg, 'size', 'medium')] ?? 360;
    const lines = [{ label: `Postgres primary ×${shards}`, usd: node * shards }];
    const rep = num(cfg, 'readReplicas', 0);
    if (rep > 0) lines.push({ label: `Read replicas ×${rep * shards}`, usd: node * rep * shards });
    if (bool(cfg, 'standby')) lines.push({ label: 'Standby (Multi-AZ)', usd: node * shards });
    if (bool(cfg, 'pooler')) lines.push({ label: 'PgBouncer', usd: 40 });
    if (bool(cfg, 'crossRegionReplica')) lines.push({ label: 'Cross-region replica (+ transfer)', usd: node * shards * 1.1 });
    // Shards split the data; every copy (primary, standby, replicas) stores its shard on gp3.
    const gb = u.scenario.dbStorageGB ?? u.scenario.storageGB;
    const copies = 1 + rep + (bool(cfg, 'standby') ? 1 : 0) + (bool(cfg, 'crossRegionReplica') ? 1 : 0);
    if (gb >= 1) lines.push({ label: `Storage gp3 ${fmtTB(gb)} × ${copies} ${copies === 1 ? 'copy' : 'copies'}`, usd: gb * copies * GP3_PER_GB });
    return lines;
  },
  learn: {
    why: 'Without a database the app has no memory: users, orders and notes must survive restarts and live somewhere durable.',
    scaling: 'Hard to scale: every write goes to one primary. Bigger sizes double the cost per step; replicas absorb reads, shards split writes.',
    realWorld: 'PostgreSQL or MySQL, often managed: Amazon RDS, Cloud SQL, Azure Database.',
    pairsWith: 'A cache absorbs repeated reads; read replicas take extra read traffic; a standby takes over if the primary dies.',
  },
  pricing:
    'Small / Medium / Large / XLarge ≈ Amazon RDS db.r7g.large / xlarge / 2xlarge / 4xlarge on demand (about $0.24 to $1.91 per hour). A Multi-AZ standby and every read replica cost a full instance. Storage (gp3, $0.115/GB-month per copy), IOPS and backups are extra and not modeled.',
  tradeoffs: {
    pros: ['ACID transactions', 'Strong consistency on the primary', 'Rich queries and indexes'],
    cons: ['Writes scale vertically (one primary per shard)', 'Connection limits', 'Replica lag → stale reads', 'Resharding is painful'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop', 'hot_key', 'replica_lag'],
  redundant: (cfg) => bool(cfg, 'standby') || num(cfg, 'readReplicas', 0) > 0,
  summary: (cfg) =>
    `${str(cfg, 'size', 'medium')}${num(cfg, 'shards', 1) > 1 ? ` · ${num(cfg, 'shards', 1)} shards` : ''}${num(cfg, 'readReplicas', 0) ? ` · ${num(cfg, 'readReplicas', 0)} rep` : ''}${bool(cfg, 'pooler') ? ' · pool' : ''}`,
};
