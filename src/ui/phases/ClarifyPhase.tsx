import { ArrowRight, CheckCircle2, CircleHelp, MinusCircle } from 'lucide-react';
import { getScenario } from '../../scenarios';
import { clarifyScore } from '../../scoring/interview';
import { useGame } from '../../state/gameStore';
import { Button, Card, cx, Pill } from '../common';
import { TalkItThrough } from '../learn/Interview';

export function ClarifyPhase() {
  const id = useGame((s) => s.scenarioId);
  const asked = useGame((s) => s.asked);
  const done = useGame((s) => s.clarifyDone);
  const { ask, finishClarify, setPhase } = useGame.getState();
  const s = id ? getScenario(id) : undefined;
  if (!s) return null;
  const left = s.clarify.maxAsks - asked.length;
  const result = clarifyScore(s, asked);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-[1fr_380px] gap-6 px-6 py-8">
      <div>
        <TalkItThrough phase="clarify" />
        <h2 className="mb-1 text-2xl font-bold">Clarify the requirements</h2>
        <p className="mb-4 text-ink-300">“{s.brief}” Ask what you need to know before designing. Good engineers ask about scale, access patterns, SLAs and constraints before choosing technology.</p>
        <div className="mb-3 text-sm text-ink-400">
          Questions left: <b className={left > 0 ? 'text-ink-100' : 'text-red-300'}>{left}</b> / {s.clarify.maxAsks}
        </div>
        <div className="grid gap-2">
          {s.clarify.questions.map((q) => {
            const isAsked = asked.includes(q.id);
            const reveal = done && !isAsked;
            return (
              <button
                key={q.id}
                disabled={isAsked || left <= 0 || done}
                onClick={() => ask(q.id)}
                className={cx(
                  'rounded-lg border px-4 py-3 text-left transition-colors',
                  isAsked ? 'border-sky-500/40 bg-sky-500/5' : 'border-ink-700 bg-ink-850 hover:enabled:border-ink-500 hover:enabled:bg-ink-800',
                  !isAsked && (left <= 0 || done) && 'opacity-60',
                )}
              >
                <div className="flex items-start gap-2">
                  <CircleHelp size={16} className={cx('mt-0.5 shrink-0', isAsked ? 'text-sky-300' : 'text-ink-500')} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] text-ink-100">{q.q}</div>
                    {(isAsked || reveal) && (
                      <div className={cx('mt-1 text-[13.5px]', isAsked ? 'text-ink-200' : 'text-ink-400')}>
                        → {q.answer}
                      </div>
                    )}
                    {done && (
                      <div className="mt-1">
                        {q.quality === 'critical' && <Pill tone={isAsked ? 'ok' : 'bad'}>critical</Pill>}
                        {q.quality === 'useful' && <Pill tone="accent">useful</Pill>}
                        {q.quality === 'irrelevant' && <Pill tone={isAsked ? 'warn' : 'neutral'}>not about architecture</Pill>}
                      </div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <Card className="sticky top-6 p-5">
          {!done ? (
            <>
              <h3 className="mb-2 font-semibold">Your notes</h3>
              {asked.length === 0 && <p className="text-sm text-ink-400">Answers you get will be collected here.</p>}
              <ul className="space-y-2 text-[13px] text-ink-200">
                {asked.map((qid) => {
                  const q = s.clarify.questions.find((x) => x.id === qid)!;
                  return <li key={qid}>• {q.answer}</li>;
                })}
              </ul>
              <Button variant="primary" className="mt-4 w-full" onClick={finishClarify} disabled={asked.length === 0}>
                I have enough to start
              </Button>
            </>
          ) : (
            <>
              <h3 className="mb-1 font-semibold">Clarification score: {Math.round(result.score * 100)}%</h3>
              <p className="mb-3 text-sm text-ink-300">
                You asked {result.criticalAsked} of {result.criticalTotal} critical questions{result.wasted ? ` and spent ${result.wasted} on questions that do not shape the architecture` : ''}.
              </p>
              {result.missed.length > 0 && (
                <div className="mb-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-[13px] text-amber-100">
                  <div className="mb-1 flex items-center gap-1 font-semibold">
                    <MinusCircle size={14} /> You missed
                  </div>
                  {result.missed.map((m) => (
                    <div key={m.id} className="mb-1">
                      <b>{m.q}</b> {m.answer}
                    </div>
                  ))}
                  <div className="mt-1 text-amber-200/80">In a real interview you might have designed for the wrong system. All answers are now revealed.</div>
                </div>
              )}
              {result.missed.length === 0 && (
                <div className="mb-3 flex items-center gap-1.5 text-sm text-emerald-300">
                  <CheckCircle2 size={15} /> All the critical requirements uncovered.
                </div>
              )}
              <Button variant="primary" className="w-full" onClick={() => setPhase('estimate')}>
                Estimate the scale <ArrowRight size={15} />
              </Button>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
