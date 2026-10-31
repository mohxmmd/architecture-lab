import { useCallback, useMemo, useRef, useState } from 'react';
import { getLab, quorumAchieved } from '../../labs';
import { advanceQuorum, antiEntropy, configureQuorum, createQuorum, quorumMatrix, readQuorum, setReplicaUp, writeQuorum, type QuorumConfig, type QuorumState } from '../../labs/quorum';
import { Button, Card, cx, fmtMs, fmtPct, Pill, SectionTitle, Toggle } from '../common';
import { EventLog, LabShell, useAnimationLoop, useLabChallenges } from './LabShell';

const lab = getLab('quorum')!;

export function QuorumLab() {
  const ref = useRef<QuorumState>(createQuorum());
  const s = ref.current;
  const onFrame = useCallback((dt: number) => advanceQuorum(ref.current, dt), []);
  const rerender = useAnimationLoop(true, onFrame);
  useLabChallenges(lab.id, quorumAchieved(s));
  const [failed, setFailed] = useState(0);

  const cfg = s.config;
  const set = (patch: Partial<QuorumConfig>) => {
    const next = { ...cfg, ...patch };
    next.r = Math.min(next.r, next.n);
    next.w = Math.min(next.w, next.n);
    ref.current = configureQuorum(s, next);
    rerender();
  };
  const strong = cfg.r + cfg.w > cfg.n;
  const n = cfg.n;
  const lag = cfg.lagMs;
  const failedClamped = Math.min(failed, n - 1);
  const matrix = useMemo(() => quorumMatrix({ n, failed: failedClamped, lagMs: lag, gapMs: lag / 4 }), [n, failedClamped, lag]);

  return (
    <LabShell lab={lab} side={<EventLog events={s.events} />}>
      <Card className="mb-3 grid grid-cols-[auto_auto_auto_1fr] items-end gap-5 p-3">
        <Picker label="Replicas (N)" values={[3, 5, 7]} value={cfg.n} onChange={(v) => set({ n: v })} />
        <Picker label="Write quorum (W)" values={range(cfg.n)} value={cfg.w} onChange={(v) => set({ w: v })} />
        <Picker label="Read quorum (R)" values={range(cfg.n)} value={cfg.r} onChange={(v) => set({ r: v })} />
        <div className="flex items-end gap-4">
          <label className="block text-[12px] text-ink-400">
            Replication lag <span className="font-mono text-ink-200">{fmtMs(cfg.lagMs)}</span>
            <input type="range" min={500} max={6000} step={250} value={cfg.lagMs} onChange={(e) => set({ lagMs: Number(e.target.value) })} className="mt-1 block w-40 accent-sky-400" />
          </label>
          <div className="w-44">
            <Toggle checked={cfg.readRepair} onChange={(v) => set({ readRepair: v })} label="Read repair" />
          </div>
        </div>
      </Card>

      <div className={cx('mb-3 rounded-lg border px-3 py-2 text-[13px]', strong ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' : 'border-amber-500/30 bg-amber-500/10 text-amber-200')}>
        R + W = {cfg.r + cfg.w} {strong ? '>' : '≤'} N = {cfg.n}.{' '}
        {strong ? 'Every read set overlaps every write set, so reads return the latest acknowledged write.' : 'A read can miss every replica that has the latest write: stale reads are possible.'}{' '}
        Tolerates {Math.max(0, cfg.n - cfg.w)} down for writes, {Math.max(0, cfg.n - cfg.r)} down for reads.
      </div>

      <Card className="mb-3 p-3">
        <div className="mb-3 flex items-center gap-2">
          <Button variant="primary" onClick={() => (writeQuorum(s), rerender())}>
            Write
          </Button>
          <Button variant="primary" onClick={() => (readQuorum(s), rerender())}>
            Read
          </Button>
          <Button onClick={() => (antiEntropy(s), rerender())} title="Background repair that syncs every live replica">
            Run anti-entropy
          </Button>
          <span className="ml-auto text-[12.5px] text-ink-300">
            Latest acknowledged write: <span className="font-mono text-ink-100">v{s.latest.version} "{s.latest.value}"</span>
          </span>
        </div>
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cfg.n}, minmax(0, 1fr))` }}>
          {s.replicas.map((r) => {
            const touched = s.lastOp?.ids.includes(r.id);
            // Show the newest write still in flight, if it is newer than what the replica has.
            const p = r.pending.reduce<(typeof r.pending)[number] | undefined>((a, b) => (!a || b.version > a.version ? b : a), undefined);
            const inFlight = p && p.version > r.version ? p : undefined;
            const stale = r.version < s.latest.version;
            return (
              <div
                key={r.id}
                className={cx(
                  'rounded-lg border p-2',
                  !r.up ? 'border-red-500/40 bg-red-500/5' : touched ? (s.lastOp?.kind === 'write' ? 'border-sky-400 bg-sky-500/10' : 'border-violet-400 bg-violet-500/10') : 'border-ink-600',
                )}
              >
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-mono text-[13px] font-semibold">R{r.id + 1}</span>
                  {!r.up ? <Pill tone="bad">down</Pill> : stale ? <Pill tone="warn">behind</Pill> : <Pill tone="ok">current</Pill>}
                </div>
                <div className="font-mono text-[13px] text-ink-100">v{r.version}</div>
                <div className="truncate text-[12px] text-ink-300">"{r.value}"</div>
                <div className="mt-1.5 h-1.5 rounded bg-ink-700" title={inFlight ? `replicating v${inFlight.version}` : 'nothing pending'}>
                  {inFlight && <div className="h-1.5 rounded bg-sky-400" style={{ width: `${Math.min(100, ((s.t - inFlight.sentAt) / (inFlight.applyAt - inFlight.sentAt)) * 100)}%` }} />}
                </div>
                <div className="mt-0.5 text-[10.5px] text-ink-400">{inFlight ? `receiving v${inFlight.version}…` : r.up ? 'idle' : 'misses writes'}</div>
                <Button className="mt-1.5 w-full py-0.5 text-[12px]" variant={r.up ? 'danger' : 'subtle'} onClick={() => (setReplicaUp(s, r.id, !r.up), rerender())}>
                  {r.up ? 'Take down' : 'Bring back'}
                </Button>
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-[11.5px] text-ink-400">Blue = replicas that acknowledged the last write. Violet = replicas the last read asked. The bar shows async replication in flight.</p>
      </Card>

      <Card className="p-3">
        <SectionTitle
          right={
            <label className="flex items-center gap-1 text-[12px] text-ink-400">
              Replicas down
              <select value={failedClamped} onChange={(e) => setFailed(Number(e.target.value))} className="rounded border border-ink-600 bg-ink-900 px-1 py-0.5 text-ink-100">
                {range(cfg.n).map((f) => f - 1).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
          }
        >
          Every R / W for N = {cfg.n}
        </SectionTitle>
        <p className="mb-2 text-[12px] text-ink-400">
          400 seeded write-then-read pairs per cell, read about {fmtMs(cfg.lagMs / 4)} after the write. Cell shows the stale-read rate and the p99 latency of waiting for the slowest replica in the quorum.
        </p>
        <div className="overflow-x-auto">
          <table className="text-[11.5px]">
            <thead>
              <tr>
                <td className="pr-2 text-right text-ink-500">W ↓ R →</td>
                {range(cfg.n).map((r) => (
                  <td key={r} className="px-1 text-center font-mono text-ink-300">
                    R={r}
                  </td>
                ))}
              </tr>
            </thead>
            <tbody>
              {range(cfg.n).map((w) => (
                <tr key={w}>
                  <td className="pr-2 text-right font-mono text-ink-300">W={w}</td>
                  {range(cfg.n).map((r) => {
                    const cell = matrix.find((m) => m.r === r && m.w === w)!;
                    const down = !cell.readAvailable || !cell.writeAvailable;
                    const current = r === cfg.r && w === cfg.w;
                    return (
                      <td key={r} className="p-0.5">
                        <div
                          className={cx('w-32 rounded px-1.5 py-1 text-center', current && 'ring-2 ring-sky-400')}
                          style={{ background: down ? '#2a1215' : cell.staleRate > 0 ? `rgb(251 146 60 / ${0.15 + cell.staleRate * 0.6})` : 'rgb(52 211 153 / 0.15)' }}
                        >
                          {down ? (
                            <span className="text-red-300">{!cell.writeAvailable ? 'writes fail' : 'reads fail'}</span>
                          ) : (
                            <>
                              <div className={cell.staleRate > 0 ? 'text-amber-200' : 'text-emerald-200'}>{cell.staleRate > 0 ? `${fmtPct(cell.staleRate, 0)} stale` : 'fresh'}</div>
                              <div className="whitespace-nowrap font-mono text-[10.5px] text-ink-300">
                                r {fmtMs(cell.readP99Ms)} · w {fmtMs(cell.writeP99Ms)}
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </LabShell>
  );
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

function Picker({ label, values, value, onChange }: { label: string; values: number[]; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <div className="mb-1 text-[12px] text-ink-400">{label}</div>
      <div className="flex gap-1">
        {values.map((v) => (
          <button
            key={v}
            onClick={() => onChange(v)}
            className={cx('h-7 w-7 rounded-md border font-mono text-[13px]', v === value ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
          >
            {v}
          </button>
        ))}
      </div>
    </div>
  );
}
