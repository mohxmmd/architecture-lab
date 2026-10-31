import { useSim } from '../../state/simStore';
import { fmtUsd, SectionTitle } from '../common';

export function CostTab() {
  const sim = useSim((s) => s.sim);
  useSim((s) => s.frame?.t); // refresh with the simulation
  const setup = useSim((s) => s.setup);
  if (!sim) return null;
  const groups = sim.costBreakdown().map((g) => ({ ...g, total: g.lines.reduce((a, l) => a + l.usd, 0) }));
  groups.sort((a, b) => b.total - a.total);
  const total = groups.reduce((a, g) => a + g.total, 0);
  const budget = setup?.budget ?? 0;
  const max = Math.max(1, ...groups.map((g) => g.total));
  return (
    <div className="grid h-full grid-cols-[1fr_300px] gap-4 overflow-y-auto p-3">
      <div>
        <SectionTitle>Monthly cost by component {setup?.context.avgRps ? '(at the scenario’s average traffic)' : '(if current traffic were sustained)'}</SectionTitle>
        <div className="space-y-1.5">
          {groups.map((g) => (
            <div key={g.nodeId}>
              <div className="flex justify-between text-[12px]">
                <span className="text-ink-200">{g.label}</span>
                <span className="font-mono text-ink-100">{fmtUsd(g.total)}</span>
              </div>
              <div className="h-1.5 w-full rounded bg-ink-700">
                <div className="h-1.5 rounded bg-sky-400" style={{ width: `${(g.total / max) * 100}%` }} />
              </div>
              <div className="text-[10.5px] text-ink-400">{g.lines.map((l) => `${l.label} ${fmtUsd(l.usd)}`).join(' · ')}</div>
            </div>
          ))}
          {groups.length === 0 && <p className="text-[12px] text-ink-400">Press play: usage-based costs need traffic.</p>}
        </div>
      </div>
      <div>
        <SectionTitle>Total</SectionTitle>
        <div className={`font-mono text-2xl ${budget && total > budget ? 'text-red-300' : 'text-ink-100'}`}>{fmtUsd(total)}/mo</div>
        {budget > 0 && (
          <>
            <div className="text-[12px] text-ink-400">Budget {fmtUsd(budget)}/mo · {Math.round((total / budget) * 100)}% used</div>
            <div className="mt-2 h-2 w-full rounded bg-ink-700">
              <div className="h-2 rounded" style={{ width: `${Math.min(100, (total / budget) * 100)}%`, background: total > budget ? '#f87171' : '#34d399' }} />
            </div>
          </>
        )}
        <p className="mt-3 text-[11.5px] leading-snug text-ink-400">
          The best architecture is not the most expensive one. Watch for: bandwidth (egress) on byte-heavy workloads, managed per-request pricing at high RPS, and idle over-provisioned databases.
        </p>
      </div>
    </div>
  );
}
