import { Worker } from 'node:worker_threads';
import type { Design } from '../src/engine/types';
import { DesignError, type Verified } from './verify';

export class BusyError extends Error {}

interface Job {
  id: number;
  scenarioId: string;
  design: unknown;
  resolve: (r: { design: Design; result: Verified }) => void;
  reject: (e: Error) => void;
}

/**
 * A fixed set of worker threads running `verifySubmission`, so a ~1 s simulation never blocks the
 * event loop. Jobs queue up to `maxQueue`; beyond that callers get BusyError (HTTP 503). A job that
 * runs past `timeoutMs` gets its worker terminated and replaced.
 */
export class VerifyPool {
  private idle: Worker[] = [];
  private busy = new Map<Worker, { job: Job; timer: NodeJS.Timeout }>();
  private queue: Job[] = [];
  private seq = 0;
  private closed = false;
  private readonly file: URL;
  private readonly execArgv: string[];

  constructor(
    size: number,
    private readonly maxQueue = 50,
    private readonly timeoutMs = 30_000,
  ) {
    // In development the server runs from .ts under tsx; workers need the same loader.
    const dev = import.meta.url.endsWith('.ts');
    this.file = new URL(dev ? './verify.worker.ts' : './verify.worker.js', import.meta.url);
    this.execArgv = dev ? ['--import', 'tsx'] : [];
    for (let i = 0; i < size; i++) this.idle.push(this.spawn());
  }

  private spawn(): Worker {
    const w = new Worker(this.file, { execArgv: this.execArgv });
    w.on('message', (m: { id: number; ok: boolean; design?: Design; result?: Verified; error?: string; userError?: boolean }) => {
      const b = this.busy.get(w);
      if (!b || b.job.id !== m.id) return;
      clearTimeout(b.timer);
      this.busy.delete(w);
      if (m.ok) b.job.resolve({ design: m.design!, result: m.result! });
      else b.job.reject(m.userError ? new DesignError(m.error!) : new Error(m.error));
      this.release(w);
    });
    w.on('error', (err) => this.replace(w, err));
    w.on('exit', (code) => code !== 0 && this.replace(w, new Error(`verify worker exited with code ${code}`)));
    return w;
  }

  private replace(w: Worker, err: Error) {
    const b = this.busy.get(w);
    if (b) {
      clearTimeout(b.timer);
      this.busy.delete(w);
      b.job.reject(err);
    }
    this.idle = this.idle.filter((x) => x !== w);
    void w.terminate();
    if (!this.closed) this.release(this.spawn());
  }

  private release(w: Worker) {
    const next = this.queue.shift();
    if (next) this.start(w, next);
    else this.idle.push(w);
  }

  private start(w: Worker, job: Job) {
    const timer = setTimeout(() => this.replace(w, new Error('Verification timed out')), this.timeoutMs);
    this.busy.set(w, { job, timer });
    w.postMessage({ id: job.id, scenarioId: job.scenarioId, design: job.design });
  }

  run(scenarioId: string, design: unknown): Promise<{ design: Design; result: Verified }> {
    if (this.closed) return Promise.reject(new Error('Verify pool is closed'));
    return new Promise((resolve, reject) => {
      const job: Job = { id: ++this.seq, scenarioId, design, resolve, reject };
      const w = this.idle.pop();
      if (w) this.start(w, job);
      else if (this.queue.length >= this.maxQueue) reject(new BusyError('The server is busy verifying other designs. Try again in a moment.'));
      else this.queue.push(job);
    });
  }

  async close() {
    this.closed = true;
    for (const j of this.queue.splice(0)) j.reject(new Error('Server shutting down'));
    await Promise.all([...this.idle, ...this.busy.keys()].map((w) => w.terminate()));
  }
}
