import type { ClarifyQuestion, EstimationItem, Scenario } from '../scenarios/schema';

export interface ClarifyResult {
  score: number;
  criticalAsked: number;
  criticalTotal: number;
  wasted: number;
  missed: ClarifyQuestion[];
}

/** Critical questions asked ÷ total critical, minus 0.1 per irrelevant question. */
export function clarifyScore(s: Scenario, asked: string[]): ClarifyResult {
  const critical = s.clarify.questions.filter((q) => q.quality === 'critical');
  const criticalAsked = critical.filter((q) => asked.includes(q.id)).length;
  const wasted = s.clarify.questions.filter((q) => q.quality === 'irrelevant' && asked.includes(q.id)).length;
  return {
    score: Math.max(0, Math.min(1, criticalAsked / Math.max(1, critical.length) - 0.1 * wasted)),
    criticalAsked,
    criticalTotal: critical.length,
    wasted,
    missed: critical.filter((q) => !asked.includes(q.id)),
  };
}

export interface EstimateRow {
  item: EstimationItem;
  value: number | null;
  ratio: number | null;
  verdict: 'great' | 'ok' | 'off' | 'missing';
}

/** Within 2× of the truth is great (1.0), within 4× ok (0.5), else off. */
export function estimateScore(s: Scenario, estimates: Record<string, string>): { score: number; rows: EstimateRow[] } {
  const rows: EstimateRow[] = s.estimation.map((item) => {
    const raw = estimates[item.id];
    const value = raw === undefined || raw.trim() === '' ? null : Number(raw.replace(/[,_\s]/g, ''));
    if (value === null || !Number.isFinite(value) || value <= 0) return { item, value: null, ratio: null, verdict: 'missing' };
    const ratio = value / item.truth;
    const f = Math.max(ratio, 1 / ratio);
    return { item, value, ratio, verdict: f <= 2 ? 'great' : f <= 4 ? 'ok' : 'off' };
  });
  const pts = rows.reduce((a, r) => a + (r.verdict === 'great' ? 1 : r.verdict === 'ok' ? 0.5 : 0), 0);
  return { score: rows.length ? pts / rows.length : 0, rows };
}
