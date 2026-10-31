import type { Design } from '../engine/types';
import { runReviewEvaluation, type ReviewEvaluation } from './reviewEvaluation';

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (r: ReviewEvaluation) => void; reject: (e: Error) => void }>();
/** A review is a few seconds of simulation; past this the worker is assumed stuck. */
const TIMEOUT_MS = 60_000;

function dropWorker() {
  worker?.terminate();
  worker = null;
  for (const w of waiting.values()) w.reject(new Error('The evaluation worker stopped'));
  waiting.clear();
}

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('../workers/evaluate.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: ReviewEvaluation; error?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (!w) return;
      if (e.data.result) w.resolve(e.data.result);
      else w.reject(new Error(e.data.error ?? 'Evaluation failed'));
    };
    // A broken worker (e.g. blocked by the browser): pending work falls back to the main thread.
    worker.onerror = dropWorker;
    return worker;
  } catch {
    return null;
  }
}

const evaluateHere = (design: Design, scenarioId: string) => new Promise<ReviewEvaluation>((resolve) => resolve(runReviewEvaluation(design, scenarioId)));

/**
 * Evaluates a design against a scenario in a Web Worker, falling back to the main thread when the
 * worker is unavailable, crashes or times out. Rejects only if the evaluation itself throws.
 */
export function evaluateDesign(design: Design, scenarioId: string): Promise<ReviewEvaluation> {
  const w = getWorker();
  if (!w) return evaluateHere(design, scenarioId);
  const id = ++seq;
  return new Promise<ReviewEvaluation>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (waiting.delete(id)) {
        dropWorker();
        reject(new Error('timeout'));
      }
    }, TIMEOUT_MS);
    waiting.set(id, {
      resolve: (r) => (clearTimeout(timer), resolve(r)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    w.postMessage({ id, design, scenarioId });
  }).catch(() => evaluateHere(design, scenarioId));
}
