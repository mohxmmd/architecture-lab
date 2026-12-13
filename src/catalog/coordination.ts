import type { ComponentDefinition, Flow } from '../engine/types';
import { num, SIZE_COST, sizeField, standard, str } from './common';
import { computePrice } from './pricing';

const WRITES: Record<string, number> = { small: 4000, medium: 8000, large: 15000 };

export const coordination: ComponentDefinition = {
  kind: 'zookeeper',
  role: 'coord',
  label: 'Coordination (ZooKeeper / etcd)',
  category: 'Coordination',
  icon: 'Crown',
  color: '#c084fc',
  description: 'Small, strongly consistent store run by consensus. Used for locks, leader election, membership and config, never for bulk data. Every write needs a majority of the ensemble.',
  defaults: { nodes: 3, size: 'medium' },
  configSchema: [{ key: 'nodes', label: 'Ensemble size', type: 'number', min: 1, max: 9, help: 'Tolerates floor((n−1)/2) failures. 4 tolerates no more than 3 does.' }, sizeField],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'nodes', 3),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'nodes', 3);
    let ops = 0;
    for (const id in inflow) ops += inflow[id];
    // Writes go through the leader and wait for a quorum: a bigger ensemble is slower, not faster.
    const cap = ((WRITES[str(cfg, 'size', 'medium')] ?? 8000) / (1 + 0.12 * Math.max(0, nodes - 3))) * ctx.runtime.mods.capacityMult;
    const resources = [{ name: 'Leader writes (consensus)', used: ops, capacity: cap }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 2 + 0.4 * nodes, parallelism: 4, maxQueueSec: 0.5 });
    return {
      served: st.served,
      dropped: st.dropped,
      backlog: st.backlog,
      forwards: [],
      latencyMs: st.latencyMs,
      resources,
      instances: nodes,
      extra: { quorum: Math.floor(nodes / 2) + 1, tolerates: Math.floor((nodes - 1) / 2) },
      events: ctx.runtime.mods.down ? ['QUORUM_LOST'] : [],
    };
  },
  cost(cfg, u) {
    const p = computePrice((SIZE_COST[str(cfg, 'size', 'medium')] ?? 70) * 1.2 * num(cfg, 'nodes', 3), u.pricingModel);
    return [{ label: `Ensemble ×${num(cfg, 'nodes', 3)}${p.note}`, usd: p.usd }];
  },
  pricing:
    'A 3- or 5-node etcd or ZooKeeper ensemble on small VMs, priced at 1.2× an app instance each (it needs fast disks for its write-ahead log).',
  tradeoffs: {
    pros: ['Linearizable writes via consensus (ZAB / Raft)', 'Locks with fencing tokens (zxid / revision)', 'Leader election, membership and watches'],
    cons: ['Low write throughput: not a database', 'More nodes = slower writes', 'Losing a majority stops all writes', 'Even ensemble sizes add cost without fault tolerance'],
  },
  failureModes: ['node_down', 'slow'],
  redundant: (cfg) => num(cfg, 'nodes', 3) >= 3,
  summary: (cfg) => `${num(cfg, 'nodes', 3)} nodes · quorum ${Math.floor(num(cfg, 'nodes', 3) / 2) + 1}`,
};
