import { Pause, Play, RotateCcw } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { getLab, paxosAchieved } from '../../labs';
import { createPaxos, propose, setAcceptorUp, stepPaxos, type PaxosConfig, type PaxosState } from '../../labs/paxos';
import { Button, Card, cx, Pill, SectionTitle, Toggle } from '../common';
import { EventLog, LabShell, useAnimationLoop, useLabChallenges } from './LabShell';

const lab = getLab('paxos')!;
const W = 560;
const H = 330;
const VALUE_COLOR: Record<string, string> = { blue: '#38bdf8', green: '#34d399' };
const MSG_COLOR: Record<string, string> = { prepare: '#fbbf24', promise: '#fde68a', accept: '#a78bfa', accepted: '#c4b5fd', nack: '#f87171' };

export function PaxosLab() {
  const [cfg, setCfg] = useState<PaxosConfig>({ acceptors: 5, latencyMs: 40, randomBackoff: true });
  const ref = useRef<PaxosState>(createPaxos(cfg));
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(0.25);
  const seed = useRef(4);
  const s = ref.current;
  const onFrame = useCallback((dt: number) => stepPaxos(ref.current, dt * speed), [speed]);
  const rerender = useAnimationLoop(playing, onFrame);
  useLabChallenges(lab.id, paxosAchieved(s));
  const act = (f: () => void) => {
    f();
    rerender();
  };
  const reset = (next = cfg) => {
    seed.current++;
    ref.current = createPaxos(next, seed.current);
    rerender();
  };
  const pPos = (id: number) => ({ x: 70, y: id === 1 ? 100 : 230 });
  const aPos = (id: number) => ({ x: W - 80, y: 35 + id * ((H - 70) / Math.max(1, s.acceptors.length - 1)) });
  const posOf = (kind: string, from: number, to: number) => (['prepare', 'accept'].includes(kind) ? [pPos(from), aPos(to)] : [aPos(from), pPos(to)]);

  return (
    <LabShell lab={lab} side={<EventLog events={s.events} />}>
      <Card className="mb-3 flex flex-wrap items-center gap-2 p-2 [&_button]:text-[13px]">
        <Button variant="primary" onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? 'Pause' : 'Play'}
        </Button>
        <span className="flex items-center gap-1 text-[12px] text-ink-400">
          Speed
          {[0.1, 0.25, 1].map((x) => (
            <button key={x} onClick={() => setSpeed(x)} className={cx('rounded px-1.5 py-0.5 font-mono', speed === x ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
              {x}×
            </button>
          ))}
        </span>
        <Button onClick={() => act(() => propose(s, 1))}>Start P1 ("blue")</Button>
        <Button onClick={() => act(() => propose(s, 2))}>Start P2 ("green")</Button>
        <Button onClick={() => act(() => (propose(s, 1), propose(s, 2)))}>Start both</Button>
        <div className="w-56">
          <Toggle
            checked={cfg.randomBackoff}
            onChange={(v) => {
              const next = { ...cfg, randomBackoff: v };
              setCfg(next);
              s.config = next;
              rerender();
            }}
            label="Randomized backoff"
          />
        </div>
        <Button className="ml-auto" onClick={() => reset()}>
          <RotateCcw size={13} /> Reset
        </Button>
      </Card>

      {s.chosen.length > 0 && (
        <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-200">
          Chosen value: <b>"{s.chosen[0]}"</b>. Every later ballot will propose it too.
        </div>
      )}

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <Card className="p-2">
          <svg width={W} height={H} role="img" aria-label="Paxos proposers and acceptors">
            {s.msgs.map((m, i) => {
              const [a, b] = posOf(m.kind, m.from, m.to);
              const k = Math.min(1, Math.max(0, (s.t - m.sent) / Math.max(1, m.at - m.sent)));
              return <circle key={i} cx={a.x + (b.x - a.x) * k} cy={a.y + (b.y - a.y) * k} r={3.5} fill={MSG_COLOR[m.kind]} />;
            })}
            {s.proposers.map((p) => {
              const { x, y } = pPos(p.id);
              return (
                <g key={p.id}>
                  <rect x={x - 50} y={y - 30} width={100} height={60} rx={10} fill="#141b28" stroke={VALUE_COLOR[p.value]} strokeWidth={2} />
                  <text x={x} y={y - 10} textAnchor="middle" fill="#e6eaf2" fontSize={13} fontWeight={600}>
                    P{p.id}
                  </text>
                  <text x={x} y={y + 6} textAnchor="middle" fill="#98a2b8" fontSize={11}>
                    {p.phase}
                  </text>
                  <text x={x} y={y + 21} textAnchor="middle" fill={VALUE_COLOR[p.proposing ?? p.value]} fontSize={11} fontFamily="JetBrains Mono, monospace">
                    b{p.ballot || '–'} · {p.proposing ?? p.value}
                  </text>
                </g>
              );
            })}
            {s.acceptors.map((a) => {
              const { x, y } = aPos(a.id);
              return (
                <g key={a.id} className="cursor-pointer" onClick={() => act(() => setAcceptorUp(s, a.id, !a.up))}>
                  <rect x={x - 55} y={y - 22} width={130} height={44} rx={8} fill={a.up ? '#141b28' : '#2a1215'} stroke={a.accepted ? VALUE_COLOR[a.accepted.value] : '#3a4660'} strokeWidth={a.accepted ? 2 : 1} strokeDasharray={a.up ? undefined : '4 3'} />
                  <text x={x - 45} y={y - 4} fill="#e6eaf2" fontSize={12} fontWeight={600}>
                    A{a.id + 1}
                  </text>
                  <text x={x - 45} y={y + 12} fill="#98a2b8" fontSize={10.5} fontFamily="JetBrains Mono, monospace">
                    {a.up ? `promised ${a.promised || '–'}` : 'down'}
                  </text>
                  {a.accepted && (
                    <text x={x + 68} y={y + 4} textAnchor="end" fill={VALUE_COLOR[a.accepted.value]} fontSize={10.5} fontFamily="JetBrains Mono, monospace">
                      {a.accepted.value}@{a.accepted.ballot}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          <div className="flex flex-wrap gap-3 px-2 pb-1 text-[11px] text-ink-400">
            {Object.entries(MSG_COLOR).map(([k, c]) => (
              <span key={k} className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full" style={{ background: c }} />
                {k}
              </span>
            ))}
            <span>· click an acceptor to crash / revive it</span>
          </div>
        </Card>
        <div className="space-y-3">
          <Card className="p-3 text-[12.5px]">
            <SectionTitle>Proposers</SectionTitle>
            {s.proposers.map((p) => (
              <div key={p.id} className="mb-2 border-t border-ink-700 pt-1.5">
                <div className="flex items-center justify-between">
                  <span>
                    P{p.id} wants <span style={{ color: VALUE_COLOR[p.value] }}>"{p.value}"</span>
                  </span>
                  {p.phase === 'done' ? <Pill tone="ok">done</Pill> : <Pill>{p.phase}</Pill>}
                </div>
                <div className="font-mono text-[11.5px] text-ink-400">
                  ballot {p.ballot || '–'} · promises {p.promises.length}/{Math.floor(s.acceptors.length / 2) + 1} · accepts {p.accepts.length} · rounds {p.rounds}
                </div>
                {p.adopted && <div className="text-[11.5px] text-amber-300">Adopted "{p.proposing}" from a promise: an earlier value may already be chosen.</div>}
              </div>
            ))}
            <div className="text-[11.5px] text-ink-400">Ballots preempted so far: {s.facts.duelRounds}</div>
          </Card>
          <Card className="p-3 text-[12px] text-ink-300">
            <SectionTitle>Safety</SectionTitle>
            {s.facts.violations === 0 ? <p className="text-emerald-300">Never more than one chosen value.</p> : <p className="text-red-300">Violations: {s.facts.violations}</p>}
          </Card>
        </div>
      </div>
    </LabShell>
  );
}
