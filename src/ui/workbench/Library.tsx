import { useReactFlow } from '@xyflow/react';
import { Check, Search } from 'lucide-react';
import { useState } from 'react';
import { baseMonthlyCost, COMPONENTS, getComponent } from '../../catalog';
import { cloudName } from '../../catalog/clouds';
import type { ComponentDefinition } from '../../engine/types';
import { getScenario } from '../../scenarios';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { cx, fmtUsd, ICONS } from '../common';
import { useCoach } from './NextStep';
import { DRAG_MIME } from './Canvas';

const ORDER: ComponentDefinition['category'][] = ['Edge', 'Networking', 'Compute', 'Storage', 'Messaging', 'Coordination', 'External'];
const BASE_COST: Record<string, number> = Object.fromEntries(COMPONENTS.map((c) => [c.kind, baseMonthlyCost(c)]));

function LibraryItem({ c, onHover, placed, highlight }: { c: ComponentDefinition; onHover: (c: ComponentDefinition | null) => void; placed?: boolean; highlight?: boolean }) {
  const { screenToFlowPosition } = useReactFlow();
  const cloud = useDesign((s) => s.design.platform.cloud);
  const Icon = ICONS[c.icon] ?? ICONS.Server;
  const price = BASE_COST[c.kind];
  return (
    <button
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, c.kind);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={() => {
        const el = document.querySelector('.react-flow');
        const r = el?.getBoundingClientRect();
        const pos = r ? screenToFlowPosition({ x: r.left + r.width / 2 - 100, y: r.top + r.height / 2 - 40 }) : { x: 300, y: 200 };
        useDesign.getState().addNode(c.kind, { x: pos.x + Math.random() * 40, y: pos.y + Math.random() * 40 });
      }}
      onMouseEnter={() => onHover(c)}
      onMouseLeave={() => onHover(null)}
      className={cx(
        'relative mb-1 flex w-full cursor-grab items-center gap-2 rounded-lg border px-2 py-1.5 text-left hover:bg-ink-800 active:cursor-grabbing',
        highlight ? 'border-sky-400/70 bg-sky-500/10' : 'border-transparent hover:border-ink-600',
      )}
      aria-describedby={highlight ? 'lesson-drag-hint' : undefined}
    >
      {highlight && (
        <span className="absolute -right-1 -top-1 flex h-2.5 w-2.5" aria-hidden>
          <span className="absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-70 motion-safe:animate-ping" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-400" />
        </span>
      )}
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md" style={{ background: `${c.color}22`, color: c.color }}>
        <Icon size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink-100">{c.label}</span>
        {cloud && cloud !== 'generic' && cloudName(c.kind, cloud, '') && <span className="block truncate text-[10.5px] text-ink-400">{cloudName(c.kind, cloud, '')}</span>}
      </span>
      {placed ? (
        <Check size={14} className="shrink-0 text-emerald-300" aria-label="On the canvas" />
      ) : (
        <span className="shrink-0 font-mono text-[10px] text-ink-400" title="Monthly cost with default settings and no traffic; usage adds to it">
          {price > 0 ? fmtUsd(price) : 'per use'}
        </span>
      )}
    </button>
  );
}

export function Library({ allowExternal }: { allowExternal: boolean }) {
  const [hover, setHover] = useState<ComponentDefinition | null>(null);
  const [query, setQuery] = useState('');
  const scenarioId = useGame((s) => (s.view === 'scenario' ? s.scenarioId : null));
  const kindsOnCanvas = useDesign((s) => s.design.nodes.map((n) => n.kind).join(','));
  const recommended = (scenarioId ? getScenario(scenarioId)?.guide?.components : undefined) ?? [];
  const { lessonKinds } = useCoach();
  const q = query.trim().toLowerCase();
  const items = COMPONENTS.filter(
    (c) => c.role !== 'client' && (allowExternal || c.role !== 'external') && (!q || `${c.label} ${c.kind} ${c.category} ${c.description}`.toLowerCase().includes(q)),
  );
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-ink-700 px-3 py-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-300">Components</div>
        <div className="mb-1.5 text-[11px] text-ink-400">Drag onto the canvas, or click to add</div>
        <label className="flex items-center gap-1.5 rounded-md border border-ink-600 bg-ink-950 px-2 py-1 focus-within:border-sky-500">
          <Search size={13} className="text-ink-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search components" className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-ink-500" />
        </label>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-2">
        {lessonKinds.length > 0 && !q && (
          <p id="lesson-drag-hint" className="mb-2 px-1 text-[11.5px] leading-snug text-sky-200">
            Drag the highlighted {lessonKinds.length === 1 ? 'component' : 'components'} onto the canvas.
          </p>
        )}
        {recommended.length > 0 && !q && (
          <div className="mb-3 rounded-lg border border-amber-400/30 bg-amber-400/5 p-1.5">
            <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-amber-200">Recommended for this level</div>
            {recommended.map((kind) => (
              <LibraryItem key={kind} c={getComponent(kind)} onHover={setHover} placed={kindsOnCanvas.split(',').includes(kind)} highlight={lessonKinds.includes(kind)} />
            ))}
          </div>
        )}
        {ORDER.map((cat) => {
          const list = items.filter((c) => c.category === cat);
          if (!list.length) return null;
          return (
            <div key={cat} className="mb-3">
              <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-400">{cat}</div>
              {list.map((c) => (
                <LibraryItem key={c.kind} c={c} onHover={setHover} highlight={!recommended.includes(c.kind) && lessonKinds.includes(c.kind)} />
              ))}
            </div>
          );
        })}
        {items.length === 0 && <p className="px-2 text-[12px] text-ink-400">No component matches “{query}”.</p>}
      </div>
      <div className="min-h-[170px] border-t border-ink-700 bg-ink-900/60 px-3 py-2 text-[11.5px] leading-snug">
        {hover ? (
          <>
            <div className="mb-1 font-semibold text-ink-100">{hover.label}</div>
            <p className="mb-1.5 text-ink-300">{hover.description}</p>
            <div className="text-emerald-300/90">+ {hover.tradeoffs.pros.slice(0, 2).join(' · ')}</div>
            <div className="text-red-300/90">− {hover.tradeoffs.cons.slice(0, 2).join(' · ')}</div>
          </>
        ) : (
          <p className="text-ink-400">Hover over a component to see its tradeoffs. Every technology solves one problem and creates others.</p>
        )}
      </div>
    </div>
  );
}
