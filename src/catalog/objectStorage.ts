import type { ComponentDefinition, Flow, Forward } from '../engine/types';
import { asyncTo, byRole, egressGB, MONTH_SEC, standard } from './common';
import { fmtTB, INTERNET_EGRESS, tiered } from './pricing';

const CAPACITY = 1_000_000;
const TRANSFER_KB_PER_MS = 100; // ~100 MB/s per stream

export const objectStorage: ComponentDefinition = {
  kind: 'objectStorage',
  role: 'storage',
  label: 'Object Storage',
  category: 'Storage',
  icon: 'Archive',
  color: '#14b8a6',
  description: 'S3-style blob storage: practically unlimited, durable, cheap per GB. Higher latency; internet egress is expensive.',
  defaults: {},
  configSchema: [],
  connectsTo: ['queue'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const resources = [{ name: 'Request rate', used: rps, capacity: CAPACITY * ctx.runtime.mods.capacityMult }];
    let kb = 0;
    for (const id in inflow) {
      const t = ctx.types[id];
      if (t) kb += inflow[id] * (t.cls === 'upload' ? t.reqKB : t.respKB);
    }
    const avgKB = rps > 0 ? kb / rps : 0;
    const st = standard(inflow, resources, ctx, { baseLatencyMs: 30 + avgKB / TRANSFER_KB_PER_MS, parallelism: 1000, maxQueueSec: 0.5 });
    // Event notifications: new uploads are published to a queue for async processing.
    const queue = byRole(ctx.out, 'queue');
    const forwards: Forward[] = [];
    for (const id in st.served) if (ctx.types[id]?.cls === 'upload') forwards.push(...asyncTo(queue, id, st.served[id]));
    return { served: st.served, dropped: st.dropped, backlog: st.backlog, forwards, latencyMs: st.latencyMs, resources, instances: 1 };
  },
  cost(_cfg, u) {
    let gets = 0;
    let puts = 0;
    for (const k in u.avgFlow) {
      if (u.types[k]?.cls === 'upload') puts += u.avgFlow[k];
      else gets += u.avgFlow[k];
    }
    const egress = egressGB(u.fromRoles, ['client', 'compute', 'lb', 'gateway'], u.types);
    const lines = [
      { label: `Storage ${Math.round(u.scenario.storageGB).toLocaleString('en-US')} GB`, usd: u.scenario.storageGB * 0.023 },
      { label: 'GET requests', usd: ((gets * MONTH_SEC) / 1e6) * 0.4 },
      { label: 'PUT requests', usd: ((puts * MONTH_SEC) / 1e6) * 5 },
    ];
    if (egress > 1) lines.push({ label: `Egress to internet (${fmtTB(egress)})`, usd: tiered(egress, INTERNET_EGRESS) });
    return lines;
  },
  learn: {
    why: 'Files such as images, videos and HTML do not belong in a database or on a server disk. Object storage keeps them durably and cheaply.',
    scaling: 'Practically unlimited capacity and high request rates, with no servers to manage. Pay per GB stored, per request and per GB sent.',
    realWorld: 'Amazon S3, Google Cloud Storage, Azure Blob Storage, Cloudflare R2.',
    pairsWith: 'A CDN in front to serve files close to users, and queue events to process new uploads.',
  },
  pricing:
    'Amazon S3 Standard: $0.023/GB-month (first 50 TB), $0.0004 per 1,000 GETs, $0.005 per 1,000 PUTs, and internet egress from $0.09/GB. Transfer from S3 to CloudFront is free, which is one reason a bucket makes a cheap CDN origin.',
  tradeoffs: {
    pros: ['Practically unlimited scale', '11 nines durability', 'Cheap per GB', 'Presigned URLs: clients upload directly'],
    cons: ['~30ms+ latency', 'Internet egress is expensive (front it with a CDN)', 'Not a database: no queries'],
  },
  failureModes: ['slow'],
  redundant: () => true,
  summary: () => 'S3-style',
};
