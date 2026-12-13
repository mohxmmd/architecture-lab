import { DEFAULT_REGION, regionOf } from '../engine/regions';
import type { ComponentDefinition, Flow, Forward, Neighbor, Role } from '../engine/types';
import { bool, MONTH_SEC, num, pickEntry, split, str } from './common';

const ENTRY: Role[] = ['waf', 'gateway', 'lb', 'compute'];
/** Health checks every 10 s, 3 failures to mark unhealthy. */
const DETECT_SEC = 30;
/** Share of requests that need a fresh lookup (most hit the client / resolver cache). */
const LOOKUP_SHARE = 0.02;

export const dns: ComponentDefinition = {
  kind: 'dns',
  role: 'dns',
  label: 'DNS',
  category: 'Edge',
  icon: 'Signpost',
  color: '#94a3b8',
  description: 'Resolves your domain to entry points (CDN, WAF, load balancers). Not a proxy: clients cache answers for the TTL, so changes and failovers take effect gradually.',
  defaults: { routing: 'failover', ttlSec: 60, healthChecks: true, secondaryProvider: false },
  configSchema: [
    {
      key: 'routing',
      label: 'Routing policy',
      type: 'select',
      options: [
        { value: 'simple', label: 'Simple (all records, clients pick one)' },
        { value: 'failover', label: 'Failover (first target primary, others standby)' },
        { value: 'latency', label: 'Latency-based (users go to their nearest region)' },
      ],
      help: 'Failover: the first connected non-CDN target is the primary. Latency: each user region goes to a target in the same region.',
    },
    { key: 'ttlSec', label: 'TTL (seconds)', type: 'number', min: 5, max: 86_400, help: 'How long clients and resolvers cache an answer. Failover completes only after cached answers expire.' },
    { key: 'healthChecks', label: 'Health checks', type: 'boolean', help: 'Detect a dead primary (~30 s) and start answering with the standby.' },
    { key: 'secondaryProvider', label: 'Secondary DNS provider', type: 'boolean', help: 'Survives an outage of the DNS provider itself.' },
  ],
  connectsTo: ['cdn', 'waf', 'gateway', 'lb', 'compute'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const state = ctx.runtime.state;
    const routing = str(cfg, 'routing', 'failover');
    const checks = bool(cfg, 'healthChecks');
    const ttl = Math.max(1, num(cfg, 'ttlSec', 60));
    const targets = ctx.out.filter((n) => n.role !== 'cdn');
    const regionOfTarget = (id: string) => regionOf(ctx.peek(id)?.node);
    // Per target: share of its users already sent elsewhere. Moves only after detection, at the speed caches expire.
    const moved: Record<string, number> = {};
    for (const t of targets) {
      const down = ctx.peek(t.id)?.runtime.mods.down ?? false;
      const key = `downFor:${t.id}`;
      // Health checks have to fail several times in a row; that clock only runs while they are enabled.
      if (down && checks) state[key] = (state[key] ?? 0) + ctx.dt;
      else if (!down) state[key] = 0;
      const detected = checks && routing !== 'simple' && (state[key] ?? 0) >= DETECT_SEC;
      const prev = state[`moved:${t.id}`] ?? 0;
      const goal = detected ? 1 : down ? prev : 0;
      const step = ctx.dt / ttl;
      moved[t.id] = goal > prev ? Math.min(goal, prev + step) : Math.max(goal, prev - step);
      state[`moved:${t.id}`] = moved[t.id];
    }
    // Where each user region is sent before health is considered.
    const users = ctx.scenario.userRegions ?? { [DEFAULT_REGION]: 1 };
    const flow: Record<string, Record<string, number>> = {};
    for (const [u, share] of Object.entries(users)) {
      flow[u] = {};
      if (!targets.length) continue;
      let base: Neighbor[];
      if (routing === 'simple') base = targets;
      else if (routing === 'latency') base = [targets.find((t) => regionOfTarget(t.id) === u) ?? targets[0]];
      else base = [targets[0]];
      for (const t of base) flow[u][t.id] = (flow[u][t.id] ?? 0) + share / base.length;
      // Users of a target that DNS stopped answering with go to the healthy targets (nearest first).
      const healthy = targets.filter((t) => (moved[t.id] ?? 0) === 0);
      for (const t of base) {
        const out = flow[u][t.id] * (moved[t.id] ?? 0);
        if (out <= 0 || !healthy.length) continue;
        flow[u][t.id] -= out;
        const near = healthy.filter((h) => regionOfTarget(h.id) === u);
        const dest = near.length ? near : healthy;
        for (const h of dest) flow[u][h.id] = (flow[u][h.id] ?? 0) + out / dest.length;
      }
    }
    const weight: Record<string, number> = {};
    for (const t of targets) {
      let total = 0;
      let remote = 0;
      for (const u in flow) {
        const f = flow[u][t.id] ?? 0;
        total += f;
        if (u !== regionOfTarget(t.id)) remote += f;
      }
      weight[t.id] = total;
      state[`remote:${t.id}`] = total > 0 ? remote / total : 0;
    }
    const forwards: Forward[] = [];
    const dropped: Flow = {};
    for (const id in inflow) {
      const t = ctx.types[id];
      const r = inflow[id];
      if (!t || r <= 0) continue;
      const entry = pickEntry(ctx.out, t, ENTRY);
      if (!entry.length) {
        dropped[id] = r;
        continue;
      }
      if (entry.some((e) => e.role === 'cdn')) forwards.push(...split(entry, id, r));
      else forwards.push(...split(targets, id, r, targets.map((x) => weight[x.id] ?? 0)));
    }
    const primaryMoved = targets.length ? (moved[targets[0].id] ?? 0) : 0;
    return {
      served: inflow,
      dropped,
      forwards,
      latencyMs: 20 * LOOKUP_SHARE,
      resources: [],
      instances: 1,
      extra: { standbyShare: primaryMoved, lookupsPerSec: Object.values(inflow).reduce((a, b) => a + b, 0) * LOOKUP_SHARE },
      events: Object.values(moved).some((m) => m > 0 && m < 1) ? ['DNS_FAILOVER'] : [],
    };
  },
  cost(cfg, u) {
    const rps = Object.values(u.avgFlow).reduce((a, b) => a + b, 0);
    const queries = ((rps * LOOKUP_SHARE * MONTH_SEC) / 1e6) * 0.4;
    const lines = [{ label: 'Hosted zone + queries', usd: 0.5 + queries }];
    if (bool(cfg, 'healthChecks')) lines.push({ label: 'Health checks', usd: 2 });
    if (bool(cfg, 'secondaryProvider')) lines.push({ label: 'Secondary DNS provider', usd: 50 + queries });
    return lines;
  },
  pricing:
    'Amazon Route 53: $0.50 per hosted zone per month, $0.40 per million standard queries ($0.60 for latency-based routing), $0.50–0.75 per health check per month.',
  tradeoffs: {
    pros: ['Global entry point: send users to the right region', 'Health-checked failover between regions', 'Cheap and massively scaled'],
    cons: ['Failover is slow: detection plus TTL caching', 'Some resolvers ignore low TTLs', 'A DNS provider outage takes everything down unless you use two'],
  },
  failureModes: ['node_down'],
  redundant: (cfg) => bool(cfg, 'secondaryProvider'),
  summary: (cfg) => `${str(cfg, 'routing', 'failover')} · TTL ${num(cfg, 'ttlSec', 60)}s${bool(cfg, 'healthChecks') ? ' · checks' : ''}`,
};
