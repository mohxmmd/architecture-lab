import { getComponent } from '../../catalog';
import { DEFAULT_EDGE_CONFIG, type Design } from '../../engine/types';
import { design, type EdgeTuple, type NodeTuple } from '../../scenarios/builder';

/**
 * Starting points for an empty canvas. They are wired and runnable but deliberately small and
 * unsized: the player still decides how many of each and what to add.
 */
export interface Template {
  id: string;
  title: string;
  blurb: string;
  /** Columns left → right, without the clients (the canvas already has them, or one is added). */
  columns: NodeTuple[][];
  edges: EdgeTuple[];
  /** The node the clients connect to. */
  entry: string;
}

export const TEMPLATES: Template[] = [
  {
    id: 'three-tier',
    title: '3-tier web app',
    blurb: 'Load balancer → app servers → database. The classic starting point.',
    columns: [[['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2 }]], [['db', 'postgres']]],
    edges: [['lb', 'app'], ['app', 'db']],
    entry: 'lb',
  },
  {
    id: 'cached',
    title: 'App + cache + database',
    blurb: 'Adds Redis in front of the database for read-heavy traffic.',
    columns: [[['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2 }]], [['cache', 'redis'], ['db', 'postgres']]],
    edges: [['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db']],
    entry: 'lb',
  },
  {
    id: 'queue',
    title: 'Queue + workers',
    blurb: 'Accept work fast, process it in the background. Good for writes and slow jobs.',
    columns: [[['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2 }]], [['queue', 'sqs']], [['workers', 'worker']], [['db', 'postgres']]],
    edges: [['lb', 'app'], ['app', 'queue', { timeoutMs: 500 }], ['queue', 'workers'], ['workers', 'db', { retries: 2 }]],
    entry: 'lb',
  },
  {
    id: 'cdn',
    title: 'CDN + object storage',
    blurb: 'Files served from the edge, with a bucket as the origin. For static sites and media.',
    columns: [[['cdn', 'cdn']], [['storage', 'objectStorage']]],
    edges: [['cdn', 'storage']],
    entry: 'cdn',
  },
];

/**
 * The current design plus the template, placed to the right of the clients and wired to them.
 * Ids are made unique so a template can be added next to existing parts.
 */
export function withTemplate(current: Design, t: Template): Design {
  const taken = new Set(current.nodes.map((n) => n.id));
  const rename = new Map<string, string>();
  for (const [id] of t.columns.flat()) {
    let next = id;
    for (let i = 2; taken.has(next); i++) next = `${id}-${i}`;
    taken.add(next);
    rename.set(id, next);
  }
  const built = design(
    t.columns.map((col) => col.map(([id, kind, cfg, label]) => [rename.get(id)!, kind, cfg, label] as NodeTuple)),
    t.edges.map(([a, b, cfg]) => [rename.get(a)!, rename.get(b)!, cfg] as EdgeTuple),
  );
  const client = current.nodes.find((n) => getComponent(n.kind).role === 'client');
  // The builder starts at x = 40 and centres single-node columns at y = 180; start one column right of the clients.
  const anchor = client?.position ?? { x: 40, y: 180 };
  const dx = anchor.x + 260 - 40;
  const dy = anchor.y - 180;
  const nodes = built.nodes.map((n) => ({ ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }));
  const extra: Design['nodes'] = [];
  let clientId = client?.id;
  if (!clientId) {
    clientId = taken.has('client') ? 'client-2' : 'client';
    extra.push({ id: clientId, kind: 'client', config: { ...getComponent('client').defaults }, position: anchor });
  }
  const entry = rename.get(t.entry)!;
  return {
    ...current,
    nodes: [...current.nodes, ...extra, ...nodes],
    edges: [...current.edges, ...built.edges, { id: `${clientId}->${entry}`, source: clientId, target: entry, config: { ...DEFAULT_EDGE_CONFIG } }],
  };
}
