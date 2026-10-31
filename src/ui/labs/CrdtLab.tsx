import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { crdtAchieved, getLab } from '../../labs';
import { addItem, counterValue, createCrdt, increment, naiveSetValue, removeItem, REPLICAS, setValue, sync, syncAll, type CrdtKind, type CrdtState, type ReplicaId } from '../../labs/crdt';
import { Button, Card, cx, Pill, SectionTitle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';

const lab = getLab('crdt')!;
const ITEMS = ['milk', 'eggs', 'bread'];

export function CrdtLab() {
  const [s, setS] = useState<CrdtState>(createCrdt);
  const [, force] = useState(0);
  const [kind, setKind] = useState<CrdtKind>('counter');
  const [item, setItem] = useState(ITEMS[0]);
  useLabChallenges(lab.id, crdtAchieved(s));
  const act = (f: () => void) => {
    f();
    force((x) => x + 1);
  };
  const naiveVals = REPLICAS.map((r) => s.counter[r].naive.value);
  const crdtVals = REPLICAS.map((r) => counterValue(s.counter[r]));
  const converged = (xs: unknown[]) => xs.every((x) => JSON.stringify(x) === JSON.stringify(xs[0]));

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 flex flex-wrap items-center gap-2 p-2">
        {(['counter', 'set'] as const).map((k) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={cx('rounded-md border px-2.5 py-1 text-[12.5px]', kind === k ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-ink-600 text-ink-300 hover:bg-ink-700')}
          >
            {k === 'counter' ? 'Counter (likes)' : 'Set (shopping cart)'}
          </button>
        ))}
        <span className="mx-1 h-5 w-px bg-ink-600" />
        {(
          [
            ['A', 'B'],
            ['B', 'C'],
            ['A', 'C'],
          ] as [ReplicaId, ReplicaId][]
        ).map(([a, b]) => (
          <Button key={a + b} className="py-1 text-[12.5px]" onClick={() => act(() => sync(s, a, b))}>
            Sync {a} ↔ {b}
          </Button>
        ))}
        <Button className="py-1 text-[12.5px]" variant="primary" onClick={() => act(() => syncAll(s))}>
          Sync all
        </Button>
        <Button className="ml-auto py-1 text-[12.5px]" onClick={() => setS(createCrdt())}>
          <RotateCcw size={13} /> Reset
        </Button>
      </Card>
      <p className="mb-3 text-[12px] text-ink-400">
        Replicas only exchange state when you sync them, like nodes in different regions or a phone that was offline. Replica B's clock runs 500 ms behind, which decides "last writer wins" ties.
      </p>

      <div className="mb-3 grid grid-cols-3 gap-3">
        {REPLICAS.map((r) => {
          const c = s.counter[r];
          const x = s.set[r];
          return (
            <Card key={r} className="p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[15px] font-semibold">Replica {r}</span>
                <span className="font-mono text-[11px] text-ink-400">clock {s.skew[r] ? `${s.skew[r]} ms` : 'ok'}</span>
              </div>
              {kind === 'counter' ? (
                <>
                  <div className="mb-2 flex gap-1.5">
                    <Button className="flex-1 py-1" onClick={() => act(() => increment(s, r, 1))}>
                      +1
                    </Button>
                    <Button className="flex-1 py-1" onClick={() => act(() => increment(s, r, -1))}>
                      −1
                    </Button>
                  </div>
                  <Row k="Naive (LWW number)" v={String(c.naive.value)} />
                  <Row k="PN-counter value" v={String(counterValue(c))} />
                  <div className="mt-1 font-mono text-[11px] text-ink-400">
                    P {REPLICAS.map((q) => `${q}:${c.p[q]}`).join(' ')} · N {REPLICAS.map((q) => `${q}:${c.n[q]}`).join(' ')}
                  </div>
                </>
              ) : (
                <>
                  <div className="mb-2 flex gap-1">
                    <select value={item} onChange={(e) => setItem(e.target.value)} className="rounded border border-ink-600 bg-ink-900 px-1 text-[12.5px] text-ink-100">
                      {ITEMS.map((i) => (
                        <option key={i}>{i}</option>
                      ))}
                    </select>
                    <Button className="flex-1 py-1 text-[12.5px]" onClick={() => act(() => addItem(s, r, item))}>
                      Add
                    </Button>
                    <Button className="flex-1 py-1 text-[12.5px]" onClick={() => act(() => removeItem(s, r, item))}>
                      Remove
                    </Button>
                  </div>
                  <Row k="Naive LWW set" v={`{${naiveSetValue(x).join(', ')}}`} />
                  <Row k="OR-Set" v={`{${setValue(x).join(', ')}}`} />
                  <div className="mt-1 font-mono text-[11px] text-ink-400">
                    tags {Object.entries(x.adds).map(([k, tags]) => `${k}[${tags.map((t) => (x.removed.includes(t) ? `~${t}` : t)).join(' ')}]`).join(' ') || '–'}
                  </div>
                </>
              )}
            </Card>
          );
        })}
      </div>

      <Card className="grid grid-cols-[minmax(0,1fr)_260px] gap-4 p-3">
        {kind === 'counter' ? (
          <div className="space-y-1.5 text-[13px]">
            <SectionTitle>Do the replicas agree, and are they right?</SectionTitle>
            <div>
              Real total of all increments and decrements: <b className="font-mono">{s.trueCount}</b>
            </div>
            <div>
              Naive: {converged(naiveVals) ? <Pill tone={naiveVals[0] === s.trueCount ? 'ok' : 'bad'}>agree on {naiveVals[0]}{naiveVals[0] === s.trueCount ? '' : ' (wrong)'}</Pill> : <Pill tone="warn">diverged</Pill>}
            </div>
            <div>
              PN-counter: {converged(crdtVals) ? <Pill tone={crdtVals[0] === s.trueCount ? 'ok' : 'bad'}>agree on {crdtVals[0]}</Pill> : <Pill tone="warn">diverged (sync to converge)</Pill>}
            </div>
            <p className="text-[11.5px] text-ink-400">The naive replica overwrites its number with whichever write has the later timestamp, so concurrent increments vanish. The PN-counter keeps one count per replica and merges with max: increments are never double-counted or lost.</p>
          </div>
        ) : (
          <div className="space-y-1.5 text-[13px]">
            <SectionTitle>Concurrent add and remove</SectionTitle>
            <p className="text-[12.5px] text-ink-300">
              Try: add "milk" on A, Sync all, then remove it on A and add it again on B before syncing. With replicas that never coordinated, which should win?
            </p>
            <div>
              Naive: {converged(REPLICAS.map((r) => naiveSetValue(s.set[r]))) ? <span className="font-mono">{`{${naiveSetValue(s.set.A).join(', ')}}`}</span> : <Pill tone="warn">diverged</Pill>}
              <span className="ml-2 text-[11.5px] text-ink-400">latest timestamp wins (B's clock is behind)</span>
            </div>
            <div>
              OR-Set: {converged(REPLICAS.map((r) => setValue(s.set[r]))) ? <span className="font-mono">{`{${setValue(s.set.A).join(', ')}}`}</span> : <Pill tone="warn">diverged</Pill>}
              <span className="ml-2 text-[11.5px] text-ink-400">a remove only deletes the adds it saw: add wins</span>
            </div>
          </div>
        )}
        <div>
          <SectionTitle>Operations</SectionTitle>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-[11.5px] text-ink-300">
            {[...s.log].reverse().map((l, i) => (
              <li key={i}>{l.text}</li>
            ))}
          </ul>
        </div>
      </Card>
    </LabShell>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex items-center justify-between border-t border-ink-700 py-1 text-[12.5px]">
    <span className="text-ink-400">{k}</span>
    <span className="font-mono text-ink-100">{v}</span>
  </div>
);
