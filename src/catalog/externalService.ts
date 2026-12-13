import type { ComponentDefinition, Flow } from '../engine/types';
import { num, standard } from './common';

/** A third-party provider placed by the scenario (payment, SMS, email, maps…). */
export const externalService: ComponentDefinition = {
  kind: 'externalService',
  role: 'external',
  label: 'External Provider',
  category: 'External',
  icon: 'Plug',
  color: '#f97316',
  description: "A third-party API you don't control: it has its own rate limit, latency and outages.",
  defaults: { capacityRps: 5000, latencyMs: 200, errorRate: 0.001 },
  configSchema: [
    { key: 'capacityRps', label: 'Provider rate limit (rps)', type: 'number', min: 10, max: 10_000_000, help: 'Set by the provider contract.' },
    { key: 'latencyMs', label: 'Typical latency (ms)', type: 'number', min: 1, max: 30_000 },
    { key: 'errorRate', label: 'Baseline error rate', type: 'number', min: 0, max: 1, step: 0.001 },
  ],
  connectsTo: [],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const resources = [{ name: 'Provider rate limit', used: rps, capacity: num(cfg, 'capacityRps', 5000) * ctx.runtime.mods.capacityMult }];
    const st = standard(inflow, resources, ctx, { baseLatencyMs: num(cfg, 'latencyMs', 200), parallelism: 200, maxQueueSec: 0.2 });
    const events: string[] = [];
    if (ctx.runtime.mods.latencyMult > 2 || ctx.runtime.mods.capacityMult < 0.6) events.push('PROVIDER_DEGRADED');
    if (st.util > 1) events.push('PROVIDER_429');
    return {
      served: st.served,
      dropped: st.dropped,
      forwards: [],
      latencyMs: st.latencyMs,
      failProb: Math.min(1, num(cfg, 'errorRate', 0) + ctx.runtime.mods.errorRate),
      resources,
      instances: 1,
      events,
    };
  },
  cost: () => [],
  pricing:
    'A third-party provider bills you per call under its own contract. That cost is not counted in your infrastructure budget.',
  tradeoffs: {
    pros: ["Someone else's problem to run"],
    cons: ['Rate limits you cannot change', 'Outages you cannot fix', 'Timeouts are ambiguous: did it succeed?'],
  },
  failureModes: ['slow', 'node_down', 'provider_degraded'],
  redundant: () => true,
  summary: (cfg) => `${num(cfg, 'capacityRps', 0).toLocaleString('en-US')} rps · ${num(cfg, 'latencyMs', 0)}ms`,
};
