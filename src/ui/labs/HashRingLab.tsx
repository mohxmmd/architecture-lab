import { Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { getLab } from '../../labs';
import { assignModulo, assignRing, buildRing, hash32, keyName, loadStats, movedFraction, RING_SIZE, SERVER_NAMES, type Assignment } from '../../labs/hashring';
import { Button, Card, cx, fmtPct, SectionTitle } from '../common';
import { LabShell, useLabChallenges } from './LabShell';

const lab = getLab('hashring')!;
const KEYS = 3000;
const SHOWN_KEYS = 360;
const VNODES = [1, 3, 10, 50, 150];
const COLORS = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c', '#2dd4bf', '#f87171', '#a3e635', '#e879f9'];
const SIZE = 400;
const C = SIZE / 2;
const RING_R = 150;

interface Change {
  kind: 'add' | 'remove';
  server: string;
  ringMoved: number;
  modMoved: number;
  movedKeys: Set<string>;
  before: number;
}

const colorOf = (s: string) => COLORS[SERVER_NAMES.indexOf(s) % COLORS.length];
const angle = (h: number) => (h / RING_SIZE) * Math.PI * 2 - Math.PI / 2;
const at = (h: number, r: number) => ({ x: C + r * Math.cos(angle(h)), y: C + r * Math.sin(angle(h)) });

export function HashRingLab() {
  const [servers, setServers] = useState(SERVER_NAMES.slice(0, 3));
  const [vnodes, setVnodes] = useState(3);
  const [change, setChange] = useState<Change | null>(null);
  const [facts, setFacts] = useState({ added: false, removed: false });

  const ring = useMemo(() => buildRing(servers, vnodes), [servers, vnodes]);
  const assignment = useMemo(() => assignRing(servers, vnodes, KEYS), [servers, vnodes]);
  const stats = useMemo(() => loadStats(servers, assignment), [servers, assignment]);

  const balanced = servers.length >= 4 && stats.maxOverAvg < 1.25;
  useLabChallenges(lab.id, [...(facts.added ? ['add'] : []), ...(facts.removed ? ['remove'] : []), ...(balanced ? ['balance'] : [])]);

  const apply = (kind: Change['kind'], server: string, next: string[]) => {
    const after: Assignment = assignRing(next, vnodes, KEYS);
    const movedKeys = new Set<string>();
    for (const [k, s] of assignment) if (after.get(k) !== s) movedKeys.add(k);
    setChange({
      kind,
      server,
      before: servers.length,
      ringMoved: movedFraction(assignment, after),
      modMoved: movedFraction(assignModulo(servers, KEYS), assignModulo(next, KEYS)),
      movedKeys,
    });
    setServers(next);
    if (servers.length > 0) setFacts((f) => ({ ...f, [kind === 'add' ? 'added' : 'removed']: true }));
  };
  const nextFree = SERVER_NAMES.find((s) => !servers.includes(s));

  return (
    <LabShell lab={lab}>
      <Card className="mb-3 flex flex-wrap items-center gap-2 p-2">
        {servers.map((s) => (
          <span key={s} className="flex items-center gap-1.5 rounded-full border border-ink-600 py-0.5 pl-2.5 pr-1 text-[12.5px]">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: colorOf(s) }} />
            {s}
            <button
              onClick={() => apply('remove', s, servers.filter((x) => x !== s))}
              disabled={servers.length <= 1}
              className="rounded-full p-0.5 text-ink-400 hover:bg-ink-700 hover:text-red-300 disabled:opacity-30"
              title={`Remove ${s}`}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <Button onClick={() => nextFree && apply('add', nextFree, [...servers, nextFree])} disabled={!nextFree}>
          <Plus size={14} /> Add server
        </Button>
        <div className="ml-auto flex items-center gap-1 text-[12px] text-ink-400">
          Virtual nodes per server
          {VNODES.map((v) => (
            <button key={v} onClick={() => setVnodes(v)} className={cx('rounded px-1.5 py-0.5 font-mono', vnodes === v ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
              {v}
            </button>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <Card className="p-2">
          <svg width={SIZE} height={SIZE} role="img" aria-label="Hash ring">
            <circle cx={C} cy={C} r={RING_R} fill="none" stroke="#1c2536" strokeWidth={12} />
            {ring.map((p, i) => {
              const prev = i === 0 ? ring[ring.length - 1].pos - RING_SIZE : ring[i - 1].pos;
              const a = at(prev, RING_R);
              const b = at(p.pos, RING_R);
              const large = p.pos - prev > RING_SIZE / 2 ? 1 : 0;
              if (ring.length === 1) return <circle key={i} cx={C} cy={C} r={RING_R} fill="none" stroke={colorOf(p.server)} strokeWidth={12} opacity={0.75} />;
              return <path key={i} d={`M ${a.x} ${a.y} A ${RING_R} ${RING_R} 0 ${large} 1 ${b.x} ${b.y}`} fill="none" stroke={colorOf(p.server)} strokeWidth={12} opacity={0.75} />;
            })}
            {vnodes <= 10 &&
              ring.map((p, i) => {
                const a = at(p.pos, RING_R - 9);
                const b = at(p.pos, RING_R + 9);
                return <line key={`t${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#e6eaf2" strokeWidth={1.5} />;
              })}
            {Array.from({ length: SHOWN_KEYS }, (_, i) => {
              const k = keyName(i);
              const moved = change?.movedKeys.has(k);
              const p = at(hash32(k), RING_R - 22 - (i % 4) * 7);
              return <circle key={k} cx={p.x} cy={p.y} r={moved ? 3.2 : 2} fill={colorOf(assignment.get(k) ?? '')} stroke={moved ? '#fff' : 'none'} strokeWidth={1} />;
            })}
            <text x={C} y={C - 6} textAnchor="middle" fill="#c7cedc" fontSize={13}>
              {servers.length} servers × {vnodes} vnode{vnodes === 1 ? '' : 's'}
            </text>
            <text x={C} y={C + 12} textAnchor="middle" fill="#66728c" fontSize={11}>
              {KEYS.toLocaleString()} keys ({SHOWN_KEYS} drawn)
            </text>
          </svg>
        </Card>

        <div className="space-y-3">
          <Card className="p-3">
            <SectionTitle right={<span className={cx('font-mono text-[12px]', stats.maxOverAvg < 1.25 ? 'text-emerald-300' : 'text-amber-300')}>busiest = {stats.maxOverAvg.toFixed(2)}× avg</span>}>
              Keys per server
            </SectionTitle>
            <div className="space-y-1.5">
              {servers.map((s) => {
                const n = stats.perServer[s] ?? 0;
                const max = Math.max(...Object.values(stats.perServer));
                return (
                  <div key={s} className="flex items-center gap-2 text-[12px]">
                    <span className="w-16 text-ink-300">{s}</span>
                    <div className="h-3 flex-1 rounded bg-ink-800">
                      <div className="h-3 rounded" style={{ width: `${(n / max) * 100}%`, background: colorOf(s) }} />
                    </div>
                    <span className="w-24 text-right font-mono text-ink-300">
                      {n} ({fmtPct(n / KEYS, 0)})
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-[11.5px] text-ink-400">Ideal share: {fmtPct(1 / servers.length, 1)} each. Few virtual nodes leave some arcs much longer than others.</p>
          </Card>

          <Card className="p-3">
            <SectionTitle>Last change</SectionTitle>
            {!change ? (
              <p className="text-[12.5px] text-ink-400">Add or remove a server to see how many keys have to move.</p>
            ) : (
              <div className="space-y-2 text-[13px]">
                <p className="text-ink-200">
                  {change.kind === 'add' ? 'Added' : 'Removed'} <b>{change.server}</b> ({change.before} → {change.kind === 'add' ? change.before + 1 : change.before - 1} servers).
                </p>
                <MovedBar label="Consistent hashing" value={change.ringMoved} color="#34d399" />
                <MovedBar label="hash(key) mod N" value={change.modMoved} color="#f87171" />
                <p className="text-[12px] leading-snug text-ink-400">
                  Minimum possible: about {fmtPct(1 / Math.max(change.before, change.kind === 'add' ? change.before + 1 : change.before), 0)}. On a cache tier, every moved key is a miss that
                  falls through to the database. Moved keys are outlined in white on the ring.
                </p>
              </div>
            )}
          </Card>
        </div>
      </div>
    </LabShell>
  );
}

function MovedBar({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className="w-36 text-ink-300">{label}</span>
      <div className="h-3 flex-1 rounded bg-ink-800">
        <div className="h-3 rounded" style={{ width: `${value * 100}%`, background: color }} />
      </div>
      <span className="w-20 text-right font-mono text-ink-200">{fmtPct(value, 1)} moved</span>
    </div>
  );
}
