import { Loader2, ShieldCheck, Star, Trophy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Design } from '../../engine/types';
import { api, type Leaderboard as Board, type Verified } from '../../net/api';
import { useAccount } from '../../state/accountStore';
import { Card, cx, fmtUsd, SectionTitle } from '../common';

/**
 * The review page's leaderboard. Signed in, the reviewed design is sent to the server, which re-runs
 * the simulation itself before it can rank; the board then shows the cheapest or best passing designs.
 */
export function LeaderboardCard({ scenarioId, design, reviewKey }: { scenarioId: string; design: Design; reviewKey: unknown }) {
  const server = useAccount((s) => s.server);
  const user = useAccount((s) => s.user);
  const [by, setBy] = useState<'cost' | 'score'>('cost');
  const [board, setBoard] = useState<Board | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [verified, setVerified] = useState<Verified | null>(null);
  const [submit, setSubmit] = useState<'idle' | 'sending' | 'error'>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const sentFor = useRef<unknown>(null);

  // One submission per review, once signed in.
  useEffect(() => {
    if (server !== 'online' || !user || sentFor.current === reviewKey) return;
    sentFor.current = reviewKey;
    setSubmit('sending');
    api.submit(scenarioId, design).then(
      (r) => (setVerified(r), setSubmit('idle'), setVersion((v) => v + 1)),
      (err: unknown) => (setSubmit('error'), setSubmitError(err instanceof Error ? err.message : String(err))),
    );
  }, [server, user, reviewKey, scenarioId, design]);

  useEffect(() => {
    if (server !== 'online') return;
    let live = true;
    api.leaderboard(scenarioId, by).then(
      (b) => live && (setBoard(b), setBoardError(null)),
      (err: unknown) => live && setBoardError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [server, scenarioId, by, version, user]);

  if (server !== 'online') return null;
  const rows = board ? [...board.entries, ...(board.you && !board.entries.some((e) => e.isYou) ? [board.you] : [])] : [];
  return (
    <Card className="p-4">
      <SectionTitle
        right={
          <div className="flex rounded-md bg-ink-800 p-0.5 text-[11.5px]" role="tablist" aria-label="Rank by">
            {(['cost', 'score'] as const).map((b) => (
              <button key={b} role="tab" aria-selected={by === b} onClick={() => setBy(b)} className={cx('rounded px-2 py-0.5', by === b ? 'bg-ink-600 text-ink-100' : 'text-ink-400 hover:text-ink-200')}>
                {b === 'cost' ? 'Cheapest' : 'Best score'}
              </button>
            ))}
          </div>
        }
      >
        <span className="flex items-center gap-1.5">
          <Trophy size={13} className="text-amber-300" /> Leaderboard
        </span>
      </SectionTitle>

      <div className="mb-3 text-[12.5px]">
        {!user ? (
          <span className="text-ink-400">Sign in (top right) to put your passing designs on this board. Only designs the server re-runs and passes are ranked.</span>
        ) : submit === 'sending' ? (
          <span className="flex items-center gap-1.5 text-ink-300">
            <Loader2 size={13} className="animate-spin" /> The server is re-running your design to verify it…
          </span>
        ) : submit === 'error' ? (
          <span className="text-amber-300">Could not submit: {submitError}</span>
        ) : verified ? (
          <span className={cx('flex items-center gap-1.5', verified.passed ? 'text-emerald-300' : 'text-ink-300')}>
            <ShieldCheck size={14} />
            Verified by the server: {verified.passed ? 'passes' : 'does not pass'}, score {verified.score}, {fmtUsd(verified.cost)}/month.
            {!verified.passed && ' Only passing designs are ranked.'}
          </span>
        ) : null}
      </div>

      {boardError ? (
        <p className="text-[12.5px] text-amber-300">{boardError}</p>
      ) : !board ? (
        <p className="flex items-center gap-1.5 text-[12.5px] text-ink-400">
          <Loader2 size={13} className="animate-spin" /> Loading…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-[12.5px] text-ink-400">No passing designs yet. Be the first.</p>
      ) : (
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="border-b border-ink-700 text-left text-[11px] uppercase tracking-wider text-ink-400">
              <th className="py-1 font-medium">#</th>
              <th className="py-1 font-medium">Player</th>
              <th className="py-1 text-right font-medium">Score</th>
              <th className="py-1 text-right font-medium">Cost / month</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={`${e.rank}-${e.displayName}`} className={cx('border-b border-ink-800 last:border-0', e.isYou && 'bg-sky-500/10')}>
                <td className="py-1.5 pr-2 font-mono text-ink-400">{e.rank}</td>
                <td className="py-1.5 pr-2 text-ink-100">
                  {e.displayName}
                  {e.isYou && <span className="ml-1.5 text-[11px] text-sky-300">you</span>}
                  <span className="ml-1.5 inline-flex gap-px align-middle" aria-label={`${e.stars} stars`}>
                    {[0, 1, 2].map((i) => (
                      <Star key={i} size={10} className={i < e.stars ? 'fill-amber-300 text-amber-300' : 'text-ink-600'} />
                    ))}
                  </span>
                </td>
                <td className="py-1.5 text-right font-mono text-ink-200">{e.score}</td>
                <td className="py-1.5 text-right font-mono text-ink-200">{fmtUsd(e.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {board && board.total > 0 && (
        <p className="mt-2 text-[11px] text-ink-500">
          {board.total} player{board.total === 1 ? '' : 's'} passed this scenario. {by === 'cost' ? 'Ties go to the higher score.' : 'Ties go to the cheaper design.'}
        </p>
      )}
    </Card>
  );
}

