import { Mic, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fmtClock, INTERVIEW_MINUTES, interviewSummary, PHASE_BUDGET_MIN, TALK_PROMPTS } from '../../learn/interview';
import { interviewTimes, useGame } from '../../state/gameStore';
import { Card, cx, SectionTitle } from '../common';

/** Re-renders once a second while mounted. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * The interview clock: total time against 45 minutes and the current phase against its
 * suggested share. Renders nothing outside interview mode, so it can be mounted anywhere.
 */
export function InterviewTimer({ className }: { className?: string }) {
  const clock = useGame((s) => s.interview);
  const phase = useGame((s) => s.phase);
  const now = useNow();
  if (!clock) return null;
  const total = now - clock.startedAt;
  const inPhase = interviewTimes(clock, phase, now)[phase] ?? 0;
  const budget = PHASE_BUDGET_MIN[phase] * 60_000;
  const overTotal = total > INTERVIEW_MINUTES * 60_000;
  const overPhase = inPhase > budget;
  return (
    <div
      role="timer"
      aria-label={`Interview time ${fmtClock(total)} of ${INTERVIEW_MINUTES} minutes`}
      title={`Suggested: ${PHASE_BUDGET_MIN[phase]} min in this phase, ${INTERVIEW_MINUTES} min in total`}
      className={cx('flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 text-[12px]', overTotal ? 'border-red-500/50 text-red-200' : 'border-ink-600 text-ink-200', className)}
    >
      <Timer size={13} className={overTotal ? 'text-red-300' : 'text-sky-400'} />
      <span className="font-mono tabular-nums">
        {fmtClock(total)} <span className="text-ink-500">/ {INTERVIEW_MINUTES}:00</span>
      </span>
      <span className={cx('hidden font-mono tabular-nums sm:inline', overPhase ? 'text-amber-300' : 'text-ink-400')}>
        · this step {fmtClock(inPhase)}/{PHASE_BUDGET_MIN[phase]}m
      </span>
    </div>
  );
}

/** What a strong candidate says out loud in this phase. Only in interview mode. */
export function TalkItThrough({ phase }: { phase: keyof typeof TALK_PROMPTS }) {
  const on = useGame((s) => !!s.interview);
  const [open, setOpen] = useState(true);
  if (!on) return null;
  return (
    <Card className="mb-5 border-sky-500/30 bg-sky-500/5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-sky-200">
          <Mic size={14} /> Say it out loud
        </span>
        <div className="flex items-center gap-3">
          <InterviewTimer />
          <button onClick={() => setOpen(!open)} className="text-[12px] text-sky-300 hover:underline" aria-expanded={open}>
            {open ? 'Hide prompts' : 'Show prompts'}
          </button>
        </div>
      </div>
      {open && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] leading-snug text-ink-200">
          {TALK_PROMPTS[phase].map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Interview mode on/off for this run, shown on the brief. */
export function InterviewToggle() {
  const clock = useGame((s) => s.interview);
  const { startInterview, stopInterview } = useGame.getState();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-900 p-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[14px] font-semibold text-ink-100">
          <Timer size={15} className="text-sky-400" /> Interview mode
        </div>
        <p className="text-[12.5px] leading-snug text-ink-400">
          A 45-minute clock with a suggested time for each step, and prompts for what to say out loud. Practise it like the real thing.
        </p>
      </div>
      <button
        role="switch"
        aria-checked={!!clock}
        onClick={() => (clock ? stopInterview() : startInterview())}
        className={cx('relative h-6 w-11 shrink-0 rounded-full transition-colors', clock ? 'bg-sky-500' : 'bg-ink-600')}
      >
        <span className="sr-only">Interview mode</span>
        <span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform', clock ? 'translate-x-5' : 'translate-x-0.5')} />
      </button>
    </div>
  );
}

/** Time spent per step against the suggested budget. Renders nothing outside interview mode. */
export function InterviewSummary() {
  const clock = useGame((s) => s.interview);
  const phase = useGame((s) => s.phase);
  const now = useNow();
  if (!clock) return null;
  const { rows, totalMs, overall } = interviewSummary(interviewTimes(clock, phase, now));
  return (
    <Card className="p-4">
      <SectionTitle right={<span className={cx('font-mono text-[12px]', overall === 'over' ? 'text-red-300' : 'text-emerald-300')}>{fmtClock(totalMs)} / {INTERVIEW_MINUTES}:00</span>}>Interview timing</SectionTitle>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.phase} className="grid grid-cols-[7rem_1fr_6rem] items-center gap-2 text-[12.5px]">
            <span className="text-ink-300">{r.name}</span>
            <div className="h-2 rounded bg-ink-700">
              <div className={cx('h-2 rounded', r.over ? 'bg-amber-400' : 'bg-sky-400')} style={{ width: `${Math.min(100, (r.spentMs / Math.max(1, r.budgetMs)) * 50)}%` }} />
            </div>
            <span className={cx('text-right font-mono', r.over ? 'text-amber-300' : 'text-ink-300')}>
              {fmtClock(r.spentMs)} / {Math.round(r.budgetMs / 60_000)}m
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11.5px] text-ink-500">
        {overall === 'over'
          ? 'Over 45 minutes. In a real interview, keep clarifying and estimating short and spend most of the time on the design and its trade-offs.'
          : 'Within 45 minutes. Bars fill to the middle at the suggested time; amber means well over it.'}
      </p>
    </Card>
  );
}
