import { useEffect, useMemo, useState } from 'react';
import { getComponent } from '../../catalog';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { Button, cx } from '../common';

export const PREDICT_NONE = 'none';

/**
 * "Predict before you play": before the verdict, the player commits to what will break first.
 * Guessing wrong is the useful part: it shows which mental model of the system was off.
 */
export function PredictDialog({ onClose }: { onClose: () => void }) {
  // Select the stored array and filter outside the selector: a new array per call would re-render forever.
  const allNodes = useDesign((s) => s.design.nodes);
  const nodes = useMemo(() => allNodes.filter((n) => getComponent(n.kind).role !== 'client'), [allNodes]);
  const previous = useGame((s) => s.prediction);
  const runReview = useGame((s) => s.runReview);
  const [choice, setChoice] = useState<string | null>(previous && (previous === PREDICT_NONE || nodes.some((n) => n.id === previous)) ? previous : null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const submit = (prediction: string | null) => {
    onClose();
    runReview(prediction);
  };
  const options = [...nodes.map((n) => ({ id: n.id, label: n.label ?? getComponent(n.kind).label, sub: getComponent(n.kind).category })), { id: PREDICT_NONE, label: 'Nothing: it holds', sub: 'Every requirement is met' }];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="predict-title" onClick={onClose}>
      <div className="w-full max-w-lg rounded-xl border border-ink-600 bg-ink-900 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 id="predict-title" className="mb-1 text-lg font-semibold">Before the verdict: what breaks first?</h2>
        <p className="mb-4 text-[13px] text-ink-300">Commit to a prediction. The review tells you whether you read your own system right.</p>
        <div className="mb-4 grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto">
          {options.map((o) => (
            <button
              key={o.id}
              onClick={() => setChoice(o.id)}
              aria-pressed={choice === o.id}
              className={cx('rounded-lg border px-3 py-2 text-left', choice === o.id ? 'border-sky-400 bg-sky-500/10' : 'border-ink-700 hover:border-ink-500')}
            >
              <div className="text-[13.5px] text-ink-100">{o.label}</div>
              <div className="text-[11px] text-ink-400">{o.sub}</div>
            </button>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => submit(null)}>
            Skip
          </Button>
          <Button variant="primary" disabled={!choice} onClick={() => submit(choice)}>
            Lock in and submit
          </Button>
        </div>
      </div>
    </div>
  );
}
