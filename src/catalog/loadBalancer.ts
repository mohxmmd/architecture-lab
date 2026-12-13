import type { ComponentDefinition, Flow, Forward, Neighbor, ProcessContext } from '../engine/types';
import { bool, byRole, bytesPerSec, num, split, standard, str } from './common';
import { ALB_HOURLY_MONTH, LCU_MONTH, lcus } from './pricing';

const PER_NODE = 250_000;

/** Weights for spreading traffic over downstream targets (health checks skip dead targets). */
export function balanceWeights(targets: Neighbor[], ctx: ProcessContext, healthChecks: boolean, leastConn: boolean): number[] {
  return targets.map((t) => {
    const v = ctx.peek(t.id);
    if (!v) return 0;
    if (healthChecks && v.runtime.mods.down) return 0;
    const inst = Math.max(1, v.runtime.instances) * Math.max(0.05, v.runtime.mods.capacityMult);
    if (!leastConn) return Math.max(1, v.runtime.instances);
    const util = v.lastMetrics?.utilization ?? 0.5;
    return inst / Math.max(0.2, util);
  });
}

export const loadBalancer: ComponentDefinition = {
  kind: 'loadBalancer',
  role: 'lb',
  label: 'Load Balancer',
  category: 'Networking',
  icon: 'Split',
  color: '#8b5cf6',
  description: 'Spreads requests across healthy backends. Health checks route around dead instances.',
  defaults: { nodes: 2, healthChecks: true, algorithm: 'round_robin' },
  configSchema: [
    { key: 'nodes', label: 'LB nodes', type: 'number', min: 1, max: 20, help: '250K rps per node. One node is a single point of failure.' },
    { key: 'healthChecks', label: 'Health checks', type: 'boolean', help: 'Stop sending traffic to dead backends.' },
    {
      key: 'algorithm',
      label: 'Algorithm',
      type: 'select',
      options: [
        { value: 'round_robin', label: 'Round robin (by instances)' },
        { value: 'least_conn', label: 'Least connections' },
      ],
    },
  ],
  connectsTo: ['compute', 'gateway', 'lb', 'storage'],
  instances: (cfg) => num(cfg, 'nodes', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'nodes', 1);
    const cap = PER_NODE * nodes * ctx.runtime.mods.capacityMult;
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const resources = [{ name: 'Connections/sec', used: rps, capacity: cap }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 1, parallelism: nodes * 8, maxQueueSec: 0.5 });
    const targets = byRole(ctx.out, 'gateway', 'compute', 'lb', 'storage');
    const weights = balanceWeights(targets, ctx, bool(cfg, 'healthChecks'), str(cfg, 'algorithm') === 'least_conn');
    const healthy = weights.some((w) => w > 0);
    const forwards: Forward[] = [];
    const dropped: Flow = { ...st.dropped };
    const served: Flow = healthy ? { ...st.served } : {};
    // Without health checks, the LB keeps sending a dead instance its share; those requests fail.
    const deadShare = (id: string) => (bool(cfg, 'healthChecks') ? 0 : (ctx.peek(id)?.runtime.mods.deadShare ?? 0));
    let toDead = 0;
    for (const id in st.served) {
      if (!healthy) {
        dropped[id] = (dropped[id] ?? 0) + st.served[id];
        continue;
      }
      for (const f of split(targets, id, st.served[id], weights)) {
        const lost = f.rate * deadShare(f.target);
        if (lost > 0) {
          f.rate -= lost;
          served[id] -= lost;
          dropped[id] = (dropped[id] ?? 0) + lost;
          toDead += lost;
        }
        forwards.push(f);
      }
    }
    return {
      served,
      dropped,
      backlog: st.backlog,
      forwards,
      latencyMs: st.latencyMs,
      resources,
      instances: nodes,
      events: !healthy && rps > 0 ? ['NO_HEALTHY_BACKENDS'] : toDead > 0 ? ['DEAD_BACKEND_IN_ROTATION'] : [],
    };
  },
  cost(cfg, u) {
    const rps = Object.values(u.avgFlow).reduce((a, b) => a + b, 0);
    const lcu = lcus(rps, bytesPerSec(u.avgFlow, u.types));
    return [
      { label: 'LB nodes', usd: ALB_HOURLY_MONTH * num(cfg, 'nodes', 1) },
      { label: `LB capacity units (~${Math.ceil(lcu)} LCU)`, usd: lcu * LCU_MONTH },
    ];
  },
  learn: {
    why: 'One server is both a capacity ceiling and a single point of failure. A load balancer is the one address clients call, and it spreads requests over many servers.',
    scaling: 'Itself highly available (several nodes). Health checks stop traffic to a dead server within seconds.',
    realWorld: 'AWS ALB/NLB, Google Cloud Load Balancing, nginx, HAProxy, Envoy.',
    pairsWith: 'Many identical app server instances behind it.',
  },
  pricing:
    'AWS Application Load Balancer: $0.0225/hour (~$16/month) plus $0.008 per LCU-hour (~$5.84 per LCU-month). One LCU covers 1 GB/hour processed, 25 new connections/s, 3,000 active connections or 1,000 rule evaluations/s, and you pay for whichever is highest. Small API requests are usually billed on bytes or new connections.',
  tradeoffs: {
    pros: ['Horizontal scaling of stateless services', 'Health checks give automatic failover'],
    cons: ['Another hop (~1ms)', 'A single LB node is a SPOF', 'Sticky sessions make scaling uneven'],
  },
  failureModes: ['node_down'],
  redundant: (cfg) => num(cfg, 'nodes', 1) >= 2,
  summary: (cfg) => `${num(cfg, 'nodes', 1)} node${num(cfg, 'nodes', 1) > 1 ? 's' : ''}`,
};
