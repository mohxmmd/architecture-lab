import { BookOpen, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useHelp, type GuideSection } from '../../state/helpStore';
import { cx } from '../common';
import { BASICS, CANVAS, GLOSSARY, NUMBERS, PLAY, SECTIONS, START, type Block } from './guideContent';

const BLOCKS: Partial<Record<GuideSection, Block[]>> = { start: START, play: PLAY, canvas: CANVAS, basics: BASICS, numbers: NUMBERS };

/** Opens the Guide with "?" from anywhere except text fields. */
export function useGuideShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '?') {
        e.preventDefault();
        const h = useHelp.getState();
        if (h.open) h.closeGuide();
        else h.openGuide();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The Guide: a side panel with how to play, canvas controls, the basics and a glossary. */
export function GuideDrawer() {
  const open = useHelp((s) => s.open);
  const section = useHelp((s) => s.section);
  const term = useHelp((s) => s.term);
  const { openGuide, closeGuide } = useHelp.getState();
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeGuide();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      returnFocus.current?.focus?.();
    };
  }, [open, closeGuide]);

  useEffect(() => {
    if (!open) return;
    if (term) document.getElementById(`term-${term}`)?.scrollIntoView({ block: 'center' });
    else body.current?.scrollTo({ top: 0 });
  }, [open, section, term]);

  if (!open) return null;
  const current = SECTIONS.find((s) => s.id === section)!;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-ink-950/60" onClick={closeGuide} aria-hidden />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        tabIndex={-1}
        className="relative flex h-full w-full max-w-3xl flex-col border-l border-ink-700 bg-ink-900 shadow-2xl outline-none sm:flex-row"
      >
        <nav className="shrink-0 border-b border-ink-700 bg-ink-950/40 p-3 sm:w-52 sm:border-b-0 sm:border-r" aria-label="Guide sections">
          <div className="mb-3 flex items-center gap-2 px-2 pt-1 text-[14px] font-semibold text-ink-100">
            <BookOpen size={16} className="text-sky-400" /> Guide
          </div>
          <ul className="flex gap-1 overflow-x-auto sm:flex-col sm:overflow-visible">
            {SECTIONS.map((s) => (
              <li key={s.id} className="shrink-0">
                <button
                  onClick={() => openGuide(s.id)}
                  aria-current={section === s.id ? 'page' : undefined}
                  className={cx(
                    'w-full rounded-md px-2.5 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400',
                    section === s.id ? 'bg-ink-700 text-ink-100' : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100',
                  )}
                >
                  <span className="block text-[13px] font-medium">{s.label}</span>
                  <span className="hidden text-[11px] text-ink-400 sm:block">{s.blurb}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-4 hidden px-2 text-[11px] leading-snug text-ink-500 sm:block">
            Press <kbd className="rounded border border-ink-600 px-1 font-mono">?</kbd> anywhere to open or close the guide.
          </p>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-ink-700 px-6 py-4">
            <div>
              <h2 id="guide-title" className="text-lg font-semibold text-ink-100">
                {current.label}
              </h2>
              <p className="text-[12.5px] text-ink-400">{current.blurb}</p>
            </div>
            <button onClick={closeGuide} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400" aria-label="Close the guide">
              <X size={18} />
            </button>
          </div>
          <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {section === 'glossary' ? <Glossary highlight={term} /> : <Blocks blocks={BLOCKS[section] ?? []} />}
            <SectionFooter section={section} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="max-w-2xl space-y-7">
      {blocks.map((b) => (
        <section key={b.title}>
          <h3 className="mb-2 text-[15px] font-semibold text-ink-100">{b.title}</h3>
          <div className="space-y-2.5">
            {b.body.map((p) => (
              <p key={p} className="text-[14px] leading-relaxed text-ink-300">
                {p}
              </p>
            ))}
          </div>
          {b.table && (
            <table className="mt-3 w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-700 text-left text-[11px] uppercase tracking-wider text-ink-400">
                  <th className="py-1.5 font-medium">{b.table.head[0]}</th>
                  <th className="py-1.5 font-medium">{b.table.head[1]}</th>
                </tr>
              </thead>
              <tbody>
                {b.table.rows.map(([a, c]) => (
                  <tr key={a} className="border-b border-ink-800 last:border-0">
                    <td className="py-1.5 pr-4 text-ink-200">{a}</td>
                    <td className="py-1.5 font-mono text-ink-300">{c}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </div>
  );
}

function Glossary({ highlight }: { highlight?: string }) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const list = GLOSSARY.filter((t) => !needle || t.term.toLowerCase().includes(needle) || t.def.toLowerCase().includes(needle)).sort((a, b) => a.term.localeCompare(b.term));
  return (
    <div className="max-w-2xl">
      <label className="mb-4 flex items-center gap-2 rounded-md border border-ink-600 bg-ink-850 px-3 py-2 focus-within:border-sky-500">
        <Search size={14} className="text-ink-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search terms" className="w-full bg-transparent text-[13.5px] text-ink-100 outline-none placeholder:text-ink-500" aria-label="Search the glossary" />
      </label>
      <dl className="divide-y divide-ink-800">
        {list.map((t) => (
          <div key={t.id} id={`term-${t.id}`} className={cx('scroll-mt-4 rounded-md px-2 py-2.5', highlight === t.id && 'bg-sky-500/10 ring-1 ring-sky-500/40')}>
            <dt className="text-[14px] font-medium text-ink-100">{t.term}</dt>
            <dd className="mt-0.5 text-[13.5px] leading-relaxed text-ink-300">{t.def}</dd>
          </div>
        ))}
        {list.length === 0 && <p className="py-4 text-[13px] text-ink-400">No term matches "{q}".</p>}
      </dl>
    </div>
  );
}

/** "Next: …" at the end of each section, so the guide reads front to back. */
function SectionFooter({ section }: { section: GuideSection }) {
  const i = SECTIONS.findIndex((s) => s.id === section);
  const next = SECTIONS[i + 1];
  if (!next) return null;
  return (
    <button onClick={() => useHelp.getState().openGuide(next.id)} className="mt-8 flex w-full max-w-2xl items-center justify-between rounded-lg border border-ink-700 px-4 py-3 text-left hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
      <span>
        <span className="block text-[11px] uppercase tracking-wider text-ink-400">Next</span>
        <span className="text-[14px] font-medium text-ink-100">{next.label}</span>
      </span>
      <span className="text-sky-300">→</span>
    </button>
  );
}
