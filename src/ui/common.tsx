import {
  Archive,
  Cog,
  Crown,
  Database,
  Globe,
  Hash,
  Inbox,
  Layers,
  ListOrdered,
  MemoryStick,
  Plug,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Signpost,
  Sparkles,
  Split,
  Table2,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { formatRps } from '../engine/traffic';
import type { Health } from '../engine/types';
import { useHelp } from '../state/helpStore';

export const ICONS: Record<string, LucideIcon> = { Users, Globe, Split, ShieldCheck, Server, Cog, Zap, Database, ListOrdered, Archive, Plug, Signpost, Shield, MemoryStick, Layers, Table2, Search, Inbox, Crown, Hash, Sparkles };

export const fmtRps = (n: number) => formatRps(Math.max(0, n));
export const fmtMs = (ms: number) => (ms >= 10_000 ? `${(ms / 1000).toFixed(1)}s` : ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`);
export const fmtUsd = (n: number) => (n >= 1_000_000 ? `$${(n / 1e6).toFixed(2)}M` : n >= 10_000 ? `$${(n / 1000).toFixed(1)}K` : `$${Math.round(n).toLocaleString('en-US')}`);
export const fmtPct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
export const fmtNum = (n: number) => (n >= 1000 ? formatRps(n) : n >= 10 ? Math.round(n).toString() : n.toFixed(2));

export const HEALTH_COLOR: Record<Health, string> = {
  healthy: '#34d399',
  warning: '#fbbf24',
  saturated: '#fb923c',
  failing: '#f87171',
  down: '#ef4444',
  recovering: '#38bdf8',
};

export const utilColor = (u: number) => (u >= 1 ? '#f87171' : u >= 0.85 ? '#fb923c' : u >= 0.7 ? '#fbbf24' : '#34d399');

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'ghost' | 'subtle' | 'danger';
export function Button({ variant = 'subtle', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  const styles: Record<Variant, string> = {
    primary: 'bg-sky-500 text-ink-950 hover:bg-sky-400 font-semibold',
    ghost: 'text-ink-200 hover:bg-ink-700',
    subtle: 'bg-ink-700 text-ink-100 hover:bg-ink-600 border border-ink-600',
    danger: 'bg-red-500/15 text-red-300 hover:bg-red-500/25 border border-red-500/30',
  };
  return (
    <button
      {...p}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        styles[variant],
        className,
      )}
    />
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-xl border border-ink-700 bg-ink-850', className)}>{children}</div>;
}

export function Pill({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'accent'; className?: string }) {
  const t = {
    neutral: 'bg-ink-700 text-ink-200',
    ok: 'bg-emerald-500/15 text-emerald-300',
    warn: 'bg-amber-500/15 text-amber-300',
    bad: 'bg-red-500/15 text-red-300',
    accent: 'bg-sky-500/15 text-sky-300',
  }[tone];
  return <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', t, className)}>{children}</span>;
}

export function UtilBar({ value, height = 6 }: { value: number; height?: number }) {
  return (
    <div className="w-full overflow-hidden rounded-full bg-ink-700" style={{ height }}>
      <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.min(100, value * 100)}%`, background: utilColor(value) }} />
    </div>
  );
}

/** A labelled number. With `term`, the label explains itself on hover and opens that glossary entry on click. */
export function Stat({ label, value, tone, sub, term, help }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'bad'; sub?: ReactNode; term?: string; help?: string }) {
  const color = tone === 'bad' ? 'text-red-300' : tone === 'warn' ? 'text-amber-300' : tone === 'ok' ? 'text-emerald-300' : 'text-ink-100';
  return (
    <div className="flex min-w-0 flex-col">
      {term ? (
        <button
          onClick={() => useHelp.getState().openGuide('glossary', term)}
          title={help}
          className="self-start text-[10px] uppercase tracking-wider text-ink-400 underline decoration-ink-600 decoration-dotted underline-offset-2 hover:text-ink-200"
        >
          {label}
        </button>
      ) : (
        <span className="text-[10px] uppercase tracking-wider text-ink-400">{label}</span>
      )}
      <span className={cx('font-mono text-sm tabular-nums', color)}>{value}</span>
      {sub && <span className="text-[10px] text-ink-400">{sub}</span>}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-300">{children}</h3>
      {right}
    </div>
  );
}

export function Toggle({ checked, onChange, label, help }: { checked: boolean; onChange: (v: boolean) => void; label: string; help?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 py-1">
      <span className="min-w-0">
        <span className="block text-sm text-ink-100">{label}</span>
        {help && <span className="block text-[11px] leading-snug text-ink-400">{help}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors', checked ? 'bg-sky-500' : 'bg-ink-600')}
      >
        <span className={cx('absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all', checked ? 'left-4.5' : 'left-0.5')} />
      </button>
    </label>
  );
}

export function NumberField({
  value,
  onChange,
  min,
  max,
  step,
  label,
  help,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  help?: string;
}) {
  // Free typing while focused (e.g. "1" on the way to "150"); valid values apply live, the rest is clamped on blur.
  const [draft, setDraft] = useState<string | null>(null);
  const inRange = (v: number) => (min === undefined || v >= min) && (max === undefined || v <= max);
  const clamp = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  return (
    <label className="block py-1">
      <span className="block text-sm text-ink-100">{label}</span>
      <input
        type="number"
        value={draft ?? (Number.isFinite(value) ? value : 0)}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(v) && inRange(v)) onChange(v);
        }}
        onBlur={() => {
          if (draft !== null) {
            const v = Number(draft);
            if (draft.trim() !== '' && Number.isFinite(v) && !inRange(v)) onChange(clamp(v));
          }
          setDraft(null);
        }}
        className="mt-1 w-full rounded-md border border-ink-600 bg-ink-900 px-2 py-1 font-mono text-sm text-ink-100 outline-none focus:border-sky-500"
      />
      {help && <span className="mt-0.5 block text-[11px] leading-snug text-ink-400">{help}</span>}
    </label>
  );
}

export function Select({
  value,
  onChange,
  options,
  label,
  help,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  label?: string;
  help?: string;
}) {
  return (
    <label className="block py-1">
      {label && <span className="block text-sm text-ink-100">{label}</span>}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border border-ink-600 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-sky-500"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {help && <span className="mt-0.5 block text-[11px] leading-snug text-ink-400">{help}</span>}
    </label>
  );
}
