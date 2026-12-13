import type { EvaluationResult } from '../engine/evaluate';
import type { Design } from '../engine/types';
import { runQuickEvaluation, runReviewEvaluation, type ReviewEvaluation } from './reviewEvaluation';

/**
 * A small pool of evaluation workers, so the review's solution panel can run several designs at
 * once. Each worker holds its own copy of the engine; two or three are plenty.
 */
const POOL_SIZE = Math.max(1, Math.min(3, (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 2) - 1 || 1));
/** A review is a few seconds of simulation; past this the worker is assumed stuck. */
const TIMEOUT_MS = 60_000;

interface Job {
  resolve: (r: never) => void;
  reject: (e: Error) => void;
}
interface Slot {
  worker: Worker;
  jobs: Map<number, Job>;
}

const slots: Slot[] = [];
let seq = 0;
let workersBroken = false;

function drop(slot: Slot) {
  slot.worker.terminate();
  const i = slots.indexOf(slot);
  if (i >= 0) slots.splice(i, 1);
  for (const j of slot.jobs.values()) j.reject(new Error('The evaluation worker stopped'));
  slot.jobs.clear();
}

function spawn(): Slot | null {
  if (workersBroken || typeof Worker === 'undefined') return null;
  try {
    const slot: Slot = { worker: new Worker(new URL('../workers/evaluate.worker.ts', import.meta.url), { type: 'module' }), jobs: new Map() };
    slot.worker.onmessage = (e: MessageEvent<{ id: number; result?: never; error?: string }>) => {
      const j = slot.jobs.get(e.data.id);
      slot.jobs.delete(e.data.id);
      if (!j) return;
      if (e.data.result) j.resolve(e.data.result);
      else j.reject(new Error(e.data.error ?? 'Evaluation failed'));
    };
    // A broken worker (e.g. blocked by the browser): its work falls back to the main thread, and
    // no more workers are started this session.
    slot.worker.onerror = () => {
      workersBroken = true;
      drop(slot);
    };
    slots.push(slot);
    return slot;
  } catch {
    workersBroken = true;
    return null;
  }
}

/** The least busy worker, starting another one while the pool is not full. */
function pick(): Slot | null {
  const idle = slots.find((s) => s.jobs.size === 0);
  if (idle) return idle;
  if (slots.length < POOL_SIZE) return spawn() ?? slots[0] ?? null;
  return slots.reduce<Slot | null>((a, s) => (!a || s.jobs.size < a.jobs.size ? s : a), null);
}

/** Runs `quick` or full evaluations in a worker; on the main thread when no worker is available, one crashes or times out. */
function run<T>(design: Design, scenarioId: string, quick: boolean, here: () => T): Promise<T> {
  const fallback = () => new Promise<T>((resolve) => resolve(here()));
  const slot = pick();
  if (!slot) return fallback();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (slot.jobs.delete(id)) {
        drop(slot);
        reject(new Error('timeout'));
      }
    }, TIMEOUT_MS);
    slot.jobs.set(id, {
      resolve: (r: T) => (clearTimeout(timer), resolve(r)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    slot.worker.postMessage({ id, design, scenarioId, quick });
  }).catch(fallback);
}

/**
 * Evaluates a design against a scenario in a Web Worker, falling back to the main thread when the
 * worker is unavailable, crashes or times out. Rejects only if the evaluation itself throws.
 */
export const evaluateDesign = (design: Design, scenarioId: string): Promise<ReviewEvaluation> => run(design, scenarioId, false, () => runReviewEvaluation(design, scenarioId));

/** The scenario run and capacity search only (no test cases): for the reference and alternative designs. */
export const evaluateQuick = (design: Design, scenarioId: string): Promise<EvaluationResult> => run(design, scenarioId, true, () => runQuickEvaluation(design, scenarioId));
