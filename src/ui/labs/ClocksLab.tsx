import { useMemo, useState } from 'react';
import { clocksAchieved, getLab } from '../../labs';
import { DEFAULT_CLOCKS, MESSAGES, receiveBeforeSend, resolve, runClocks, type ClockConfig, type ClockEvent, type Strategy } from '../../labs/clocks';
import { Card, cx, Pill, SectionTitle, Toggle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';

const lab = getLab('clocks')!;
const W = 900;
const LEFT = 60;
const LANE = 70;
const T0 = 80;
const T1 = 180;
const LABEL: Record<Strategy, string> = { wall: 'Wall clock', lamport: 'Lamport', vector: 'Vector' };

const stamp = (e: ClockEvent, mode: Strategy) => (mode === 'wall' ? `${e.wall}ms` : mode === 'lamport' ? `L=${e.lamport}` : `[${e.vector.join(',')}]`);

export function ClocksLab() {
  const [cfg, setCfg] = useState<ClockConfig>(DEFAULT_CLOCKS);
  const [mode, setMode] = useState<Strategy>('wall');
  const events = useMemo(() => runClocks(cfg), [cfg]);
  const results = useMemo(() => resolve(events), [events]);
  useLabChallenges(lab.id, clocksAchieved(cfg, events));
  const x = (t: number) => LEFT + ((t - T0) / (T1 - T0)) * (W - LEFT - 30);
  const y = (p: number) => 30 + p * LANE;
  const rbs = receiveBeforeSend(events);
  const setSkew = (p: number, v: number) => {
    const skew = [...cfg.skew] as ClockConfig['skew'];
    skew[p] = v;
    setCfg({ ...cfg, skew });
  };

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 grid grid-cols-[1fr_auto] gap-6 p-3">
        <div className="space-y-1.5">
          {[0, 1, 2].map((p) => (
            <label key={p} className="flex items-center gap-3 text-[12.5px] text-ink-300">
              <span className="w-24">P{p + 1} clock skew</span>
              <input type="range" min={-200} max={200} step={10} value={cfg.skew[p]} onChange={(e) => setSkew(p, Number(e.target.value))} className="w-64 accent-sky-400" />
              <span className={cx('w-16 font-mono', cfg.skew[p] === 0 ? 'text-ink-400' : 'text-amber-300')}>
                {cfg.skew[p] > 0 ? '+' : ''}
                {cfg.skew[p]} ms
              </span>
            </label>
          ))}
        </div>
        <div className="w-64">
          <Toggle checked={cfg.concurrent} onChange={(v) => setCfg({ ...cfg, concurrent: v })} label="P3 writes concurrently" help="P3 writes x=3 without having heard about x=1 or x=2." />
        </div>
      </Card>

      <Card className="mb-3 p-3">
        <SectionTitle
          right={
            <span className="flex gap-1 text-[12px]">
              Label events with
              {(Object.keys(LABEL) as Strategy[]).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={cx('rounded px-1.5 py-0.5', mode === m ? 'bg-ink-600 text-ink-100' : 'text-ink-400 hover:text-ink-200')}>
                  {LABEL[m]}
                </button>
              ))}
            </span>
          }
        >
          Space-time diagram
        </SectionTitle>
        <svg width="100%" viewBox={`0 0 ${W} ${30 + 2 * LANE + 50}`} role="img" aria-label="Events on three processes over true time">
          <defs>
            <marker id="clock-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#a78bfa" />
            </marker>
          </defs>
          {[0, 1, 2].map((p) => (
            <g key={p}>
              <text x={0} y={y(p) + 4} fill="#c7cedc" fontSize={13}>
                P{p + 1}
              </text>
              <line x1={LEFT} x2={W - 20} y1={y(p)} y2={y(p)} stroke="#283247" strokeWidth={2} />
            </g>
          ))}
          {MESSAGES.map((m) => {
            const s = events.find((e) => e.id === m.send)!;
            const r = events.find((e) => e.id === m.recv)!;
            return <line key={m.id} x1={x(s.real)} y1={y(s.p)} x2={x(r.real)} y2={y(r.p) - 6} stroke="#a78bfa" strokeWidth={1.5} markerEnd="url(#clock-arrow)" />;
          })}
          {events.map((e) => {
            const isWrite = e.kind === 'write';
            return (
              <g key={e.id}>
                <circle cx={x(e.real)} cy={y(e.p)} r={isWrite ? 7 : 4.5} fill={isWrite ? '#38bdf8' : '#a78bfa'} />
                <text x={x(e.real)} y={y(e.p) - 13} textAnchor="middle" fill="#e6eaf2" fontSize={11.5}>
                  {isWrite ? `x=${e.value}` : e.kind === 'send' ? 'send m1' : 'recv m1'}
                </text>
                <text x={x(e.real)} y={y(e.p) + 21} textAnchor="middle" fill={mode === 'wall' && e.wall !== e.real ? '#fbbf24' : '#98a2b8'} fontSize={11} fontFamily="JetBrains Mono, monospace">
                  {stamp(e, mode)}
                </text>
              </g>
            );
          })}
          {[80, 100, 120, 140, 160, 180].map((t) => (
            <text key={t} x={x(t)} y={30 + 2 * LANE + 42} fill="#66728c" fontSize={10} textAnchor="middle">
              {t}ms
            </text>
          ))}
        </svg>
        <p className="text-right text-[11px] text-ink-500">Dots are placed by true time, which no process can see. Labels show what each process can see.</p>
        {rbs && mode === 'wall' && <p className="mt-1 text-[12px] text-amber-300">By wall clocks, P2 received m1 before P1 sent it. Causality is impossible to read from these timestamps.</p>}
      </Card>

      <Card className="p-3">
        <SectionTitle>Final value of x, by strategy</SectionTitle>
        <table className="w-full text-[12.5px]">
          <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
            <tr>
              <th className="pb-1">Strategy</th>
              <th>Keeps</th>
              <th>Silently drops</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.strategy} className="border-t border-ink-700">
                <td className="py-1.5">{r.label}</td>
                <td className="font-mono">{r.kept.map((v) => `x=${v}`).join(' and ')}</td>
                <td className="font-mono">{r.lost.length ? r.lost.map((v) => `x=${v}`).join(', ') : '–'}</td>
                <td>
                  {r.causalViolation ? (
                    <Pill tone="bad">kept an older write over a newer one</Pill>
                  ) : r.kept.length > 1 ? (
                    <Pill tone="warn">conflict detected: app must merge</Pill>
                  ) : r.lost.length ? (
                    <Pill tone="warn">dropped a concurrent write</Pill>
                  ) : (
                    <Pill tone="ok">correct</Pill>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11.5px] text-ink-400">x=2 causally follows x=1: P2 wrote it after receiving P1's message. x=3, when enabled, is concurrent with x=2: neither process knew about the other's write.</p>
      </Card>
    </LabShell>
  );
}
