import { parentPort } from 'node:worker_threads';
import { DesignError, verifySubmission } from './verify';

/** One verification per message: { id, scenarioId, design } → { id, ok, design, result } | { id, ok: false, error, userError }. */
parentPort!.on('message', (m: { id: number; scenarioId: string; design: unknown }) => {
  try {
    const { design, result } = verifySubmission(m.scenarioId, m.design);
    parentPort!.postMessage({ id: m.id, ok: true, design, result });
  } catch (err) {
    parentPort!.postMessage({ id: m.id, ok: false, error: (err as Error).message, userError: err instanceof DesignError });
  }
});
