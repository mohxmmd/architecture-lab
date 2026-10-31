import type { EvaluationResult } from '../engine/evaluate';
import type { Scenario } from '../scenarios/schema';
import type { ScoreReport } from './score';

/**
 * The mission result: how well the design met the brief, and what it cost against the budget.
 * Stars: 1 = every requirement met, 2 = and an architecture score of 70+, 3 = and a score of 85+
 * while using at most 80% of the budget.
 */
export interface MissionResult {
  stars: 0 | 1 | 2 | 3;
  grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
  budget: number;
  cost: number;
  /** Cost ÷ budget. */
  budgetUsed: number;
  /** Budget − cost per month; negative when over budget. */
  saved: number;
  /** Monthly cost of nodes under 15% load at peak (see `overProvisioned` in score.ts): money a tighter design could still save. */
  idleSpend: number;
  verdict: string;
}

export const STAR_RULES = ['Meet every requirement', 'Architecture score 70+', 'Score 85+ using ≤ 80% of the budget'];

export function gradeFor(score: number): MissionResult['grade'] {
  return score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : score >= 50 ? 'D' : 'F';
}

const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;

export function missionResult(s: Scenario, ev: EvaluationResult, score: ScoreReport): MissionResult {
  const budget = s.requirements.budget;
  const cost = ev.cost;
  const budgetUsed = budget > 0 ? cost / budget : 0;
  const saved = budget - cost;
  const idleSpend = score.overProvisioned.reduce((a, x) => a + x.usd, 0);
  const stars: MissionResult['stars'] = !ev.passed ? 0 : score.overall >= 85 && budgetUsed <= 0.8 ? 3 : score.overall >= 70 ? 2 : 1;
  const idle = score.overProvisioned.length
    ? ` ${score.overProvisioned.map((x) => x.label).join(', ')} stayed under 15% load at peak (${usd(idleSpend)}/month): that is where a tighter design saves more.`
    : '';
  const pct = Math.round(budgetUsed * 100);
  let verdict: string;
  if (saved < 0)
    verdict = `Over budget by ${usd(saved)}/month (${pct}% of the budget). ${score.biggestCost ? `The biggest line is ${score.biggestCost.label} at ${usd(score.biggestCost.usd)}/month.` : ''}${idle || ' Look for a cheaper component that removes the same bottleneck (a cache instead of a bigger database, a CDN instead of app egress).'}`;
  else if (!ev.passed)
    verdict = `Within budget (${pct}% used), but cheap does not count until the requirements hold. Spend the remaining ${usd(saved)}/month on the bottleneck first.`;
  else if (budgetUsed <= 0.5)
    verdict = `Very lean: ${pct}% of the budget, saving ${usd(saved)}/month (${usd(saved * 12)}/year). Check the headroom: the incident is when a lean design pays for it.${idle}`;
  else if (budgetUsed <= 0.8) verdict = `Efficient: ${pct}% of the budget, saving ${usd(saved)}/month (${usd(saved * 12)}/year) while meeting every requirement.${idle}`;
  else verdict = `Within budget but close: ${pct}% used, saving ${usd(saved)}/month. Fine for today; there is little room to grow.${idle}`;
  return { stars, grade: gradeFor(score.overall), budget, cost, budgetUsed, saved, idleSpend, verdict };
}

export interface PredictionOutcome {
  correct: boolean;
  /** Node id of what actually broke first, 'none' when the design held, or null when it failed on something other than load (e.g. cost). */
  actual: string | null;
  explanation: string;
}

/**
 * Judges a "what breaks first?" prediction. What breaks first is the component already saturated
 * at normal peak, else the one that saturated during the incident; a passing design held.
 */
export function judgePrediction(prediction: string, ev: EvaluationResult, labelOf: (nodeId: string) => string, wiringHint = ''): PredictionOutcome {
  const first = ev.passed ? null : ev.bottleneck && ev.bottleneck.util >= 1 ? ev.bottleneck : (ev.incidentBottleneck ?? ev.bottleneck);
  const actual = ev.passed ? 'none' : (first?.nodeId ?? null);
  const said = prediction === 'none' ? 'that it would hold' : labelOf(prediction);
  if (actual === 'none')
    return { correct: prediction === 'none', actual, explanation: prediction === 'none' ? 'You called it: the design held every requirement.' : `You expected ${said} to break, but the design held. It had more headroom than you thought.` };
  if (actual === null) {
    const failed = ev.checks.filter((c) => !c.pass).map((c) => c.label.toLowerCase());
    return { correct: false, actual, explanation: wiringHint || `No component saturated: the design failed on ${failed.join(' and ') || 'its requirements'}, not on load.` };
  }
  const correct = prediction === actual;
  return {
    correct,
    actual,
    explanation: correct ? `You called it: ${first!.explanation}` : `You predicted ${said}, but ${labelOf(actual)} broke first. ${first!.explanation}`,
  };
}
