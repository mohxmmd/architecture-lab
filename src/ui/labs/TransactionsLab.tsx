import { useMemo, useState } from 'react';
import { getLab, transactionsAchieved } from '../../labs';
import { runTx, SERVICES, TX_FAILURES, TX_LANES, type FinalState, type TxConfig, type TxMode } from '../../labs/transactions';
import { Card, cx, fmtMs, Pill, SectionTitle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';
import { Swimlanes } from './Swimlanes';

const lab = getLab('transactions')!;
const MODES: { id: TxMode; label: string }[] = [
  { id: '2pc', label: 'Two-phase commit' },
  { id: 'saga', label: 'Saga (orchestrated)' },
];
const STATE_TONE: Record<FinalState, 'ok' | 'bad' | 'warn' | 'neutral'> = { committed: 'ok', aborted: 'neutral', compensated: 'warn', untouched: 'neutral' };

export function TransactionsLab() {
  const [cfg, setCfg] = useState<TxConfig>({ mode: '2pc', failure: 'none', recoveryMs: 3000 });
  const run = useMemo(() => runTx(cfg), [cfg]);
  const both = useMemo(() => MODES.map((m) => ({ mode: m, run: runTx({ ...cfg, mode: m.id }) })), [cfg]);
  useLabChallenges(lab.id, transactionsAchieved(cfg, run));
  const set = (patch: Partial<TxConfig>) => setCfg({ ...cfg, ...patch });

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 space-y-2 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {MODES.map((m) => (
            <Tab key={m.id} active={cfg.mode === m.id} onClick={() => set({ mode: m.id })}>
              {m.label}
            </Tab>
          ))}
          <span className="mx-2 h-5 w-px bg-ink-600" />
          {TX_FAILURES.map((f) => (
            <Tab key={f.id} active={cfg.failure === f.id} onClick={() => set({ failure: f.id })} title={f.help}>
              {f.label}
            </Tab>
          ))}
        </div>
        <div className="flex items-center gap-2 text-[12px] text-ink-400">
          <span>{TX_FAILURES.find((f) => f.id === cfg.failure)?.help}</span>
          {cfg.failure === 'coordinator-crash' && (
            <span className="ml-auto flex items-center gap-1">
              Coordinator down for
              {[1000, 3000, 10000].map((v) => (
                <button key={v} onClick={() => set({ recoveryMs: v })} className={cx('rounded px-1.5 py-0.5 font-mono', cfg.recoveryMs === v ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
                  {fmtMs(v)}
                </button>
              ))}
            </span>
          )}
        </div>
      </Card>

      <Card className="mb-3 p-3">
        <SectionTitle right={<span className="text-[11px] text-ink-400">shaded gaps are long waits drawn compressed</span>}>
          {MODES.find((m) => m.id === cfg.mode)?.label}: {run.outcome}
        </SectionTitle>
        <Swimlanes lanes={TX_LANES} spans={run.spans} marks={run.marks} arrows={run.arrows} endMs={run.totalMs + 20} />
      </Card>

      <Card className="p-3">
        <SectionTitle>Both approaches, same failure</SectionTitle>
        <table className="w-full text-[12.5px]">
          <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
            <tr>
              <th className="pb-1">Approach</th>
              <th>Outcome</th>
              {SERVICES.map((s) => (
                <th key={s}>{s}</th>
              ))}
              <th title="Total time until the transaction is fully decided">Duration</th>
              <th title="Sum over services of time holding locks other orders wait on">Locks held</th>
              <th title="Participants unable to decide on their own">Blocked</th>
              <th title="Time during which a reader could see a half-finished order">Partial state visible</th>
            </tr>
          </thead>
          <tbody>
            {both.map(({ mode, run: r }) => (
              <tr key={mode.id} className={cx('border-t border-ink-700', mode.id === cfg.mode && 'bg-sky-500/5')}>
                <td className="py-1.5">{mode.label}</td>
                <td>{r.outcome}</td>
                {SERVICES.map((s) => (
                  <td key={s}>
                    <Pill tone={STATE_TONE[r.final[s]]}>{r.final[s]}</Pill>
                  </td>
                ))}
                <td className="font-mono">{fmtMs(r.totalMs)}</td>
                <td className="font-mono">{fmtMs(r.lockMs)}</td>
                <td className={cx('font-mono', r.blockedMs > 0 && 'text-red-300')}>{r.blockedMs > 0 ? fmtMs(r.blockedMs) : '–'}</td>
                <td className={cx('font-mono', r.inconsistentMs > 0 && 'text-amber-300')}>{r.inconsistentMs > 0 ? fmtMs(r.inconsistentMs) : 'never'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11.5px] text-ink-400">
          2PC pays in locks and blocking: while participants are prepared, every other order for the same rows waits. The saga pays in visibility: each step commits immediately, so others can see a charge
          without an order, or a reservation that is later released.
        </p>
      </Card>
    </LabShell>
  );
}

function Tab({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={cx('rounded-md border px-2.5 py-1 text-[12.5px]', active ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
    >
      {children}
    </button>
  );
}
