import { getComponent, hasComponent } from '../catalog';
import type { TimelinePoint } from '../engine/evaluate';
import type { Design } from '../engine/types';
import { DEFAULT_EDGE_CONFIG, DEFAULT_PLATFORM } from '../engine/types';

/** localStorage wrapper that never throws (private mode, blocked storage, quota). */
export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable: the app keeps working in memory */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

export interface VersionSummary {
  passed: boolean;
  overall: number;
  availability: number;
  p99: number;
  cost: number;
  maxRps: number;
  timeline: Pick<TimelinePoint, 't' | 'rps' | 'goodput' | 'errorRate' | 'p99'>[];
}

export interface SavedVersion {
  id: string;
  name: string;
  createdAt: number;
  design: Design;
  summary?: VersionSummary;
}

const vKey = (scope: string) => `al.versions.${scope}`;
const dKey = (scope: string) => `al.draft.${scope}`;

export const loadVersions = (scope: string): SavedVersion[] =>
  store
    .get<SavedVersion[]>(vKey(scope), [])
    .flatMap((v) => {
      const design = tryNormalize(v?.design);
      return design ? [{ ...v, design }] : [];
    });

export function saveVersion(scope: string, design: Design, summary?: VersionSummary): SavedVersion {
  const list = loadVersions(scope);
  // Next number after the highest existing "vN", so names stay unique after deletes.
  const next = Math.max(0, ...list.map((v) => Number(/^v(\d+)$/.exec(v.name)?.[1] ?? 0))) + 1;
  const v: SavedVersion = { id: `v${Date.now().toString(36)}`, name: `v${next}`, createdAt: Date.now(), design, summary };
  store.set(vKey(scope), [...list, v]);
  return v;
}

export function deleteVersion(scope: string, id: string): void {
  store.set(
    vKey(scope),
    loadVersions(scope).filter((v) => v.id !== id),
  );
}

export const loadDraft = (scope: string): Design | null => tryNormalize(store.get<unknown>(dKey(scope), null));
export const hasDraft = (scope: string): boolean => loadDraft(scope) !== null;
export const saveDraft = (scope: string, design: Design): void => store.set(dKey(scope), design);
export const clearDraft = (scope: string): void => store.remove(dKey(scope));

export function exportDesign(design: Design): string {
  return JSON.stringify({ format: 'architecture-lab/design@1', design }, null, 2);
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Validates a design from storage or a file and fills in anything older versions did not save
 * (component defaults, edge defaults, platform settings). Throws a readable error.
 */
export function normalizeDesign(raw: unknown): Design {
  if (!isObj(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) throw new Error('Not an Architecture Lab design: missing nodes/edges.');
  const nodes = raw.nodes.map((n, i) => {
    if (!isObj(n) || typeof n.id !== 'string' || typeof n.kind !== 'string') throw new Error(`Node #${i + 1} has no id or kind.`);
    if (!hasComponent(n.kind)) throw new Error(`Unknown component kind "${n.kind}".`);
    const pos = isObj(n.position) && typeof n.position.x === 'number' && typeof n.position.y === 'number' ? { x: n.position.x, y: n.position.y } : { x: 40 + i * 40, y: 60 + i * 40 };
    return {
      id: n.id,
      kind: n.kind,
      label: typeof n.label === 'string' ? n.label : undefined,
      config: { ...getComponent(n.kind).defaults, ...(isObj(n.config) ? (n.config as Design['nodes'][number]['config']) : {}) },
      position: pos,
      locked: n.locked === true || undefined,
      region: typeof n.region === 'string' ? n.region : undefined,
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  const edges = raw.edges
    .filter((e): e is Record<string, unknown> => isObj(e) && typeof e.source === 'string' && typeof e.target === 'string' && ids.has(e.source) && ids.has(e.target))
    .map((e) => ({
      id: typeof e.id === 'string' ? e.id : `${e.source}->${e.target}`,
      source: e.source as string,
      target: e.target as string,
      config: { ...DEFAULT_EDGE_CONFIG, ...(isObj(e.config) ? e.config : {}) },
    }));
  return { nodes, edges, platform: { ...DEFAULT_PLATFORM, ...(isObj(raw.platform) ? raw.platform : {}) } };
}

const tryNormalize = (raw: unknown): Design | null => {
  if (raw === null || raw === undefined) return null;
  try {
    return normalizeDesign(raw);
  } catch {
    return null;
  }
};

/** Parses and validates an exported design. Throws with a readable message on bad input. */
export function importDesign(json: string): Design {
  const parsed: unknown = JSON.parse(json);
  return normalizeDesign(isObj(parsed) && isObj(parsed.design) ? parsed.design : parsed);
}

/** Clarify / estimate answers kept with a scenario draft, so reopening it keeps the earlier phases. */
export interface PhaseProgress {
  asked: string[];
  clarifyDone: boolean;
  estimates: Record<string, string>;
  estimateDone: boolean;
  /** "What breaks first?" committed before the review: a node id, or 'none'. */
  prediction?: string | null;
}
const pKey = (scope: string) => `al.phases.${scope}`;
/** Reads saved phases, dropping anything malformed (hand-edited storage, older builds). */
export function loadPhases(scope: string): PhaseProgress | null {
  const raw = store.get<unknown>(pKey(scope), null);
  if (!isObj(raw)) return null;
  const estimates: Record<string, string> = {};
  if (isObj(raw.estimates)) for (const [k, v] of Object.entries(raw.estimates)) if (typeof v === 'string') estimates[k] = v;
  return {
    asked: Array.isArray(raw.asked) ? raw.asked.filter((x): x is string => typeof x === 'string') : [],
    clarifyDone: raw.clarifyDone === true,
    estimates,
    estimateDone: raw.estimateDone === true,
    prediction: typeof raw.prediction === 'string' ? raw.prediction : null,
  };
}
export const savePhases = (scope: string, p: PhaseProgress): void => store.set(pKey(scope), p);
export const clearPhases = (scope: string): void => store.remove(pKey(scope));
