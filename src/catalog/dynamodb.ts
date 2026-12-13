import type { ComponentDefinition, Flow, RequestType, ResourceUse } from '../engine/types';
import { bool, hotShare, MONTH_SEC, num, standard, str } from './common';
import { DYNAMO_READ_PER_M, DYNAMO_STORAGE_PER_GB, DYNAMO_WRITE_PER_M, fmtTB } from './pricing';

/** Per-partition hard limits: one key can never exceed these. */
const PARTITION_RCU = 3000;
const PARTITION_WCU = 1000;
/** Default on-demand table quota (raise it with a support ticket). */
const ON_DEMAND_QUOTA = 40_000;

const isWrite = (cls: string) => cls === 'write' || cls === 'upload' || cls === 'realtime';

function units(inflow: Flow, types: Record<string, RequestType>, consistent: boolean) {
  let rcu = 0;
  let wcu = 0;
  for (const id in inflow) {
    const t = types[id];
    if (!t) continue;
    if (isWrite(t.cls)) wcu += inflow[id] * Math.max(1, Math.ceil(t.reqKB));
    else rcu += inflow[id] * Math.max(1, Math.ceil(t.respKB / 4)) * (consistent ? 1 : 0.5);
  }
  return { rcu, wcu };
}

export const dynamodb: ComponentDefinition = {
  kind: 'dynamodb',
  role: 'db',
  label: 'DynamoDB',
  category: 'Storage',
  icon: 'Table2',
  color: '#4053d6',
  description: 'Managed key-value / document store. Single-digit ms at any scale, priced per request or per provisioned capacity. One partition key is capped at 1,000 writes/s and 3,000 reads/s.',
  defaults: { mode: 'on_demand', rcu: 10_000, wcu: 5_000, consistentReads: false, partitionKey: 'fine' },
  configSchema: [
    {
      key: 'mode',
      label: 'Capacity mode',
      type: 'select',
      options: [
        { value: 'on_demand', label: 'On-demand (pay per request, 40K units/s default quota)' },
        { value: 'provisioned', label: 'Provisioned (pay for RCU/WCU, throttles above)' },
      ],
    },
    { key: 'rcu', label: 'Provisioned read units/s', type: 'number', min: 1, max: 1_000_000, step: 100, help: '1 RCU = one strongly consistent 4KB read/s (two eventually consistent).' },
    { key: 'wcu', label: 'Provisioned write units/s', type: 'number', min: 1, max: 1_000_000, step: 100, help: '1 WCU = one 1KB write/s.' },
    { key: 'consistentReads', label: 'Strongly consistent reads', type: 'boolean', help: 'Costs twice the read units; eventual reads can be slightly stale.' },
    { key: 'globalTable', label: 'Global table (multi-region)', type: 'boolean', help: 'Active-active replicas in every region: survives a region outage, ~1 s replication lag, writes billed per region.' },
    {
      key: 'partitionKey',
      label: 'Partition key',
      type: 'select',
      options: [
        { value: 'coarse', label: 'Coarse (status / date / tenant)' },
        { value: 'fine', label: 'Fine (entity id)' },
      ],
    },
  ],
  connectsTo: [],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const consistent = bool(cfg, 'consistentReads');
    const provisioned = str(cfg, 'mode') === 'provisioned';
    const mods = ctx.runtime.mods;
    const { rcu, wcu } = units(inflow, ctx.types, consistent);
    let hotOps = 0;
    let ops = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (!t) continue;
      ops += inflow[id];
      hotOps += inflow[id] * hotShare(t, str(cfg, 'partitionKey') !== 'coarse', mods.hotKeyBoost);
    }
    const hot = ops > 0 ? hotOps / ops : 0;
    const rcuCap = (provisioned ? num(cfg, 'rcu', 10_000) : ON_DEMAND_QUOTA) * mods.capacityMult;
    const wcuCap = (provisioned ? num(cfg, 'wcu', 5_000) : ON_DEMAND_QUOTA) * mods.capacityMult;
    const hotPartition = Math.max((rcu * hot) / PARTITION_RCU, (wcu * hot) / PARTITION_WCU);
    const resources: ResourceUse[] = [
      { name: 'Read capacity', used: rcu, capacity: rcuCap },
      { name: 'Write capacity', used: wcu, capacity: wcuCap },
      { name: 'Hottest partition key', used: hotPartition, capacity: 1 },
    ];
    // Throttled requests fail immediately (ProvisionedThroughputExceededException): no queue.
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 5, parallelism: 64, maxQueueSec: 0.02 });
    const events: string[] = [];
    if (st.util > 1) events.push(hotPartition >= Math.max(rcu / rcuCap, wcu / wcuCap) ? 'HOT_PARTITION' : 'THROTTLED');
    let reads = 0;
    for (const id in inflow) if (ctx.types[id] && !isWrite(ctx.types[id].cls)) reads += inflow[id];
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, mods.errorRate),
      resources,
      instances: 1,
      extra: { rcu, wcu, hottestShardPct: hot, rpoSec: bool(cfg, 'globalTable') ? 1 : 3600 },
      events,
      staleReads: consistent ? 0 : reads * 0.005,
    };
  },
  cost(cfg, u) {
    // DynamoDB does not bill throttled requests, so only served traffic counts.
    const { rcu, wcu } = units(u.servedFlow, u.types, bool(cfg, 'consistentReads'));
    const regions = bool(cfg, 'globalTable') ? 2 : 1;
    const gb = u.scenario.dbStorageGB ?? u.scenario.storageGB;
    const storage = { label: `Storage ${fmtTB(gb)}${regions > 1 ? ' × 2 regions' : ''}`, usd: gb * DYNAMO_STORAGE_PER_GB * regions };
    if (str(cfg, 'mode') === 'provisioned') {
      return [
        { label: `Provisioned ${num(cfg, 'wcu', 0)} WCU`, usd: num(cfg, 'wcu', 0) * 0.00065 * 730 },
        { label: `Provisioned ${num(cfg, 'rcu', 0)} RCU`, usd: num(cfg, 'rcu', 0) * 0.00013 * 730 },
        storage,
      ];
    }
    return [
      { label: `On-demand writes${regions > 1 ? ' (replicated)' : ''}`, usd: ((wcu * MONTH_SEC) / 1e6) * DYNAMO_WRITE_PER_M * regions },
      { label: 'On-demand reads', usd: ((rcu * MONTH_SEC) / 1e6) * DYNAMO_READ_PER_M },
      storage,
    ];
  },
  pricing:
    'On-demand: $0.625 per million write request units and $0.125 per million read request units (since the November 2024 price cut), $0.25/GB-month storage. Provisioned: $0.00065 per WCU-hour and $0.00013 per RCU-hour, cheaper for steady load. Global tables bill replicated writes in each region.',
  tradeoffs: {
    pros: ['No servers, no failover, no patching', 'Consistent single-digit ms latency', 'Scales by partitioning automatically', 'Global tables for multi-region'],
    cons: ['One partition key is capped (1K writes/s, 3K reads/s)', 'Per-request pricing gets expensive at sustained high volume', 'Access patterns must be designed up front (no joins)', 'On-demand has a default quota; provisioned throttles'],
  },
  failureModes: ['hot_key', 'slow'],
  redundant: () => true,
  summary: (cfg) => `${str(cfg, 'mode') === 'provisioned' ? `${num(cfg, 'wcu', 0)} WCU` : 'on-demand'}${bool(cfg, 'consistentReads') ? ' · strong' : ''}${bool(cfg, 'globalTable') ? ' · global' : ''}`,
};
