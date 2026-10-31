import { describe, expect, it } from 'vitest';
import { Simulator } from '../engine/simulator';
import type { Design, RequestType, SimFrame } from '../engine/types';
import { design } from '../scenarios/builder';
import { canConnect, getComponent } from './index';

const ctx = { clientRttMs: 20, workingSetGB: 32, storageGB: 1000, concurrentConnections: 0, avgRps: 0 };

function run(d: Design, types: RequestType[], rps: number, seconds = 30, inject?: (sim: Simulator) => void): { last: SimFrame; frames: SimFrame[]; sim: Simulator } {
  const sim = new Simulator({ design: d, types, traffic: () => rps, scenario: ctx, registry: getComponent, seed: 3, samples: 60 });
  inject?.(sim);
  const frames: SimFrame[] = [];
  for (let i = 0; i < seconds * 10; i++) frames.push(sim.step());
  return { last: frames[frames.length - 1], frames, sim };
}

const read: RequestType = { id: 'read', label: 'read', share: 1, cls: 'read', reqKB: 0.5, respKB: 1, cacheable: true };
const write: RequestType = { id: 'write', label: 'write', share: 1, cls: 'write', reqKB: 0.5, respKB: 0.2 };

describe('memcached', () => {
  const build = (hashing: string) =>
    design([[['client', 'client']], [['app', 'appServer', { instances: 20 }]], [['mc', 'memcached', { shards: 4, memoryGB: 16, hashing }], ['db', 'postgres', { size: 'large', readReplicas: 2 }]]], [
      ['client', 'app'],
      ['app', 'mc'],
      ['app', 'db'],
    ]);
  it('loses a quarter of the keys with consistent hashing, almost all with mod N', () => {
    const hit = (hashing: string) => run(build(hashing), [read], 20_000, 8, (s) => s.injectFailure('node_down', 'mc', {}, 0)).last.nodes.mc.extra.hitRatio;
    const healthy = run(build('consistent'), [read], 20_000, 8).last.nodes.mc.extra.hitRatio;
    expect(hit('consistent')).toBeGreaterThan(healthy * 0.7);
    expect(hit('modulo')).toBeLessThan(healthy * 0.4);
  });
});

describe('cassandra', () => {
  const build = (consistency: string, nodes = 6) => design([[['client', 'client']], [['app', 'appServer', { instances: 40 }]], [['cas', 'cassandra', { nodes, replicationFactor: 3, consistency }]]], [['client', 'app'], ['app', 'cas']]);
  it('survives a node loss at QUORUM but not at ALL', () => {
    const err = (cl: string) => run(build(cl), [write], 10_000, 10, (s) => s.injectFailure('node_down', 'cas', {}, 0)).last.errorRate;
    expect(err('quorum')).toBeLessThan(0.01);
    expect(err('all')).toBeGreaterThan(0.3);
  });
  it('scales writes with nodes and reads stale data only at ONE', () => {
    expect(run(build('quorum', 3), [write], 40_000, 10).last.errorRate).toBeGreaterThan(0.2);
    expect(run(build('quorum', 12), [write], 40_000, 10).last.errorRate).toBeLessThan(0.01);
    expect(run(build('one'), [read], 5000, 5).last.staleReadRate).toBeGreaterThan(0);
    expect(run(build('quorum'), [read], 5000, 5).last.staleReadRate).toBe(0);
  });
});

describe('dynamodb', () => {
  const build = (cfg: Record<string, string | number>) => design([[['client', 'client']], [['app', 'appServer', { instances: 20 }]], [['ddb', 'dynamodb', cfg]]], [['client', 'app'], ['app', 'ddb']]);
  it('throttles one hot partition key even on demand', () => {
    const hot: RequestType = { ...write, hotKeyShare: 0.5, fineHotKeyShare: 0.5 };
    expect(run(build({ mode: 'on_demand' }), [write], 8000, 5).last.errorRate).toBeLessThan(0.01);
    expect(run(build({ mode: 'on_demand' }), [hot], 8000, 5).last.errorRate).toBeGreaterThan(0.3);
  });
  it('throttles above provisioned capacity', () => {
    expect(run(build({ mode: 'provisioned', wcu: 2000, rcu: 1000 }), [write], 4000, 5).last.errorRate).toBeGreaterThan(0.3);
  });
});

describe('elasticsearch', () => {
  const search: RequestType = { id: 'search', label: 'search', share: 1, cls: 'read', reqKB: 0.3, respKB: 4, search: true, searchCost: 30 };
  it('takes search load off the database', () => {
    const noEs = design([[['client', 'client']], [['app', 'appServer', { instances: 10 }]], [['db', 'postgres', { size: 'large' }]]], [['client', 'app'], ['app', 'db']]);
    const withEs = design([[['client', 'client']], [['app', 'appServer', { instances: 10 }]], [['db', 'postgres', { size: 'large' }], ['es', 'elasticsearch', { dataNodes: 3 }]]], [
      ['client', 'app'],
      ['app', 'db'],
      ['app', 'es'],
    ]);
    expect(run(noEs, [search], 2000, 10).last.errorRate).toBeGreaterThan(0.3);
    const es = run(withEs, [search], 2000, 10).last;
    expect(es.errorRate).toBeLessThan(0.01);
    expect(es.nodes.db.inRps).toBe(0);
  });
});

describe('sqs', () => {
  const job: RequestType = { id: 'job', label: 'job', share: 1, cls: 'write', reqKB: 1, respKB: 0.2, asyncOk: true, external: true, sideEffect: true };
  const build = (queueType: string, workers: number) =>
    design([[['client', 'client']], [['app', 'appServer', { instances: 4 }]], [['q', 'sqs', { queueType }]], [['w', 'worker', { instances: workers, concurrency: 200 }]], [['ext', 'externalService', { capacityRps: 1e6, latencyMs: 50 }]]], [
      ['client', 'app'],
      ['app', 'q'],
      ['q', 'w'],
      ['w', 'ext'],
    ]);
  it('drains with enough competing consumers and lags without', () => {
    expect(run(build('standard', 10), [job], 4000, 20).last.asyncDelaySec).toBeLessThan(5);
    expect(run(build('standard', 1), [job], 4000, 20).last.asyncDelaySec).toBeGreaterThan(5);
  });
  it('FIFO caps throughput; standard can duplicate side effects', () => {
    expect(run(build('fifo', 10), [job], 6000, 5).last.errorRate).toBeGreaterThan(0.3);
    expect(run(build('standard', 10), [job], 4000, 10).last.duplicatesPerSec).toBeGreaterThan(0);
  });
});

describe('dns failover', () => {
  const build = (healthChecks: boolean) =>
    design(
      [[['client', 'client']], [['dns', 'dns', { routing: 'failover', ttlSec: 30, healthChecks }]], [['lbA', 'loadBalancer', { nodes: 1 }], ['lbB', 'loadBalancer', { nodes: 1 }]], [['appA', 'appServer', { instances: 6 }], ['appB', 'appServer', { instances: 6 }]], [['ddb', 'dynamodb']]],
      [['client', 'dns'], ['dns', 'lbA'], ['dns', 'lbB'], ['lbA', 'appA'], ['lbB', 'appB'], ['appA', 'ddb'], ['appB', 'ddb']],
    );
  it('sends everything to the primary while healthy', () => {
    const f = run(build(true), [read], 5000, 5).last;
    expect(f.nodes.lbB.inRps).toBe(0);
  });
  it('moves traffic to the standby after detection plus TTL, and never without health checks', () => {
    const down = (s: Simulator) => s.injectFailure('node_down', 'lbA', {}, 0);
    const on = run(build(true), [read], 5000, 90, down);
    expect(on.frames[200].errorRate).toBeGreaterThan(0.9); // 20 s: not detected yet
    expect(on.last.errorRate).toBeLessThan(0.01);
    expect(run(build(false), [read], 5000, 90, down).last.errorRate).toBeGreaterThan(0.9);
  });
});

describe('waf', () => {
  const bot: RequestType = { id: 'bot', label: 'bot', share: 2, cls: 'read', reqKB: 0.5, respKB: 1, malicious: true };
  const build = (cfg: Record<string, boolean>) => design([[['client', 'client']], [['waf', 'waf', cfg]], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres', { size: 'large' }]]], [['client', 'waf'], ['waf', 'app'], ['app', 'db']]);
  it('blocks most attack traffic with bot control, at the price of false positives', () => {
    const light = run(build({ managedRules: true, botControl: false }), [{ ...read, cacheable: false }, bot], 2000, 5).last;
    const strict = run(build({ managedRules: true, botControl: true }), [{ ...read, cacheable: false }, bot], 2000, 5).last;
    expect(strict.nodes.app.inRps).toBeLessThan(light.nodes.app.inRps);
    expect(strict.errorRate).toBeGreaterThan(light.errorRate);
  });
});

describe('coordination and ids', () => {
  const lockType: RequestType = { ...write, needsLock: true, needsId: true };
  it('routes locks to the coordination service and ids to the id generator', () => {
    const d = design([[['client', 'client']], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres'], ['zk', 'zookeeper', { nodes: 3 }], ['ids', 'idGenerator']]], [
      ['client', 'app'],
      ['app', 'db'],
      ['app', 'zk'],
      ['app', 'ids'],
    ]);
    const f = run(d, [lockType], 1000, 5).last;
    expect(f.nodes.zk.inRps).toBeCloseTo(2000, -2);
    expect(f.nodes.ids.inRps).toBeCloseTo(1000, -2);
  });
  it('a two-node ensemble loses its majority when one node dies', () => {
    const d = (nodes: number) => design([[['client', 'client']], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres'], ['zk', 'zookeeper', { nodes }]]], [['client', 'app'], ['app', 'db'], ['app', 'zk']]);
    const kill = (s: Simulator) => s.injectFailure('node_down', 'zk', {}, 0);
    expect(run(d(2), [lockType], 500, 10, kill).last.errorRate).toBeGreaterThan(0.9);
    expect(run(d(3), [lockType], 500, 10, kill).last.errorRate).toBeLessThan(0.01);
  });
});

describe('connections', () => {
  it('allows the new edges', () => {
    expect(canConnect('client', 'dns')).toBe(true);
    expect(canConnect('dns', 'waf')).toBe(true);
    expect(canConnect('waf', 'loadBalancer')).toBe(true);
    expect(canConnect('appServer', 'elasticsearch')).toBe(true);
    expect(canConnect('sqs', 'worker')).toBe(true);
    expect(canConnect('elasticsearch', 'postgres')).toBe(false);
  });
});

describe('regions', () => {
  const users = { 'us-east': 0.5, 'eu-west': 0.5 };
  const runCtx = (d: Design, inject?: (sim: Simulator) => void, seconds = 15) => {
    const sim = new Simulator({ design: d, types: [read], traffic: () => 4000, scenario: { ...ctx, userRegions: users }, registry: getComponent, seed: 3, samples: 200 });
    inject?.(sim);
    let f = sim.step();
    for (let i = 0; i < seconds * 10; i++) f = sim.step();
    return f;
  };
  const single = design([[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 4 }]], [['db', 'dynamodb']]], [['client', 'lb'], ['lb', 'app'], ['app', 'db']]);
  const dual = design(
    [[['client', 'client']], [['dns', 'dns', { routing: 'latency', ttlSec: 20, healthChecks: true }]], [['lbA', 'loadBalancer', {}, 'A', 'us-east'], ['lbB', 'loadBalancer', {}, 'B', 'eu-west']], [['appA', 'appServer', { instances: 4 }, 'A', 'us-east'], ['appB', 'appServer', { instances: 4 }, 'B', 'eu-west']], [['db', 'dynamodb', { globalTable: true }]]],
    [['client', 'dns'], ['dns', 'lbA'], ['dns', 'lbB'], ['lbA', 'appA'], ['lbB', 'appB'], ['appA', 'db'], ['appB', 'db']],
  );
  it('remote users pay the cross-region round trip; latency routing removes it', () => {
    expect(runCtx(single).p99 - runCtx(dual).p99).toBeGreaterThan(50);
  });
  it('a region outage takes down its nodes, not global ones, and latency routing fails over', () => {
    // Detection (~30 s) + TTL (20 s) before every user has moved.
    const f = runCtx(dual, (s) => s.injectFailure('region_outage', 'us-east', {}, 0), 70);
    expect(f.nodes.appA.health).toBe('down');
    expect(f.nodes.db.health).not.toBe('down');
    expect(f.errorRate).toBeLessThan(0.05);
  });
  it('node → node calls across regions add the RTT', () => {
    const cross = design([[['client', 'client']], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres', { size: 'large' }, 'DB', 'eu-west']]], [['client', 'app'], ['app', 'db']]);
    const local = design([[['client', 'client']], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres', { size: 'large' }]]], [['client', 'app'], ['app', 'db']]);
    const p = (d: Design) => run(d, [{ ...read, cacheable: false }], 2000, 5).last.p50;
    expect(p(cross) - p(local)).toBeGreaterThan(60);
  });
});

describe('kubernetes runtime', () => {
  const app = (cfg: Record<string, string | number | boolean>) => design([[['client', 'client']], [['app', 'appServer', { instances: 6, ...cfg }]], [['db', 'dynamodb']]], [['client', 'app'], ['app', 'db']]);
  it('memory limits turn a leak into OOMKill restarts instead of a collapse', () => {
    const leak = (s: Simulator) => s.injectFailure('memory_leak', 'app', { rate: 3, offsetSec: 120 }, 0);
    const vm = run(app({ runtime: 'vm' }), [{ ...read, cacheable: false }], 8000, 20, leak).last;
    const k8s = run(app({ runtime: 'k8s', memoryLimits: true }), [{ ...read, cacheable: false }], 8000, 20, leak).last;
    expect(k8s.errorRate).toBeLessThan(vm.errorRate);
    expect(k8s.nodes.app.events).toContain('OOMKILLED');
  });
  it('k8s pods autoscale faster than VMs', () => {
    const until = (runtime: string) => {
      const frames = run(app({ runtime, instances: 2, autoscale: true, maxInstances: 20 }), [{ ...read, cacheable: false }], 9000, 60).frames;
      return frames.findIndex((f) => f.nodes.app.instances > 2) / 10;
    };
    expect(until('k8s')).toBeLessThan(until('vm'));
  });
});

describe('cloud catalogs', () => {
  it('changes prices per provider but not behavior', () => {
    const d = design([[['client', 'client']], [['app', 'appServer', { instances: 6 }]], [['db', 'dynamodb']]], [['client', 'app'], ['app', 'db']]);
    const withCloud = (cloud: 'generic' | 'azure') => run({ ...d, platform: { ...d.platform, cloud } }, [read], 2000, 5);
    const a = withCloud('generic');
    const b = withCloud('azure');
    expect(a.last.errorRate).toBe(b.last.errorRate);
    expect(b.last.costPerMonth).toBeGreaterThan(a.last.costPerMonth);
  });
});
