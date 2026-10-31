import { getComponent } from '../catalog';
import type { Design } from '../engine/types';

const nodeLabel = (d: Design, id: string) => {
  const n = d.nodes.find((x) => x.id === id);
  return n ? (n.label ?? getComponent(n.kind).label) : id;
};

/** Human-readable changes from design `a` to design `b`. */
export function diffDesigns(a: Design, b: Design): string[] {
  const out: string[] = [];
  const aIds = new Map(a.nodes.map((n) => [n.id, n]));
  const bIds = new Map(b.nodes.map((n) => [n.id, n]));
  for (const n of b.nodes) if (!aIds.has(n.id)) out.push(`+ added ${nodeLabel(b, n.id)}`);
  for (const n of a.nodes) if (!bIds.has(n.id)) out.push(`− removed ${nodeLabel(a, n.id)}`);
  for (const n of b.nodes) {
    const old = aIds.get(n.id);
    if (!old) continue;
    const def = getComponent(n.kind);
    if ((old.region ?? '') !== (n.region ?? '')) out.push(`~ ${nodeLabel(b, n.id)}: region ${old.region ?? 'default'} → ${n.region ?? 'default'}`);
    for (const f of def.configSchema) {
      const ov = old.config[f.key];
      const nv = n.config[f.key];
      if (ov !== nv) out.push(`~ ${nodeLabel(b, n.id)}: ${f.label} ${String(ov)} → ${String(nv)}`);
    }
  }
  const ek = (e: { source: string; target: string }) => `${e.source}>${e.target}`;
  const aE = new Map(a.edges.map((e) => [ek(e), e]));
  const bE = new Map(b.edges.map((e) => [ek(e), e]));
  for (const [k, e] of bE) {
    const old = aE.get(k);
    if (!old) {
      out.push(`+ connected ${nodeLabel(b, e.source)} → ${nodeLabel(b, e.target)}`);
      continue;
    }
    const changes: string[] = [];
    if (old.config.timeoutMs !== e.config.timeoutMs) changes.push(`timeout ${old.config.timeoutMs}→${e.config.timeoutMs}ms`);
    if (old.config.retries !== e.config.retries) changes.push(`retries ${old.config.retries}→${e.config.retries}`);
    if (old.config.backoff !== e.config.backoff) changes.push(`backoff ${old.config.backoff}→${e.config.backoff}`);
    if (old.config.circuitBreaker !== e.config.circuitBreaker) changes.push(`breaker ${e.config.circuitBreaker ? 'on' : 'off'}`);
    if (old.config.retryBudget !== e.config.retryBudget) changes.push(`retry budget ${old.config.retryBudget}→${e.config.retryBudget}`);
    if (changes.length) out.push(`~ ${nodeLabel(b, e.source)} → ${nodeLabel(b, e.target)}: ${changes.join(', ')}`);
  }
  for (const [k, e] of aE) if (!bE.has(k)) out.push(`− disconnected ${nodeLabel(a, e.source)} → ${nodeLabel(a, e.target)}`);
  for (const key of ['metrics', 'logs', 'tracing', 'alerting'] as const)
    if (a.platform[key] !== b.platform[key]) out.push(`~ observability: ${key} ${b.platform[key] ? 'on' : 'off'}`);
  return out;
}
