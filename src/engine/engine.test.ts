import { getComponent } from '../catalog';
import { design } from '../scenarios/builder';
import { urlShortener } from '../scenarios/urlShortener';
import { evaluate } from './evaluate';
import { Simulator } from './simulator';
import type { Design, RequestType, SimFrame } from './types';

const types: RequestType[] = [
  { id: 'read', label: 'read', share: 0.9, cls: 'read', reqKB: 0.5, respKB: 1, cacheable: true },
  { id: 'write', label: 'write', share: 0.1, cls: 'write', reqKB: 1, respKB: 0.5 },
];
const ctx = { clientRttMs: 30, workingSetGB: 10, storageGB: 100, concurrentConnections: 0, avgRps: 1000 };

function run(d: Design, rps: number | ((t: number) => number), seconds: number, setup?: (s: Simulator) => void, seed = 1): SimFrame[] {
  const sim = new Simulator({ design: d, types, traffic: typeof rps === 'number' ? () => rps : rps, scenario: ctx, registry: getComponent, seed });
  setup?.(sim);
  const frames: SimFrame[] = [];
  for (let i = 0; i < seconds * 10; i++) frames.push(sim.step());
  return frames;
}
const last = (f: SimFrame[]) => f[f.length - 1];

const basic = (appCfg = {}, dbCfg = {}, edge = {}) =>
  design([[['c', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', appCfg]], [['db', 'postgres', dbCfg]]], [['c', 'lb'], ['lb', 'app'], ['app', 'db', edge]]);

describe('simulator', () => {
  test('is deterministic for the same seed', () => {
    const a = run(basic(), 2000, 5);
    const b = run(basic(), 2000, 5);
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
  });

  test('healthy at low load, saturates and drops when demand exceeds capacity', () => {
    const ok = last(run(basic({ instances: 4 }), 2000, 10));
    expect(ok.errorRate).toBeLessThan(0.001);
    expect(ok.nodes.db.health).toBe('healthy');
    const over = last(run(basic({ instances: 20 }), 30_000, 15));
    expect(over.nodes.db.utilization).toBeGreaterThanOrEqual(0.99); // upstream thread pools apply backpressure
    expect(over.errorRate).toBeGreaterThan(0.2);
    expect(over.p99).toBeGreaterThan(ok.p99 * 3);
  });

  test('a cache in front of the DB absorbs reads', () => {
    const d = design(
      [[['c', 'client']], [['app', 'appServer', { instances: 10 }]], [['r', 'redis', { memoryGB: 16 }], ['db', 'postgres']]],
      [['c', 'app'], ['app', 'r'], ['app', 'db']],
    );
    const f = last(run(d, 20_000, 10));
    expect(f.errorRate).toBeLessThan(0.001);
    expect(f.nodes.db.inRps).toBeLessThan(20_000 * 0.2);
  });

  test('connection pool exhaustion: instances × pool > max_connections fails requests', () => {
    const f = last(run(basic({ instances: 10, dbPoolSize: 100 }, { maxConnections: 500 }), 1000, 5));
    expect(f.nodes.db.events).toContain('TOO_MANY_CLIENTS');
    expect(f.errorRate).toBeGreaterThan(0.3);
    const pooled = last(run(basic({ instances: 10, dbPoolSize: 100 }, { maxConnections: 500, pooler: true }), 1000, 5));
    expect(pooled.errorRate).toBeLessThan(0.001);
  });

  test('retries without backoff amplify load on a struggling dependency; a breaker sheds it', () => {
    const slow = (s: Simulator) => s.injectFailure('slow', 'db', { factor: 30, capacity: 0.5 }, 0);
    const noRetry = last(run(basic({ instances: 10 }, {}, { timeoutMs: 200 }), 3000, 10, slow));
    const retry = last(run(basic({ instances: 10 }, {}, { timeoutMs: 200, retries: 3, backoff: 'none' }), 3000, 10, slow));
    expect(retry.nodes.db.inRps).toBeGreaterThan(noRetry.nodes.db.inRps * 1.3);
    const breaker = last(run(basic({ instances: 10 }, {}, { timeoutMs: 200, retries: 3, backoff: 'none', circuitBreaker: true }), 3000, 10, slow));
    expect(breaker.nodes.db.inRps).toBeLessThan(retry.nodes.db.inRps);
  });

  test('kafka lag grows when consumers are slower than producers', () => {
    const asyncTypes: RequestType[] = [{ id: 'job', label: 'job', share: 1, cls: 'write', reqKB: 1, respKB: 0.1, asyncOk: true }];
    const d = design(
      [[['c', 'client']], [['app', 'appServer', { instances: 4 }]], [['k', 'kafka', { partitions: 2 }]], [['w', 'worker', { instances: 8 }]], [['db', 'postgres', { size: 'xlarge' }]]],
      [['c', 'app'], ['app', 'k'], ['k', 'w'], ['w', 'db']],
    );
    const sim = new Simulator({ design: d, types: asyncTypes, traffic: () => 8000, scenario: ctx, registry: getComponent });
    let f = sim.step();
    for (let i = 0; i < 300; i++) f = sim.step();
    const lag1 = f.nodes.k.extra.lag;
    for (let i = 0; i < 100; i++) f = sim.step();
    expect(f.nodes.k.extra.lag).toBeGreaterThan(lag1);
    expect(f.errorRate).toBeLessThan(0.001); // the API stays healthy: the queue absorbs it
  });

  test('a down node with no redundancy fails requests; LB health checks route around a dead instance', () => {
    const f = last(run(basic({ instances: 1 }), 500, 5, (s) => s.injectFailure('node_down', 'app', {}, 0)));
    expect(f.errorRate).toBeGreaterThan(0.99);
    const redundant = last(run(basic({ instances: 4 }), 500, 5, (s) => s.injectFailure('node_down', 'app', {}, 0)));
    expect(redundant.errorRate).toBeLessThan(0.01);
  });
});

describe('lessons', () => {
  test('url shortener: removing request coalescing makes the stampede incident fail', () => {
    const ref = urlShortener.referenceSolution;
    const noCoalesce: Design = { ...ref, nodes: ref.nodes.map((n) => (n.kind === 'redis' ? { ...n, config: { ...n.config, coalescing: false } } : n)) };
    const r = evaluate(noCoalesce, urlShortener, getComponent, { capacitySearch: false });
    expect(r.passed).toBe(false);
  });
});
