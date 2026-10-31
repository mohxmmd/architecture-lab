import { Rng } from '../engine/rng';

/**
 * Windowed counting over an out-of-order stream (Flink / Beam / Kafka Streams).
 * Events carry the time they happened; they reach the processor later, some much later.
 */

export type WindowMode = 'processing' | 'event';

export interface StreamConfig {
  mode: WindowMode;
  windowSec: number;
  /** Watermark = highest event time seen − this delay. Windows close when the watermark passes their end. */
  watermarkDelaySec: number;
  /** After a window closes, late events within this long still update its result. */
  allowedLatenessSec: number;
  /** Share of events delayed a lot (phones that were offline). */
  lateShare: number;
}

export const DEFAULT_STREAM: StreamConfig = { mode: 'processing', windowSec: 10, watermarkDelaySec: 2, allowedLatenessSec: 0, lateShare: 0.1 };

export const DURATION_SEC = 60;

export interface StreamEvent {
  id: number;
  eventTime: number;
  arrival: number;
  late: boolean;
}

export interface WindowResult {
  start: number;
  end: number;
  /** Events that really happened in this window. */
  truth: number;
  /** What the job reported (last emitted value). */
  reported: number;
  /** Processing time of the first result. */
  firstEmitAt: number | null;
  /** Number of times the result was updated after the first emission. */
  updates: number;
  /** Events for this window dropped as too late. */
  dropped: number;
}

export interface StreamRun {
  events: StreamEvent[];
  windows: WindowResult[];
  /** Sum of |reported − truth| over windows, as a share of all events. */
  error: number;
  dropped: number;
  /** Average delay from window end to its first result, seconds. */
  resultDelaySec: number;
  updates: number;
}

export function makeEvents(lateShare: number, seed = 13): StreamEvent[] {
  const rng = new Rng(seed);
  const events: StreamEvent[] = [];
  let t = 0;
  let id = 0;
  while (true) {
    t += -Math.log(Math.max(1e-9, rng.next())) / 8; // ~8 events/s
    if (t >= DURATION_SEC) break;
    const late = rng.next() < lateShare;
    // Normal network delay 0.1–1.5 s; late events 4–25 s.
    const delay = late ? 4 + rng.next() * 21 : 0.1 + rng.next() * 1.4;
    events.push({ id: id++, eventTime: t, arrival: t + delay, late });
  }
  return events;
}

export function runStream(cfg: StreamConfig, events: StreamEvent[]): StreamRun {
  const W = cfg.windowSec;
  const n = Math.ceil(DURATION_SEC / W);
  const windows: WindowResult[] = Array.from({ length: n }, (_, i) => ({ start: i * W, end: (i + 1) * W, truth: 0, reported: 0, firstEmitAt: null, updates: 0, dropped: 0 }));
  for (const e of events) windows[Math.min(n - 1, Math.floor(e.eventTime / W))].truth++;
  const byArrival = [...events].sort((a, b) => a.arrival - b.arrival);

  if (cfg.mode === 'processing') {
    // Bucket by when the event arrived; each window emits when processing time reaches its end.
    for (const e of byArrival) {
      const w = windows[Math.floor(e.arrival / W)];
      if (w) w.reported++;
    }
    for (const w of windows) w.firstEmitAt = w.end;
  } else {
    const counts = windows.map(() => 0);
    const closedAt: (number | null)[] = windows.map(() => null);
    let maxEvent = 0;
    const closeUpTo = (now: number) => {
      const watermark = maxEvent - cfg.watermarkDelaySec;
      windows.forEach((w, i) => {
        if (closedAt[i] === null && watermark >= w.end) {
          closedAt[i] = now;
          w.firstEmitAt = now;
          w.reported = counts[i];
        }
      });
    };
    for (const e of byArrival) {
      const i = Math.min(n - 1, Math.floor(e.eventTime / W));
      const w = windows[i];
      if (closedAt[i] !== null) {
        // Late for a closed window: update it if within allowed lateness, else drop.
        const watermark = maxEvent - cfg.watermarkDelaySec;
        if (watermark < w.end + cfg.allowedLatenessSec) {
          counts[i]++;
          w.reported = counts[i];
          w.updates++;
        } else w.dropped++;
      } else counts[i]++;
      maxEvent = Math.max(maxEvent, e.eventTime);
      closeUpTo(e.arrival);
    }
    // End of input: the source finishes, the watermark jumps to +∞ and flushes open windows.
    const flushAt = DURATION_SEC + cfg.watermarkDelaySec;
    windows.forEach((w, i) => {
      if (closedAt[i] === null) {
        w.firstEmitAt = Math.max(flushAt, w.end);
        w.reported = counts[i];
      }
    });
  }
  const total = Math.max(1, events.length);
  const error = windows.reduce((a, w) => a + Math.abs(w.reported - w.truth), 0) / total;
  const delays = windows.map((w) => (w.firstEmitAt ?? w.end) - w.end);
  return {
    events,
    windows,
    error,
    dropped: windows.reduce((a, w) => a + w.dropped, 0),
    resultDelaySec: delays.reduce((a, b) => a + b, 0) / Math.max(1, delays.length),
    updates: windows.reduce((a, w) => a + w.updates, 0),
  };
}
