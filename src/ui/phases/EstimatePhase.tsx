import { ArrowRight, Calculator } from 'lucide-react';
import { getScenario } from '../../scenarios';
import { estimateScore } from '../../scoring/interview';
import { useGame } from '../../state/gameStore';
import { Button, Card, cx, fmtNum, Pill } from '../common';
import { TalkItThrough } from '../learn/Interview';

export function EstimatePhase() {
  const id = useGame((s) => s.scenarioId);
  const estimates = useGame((s) => s.estimates);
  const done = useGame((s) => s.estimateDone);
  const { setEstimate, submitEstimates, setPhase } = useGame.getState();
  const s = id ? getScenario(id) : undefined;
  if (!s) return null;
  const result = estimateScore(s, estimates);
  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <TalkItThrough phase="estimate" />
      <h2 className="mb-1 flex items-center gap-2 text-2xl font-bold">
        <Calculator size={22} /> Back-of-the-envelope estimation
      </h2>
      <p className="mb-6 text-ink-300">Estimate before you design. Within 2× is great: the goal is the right order of magnitude, not precision. Useful constants: 86,400 s/day, peak ≈ 2–4× average, 1 KB × 1M = 1 GB.</p>
      <div className="space-y-3">
        {result.rows.map((r) => (
          <Card key={r.item.id} className="p-4">
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <div className="text-[14px] text-ink-100">{r.item.label}</div>
                <div className="text-[12px] text-ink-400">{r.item.unit}</div>
              </div>
              <input
                inputMode="decimal"
                disabled={done}
                value={estimates[r.item.id] ?? ''}
                onChange={(e) => setEstimate(r.item.id, e.target.value)}
                placeholder="your estimate"
                className="w-44 rounded-md border border-ink-600 bg-ink-900 px-3 py-1.5 text-right font-mono text-sm outline-none focus:border-sky-500 disabled:opacity-70"
              />
              {done && (
                <div className="w-48 text-right">
                  <div className="font-mono text-sm text-ink-100">actual ≈ {fmtNum(r.item.truth)}</div>
                  <Pill tone={r.verdict === 'great' ? 'ok' : r.verdict === 'ok' ? 'warn' : 'bad'}>
                    {r.verdict === 'missing' ? 'no estimate' : r.verdict === 'great' ? 'within 2×' : r.verdict === 'ok' ? 'within 4×' : `off by ${Math.round(Math.max(r.ratio!, 1 / r.ratio!))}×`}
                  </Pill>
                </div>
              )}
            </div>
            {done && (
              <div className={cx('mt-3 rounded-md bg-ink-900 px-3 py-2 font-mono text-[12.5px] text-ink-300')}>
                {r.item.steps.map((st) => (
                  <div key={st}>{st}</div>
                ))}
              </div>
            )}
          </Card>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-3">
        {!done ? (
          <>
            <Button variant="primary" onClick={submitEstimates}>
              Check my estimates
            </Button>
            <Button variant="ghost" onClick={() => setPhase('design')}>
              Skip
            </Button>
          </>
        ) : (
          <>
            <div className="text-sm text-ink-300">
              Estimation score: <b className="text-ink-100">{Math.round(result.score * 100)}%</b>
            </div>
            <Button variant="primary" onClick={() => setPhase('design')}>
              Design the architecture <ArrowRight size={15} />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
