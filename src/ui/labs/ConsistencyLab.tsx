import { useMemo, useState } from 'react';
import { consistencyAchieved, getLab } from '../../labs';
import { compareLevels, LAG_FACTOR, LEVELS, PRIMARY_READ_MS, REPLICA_READ_MS, run, story, type Level, type OpResult } from '../../labs/consistency';
import { Card, cx, fmtMs, fmtPct, Pill, SectionTitle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';

const lab = getLab('consistency')!;
const STORY = story();

const ANOMALY_TEXT: Record<string, (r: OpResult) => string> = {
  'read-your-writes': (r) => `${r.op.session} wrote this ${r.op.key} but a lagging replica returned an older version.`,
  monotonic: (r) => `${r.op.session} already saw a newer version; this read went back in time.`,
  causal: (r) => `${r.op.session} saw something that depends on this ${r.op.key}, but the replica does not have it yet.`,
  stale: () => 'Older than the primary, but this session never saw anything newer. Allowed by every level except Strong.',
};

export function ConsistencyLab() {
  const [level, setLevel] = useState<Level>('eventual');
  const [lag, setLag] = useState(500);
  const results = useMemo(() => run(STORY, level, lag), [level, lag]);
  const compare = useMemo(() => compareLevels(lag), [lag]);
  useLabChallenges(lab.id, consistencyAchieved(level, results));

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {LEVELS.map((l) => (
            <button
              key={l.id}
              onClick={() => setLevel(l.id)}
              className={cx('rounded-md border px-2.5 py-1 text-[12.5px]', level === l.id ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
            >
              {l.label}
            </button>
          ))}
          <label className="ml-auto flex items-center gap-2 text-[12px] text-ink-400">
            Base replication lag <span className="w-12 font-mono text-ink-200">{fmtMs(lag)}</span>
            <input type="range" min={0} max={2000} step={50} value={lag} onChange={(e) => setLag(Number(e.target.value))} className="w-36 accent-sky-400" />
          </label>
        </div>
        <p className="text-[13px] text-ink-200">{LEVELS.find((l) => l.id === level)?.rule}</p>
        <p className="mt-1 text-[11.5px] text-ink-400">
          Posts shard replicas lag {LAG_FACTOR.posts.map((f) => fmtMs(f * lag)).join(' / ')}. Replies shard replicas lag {LAG_FACTOR.replies.map((f) => fmtMs(f * lag)).join(' / ')}. Replica reads take{' '}
          {REPLICA_READ_MS} ms; the primary is in another region, {PRIMARY_READ_MS} ms away.
        </p>
      </Card>

      <Card className="mb-3 p-3">
        <SectionTitle>The story</SectionTitle>
        <table className="w-full text-[12.5px]">
          <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
            <tr>
              <th className="pb-1 pr-2">Time</th>
              <th className="pr-2">What happens</th>
              <th className="pr-3">Served by</th>
              <th className="pr-2">Sees</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r, i) => (
              <tr key={i} className={cx('border-t border-ink-700 align-top', r.anomaly && r.anomaly !== 'stale' && 'bg-red-500/5')}>
                <td className="py-1.5 pr-2 font-mono text-ink-400">{r.op.t}ms</td>
                <td className="pr-2">
                  <span className="text-ink-100">{r.op.note}</span>
                  {r.op.kind === 'write' && <span className="block text-[11.5px] text-ink-400">writes {r.op.key} = "{r.op.value}"</span>}
                </td>
                <td className="pr-2 text-ink-300">
                  {r.op.kind === 'write' ? 'primary' : r.source}
                  {r.redirected && <span className="block text-[11px] text-sky-300">replica {(r.op.replica ?? 0) + 1} was behind → primary</span>}
                </td>
                <td className="pr-2 font-mono text-[12px]">{r.op.kind === 'write' ? `v${r.version}` : r.value ? `v${r.version} "${r.value}"` : <span className="text-red-300">not found</span>}</td>
                <td className="max-w-64">
                  {r.op.kind === 'write' ? (
                    <span className="text-ink-500">–</span>
                  ) : r.anomaly && r.anomaly !== 'stale' ? (
                    <>
                      <Pill tone="bad">{r.anomaly} violation</Pill>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-300">{ANOMALY_TEXT[r.anomaly](r)}</span>
                    </>
                  ) : r.anomaly === 'stale' ? (
                    <span title={ANOMALY_TEXT.stale(r)}>
                      <Pill tone="warn">stale, allowed</Pill>
                    </span>
                  ) : (
                    <Pill tone="ok">ok</Pill>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="p-3">
        <SectionTitle>Every level on 300 randomized stories</SectionTitle>
        <p className="mb-2 text-[12px] text-ink-400">Same story with random timing and random replica choice for each read. Violations are counted per read.</p>
        <table className="w-full text-[12.5px]">
          <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
            <tr>
              <th className="pb-1">Level</th>
              <th>Read-your-writes</th>
              <th>Monotonic</th>
              <th>Causal</th>
              <th>Stale (allowed)</th>
              <th>Reads on primary</th>
              <th>Avg read latency</th>
            </tr>
          </thead>
          <tbody>
            {compare.map((c) => {
              const pct = (n: number) => (n === 0 ? <span className="text-emerald-300">0</span> : <span className="text-red-300">{fmtPct(n / c.reads, 1)}</span>);
              return (
                <tr key={c.level} className={cx('border-t border-ink-700', c.level === level && 'bg-sky-500/5')}>
                  <td className="py-1.5">{LEVELS.find((l) => l.id === c.level)?.label}</td>
                  <td className="font-mono">{pct(c.anomalies['read-your-writes'])}</td>
                  <td className="font-mono">{pct(c.anomalies.monotonic)}</td>
                  <td className="font-mono">{pct(c.anomalies.causal)}</td>
                  <td className="font-mono text-amber-200/80">{fmtPct(c.anomalies.stale / c.reads, 1)}</td>
                  <td className="font-mono">{fmtPct(c.primaryShare, 0)}</td>
                  <td className="font-mono">{fmtMs(c.avgReadMs)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </LabShell>
  );
}
