import { useMemo, useState } from 'react';
import { getLab } from '../../labs';
import { ALGOS, DURATION_MS, PATTERNS, runAll, type LimitConfig, type PatternId } from '../../labs/ratelimit';
import { Card, cx, fmtMs, SectionTitle } from '../common';
import { LabShell } from './LabShell';

const lab = getLab('ratelimit')!;
const ROW_W = 960;
const ROW_H = 34;
const LABEL_W = 120;

export function RateLimitLab() {
  const [pattern, setPattern] = useState<PatternId>('boundary');
  const [cfg, setCfg] = useState<LimitConfig>({ limit: 10, windowMs: 1000, burst: 10 });
  const [zoom, setZoom] = useState(false);
  const results = useMemo(() => runAll(cfg, pattern), [cfg, pattern]);
  // Zoom shows 1.6 s to 2.4 s, where the boundary burst lands.
  const [from, to] = zoom ? [1600, 2400] : [0, DURATION_MS];
  const tickEvery = zoom ? 100 : cfg.windowMs;
  const x = (t: number) => LABEL_W + ((Math.min(to, Math.max(from, t)) - from) / (to - from)) * (ROW_W - LABEL_W - 8);
  const total = results[0]?.decisions.length ?? 0;

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 space-y-2 p-3">
        <div className="flex flex-wrap gap-1.5">
          {PATTERNS.map((p) => (
            <button
              key={p.id}
              onClick={() => setPattern(p.id)}
              title={p.help}
              className={cx('rounded-md border px-2.5 py-1 text-[12.5px]', pattern === p.id ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p className="text-[12px] text-ink-400">{PATTERNS.find((p) => p.id === pattern)?.help} One client, {total} requests over {DURATION_MS / 1000} s.</p>
        <div className="flex flex-wrap gap-5 text-[12px] text-ink-400">
          <Choice label="Limit per second" values={[5, 10, 20]} value={cfg.limit} onChange={(v) => setCfg({ ...cfg, limit: v })} />
          <Choice label="Bucket size (token capacity / queue length)" values={[5, 10, 20]} value={cfg.burst} onChange={(v) => setCfg({ ...cfg, burst: v })} />
        </div>
      </Card>

      <Card className="mb-3 overflow-x-auto p-3">
        <SectionTitle
          right={
            <span className="flex items-center gap-3 text-[11px] text-ink-400">
              green = allowed · red = rejected · amber = waited in queue
              <button onClick={() => setZoom(!zoom)} className="rounded border border-ink-600 px-2 py-0.5 text-ink-200 hover:bg-ink-700">
                {zoom ? 'Show all 5 s' : 'Zoom 1.6–2.4 s'}
              </button>
            </span>
          }
        >
          Timeline
        </SectionTitle>
        <svg width="100%" viewBox={`0 0 ${ROW_W} ${ROW_H * results.length + 18}`} role="img" aria-label="Rate limiter decisions over time">
          {Array.from({ length: Math.floor((to - from) / tickEvery) + 1 }, (_, i) => {
            const t = from + i * tickEvery;
            const boundary = t % cfg.windowMs === 0;
            return (
              <g key={t}>
                <line x1={x(t)} x2={x(t)} y1={0} y2={ROW_H * results.length} stroke={boundary ? '#3a4660' : '#1c2536'} strokeDasharray={boundary ? undefined : '2 3'} />
                <text x={x(t)} y={ROW_H * results.length + 13} fill={boundary ? '#98a2b8' : '#66728c'} fontSize={10} textAnchor="middle">
                  {(t / 1000).toFixed(zoom ? 1 : 0)}s
                </text>
              </g>
            );
          })}
          {results.map((r, row) => {
            const y = row * ROW_H;
            const mid = y + ROW_H / 2;
            return (
              <g key={r.algo}>
                <text x={0} y={mid + 4} fill="#c7cedc" fontSize={12}>
                  {ALGOS.find((a) => a.id === r.algo)?.short}
                </text>
                <line x1={LABEL_W} x2={ROW_W - 8} y1={mid} y2={mid} stroke="#1c2536" />
                {r.decisions.map((d, i) =>
                  d.t < from || d.t > to ? null : !d.allowed ? (
                    <line key={i} x1={x(d.t)} x2={x(d.t)} y1={mid + 3} y2={mid + 11} stroke="#f87171" strokeWidth={1.4} />
                  ) : d.releasedAt > d.t + 1 ? (
                    <g key={i}>
                      <line x1={x(d.t)} x2={x(d.releasedAt)} y1={mid - 4} y2={mid - 4} stroke="#fbbf24" strokeOpacity={0.45} />
                      <line x1={x(d.releasedAt)} x2={x(d.releasedAt)} y1={mid - 11} y2={mid - 1} stroke="#fbbf24" strokeWidth={1.4} />
                    </g>
                  ) : (
                    <line key={i} x1={x(d.t)} x2={x(d.t)} y1={mid - 11} y2={mid - 1} stroke="#34d399" strokeWidth={1.4} />
                  ),
                )}
              </g>
            );
          })}
        </svg>
      </Card>

      <Card className="p-3">
        <SectionTitle>Results</SectionTitle>
        <table className="w-full text-[12.5px]">
          <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
            <tr>
              <th className="pb-1">Algorithm</th>
              <th>Allowed</th>
              <th>Rejected</th>
              <th title="Most requests let through in any sliding 1-second window">Max in any 1 s</th>
              <th>Avg added delay</th>
              <th>State per client</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => {
              const leak = r.maxInAnyWindow > cfg.limit;
              return (
                <tr key={r.algo} className="border-t border-ink-700">
                  <td className="py-1.5">{ALGOS.find((a) => a.id === r.algo)?.label}</td>
                  <td className="font-mono">{r.allowed}</td>
                  <td className="font-mono">{r.rejected}</td>
                  <td className={cx('font-mono', leak ? 'text-red-300' : 'text-ink-100')}>
                    {r.maxInAnyWindow} / {cfg.limit}
                    {leak && ' ⚠'}
                  </td>
                  <td className="font-mono">{r.avgDelayMs < 1 ? '0' : fmtMs(r.avgDelayMs)}</td>
                  <td className="font-mono">{r.algo === 'slidingLog' || r.algo === 'leakyBucket' ? `up to ${r.peakState} entries` : `${r.peakState} numbers`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[11.5px] text-ink-400">
          "Max in any 1 s" slides a 1-second window over the requests that got through. Above the limit means a downstream that trusts the limit gets more traffic than it was promised.
          The sliding counter is an estimate, so it can be off by a request or two. A token bucket allows its full capacity plus whatever refills during the window, by design: size the bucket with that in mind.
        </p>
      </Card>
    </LabShell>
  );
}

function Choice({ label, values, value, onChange }: { label: string; values: number[]; value: number; onChange: (v: number) => void }) {
  return (
    <span className="flex items-center gap-1">
      {label}
      {values.map((v) => (
        <button key={v} onClick={() => onChange(v)} className={cx('rounded px-1.5 py-0.5 font-mono', v === value ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
          {v}
        </button>
      ))}
    </span>
  );
}
