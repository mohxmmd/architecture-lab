import { useMemo, useState } from 'react';
import { getLab, streamAchieved } from '../../labs';
import { DEFAULT_STREAM, DURATION_SEC, makeEvents, runStream, type StreamConfig } from '../../labs/stream';
import { Card, cx, fmtPct, SectionTitle } from '../common';
import { Range } from './KafkaLab';
import { LabShell, useLabChallenges } from './LabShell';

const lab = getLab('stream')!;
const W = 560;
const H = 300;
const PAD = 34;
const MAX_ARRIVAL = DURATION_SEC + 30;

export function StreamLab() {
  const [cfg, setCfg] = useState<StreamConfig>(DEFAULT_STREAM);
  const events = useMemo(() => makeEvents(cfg.lateShare), [cfg.lateShare]);
  const run = useMemo(() => runStream(cfg, events), [cfg, events]);
  useLabChallenges(lab.id, streamAchieved(cfg, run));
  const set = (patch: Partial<StreamConfig>) => setCfg({ ...cfg, ...patch });
  const x = (arrival: number) => PAD + (arrival / MAX_ARRIVAL) * (W - PAD - 10);
  const y = (eventTime: number) => H - PAD - (eventTime / DURATION_SEC) * (H - PAD - 10);
  // An event is dropped if its window closed before it arrived and lateness did not cover it.
  const droppedIds = useMemo(() => {
    if (cfg.mode !== 'event') return new Set<number>();
    const ids = new Set<number>();
    let maxEvent = 0;
    const closed = new Set<number>();
    for (const e of [...events].sort((a, b) => a.arrival - b.arrival)) {
      const wi = Math.floor(e.eventTime / cfg.windowSec);
      const wm = maxEvent - cfg.watermarkDelaySec;
      if (closed.has(wi) && wm >= (wi + 1) * cfg.windowSec + cfg.allowedLatenessSec) ids.add(e.id);
      maxEvent = Math.max(maxEvent, e.eventTime);
      const wm2 = maxEvent - cfg.watermarkDelaySec;
      for (let i = 0; (i + 1) * cfg.windowSec <= wm2; i++) closed.add(i);
    }
    return ids;
  }, [cfg, events]);
  const maxCount = Math.max(...run.windows.map((w) => Math.max(w.truth, w.reported)), 1);

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 space-y-2 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['processing', 'event'] as const).map((m) => (
            <button
              key={m}
              onClick={() => set({ mode: m })}
              className={cx('rounded-md border px-2.5 py-1 text-[12.5px]', cfg.mode === m ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
            >
              {m === 'processing' ? 'Processing-time windows' : 'Event-time windows + watermark'}
            </button>
          ))}
          <span className="ml-2 text-[12px] text-ink-400">Counting events per 10-second window over one minute (~8 events/s).</span>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <Range label="Late events (offline phones)" value={cfg.lateShare} min={0} max={0.3} step={0.01} fmt={(v) => fmtPct(v, 0)} onChange={(v) => set({ lateShare: v })} />
          <Range label="Watermark delay" value={cfg.watermarkDelaySec} min={0} max={30} step={1} fmt={(v) => `${v} s`} onChange={(v) => set({ watermarkDelaySec: v })} />
          <Range label="Allowed lateness" value={cfg.allowedLatenessSec} min={0} max={30} step={1} fmt={(v) => `${v} s`} onChange={(v) => set({ allowedLatenessSec: v })} />
        </div>
        {cfg.mode === 'processing' && <p className="text-[11.5px] text-ink-400">Watermark and lateness only apply to event-time windows.</p>}
      </Card>

      <div className="mb-3 grid grid-cols-4 gap-3 text-[12.5px]">
        <Metric k="Count error" v={fmtPct(run.error, 1)} bad={run.error > 0} />
        <Metric k="Late events dropped" v={String(run.dropped)} bad={run.dropped > 0} />
        <Metric k="First result after window end" v={`${run.resultDelaySec.toFixed(1)} s`} />
        <Metric k="Corrections sent" v={String(run.updates)} />
      </div>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <Card className="p-2">
          <SectionTitle>
            <span className="px-1">Each event: when it happened vs when it arrived</span>
          </SectionTitle>
          <svg width={W} height={H} role="img" aria-label="Event time against arrival time">
            {Array.from({ length: DURATION_SEC / cfg.windowSec + 1 }, (_, i) => (
              <line key={i} x1={PAD} x2={W - 10} y1={y(i * cfg.windowSec)} y2={y(i * cfg.windowSec)} stroke="#1c2536" />
            ))}
            <line x1={x(0)} y1={y(0)} x2={x(DURATION_SEC)} y2={y(DURATION_SEC)} stroke="#3a4660" strokeDasharray="4 4" />
            {events.map((e) => (
              <circle key={e.id} cx={x(e.arrival)} cy={y(e.eventTime)} r={droppedIds.has(e.id) ? 3.5 : 2.2} fill={droppedIds.has(e.id) ? '#f87171' : e.late ? '#fbbf24' : '#38bdf8'} opacity={0.85} />
            ))}
            <text x={W / 2} y={H - 6} textAnchor="middle" fill="#66728c" fontSize={11}>
              arrival (processing time, s) →
            </text>
            <text x={12} y={H / 2} textAnchor="middle" fill="#66728c" fontSize={11} transform={`rotate(-90 12 ${H / 2})`}>
              event time (s) →
            </text>
          </svg>
          <div className="flex gap-3 px-2 pb-1 text-[11px] text-ink-400">
            <span className="text-sky-300">● on time</span>
            <span className="text-amber-300">● late</span>
            <span className="text-red-300">● dropped</span>
            <span>dashed line = no delay</span>
          </div>
        </Card>
        <Card className="p-3">
          <SectionTitle right={<span className="text-[11px] text-ink-400">grey = truth · blue = reported</span>}>Count per window</SectionTitle>
          <div className="flex h-48 items-end gap-2">
            {run.windows.map((w) => (
              <div key={w.start} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex h-40 w-full items-end gap-0.5">
                  <div className="flex-1 rounded-t bg-ink-600" style={{ height: `${(w.truth / maxCount) * 100}%` }} title={`truth ${w.truth}`} />
                  <div className={cx('flex-1 rounded-t', w.reported === w.truth ? 'bg-sky-400' : 'bg-red-400')} style={{ height: `${(w.reported / maxCount) * 100}%` }} title={`reported ${w.reported}`} />
                </div>
                <span className="font-mono text-[10px] text-ink-400">
                  {w.start}–{w.end}s
                </span>
                <span className={cx('font-mono text-[10px]', w.reported === w.truth ? 'text-ink-300' : 'text-red-300')}>
                  {w.reported}/{w.truth}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-ink-400">Red bars are wrong counts: events landed in the wrong window (processing time) or were dropped as too late (event time).</p>
        </Card>
      </div>
    </LabShell>
  );
}

const Metric = ({ k, v, bad }: { k: string; v: string; bad?: boolean }) => (
  <Card className="p-2.5">
    <div className="text-[10.5px] uppercase tracking-wider text-ink-400">{k}</div>
    <div className={cx('font-mono text-[15px]', bad ? 'text-red-300' : 'text-ink-100')}>{v}</div>
  </Card>
);
