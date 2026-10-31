import type { Config, Flow, Forward, PeekView, ProcessContext, ProcessResult, RequestType, ResourceUse } from '../engine/types';
import { bool, byRole, bytesPerSec, call, clsWeight, hotShare, num, SIZE_CPU, standard, str } from './common';
import { cacheHitRatio } from './redis';

const NIC_KBPS = 1_250_000; // 10 Gbps per instance

/** CPU weight of one request of type t on a compute node. */
export function cpuWeight(t: RequestType | undefined, isWorker: boolean, cfg: Config, handsOff = false): number {
  if (!t) return 1;
  if (handsOff) return 0.5; // validate + publish to the queue
  let w = clsWeight[t.cls] ?? 1;
  if (isWorker) w *= t.processingCost ?? 1;
  const strategy = str(cfg, 'fanout', 'write');
  if (t.fanoutWrite && strategy !== 'read' && !(strategy === 'hybrid' && t.celebrity)) w += Math.min(t.fanoutWrite, 2000) * 0.01;
  if (t.fanoutRead && strategy === 'read') w += t.fanoutRead * 0.05;
  return w;
}

/** Requests/s a single instance can complete, limited by CPU and by threads blocked on downstream latency. */
export function perInstanceRate(view: PeekView, avgWeight: number): number {
  const cfg = view.node.config;
  const cpu = (SIZE_CPU[str(cfg, 'size', 'medium')] ?? 3000) * view.runtime.mods.capacityMult;
  const threads = view.node.kind === 'worker' ? num(cfg, 'concurrency', 50) : num(cfg, 'threads', 200);
  const downSec = Math.max(view.runtime.prevDownLatencyMs, 5) / 1000;
  return Math.min(cpu / Math.max(avgWeight, 0.1), threads / downSec);
}

/** Routes the work for served requests to data stores / queues / external services. */
export function doWork(served: Flow, ctx: ProcessContext, isWorker: boolean): Forward[] {
  const cfg = ctx.node.config;
  const out = ctx.out;
  const cache = byRole(out, 'cache');
  const db = byRole(out, 'db');
  const queue = byRole(out, 'queue');
  const storage = byRole(out, 'storage');
  const ext = byRole(out, 'external');
  const services = byRole(out, 'compute', 'lb', 'gateway');
  const search = byRole(out, 'search');
  const coord = byRole(out, 'coord');
  const idgen = byRole(out, 'idgen');
  const strategy = str(cfg, 'fanout', 'write');
  const forwards: Forward[] = [];
  const cacheView = cache.length ? ctx.peek(cache[0].id) : undefined;
  const cacheHit = (t: RequestType) => (cacheView ? cacheHitRatio(cacheView, t, ctx.scenario.workingSetGB) : 0);

  for (const id in served) {
    const r = served[id];
    const t = ctx.types[id];
    if (!t || r <= 0) continue;
    if (!isWorker && t.asyncOk && queue.length) {
      forwards.push(...call(queue, id, r, 1));
      continue;
    }
    if (services.length) forwards.push(...call(services, id, r, 1));
    if (t.needsId && idgen.length) forwards.push(...call(idgen, id, r, 1));
    if (t.needsLock) {
      // Acquire + release. Without a coordination service: a Redis lock, else a row lock in the database.
      if (coord.length) forwards.push(...call(coord, id, r, 2));
      else if (cache.length) forwards.push(...call(cache, id, r, 2));
      else if (db.length) forwards.push(...call(db, id, r, 1));
    }
    const dbOps = t.dbOps ?? 1;
    switch (t.cls) {
      case 'static':
      case 'media':
        if (storage.length) forwards.push(...call(storage, id, r, 1));
        else if (db.length) forwards.push(...call(db, id, r, 1)); // blobs stored in the database
        break;
      case 'upload':
        if (storage.length) forwards.push(...call(storage, id, r, isWorker ? 2 : 1));
        else if (db.length) forwards.push(...call(db, id, r, 1)); // blob in the database
        if (isWorker && db.length) forwards.push(...call(db, `${id}`, r, 0.2)); // metadata update
        break;
      case 'realtime':
        if (isWorker) {
          // Consumers batch persistence: one write per ~20 events (or ~100 into object storage).
          if (storage.length) forwards.push(...call(storage, id, r, 0.01));
          else if (db.length) forwards.push(...call(db, id, r, 0.05 * dbOps));
          break;
        }
        if (cache.length) forwards.push(...call(cache, id, r, 1)); // pub/sub publish / GEO update
        if (queue.length) forwards.push(...call(queue, id, r, 1));
        else if (db.length) forwards.push(...call(db, id, r, dbOps));
        break;
      case 'read': {
        if (t.search) {
          // A cacheable query (semantic cache) only searches on a miss.
          const miss = t.cacheable && cache.length ? 1 - cacheHit(t) : 1;
          if (t.cacheable && cache.length) forwards.push(...call(cache, id, r, 1, true));
          if (search.length) forwards.push(...call(search, id, r, miss));
          else if (db.length) forwards.push(...call(db, id, r, miss * (t.searchCost ?? 20)));
          break;
        }
        const local = bool(cfg, 'localCache') ? Math.min(0.9, 0.15 + 0.8 * hotShare(t, false)) : 0;
        let ops = dbOps;
        if (t.fanoutRead) {
          if (strategy === 'read') ops = dbOps * t.fanoutRead;
          else if (strategy === 'hybrid') ops = dbOps + 2;
        }
        const remaining = 1 - local;
        if (t.cacheable && cache.length) {
          const hit = cacheView ? cacheHitRatio(cacheView, t, ctx.scenario.workingSetGB) : 0;
          forwards.push(...call(cache, id, r, remaining, true));
          if (db.length) forwards.push(...call(db, id, r, remaining * (1 - hit) * ops));
        } else if (db.length) forwards.push(...call(db, id, r, remaining * ops));
        break;
      }
      case 'write': {
        if (db.length) forwards.push(...call(db, id, r, dbOps));
        if (t.indexed && search.length) forwards.push(...call(search, id, r, 1));
        if (t.cacheable && cache.length) forwards.push(...call(cache, id, r, 1, true)); // invalidate
        if (t.fanoutWrite) {
          const fan = strategy === 'read' ? 0 : strategy === 'hybrid' && t.celebrity ? 0 : t.fanoutWrite;
          if (fan > 0) {
            const tgt = cache.length ? cache : db;
            forwards.push(...call(tgt, id, r, fan));
          }
        }
        break;
      }
    }
    // A cached answer (e.g. a semantic cache for LLM calls) skips the external call.
    if (t.external && ext.length) forwards.push(...call(ext, id, r, t.cacheable && cache.length && t.cls === 'read' ? 1 - cacheHit(t) : 1));
  }
  return forwards;
}

/** Shared processing for app servers and workers. */
export function processCompute(inflow: Flow, ctx: ProcessContext, isWorker: boolean): ProcessResult {
  const cfg = ctx.node.config;
  const inst = Math.max(1, ctx.runtime.instances);
  const mods = ctx.runtime.mods;
  const cpuCap = (SIZE_CPU[str(cfg, 'size', 'medium')] ?? 3000) * inst * mods.capacityMult;
  let cpuUsed = 0;
  let rps = 0;
  const hasQueue = byRole(ctx.out, 'queue').length > 0;
  for (const id in inflow) {
    const t = ctx.types[id];
    cpuUsed += inflow[id] * cpuWeight(t, isWorker, cfg, !isWorker && hasQueue && !!t?.asyncOk);
    rps += inflow[id];
  }
  const threads = (isWorker ? num(cfg, 'concurrency', 50) : num(cfg, 'threads', 200)) * inst;
  const downSec = Math.max(ctx.runtime.prevDownLatencyMs, 5) / 1000;
  const concurrencyCap = threads / downSec;
  const resources: ResourceUse[] = [
    { name: 'CPU', used: cpuUsed, capacity: cpuCap },
    { name: isWorker ? 'Worker concurrency (slow downstream)' : 'Threads (blocked on downstream)', used: rps, capacity: concurrencyCap },
    { name: 'Network bandwidth', used: bytesPerSec(inflow, ctx.types), capacity: NIC_KBPS * inst },
  ];
  // Persistent connections (chat / WebSocket).
  let realtimeIn = 0;
  let realtimeClient = 0;
  for (const id in inflow) if (ctx.types[id]?.cls === 'realtime') realtimeIn += inflow[id];
  for (const id in ctx.clientFlow) if (ctx.types[id]?.cls === 'realtime') realtimeClient += ctx.clientFlow[id];
  const conns = !isWorker && realtimeClient > 0 ? ctx.scenario.concurrentConnections * Math.min(1, realtimeIn / realtimeClient) : 0;
  const connCap = inst * (bool(cfg, 'websocket') ? 100_000 : 10_000);
  if (conns > 0) resources.push({ name: 'Open connections', used: conns, capacity: connCap });

  const st = standard(inflow, resources, ctx, { baseLatencyMs: 4, parallelism: inst * 4, maxQueueSec: isWorker ? 5 : 1 });
  const forwards = doWork(st.served, ctx, isWorker);
  let failProb = mods.errorRate;
  const events: string[] = [];
  if (conns > connCap) {
    failProb += 1 - connCap / conns;
    events.push('CONN_LIMIT');
  }
  if (mods.badDeploy) events.push('BAD_DEPLOY');
  if (mods.oomKills) events.push('OOMKILLED');
  else if (mods.leak > 0.25) events.push('GC_PRESSURE');
  if (resources[1].used > resources[1].capacity * 0.95) events.push('THREADS_EXHAUSTED');
  return {
    served: st.served,
    dropped: st.dropped,
    backlog: st.backlog,
    forwards,
    latencyMs: st.latencyMs,
    failProb: Math.min(1, failProb),
    resources,
    instances: inst,
    extra: { connections: conns, threadsBusyPct: Math.min(1, rps / Math.max(concurrencyCap, 1)), leak: mods.leak },
    events,
  };
}
