import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { POINTS_PER_CHALLENGE, type Challenge, type LabDef } from '../../labs';
import { useProgress } from '../../state/progressStore';
import { Card, cx, SectionTitle } from '../common';

/** Records auto-detected challenge completions in the progress store. */
export function useLabChallenges(labId: string, achieved: string[]) {
  const key = achieved.join(',');
  useEffect(() => {
    const { completeLabChallenge } = useProgress.getState();
    for (const id of achieved) completeLabChallenge(labId, id);
    // `key` stands in for `achieved`, whose identity changes every render.
  }, [labId, key]);
}

export function LabShell({ lab, children, side }: { lab: LabDef; children: ReactNode; side?: ReactNode }) {
  const done = useProgress((s) => s.labs[lab.id]) ?? [];
  return (
    <div className="mx-auto grid max-w-[1400px] grid-cols-[minmax(0,1fr)_340px] gap-5 px-6 py-5">
      <div className="min-w-0">
        <div className="mb-4">
          <h1 className="text-2xl font-bold tracking-tight">{lab.title}</h1>
          <p className="text-[14px] text-ink-300">{lab.tagline}</p>
        </div>
        {children}
      </div>
      <aside className="space-y-4">
        <Card className="p-4">
          <SectionTitle right={<span className="font-mono text-[11px] text-ink-400">{done.length}/{lab.challenges.length}</span>}>Challenges</SectionTitle>
          <ul className="space-y-2">
            {lab.challenges.map((c) => (
              <ChallengeItem key={c.id} labId={lab.id} c={c} done={done.includes(c.id)} />
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-ink-400">+{POINTS_PER_CHALLENGE} pts per challenge. Finish them all to master: {lab.concepts.join(', ')}.</p>
        </Card>
        {side}
        <Card className="p-4">
          <SectionTitle>How it works</SectionTitle>
          <div className="space-y-2 text-[13px] leading-relaxed text-ink-200">
            {lab.explain.map((p) => (
              <p key={p.slice(0, 24)}>{p}</p>
            ))}
          </div>
          <SectionTitle>
            <span className="mt-4 block">In production</span>
          </SectionTitle>
          <p className="text-[12.5px] leading-relaxed text-ink-300">{lab.realWorld}</p>
          <SectionTitle>
            <span className="mt-4 block">Interview angle</span>
          </SectionTitle>
          <p className="text-[12.5px] leading-relaxed text-ink-300">{lab.interview}</p>
        </Card>
      </aside>
    </div>
  );
}

function ChallengeItem({ labId, c, done }: { labId: string; c: Challenge; done: boolean }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const answer = (id: string) => {
    setPicked(id);
    if (c.quiz?.options.find((o) => o.id === id)?.correct) useProgress.getState().completeLabChallenge(labId, c.id);
  };
  const chosen = c.quiz?.options.find((o) => o.id === picked);
  return (
    <li>
      <button onClick={() => setOpen(!open)} className="flex w-full items-start gap-2 text-left">
        {done ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-300" /> : <Circle size={15} className="mt-0.5 shrink-0 text-ink-500" />}
        <span className={cx('text-[13px] leading-snug', done ? 'text-ink-300' : 'text-ink-100')}>
          {c.title}
          {c.quiz && <span className="ml-1.5 rounded bg-violet-500/15 px-1 text-[10px] text-violet-300">quiz</span>}
        </span>
      </button>
      {(open || (!done && !!c.quiz && !!picked)) && (
        <div className="ml-6 mt-1 space-y-2">
          <p className="text-[12px] leading-snug text-ink-400">{c.hint}</p>
          {c.quiz && (
            <div className="space-y-1.5">
              <p className="text-[12.5px] text-ink-200">{c.quiz.question}</p>
              {c.quiz.options.map((o) => (
                <button
                  key={o.id}
                  onClick={() => answer(o.id)}
                  className={cx(
                    'block w-full rounded-md border px-2 py-1.5 text-left text-[12.5px]',
                    picked === o.id ? (o.correct ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-red-500/40 bg-red-500/10') : 'border-ink-600 hover:bg-ink-800',
                  )}
                >
                  <span className="flex items-start gap-1.5">
                    {picked === o.id && (o.correct ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-300" /> : <XCircle size={13} className="mt-0.5 shrink-0 text-red-300" />)}
                    {o.text}
                  </span>
                </button>
              ))}
              {chosen && <p className="text-[12px] leading-snug text-ink-300">{chosen.feedback}</p>}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** A scrolling event log, newest last. */
export function EventLog({ events, title = 'Event log' }: { events: { t: number; text: string; tone: 'info' | 'good' | 'warn' | 'bad' }[]; title?: string }) {
  const tone = { info: 'text-ink-200', good: 'text-emerald-300', warn: 'text-amber-300', bad: 'text-red-300' };
  return (
    <Card className="p-4">
      <SectionTitle>{title}</SectionTitle>
      <div className="flex max-h-72 flex-col-reverse overflow-y-auto">
        <ul className="space-y-1 font-mono text-[11.5px] leading-snug">
          {events.length === 0 && <li className="text-ink-400">Nothing yet.</li>}
          {events.slice(-80).map((e, i) => (
            <li key={i} className={tone[e.tone]}>
              <span className="text-ink-500">{(e.t / 1000).toFixed(2)}s </span>
              {e.text}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/** Steps a mutable simulation from requestAnimationFrame at `speed` × real time and re-renders. */
export function useAnimationLoop(playing: boolean, onFrame: (wallMs: number) => void) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // Cap the step so a background tab does not fast-forward minutes at once.
      const dt = Math.min(100, now - last);
      last = now;
      onFrame(dt);
      force((x) => x + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, onFrame]);
  return () => force((x) => x + 1);
}
