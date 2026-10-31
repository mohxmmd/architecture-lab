/**
 * Consistent hashing vs modulo hashing. Servers own points on a 32-bit ring
 * (one per virtual node); a key belongs to the first point clockwise from its hash.
 */

/** FNV-1a followed by a murmur3 finalizer, so similar strings spread across the ring. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export const RING_SIZE = 2 ** 32;

export interface RingPoint {
  pos: number;
  server: string;
}

export function buildRing(servers: string[], vnodes: number): RingPoint[] {
  const points: RingPoint[] = [];
  for (const server of servers) {
    for (let i = 0; i < vnodes; i++) points.push({ pos: hash32(`${server}#${i}`), server });
  }
  return points.sort((a, b) => a.pos - b.pos || a.server.localeCompare(b.server));
}

/** First ring point at or after `h`, wrapping around. */
export function lookup(ring: RingPoint[], h: number): RingPoint {
  let lo = 0;
  let hi = ring.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ring[mid].pos < h) lo = mid + 1;
    else hi = mid;
  }
  return ring[lo % ring.length];
}

export const keyName = (i: number) => `user:${i}`;

export type Assignment = Map<string, string>;

export function assignRing(servers: string[], vnodes: number, keys: number): Assignment {
  const ring = buildRing(servers, vnodes);
  const out: Assignment = new Map();
  if (!servers.length) return out;
  for (let i = 0; i < keys; i++) out.set(keyName(i), lookup(ring, hash32(keyName(i))).server);
  return out;
}

/** Classic `hash(key) % N`, the baseline that consistent hashing replaces. */
export function assignModulo(servers: string[], keys: number): Assignment {
  const out: Assignment = new Map();
  if (!servers.length) return out;
  for (let i = 0; i < keys; i++) out.set(keyName(i), servers[hash32(keyName(i)) % servers.length]);
  return out;
}

export function movedFraction(before: Assignment, after: Assignment): number {
  if (!before.size) return 0;
  let moved = 0;
  for (const [k, s] of before) if (after.get(k) !== s) moved++;
  return moved / before.size;
}

export interface LoadStats {
  perServer: Record<string, number>;
  /** Most loaded server divided by the average. 1.0 is perfect balance. */
  maxOverAvg: number;
  /** Coefficient of variation of load (stddev / mean). */
  cv: number;
}

export function loadStats(servers: string[], a: Assignment): LoadStats {
  const perServer: Record<string, number> = Object.fromEntries(servers.map((s) => [s, 0]));
  for (const s of a.values()) perServer[s] = (perServer[s] ?? 0) + 1;
  const loads = servers.map((s) => perServer[s]);
  const avg = loads.reduce((x, y) => x + y, 0) / Math.max(1, loads.length);
  const sd = Math.sqrt(loads.reduce((x, y) => x + (y - avg) ** 2, 0) / Math.max(1, loads.length));
  return { perServer, maxOverAvg: avg ? Math.max(...loads) / avg : 0, cv: avg ? sd / avg : 0 };
}

/** Share of the ring each server owns (sum of the arcs ending at its points). */
export function ownership(ring: RingPoint[]): Record<string, number> {
  const out: Record<string, number> = {};
  ring.forEach((p, i) => {
    const prev = i === 0 ? ring[ring.length - 1].pos - RING_SIZE : ring[i - 1].pos;
    out[p.server] = (out[p.server] ?? 0) + (p.pos - prev) / RING_SIZE;
  });
  return out;
}

export const SERVER_NAMES = ['cache-a', 'cache-b', 'cache-c', 'cache-d', 'cache-e', 'cache-f', 'cache-g', 'cache-h', 'cache-i', 'cache-j'];
