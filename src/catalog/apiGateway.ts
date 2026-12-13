import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { bool, byRole, call, MONTH_SEC, num, split, standard, str } from './common';
import { API_GATEWAY_PER_M, tiered } from './pricing';
import { balanceWeights } from './loadBalancer';

const PER_NODE = 20_000;

export const apiGateway: ComponentDefinition = {
  kind: 'apiGateway',
  role: 'gateway',
  label: 'API Gateway',
  category: 'Networking',
  icon: 'ShieldCheck',
  color: '#a855f7',
  description: 'Single front door for APIs: authentication, rate limiting, tenant quotas and routing.',
  defaults: { mode: 'self_hosted', nodes: 2, auth: true, rateLimiting: 'off', tenantQuotas: false },
  configSchema: [
    {
      key: 'mode',
      label: 'Deployment',
      type: 'select',
      options: [
        { value: 'self_hosted', label: 'Self-hosted (Kong/Envoy): $150/node' },
        { value: 'managed', label: 'Managed: $3.50 per million requests' },
      ],
      help: 'Managed scales automatically but per-request pricing explodes at high RPS.',
    },
    { key: 'nodes', label: 'Gateway nodes (self-hosted)', type: 'number', min: 1, max: 50, help: '20K rps per node.' },
    { key: 'auth', label: 'Authentication (JWT/OAuth)', type: 'boolean' },
    {
      key: 'rateLimiting',
      label: 'Rate limiting',
      type: 'select',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'local', label: 'Local (per gateway node)' },
        { value: 'distributed', label: 'Distributed (shared counters in Redis)' },
      ],
      help: 'Local counters let abusers through N× (one bucket per node). Distributed needs a Redis neighbor.',
    },
    { key: 'tenantQuotas', label: 'Per-tenant quotas', type: 'boolean', help: 'Cap each tenant at ~2× its normal share (noisy-neighbor isolation).' },
  ],
  connectsTo: ['compute', 'lb', 'cache'],
  instances: (cfg) => (str(cfg, 'mode') === 'managed' ? 1 : num(cfg, 'nodes', 1)),
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const managed = str(cfg, 'mode') === 'managed';
    const nodes = managed ? 1 : num(cfg, 'nodes', 1);
    const cache = byRole(ctx.out, 'cache');
    const rl = str(cfg, 'rateLimiting', 'off');
    const distributed = rl === 'distributed' && cache.length > 0;
    const blocked: Flow = {};
    const allowed: Flow = {};
    // Baseline for quotas: legit non-tenant traffic emitted by clients.
    let legitNonTenant = 0;
    for (const k in ctx.clientFlow) {
      const t = ctx.types[k];
      if (t && !t.malicious && !t.tenant) legitNonTenant += ctx.clientFlow[k];
    }
    for (const id in inflow) {
      const t = ctx.types[id];
      let rate = inflow[id];
      if (t?.malicious && rl !== 'off') {
        const blockFrac = distributed ? 0.99 : 0.7;
        blocked[id] = rate * blockFrac;
        rate -= blocked[id];
      }
      if (t?.tenant && bool(cfg, 'tenantQuotas')) {
        // Each self-hosted node counts on its own unless counters are shared (Redis) or the gateway is managed,
        // so with local counters a tenant spread over N nodes gets up to N× its quota.
        const exact = managed || distributed;
        const quota = ((legitNonTenant * t.share) / Math.max(0.01, 1 - t.share)) * 2 * (exact ? 1 : nodes);
        if (rate > quota) {
          blocked[id] = (blocked[id] ?? 0) + (rate - quota);
          rate = quota;
        }
      }
      allowed[id] = rate;
    }
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const cap = managed ? 10_000_000 : PER_NODE * nodes * ctx.runtime.mods.capacityMult;
    const resources = [{ name: 'Gateway CPU', used: rps, capacity: cap }];
    const st = standard(allowed, resources, ctx, {
      baseLatencyMs: 3 + (bool(cfg, 'auth') ? 2 : 0) + (distributed ? 1 : 0),
      parallelism: nodes * 8,
      maxQueueSec: 0.5,
    });
    const targets = byRole(ctx.out, 'lb', 'compute');
    const weights = balanceWeights(targets, ctx, true, false);
    const forwards: Forward[] = [];
    const dropped: Flow = { ...st.dropped };
    for (const id in st.served) {
      const r = st.served[id];
      if (distributed) forwards.push(...call(cache, id, r, 1, true)); // counter INCR per request
      if (weights.some((w) => w > 0)) forwards.push(...split(targets, id, r, weights));
      else dropped[id] = (dropped[id] ?? 0) + r;
    }
    const totalBlocked = Object.values(blocked).reduce((a, b) => a + b, 0);
    return {
      served: st.served,
      dropped,
      blocked,
      backlog: st.backlog,
      forwards,
      latencyMs: st.latencyMs,
      resources,
      instances: nodes,
      extra: { blockedRps: totalBlocked },
      events: totalBlocked > 0 ? ['RATE_LIMITED'] : [],
    };
  },
  cost(cfg, u) {
    if (str(cfg, 'mode') === 'managed') {
      const rps = Object.values(u.avgFlow).reduce((a, b) => a + b, 0);
      return [{ label: 'Managed gateway requests', usd: tiered((rps * MONTH_SEC) / 1e6, API_GATEWAY_PER_M) }];
    }
    return [{ label: 'Gateway nodes', usd: 150 * num(cfg, 'nodes', 1) }];
  },
  pricing:
    'Managed: Amazon API Gateway REST APIs cost $3.50 per million requests for the first 333M a month, falling to $1.51/M beyond 20B (HTTP APIs are $1.00/M). Self-hosted (Kong, Envoy): ~$150 per node for the VM, not counting the time to run it.',
  tradeoffs: {
    pros: ['Central auth, rate limiting and quotas', 'Hides internal topology', 'Protects backends from abuse'],
    cons: ['Extra hop and latency', 'Managed pricing per request is very expensive at high RPS', 'Local rate limiting is imprecise across nodes'],
  },
  failureModes: ['node_down'],
  redundant: (cfg) => str(cfg, 'mode') === 'managed' || num(cfg, 'nodes', 1) >= 2,
  summary: (cfg) =>
    `${str(cfg, 'mode') === 'managed' ? 'managed' : `${num(cfg, 'nodes', 1)} nodes`}${str(cfg, 'rateLimiting') !== 'off' ? ` · RL ${str(cfg, 'rateLimiting')}` : ''}`,
};
