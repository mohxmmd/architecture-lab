/**
 * The saved shape of a player's progress, shared by the browser (localStorage) and the server
 * (cloud save). Pure: no React, no storage, so the server can validate and merge with the same rules.
 */

export interface ScenarioProgress {
  bestScore: number;
  passed: boolean;
  attempts: number;
  clarifyScore?: number;
  estimateScore?: number;
  diagnosedFirstTry?: boolean;
  incidentSolved?: boolean;
  /** Cheapest passing design, USD/month. */
  bestCost?: number;
  /** Best mission rating, 0–3 (see scoring/result.ts). */
  stars?: number;
  points: number;
}

export interface ProgressData {
  scenarios: Record<string, ScenarioProgress>;
  /** Completed challenge ids per lab. */
  labs: Record<string, string[]>;
  /** Best result per on-call shift / deploy drill, keyed `shift:<id>` or `drill:<id>`. */
  oncall: Record<string, { passed: boolean; bestScore: number; points: number }>;
  concepts: string[];
  stats: { systemsDesigned: number; incidentsSolved: number; failuresSurvived: number; maxRps: number; bestAvailability: number };
}

export const emptyProgress = (): ProgressData => ({
  scenarios: {},
  labs: {},
  oncall: {},
  concepts: [],
  stats: { systemsDesigned: 0, incidentsSolved: 0, failuresSurvived: 0, maxRps: 0, bestAvailability: 0 },
});

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown, fallback = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
/** Ids and keys are short; anything longer is junk or abuse (the server stores this blob). */
const okKey = (k: string) => k.length > 0 && k.length <= 120;

/**
 * Rebuilds progress from untrusted input (older builds, hand edits, a half-written value, an API
 * request). Unknown fields are dropped, missing ones get defaults, numbers are finite.
 */
export function sanitizeProgress(raw: unknown): ProgressData {
  const e = emptyProgress();
  if (!isObj(raw)) return e;
  const scenarios: Record<string, ScenarioProgress> = {};
  if (isObj(raw.scenarios))
    for (const [id, v] of Object.entries(raw.scenarios)) {
      if (!isObj(v) || !okKey(id)) continue;
      scenarios[id] = {
        bestScore: num(v.bestScore),
        passed: v.passed === true,
        attempts: num(v.attempts),
        clarifyScore: typeof v.clarifyScore === 'number' ? v.clarifyScore : undefined,
        estimateScore: typeof v.estimateScore === 'number' ? v.estimateScore : undefined,
        diagnosedFirstTry: v.diagnosedFirstTry === true || undefined,
        incidentSolved: v.incidentSolved === true || undefined,
        bestCost: typeof v.bestCost === 'number' && Number.isFinite(v.bestCost) ? v.bestCost : undefined,
        stars: Math.max(0, Math.min(3, Math.round(num(v.stars)))),
        points: num(v.points),
      };
    }
  const labs: Record<string, string[]> = {};
  if (isObj(raw.labs)) for (const [id, v] of Object.entries(raw.labs)) if (okKey(id)) labs[id] = strings(v).filter(okKey);
  const oncall: ProgressData['oncall'] = {};
  if (isObj(raw.oncall)) for (const [id, v] of Object.entries(raw.oncall)) if (isObj(v) && okKey(id)) oncall[id] = { passed: v.passed === true, bestScore: num(v.bestScore), points: num(v.points) };
  const st = isObj(raw.stats) ? raw.stats : {};
  return {
    scenarios,
    labs,
    oncall,
    concepts: strings(raw.concepts).filter(okKey),
    stats: {
      systemsDesigned: num(st.systemsDesigned),
      incidentsSolved: num(st.incidentsSolved),
      failuresSurvived: num(st.failuresSurvived),
      maxRps: num(st.maxRps),
      bestAvailability: num(st.bestAvailability),
    },
  };
}

const maxOpt = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.max(a, b));
const minOpt = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));

/**
 * Combines progress from two devices. Every field only ever improves (best score up, cheapest cost
 * down, passed once and forever, sets grow), so the merge is commutative, associative and
 * idempotent: devices can sync in any order, any number of times, and agree.
 */
export function mergeProgress(a: ProgressData, b: ProgressData): ProgressData {
  const scenarios: Record<string, ScenarioProgress> = { ...a.scenarios };
  for (const [id, y] of Object.entries(b.scenarios)) {
    const x = scenarios[id];
    scenarios[id] = !x
      ? y
      : {
          bestScore: Math.max(x.bestScore, y.bestScore),
          passed: x.passed || y.passed,
          attempts: Math.max(x.attempts, y.attempts),
          clarifyScore: maxOpt(x.clarifyScore, y.clarifyScore),
          estimateScore: maxOpt(x.estimateScore, y.estimateScore),
          diagnosedFirstTry: x.diagnosedFirstTry || y.diagnosedFirstTry || undefined,
          incidentSolved: x.incidentSolved || y.incidentSolved || undefined,
          bestCost: minOpt(x.bestCost, y.bestCost),
          stars: maxOpt(x.stars, y.stars),
          points: Math.max(x.points, y.points),
        };
  }
  const labs: Record<string, string[]> = { ...a.labs };
  for (const [id, ids] of Object.entries(b.labs)) labs[id] = union(labs[id] ?? [], ids);
  const oncall: ProgressData['oncall'] = { ...a.oncall };
  for (const [id, y] of Object.entries(b.oncall)) {
    const x = oncall[id];
    oncall[id] = x ? { passed: x.passed || y.passed, bestScore: Math.max(x.bestScore, y.bestScore), points: Math.max(x.points, y.points) } : y;
  }
  const s = (k: keyof ProgressData['stats']) => Math.max(a.stats[k], b.stats[k]);
  return {
    scenarios,
    labs,
    oncall,
    concepts: union(a.concepts, b.concepts),
    stats: {
      // Each scenario counts once, when first played: never fewer than the scenarios on record.
      systemsDesigned: Math.max(s('systemsDesigned'), Object.keys(scenarios).length),
      incidentsSolved: s('incidentsSolved'),
      failuresSurvived: s('failuresSurvived'),
      maxRps: s('maxRps'),
      bestAvailability: s('bestAvailability'),
    },
  };
}
