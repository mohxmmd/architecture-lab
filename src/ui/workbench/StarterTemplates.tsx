import { LayoutTemplate } from 'lucide-react';
import { getComponent } from '../../catalog';
import { getScenario } from '../../scenarios';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { ICONS } from '../common';
import { TEMPLATES, withTemplate } from './templates';

/**
 * An empty canvas offers a few wired starting points. Not in guided lessons, where placing the
 * parts yourself is the lesson.
 */
export function StarterTemplates() {
  const view = useGame((s) => s.view);
  const scenarioId = useGame((s) => s.scenarioId);
  const empty = useDesign((s) => s.design.nodes.every((n) => ['client', 'external'].includes(getComponent(n.kind).role)));
  const lesson = view === 'scenario' && !!scenarioId && !!getScenario(scenarioId)?.guide;
  if (!empty || lesson || (view !== 'sandbox' && view !== 'scenario')) return null;
  return (
    <section className="absolute right-3 top-3 z-10 w-72 rounded-xl border border-ink-600 bg-ink-850/95 p-3 shadow-xl" aria-labelledby="templates-title">
      <h3 id="templates-title" className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-100">
        <LayoutTemplate size={14} className="text-sky-400" /> Start from a template
      </h3>
      <p className="mb-2 mt-0.5 text-[11.5px] leading-snug text-ink-400">Starting points, not answers: you still size and adapt them.</p>
      <ul className="space-y-1.5">
        {TEMPLATES.map((t) => (
          <li key={t.id}>
            <button
              onClick={() => useDesign.getState().setDesign(withTemplate(useDesign.getState().design, t), false)}
              className="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-2 text-left hover:border-sky-500/60 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              <span className="flex items-center gap-2">
                <span className="text-[12.5px] font-medium text-ink-100">{t.title}</span>
                <span className="ml-auto flex gap-0.5" aria-hidden>
                  {[...new Set(t.columns.flat().map(([, kind]) => kind))].map((kind) => {
                    const def = getComponent(kind);
                    const Icon = ICONS[def.icon] ?? ICONS.Server;
                    return (
                      <span key={kind} className="flex h-4.5 w-4.5 items-center justify-center rounded" style={{ background: `${def.color}22`, color: def.color }}>
                        <Icon size={11} />
                      </span>
                    );
                  })}
                </span>
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-400">{t.blurb}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-ink-500">Undo (Ctrl/Cmd+Z) removes it in one step.</p>
    </section>
  );
}
