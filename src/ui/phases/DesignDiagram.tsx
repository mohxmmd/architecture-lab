import { getComponent } from '../../catalog';
import type { Design } from '../../engine/types';
import { ICONS, utilColor } from '../common';

const W = 176;
const H = 54;

/** A read-only drawing of a design: nodes where the builder placed them, edges as curves. */
export function DesignDiagram({ design, utils, selected, onSelect, compact }: { design: Design; utils?: Record<string, number>; selected?: string | null; onSelect?: (id: string) => void; compact?: boolean }) {
  const xs = design.nodes.map((n) => n.position.x);
  const ys = design.nodes.map((n) => n.position.y);
  const pad = 14;
  const minX = Math.min(...xs) - pad;
  const minY = Math.min(...ys) - pad;
  const width = Math.max(...xs) + W + pad - minX;
  const height = Math.max(...ys) + H + pad - minY;
  const pos = new Map(design.nodes.map((n) => [n.id, n.position]));
  return (
    <svg viewBox={`${minX} ${minY} ${width} ${height}`} className="w-full" style={{ maxHeight: compact ? 220 : 420 }} role="img" aria-label="Architecture diagram">
      <defs>
        <marker id="al-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L8,4 L0,8 z" fill="#3a4660" />
        </marker>
      </defs>
      {design.edges.map((e) => {
        const a = pos.get(e.source);
        const b = pos.get(e.target);
        if (!a || !b) return null;
        const x1 = a.x + W;
        const y1 = a.y + H / 2;
        const x2 = b.x;
        const y2 = b.y + H / 2;
        const dx = Math.max(40, Math.abs(x2 - x1) / 2);
        return <path key={e.id} d={`M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2 - 2},${y2}`} fill="none" stroke="#3a4660" strokeWidth={1.6} markerEnd="url(#al-arrow)" />;
      })}
      {design.nodes.map((n) => {
        const def = getComponent(n.kind);
        const Icon = ICONS[def.icon] ?? ICONS.Server;
        const u = utils?.[n.id];
        const isSel = selected === n.id;
        const summary = def.summary?.(n.config) ?? '';
        return (
          <g key={n.id} transform={`translate(${n.position.x},${n.position.y})`} onClick={onSelect && n.kind !== 'client' ? () => onSelect(n.id) : undefined} className={onSelect && n.kind !== 'client' ? 'cursor-pointer' : undefined}>
            <rect width={W} height={H} rx={10} fill={isSel ? '#0c2a3d' : '#141b28'} stroke={isSel ? '#38bdf8' : '#283247'} strokeWidth={isSel ? 2 : 1} />
            <rect x={10} y={13} width={28} height={28} rx={7} fill={def.color} fillOpacity={0.15} />
            <Icon x={16} y={19} width={16} height={16} color={def.color} />
            <text x={46} y={24} fontSize={13} fill="#e6eaf2" fontWeight={500}>
              {truncate(n.label ?? def.label, u !== undefined ? 15 : 20)}
            </text>
            <text x={46} y={41} fontSize={10.5} fill="#98a2b8">
              {truncate(summary, 24)}
            </text>
            {u !== undefined && n.kind !== 'client' && (
              <text x={W - 10} y={24} fontSize={11.5} textAnchor="end" fill={utilColor(u)} fontFamily="ui-monospace, monospace">
                {Math.round(u * 100)}%
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
