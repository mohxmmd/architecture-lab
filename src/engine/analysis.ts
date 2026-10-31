import { Simulator, type Registry } from './simulator';
import { formatRps } from './traffic';
import type { Design, Flow, NodeMetrics, RequestType, SimFrame, SimScenarioContext } from './types';

export interface Bottleneck {
  nodeId: string;
  label: string;
  kind: string;
  util: number;
  resource: string;
  explanation: string;
  advice: string;
}

const isThreadLimit = (r: string) => /thread|concurrency/i.test(r);

export function adviceFor(resource: string, kind: string): string {
  const r = resource.toLowerCase();
  if (r.includes('thread') || r.includes('concurrency'))
    return "Threads are stuck waiting on a slow dependency (Little's law: throughput = threads ÷ latency). Fix the dependency, or protect yourself with tight timeouts, circuit breakers and async processing. Adding instances only adds load to the struggling dependency.";
  if (r.includes('hottest') || r.includes('hot'))
    return 'One key/partition receives a disproportionate share of traffic, so adding shards does not help. Use a finer partition key, salt the hot key, add replicas or an in-process cache for it.';
  if (r.includes('connections') && kind === 'postgres')
    return 'Too many client connections. Add a pooler (PgBouncer) or shrink per-instance pools: instances × pool size must fit under max_connections.';
  if (r.includes('open connections')) return 'Persistent connections exceed what the tier can hold. Use WebSocket-optimized servers (100K conns/instance) and add instances.';
  if (r.includes('primary') || r.includes('writes'))
    return kind === 'postgres'
      ? 'The primary handles every write (and reads unless replicas exist). Cache reads, add read replicas for read load; for write load, shard, batch, or move writes behind a queue.'
      : 'Write capacity is exhausted: partition the writes or buffer them through a queue.';
  if (r.includes('replica')) return 'Read replicas are saturated. Add replicas or put a cache in front of them.';
  if (r.includes('ops')) return 'The cache shard is CPU-bound (single-threaded). Add shards, replicas for reads, or an in-process cache for hot keys.';
  if (r.includes('ingest')) return 'Brokers cannot ingest this rate. Add brokers.';
  if (r.includes('partition')) return 'A single partition caps throughput (~30K msgs/s). Add partitions or use a higher-cardinality partition key.';
  if (r.includes('bandwidth')) return 'Network bandwidth is the limit: serve large bytes from a CDN/object storage, not app servers.';
  if (r.includes('rate limit')) return "The provider's rate limit is hit. Queue and smooth the calls, batch them, negotiate a higher limit or add a fallback provider.";
  if (r.includes('cpu')) return 'CPU-bound: add instances (or a larger size), enable autoscaling, or avoid the work with caching.';
  if (r.includes('gateway')) return 'The gateway is saturated: add nodes or use a managed gateway (watch the per-request cost).';
  if (r.includes('connections/sec')) return 'The load balancer is saturated: add LB nodes.';
  return 'Add capacity or reduce the work reaching this component.';
}

const fmt = (n: number) => (n >= 1000 ? formatRps(n) : n >= 10 ? n.toFixed(0) : n.toFixed(2));

export function explainNode(label: string, m: NodeMetrics): string {
  const res = m.resources.find((r) => r.name === m.limitingResource);
  const pct = Math.round(m.utilization * 100);
  if (m.health === 'down') return `${label} is down: every request routed to it fails.`;
  if (!res) return `${label} is at ${pct}% utilization.`;
  const usedTxt = res.capacity === 1 ? `${pct}% of capacity` : `${fmt(res.used)} of ${fmt(res.capacity)}`;
  return `${label}: ${res.name} at ${pct}% (${usedTxt}). ${m.errorRate > 0.01 ? `${(m.errorRate * 100).toFixed(1)}% of its requests fail.` : ''}`.trim();
}

/** Root-cause-oriented bottleneck: prefers the most downstream saturated resource that is not just "threads waiting". */
export function findBottleneck(frame: SimFrame, design: Design, registry: Registry, minUtil = 0.8): Bottleneck | null {
  const candidates = design.nodes
    .map((n) => ({ n, m: frame.nodes[n.id], def: registry(n.kind) }))
    .filter((c) => c.m && c.def.role !== 'client' && (c.m.inRps > 0 || c.m.health === 'down'))
    .filter((c) => c.m.utilization >= minUtil || c.m.health === 'down' || c.m.health === 'failing');
  if (!candidates.length) return null;
  const score = (c: (typeof candidates)[number]) =>
    (c.m.health === 'down' ? 100 : 0) + (isThreadLimit(c.m.limitingResource) ? 0 : 10) + Math.min(c.m.utilization, 9) + c.m.errorRate;
  candidates.sort((a, b) => score(b) - score(a));
  const top = candidates[0];
  const label = top.n.label ?? top.def.label;
  return {
    nodeId: top.n.id,
    label,
    kind: top.n.kind,
    util: top.m.utilization,
    resource: top.m.health === 'down' ? 'Node down' : top.m.limitingResource,
    explanation: explainNode(label, top.m),
    advice: top.m.health === 'down' ? 'Add redundancy (replicas/standby/more instances) and health-checked failover.' : adviceFor(top.m.limitingResource, top.n.kind),
  };
}

export interface CapacitySearch {
  design: Design;
  types: RequestType[];
  scenario: SimScenarioContext;
  registry: Registry;
  peakRps: number;
  p99Target: number;
  extraTraffic?: (design: Design, baseRps: number) => Flow;
  seed?: number;
}

function steadyRun(p: CapacitySearch, rps: number, ticks = 220): { ok: boolean; frame: SimFrame } {
  const sim = new Simulator({ ...p, traffic: () => rps, samples: 80, seed: p.seed ?? 3 });
  const tail: SimFrame[] = [];
  let f = sim.step();
  for (let i = 1; i < ticks; i++) {
    f = sim.step();
    if (i >= ticks - 60) tail.push(f);
  }
  const err = tail.reduce((a, x) => a + x.errorRate, 0) / tail.length;
  const p99s = tail.map((x) => x.p99).sort((a, b) => a - b);
  const p99 = p99s[Math.floor(p99s.length / 2)];
  const lag = tail[tail.length - 1].asyncDelaySec;
  return { ok: err < 0.01 && p99 <= p.p99Target && lag < 300, frame: f };
}

/** Binary-search the highest constant RPS the design sustains (errors < 1%, p99 within target). */
export function findMaxSustainableRps(p: CapacitySearch): { rps: number; limitedBy: Bottleneck | null } {
  const base = Math.max(1, p.peakRps);
  let lo = 0;
  let hi = 0;
  let failFrame: SimFrame | null = null;
  let m = 1;
  const first = steadyRun(p, base * m);
  if (first.ok) {
    lo = m;
    while (m < 64) {
      m *= 2;
      const r = steadyRun(p, base * m);
      if (!r.ok) {
        hi = m;
        failFrame = r.frame;
        break;
      }
      lo = m;
    }
    if (!hi) return { rps: base * lo, limitedBy: null };
  } else {
    hi = 1;
    failFrame = first.frame;
    m = 1;
    while (m > 1 / 256) {
      m /= 2;
      const r = steadyRun(p, base * m);
      if (r.ok) {
        lo = m;
        break;
      }
      hi = m;
      failFrame = r.frame;
    }
    if (!lo) return { rps: 0, limitedBy: failFrame ? findBottleneck(failFrame, p.design, p.registry, 0.5) : null };
  }
  for (let i = 0; i < 6; i++) {
    const mid = Math.sqrt(lo * hi);
    const r = steadyRun(p, base * mid);
    if (r.ok) lo = mid;
    else {
      hi = mid;
      failFrame = r.frame;
    }
  }
  return { rps: base * lo, limitedBy: failFrame ? findBottleneck(failFrame, p.design, p.registry, 0.5) : null };
}
