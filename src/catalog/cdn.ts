import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { bool, byRole, call, MONTH_SEC, num, standard } from './common';
import { CDN_EGRESS, CDN_PER_M_REQUESTS, fmtTB, tiered } from './pricing';

const EDGE_CAPACITY = 50_000_000;

export const cdn: ComponentDefinition = {
  kind: 'cdn',
  role: 'cdn',
  label: 'CDN',
  category: 'Edge',
  icon: 'Globe',
  color: '#0ea5e9',
  description: 'Edge caches close to users. Serves static and media bytes without touching your origin.',
  defaults: { hitRatio: 0.9, originShield: false, cacheApi: false },
  configSchema: [
    { key: 'hitRatio', label: 'Target hit ratio', type: 'number', min: 0, max: 0.99, step: 0.01, help: 'Bounded by how cacheable the content is (long tail).' },
    { key: 'originShield', label: 'Origin shield', type: 'boolean', help: 'A mid-tier cache that collapses misses from all edges: ~75% fewer origin requests.' },
    { key: 'cacheApi', label: 'Cache API responses', type: 'boolean', help: 'Cache cacheable GET API responses at the edge (staleness!).' },
  ],
  connectsTo: ['storage', 'lb', 'gateway', 'compute', 'waf'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const warm = ctx.runtime.mods.warmness;
    const storage = byRole(ctx.out, 'storage');
    const dynamic = [byRole(ctx.out, 'gateway'), byRole(ctx.out, 'lb'), byRole(ctx.out, 'compute')].find((g) => g.length) ?? [];
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const st = standard(inflow, [{ name: 'Edge capacity', used: rps, capacity: EDGE_CAPACITY * ctx.runtime.mods.capacityMult }], ctx, {
      baseLatencyMs: 8,
      parallelism: 1000,
      maxQueueSec: 0.2,
    });
    const forwards: Forward[] = [];
    const dropped: Flow = { ...st.dropped };
    let hitWeighted = 0;
    let cacheableRps = 0;
    for (const id in st.served) {
      const rate = st.served[id];
      const t = ctx.types[id];
      if (!t || rate <= 0) continue;
      const edgeCacheable = ((t.cls === 'static' || t.cls === 'media') && t.cdnCacheable !== false) || (bool(cfg, 'cacheApi') && !!t.cacheable && t.cls === 'read');
      const origin = (t.cls === 'static' || t.cls === 'media' || t.cls === 'upload') && storage.length ? storage : dynamic.length ? dynamic : storage;
      if (edgeCacheable) {
        const hit = Math.min(num(cfg, 'hitRatio', 0.9), t.cdnMaxHit ?? 0.98) * warm;
        hitWeighted += hit * rate;
        cacheableRps += rate;
        const missK = (1 - hit) * (bool(cfg, 'originShield') ? 0.25 : 1);
        if (origin.length) forwards.push(...call(origin, id, rate, missK));
        else dropped[id] = (dropped[id] ?? 0) + rate * missK;
      } else if (origin.length) {
        forwards.push(...call(origin, id, rate, 1));
      } else dropped[id] = (dropped[id] ?? 0) + rate;
    }
    const hitRatio = cacheableRps > 0 ? hitWeighted / cacheableRps : 0;
    return {
      served: st.served,
      dropped,
      forwards,
      latencyMs: st.latencyMs,
      resources: [{ name: 'Edge capacity', used: rps, capacity: EDGE_CAPACITY }],
      instances: 1,
      extra: { hitRatio },
      events: hitRatio < 0.6 && cacheableRps > 0 ? ['CDN_LOW_HIT'] : [],
    };
  },
  cost(cfg, u) {
    let kbps = 0;
    let rps = 0;
    for (const k in u.avgFlow) {
      rps += u.avgFlow[k];
      kbps += u.avgFlow[k] * (u.types[k]?.respKB ?? 0);
    }
    const gb = (kbps * MONTH_SEC) / 1e6;
    const lines = [
      { label: `CDN egress (${fmtTB(gb)})`, usd: tiered(gb, CDN_EGRESS) },
      { label: 'CDN requests', usd: ((rps * MONTH_SEC) / 1e6) * CDN_PER_M_REQUESTS },
    ];
    if (bool(cfg, 'originShield')) lines.push({ label: 'Origin shield', usd: 200 });
    return lines;
  },
  learn: {
    why: 'Users far from your data center pay the round trip on every request. A CDN keeps copies of files at edges a few milliseconds from them.',
    scaling: 'Scales automatically with hundreds of edge locations. The hit ratio decides how much traffic still reaches your origin.',
    realWorld: 'Cloudflare, Amazon CloudFront, Fastly, Akamai.',
    pairsWith: 'Object storage (or your servers) as the origin that serves cache misses.',
  },
  pricing:
    'Amazon CloudFront list price (US/Europe): $0.085/GB for the first 10 TB a month, falling step by step to $0.02/GB beyond 5 PB, plus $0.01 per 10,000 HTTPS requests. Origin Shield adds a small per-request fee (modeled as a flat $200). Cloudflare and others sell flat-rate plans, and large customers negotiate committed-use discounts.',
  tradeoffs: {
    pros: ['Serves cacheable bytes near users (low latency)', 'Absorbs flash crowds', 'Cuts origin egress cost'],
    cons: ['Invalidation is hard', 'Dynamic/personalized content does not cache', 'Cold cache after purge sends a wave to origin'],
  },
  failureModes: ['cache_flush'],
  redundant: () => true,
  summary: (cfg) => `hit ${Math.round(num(cfg, 'hitRatio', 0.9) * 100)}%${bool(cfg, 'originShield') ? ' · shield' : ''}`,
};
