import { getComponent } from '../src/catalog';
import { evaluate } from '../src/engine/evaluate';
import { REGIONS } from '../src/engine/regions';
import { DEFAULT_EDGE_CONFIG, type Config, type Design, type EdgeConfig } from '../src/engine/types';
import { normalizeDesign } from '../src/persistence/storage';
import { getScenario } from '../src/scenarios';
import { missionResult } from '../src/scoring/result';
import { scoreDesign } from '../src/scoring/score';

export const MAX_NODES = 60;
export const MAX_EDGES = 200;

export class DesignError extends Error {}

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const BACKOFFS: EdgeConfig['backoff'][] = ['none', 'exponential', 'exponential_jitter'];
const CLOUDS = ['generic', 'aws', 'gcp', 'azure'] as const;

/**
 * Makes an untrusted design safe to simulate and fair to rank: structure checked, size capped,
 * every config value limited to what the Inspector allows (no negative instance counts for a
 * cheaper bill, no billion-node clusters to burn CPU), and locked scenario nodes (users, external
 * providers) reset to the scenario's own settings.
 */
export function sanitizeDesign(raw: unknown, scenarioId?: string): Design {
  let d: Design;
  try {
    d = normalizeDesign(raw);
  } catch (err) {
    throw new DesignError((err as Error).message);
  }
  if (d.nodes.length > MAX_NODES) throw new DesignError(`A design can have at most ${MAX_NODES} components.`);
  if (d.edges.length > MAX_EDGES) throw new DesignError(`A design can have at most ${MAX_EDGES} connections.`);
  if (new Set(d.nodes.map((n) => n.id)).size !== d.nodes.length) throw new DesignError('Two components share an id.');
  const starter = scenarioId ? getScenario(scenarioId)?.starter : undefined;
  const nodes = d.nodes.map((n) => {
    const locked = starter?.nodes.find((s) => s.id === n.id && s.locked);
    if (locked) return { ...n, kind: locked.kind, config: structuredClone(locked.config), locked: true as const };
    const def = getComponent(n.kind);
    const config: Config = { ...def.defaults };
    for (const f of def.configSchema) {
      const v = n.config[f.key];
      if (f.type === 'number') config[f.key] = clamp(v, f.min, f.max, Number(def.defaults[f.key] ?? f.min));
      else if (f.type === 'boolean') config[f.key] = typeof v === 'boolean' ? v : def.defaults[f.key];
      else config[f.key] = typeof v === 'string' && f.options.some((o) => o.value === v) ? v : def.defaults[f.key];
    }
    return {
      ...n,
      id: n.id.slice(0, 64),
      label: n.label?.slice(0, 60),
      config,
      region: n.region && (REGIONS as readonly string[]).includes(n.region) ? n.region : undefined,
      position: { x: clamp(n.position.x, -1e5, 1e5, 0), y: clamp(n.position.y, -1e5, 1e5, 0) },
    };
  });
  const edges = d.edges.map((e) => ({
    ...e,
    id: e.id.slice(0, 140),
    config: {
      timeoutMs: clamp(e.config.timeoutMs, 10, 60_000, DEFAULT_EDGE_CONFIG.timeoutMs),
      retries: Math.round(clamp(e.config.retries, 0, 10, 0)),
      backoff: BACKOFFS.includes(e.config.backoff) ? e.config.backoff : DEFAULT_EDGE_CONFIG.backoff,
      retryBudget: clamp(e.config.retryBudget, 0, 1, 0),
      circuitBreaker: e.config.circuitBreaker === true,
    },
  }));
  const p = d.platform;
  const platform = {
    metrics: p.metrics === true,
    logs: p.logs === true,
    tracing: p.tracing === true,
    alerting: p.alerting === true,
    ...(p.cloud && (CLOUDS as readonly string[]).includes(p.cloud) ? { cloud: p.cloud } : {}),
  };
  return { nodes, edges, platform };
}

export interface Verified {
  passed: boolean;
  score: number;
  cost: number;
  stars: number;
  availability: number;
  p99Ms: number;
}

/** Scores a submission exactly as the browser's review does, but with numbers the server computed. */
export function verifySubmission(scenarioId: string, rawDesign: unknown): { design: Design; result: Verified } {
  const s = getScenario(scenarioId);
  if (!s) throw new DesignError(`Unknown scenario "${scenarioId}".`);
  const design = sanitizeDesign(rawDesign, scenarioId);
  if (!design.nodes.some((n) => getComponent(n.kind).role === 'client')) throw new DesignError('The design has no Users node.');
  const ev = evaluate(design, s, getComponent);
  const score = scoreDesign(design, s, ev);
  const r = missionResult(s, ev, score);
  return { design, result: { passed: ev.passed, score: score.overall, cost: ev.cost, stars: r.stars, availability: ev.availability, p99Ms: ev.p99Peak } };
}
