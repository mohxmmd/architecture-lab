import type { ComponentDefinition, Flow } from '../engine/types';
import { num, standard, str } from './common';
import { computePrice } from './pricing';

export const idGenerator: ComponentDefinition = {
  kind: 'idGenerator',
  role: 'idgen',
  label: 'ID Generator',
  category: 'Coordination',
  icon: 'Hash',
  color: '#a3a3a3',
  description: 'Hands out unique ids across shards and services. Snowflake ids (timestamp + machine + sequence) need no coordination; a ticket server is one central counter.',
  defaults: { mode: 'snowflake', nodes: 2 },
  configSchema: [
    {
      key: 'mode',
      label: 'Scheme',
      type: 'select',
      options: [
        { value: 'snowflake', label: 'Snowflake (time + worker id + sequence)' },
        { value: 'ticket', label: 'Ticket server (central DB counter)' },
      ],
    },
    { key: 'nodes', label: 'Nodes', type: 'number', min: 1, max: 32, help: 'Snowflake: each node needs a unique worker id. Ticket: odd/even counters on two nodes.' },
  ],
  connectsTo: [],
  instances: (cfg) => num(cfg, 'nodes', 1),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const nodes = num(cfg, 'nodes', 1);
    const ticket = str(cfg, 'mode') === 'ticket';
    let ids = 0;
    for (const id in inflow) ids += inflow[id];
    // Snowflake: 4,096 ids per millisecond per worker. Ticket: one database round trip per id.
    const cap = (ticket ? 5_000 : 4_096_000) * nodes * ctx.runtime.mods.capacityMult;
    const resources = [{ name: ticket ? 'Counter updates' : 'Sequence space', used: ids, capacity: cap }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: ticket ? 3 : 0.3, parallelism: nodes * 4, maxQueueSec: 0.2 });
    return { served: st.served, dropped: st.dropped, backlog: st.backlog, forwards: [], latencyMs: st.latencyMs, resources, instances: nodes };
  },
  cost(cfg, u) {
    const p = computePrice((str(cfg, 'mode') === 'ticket' ? 120 : 35) * num(cfg, 'nodes', 1), u.pricingModel);
    return [{ label: `ID nodes ×${num(cfg, 'nodes', 1)}${p.note}`, usd: p.usd }];
  },
  pricing:
    'A tiny service: Snowflake-style generators on small instances (~$35 each), or a ticket server backed by a database (~$120 per node).',
  tradeoffs: {
    pros: ['Unique 64-bit ids without a central bottleneck (Snowflake)', 'Roughly time-ordered: good index locality and pagination'],
    cons: ['Clock rollback can duplicate ids: refuse to issue until the clock catches up', 'Worker ids must be unique (often assigned via ZooKeeper)', 'Ticket servers are simple but a bottleneck and a SPOF', 'Ids leak creation time and volume'],
  },
  failureModes: ['node_down', 'slow'],
  redundant: (cfg) => num(cfg, 'nodes', 1) >= 2,
  summary: (cfg) => `${str(cfg, 'mode', 'snowflake')} ×${num(cfg, 'nodes', 1)}`,
};
