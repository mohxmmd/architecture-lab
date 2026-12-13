import { CloudOff, Loader2, LogOut, RefreshCw, Trash2, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAccount } from '../../state/accountStore';
import { Button, cx } from '../common';

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 10 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** Header control: "Sign in" when the server is reachable, the account menu once signed in, nothing when offline. */
export function AccountMenu() {
  const server = useAccount((s) => s.server);
  const user = useAccount((s) => s.user);
  const sync = useAccount((s) => s.sync);
  const syncedAt = useAccount((s) => s.syncedAt);
  const syncError = useAccount((s) => s.syncError);
  const [dialog, setDialog] = useState<'signin' | 'delete' | null>(null);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => void useAccount.getState().init(), []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menu.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);

  if (server !== 'online') return null;
  if (!user)
    return (
      <>
        <button onClick={() => setDialog('signin')} className="whitespace-nowrap rounded-md px-2 py-1 text-[12.5px] text-ink-200 hover:bg-ink-800 hover:text-ink-100" title="Save your progress to the cloud and appear on leaderboards">
          Sign in
        </button>
        {dialog === 'signin' && <AuthDialog onClose={() => setDialog(null)} />}
      </>
    );

  return (
    <div className="relative" ref={menu}>
      <button
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[12.5px] text-ink-200 hover:bg-ink-800 hover:text-ink-100"
        title={sync === 'error' ? `Cloud save failed: ${syncError}` : 'Your account'}
      >
        {sync === 'syncing' ? <Loader2 size={14} className="animate-spin text-sky-400" /> : sync === 'error' ? <CloudOff size={14} className="text-amber-300" /> : <UserRound size={14} className="text-sky-400" />}
        <span className="max-w-32 truncate">{user.displayName}</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-1 w-64 rounded-lg border border-ink-600 bg-ink-850 p-1.5 shadow-xl">
          <div className="border-b border-ink-700 px-2.5 pb-2 pt-1">
            <div className="truncate text-[13px] font-medium text-ink-100">{user.displayName}</div>
            <div className="truncate text-[11.5px] text-ink-400">{user.email}</div>
            <div className={cx('mt-1 text-[11.5px]', sync === 'error' ? 'text-amber-300' : 'text-ink-400')}>
              {sync === 'syncing' ? 'Saving progress…' : sync === 'error' ? `Not saved: ${syncError}` : syncedAt ? `Progress saved to the cloud ${ago(syncedAt)}` : 'Progress saves to the cloud'}
            </div>
          </div>
          <MenuItem icon={<RefreshCw size={14} />} onClick={() => void useAccount.getState().syncNow()}>
            Sync now
          </MenuItem>
          <MenuItem icon={<LogOut size={14} />} onClick={() => (setOpen(false), void useAccount.getState().signOut())}>
            Sign out
          </MenuItem>
          <MenuItem icon={<Trash2 size={14} />} danger onClick={() => (setOpen(false), setDialog('delete'))}>
            Delete account…
          </MenuItem>
        </div>
      )}
      {dialog === 'delete' && <DeleteDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

function MenuItem({ icon, children, onClick, danger }: { icon: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button role="menuitem" onClick={onClick} className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-ink-700', danger ? 'text-red-300' : 'text-ink-200')}>
      {icon} {children}
    </button>
  );
}

/** A small modal: focus moves in, Escape and the backdrop close it, focus returns on close. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>('input, button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      back?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-ink-950/70" onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="dlg-title" className={cx('relative w-full rounded-xl border border-ink-600 bg-ink-900 p-5 shadow-2xl', wide ? 'max-w-2xl' : 'max-w-sm')}>
        <div className="mb-4 flex items-center justify-between">
          <h2 id="dlg-title" className="text-[16px] font-semibold text-ink-100">
            {title}
          </h2>
          <button onClick={onClose} className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Field({ label, ...p }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="mb-3 block">
      <span className="mb-1 block text-[12px] text-ink-300">{label}</span>
      <input {...p} className="w-full rounded-md border border-ink-600 bg-ink-850 px-3 py-2 text-[13.5px] text-ink-100 outline-none focus:border-sky-500" />
    </label>
  );
}

function AuthDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') await useAccount.getState().signIn(email, password);
      else await useAccount.getState().signUp(email, password, name);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={mode === 'signin' ? 'Sign in' : 'Create an account'} onClose={onClose}>
      <p className="mb-4 text-[12.5px] leading-snug text-ink-400">
        Optional. An account saves your progress across devices and puts your passing designs on the leaderboards. Everything works without one.
      </p>
      <form onSubmit={submit}>
        {mode === 'signup' && <Field label="Display name (shown on leaderboards)" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={32} autoComplete="nickname" />}
        <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        <Field
          label={mode === 'signup' ? 'Password (at least 8 characters)' : 'Password'}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={mode === 'signup' ? 8 : undefined}
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
        />
        {error && (
          <p role="alert" className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full justify-center py-2" disabled={busy}>
          {busy && <Loader2 size={14} className="animate-spin" />} {mode === 'signin' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <p className="mt-3 text-center text-[12.5px] text-ink-400">
        {mode === 'signin' ? 'No account yet? ' : 'Already have one? '}
        <button className="text-sky-300 hover:underline" onClick={() => (setMode(mode === 'signin' ? 'signup' : 'signin'), setError(null))}>
          {mode === 'signin' ? 'Create one' : 'Sign in'}
        </button>
      </p>
    </Dialog>
  );
}

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await useAccount.getState().deleteAccount(password);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Delete your account?" onClose={onClose}>
      <p className="mb-4 text-[12.5px] leading-snug text-ink-300">
        This deletes your account, your cloud save and your leaderboard entries on the server. It cannot be undone. Progress saved in this browser stays here. Share links you created keep working without your name.
      </p>
      <form onSubmit={submit}>
        <Field label="Confirm with your password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        {error && (
          <p role="alert" className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="button" className="flex-1 justify-center py-2" onClick={onClose}>
            Keep my account
          </Button>
          <Button type="submit" variant="danger" className="flex-1 justify-center py-2" disabled={busy}>
            {busy && <Loader2 size={14} className="animate-spin" />} Delete account
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
