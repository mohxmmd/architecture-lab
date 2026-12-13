/// <reference lib="webworker" />
import type { Design } from '../engine/types';
import { runQuickEvaluation, runReviewEvaluation } from '../state/reviewEvaluation';

/** Runs a scenario evaluation and its test cases (a few seconds of simulation) off the main thread; `quick` skips the test cases. */
self.onmessage = (e: MessageEvent<{ id: number; design: Design; scenarioId: string; quick?: boolean }>) => {
  const { id, design, scenarioId, quick } = e.data;
  try {
    self.postMessage({ id, result: quick ? runQuickEvaluation(design, scenarioId) : runReviewEvaluation(design, scenarioId) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
