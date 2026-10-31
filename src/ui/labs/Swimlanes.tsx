type Tone = 'info' | 'good' | 'warn' | 'bad' | 'muted';

export interface LaneSpan {
  lane: string;
  from: number;
  to: number;
  label: string;
  tone: Tone;
}
export interface LaneMark {
  lane: string;
  t: number;
  label: string;
  tone: Tone;
}
export interface LaneArrow {
  from: string;
  to: string;
  t0: number;
  t1: number;
  label: string;
  tone: Tone;
}

const COLOR: Record<Tone, string> = { info: '#38bdf8', good: '#34d399', warn: '#fbbf24', bad: '#f87171', muted: '#66728c' };
const W = 980;
const LEFT = 110;
const LANE_H = 70;
const TOP = 16;
/** Gaps longer than this are drawn compressed, so 10 ms hops and 3 s outages fit on one axis. */
const CAP_MS = 60;

function makeScale(times: number[], endMs: number) {
  const pts = Array.from(new Set([0, ...times, endMs].map((t) => Math.round(t)))).sort((a, b) => a - b);
  const display = (len: number) => (len <= CAP_MS ? len : CAP_MS + Math.log10(len / CAP_MS) * CAP_MS * 0.5);
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + display(pts[i] - pts[i - 1]));
  const total = acc[acc.length - 1] || 1;
  const x = (t: number) => {
    let i = 1;
    while (i < pts.length - 1 && pts[i] < t) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const f = b === a ? 0 : (Math.min(b, Math.max(a, t)) - a) / (b - a);
    return LEFT + ((acc[i - 1] + f * (acc[i] - acc[i - 1])) / total) * (W - LEFT - 20);
  };
  const breaks = pts.slice(1).flatMap((b, i) => (b - pts[i] > CAP_MS ? [{ from: pts[i], to: b }] : []));
  return { x, pts, breaks };
}

export function Swimlanes({ lanes, spans, marks, arrows, endMs }: { lanes: string[]; spans: LaneSpan[]; marks: LaneMark[]; arrows: LaneArrow[]; endMs: number }) {
  const times = [...spans.flatMap((s) => [s.from, s.to]), ...marks.map((m) => m.t), ...arrows.flatMap((a) => [a.t0, a.t1])];
  const { x, pts, breaks } = makeScale(times, endMs);
  const y = (lane: string) => TOP + lanes.indexOf(lane) * LANE_H + LANE_H / 2;
  const H = TOP + lanes.length * LANE_H + 26;
  // Axis labels at event times, skipping ones that would collide.
  let lastX = -Infinity;
  const ticks = pts.filter((t) => {
    const px = x(t);
    if (px - lastX < 46) return false;
    lastX = px;
    return true;
  });
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Timeline by participant">
      <defs>
        {(Object.keys(COLOR) as Tone[]).map((t) => (
          <marker key={t} id={`arrow-${t}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill={COLOR[t]} />
          </marker>
        ))}
      </defs>
      {lanes.map((l) => (
        <g key={l}>
          <text x={0} y={y(l) + 4} fill="#c7cedc" fontSize={13}>
            {l}
          </text>
          <line x1={LEFT} x2={W - 20} y1={y(l)} y2={y(l)} stroke="#1c2536" strokeWidth={2} />
        </g>
      ))}
      {breaks.map((b) => (
        <g key={b.from}>
          <rect x={x(b.from) + 4} width={Math.max(0, x(b.to) - x(b.from) - 8)} y={TOP} height={lanes.length * LANE_H} fill="#0b1018" opacity={0.55} />
          <text x={(x(b.from) + x(b.to)) / 2} y={H - 4} fill="#66728c" fontSize={10} textAnchor="middle">
            ≈ {b.to - b.from} ms
          </text>
        </g>
      ))}
      {spans.map((s, i) => {
        const x0 = x(s.from);
        const w = Math.max(3, x(s.to) - x0);
        return (
          <g key={`s${i}`}>
            <rect x={x0} y={y(s.lane) - 9} width={w} height={18} rx={4} fill={COLOR[s.tone]} fillOpacity={0.22} stroke={COLOR[s.tone]} strokeOpacity={0.7} />
            {w > s.label.length * 5.6 + 8 && (
              <text x={x0 + 6} y={y(s.lane) + 4} fill={COLOR[s.tone]} fontSize={11}>
                {s.label}
              </text>
            )}
          </g>
        );
      })}
      {arrows.map((a, i) => {
        // Fan-out / fan-in messages (same label, same send time) share one label.
        const repeat = arrows.findIndex((b) => b.label === a.label && b.t0 === a.t0) !== i;
        const x0 = x(a.t0);
        const x1 = x(a.t1);
        const y0 = y(a.from) + (y(a.to) > y(a.from) ? 10 : -10);
        const y1 = y(a.to) + (y(a.to) > y(a.from) ? -10 : 10);
        return (
          <g key={`a${i}`}>
            <line x1={x0} y1={y0} x2={x1} y2={y1} stroke={COLOR[a.tone]} strokeWidth={1.3} markerEnd={`url(#arrow-${a.tone})`} opacity={0.85} />
            {!repeat && (
              <text x={x0 + (x1 - x0) * 0.3 + 4} y={y0 + (y1 - y0) * 0.3 + 3} fill={COLOR[a.tone]} fontSize={10}>
                {a.label}
              </text>
            )}
          </g>
        );
      })}
      {marks.map((m, i) => {
        // Labels that would run off the right edge are drawn to the left of the dot.
        const flip = x(m.t) + m.label.length * 6 > W - 10;
        return (
          <g key={`m${i}`}>
            <circle cx={x(m.t)} cy={y(m.lane)} r={4.5} fill={COLOR[m.tone]} />
            <text x={x(m.t) + (flip ? -7 : 7)} y={y(m.lane) - 13} fill={COLOR[m.tone]} fontSize={11} textAnchor={flip ? 'end' : 'start'}>
              {m.label}
            </text>
          </g>
        );
      })}
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={TOP + lanes.length * LANE_H + 12} fill="#66728c" fontSize={10} textAnchor="middle">
          {t}ms
        </text>
      ))}
    </svg>
  );
}
