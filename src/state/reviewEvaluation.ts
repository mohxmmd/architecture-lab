import { getComponent } from '../catalog';
import { evaluate, type EvaluationResult } from '../engine/evaluate';
import type { Design } from '../engine/types';
import { getScenario } from '../scenarios';
import { runTestCases, type TestCase } from '../scoring/testCases';

export interface ReviewEvaluation {
  evaluation: EvaluationResult;
  tests: TestCase[];
}

/** Everything the review page needs from the simulator. Pure; runs in the worker or on the main thread. */
export function runReviewEvaluation(design: Design, scenarioId: string): ReviewEvaluation {
  const s = getScenario(scenarioId);
  if (!s) throw new Error(`Unknown scenario ${scenarioId}`);
  const evaluation = evaluate(design, s, getComponent);
  return { evaluation, tests: runTestCases(design, s, evaluation) };
}
