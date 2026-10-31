import { useMemo, useState } from 'react';
import { getLab, lockAchieved } from '../../labs';
import { DEFAULT_LOCK, LOCK_LANES, runLock, type LockConfig } from '../../labs/lock';
import { Card, cx, fmtMs, SectionTitle, Toggle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';
import { Swimlanes } from './Swimlanes';

const lab = getLab('lock')!;

const OUTCOME = {
  safe: { title: 'Safe', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' },
  aborted: { title: 'Safe: A noticed and aborted', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' },
  fenced: { title: 'Safe: stale write rejected by fencing', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' },
  corrupted: { title: 'Data corrupted: two clients held the lock', cls: 'border-red-500/40 bg-red-500/10 text-red-200' },
};

export function LockLab() {
  const [cfg, setCfg] = useState<LockConfig>(DEFAULT_LOCK);
  const run = useMemo(() => runLock(cfg), [cfg]);
  useLabChallenges(lab.id, lockAchieved(cfg, run));
  const set = (patch: Partial<LockConfig>) => setCfg({ ...cfg, ...patch });
  const o = OUTCOME[run.outcome];

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 grid grid-cols-2 gap-x-8 gap-y-1 p-3">
        <div className="space-y-2">
          <Choice label="Lease length" values={[500, 1000, 2000, 5000]} value={cfg.leaseMs} onChange={(v) => set({ leaseMs: v })} />
          <Choice label="A's pause (GC, VM migration…)" values={[300, 800, 1500, 6000]} value={cfg.pauseMs} onChange={(v) => set({ pauseMs: v })} />
          <p className="text-[11.5px] text-ink-400">Client A takes the lock, works for 200 ms, freezes, then writes. Client B starts asking for the lock at 300 ms.</p>
        </div>
        <div>
          <Toggle checked={cfg.checkBeforeWrite} onChange={(v) => set({ checkBeforeWrite: v })} label="Check lease before writing" help="A asks the lock service whether it still holds the lock." />
          {cfg.checkBeforeWrite && (
            <Toggle checked={cfg.pauseAfterCheck} onChange={(v) => set({ pauseAfterCheck: v })} label="Pause hits after the check" help="Off: A freezes before the check, so the check catches it." />
          )}
          <Toggle checked={cfg.fencing} onChange={(v) => set({ fencing: v })} label="Fencing tokens" help="Storage rejects writes with a token lower than one it has seen." />
        </div>
      </Card>

      <div className={cx('mb-3 rounded-lg border px-3 py-2', o.cls)}>
        <div className="text-[14px] font-semibold">{o.title}</div>
        <p className="text-[13px] text-ink-200">{run.explanation}</p>
        <p className="mt-1 font-mono text-[12px] text-ink-300">Final value in storage: {run.finalValue}</p>
      </div>

      <Card className="p-3">
        <SectionTitle right={<span className="text-[11px] text-ink-400">shaded gaps are long idle periods drawn compressed</span>}>Timeline</SectionTitle>
        <Swimlanes lanes={LOCK_LANES} spans={run.spans} marks={run.marks} arrows={run.arrows} endMs={run.endMs} />
      </Card>
    </LabShell>
  );
}

function Choice({ label, values, value, onChange }: { label: string; values: number[]; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 text-[13px]">
      <span className="text-ink-200">{label}</span>
      <span className="flex gap-1">
        {values.map((v) => (
          <button
            key={v}
            onClick={() => onChange(v)}
            className={cx('rounded-md border px-2 py-0.5 font-mono text-[12px]', v === value ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
          >
            {fmtMs(v)}
          </button>
        ))}
      </span>
    </div>
  );
}
