import { Pause, Play, RotateCcw } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { getLab, gossipAchieved } from '../../labs';
import { createGossip, crashNode, phi, reviveNode, setGossipConfig, startRumor, stepGossip, suspectsPhi, suspectsTimeout, type GossipConfig, type GossipState } from '../../labs/gossip';
import { Button, Card, cx, fmtMs, SectionTitle } from '../common';
import { Range } from './KafkaLab';
import { LabShell, useAnimationLoop, useLabChallenges } from './LabShell';

const lab = getLab('gossip')!;
const SIZE = 380;
const C = SIZE / 2;
const R = 145;

export function GossipLab() {
  const ref = useRef<GossipState>(createGossip());
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(2);
  const [observer, setObserver] = useState(0);
  const s = ref.current;
  const onFrame = useCallback((dt: number) => stepGossip(ref.current, dt * speed), [speed]);
  const rerender = useAnimationLoop(playing, onFrame);
  useLabChallenges(lab.id, gossipAchieved(s));
  const act = (f: () => void) => {
    f();
    rerender();
  };
  const cfg = s.config;
  const set = (patch: Partial<GossipConfig>) => act(() => setGossipConfig(s, patch));
  const pos = (i: number) => {
    const a = (i / s.nodes.length) * Math.PI * 2 - Math.PI / 2;
    return { x: C + R * Math.cos(a), y: C + R * Math.sin(a) };
  };
  const obs = s.nodes[observer];
  const f = s.facts;

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 flex flex-wrap items-center gap-2 p-2 [&_button]:text-[13px]">
        <Button variant="primary" onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? 'Pause' : 'Play'}
        </Button>
        <span className="flex items-center gap-1 text-[12px] text-ink-400">
          Speed
          {[1, 2, 5].map((x) => (
            <button key={x} onClick={() => setSpeed(x)} className={cx('rounded px-1.5 py-0.5 font-mono', speed === x ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
              {x}×
            </button>
          ))}
        </span>
        <Button onClick={() => act(() => startRumor(s, observer))}>Start a rumor at N{observer + 1}</Button>
        <span className="text-[12px] text-ink-400">Click a node to crash or revive it; right-click to observe from it.</span>
        <Button
          className="ml-auto"
          onClick={() => {
            ref.current = createGossip(cfg, Math.floor(s.t) + 9);
            rerender();
          }}
        >
          <RotateCcw size={13} /> Reset
        </Button>
      </Card>

      <Card className="mb-3 grid grid-cols-5 gap-4 p-3">
        <Range label="Fanout" value={cfg.fanout} min={1} max={5} step={1} fmt={(v) => `${v} peers`} onChange={(v) => set({ fanout: v })} />
        <Range label="Network jitter" value={cfg.jitterMs} min={0} max={1500} step={50} fmt={(v) => fmtMs(v)} onChange={(v) => set({ jitterMs: v })} />
        <Range label="Packet loss" value={cfg.lossRate} min={0} max={0.4} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ lossRate: v })} />
        <Range label="Fixed timeout" value={cfg.timeoutMs} min={1000} max={8000} step={250} fmt={(v) => fmtMs(v)} onChange={(v) => set({ timeoutMs: v })} />
        <Range label="Phi threshold" value={cfg.phiThreshold} min={2} max={16} step={1} fmt={(v) => `φ > ${v}`} onChange={(v) => set({ phiThreshold: v })} />
      </Card>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <Card className="p-2">
          <svg width={SIZE} height={SIZE} role="img" aria-label="Gossip cluster">
            {s.msgs.map((m, i) => {
              const a = pos(m.from);
              const b = pos(m.to);
              const k = Math.min(1, Math.max(0, (s.t - m.sent) / Math.max(1, m.at - m.sent)));
              return <circle key={i} cx={a.x + (b.x - a.x) * k} cy={a.y + (b.y - a.y) * k} r={2.5} fill={m.rumor ? '#38bdf8' : '#66728c'} />;
            })}
            {s.nodes.map((n) => {
              const p = pos(n.id);
              const susT = n.up && n.id !== observer && suspectsTimeout(s, obs, n.id);
              const susP = n.id !== observer && suspectsPhi(s, obs, n.id);
              return (
                <g
                  key={n.id}
                  className="cursor-pointer"
                  onClick={() => act(() => (n.up ? crashNode(s, n.id) : reviveNode(s, n.id)))}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (n.up) setObserver(n.id);
                  }}
                >
                  {n.id === observer && <circle cx={p.x} cy={p.y} r={25} fill="none" stroke="#e6eaf2" strokeDasharray="3 3" />}
                  <circle cx={p.x} cy={p.y} r={19} fill={!n.up ? '#2a1215' : n.rumor ? '#0c4a6e' : '#141b28'} stroke={!n.up ? '#7f1d1d' : susP ? '#f87171' : susT ? '#fbbf24' : '#3a4660'} strokeWidth={2} />
                  <text x={p.x} y={p.y + 4} textAnchor="middle" fill="#e6eaf2" fontSize={12}>
                    N{n.id + 1}
                  </text>
                </g>
              );
            })}
            <text x={C} y={C - 4} textAnchor="middle" fill="#98a2b8" fontSize={12}>
              observed from N{observer + 1}
            </text>
            <text x={C} y={C + 13} textAnchor="middle" fill="#66728c" fontSize={11}>
              amber = timeout suspects · red = φ suspects
            </text>
          </svg>
        </Card>

        <div className="space-y-3">
          <Card className="grid grid-cols-2 gap-3 p-3 text-[12.5px]">
            <div>
              <SectionTitle>Fixed timeout</SectionTitle>
              <div>
                False suspicions: <b className={f.falseSuspicionsTimeout ? 'text-red-300' : 'text-emerald-300'}>{f.falseSuspicionsTimeout}</b>
              </div>
              <div>Detected crash after: {f.detectTimeoutMs === null ? (s.crashedId !== null ? 'not yet' : '–') : fmtMs(f.detectTimeoutMs)}</div>
            </div>
            <div>
              <SectionTitle>Phi accrual</SectionTitle>
              <div>
                False suspicions: <b className={f.falseSuspicionsPhi ? 'text-red-300' : 'text-emerald-300'}>{f.falseSuspicionsPhi}</b>
              </div>
              <div>Detected crash after: {f.detectPhiMs === null ? (s.crashedId !== null ? 'not yet' : '–') : fmtMs(f.detectPhiMs)}</div>
            </div>
            <p className="col-span-2 text-[11.5px] text-ink-400">False suspicions count every time any live node starts suspecting another live node. Detection time is until every live node suspects the crashed one.</p>
          </Card>
          <Card className="p-3">
            <SectionTitle right={f.rumorRounds !== null && <span className="text-[11.5px] text-emerald-300">everyone knew after {f.rumorRounds} rounds</span>}>Rumor spread (nodes informed per round)</SectionTitle>
            {s.rumorCurve.length === 0 ? (
              <p className="text-[12px] text-ink-400">Start a rumor to watch it spread. The informed count roughly doubles every round.</p>
            ) : (
              <div className="flex h-20 items-end gap-1">
                {s.rumorCurve.slice(0, 16).map((v, i) => (
                  <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
                    <div className="w-full rounded-t bg-sky-400" style={{ height: `${(v / s.nodes.length) * 64}px` }} />
                    <span className="font-mono text-[10px] text-ink-400">{v}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card className="p-3">
            <SectionTitle>What N{observer + 1} thinks</SectionTitle>
            <table className="w-full text-[11.5px]">
              <thead className="text-left text-[10px] uppercase tracking-wider text-ink-400">
                <tr>
                  <th>Node</th>
                  <th>Heartbeat</th>
                  <th>Last news</th>
                  <th>φ</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {s.nodes
                  .filter((n) => n.id !== observer)
                  .map((n) => {
                    const v = obs.table[n.id];
                    const p = phi(v, s.t);
                    const susT = suspectsTimeout(s, obs, n.id);
                    const susP = suspectsPhi(s, obs, n.id);
                    return (
                      <tr key={n.id} className="border-t border-ink-800">
                        <td className={n.up ? 'text-ink-200' : 'text-red-300'}>N{n.id + 1}</td>
                        <td>{v.heartbeat}</td>
                        <td>{fmtMs(Math.max(0, s.t - v.lastSeen))}</td>
                        <td className={susP ? 'text-red-300' : ''}>{p.toFixed(1)}</td>
                        <td className="font-sans">{susT || susP ? <span className={n.up ? 'text-amber-300' : 'text-red-300'}>{[susT && 'timeout', susP && 'φ'].filter(Boolean).join(' + ')}{n.up ? ' (wrong!)' : ''}</span> : <span className="text-ink-400">alive</span>}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </Card>
        </div>
      </div>
    </LabShell>
  );
}

