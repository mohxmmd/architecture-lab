import { cloudCostFactor } from './clouds';
import { FAILURES } from './failures';
import { limiting, tailSigma } from './queueing';
import { regionOf, remoteRtt, rttMs } from './regions';
import { lognormalTail, Rng } from './rng';
import type {
  ActiveFailure,
  ComponentDefinition,
  CostLine,
  Design,
  EdgeMetrics,
  EdgeSpec,
  Flow,
  Forward,
  Health,
  Neighbor,
  NodeMetrics,
  NodeRuntime,
  NodeSpec,
  ProcessContext,
  ProcessResult,
  RequestType,
  Role,
  SimFrame,
  SimScenarioContext,
  Trace,
  TraceSpan,
} from './types';
import { neutralMods } from './types';

export const DT = 0.1;
const MONTH_SEC = 2_628_000;
const SAMPLES_PER_TICK = 240;
const SAMPLE_WINDOW_TICKS = 5;
const MAX_DEPTH = 14;

export type Registry = (kind: string) => ComponentDefinition;

export interface SimOptions {
  design: Design;
  types: RequestType[];
  traffic: (t: number) => number;
  scenario: SimScenarioContext;
  registry: Registry;
  seed?: number;
  /** Extra client traffic derived from the design (e.g. polling when WebSockets are not used). */
  extraTraffic?: (design: Design, baseRps: number) => Flow;
  /** Monte-Carlo samples per tick for latency percentiles (lower = faster headless runs). */
  samples?: number;
}

interface EdgeRuntime {
  breaker: 'closed' | 'open' | 'half_open';
  errAvg: number;
  openUntil: number;
}

interface CallInfo {
  target: string;
  k: number;
  optional: boolean;
  edge: EdgeSpec;
}

interface Hop {
  own: number;
  sigma: number;
  fail: number;
  splits: { target: string; w: number; edge: EdgeSpec }[];
  calls: CallInfo[];
}

interface Sample {
  lat: number;
  err: boolean;
}

const get = (m: Map<string, Flow>, id: string): Flow => {
  let f = m.get(id);
  if (!f) {
    f = {};
    m.set(id, f);
  }
  return f;
};
const add = (f: Flow, k: string, v: number) => {
  f[k] = (f[k] ?? 0) + v;
};

export class Simulator {
  t = 0;
  tick = 0;
  design!: Design;
  types: Record<string, RequestType>;
  typeList: RequestType[];
  traffic: (t: number) => number;
  scenario: SimScenarioContext;
  lastTraces: Trace[] = [];
  lastFrame?: SimFrame;

  private registry: Registry;
  private extraTraffic?: SimOptions['extraTraffic'];
  private rng: Rng;
  private runtime = new Map<string, NodeRuntime>();
  private edgeRt = new Map<string, EdgeRuntime>();
  private failures: ActiveFailure[] = [];
  private retryBuf = new Map<number, Map<string, { flow: Flow; retried: Flow }>>();
  private order: string[] = [];
  private nodeById = new Map<string, NodeSpec>();
  private defById = new Map<string, ComponentDefinition>();
  private outMap = new Map<string, Neighbor[]>();
  private inMap = new Map<string, EdgeSpec[]>();
  private edgeByPair = new Map<string, EdgeSpec>();
  private lastMetrics: Record<string, NodeMetrics> = {};
  private prevS: Record<string, Record<string, number>> = {};
  private prevL: Record<string, Record<string, number>> = {};
  private prevSig: Record<string, Record<string, number>> = {};
  private sampleRing: number[][] = [];
  private usage = new Map<string, { flow: Flow; served: Flow; fromRoles: Partial<Record<Role, Flow>>; inst: number }>();
  /** Seconds each `needsWorker` type has gone unprocessed by any worker. */
  private unprocessedSec: Record<string, number> = {};
  private legitEma = 0;
  private cost = 0;
  private failureSeq = 0;
  private samplesPerTick: number;

  constructor(opts: SimOptions) {
    this.registry = opts.registry;
    this.typeList = opts.types;
    this.types = Object.fromEntries(opts.types.map((t) => [t.id, t]));
    this.traffic = opts.traffic;
    this.scenario = opts.scenario;
    this.extraTraffic = opts.extraTraffic;
    this.rng = new Rng(opts.seed ?? 42);
    this.samplesPerTick = opts.samples ?? SAMPLES_PER_TICK;
    this.setDesign(opts.design);
  }

  // ---------- Design & failures ----------

  /** Replaces the request mix of a running simulation (runtime state and failures are kept). */
  setTypes(types: RequestType[]): void {
    this.typeList = types;
    this.types = Object.fromEntries(types.map((t) => [t.id, t]));
  }

  setDesign(design: Design): void {
    this.design = design;
    this.nodeById.clear();
    this.defById.clear();
    this.outMap.clear();
    this.inMap.clear();
    this.edgeByPair.clear();
    for (const n of design.nodes) {
      this.nodeById.set(n.id, n);
      this.defById.set(n.id, this.registry(n.kind));
    }
    // Topological order (Kahn). Edges closing a cycle are ignored for flow.
    const valid = design.edges.filter((e) => this.nodeById.has(e.source) && this.nodeById.has(e.target) && e.source !== e.target);
    const indeg = new Map<string, number>();
    for (const n of design.nodes) indeg.set(n.id, 0);
    for (const e of valid) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    const queue = design.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
    const order: string[] = [];
    const seen = new Set<string>();
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      order.push(id);
      for (const e of valid) {
        if (e.source !== id) continue;
        const d = (indeg.get(e.target) ?? 0) - 1;
        indeg.set(e.target, d);
        if (d === 0) queue.push(e.target);
      }
    }
    for (const n of design.nodes) if (!seen.has(n.id)) order.push(n.id);
    this.order = order;
    const pos = new Map(order.map((id, i) => [id, i]));
    for (const e of valid) {
      if ((pos.get(e.target) ?? 0) <= (pos.get(e.source) ?? 0)) continue; // back edge
      const tgt = this.nodeById.get(e.target)!;
      const def = this.defById.get(e.target)!;
      const list = this.outMap.get(e.source) ?? [];
      list.push({ id: tgt.id, kind: tgt.kind, role: def.role, config: tgt.config, edge: e });
      this.outMap.set(e.source, list);
      const ins = this.inMap.get(e.target) ?? [];
      ins.push(e);
      this.inMap.set(e.target, ins);
      this.edgeByPair.set(`${e.source}>${e.target}`, e);
    }
    // Runtime state: keep for existing ids so live edits do not reset a burning system.
    for (const n of design.nodes) {
      const def = this.defById.get(n.id)!;
      const base = Math.max(1, def.instances(n.config));
      const rt = this.runtime.get(n.id);
      if (!rt) {
        this.runtime.set(n.id, {
          backlog: {},
          instances: base,
          scaleCooldown: 0,
          state: {},
          mods: neutralMods(),
          prevDownLatencyMs: 5,
          prevHealthDown: false,
          recoveringTicks: 0,
        });
      } else if (n.config.autoscale === true) {
        const max = typeof n.config.maxInstances === 'number' ? n.config.maxInstances : base;
        rt.instances = Math.min(Math.max(rt.instances, base), Math.max(base, max));
      } else rt.instances = base;
    }
    for (const id of [...this.runtime.keys()]) if (!this.nodeById.has(id)) this.runtime.delete(id);
    for (const id of [...this.edgeRt.keys()]) if (!design.edges.some((e) => e.id === id)) this.edgeRt.delete(id);
  }

  injectFailure(kind: string, target: string, params: Record<string, number | string> = {}, durationSec?: number): ActiveFailure {
    const def = FAILURES[kind];
    const f: ActiveFailure = {
      id: `f${++this.failureSeq}`,
      kind,
      target,
      params,
      startedAt: this.t,
      durationSec: durationSec ?? def?.defaultDurationSec ?? 60,
    };
    this.failures.push(f);
    return f;
  }

  clearFailure(id: string): void {
    const f = this.failures.find((x) => x.id === id);
    if (f) this.markRecovering(f.target);
    this.failures = this.failures.filter((x) => x.id !== id);
  }

  clearFailures(): void {
    for (const f of this.failures) this.markRecovering(f.target);
    this.failures = [];
  }

  get activeFailures(): ActiveFailure[] {
    return this.failures;
  }

  private markRecovering(id: string) {
    const rt = this.runtime.get(id);
    if (rt) rt.recoveringTicks = 100;
  }

  // ---------- Step ----------

  step(): SimFrame {
    const t = this.t;
    const nodes = this.design.nodes;

    // 1. Failures → modifiers.
    for (const rt of this.runtime.values()) rt.mods = neutralMods();
    this.failures = this.failures.filter((f) => {
      const done = f.durationSec > 0 && t >= f.startedAt + f.durationSec;
      if (done) this.markRecovering(f.target);
      return !done;
    });
    for (const f of this.failures) {
      const def = FAILURES[f.kind];
      if (def?.regional) {
        for (const node of nodes) {
          const rt = this.runtime.get(node.id);
          // Users, DNS, CDN edges and third-party providers are global, not in one region.
          const global = ['client', 'dns', 'cdn', 'external'].includes(this.defById.get(node.id)?.role ?? '');
          if (rt && !global && regionOf(node) === f.target) def.apply(rt.mods, f.params, { elapsed: t - f.startedAt, node, def: this.defById.get(node.id)!, types: this.typeList, outEdges: this.outEdges(node.id) });
        }
        continue;
      }
      const node = this.nodeById.get(f.target);
      const rt = this.runtime.get(f.target);
      if (!def || !node || !rt) continue;
      def.apply(rt.mods, f.params, { elapsed: t - f.startedAt, node, def: this.defById.get(f.target)!, types: this.typeList, outEdges: this.outEdges(f.target) });
    }

    // 2. Client emission.
    const baseRps = Math.max(0, this.traffic(t));
    const extra = this.extraTraffic ? this.extraTraffic(this.design, baseRps) : {};
    const clients = nodes.filter((n) => this.defById.get(n.id)?.role === 'client');
    const clientFlows = new Map<string, Flow>();
    const clientFlow: Flow = {};
    for (const c of clients) {
      const mods = this.runtime.get(c.id)!.mods;
      const f: Flow = {};
      const share = 1 / clients.length;
      for (const ty of this.typeList) {
        const r = baseRps * ty.share * share * mods.trafficMult * (mods.typeMult[ty.id] ?? 1);
        if (r > 0) f[ty.id] = r;
      }
      for (const k in extra) add(f, k, extra[k] * share * mods.trafficMult);
      clientFlows.set(c.id, f);
      for (const k in f) add(clientFlow, k, f[k]);
    }

    // 3. Process nodes in topological order.
    const inflow = new Map<string, Flow>();
    const retriedIn = new Map<string, Flow>();
    const arrivals = this.retryBuf.get(this.tick);
    if (arrivals) {
      for (const [target, a] of arrivals) {
        for (const k in a.flow) add(get(inflow, target), k, a.flow[k]);
        for (const k in a.retried) add(get(retriedIn, target), k, a.retried[k]);
      }
      this.retryBuf.delete(this.tick);
    }
    const results = new Map<string, ProcessResult>();
    const demands = new Map<string, Flow>();
    const baseForwards = new Map<string, Forward[]>();
    const edgeRps: Record<string, number> = {};
    const edgeRetry: Record<string, number> = {};
    const fromRoles = new Map<string, Partial<Record<Role, Flow>>>();
    let duplicates = 0;
    let lost = 0;
    let staleReads = 0;

    for (const id of this.order) {
      const node = this.nodeById.get(id)!;
      const def = this.defById.get(id)!;
      const rt = this.runtime.get(id)!;
      const demand: Flow = def.role === 'client' ? { ...(clientFlows.get(id) ?? {}) } : { ...(inflow.get(id) ?? {}) };
      for (const k in rt.backlog) add(demand, k, rt.backlog[k]);
      demands.set(id, demand);
      const ctx: ProcessContext = {
        t,
        dt: DT,
        node,
        def,
        runtime: rt,
        out: this.outMap.get(id) ?? [],
        inEdges: this.inMap.get(id) ?? [],
        types: this.types,
        scenario: this.scenario,
        clientFlow,
        peek: (nid) => {
          const n = this.nodeById.get(nid);
          const r = this.runtime.get(nid);
          if (!n || !r) return undefined;
          return { node: n, def: this.defById.get(nid)!, runtime: r, lastMetrics: this.lastMetrics[nid] };
        },
        upstream: (this.inMap.get(id) ?? []).map((e) => ({
          node: this.nodeById.get(e.source)!,
          def: this.defById.get(e.source)!,
          runtime: this.runtime.get(e.source)!,
        })),
      };
      let res: ProcessResult;
      if (rt.mods.down) {
        res = { served: {}, dropped: { ...demand }, forwards: [], latencyMs: 1, resources: [], instances: rt.instances, events: ['NODE_DOWN'] };
      } else {
        res = def.process(demand, ctx);
      }
      rt.backlog = res.backlog ?? {};
      results.set(id, res);
      if (res.lost) lost += res.lost;
      if (res.staleReads) staleReads += res.staleReads;
      if (res.duplicates) duplicates += res.duplicates;

      // Duplicate side effects reaching an external provider.
      const rIn = retriedIn.get(id) ?? {};
      if (def.role === 'external') {
        for (const k in rIn) {
          if (!this.types[k]?.sideEffect) continue;
          const d = demand[k] ?? 0;
          duplicates += d > 0 ? rIn[k] * ((res.served[k] ?? 0) / d) : 0;
        }
      }
      // Idempotency: retried side effects are answered from the key store and not re-executed.
      const idem =
        node.config.idempotencyKeys === true && (this.outMap.get(id) ?? []).some((nb) => nb.role === 'cache' || nb.role === 'db');
      baseForwards.set(id, res.forwards.map((f) => ({ ...f })));
      for (const f of res.forwards) {
        const ty = this.types[f.type];
        const d = demand[f.type] ?? 0;
        let retriedShare = d > 0 ? Math.min(1, (rIn[f.type] ?? 0) / d) : 0;
        if (idem && ty?.sideEffect) {
          if (f.mode !== 'call' || !['cache', 'db'].includes(this.roleOf(f.target))) f.rate *= 1 - retriedShare;
          retriedShare = 0;
        }
        f.retried = f.rate * retriedShare;
        if (f.mode !== 'async') this.applyResilience(id, f, edgeRetry);
        if (f.rate <= 0) continue;
        add(get(inflow, f.target), f.type, f.rate);
        if (f.retried > 0) add(get(retriedIn, f.target), f.type, f.retried);
        const e = this.edgeByPair.get(`${id}>${f.target}`);
        if (e) edgeRps[e.id] = (edgeRps[e.id] ?? 0) + f.rate;
        let fr = fromRoles.get(f.target);
        if (!fr) {
          fr = {};
          fromRoles.set(f.target, fr);
        }
        const roleFlow = (fr[def.role] ??= {});
        add(roleFlow, f.type, f.rate);
      }
    }

    // 4. End-to-end success & latency, bottom-up.
    const S: Record<string, Record<string, number>> = {};
    const L: Record<string, Record<string, number>> = {};
    const Sig: Record<string, Record<string, number>> = {};
    const hops: Record<string, Record<string, Hop>> = {};
    for (let i = this.order.length - 1; i >= 0; i--) {
      const id = this.order[i];
      const res = results.get(id)!;
      const rt = this.runtime.get(id)!;
      const demand = demands.get(id)!;
      const util = limiting(res.resources).util;
      const sigOwn = tailSigma(util);
      S[id] = {};
      L[id] = {};
      Sig[id] = {};
      hops[id] = {};
      const byType = new Map<string, Forward[]>();
      for (const f of baseForwards.get(id) ?? []) {
        const list = byType.get(f.type) ?? [];
        list.push(f);
        byType.set(f.type, list);
      }
      let wLat = 0;
      let wS = 0;
      let wN = 0;
      const ownLat = (k: string) => res.latencyByType?.[k] ?? res.latencyMs;
      for (const k of Object.keys(demand)) {
        const served = res.served[k] ?? 0;
        const dropped = res.dropped[k] ?? 0;
        const dropFrac = served + dropped > 0 ? dropped / (served + dropped) : 0;
        const fail = rt.mods.down ? 1 : 1 - (1 - dropFrac) * (1 - (res.failProb ?? 0));
        const hop: Hop = { own: ownLat(k), sigma: sigOwn, fail, splits: [], calls: [] };
        let s = 1 - fail;
        let lat = hop.own;
        let sig = sigOwn;
        const fws = byType.get(k) ?? [];
        const splitTotal = fws.filter((f) => f.mode === 'split').reduce((a, f) => a + f.rate, 0);
        let splitS = 0;
        let splitL = 0;
        for (const f of fws) {
          const e = this.edgeByPair.get(`${id}>${f.target}`);
          if (!e || f.mode === 'async') continue;
          const cS = S[f.target]?.[k] ?? 1;
          const net = this.net(e);
          const cL = (L[f.target]?.[k] ?? 0) + net.p * net.ms;
          const cSig = Sig[f.target]?.[k] ?? 0.3;
          sig = Math.max(sig, cSig);
          const ert = this.edgeRt.get(e.id);
          const open = e.config.circuitBreaker && ert?.breaker === 'open';
          const pTo = lognormalTail(cL * 0.85, cSig, e.config.timeoutMs);
          const attempt = open ? 0 : cS * (1 - pTo);
          const r = e.config.retries;
          const sEff = 1 - Math.pow(1 - attempt, r + 1);
          const capped = (1 - pTo) * Math.min(cL, e.config.timeoutMs) + pTo * e.config.timeoutMs;
          let extraAttempts = 0;
          for (let a = 1; a <= r; a++) extraAttempts += Math.pow(1 - attempt, a);
          // A queue consumer that backs off re-queues the message and frees its thread; without backoff the
          // thread retries back to back against the same slow dependency.
          const requeues = this.roleOf(id) === 'worker' && e.config.backoff !== 'none';
          const callLat = open ? 0.5 : capped * (1 + (requeues ? 0 : extraAttempts));
          if (f.mode === 'split') {
            const w = splitTotal > 0 ? f.rate / splitTotal : 0;
            hop.splits.push({ target: f.target, w, edge: e });
            splitS += w * sEff;
            splitL += w * callLat;
          } else {
            const kk = served > 0 ? f.rate / served : 0;
            hop.calls.push({ target: f.target, k: kk, optional: !!f.optional, edge: e });
            if (!f.optional) s *= kk <= 1 ? 1 - kk * (1 - sEff) : Math.pow(sEff, Math.min(kk, 50));
            lat += (kk <= 1 ? kk : 1 + 0.15 * Math.log2(kk)) * callLat;
          }
        }
        if (hop.splits.length) {
          s *= splitS;
          lat += splitL;
        }
        S[id][k] = Math.max(0, Math.min(1, s));
        L[id][k] = lat;
        Sig[id][k] = sig;
        hops[id][k] = hop;
        const weight = served + dropped;
        wLat += (lat - hop.own + 4) * weight;
        wS += S[id][k] * weight;
        wN += weight;
      }
      const down = wN > 0 ? Math.min(60_000, wLat / wN) : 5;
      rt.prevDownLatencyMs = this.tick === 0 ? down : 0.7 * rt.prevDownLatencyMs + 0.3 * down;
      rt.state.successRate = wN > 0 ? wS / wN : 1;
    }

    // 5. Edge breakers & metrics.
    const edges: Record<string, EdgeMetrics> = {};
    for (const e of this.design.edges) {
      const ert = this.ensureEdge(e.id);
      const tS = S[e.target];
      const tL = L[e.target];
      let num = 0;
      let den = 0;
      if (tS) {
        for (const k in tS) {
          const pTo = lognormalTail((tL[k] ?? 0) * 0.85, Sig[e.target]?.[k] ?? 0.3, e.config.timeoutMs);
          const w = demands.get(e.target)?.[k] ?? 0;
          num += (1 - tS[k] * (1 - pTo)) * w;
          den += w;
        }
      }
      const err = den > 0 ? num / den : 0;
      if (e.config.circuitBreaker) {
        ert.errAvg = 0.9 * ert.errAvg + 0.1 * err;
        if (ert.breaker === 'closed' && ert.errAvg > 0.5) {
          ert.breaker = 'open';
          ert.openUntil = t + 5;
        } else if (ert.breaker === 'open' && t >= ert.openUntil) ert.breaker = 'half_open';
        else if (ert.breaker === 'half_open') {
          if (err < 0.2) {
            ert.breaker = 'closed';
            ert.errAvg = 0;
          } else if (err > 0.5) {
            ert.breaker = 'open';
            ert.openUntil = t + 5;
          }
        }
      } else ert.breaker = 'closed';
      edges[e.id] = { rps: edgeRps[e.id] ?? 0, errorRate: err, retryRps: edgeRetry[e.id] ?? 0, breaker: ert.breaker };
    }
    this.prevS = S;
    this.prevL = L;
    this.prevSig = Sig;

    // 6. Global metrics.
    let legit = 0;
    let legitBlocked = 0;
    let good = 0;
    let blockedTotal = 0;
    let offered = 0;
    for (const res of results.values()) for (const k in res.blocked ?? {}) {
      blockedTotal += res.blocked![k];
      if (!this.types[k]?.malicious) legitBlocked += res.blocked![k];
    }
    const sampleWeights: { client: string; type: string; w: number }[] = [];
    for (const c of clients) {
      const f = clientFlows.get(c.id) ?? {};
      for (const k in f) {
        offered += f[k];
        if (this.types[k]?.malicious) continue;
        legit += f[k];
        sampleWeights.push({ client: c.id, type: k, w: f[k] });
      }
    }
    const attempted = Math.max(0, legit - legitBlocked);
    for (const sw of sampleWeights) good += sw.w * (S[sw.client]?.[sw.type] ?? 0);
    good *= legit > 0 ? attempted / legit : 0;

    // Sampled tracer → latency percentiles + traces.
    const samples: number[] = [];
    const traces: Trace[] = [];
    if (sampleWeights.length) {
      const total = sampleWeights.reduce((a, b) => a + b.w, 0);
      for (let i = 0; i < this.samplesPerTick; i++) {
        const pick = this.rng.pick(sampleWeights, sampleWeights.map((x) => x.w / total));
        const spans: TraceSpan[] | undefined = i < 24 ? [] : undefined;
        const r = this.walk(pick.client, pick.type, hops, 0, 0, spans);
        samples.push(r.lat);
        if (spans) traces.push({ type: pick.type, totalMs: r.lat, error: r.err, spans });
      }
    }
    this.sampleRing.push(samples);
    if (this.sampleRing.length > SAMPLE_WINDOW_TICKS) this.sampleRing.shift();
    const all = this.sampleRing.flat().sort((a, b) => a - b);
    const pct = (p: number) => (all.length ? all[Math.min(all.length - 1, Math.floor(p * all.length))] : 0);
    traces.sort((a, b) => b.totalMs - a.totalMs);
    this.lastTraces = [...traces.slice(0, 4), ...traces.filter((x) => x.error).slice(0, 2)];

    // 7. Node metrics, health, autoscaling.
    const nodeMetrics: Record<string, NodeMetrics> = {};
    let asyncDelay = 0;
    for (const id of this.order) {
      const res = results.get(id)!;
      const rt = this.runtime.get(id)!;
      const demand = demands.get(id)!;
      let demandTotal = 0;
      for (const k in demand) demandTotal += demand[k];
      const fresh = this.defById.get(id)!.role === 'client' ? clientFlows.get(id) ?? {} : inflow.get(id) ?? {};
      let inRps = 0;
      for (const k in fresh) inRps += fresh[k];
      // Resources were computed on demand incl. re-offered backlog; report them against offered load.
      const scale = demandTotal > 0 ? Math.min(1, inRps / demandTotal) : 1;
      const resources = scale < 1 ? res.resources.map((r) => (r.info ? r : { ...r, used: r.used * scale })) : res.resources;
      const lim = limiting(resources);
      let served = 0;
      let dropped = 0;
      let blocked = 0;
      for (const k in res.served) served += res.served[k];
      for (const k in res.dropped) dropped += res.dropped[k];
      for (const k in res.blocked ?? {}) blocked += res.blocked![k];
      let queue = 0;
      for (const k in rt.backlog) queue += rt.backlog[k] * DT;
      const errorRate = demandTotal > 0 ? Math.min(1, dropped / demandTotal + (res.failProb ?? 0) * (served / demandTotal)) : rt.mods.down ? 1 : 0;
      if (rt.recoveringTicks > 0) rt.recoveringTicks--;
      let health: Health = 'healthy';
      if (rt.mods.down) health = 'down';
      else if (errorRate > 0.05) health = 'failing';
      else if (lim.util >= 1 || queue > served * 0.05) health = 'saturated';
      else if (rt.recoveringTicks > 0 && this.failures.every((f) => f.target !== id)) health = 'recovering';
      else if (lim.util >= 0.75) health = 'warning';
      const extraM = { ...(res.extra ?? {}) };
      if (extraM.asyncDelaySec !== undefined) asyncDelay = Math.max(asyncDelay, extraM.asyncDelaySec);
      nodeMetrics[id] = {
        inRps,
        servedRps: served,
        droppedRps: dropped,
        blockedRps: blocked,
        utilization: lim.util,
        limitingResource: lim.name,
        resources,
        latencyMs: res.latencyMs,
        errorRate,
        health,
        instances: rt.instances,
        queue,
        extra: extraM,
        events: res.events ?? [],
      };
      this.autoscale(id, lim.util, t);
    }
    this.lastMetrics = nodeMetrics;

    // Background work only a worker does (thumbnails): with nothing processing it, it never happens.
    for (const ty of this.typeList) {
      if (!ty.needsWorker) continue;
      const emitted = clientFlow[ty.id] ?? 0;
      let processed = 0;
      for (const id of this.order) if (this.roleOf(id) === 'worker') processed += results.get(id)!.served[ty.id] ?? 0;
      this.unprocessedSec[ty.id] = emitted > 0 && processed < emitted * 0.01 ? (this.unprocessedSec[ty.id] ?? 0) + DT : 0;
      if (this.unprocessedSec[ty.id] >= 10) asyncDelay = Math.max(asyncDelay, 3600);
    }

    // 8. Usage EMA → cost.
    const alpha = this.tick === 0 ? 1 : 0.03;
    for (const id of this.order) {
      const u = this.usage.get(id) ?? { flow: {}, served: {}, fromRoles: {}, inst: this.runtime.get(id)!.instances };
      u.inst = u.inst * (1 - alpha) + this.runtime.get(id)!.instances * alpha;
      const d = demands.get(id)!;
      const keys = new Set([...Object.keys(u.flow), ...Object.keys(d)]);
      for (const k of keys) u.flow[k] = (u.flow[k] ?? 0) * (1 - alpha) + (d[k] ?? 0) * alpha;
      const sv = results.get(id)!.served;
      for (const k of new Set([...Object.keys(u.served), ...Object.keys(sv)])) u.served[k] = (u.served[k] ?? 0) * (1 - alpha) + (sv[k] ?? 0) * alpha;
      const fr = fromRoles.get(id) ?? {};
      for (const role of new Set([...Object.keys(u.fromRoles), ...Object.keys(fr)]) as Set<Role>) {
        const cur = (u.fromRoles[role] ??= {});
        const nw = fr[role] ?? {};
        for (const k of new Set([...Object.keys(cur), ...Object.keys(nw)])) cur[k] = (cur[k] ?? 0) * (1 - alpha) + (nw[k] ?? 0) * alpha;
      }
      this.usage.set(id, u);
    }
    this.legitEma = this.legitEma * (1 - alpha) + legit * alpha;
    if (this.tick % 10 === 0) this.cost = this.costBreakdown().reduce((a, g) => a + g.lines.reduce((s, l) => s + l.usd, 0), 0);

    const frame: SimFrame = {
      t,
      offeredRps: offered,
      legitRps: legit,
      attemptedRps: attempted,
      goodputRps: good,
      errorRate: attempted > 0 ? Math.max(0, 1 - good / attempted) : 0,
      blockedRps: blockedTotal,
      p50: pct(0.5),
      p95: pct(0.95),
      p99: pct(0.99),
      asyncDelaySec: asyncDelay,
      duplicatesPerSec: duplicates,
      lostPerSec: lost,
      staleReadRate: legit > 0 ? Math.min(1, staleReads / legit) : 0,
      costPerMonth: this.cost,
      nodes: nodeMetrics,
      edges,
      activeFailures: this.failures.map((f) => `${f.kind}@${f.target}`),
    };
    this.lastFrame = frame;
    this.tick++;
    this.t = Math.round((this.t + DT) * 1000) / 1000;
    return frame;
  }

  // ---------- Cost ----------

  /** Monthly cost per node (usage scaled to the scenario's average traffic) plus observability. */
  costBreakdown(): { nodeId: string; label: string; lines: CostLine[] }[] {
    const scale = this.scenario.avgRps > 0 && this.legitEma > 0 ? this.scenario.avgRps / this.legitEma : 1;
    const out: { nodeId: string; label: string; lines: CostLine[] }[] = [];
    for (const n of this.design.nodes) {
      const def = this.defById.get(n.id)!;
      const u = this.usage.get(n.id) ?? { flow: {}, served: {}, fromRoles: {}, inst: 0 };
      const flow: Flow = {};
      for (const k in u.flow) flow[k] = u.flow[k] * scale;
      const servedFlow: Flow = {};
      for (const k in u.served) servedFlow[k] = u.served[k] * scale;
      const fromRoles: Partial<Record<Role, Flow>> = {};
      for (const r in u.fromRoles) {
        const src = u.fromRoles[r as Role]!;
        const f: Flow = {};
        for (const k in src) f[k] = src[k] * scale;
        fromRoles[r as Role] = f;
      }
      const rt = this.runtime.get(n.id);
      const min = Math.max(1, def.instances(n.config));
      let instances = Math.max(min, rt?.instances ?? 1);
      if (n.config.autoscale === true) {
        // An autoscaled pool runs what the load needs: the run's instance count scaled to average traffic.
        const max = Math.max(min, typeof n.config.maxInstances === 'number' ? n.config.maxInstances : min);
        instances = Math.min(max, Math.max(min, Math.ceil((u.inst || min) * scale)));
      }
      const lines = def.cost(n.config, {
        avgFlow: flow,
        servedFlow,
        fromRoles,
        types: this.types,
        scenario: this.scenario,
        instances,
        pricingModel: this.design.platform.pricingModel ?? 'committed',
      });
      const factor = cloudCostFactor(this.design.platform.cloud, n.kind);
      if (lines.length) out.push({ nodeId: n.id, label: n.label ?? def.label, lines: factor === 1 ? lines : lines.map((l) => ({ ...l, usd: l.usd * factor })) });
    }
    const p = this.design.platform;
    const obs: CostLine[] = [];
    const avgLegit = this.legitEma * scale;
    const paidNodes = this.design.nodes.filter((n) => !['client', 'external'].includes(this.defById.get(n.id)!.role)).length;
    if (p.metrics) obs.push({ label: 'Metrics', usd: 20 * paidNodes });
    if (p.logs) obs.push({ label: 'Logs', usd: ((avgLegit * 0.3 * MONTH_SEC) / 1e6) * 0.1 });
    if (p.tracing) obs.push({ label: 'Tracing', usd: 50 + ((avgLegit * 0.01 * 2 * MONTH_SEC) / 1e6) * 0.1 });
    if (obs.length) out.push({ nodeId: '__platform', label: 'Observability', lines: obs });
    return out;
  }

  // ---------- Internals ----------

  private outEdges(id: string): EdgeSpec[] {
    return (this.outMap.get(id) ?? []).map((nb) => nb.edge);
  }

  private roleOf(id: string): Role {
    return this.defById.get(id)?.role ?? 'compute';
  }

  private ensureEdge(id: string): EdgeRuntime {
    let e = this.edgeRt.get(id);
    if (!e) {
      e = { breaker: 'closed', errAvg: 0, openUntil: 0 };
      this.edgeRt.set(id, e);
    }
    return e;
  }

  /** Circuit breaker + retries on a request/response edge. Mutates the forward. */
  private applyResilience(src: string, f: Forward, edgeRetry: Record<string, number>): void {
    const e = this.edgeByPair.get(`${src}>${f.target}`);
    if (!e) return;
    const cfg = e.config;
    const ert = this.ensureEdge(e.id);
    if (cfg.circuitBreaker && ert.breaker !== 'closed') {
      const pass = ert.breaker === 'open' ? 0 : 0.1;
      f.rate *= pass;
      f.retried = (f.retried ?? 0) * pass;
    }
    if (cfg.retries <= 0 || f.rate <= 0) return;
    const s = this.prevS[f.target]?.[f.type] ?? 1;
    const l = this.prevL[f.target]?.[f.type] ?? 0;
    const sig = this.prevSig[f.target]?.[f.type] ?? 0.3;
    const pTo = lognormalTail(l * 0.85, sig, cfg.timeoutMs);
    const eFail = 1 - s * (1 - pTo);
    if (eFail < 0.001) return;
    const base = f.rate;
    const extras: number[] = [];
    for (let k = 1; k <= cfg.retries; k++) extras.push(base * Math.pow(eFail, k));
    let total = extras.reduce((a, b) => a + b, 0);
    if (cfg.retryBudget > 0 && total > cfg.retryBudget * base) {
      const scale = (cfg.retryBudget * base) / total;
      for (let i = 0; i < extras.length; i++) extras[i] *= scale;
      total = cfg.retryBudget * base;
    }
    const srcNode = this.nodeById.get(src);
    const keyed = srcNode?.config.idempotencyKeys === true && !!this.types[f.type]?.sideEffect;
    const timeoutShare = keyed ? 0 : eFail > 0 ? Math.min(1, pTo / eFail) : 0;
    edgeRetry[e.id] = (edgeRetry[e.id] ?? 0) + total;
    if (cfg.backoff === 'none') {
      f.rate += total;
      f.retried = (f.retried ?? 0) + total * timeoutShare;
      return;
    }
    // Exponential backoff: retry k waits 2^k ticks; jitter spreads it over 1..2^(k+1) ticks.
    extras.forEach((amount, i) => {
      const k = i + 1;
      if (cfg.backoff === 'exponential') this.schedule(this.tick + Math.pow(2, k), f.target, f.type, amount, amount * timeoutShare);
      else {
        const span = Math.pow(2, k + 1);
        for (let d = 1; d <= span; d++) this.schedule(this.tick + d, f.target, f.type, amount / span, (amount * timeoutShare) / span);
      }
    });
  }

  private schedule(tick: number, target: string, type: string, amount: number, retried: number) {
    let m = this.retryBuf.get(tick);
    if (!m) {
      m = new Map();
      this.retryBuf.set(tick, m);
    }
    let a = m.get(target);
    if (!a) {
      a = { flow: {}, retried: {} };
      m.set(target, a);
    }
    add(a.flow, type, amount);
    add(a.retried, type, retried);
  }

  private autoscale(id: string, util: number, t: number) {
    const node = this.nodeById.get(id)!;
    if (node.config.autoscale !== true) return;
    const rt = this.runtime.get(id)!;
    const def = this.defById.get(id)!;
    const min = Math.max(1, def.instances(node.config));
    const max = Math.max(min, typeof node.config.maxInstances === 'number' ? node.config.maxInstances : min);
    const st = rt.state;
    st.hot = util > 0.7 ? (st.hot ?? 0) + DT : 0;
    st.cold = util < 0.3 ? (st.cold ?? 0) + DT : 0;
    if (st.hot >= 3 && !st.pendingAt && rt.instances < max) {
      st.pending = Math.min(max - rt.instances, Math.ceil(rt.instances * 0.5));
      // VMs take ~45 s to boot and join; Kubernetes pods ~15 s (when the cluster has room for them).
      st.pendingAt = t + (node.config.runtime === 'k8s' ? 15 : 45);
    }
    if (st.pendingAt && t >= st.pendingAt) {
      rt.instances += st.pending ?? 0;
      st.pending = 0;
      st.pendingAt = 0;
      st.hot = 0;
    }
    if (st.cold >= 60 && rt.instances > min) {
      rt.instances = Math.max(min, Math.floor(rt.instances * 0.75));
      st.cold = 0;
    }
  }

  /**
   * Network time added on an edge by region placement. Node → node edges across regions add the RTT.
   * Edges from users (clients, DNS answers) add it for the share of users served from a far region.
   */
  private net(e: EdgeSpec): { p: number; ms: number } {
    const src = this.nodeById.get(e.source);
    const tgt = this.nodeById.get(e.target);
    const srcRole = this.defById.get(e.source)?.role;
    const tgtRole = this.defById.get(e.target)?.role;
    // DNS and CDN edges are near the user; a multi-region (global) table has a replica next to every caller.
    if (!src || !tgt || tgtRole === 'dns' || tgtRole === 'cdn' || tgt.config.globalTable === true) return { p: 0, ms: 0 };
    if (srcRole === 'client' || srcRole === 'dns') {
      const users = this.scenario.userRegions;
      if (!users) return { p: 0, ms: 0 };
      const remote = remoteRtt(users, regionOf(tgt));
      const p = this.runtime.get(e.source)?.state[`remote:${e.target}`] ?? remote.share;
      return { p, ms: remote.ms };
    }
    const ms = rttMs(regionOf(src), regionOf(tgt));
    return { p: ms > 0 ? 1 : 0, ms };
  }

  /** Monte-Carlo walk of one request through the hop graph. */
  private walk(id: string, type: string, hops: Record<string, Record<string, Hop>>, depth: number, start: number, spans?: TraceSpan[]): Sample {
    const hop = hops[id]?.[type];
    if (!hop || depth > MAX_DEPTH) return { lat: 0, err: false };
    const own = this.rng.lognormal(Math.max(hop.own, 0.05), hop.sigma);
    const spanIdx = spans ? spans.push({ nodeId: id, start, duration: own, depth }) - 1 : -1;
    if (this.rng.next() < hop.fail) {
      if (spans) spans[spanIdx].error = true;
      return { lat: own, err: true };
    }
    let lat = own;
    let err = false;
    if (hop.splits.length) {
      const s = this.rng.pick(hop.splits, hop.splits.map((x) => x.w));
      const r = this.walkEdge(s.target, s.edge, type, hops, depth, start + lat, spans);
      lat += r.lat;
      err = r.err;
    }
    for (const c of hop.calls) {
      let times = 0;
      if (c.k < 1) times = this.rng.next() < c.k ? 1 : 0;
      else times = Math.min(Math.round(c.k), 3);
      let maxLat = 0;
      let cErr = false;
      for (let i = 0; i < times; i++) {
        const r = this.walkEdge(c.target, c.edge, type, hops, depth, start + lat, i === 0 ? spans : undefined);
        maxLat = Math.max(maxLat, r.lat);
        cErr = cErr || r.err;
      }
      if (c.k > 3) maxLat *= 1 + 0.15 * Math.log2(c.k / 3);
      lat += maxLat;
      if (cErr && !c.optional) err = true;
    }
    if (spans) {
      spans[spanIdx].duration = lat;
      if (err) spans[spanIdx].error = true;
    }
    return { lat, err };
  }

  private walkEdge(target: string, edge: EdgeSpec, type: string, hops: Record<string, Record<string, Hop>>, depth: number, start: number, spans?: TraceSpan[]): Sample {
    const cfg = edge.config;
    const ert = this.edgeRt.get(edge.id);
    if (cfg.circuitBreaker && ert?.breaker === 'open') return { lat: 0.5, err: true };
    // Cross-region hop: always for node → node, with probability (remote users' share) from clients / DNS.
    const net = this.net(edge);
    let lat = net.p > 0 && (net.p >= 1 || this.rng.next() < net.p) ? net.ms : 0;
    for (let a = 0; a <= cfg.retries; a++) {
      const r = this.walk(target, type, hops, depth + 1, start + lat, a === 0 ? spans : undefined);
      if (r.lat > cfg.timeoutMs) {
        lat += cfg.timeoutMs;
        if (spans && a === 0) {
          const s = spans.find((x) => x.nodeId === target && x.depth === depth + 1);
          if (s) s.timeout = true;
        }
      } else {
        lat += r.lat;
        if (!r.err) return { lat, err: false };
      }
      if (a < cfg.retries && cfg.backoff !== 'none') {
        const backoff = 100 * Math.pow(2, a);
        lat += cfg.backoff === 'exponential_jitter' ? backoff * this.rng.next() : backoff;
      }
    }
    return { lat, err: true };
  }
}
