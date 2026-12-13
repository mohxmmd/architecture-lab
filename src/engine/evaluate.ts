import { findBottleneck, findMaxSustainableRps, type Bottleneck } from './analysis';
import { regionOf } from './regions';
import { interpolate } from './traffic';
import { Simulator, type Registry } from './simulator';
import type { CostLine, Design, Flow, Health, RequestType, SimFrame, SimScenarioContext } from './types';

export interface Requirements {
  availability: number;
  p99Ms: number;
  budget: number;
  maxAsyncDelaySec?: number;
  maxDuplicates?: number;
  maxLostMessages?: number;
  maxStaleReadRate?: number;
  /** Recovery time objective: seconds from the incident until the system is healthy again. */
  maxRtoSec?: number;
  /** Recovery point objective: seconds of acknowledged writes that can be lost to the incident. */
  maxRpoSec?: number;
}

export interface IncidentSpec {
  atSec: number;
  durationSec: number;
  failure: string;
  /** Node id in the player's design, a selector like "role:cache" / "kind:redis", or "region:us-east" for regional failures. */
  target: string;
  params?: Record<string, number | string>;
}

export interface EvalSpec {
  types: RequestType[];
  peakRps: number;
  avgRps: number;
  context: Omit<SimScenarioContext, 'avgRps'>;
  timeline: { durationSec: number; keyframes: [number, number][] };
  incident?: IncidentSpec;
  requirements: Requirements;
  extraTraffic?: (design: Design, baseRps: number) => Flow;
}

export interface RequirementCheck {
  id: string;
  label: string;
  target: string;
  actual: string;
  pass: boolean;
}

export interface TimelinePoint {
  t: number;
  rps: number;
  goodput: number;
  errorRate: number;
  p99: number;
  asyncDelaySec: number;
  nodes: Record<string, { u: number; h: Health }>;
}

export interface EvaluationResult {
  availability: number;
  p50Peak: number;
  p99Peak: number;
  p99Incident: number;
  maxErrorRate: number;
  maxAsyncDelaySec: number;
  duplicates: number;
  lostMessages: number;
  staleReadRate: number;
  cost: number;
  costBreakdown: { nodeId: string; label: string; lines: CostLine[] }[];
  peakNodeUtil: Record<string, number>;
  peakFrame: SimFrame;
  bottleneck: Bottleneck | null;
  incidentBottleneck: Bottleneck | null;
  checks: RequirementCheck[];
  passed: boolean;
  timeline: TimelinePoint[];
  maxSustainableRps: number;
  limitedBy: Bottleneck | null;
}

/** Resolves an incident target selector against a design. */
export function resolveTarget(design: Design, target: string, registry: Registry): string | null {
  if (target.includes('|')) {
    for (const t of target.split('|')) {
      const r = resolveTarget(design, t, registry);
      if (r) return r;
    }
    return null;
  }
  if (target.startsWith('role:')) {
    const role = target.slice(5);
    return design.nodes.find((n) => registry(n.kind).role === role)?.id ?? null;
  }
  if (target.startsWith('region:')) {
    const region = target.slice(7);
    return design.nodes.some((n) => regionOf(n) === region) ? region : null;
  }
  if (target.startsWith('kind:')) {
    const kind = target.slice(5);
    return design.nodes.find((n) => n.kind === kind)?.id ?? null;
  }
  return design.nodes.some((n) => n.id === target) ? target : null;
}

const pctOf = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

export const fmtPct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;

/** Runs the scenario timeline headlessly (with its incident) and checks requirements. */
export function evaluate(design: Design, spec: EvalSpec, registry: Registry, opts: { seed?: number; withIncident?: boolean; capacitySearch?: boolean } = {}): EvaluationResult {
  const scenario: SimScenarioContext = { ...spec.context, avgRps: spec.avgRps };
  const traffic = (t: number) => spec.peakRps * interpolate(spec.timeline.keyframes, t);
  const sim = new Simulator({ design, types: spec.types, traffic, scenario, registry, seed: opts.seed ?? 11, extraTraffic: spec.extraTraffic, samples: 120 });
  const inc = opts.withIncident === false ? undefined : spec.incident;
  const incTarget = inc ? resolveTarget(design, inc.target, registry) : null;
  const ticks = Math.round(spec.timeline.durationSec * 10);
  let attempted = 0;
  let good = 0;
  let maxErr = 0;
  let maxDelay = 0;
  let dup = 0;
  let lost = 0;
  let stale = 0;
  let legitTotal = 0;
  let rpo = 0;
  let prev: SimFrame | null = null;
  let recoveredAt: number | null = null;
  const peakP99: number[] = [];
  const peakP50: number[] = [];
  const incP99: number[] = [];
  const timeline: TimelinePoint[] = [];
  const peakUtil: Record<string, number> = {};
  let peakFrame: SimFrame | null = null;
  let worstIncFrame: SimFrame | null = null;
  const incEnd = inc ? inc.atSec + inc.durationSec : -1;
  // The bill is read in steady state, just before the incident: an outage or failover at the end of
  // the run would otherwise skew usage-based lines (egress, requests) toward whatever was serving then.
  let bill: ReturnType<Simulator['costBreakdown']> | null = null;
  for (let i = 0; i < ticks; i++) {
    if (inc && incTarget && i === Math.round(inc.atSec * 10)) bill = sim.costBreakdown();
    if (inc && incTarget && i === Math.round(inc.atSec * 10)) sim.injectFailure(inc.failure, incTarget, inc.params ?? {}, inc.durationSec);
    const f = sim.step();
    // Measured on the last healthy frame: a node that is already down reports no metrics.
    if (inc && incTarget && i === Math.round(inc.atSec * 10) && prev) rpo = rpoAt(prev, design, registry, incTarget);
    prev = f;
    if (inc && f.t > inc.atSec) {
      if (f.errorRate > 0.01) recoveredAt = null;
      else recoveredAt ??= f.t;
    }
    attempted += f.attemptedRps;
    good += f.goodputRps;
    legitTotal += f.legitRps;
    maxErr = Math.max(maxErr, f.errorRate);
    if (f.t > 10) maxDelay = Math.max(maxDelay, f.asyncDelaySec);
    dup += f.duplicatesPerSec * 0.1;
    lost += f.lostPerSec * 0.1;
    stale += f.staleReadRate * f.legitRps;
    const mult = interpolate(spec.timeline.keyframes, f.t);
    const inIncident = inc ? f.t >= inc.atSec && f.t < incEnd + 15 : false;
    if (inIncident) {
      incP99.push(f.p99);
      if (!worstIncFrame || f.errorRate + f.p99 / 1e4 > worstIncFrame.errorRate + worstIncFrame.p99 / 1e4) worstIncFrame = f;
    } else if (mult >= 0.85 && f.t > 5) {
      peakP99.push(f.p99);
      peakP50.push(f.p50);
      if (!peakFrame || f.legitRps >= peakFrame.legitRps) peakFrame = f;
      for (const id in f.nodes) peakUtil[id] = Math.max(peakUtil[id] ?? 0, f.nodes[id].utilization);
    }
    if (i % 10 === 0) {
      const nodes: TimelinePoint['nodes'] = {};
      for (const id in f.nodes) nodes[id] = { u: f.nodes[id].utilization, h: f.nodes[id].health };
      timeline.push({ t: f.t, rps: f.legitRps, goodput: f.goodputRps, errorRate: f.errorRate, p99: f.p99, asyncDelaySec: f.asyncDelaySec, nodes });
    }
  }
  const last = sim.lastFrame!;
  const pf = peakFrame ?? last;
  const availability = attempted > 0 ? good / attempted : 1;
  const p99Peak = pctOf(peakP99, 0.9);
  bill ??= sim.costBreakdown();
  const cost = bill.reduce((a, g) => a + g.lines.reduce((s, l) => s + l.usd, 0), 0);
  const req = spec.requirements;
  const staleRate = legitTotal > 0 ? stale / legitTotal : 0;
  const checks: RequirementCheck[] = [
    { id: 'availability', label: 'Availability (whole run, incl. incident)', target: `≥ ${fmtPct(req.availability)}`, actual: fmtPct(availability, 3), pass: availability >= req.availability },
    { id: 'p99', label: 'P99 latency at peak', target: `≤ ${req.p99Ms} ms`, actual: `${Math.round(p99Peak)} ms`, pass: p99Peak <= req.p99Ms },
    { id: 'budget', label: 'Monthly cost', target: `≤ $${req.budget.toLocaleString('en-US')}`, actual: `$${Math.round(cost).toLocaleString('en-US')}`, pass: cost <= req.budget },
  ];
  if (req.maxAsyncDelaySec !== undefined)
    checks.push({ id: 'async', label: 'Max async processing delay', target: `≤ ${req.maxAsyncDelaySec} s`, actual: `${maxDelay.toFixed(1)} s`, pass: maxDelay <= req.maxAsyncDelaySec });
  if (req.maxDuplicates !== undefined)
    checks.push({ id: 'duplicates', label: 'Duplicate side effects (e.g. double charges)', target: `≤ ${req.maxDuplicates}`, actual: `${Math.round(dup)}`, pass: dup <= req.maxDuplicates + 0.5 });
  if (req.maxLostMessages !== undefined)
    checks.push({ id: 'lost', label: 'Lost messages', target: `≤ ${req.maxLostMessages}`, actual: `${Math.round(lost)}`, pass: lost <= req.maxLostMessages + 0.5 });
  if (req.maxRtoSec !== undefined) {
    const rto = inc ? (recoveredAt === null ? Infinity : Math.max(0, recoveredAt - inc.atSec)) : 0;
    checks.push({ id: 'rto', label: 'Recovery time (RTO)', target: `≤ ${req.maxRtoSec} s`, actual: Number.isFinite(rto) ? `${Math.round(rto)} s` : 'never', pass: rto <= req.maxRtoSec });
  }
  if (req.maxRpoSec !== undefined)
    checks.push({ id: 'rpo', label: 'Data loss window (RPO)', target: `≤ ${req.maxRpoSec} s`, actual: rpo >= 3600 ? '≥ 1 h (restore from backup)' : `${rpo.toFixed(1)} s`, pass: rpo <= req.maxRpoSec });
  if (req.maxStaleReadRate !== undefined)
    checks.push({ id: 'stale', label: 'Stale reads', target: `≤ ${fmtPct(req.maxStaleReadRate)}`, actual: fmtPct(staleRate), pass: staleRate <= req.maxStaleReadRate });

  const cap =
    opts.capacitySearch === false
      ? { rps: 0, limitedBy: null }
      : findMaxSustainableRps({
          design,
          types: spec.types,
          scenario,
          registry,
          peakRps: spec.peakRps,
          p99Target: req.p99Ms,
          extraTraffic: spec.extraTraffic,
        });
  return {
    availability,
    p50Peak: pctOf(peakP50, 0.5),
    p99Peak,
    p99Incident: pctOf(incP99, 0.9),
    maxErrorRate: maxErr,
    maxAsyncDelaySec: maxDelay,
    duplicates: dup,
    lostMessages: lost,
    staleReadRate: staleRate,
    cost,
    costBreakdown: bill,
    peakNodeUtil: peakUtil,
    peakFrame: pf,
    bottleneck: findBottleneck(pf, design, registry, 0.7),
    incidentBottleneck: worstIncFrame ? findBottleneck(worstIncFrame, design, registry, 0.7) : null,
    checks,
    passed: checks.every((c) => c.pass),
    timeline,
    maxSustainableRps: cap.rps,
    limitedBy: cap.limitedBy,
  };
}

/**
 * Seconds of acknowledged writes at risk when `target` (a node id or a region) fails:
 * the worst `rpoSec` reported by a database the failure takes out.
 */
function rpoAt(f: SimFrame, design: Design, registry: Registry, target: string): number {
  const hit = design.nodes.filter((n) => n.id === target || regionOf(n) === target);
  let worst = 0;
  for (const n of hit) if (registry(n.kind).role === 'db') worst = Math.max(worst, f.nodes[n.id]?.extra.rpoSec ?? 0);
  return worst;
}
