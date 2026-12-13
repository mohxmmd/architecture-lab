import type { Design } from '../engine/types';
import type { ProgressData } from '../persistence/progressData';

/**
 * Client for the optional API server (server/). Same origin, cookie sessions; every call can fail
 * with `ApiError` and the app must keep working without the server (local-only mode).
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface User {
  id: string;
  email: string;
  displayName: string;
}

export interface Verified {
  id: string;
  passed: boolean;
  score: number;
  cost: number;
  stars: number;
  availability: number;
  p99Ms: number;
}

export interface LeaderboardEntry {
  rank: number;
  displayName: string;
  cost: number;
  score: number;
  stars: number;
  at: string;
  isYou: boolean;
}

export interface Leaderboard {
  by: 'cost' | 'score';
  total: number;
  entries: LeaderboardEntry[];
  you: LeaderboardEntry | null;
}

export interface Share {
  id: string;
  design: Design;
  scenarioId: string | null;
  title: string | null;
  author: string | null;
  createdAt: string;
}

async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server.');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status}).`);
  return data as T;
}

export const api = {
  /** True when the server and its database answer. Short timeout: it gates the account UI. */
  health: () =>
    call<{ ok: boolean }>('GET', '/api/health', undefined, 4000).then(
      (r) => r?.ok === true,
      () => false,
    ),
  me: () => call<{ user: User | null }>('GET', '/api/auth/me').then((r) => r.user),
  register: (email: string, password: string, displayName: string) => call<{ user: User }>('POST', '/api/auth/register', { email, password, displayName }).then((r) => r.user),
  login: (email: string, password: string) => call<{ user: User }>('POST', '/api/auth/login', { email, password }).then((r) => r.user),
  logout: () => call<void>('POST', '/api/auth/logout', {}),
  deleteAccount: (password: string) => call<void>('POST', '/api/auth/delete-account', { password }),
  /** Sends local progress; the server merges it with its copy and returns the result. */
  syncProgress: (data: ProgressData) => call<{ data: ProgressData }>('PUT', '/api/progress', { data }).then((r) => r.data),
  submit: (scenarioId: string, design: Design) => call<Verified>('POST', '/api/submissions', { scenarioId, design }, 60_000),
  leaderboard: (scenarioId: string, by: 'cost' | 'score') => call<Leaderboard>('GET', `/api/leaderboards/${encodeURIComponent(scenarioId)}?by=${by}&limit=10`),
  createShare: (design: Design, scenarioId?: string, title?: string) => call<{ id: string }>('POST', '/api/shares', { design, scenarioId, title }).then((r) => r.id),
  getShare: (id: string) => call<Share>('GET', `/api/shares/${encodeURIComponent(id)}`),
};

/** The URL that opens a share link in this app. */
export const shareUrl = (id: string) => `${location.origin}${location.pathname}?share=${encodeURIComponent(id)}`;
