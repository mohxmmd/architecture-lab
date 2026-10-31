import { Pause, Play, RotateCcw, StepForward } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { getLab, raftAchieved } from '../../labs';
import { clientRead, clientWrite, connected, crash, createRaft, currentLeader, heal, partition, restart, stepRaft, type InFlight, type RaftCluster, type RaftNode } from '../../labs/raft';
import { Button, Card, cx, Pill, SectionTitle, Toggle } from '../common';
import { EventLog, LabShell, useAnimationLoop, useLabChallenges } from './LabShell';

const lab = getLab('raft')!;
const W = 460;
const H = 380;
const R = 140;
const NODE_R = 32;
const SPEEDS = [0.05, 0.1, 0.25, 1];

const pos = (i: number, n: number) => {
  const a = (i / n) * Math.PI * 2 - Math.PI / 2;
  return { x: W / 2 + R * Math.cos(a), y: H / 2 + R * Math.sin(a) };
};
const termColor = (term: number) => `hsl(${(term * 67 + 190) % 360} 70% 62%)`;
const MSG_COLOR: Record<InFlight['msg']['kind'], string> = { RequestVote: '#fbbf24', Vote: '#fde68a', Append: '#38bdf8', AppendResp: '#66728c' };

export function RaftLab() {
  const ref = useRef<RaftCluster>(createRaft());
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(0.1);
  const [notice, setNotice] = useState<string | null>(null);
  const [readIndex, setReadIndex] = useState(false);
  const c = ref.current;
  const onFrame = useCallback((dt: number) => stepRaft(ref.current, dt * speed), [speed]);
  const rerender = useAnimationLoop(playing, onFrame);
  useLabChallenges(lab.id, raftAchieved(c));

  const act = (f: () => void) => {
    f();
    rerender();
  };
  const leader = currentLeader(c);
  const write = (id: number) =>
    act(() => {
      const r = clientWrite(c, id);
      setNotice(r.ok ? null : (r.reason ?? null));
    });
  const read = (id: number) =>
    act(() => {
      const r = clientRead(c, id, readIndex);
      setNotice(!r.ok ? (r.reason ?? null) : r.stale ? `S${id + 1} answered "${r.value}", which is stale.` : `S${id + 1} answered "${r.value}".`);
    });

  return (
    <LabShell
      lab={lab}
      side={
        <>
          <EventLog events={c.events} />
          <Card className="p-4 text-[12.5px]">
            <SectionTitle>Safety checks</SectionTitle>
            {c.violations.length === 0 ? (
              <p className="text-emerald-300">No violations: at most one leader per term, and committed entries never change.</p>
            ) : (
              <ul className="text-red-300">{c.violations.map((v) => <li key={v}>{v}</li>)}</ul>
            )}
          </Card>
        </>
      }
    >
      <Card className="mb-3 flex flex-wrap items-center gap-1.5 p-2 [&_button]:text-[13px]">
        <Button variant="primary" onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? 'Pause' : 'Play'}
        </Button>
        <Button onClick={() => act(() => stepRaft(c, 10))} disabled={playing} title="Advance 10 ms">
          <StepForward size={14} /> 10 ms
        </Button>
        <div className="flex items-center gap-1 text-[12px] text-ink-400">
          Speed
          {SPEEDS.map((s) => (
            <button key={s} onClick={() => setSpeed(s)} className={cx('rounded px-1.5 py-0.5 font-mono', speed === s ? 'bg-ink-600 text-ink-100' : 'hover:text-ink-200')}>
              {s}×
            </button>
          ))}
        </div>
        <span className="mx-1 h-5 w-px bg-ink-600" />
        <Button
          disabled={!leader}
          onClick={() => act(() => leader && partition(c, [leader.id, c.nodes.find((n) => n.id !== leader.id)!.id]))}
          title="Cut the leader and one follower off from the other three"
        >
          Isolate leader+1
        </Button>
        <Button onClick={() => act(() => partition(c, [c.nodes.find((n) => n.role !== 'leader')!.id]))} title="Cut one follower off from everyone">
          Isolate a follower
        </Button>
        <Button onClick={() => act(() => heal(c))} disabled={!c.groups}>
          Heal
        </Button>
        <label className="flex items-center gap-1 text-[12px] text-ink-400">
          Loss
          <select
            value={c.config.dropRate}
            onChange={(e) => act(() => (c.config = { ...c.config, dropRate: Number(e.target.value) }))}
            className="rounded border border-ink-600 bg-ink-900 px-1 py-0.5 text-ink-100"
          >
            {[0, 0.1, 0.3].map((d) => (
              <option key={d} value={d}>
                {d * 100}%
              </option>
            ))}
          </select>
        </label>
        <Button
          className="ml-auto"
          onClick={() => {
            ref.current = createRaft(5, Math.floor(c.t) + 7);
            setNotice(null);
            rerender();
          }}
        >
          <RotateCcw size={14} /> Reset
        </Button>
      </Card>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <Card className="p-2">
          <svg width={W} height={H} role="img" aria-label="Raft cluster">
            {c.nodes.map((a) =>
              c.nodes.map((b) => {
                if (b.id <= a.id) return null;
                const p = pos(a.id, c.nodes.length);
                const q = pos(b.id, c.nodes.length);
                const ok = connected(c, a.id, b.id);
                return <line key={`${a.id}-${b.id}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={ok ? '#1c2536' : '#7f1d1d'} strokeDasharray={ok ? undefined : '4 4'} />;
              }),
            )}
            {c.msgs.map((m) => {
              const p = pos(m.from, c.nodes.length);
              const q = pos(m.to, c.nodes.length);
              const f = Math.min(1, Math.max(0, (c.t - m.sentAt) / (m.deliverAt - m.sentAt)));
              const big = m.msg.kind === 'Append' && m.msg.entries.length > 0;
              return <circle key={m.id} cx={p.x + (q.x - p.x) * f} cy={p.y + (q.y - p.y) * f} r={big ? 5 : 3.5} fill={big ? '#34d399' : MSG_COLOR[m.msg.kind]} />;
            })}
            {c.nodes.map((n) => (
              <NodeGlyph key={n.id} n={n} c={c} />
            ))}
            <text x={8} y={H - 8} fill="#66728c" fontSize={11} fontFamily="JetBrains Mono, monospace">
              t = {(c.t / 1000).toFixed(3)}s
            </text>
          </svg>
          <div className="flex flex-wrap gap-3 px-2 pb-1 text-[11px] text-ink-400">
            <Legend color="#fbbf24" text="vote request / vote" />
            <Legend color="#38bdf8" text="heartbeat" />
            <Legend color="#34d399" text="append entries" />
            <Legend color="#66728c" text="ack" />
          </div>
        </Card>

        <Card className="p-3">
          <SectionTitle>Servers</SectionTitle>
          <table className="w-full text-[12.5px]">
            <thead className="text-left text-[10.5px] uppercase tracking-wider text-ink-400">
              <tr>
                <th className="pb-1">Node</th>
                <th>Role</th>
                <th>Term</th>
                <th>Voted</th>
                <th>Commit</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {c.nodes.map((n) => (
                <tr key={n.id} className="border-t border-ink-700">
                  <td className="py-1.5 font-mono">S{n.id + 1}</td>
                  <td>
                    {!n.up ? <Pill tone="bad">down</Pill> : n.role === 'leader' ? <Pill tone="ok">leader</Pill> : n.role === 'candidate' ? <Pill tone="warn">candidate</Pill> : <span className="text-ink-300">follower</span>}
                  </td>
                  <td className="font-mono">{n.term}</td>
                  <td className="font-mono text-ink-400">{n.votedFor === null ? '–' : `S${n.votedFor + 1}`}</td>
                  <td className="font-mono">{n.commitIndex}</td>
                  <td className="space-x-1 text-right">
                    <Button className="px-2 py-0.5 text-[12px]" variant={n.up ? 'danger' : 'subtle'} onClick={() => act(() => (n.up ? crash(c, n.id) : restart(c, n.id)))}>
                      {n.up ? 'Crash' : 'Restart'}
                    </Button>
                    <Button className="px-2 py-0.5 text-[12px]" disabled={!n.up} onClick={() => write(n.id)} title="Send a client write to this server">
                      Write
                    </Button>
                    <Button className="px-2 py-0.5 text-[12px]" disabled={!n.up} onClick={() => read(n.id)} title="Read the current value from this server">
                      Read
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {notice && <p className="mt-2 text-[12px] text-amber-300">{notice}</p>}
          <p className="mt-2 text-[11.5px] text-ink-400">
            Only the leader accepts writes. After a partition, the old leader still thinks it is leader: try writing to it, and reading from it.
          </p>
          <div className="mt-2 border-t border-ink-700 pt-1">
            <Toggle checked={readIndex} onChange={setReadIndex} label="Read-index (linearizable reads)" help="Before answering, the leader confirms with a majority that it is still leader." />
          </div>
        </Card>
      </div>

      <Card className="mt-3 p-3">
        <SectionTitle right={<span className="text-[11px] text-ink-400">filled = committed on that server · outline = not committed yet · color = term</span>}>Replicated logs</SectionTitle>
        <LogGrid c={c} />
      </Card>
    </LabShell>
  );
}

function NodeGlyph({ n, c }: { n: RaftNode; c: RaftCluster }) {
  const { x, y } = pos(n.id, c.nodes.length);
  const fill = !n.up ? '#2a1215' : n.role === 'leader' ? '#065f46' : n.role === 'candidate' ? '#78350f' : '#141b28';
  const stroke = !n.up ? '#7f1d1d' : n.role === 'leader' ? '#34d399' : n.role === 'candidate' ? '#fbbf24' : '#3a4660';
  // Remaining election timeout as an arc around followers and candidates.
  const remaining = n.up && n.role !== 'leader' ? Math.max(0, n.electionDeadline - c.t) / c.config.electionMaxMs : 0;
  const circ = 2 * Math.PI * (NODE_R + 6);
  const isolated = c.groups && c.groups[n.id] === 1;
  return (
    <g>
      {isolated && <circle cx={x} cy={y} r={NODE_R + 13} fill="none" stroke="#a78bfa" strokeDasharray="3 3" />}
      {remaining > 0 && (
        <circle
          cx={x}
          cy={y}
          r={NODE_R + 6}
          fill="none"
          stroke={termColor(n.term)}
          strokeOpacity={0.6}
          strokeWidth={3}
          strokeDasharray={`${circ * remaining} ${circ}`}
          transform={`rotate(-90 ${x} ${y})`}
        />
      )}
      <circle cx={x} cy={y} r={NODE_R} fill={fill} stroke={stroke} strokeWidth={2} strokeDasharray={n.up ? undefined : '4 3'} />
      <text x={x} y={y - 4} textAnchor="middle" fill="#e6eaf2" fontSize={14} fontWeight={600}>
        S{n.id + 1}
      </text>
      <text x={x} y={y + 12} textAnchor="middle" fill={n.up ? termColor(n.term) : '#66728c'} fontSize={11} fontFamily="JetBrains Mono, monospace">
        {n.up ? `term ${n.term}` : 'down'}
      </text>
      {n.role === 'leader' && n.up && (
        <text x={x} y={y - NODE_R - 12} textAnchor="middle" fill="#34d399" fontSize={10} fontWeight={700} letterSpacing={1}>
          LEADER
        </text>
      )}
    </g>
  );
}

function LogGrid({ c }: { c: RaftCluster }) {
  const maxLen = Math.max(1, ...c.nodes.map((n) => n.log.length));
  const from = Math.max(0, maxLen - 18);
  const cols = Array.from({ length: maxLen - from }, (_, i) => from + i);
  return (
    <div className="overflow-x-auto">
      <table className="text-[11px]">
        <thead>
          <tr className="text-ink-500">
            <td className="pr-2" />
            {cols.map((i) => (
              <td key={i} className="w-12 text-center font-mono">
                {i + 1}
              </td>
            ))}
          </tr>
        </thead>
        <tbody>
          {c.nodes.map((n) => (
            <tr key={n.id}>
              <td className={cx('pr-2 font-mono', n.up ? 'text-ink-300' : 'text-red-300/70')}>S{n.id + 1}</td>
              {cols.map((i) => {
                const e = n.log[i];
                if (!e) return <td key={i} className="p-0.5"><div className="h-7 rounded border border-dashed border-ink-700" /></td>;
                const committed = i < n.commitIndex;
                const col = termColor(e.term);
                return (
                  <td key={i} className="p-0.5">
                    <div
                      title={`term ${e.term}: ${e.cmd}${committed ? ' (committed)' : ''}`}
                      className="flex h-7 w-12 flex-col items-center justify-center rounded border font-mono leading-none"
                      style={{ borderColor: col, background: committed ? `${col.replace(')', ' / 0.25)')}` : 'transparent', color: col }}
                    >
                      <span className="text-[9px] opacity-70">t{e.term}</span>
                      <span className="max-w-11 truncate text-[10px]">{e.cmd}</span>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Legend = ({ color, text }: { color: string; text: string }) => (
  <span className="flex items-center gap-1">
    <span className="h-2 w-2 rounded-full" style={{ background: color }} />
    {text}
  </span>
);
