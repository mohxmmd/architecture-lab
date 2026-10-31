import { Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { getLab, kafkaAchieved } from '../../labs';
import { addConsumer, crashBroker, createKafka, DEFAULT_KAFKA, lagOf, removeConsumer, restartBroker, setConfig, stepKafka, type Acks, type KafkaConfig, type KafkaState } from '../../labs/kafkaLab';
import { Button, Card, cx, fmtNum, Pill, SectionTitle, Toggle } from '../common';
import { EventLog, LabShell, useAnimationLoop, useLabChallenges } from './LabShell';

const lab = getLab('kafka')!;
const CONSUMER_COLORS = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c', '#2dd4bf', '#f87171'];

export function KafkaLab() {
  const ref = useRef<KafkaState>(createKafka());
  const acc = useRef(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [partitions, setPartitions] = useState(DEFAULT_KAFKA.partitions);
  const s = ref.current;
  const onFrame = useCallback(
    (dt: number) => {
      acc.current += (dt / 1000) * speed;
      const whole = Math.floor(acc.current * 10) / 10;
      if (whole > 0) {
        stepKafka(ref.current, whole);
        acc.current -= whole;
      }
    },
    [speed],
  );
  const rerender = useAnimationLoop(playing, onFrame);
  useLabChallenges(lab.id, kafkaAchieved(s));
  const act = (f: () => void) => {
    f();
    rerender();
  };
  const cfg = s.config;
  const set = (patch: Partial<KafkaConfig>) => act(() => setConfig(s, patch));
  const owner = (p: number) => Number(Object.keys(s.assignment).find((c) => s.assignment[Number(c)].includes(p)) ?? -1);
  const colorOf = (c: number) => CONSUMER_COLORS[(c - 1) % CONSUMER_COLORS.length];
  const maxLag = Math.max(100, ...s.partitions.map(lagOf));
  const live = s.consumers.filter((c) => c.alive);

  return (
    <LabShell lab={lab} side={<EventLog events={s.events.map((e) => ({ ...e, t: e.t * 1000 }))} />}>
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
        <span className="mx-1 h-5 w-px bg-ink-600" />
        <Select label="acks" value={cfg.acks} options={['0', '1', 'all']} onChange={(v) => set({ acks: v as Acks })} />
        <Select label="min.insync.replicas" value={String(cfg.minIsr)} options={['1', '2', '3']} onChange={(v) => set({ minIsr: Number(v) })} />
        <Select label="rebalance" value={cfg.protocol} options={['eager', 'cooperative']} onChange={(v) => set({ protocol: v as KafkaConfig['protocol'] })} />
        <span className="ml-auto flex items-center gap-1 text-[12px] text-ink-400">
          Partitions
          <select value={partitions} onChange={(e) => setPartitions(Number(e.target.value))} className="rounded border border-ink-600 bg-ink-900 px-1 py-0.5 text-ink-100">
            {[3, 6, 12].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <Button
            onClick={() => {
              ref.current = createKafka({ ...cfg, partitions }, Math.floor(s.t * 10) + 5);
              rerender();
            }}
          >
            <RotateCcw size={13} /> Reset
          </Button>
        </span>
      </Card>

      <Card className="mb-3 grid grid-cols-3 gap-4 p-3">
        <Range label="Producer rate" value={cfg.produceRate} min={100} max={2000} step={50} fmt={(v) => `${v} msg/s`} onChange={(v) => set({ produceRate: v })} />
        <Range label="Hot-key share" value={cfg.hotKeyShare} min={0} max={0.8} step={0.05} fmt={(v) => `${Math.round(v * 100)}% → P0`} onChange={(v) => set({ hotKeyShare: v })} />
        <Range label="Each consumer processes" value={cfg.consumerRate} min={50} max={600} step={10} fmt={(v) => `${v} msg/s`} onChange={(v) => set({ consumerRate: v })} />
        <div className="col-span-3 -my-1">
          <Toggle checked={cfg.uncleanElection} onChange={(v) => set({ uncleanElection: v })} label="Unclean leader election" help="If no in-sync replica is alive, let an out-of-sync one lead: the partition comes back, missing messages." />
        </div>
      </Card>

      <div className="mb-3 grid grid-cols-[minmax(0,1fr)_260px] gap-3">
        <Card className="p-3">
          <SectionTitle right={<span className="text-[11px] text-ink-400">replica: green = in sync · amber = behind · red = broker down · ★ leader</span>}>Partitions</SectionTitle>
          <table className="w-full text-[12px]">
            <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
              <tr>
                <th className="pb-1">Part</th>
                <th>Replicas</th>
                <th className="text-right">End offset</th>
                <th className="text-right">High watermark</th>
                <th className="text-right">Committed</th>
                <th className="w-40 pl-3">Consumer lag</th>
                <th>Consumer</th>
              </tr>
            </thead>
            <tbody>
              {s.partitions.map((p) => {
                const c = owner(p.id);
                const paused = (s.pausedUntil[p.id] ?? 0) > s.t;
                return (
                  <tr key={p.id} className="border-t border-ink-700">
                    <td className="py-1.5 font-mono">P{p.id}</td>
                    <td>
                      <span className="flex gap-1">
                        {p.replicas.map((b) => (
                          <span
                            key={b}
                            className={cx(
                              'rounded px-1 font-mono text-[11px]',
                              !s.brokersUp[b] ? 'bg-red-500/20 text-red-300' : p.isr.includes(b) ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300',
                            )}
                          >
                            {p.leader === b ? '★' : ''}B{b + 1}
                          </span>
                        ))}
                        {p.leader === null && <Pill tone="bad">offline</Pill>}
                      </span>
                    </td>
                    <td className="text-right font-mono">{p.leader === null ? '–' : fmtNum(p.leo[p.leader])}</td>
                    <td className="text-right font-mono">{fmtNum(p.hw)}</td>
                    <td className="text-right font-mono">{fmtNum(Math.floor(p.committed))}</td>
                    <td className="pl-3">
                      <div className="flex items-center gap-1.5">
                        <div className="h-2 flex-1 rounded bg-ink-800">
                          <div className="h-2 rounded bg-amber-400" style={{ width: `${(lagOf(p) / maxLag) * 100}%` }} />
                        </div>
                        <span className="w-10 text-right font-mono text-[11px] text-ink-300">{fmtNum(Math.floor(lagOf(p)))}</span>
                      </div>
                    </td>
                    <td>
                      {c > 0 ? (
                        <span className="flex items-center gap-1">
                          <span className="h-2 w-2 rounded-full" style={{ background: colorOf(c) }} />C{c}
                          {paused && <span className="text-[10.5px] text-amber-300">paused</span>}
                        </span>
                      ) : (
                        <span className="text-red-300">none</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>

        <div className="space-y-3">
          <Card className="p-3">
            <SectionTitle>Brokers</SectionTitle>
            <div className="space-y-1.5">
              {s.brokersUp.map((up, b) => (
                <div key={b} className="flex items-center justify-between text-[12.5px]">
                  <span className={up ? 'text-ink-100' : 'text-red-300'}>
                    Broker {b + 1} <span className="text-[11px] text-ink-400">leads {s.partitions.filter((p) => p.leader === b).length}</span>
                  </span>
                  <Button className="px-2 py-0.5 text-[12px]" variant={up ? 'danger' : 'subtle'} onClick={() => act(() => (up ? crashBroker(s, b) : restartBroker(s, b)))}>
                    {up ? 'Crash' : 'Restart'}
                  </Button>
                </div>
              ))}
            </div>
          </Card>
          <Card className="p-3">
            <SectionTitle
              right={
                <span className="flex gap-1">
                  <Button className="px-1.5 py-0.5" onClick={() => act(() => removeConsumer(s))} disabled={live.length <= 1} title="Remove a consumer">
                    <Minus size={12} />
                  </Button>
                  <Button className="px-1.5 py-0.5" onClick={() => act(() => addConsumer(s))} title="Add a consumer">
                    <Plus size={12} />
                  </Button>
                </span>
              }
            >
              Consumer group
            </SectionTitle>
            <ul className="space-y-1 text-[12px]">
              {live.map((c) => (
                <li key={c.id} className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: colorOf(c.id) }} />
                  C{c.id}: {s.assignment[c.id]?.length ? s.assignment[c.id].map((p) => `P${p}`).join(', ') : <span className="text-amber-300">idle (no partition)</span>}
                </li>
              ))}
            </ul>
          </Card>
          <Card className="grid grid-cols-2 gap-2 p-3 text-[12px]">
            <Stat k="Consumed" v={`${Math.round(s.consumedRate)}/s`} />
            <Stat k="Produced" v={count(s.produced)} />
            <Stat k="Writes refused" v={count(s.facts.rejectedProduce)} bad={s.facts.rejectedProduce > 0} />
            <Stat k="Acked, then lost" v={count(s.facts.lostAcked)} bad={s.facts.lostAcked > 0} />
          </Card>
        </div>
      </div>
    </LabShell>
  );
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1 text-[12px] text-ink-400">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded border border-ink-600 bg-ink-900 px-1 py-0.5 text-ink-100">
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

export function Range({ label, value, min, max, step, fmt, onChange }: { label: string; value: number; min: number; max: number; step: number; fmt: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="block text-[12px] text-ink-400">
      <span className="flex justify-between">
        {label} <span className="font-mono text-ink-200">{fmt(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mt-1 w-full accent-sky-400" />
    </label>
  );
}

const count = (n: number) => (n < 1000 ? String(Math.round(n)) : fmtNum(n));

const Stat = ({ k, v, bad }: { k: string; v: string; bad?: boolean }) => (
  <div>
    <div className="text-[10.5px] uppercase tracking-wider text-ink-400">{k}</div>
    <div className={cx('font-mono', bad ? 'text-red-300' : 'text-ink-100')}>{v}</div>
  </div>
);
