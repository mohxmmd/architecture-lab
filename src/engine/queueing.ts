import type { Flow, ResourceUse } from './types';

/**
 * Queueing delay multiplier using the Sakasegawa approximation for M/M/c:
 *   Wq ≈ S · ρ^(√(2(c+1)) − 1) / (c (1 − ρ))
 * Returns total latency / service time = 1 + Wq/S. Bounded for ρ → 1.
 */
export function queueingFactor(rho: number, parallelism: number): number {
  const c = Math.max(1, parallelism);
  const r = Math.min(Math.max(rho, 0), 0.98);
  const wq = Math.pow(r, Math.sqrt(2 * (c + 1)) - 1) / (c * (1 - r));
  return 1 + Math.min(wq, 50);
}

/** Lognormal sigma of a hop's latency: tail widens sharply as utilization approaches 1. */
export function tailSigma(rho: number): number {
  return 0.25 + 1.0 * Math.pow(Math.min(Math.max(rho, 0), 1), 6);
}

export const sumFlow = (f: Flow): number => {
  let s = 0;
  for (const k in f) s += f[k];
  return s;
};

export const scaleFlow = (f: Flow, k: number): Flow => {
  const out: Flow = {};
  for (const key in f) out[key] = f[key] * k;
  return out;
};

export const addFlow = (a: Flow, b: Flow): Flow => {
  const out: Flow = { ...a };
  for (const k in b) out[k] = (out[k] ?? 0) + b[k];
  return out;
};

export interface AdmissionResult {
  served: Flow;
  dropped: Flow;
  backlog: Flow;
  queueWaitMs: number;
}

/**
 * Admit `demand` (new inflow + carried backlog) into a node whose limiting resource is at
 * utilization `rho`. When rho > 1 only 1/rho is served this tick; the excess is kept in a
 * bounded queue holding at most `maxQueueSec` worth of served traffic (re-offered next tick as
 * a rate), and anything beyond the bound is dropped (errors / 503s).
 */
export function admitByRho(demand: Flow, rho: number, dt: number, maxQueueSec: number): AdmissionResult {
  if (!(rho > 1)) return { served: { ...demand }, dropped: {}, backlog: {}, queueWaitMs: 0 };
  const servedFrac = 1 / rho;
  const total = sumFlow(demand);
  const servedRate = total * servedFrac;
  const excessItems = total * (1 - servedFrac) * dt;
  const keepItems = Math.min(excessItems, servedRate * maxQueueSec);
  const keepFrac = excessItems > 0 ? keepItems / excessItems : 0;
  const served: Flow = {};
  const dropped: Flow = {};
  const backlog: Flow = {};
  for (const k in demand) {
    const d = demand[k];
    served[k] = d * servedFrac;
    const excess = d - served[k];
    backlog[k] = excess * keepFrac;
    dropped[k] = excess * (1 - keepFrac);
  }
  const queueWaitMs = servedRate > 0 ? (keepItems / servedRate) * 1000 : 0;
  return { served, dropped, backlog, queueWaitMs };
}

export function limiting(resources: ResourceUse[]): { util: number; name: string } {
  let util = 0;
  let name = '—';
  for (const r of resources) {
    if (r.info && r.used <= r.capacity) continue;
    const u = r.capacity > 0 ? r.used / r.capacity : r.used > 0 ? 10 : 0;
    if (u > util) {
      util = u;
      name = r.name;
    }
  }
  return { util, name };
}
