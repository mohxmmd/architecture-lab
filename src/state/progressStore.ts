import { create } from 'zustand';
import { getLab, POINTS_PER_CHALLENGE } from '../labs';
import { store } from '../persistence/storage';

export const RANKS = [
  { name: 'Junior Engineer', points: 0 },
  { name: 'Backend Engineer', points: 150 },
  { name: 'Senior Engineer', points: 450 },
  { name: 'Staff Engineer', points: 900 },
  { name: 'Principal Engineer', points: 1500 },
  { name: 'Distributed Systems Architect', points: 2400 },
];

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

export interface ProgressState {
  scenarios: Record<string, ScenarioProgress>;
  /** Completed challenge ids per lab. */
  labs: Record<string, string[]>;
  /** Best result per on-call shift / deploy drill, keyed `shift:<id>` or `drill:<id>`. */
  oncall: Record<string, { passed: boolean; bestScore: number; points: number }>;
  concepts: string[];
  stats: { systemsDesigned: number; incidentsSolved: number; failuresSurvived: number; maxRps: number; bestAvailability: number };
  record: (
    scenarioId: string,
    r: { score: number; passed: boolean; concepts: string[]; clarifyScore?: number; estimateScore?: number; diagnosedFirstTry?: boolean; solvedIncident: boolean; maxRps: number; availability: number; cost: number; stars: number },
  ) => { pointsGained: number };
  /** Returns true when the challenge was not completed before. */
  completeLabChallenge: (labId: string, challengeId: string) => boolean;
  recordOnCall: (key: string, r: { passed: boolean; score: number; concepts: string[] }) => { pointsGained: number };
  resetProgress: () => void;
}

const KEY = 'al.progress';
type Persisted = Pick<ProgressState, 'scenarios' | 'labs' | 'oncall' | 'concepts' | 'stats'>;
const empty = (): Persisted => ({
  scenarios: {},
  labs: {},
  oncall: {},
  concepts: [],
  stats: { systemsDesigned: 0, incidentsSolved: 0, failuresSurvived: 0, maxRps: 0, bestAvailability: 0 },
});

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown, fallback = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);

/**
 * Rebuilds progress from whatever is in storage: older builds, hand edits or a half-written value
 * must never crash the home page. Unknown fields are dropped, missing ones get defaults.
 */
export function sanitizeProgress(raw: unknown): Persisted {
  const e = empty();
  if (!isObj(raw)) return e;
  const scenarios: Record<string, ScenarioProgress> = {};
  if (isObj(raw.scenarios))
    for (const [id, v] of Object.entries(raw.scenarios)) {
      if (!isObj(v)) continue;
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
  if (isObj(raw.labs)) for (const [id, v] of Object.entries(raw.labs)) labs[id] = strings(v);
  const oncall: Persisted['oncall'] = {};
  if (isObj(raw.oncall)) for (const [id, v] of Object.entries(raw.oncall)) if (isObj(v)) oncall[id] = { passed: v.passed === true, bestScore: num(v.bestScore), points: num(v.points) };
  const st = isObj(raw.stats) ? raw.stats : {};
  return {
    scenarios,
    labs,
    oncall,
    concepts: strings(raw.concepts),
    stats: {
      systemsDesigned: num(st.systemsDesigned),
      incidentsSolved: num(st.incidentsSolved),
      failuresSurvived: num(st.failuresSurvived),
      maxRps: num(st.maxRps),
      bestAvailability: num(st.bestAvailability),
    },
  };
}

/** Points reward demonstrated understanding: passing, a good score, diagnosis, clarification and estimation. */
function pointsFor(r: Parameters<ProgressState['record']>[1]): number {
  let p = 0;
  if (r.passed) p += 100 + Math.max(0, r.score - 60) * 2;
  else p += Math.round(r.score / 4);
  if (r.diagnosedFirstTry) p += 40;
  else if (r.solvedIncident) p += 15;
  if (r.clarifyScore !== undefined) p += Math.round(r.clarifyScore * 30);
  if (r.estimateScore !== undefined) p += Math.round(r.estimateScore * 30);
  return p;
}

export const totalPoints = (p: Pick<Persisted, 'scenarios' | 'labs' | 'oncall'>) =>
  Object.values(p.scenarios).reduce((a, x) => a + x.points, 0) +
  Object.values(p.labs).reduce((a, ids) => a + ids.length * POINTS_PER_CHALLENGE, 0) +
  Object.values(p.oncall).reduce((a, x) => a + x.points, 0);

/** Monthly budget left over by the cheapest passing design of each scenario. */
export function budgetSaved(scenarios: Record<string, ScenarioProgress>, budgetOf: (id: string) => number | undefined): number {
  let total = 0;
  for (const id in scenarios) {
    const p = scenarios[id];
    const budget = budgetOf(id);
    if (p.passed && p.bestCost !== undefined && budget !== undefined) total += Math.max(0, budget - p.bestCost);
  }
  return total;
}

export function rankFor(points: number) {
  let idx = 0;
  RANKS.forEach((r, i) => {
    if (points >= r.points) idx = i;
  });
  const next = RANKS[idx + 1];
  return { rank: RANKS[idx], next, progress: next ? (points - RANKS[idx].points) / (next.points - RANKS[idx].points) : 1 };
}

export const useProgress = create<ProgressState>((set, get) => ({
  ...sanitizeProgress(store.get<unknown>(KEY, null)),
  record(scenarioId, r) {
    const st = get();
    const prev = st.scenarios[scenarioId];
    const pts = pointsFor(r);
    const best = Math.max(prev?.points ?? 0, pts);
    const entry: ScenarioProgress = {
      bestScore: Math.max(prev?.bestScore ?? 0, r.score),
      passed: (prev?.passed ?? false) || r.passed,
      attempts: (prev?.attempts ?? 0) + 1,
      clarifyScore: r.clarifyScore ?? prev?.clarifyScore,
      estimateScore: r.estimateScore ?? prev?.estimateScore,
      diagnosedFirstTry: prev?.diagnosedFirstTry || r.diagnosedFirstTry,
      incidentSolved: prev?.incidentSolved || r.solvedIncident,
      bestCost: r.passed ? Math.min(prev?.bestCost ?? Infinity, r.cost) : prev?.bestCost,
      stars: Math.max(prev?.stars ?? 0, r.stars),
      points: best,
    };
    const concepts = r.passed ? Array.from(new Set([...st.concepts, ...r.concepts])) : st.concepts;
    // Each stat counts a scenario once, when it first becomes true, not on every resubmission.
    const stats = {
      systemsDesigned: st.stats.systemsDesigned + (prev ? 0 : 1),
      incidentsSolved: st.stats.incidentsSolved + (r.solvedIncident && !prev?.incidentSolved ? 1 : 0),
      failuresSurvived: st.stats.failuresSurvived + (r.passed && !prev?.passed ? 1 : 0),
      maxRps: Math.max(st.stats.maxRps, r.passed ? r.maxRps : 0),
      bestAvailability: Math.max(st.stats.bestAvailability, r.passed ? r.availability : 0),
    };
    const next = { scenarios: { ...st.scenarios, [scenarioId]: entry }, labs: st.labs, oncall: st.oncall, concepts, stats };
    set(next);
    store.set(KEY, next);
    return { pointsGained: best - (prev?.points ?? 0) };
  },
  completeLabChallenge(labId, challengeId) {
    const st = get();
    const lab = getLab(labId);
    const done = st.labs[labId] ?? [];
    if (!lab || done.includes(challengeId) || !lab.challenges.some((c) => c.id === challengeId)) return false;
    const ids = [...done, challengeId];
    // A lab's concepts count as mastered once every challenge in it is done.
    const finished = lab.challenges.every((c) => ids.includes(c.id));
    const concepts = finished ? Array.from(new Set([...st.concepts, ...lab.concepts])) : st.concepts;
    const next = { scenarios: st.scenarios, labs: { ...st.labs, [labId]: ids }, oncall: st.oncall, concepts, stats: st.stats };
    set(next);
    store.set(KEY, next);
    return true;
  },
  recordOnCall(key, r) {
    const st = get();
    const prev = st.oncall[key];
    // Passing is what counts; the score adds a bonus.
    const pts = r.passed ? 60 + Math.round(r.score / 2) : Math.round(r.score / 5);
    const entry = { passed: (prev?.passed ?? false) || r.passed, bestScore: Math.max(prev?.bestScore ?? 0, r.score), points: Math.max(prev?.points ?? 0, pts) };
    const concepts = r.passed ? Array.from(new Set([...st.concepts, ...r.concepts])) : st.concepts;
    const stats = { ...st.stats, incidentsSolved: st.stats.incidentsSolved + (r.passed && key.startsWith('shift:') ? 1 : 0) };
    const next = { scenarios: st.scenarios, labs: st.labs, oncall: { ...st.oncall, [key]: entry }, concepts, stats };
    set(next);
    store.set(KEY, next);
    return { pointsGained: entry.points - (prev?.points ?? 0) };
  },
  resetProgress() {
    const e = empty();
    set(e);
    store.set(KEY, e);
  },
}));
