import { admitByRho, limiting, queueingFactor, sumFlow } from '../engine/queueing';
import type {
  Config,
  ConfigField,
  Flow,
  Forward,
  Neighbor,
  PeekView,
  ProcessContext,
  RequestType,
  ResourceUse,
  Role,
} from '../engine/types';

export const MONTH_SEC = 2_628_000;

export const byRole = (out: Neighbor[], ...roles: Role[]): Neighbor[] => out.filter((n) => roles.includes(n.role));

export const num = (cfg: Config, key: string, fallback = 0): number => {
  const v = cfg[key];
  return typeof v === 'number' ? v : fallback;
};
export const bool = (cfg: Config, key: string): boolean => cfg[key] === true;
export const str = (cfg: Config, key: string, fallback = ''): string => {
  const v = cfg[key];
  return typeof v === 'string' ? v : fallback;
};

/** Load-balance `rate` of `type` across targets (exclusive choice). */
export function split(targets: Neighbor[], type: string, rate: number, weights?: number[]): Forward[] {
  if (targets.length === 0 || rate <= 0) return [];
  const w = weights ?? targets.map(() => 1);
  const total = w.reduce((a, b) => a + b, 0);
  if (total <= 0) return [];
  return targets.map((t, i) => ({ target: t.id, type, rate: (rate * w[i]) / total, mode: 'split' as const })).filter((f) => f.rate > 0);
}

/** Dependency calls: `k` expected calls per request, spread evenly across same-role targets. */
export function call(targets: Neighbor[], type: string, rate: number, k: number, optional = false): Forward[] {
  if (targets.length === 0 || rate <= 0 || k <= 0) return [];
  return targets.map((t) => ({ target: t.id, type, rate: (rate * k) / targets.length, mode: 'call' as const, optional }));
}

export function asyncTo(targets: Neighbor[], type: string, rate: number): Forward[] {
  if (targets.length === 0 || rate <= 0) return [];
  return targets.map((t) => ({ target: t.id, type, rate, mode: 'async' as const }));
}

/** Hottest-key share of a type given the partition key granularity. */
export function hotShare(t: RequestType, fine: boolean, boost = 0): number {
  const base = fine ? (t.fineHotKeyShare ?? (t.hotKeyShare ?? 0) / 10) : (t.hotKeyShare ?? 0);
  return Math.min(1, base + (fine ? boost / 10 : boost));
}

/** Fraction of load on the hottest of `n` partitions. */
export function hottestFraction(hot: number, n: number): number {
  if (n <= 1) return 1;
  return hot + (1 - hot) / n;
}

/**
 * Effective whole-node rho when only the hottest partition is overloaded:
 * the hot partition serves 1/rhoHot of its share, others are fine.
 */
export function hotShardRho(rhoHot: number, hotFrac: number, partitions: number): number {
  if (rhoHot <= 1) return rhoHot;
  const frac = partitions <= 1 ? 1 : hotFrac;
  const servedFrac = 1 - frac * (1 - 1 / rhoHot);
  return servedFrac > 0 ? 1 / servedFrac : Infinity;
}

export interface StandardOut {
  served: Flow;
  dropped: Flow;
  backlog: Flow;
  latencyMs: number;
  util: number;
  rho: number;
}

/** Shared admission + latency for most components. */
export function standard(
  demand: Flow,
  resources: ResourceUse[],
  ctx: ProcessContext,
  opts: { baseLatencyMs: number; parallelism: number; maxQueueSec: number; effectiveRho?: number },
): StandardOut {
  const { util } = limiting(resources);
  const rho = opts.effectiveRho ?? util;
  const adm = admitByRho(demand, rho, ctx.dt, opts.maxQueueSec);
  const latencyMs = opts.baseLatencyMs * ctx.runtime.mods.latencyMult * queueingFactor(Math.min(util, 0.98), opts.parallelism) + adm.queueWaitMs;
  return { served: adm.served, dropped: adm.dropped, backlog: adm.backlog, latencyMs, util, rho };
}

export const clsWeight: Record<string, number> = {
  read: 1,
  write: 1.5,
  static: 0.5,
  media: 3,
  upload: 4,
  realtime: 0.5,
};

export const bytesPerSec = (flow: Flow, types: Record<string, RequestType>): number => {
  let kb = 0;
  for (const k in flow) {
    const t = types[k];
    if (t) kb += flow[k] * (t.reqKB + t.respKB);
  }
  return kb; // KB/s
};

export const totalRps = sumFlow;

/** Egress to the internet in GB/month for flow received from the given roles. */
export function egressGB(fromRoles: Partial<Record<Role, Flow>>, roles: Role[], types: Record<string, RequestType>): number {
  let kbps = 0;
  for (const r of roles) {
    const f = fromRoles[r];
    if (!f) continue;
    for (const k in f) kbps += f[k] * (types[k]?.respKB ?? 0);
  }
  return (kbps * MONTH_SEC) / 1e6;
}

export const peekDown = (v: PeekView | undefined): boolean => !v || v.runtime.mods.down;

export const sizeField: ConfigField = {
  key: 'size',
  label: 'Instance size',
  type: 'select',
  options: [
    { value: 'small', label: 'Small (2 vCPU)' },
    { value: 'medium', label: 'Medium (4 vCPU)' },
    { value: 'large', label: 'Large (8 vCPU)' },
  ],
};

export const SIZE_CPU: Record<string, number> = { small: 1500, medium: 3000, large: 6000 };
export const SIZE_COST: Record<string, number> = { small: 35, medium: 70, large: 140 };

/**
 * Where an edge-tier node (client, DNS, WAF) sends a request type among its neighbors:
 * static content to a CDN if there is one, everything else to the first non-CDN entry.
 */
export function pickEntry(neighbors: Neighbor[], t: RequestType, roles: Role[]): Neighbor[] {
  const cdn = neighbors.filter((n) => n.role === 'cdn');
  const isStatic = (t.cls === 'static' || t.cls === 'media') && t.cdnCacheable !== false;
  const apiViaCdn = t.cacheable && t.cdnCacheable && cdn.some((c) => c.config.cacheApi === true);
  if (cdn.length && (isStatic || apiViaCdn)) return cdn;
  for (const r of roles) {
    const g = neighbors.filter((n) => n.role === r);
    if (g.length) return g;
  }
  return cdn;
}
