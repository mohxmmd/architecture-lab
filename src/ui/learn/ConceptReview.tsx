import { ArrowLeft, ArrowRight, Brain, CheckCircle2, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { conceptLabel, questionsFor, type ReviewQuestion } from '../../learn/questions';
import { dueConcepts, INTERVALS, mastery, nextDue, pickIndex, SESSION_SIZE } from '../../learn/schedule';
import { optionOrder } from '../../learn/shuffle';
import { today, useReview } from '../../state/reviewStore';
import { Button, Card, cx, Pill } from '../common';

interface Item {
  concept: string;
  q: ReviewQuestion;
  order: number[];
}

/** Builds a session: the due concepts (or, for extra practice, the weakest earned ones). */
function buildSession(practice: boolean): Item[] {
  const { cards } = useReview.getState();
  const ids = practice
    ? Object.entries(cards)
        .sort(([a, x], [b, y]) => x.box - y.box || x.due - y.due || a.localeCompare(b))
        .map(([k]) => k)
    : dueConcepts(cards, today());
  return ids.slice(0, SESSION_SIZE).flatMap((concept) => {
    const qs = questionsFor(concept);
    const i = pickIndex(cards[concept], qs.length);
    if (i < 0) return [];
    const q = qs[i];
    return [{ concept, q, order: optionOrder(q.id, cards[concept]?.reviews ?? 0, q.options.length) }];
  });
}

const dayWord = (d: number) => (d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);

/** The concept review screen: one question at a time, then why, then the next. */
export function ConceptReview({ onExit }: { onExit: () => void }) {
  const sync = useReview((s) => s.sync);
  useEffect(() => sync(), [sync]);
  const cards = useReview((s) => s.cards);
  const [practice, setPractice] = useState(false);
  const [session, setSession] = useState<Item[] | null>(null);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [right, setRight] = useState(0);
  const earned = Object.keys(cards).length;
  const due = useMemo(() => dueConcepts(cards, today()).length, [cards]);

  const start = (p: boolean) => {
    setPractice(p);
    setSession(buildSession(p));
    setAt(0);
    setPicked(null);
    setRight(0);
  };

  const header = (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <Button variant="ghost" onClick={onExit}>
        <ArrowLeft size={15} /> Back
      </Button>
      <span className="flex items-center gap-2 text-[12.5px] text-ink-400">
        <Brain size={15} className="text-sky-400" /> {earned} concepts · {Math.round(mastery(cards) * 100)}% well remembered
      </span>
    </div>
  );

  // Start screen.
  if (!session) {
    const next = nextDue(cards);
    return (
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        {header}
        <h1 className="mb-2 text-2xl font-bold tracking-tight">Concept review</h1>
        <p className="mb-6 text-[14px] leading-relaxed text-ink-300">
          Short questions about the ideas you have earned by passing levels. Answer right and a concept comes back later (1, 2, 4, 8… days); miss it and it comes back tomorrow. A few minutes a day is enough to keep them.
        </p>
        {earned === 0 ? (
          <Card className="p-5 text-[14px] text-ink-300">Pass your first level to earn concepts. They will show up here for review.</Card>
        ) : (
          <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <div className="text-[15px] font-semibold text-ink-100">{due > 0 ? `${due} concept${due === 1 ? '' : 's'} due` : 'All caught up'}</div>
              <p className="text-[12.5px] text-ink-400">{due > 0 ? `A session asks about up to ${SESSION_SIZE} of them.` : next !== null ? `Next review ${dayWord(next - today())}.` : ''}</p>
            </div>
            <div className="flex gap-2">
              {due > 0 && (
                <Button variant="primary" className="px-4 py-2" onClick={() => start(false)}>
                  Start review <ArrowRight size={15} />
                </Button>
              )}
              <Button variant={due > 0 ? 'ghost' : 'primary'} className="px-4 py-2" onClick={() => start(true)}>
                Practise the weakest
              </Button>
            </div>
          </Card>
        )}
      </div>
    );
  }

  // Summary.
  if (at >= session.length) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        {header}
        <Card className="p-6 text-center">
          <div className="mb-1 text-3xl font-bold text-ink-100">
            {right} / {session.length}
          </div>
          <p className="mb-4 text-[14px] text-ink-300">{session.length === 0 ? 'Nothing to review right now.' : right === session.length ? 'Every answer right. Those concepts come back later.' : 'Missed concepts come back tomorrow.'}</p>
          <div className="flex justify-center gap-2">
            <Button variant="primary" className="px-4 py-2" onClick={onExit}>
              Done
            </Button>
            <Button variant="ghost" onClick={() => start(true)}>
              Practise more
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const item = session[at];
  const { q } = item;
  const answered = picked !== null;
  const correct = picked === q.answer;
  const choose = (i: number) => {
    if (answered) return;
    setPicked(i);
    if (i === q.answer) setRight((r) => r + 1);
    useReview.getState().answer(item.concept, i === q.answer);
  };
  const card = cards[item.concept];
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      {header}
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[12px] text-ink-400">
          Question {at + 1} of {session.length}
          {practice && ' · practice'}
        </span>
        <div className="flex gap-1" aria-hidden>
          {session.map((_, i) => (
            <span key={i} className={cx('h-1.5 w-6 rounded-full', i < at ? 'bg-emerald-400' : i === at ? 'bg-sky-400' : 'bg-ink-600')} />
          ))}
        </div>
      </div>
      <Card className="p-5">
        <div className="mb-3 flex flex-wrap gap-1.5">
          <Pill tone="accent">{conceptLabel(item.concept)}</Pill>
          {q.kind === 'predict' && <Pill>Predict what happens</Pill>}
        </div>
        <h2 className="mb-4 text-[17px] font-semibold leading-snug text-ink-100">{q.prompt}</h2>
        <div className="grid gap-2" role="group" aria-label="Answers">
          {item.order.map((i) => {
            const isAnswer = i === q.answer;
            const isPicked = i === picked;
            return (
              <button
                key={i}
                onClick={() => choose(i)}
                disabled={answered}
                className={cx(
                  'flex items-start gap-2 rounded-lg border px-4 py-3 text-left text-[14px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400',
                  !answered && 'border-ink-600 bg-ink-850 text-ink-100 hover:border-ink-400',
                  answered && isAnswer && 'border-emerald-500/60 bg-emerald-500/10 text-ink-100',
                  answered && isPicked && !isAnswer && 'border-red-500/60 bg-red-500/10 text-ink-100',
                  answered && !isAnswer && !isPicked && 'border-ink-700 text-ink-400',
                )}
              >
                {answered && isAnswer && <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-300" />}
                {answered && isPicked && !isAnswer && <XCircle size={16} className="mt-0.5 shrink-0 text-red-300" />}
                <span>{q.options[i]}</span>
              </button>
            );
          })}
        </div>
        {answered && (
          <div className="mt-4 rounded-lg bg-ink-900 p-4" aria-live="polite">
            <div className={cx('mb-1 text-[14px] font-semibold', correct ? 'text-emerald-300' : 'text-red-300')}>{correct ? 'Right.' : 'Not quite.'}</div>
            <p className="text-[13.5px] leading-relaxed text-ink-200">{q.why}</p>
            <p className="mt-2 text-[12px] text-ink-500">Back {dayWord(card ? card.due - today() : INTERVALS[0])}.</p>
          </div>
        )}
      </Card>
      {answered && (
        <div className="mt-4 flex justify-end">
          <Button variant="primary" className="px-4 py-2" autoFocus onClick={() => (setAt(at + 1), setPicked(null))}>
            {at + 1 < session.length ? 'Next question' : 'See results'} <ArrowRight size={15} />
          </Button>
        </div>
      )}
    </div>
  );
}
