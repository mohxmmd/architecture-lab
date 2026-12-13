import type { Registry } from './simulator';
import { formatRps } from './traffic';
import type { Design, PlatformConfig, SimFrame } from './types';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

export interface LogLine {
  t: number;
  level: LogLevel;
  source: string;
  msg: string;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);

/** Deterministic synthetic logs derived from simulation state (call ~once per simulated second). */
export function generateLogs(frame: SimFrame, design: Design, registry: Registry): LogLine[] {
  const out: LogLine[] = [];
  const t = frame.t;
  const label = (id: string) => {
    const n = design.nodes.find((x) => x.id === id);
    return n ? (n.label ?? registry(n.kind).label) : id;
  };
  for (const n of design.nodes) {
    const m = frame.nodes[n.id];
    if (!m) continue;
    const src = label(n.id);
    const L = (level: LogLevel, msg: string) => out.push({ t, level, source: src, msg });
    for (const ev of m.events) {
      switch (ev) {
        case 'NODE_DOWN':
          L('ERROR', `health check failed: connection refused (${n.kind} unreachable)`);
          break;
        case 'TOO_MANY_CLIENTS':
          L('FATAL', `sorry, too many clients already (max_connections=${num(n.config.maxConnections)}, clients trying=${Math.round(num(m.extra.connections))})`);
          break;
        case 'HOT_PARTITION':
        case 'HOT_SHARD':
          L('WARN', `shard skew: hottest shard at ${pct(m.utilization)} CPU holds ${pct(num(m.extra.hottestShardPct))} of traffic; other shards mostly idle`);
          break;
        case 'SLOW_QUERIES':
          L('WARN', `duration: ${Math.round(m.latencyMs * 20)} ms  statement: SELECT … WHERE id = $1 (queue depth ${Math.round(m.queue)})`);
          break;
        case 'REPLICATION_LAG':
          L('WARN', `replica apply lag ${num(m.extra.replLagSec).toFixed(1)}s behind primary`);
          break;
        case 'HOT_KEY_MISS_STORM':
          L('WARN', `cache MISS storm: popular key expired; ${formatRps(m.inRps * 0.3)} lookups/s missing and recomputing concurrently`);
          break;
        case 'COLD_CACHE':
          L('WARN', `hit ratio ${pct(num(m.extra.hitRatio))} (cold cache, keys repopulating)`);
          break;
        case 'EVICTIONS':
          L('INFO', 'maxmemory reached: evicting keys (allkeys-lru)');
          break;
        case 'THREADS_EXHAUSTED':
          L('WARN', `worker thread pool exhausted (${pct(num(m.extra.threadsBusyPct, 1))} busy): requests waiting on downstream calls`);
          break;
        case 'CONN_LIMIT':
          L('ERROR', `accept(): too many open connections (${formatRps(num(m.extra.connections))} open)`);
          break;
        case 'BAD_DEPLOY':
          L('ERROR', 'NullPointerException at RequestHandler.handle(RequestHandler.java:212) [build v2.4.0]');
          break;
        case 'OOMKILLED':
          L('ERROR', 'container OOMKilled: exceeded memory limit; pod restarted (CrashLoop backoff on repeat)');
          break;
        case 'GC_PRESSURE':
          L('WARN', `GC pause ${Math.round(80 * num(m.extra.leak, 1) + 40)} ms; old gen ${Math.min(99, Math.round(60 + 15 * num(m.extra.leak, 1)))}% full after full GC`);
          break;
        case 'CONSUMER_LAG':
          L('WARN', `consumer lag ${formatRps(num(m.extra.lag))} messages and growing (est. ${Math.round(num(m.extra.asyncDelaySec))}s behind)`);
          break;
        case 'DLQ_GROWING':
          L('WARN', `dead-letter queue size ${formatRps(num(m.extra.dlq))}`);
          break;
        case 'NO_CONSUMERS':
          L('WARN', 'messages produced but no consumer group is attached');
          break;
        case 'RATE_LIMITED':
          L('INFO', `429 Too Many Requests: rejecting ${formatRps(m.blockedRps)}/s from abusive clients / over-quota tenants`);
          break;
        case 'PROVIDER_DEGRADED':
          L('ERROR', `provider responding slowly (p50 ${Math.round(m.latencyMs)}ms); intermittent 503s`);
          break;
        case 'PROVIDER_429':
          L('ERROR', 'provider returned 429 Too Many Requests (contract rate limit)');
          break;
        case 'NO_HEALTHY_BACKENDS':
          L('ERROR', '503: no healthy upstream');
          break;
        case 'DEAD_BACKEND_IN_ROTATION':
          L('ERROR', '502: upstream connect error (a dead instance is still in rotation; health checks are off)');
          break;
        case 'CDN_LOW_HIT':
          L('WARN', `edge hit ratio ${pct(num(m.extra.hitRatio))}: origin fetches surging`);
          break;
      }
    }
    if (m.droppedRps > 0 && m.droppedRps / Math.max(1, m.inRps) > 0.01 && !m.events.includes('NODE_DOWN'))
      L('ERROR', `503 Service Unavailable: queue full, shed ${formatRps(m.droppedRps)} req/s (${m.limitingResource} at ${pct(m.utilization)})`);
  }
  for (const e of design.edges) {
    const em = frame.edges[e.id];
    if (!em) continue;
    const src = label(e.source);
    if (em.breaker === 'open') out.push({ t, level: 'WARN', source: src, msg: `circuit breaker OPEN → ${label(e.target)} (failing fast)` });
    if (em.retryRps > 1) out.push({ t, level: 'WARN', source: src, msg: `retrying ${label(e.target)}: ${formatRps(em.retryRps)} retries/s (timeout ${e.config.timeoutMs}ms, max ${e.config.retries})` });
    if (em.errorRate > 0.05 && em.rps > 0)
      out.push({ t, level: 'ERROR', source: src, msg: `call to ${label(e.target)} failed (${pct(em.errorRate)}): timeout after ${e.config.timeoutMs}ms or 5xx` });
  }
  if (frame.duplicatesPerSec > 0.05) out.push({ t, level: 'ERROR', source: 'reconciliation', msg: `duplicate charges detected: ${frame.duplicatesPerSec.toFixed(1)}/s same order charged twice` });
  return out;
}

export interface Alert {
  id: string;
  severity: 'P0' | 'P1' | 'P2';
  title: string;
}

export interface Baseline {
  p99: number;
  errorRate: number;
  util: Record<string, number>;
  asyncDelaySec: number;
}

export function makeBaseline(frames: SimFrame[]): Baseline {
  const f = frames.length ? frames : [];
  const avg = (sel: (x: SimFrame) => number) => (f.length ? f.reduce((a, x) => a + sel(x), 0) / f.length : 0);
  const util: Record<string, number> = {};
  for (const fr of f) for (const id in fr.nodes) util[id] = (util[id] ?? 0) + fr.nodes[id].utilization / f.length;
  return { p99: avg((x) => x.p99), errorRate: avg((x) => x.errorRate), util, asyncDelaySec: avg((x) => x.asyncDelaySec) };
}

/** Alert conditions on a frame. */
export function evaluateAlerts(frame: SimFrame, p99Target: number): Alert[] {
  const alerts: Alert[] = [];
  if (frame.errorRate > 0.05) alerts.push({ id: 'errors', severity: 'P0', title: `Error rate ${pct(frame.errorRate)}` });
  else if (frame.errorRate > 0.01) alerts.push({ id: 'errors', severity: 'P1', title: `Error rate ${(frame.errorRate * 100).toFixed(1)}%` });
  if (frame.p99 > p99Target * 3) alerts.push({ id: 'latency', severity: 'P0', title: `P99 latency ${Math.round(frame.p99)}ms` });
  else if (frame.p99 > p99Target) alerts.push({ id: 'latency', severity: 'P1', title: `P99 latency ${Math.round(frame.p99)}ms` });
  if (frame.asyncDelaySec > 120) alerts.push({ id: 'lag', severity: 'P1', title: `Async backlog ${Math.round(frame.asyncDelaySec)}s` });
  if (frame.duplicatesPerSec > 0.05) alerts.push({ id: 'dups', severity: 'P0', title: 'Duplicate charges' });
  return alerts;
}

/** Symptom lines comparing baseline to now — what an on-call engineer would see first. */
export function symptomLines(frame: SimFrame, base: Baseline, design: Design, registry: Registry, platform: PlatformConfig): string[] {
  const lines = [
    `P99 latency: ${Math.round(base.p99)}ms → ${Math.round(frame.p99)}ms`,
    `Error rate: ${(base.errorRate * 100).toFixed(1)}% → ${(frame.errorRate * 100).toFixed(1)}%`,
  ];
  if (frame.asyncDelaySec > 1 || base.asyncDelaySec > 1) lines.push(`Async delay: ${Math.round(base.asyncDelaySec)}s → ${Math.round(frame.asyncDelaySec)}s`);
  if (!platform.metrics) {
    lines.push('(No component metrics deployed: you only see what clients see.)');
    return lines;
  }
  const changes = design.nodes
    .filter((n) => registry(n.kind).role !== 'client')
    .map((n) => ({ n, before: base.util[n.id] ?? 0, now: frame.nodes[n.id]?.utilization ?? 0, h: frame.nodes[n.id]?.health }))
    .sort((a, b) => b.now - b.before - (a.now - a.before));
  for (const c of changes.slice(0, 4)) {
    const name = c.n.label ?? registry(c.n.kind).label;
    if (c.h === 'down') lines.push(`${name}: DOWN`);
    else if (Math.abs(c.now - c.before) > 0.1) lines.push(`${name} utilization: ${pct(c.before)} → ${pct(c.now)}`);
    else lines.push(`${name}: ${c.h === 'healthy' ? 'healthy' : c.h}`);
  }
  return lines;
}
