/// <reference lib="webworker" />
import type { Design } from '../engine/types';
import { runReviewEvaluation } from '../state/reviewEvaluation';

/** Runs a scenario evaluation and its test cases (a few seconds of simulation) off the main thread. */
self.onmessage = (e: MessageEvent<{ id: number; design: Design; scenarioId: string }>) => {
  const { id, design, scenarioId } = e.data;
  try {
    self.postMessage({ id, result: runReviewEvaluation(design, scenarioId) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
