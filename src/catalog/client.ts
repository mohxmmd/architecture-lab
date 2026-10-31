import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { byRole, split } from './common';

/** Traffic source. Routes each request type to the best entry point it is connected to. */
export const client: ComponentDefinition = {
  kind: 'client',
  role: 'client',
  label: 'Clients',
  category: 'Edge',
  icon: 'Users',
  color: '#64748b',
  description: 'Browsers and mobile apps. Emits the traffic you configure. Retry policy lives on its outgoing edges.',
  defaults: {},
  configSchema: [],
  connectsTo: ['dns', 'waf', 'cdn', 'lb', 'gateway', 'compute', 'storage', 'db', 'cache'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const forwards: Forward[] = [];
    const latencyByType: Record<string, number> = {};
    const cdn = byRole(ctx.out, 'cdn');
    const storage = byRole(ctx.out, 'storage');
    // DNS (and a WAF in front of everything) take all traffic, including static content.
    const front = byRole(ctx.out, 'dns').length ? byRole(ctx.out, 'dns') : byRole(ctx.out, 'waf');
    const entryGroups = [front, byRole(ctx.out, 'gateway'), byRole(ctx.out, 'lb'), byRole(ctx.out, 'compute'), cdn, byRole(ctx.out, 'db', 'cache')];
    const entry = entryGroups.find((g) => g.length > 0) ?? [];
    const dropped: Flow = {};
    for (const id in inflow) {
      const rate = inflow[id];
      const t = ctx.types[id];
      if (!t || rate <= 0) continue;
      let targets = entry;
      if (front.length) targets = front;
      else if ((t.cls === 'static' || t.cls === 'media') && t.cdnCacheable !== false && cdn.length) targets = cdn;
      else if (t.cls === 'upload' && storage.length) targets = storage; // presigned direct upload
      else if ((t.cls === 'static' || t.cls === 'media') && t.cdnCacheable !== false && storage.length) targets = storage; // public bucket, no CDN
      else if (t.cacheable && t.cdnCacheable && cdn.length && cdn.some((c) => c.config.cacheApi === true)) targets = cdn;
      latencyByType[id] = targets === cdn ? 4 : ctx.scenario.clientRttMs;
      if (targets.length === 0) {
        dropped[id] = rate;
        continue;
      }
      forwards.push(...split(targets, id, rate));
    }
    return {
      served: inflow,
      dropped,
      forwards,
      latencyMs: ctx.scenario.clientRttMs,
      latencyByType,
      resources: [],
      instances: 1,
    };
  },
  cost: () => [],
  tradeoffs: { pros: ['Source of all traffic'], cons: ['Clients retry: aggressive client retries can amplify an outage'] },
  failureModes: ['traffic_spike', 'malicious_burst', 'noisy_neighbor', 'reconnect_storm', 'celebrity_post'],
  redundant: () => true,
};
