import { getComponent } from '../catalog';
import type { EvaluationResult } from '../engine/evaluate';
import type { Design } from '../engine/types';
import type { Scenario } from '../scenarios/schema';

export const DIMENSIONS = ['scalability', 'availability', 'latency', 'consistency', 'cost', 'security', 'observability', 'complexity'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_LABEL: Record<Dimension, string> = {
  scalability: 'Scalability',
  availability: 'Availability',
  latency: 'Latency',
  consistency: 'Consistency',
  cost: 'Cost',
  security: 'Security',
  observability: 'Observability',
  complexity: 'Simplicity',
};

const WEIGHTS: Record<Dimension, number> = {
  scalability: 15,
  availability: 20,
  latency: 15,
  consistency: 10,
  cost: 15,
  security: 8,
  observability: 7,
  complexity: 10,
};

export interface ScoreReport {
  dims: Record<Dimension, number>;
  notes: Record<Dimension, string[]>;
  overall: number;
  spofs: { nodeId: string; label: string }[];
  overProvisioned: { nodeId: string; label: string; util: number; usd: number }[];
  biggestCost: { label: string; usd: number } | null;
  recommendation: string;
}

const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const labelOf = (d: Design, id: string) => {
  const n = d.nodes.find((x) => x.id === id);
  return n ? (n.label ?? getComponent(n.kind).label) : id;
};

export function scoreDesign(design: Design, scenario: Scenario, ev: EvaluationResult): ScoreReport {
  const notes: Record<Dimension, string[]> = {
    scalability: [],
    availability: [],
    latency: [],
    consistency: [],
    cost: [],
    security: [],
    observability: [],
    complexity: [],
  };
  const req = scenario.requirements;
  const peakNodes = ev.peakFrame.nodes;

  // Scalability: headroom over the required peak.
  const ratio = scenario.peakRps > 0 ? ev.maxSustainableRps / scenario.peakRps : 0;
  const scalability = ratio >= 2 ? 100 : ratio >= 1 ? 70 + 30 * (ratio - 1) : 70 * ratio;
  notes.scalability.push(`Sustains ~${Math.round(ev.maxSustainableRps).toLocaleString('en-US')} req/s (${ratio.toFixed(2)}× the required peak).`);
  if (ev.limitedBy) notes.scalability.push(`Limit: ${ev.limitedBy.explanation}`);

  // Availability on a log scale of the error budget used.
  const budgetErr = Math.max(1e-6, 1 - req.availability);
  const used = Math.max(1e-7, 1 - ev.availability);
  const availability = clamp(70 - 30 * Math.log10(used / budgetErr), 5, 100);
  notes.availability.push(`${(ev.availability * 100).toFixed(3)}% vs target ${(req.availability * 100).toFixed(2)}% (used ${Math.round((used / budgetErr) * 100)}% of the error budget).`);

  // Latency.
  const lr = ev.p99Peak / req.p99Ms;
  const latency = lr <= 0.5 ? 100 : lr <= 1 ? 100 - 80 * (lr - 0.5) : clamp(60 / Math.pow(lr, 1.5), 0, 60);
  notes.latency.push(`P99 at peak ${Math.round(ev.p99Peak)}ms vs ${req.p99Ms}ms target; during the incident ${Math.round(ev.p99Incident)}ms.`);

  // Consistency / correctness.
  let consistency = 100;
  if (ev.duplicates > 0.5) {
    consistency -= 50;
    notes.consistency.push(`${Math.round(ev.duplicates).toLocaleString('en-US')} duplicate side effects (e.g. double charges).`);
  }
  if (ev.lostMessages > 0.5) {
    consistency -= 30;
    notes.consistency.push(`${Math.round(ev.lostMessages).toLocaleString('en-US')} messages lost.`);
  }
  if (ev.staleReadRate > 0.01) {
    consistency -= 20;
    notes.consistency.push(`${(ev.staleReadRate * 100).toFixed(1)}% of reads were stale (replication lag).`);
  }
  for (const n of design.nodes) {
    if (n.kind === 'kafka' && n.config.dlq !== true && (peakNodes[n.id]?.inRps ?? 0) > 0) {
      consistency -= 10;
      notes.consistency.push('Kafka without a dead-letter queue: poison messages are redelivered forever.');
    }
  }
  if (!notes.consistency.length) notes.consistency.push('No duplicates, losses or stale reads observed.');

  // Cost.
  const c = ev.cost / Math.max(1, req.budget);
  let cost = c <= 0.6 ? 100 : c <= 1 ? 100 - 75 * (c - 0.6) : clamp(70 - 100 * (c - 1));
  notes.cost.push(`$${Math.round(ev.cost).toLocaleString('en-US')}/month vs $${req.budget.toLocaleString('en-US')} budget (${Math.round(c * 100)}%).`);
  const overProvisioned: ScoreReport['overProvisioned'] = [];
  for (const g of ev.costBreakdown) {
    const usd = g.lines.reduce((a, l) => a + l.usd, 0);
    const u = ev.peakNodeUtil[g.nodeId];
    if (g.nodeId !== '__platform' && usd > 300 && u !== undefined && u < 0.15) {
      overProvisioned.push({ nodeId: g.nodeId, label: g.label, util: u, usd });
      cost -= 5;
    }
  }
  if (overProvisioned.length) notes.cost.push(`Over-provisioned at peak: ${overProvisioned.map((o) => `${o.label} (${Math.round(o.util * 100)}%)`).join(', ')}.`);
  cost = clamp(cost);
  let biggestCost: ScoreReport['biggestCost'] = null;
  for (const g of ev.costBreakdown) for (const l of g.lines) if (!biggestCost || l.usd > biggestCost.usd) biggestCost = { label: `${g.label}: ${l.label}`, usd: l.usd };

  // Security.
  let security = 100;
  const roleOf = (id: string) => {
    const n = design.nodes.find((x) => x.id === id);
    return n ? getComponent(n.kind).role : undefined;
  };
  for (const e of design.edges) {
    const s = roleOf(e.source);
    const t = roleOf(e.target);
    if (s === 'client' && (t === 'db' || t === 'cache')) {
      security -= 40;
      notes.security.push('Clients talk directly to a data store.');
    } else if (s === 'client' && t === 'compute') {
      security -= 10;
      notes.security.push('Clients hit app servers directly (no LB/gateway in front).');
    }
  }
  const gateways = design.nodes.filter((n) => n.kind === 'apiGateway');
  const hasAbuse = scenario.types.some((t) => t.malicious);
  if (hasAbuse && !gateways.some((g) => g.config.rateLimiting !== 'off')) {
    security -= 40;
    notes.security.push('Abusive traffic is expected but nothing rate-limits it.');
  }
  if (gateways.some((g) => g.config.auth !== true)) {
    security -= 10;
    notes.security.push('API gateway without authentication.');
  }
  if (!notes.security.length) notes.security.push('No obvious exposure; entry goes through LB/gateway.');
  security = clamp(security);

  // Observability.
  const p = design.platform;
  const observability = (p.metrics ? 35 : 0) + (p.logs ? 25 : 0) + (p.tracing ? 25 : 0) + (p.alerting && p.metrics ? 15 : 0);
  if (!p.metrics) notes.observability.push('No metrics: you cannot see which component is saturated.');
  if (!p.logs) notes.observability.push('No logs: error messages ("too many clients", timeouts) are invisible.');
  if (!p.tracing) notes.observability.push('No tracing: you cannot see where a slow request spends its time.');
  if (!p.alerting) notes.observability.push('No alerting: incidents are discovered by customers.');
  if (!notes.observability.length) notes.observability.push('Full metrics, logs, tracing and alerting.');

  // Simplicity.
  const unused = design.nodes.filter((n) => getComponent(n.kind).role !== 'client' && (peakNodes[n.id]?.inRps ?? 0) === 0);
  const kinds = new Set(design.nodes.map((n) => n.kind)).size;
  let complexity = 100 - unused.length * 10 - Math.max(0, kinds - 6) * 4 - Math.max(0, design.nodes.length - 10) * 3;
  if (unused.length) notes.complexity.push(`Unused components (no traffic): ${unused.map((n) => labelOf(design, n.id)).join(', ')}.`);
  notes.complexity.push(`${design.nodes.length} components of ${kinds} kinds.`);
  complexity = clamp(complexity);

  const dims: Record<Dimension, number> = {
    scalability: Math.round(clamp(scalability)),
    availability: Math.round(availability),
    latency: Math.round(clamp(latency)),
    consistency: Math.round(clamp(consistency)),
    cost: Math.round(cost),
    security: Math.round(security),
    observability: Math.round(observability),
    complexity: Math.round(complexity),
  };
  const wSum = DIMENSIONS.reduce((a, d) => a + WEIGHTS[d], 0);
  let overall = Math.round(DIMENSIONS.reduce((a, d) => a + dims[d] * WEIGHTS[d], 0) / wSum);
  if (!ev.passed) overall = Math.min(overall, 59);

  // SPOFs: non-redundant components carrying traffic.
  const spofs = design.nodes
    .filter((n) => {
      const def = getComponent(n.kind);
      return !['client', 'external'].includes(def.role) && (peakNodes[n.id]?.inRps ?? 0) > 0 && !def.redundant(n.config);
    })
    .map((n) => ({ nodeId: n.id, label: labelOf(design, n.id) }));

  let recommendation = 'Run chaos experiments (kill nodes, slow dependencies) to verify your redundancy assumptions.';
  const failed = ev.checks.filter((x) => !x.pass).map((x) => x.id);
  if (failed.includes('duplicates')) recommendation = 'Make side effects idempotent: store idempotency keys (Postgres/Redis) and pass them to the provider, so retries cannot charge twice.';
  else if ((failed.includes('availability') || failed.includes('p99')) && ev.incidentBottleneck) recommendation = `During the incident: ${ev.incidentBottleneck.explanation} ${ev.incidentBottleneck.advice}`;
  else if ((failed.includes('availability') || failed.includes('p99')) && ev.bottleneck) recommendation = `${ev.bottleneck.explanation} ${ev.bottleneck.advice}`;
  else if (failed.includes('async')) recommendation = 'Async processing falls behind: add consumers (and partitions), make consumers cheaper, or move heavy work off the hot path.';
  else if (failed.includes('budget')) recommendation = `Over budget. Biggest cost: ${biggestCost?.label ?? 'n/a'}. Cut over-provisioned components and move bytes to cheaper paths (CDN, object storage).`;
  else if (spofs.length) recommendation = `Remove single points of failure: ${spofs.map((s) => s.label).join(', ')}.`;
  else if (!p.metrics || !p.alerting) recommendation = 'Deploy metrics and alerting: you passed, but you would not know if you were failing.';

  return { dims, notes, overall, spofs, overProvisioned, biggestCost, recommendation };
}
