import { create } from 'zustand';
import { api, ApiError, type User } from '../net/api';
import type { ProgressData } from '../persistence/progressData';
import { useProgress } from './progressStore';

/**
 * The optional account: sign-in state and cloud save. When the server is unreachable the app is
 * local-only and every account control hides itself (`server: 'offline'`).
 */
interface AccountState {
  server: 'checking' | 'online' | 'offline';
  user: User | null;
  sync: 'idle' | 'syncing' | 'error';
  syncedAt: number | null;
  syncError: string | null;
  init: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  syncNow: () => Promise<void>;
}

const snapshot = (): ProgressData => {
  const p = useProgress.getState();
  return { scenarios: p.scenarios, labs: p.labs, oncall: p.oncall, concepts: p.concepts, stats: p.stats };
};

/** JSON of the progress the server last confirmed, so the store change that applies it is not pushed back. */
let lastSynced = '';
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let started = false;

export const useAccount = create<AccountState>((set, get) => ({
  server: 'checking',
  user: null,
  sync: 'idle',
  syncedAt: null,
  syncError: null,

  async init() {
    if (started) return;
    started = true;
    if (!(await api.health())) return set({ server: 'offline' });
    set({ server: 'online' });
    const user = await api.me().catch(() => null);
    if (!user) return;
    set({ user });
    await get().syncNow();
  },

  async signIn(email, password) {
    const user = await api.login(email, password);
    set({ user });
    await get().syncNow();
  },

  async signUp(email, password, displayName) {
    const user = await api.register(email, password, displayName);
    set({ user });
    await get().syncNow();
  },

  async signOut() {
    await api.logout().catch(() => undefined);
    lastSynced = '';
    set({ user: null, sync: 'idle', syncedAt: null, syncError: null });
  },

  async deleteAccount(password) {
    await api.deleteAccount(password);
    lastSynced = '';
    set({ user: null, sync: 'idle', syncedAt: null, syncError: null });
  },

  /** Merges local progress with the server copy (both directions) and applies the result locally. */
  async syncNow() {
    if (!get().user) return;
    set({ sync: 'syncing' });
    try {
      const merged = await api.syncProgress(snapshot());
      // Mark what we are about to apply as synced first, so the store update it causes is not pushed back.
      lastSynced = JSON.stringify(merged);
      useProgress.getState().replaceProgress(merged);
      lastSynced = JSON.stringify(snapshot());
      set({ sync: 'idle', syncedAt: Date.now(), syncError: null });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return set({ user: null, sync: 'idle' });
      set({ sync: 'error', syncError: err instanceof Error ? err.message : String(err) });
    }
  },
}));

// Push local progress a few seconds after it changes (a review, a lab challenge), while signed in.
const changedSinceSync = () => JSON.stringify(snapshot()) !== lastSynced;
useProgress.subscribe(() => {
  if (!useAccount.getState().user || !changedSinceSync()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    if (changedSinceSync()) void useAccount.getState().syncNow();
  }, 3000);
});
