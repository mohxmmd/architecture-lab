import { describe, expect, it } from 'vitest';
import { Rng } from '../engine/rng';
import { DEFAULT_CLOCKS, receiveBeforeSend, resolve, runClocks } from './clocks';
import { compareLevels, run, story } from './consistency';
import { assignModulo, assignRing, loadStats, movedFraction, SERVER_NAMES } from './hashring';
import { clocksAchieved, consistencyAchieved, LABS, lockAchieved, quorumAchieved, raftAchieved, transactionsAchieved } from './index';
import { DEFAULT_LOCK, runLock, type LockConfig } from './lock';
import { advanceQuorum, antiEntropy, createQuorum, quorumMatrix, readQuorum, setReplicaUp, writeQuorum } from './quorum';
import { clientWrite, crash, createRaft, currentLeader, heal, partition, restart, stepRaft } from './raft';
import { arrivals, DEFAULT_LIMIT, runAll, runLimiter } from './ratelimit';
import { runTx, type TxConfig } from './transactions';

describe('raft', () => {
  it('is deterministic for a seed', () => {
    const a = createRaft(5, 3);
    const b = createRaft(5, 3);
    stepRaft(a, 2000);
    stepRaft(b, 2000);
    expect(a.events).toEqual(b.events);
  });

  it('elects one leader, replaces a crashed one, and keeps committed writes', () => {
    const c = createRaft();
    stepRaft(c, 1000);
    const first = currentLeader(c)!;
    expect(first).toBeDefined();
    expect(clientWrite(c, first.id, 'a=1').ok).toBe(true);
    stepRaft(c, 300);
    expect(c.committed.some((e) => e.cmd === 'a=1')).toBe(true);
    crash(c, first.id);
    stepRaft(c, 1500);
    const second = currentLeader(c)!;
    expect(second.id).not.toBe(first.id);
    expect(second.term).toBeGreaterThan(first.term);
    // The committed write survived on the new leader.
    expect(second.log.some((e) => e.cmd === 'a=1')).toBe(true);
    expect(raftAchieved(c)).toEqual(expect.arrayContaining(['elect', 'replace']));
    expect(c.violations).toEqual([]);
  });

  it('cannot commit on the minority side, and discards that write after healing', () => {
    const c = createRaft();
    stepRaft(c, 1000);
    const old = currentLeader(c)!;
    const buddy = c.nodes.find((n) => n.id !== old.id)!;
    partition(c, [old.id, buddy.id]);
    clientWrite(c, old.id, 'lost');
    stepRaft(c, 1500);
    const fresh = c.nodes.find((n) => n.up && n.role === 'leader' && n.id !== old.id)!;
    expect(fresh).toBeDefined();
    clientWrite(c, fresh.id, 'kept');
    stepRaft(c, 400);
    expect(c.committed.some((e) => e.cmd === 'lost')).toBe(false);
    expect(c.committed.some((e) => e.cmd === 'kept')).toBe(true);
    heal(c);
    stepRaft(c, 1000);
    expect(c.nodes[old.id].role).toBe('follower');
    expect(c.nodes[old.id].log.some((e) => e.cmd === 'lost')).toBe(false);
    expect(c.nodes[old.id].log.some((e) => e.cmd === 'kept')).toBe(true);
    expect(raftAchieved(c)).toEqual(expect.arrayContaining(['minority', 'heal']));
    expect(c.violations).toEqual([]);
  });

  it('has no leader without a majority', () => {
    const c = createRaft();
    stepRaft(c, 1000);
    for (const id of [0, 1, 2]) crash(c, id);
    stepRaft(c, 3000);
    expect(currentLeader(c)).toBeUndefined();
    expect(raftAchieved(c)).toContain('no-quorum');
    for (const id of [0, 1, 2]) restart(c, id);
    stepRaft(c, 2000);
    expect(currentLeader(c)).toBeDefined();
  });

  it('never violates election or state-machine safety under random chaos', () => {
    for (const seed of [1, 2, 3, 4]) {
      const c = createRaft(5, seed, { electionMinMs: 150, electionMaxMs: 300, heartbeatMs: 50, latencyMinMs: 5, latencyMaxMs: 60, dropRate: 0.1 });
      const chaos = new Rng(seed * 97);
      for (let i = 0; i < 120; i++) {
        const r = chaos.next();
        const id = Math.floor(chaos.next() * 5);
        if (r < 0.1) crash(c, id);
        else if (r < 0.3) restart(c, id);
        else if (r < 0.4) partition(c, [id, (id + 1) % 5]);
        else if (r < 0.5) heal(c);
        else {
          const leader = currentLeader(c);
          if (leader) clientWrite(c, leader.id);
        }
        stepRaft(c, 100);
      }
      expect(c.violations).toEqual([]);
      // Every node's committed prefix matches the cluster-wide committed log.
      for (const n of c.nodes) {
        for (let i = 0; i < n.commitIndex; i++) expect(n.log[i]).toEqual(c.committed[i]);
      }
    }
  });
});

describe('quorum', () => {
  it('R + W > N never returns stale data; R + W <= N can', () => {
    const cells = quorumMatrix({ n: 3, failed: 0, lagMs: 200, gapMs: 50 });
    for (const c of cells) {
      if (c.r + c.w > 3) expect(c.staleRate).toBe(0);
    }
    expect(cells.find((c) => c.r === 1 && c.w === 1)!.staleRate).toBeGreaterThan(0.2);
  });

  it('loses write availability when W exceeds live replicas, and higher quorums are slower', () => {
    const cells = quorumMatrix({ n: 5, failed: 1, lagMs: 200, gapMs: 50 });
    expect(cells.find((c) => c.w === 5)!.writeAvailable).toBe(false);
    expect(cells.find((c) => c.w === 4)!.writeAvailable).toBe(true);
    const p99 = (r: number) => cells.find((c) => c.r === r && c.w === 1)!.readP99Ms;
    expect(p99(4)).toBeGreaterThan(p99(1));
  });

  it('completes every challenge', () => {
    const s = createQuorum({ n: 3, r: 1, w: 1, lagMs: 3000, readRepair: false });
    for (let i = 0; i < 6 && !s.facts.staleReads; i++) {
      writeQuorum(s);
      readQuorum(s);
    }
    s.config = { ...s.config, r: 2, w: 2 };
    writeQuorum(s);
    readQuorum(s);
    s.config = { ...s.config, w: 3 };
    setReplicaUp(s, 0, false);
    expect(writeQuorum(s)).toBe(false);
    s.config = { ...s.config, w: 2, r: 3, readRepair: true };
    writeQuorum(s);
    advanceQuorum(s, 10_000);
    setReplicaUp(s, 0, true);
    expect(readQuorum(s).stale).toBe(false);
    expect(s.replicas[0].version).toBe(s.latest.version);
    expect(quorumAchieved(s).sort()).toEqual(['fresh', 'repair', 'stale', 'unavailable']);
    antiEntropy(s);
  });
});

describe('consistent hashing', () => {
  const keys = 4000;
  it('moves about 1/(N+1) keys when adding a server, vs most keys with modulo', () => {
    const four = SERVER_NAMES.slice(0, 4);
    const five = SERVER_NAMES.slice(0, 5);
    const ring = movedFraction(assignRing(four, 100, keys), assignRing(five, 100, keys));
    const mod = movedFraction(assignModulo(four, keys), assignModulo(five, keys));
    expect(ring).toBeGreaterThan(0.1);
    expect(ring).toBeLessThan(0.3);
    expect(mod).toBeGreaterThan(0.7);
  });

  it('only moves the removed server\'s keys', () => {
    const before = assignRing(SERVER_NAMES.slice(0, 5), 50, keys);
    const after = assignRing(SERVER_NAMES.slice(0, 4), 50, keys);
    for (const [k, s] of before) if (s !== SERVER_NAMES[4]) expect(after.get(k)).toBe(s);
  });

  it('balances better with virtual nodes', () => {
    const s = SERVER_NAMES.slice(0, 4);
    const one = loadStats(s, assignRing(s, 1, keys)).maxOverAvg;
    const many = loadStats(s, assignRing(s, 200, keys)).maxOverAvg;
    expect(many).toBeLessThan(1.25);
    expect(one).toBeGreaterThan(many);
  });
});

describe('rate limiting', () => {
  const byAlgo = (pattern: Parameters<typeof runAll>[1]) => Object.fromEntries(runAll(DEFAULT_LIMIT, pattern).map((r) => [r.algo, r]));

  it('fixed window leaks ~2x at a boundary; the sliding algorithms do not', () => {
    const r = byAlgo('boundary');
    expect(r.fixed.maxInAnyWindow).toBeGreaterThanOrEqual(DEFAULT_LIMIT.limit * 1.8);
    expect(r.slidingLog.maxInAnyWindow).toBeLessThanOrEqual(DEFAULT_LIMIT.limit);
    expect(r.slidingCounter.maxInAnyWindow).toBeLessThanOrEqual(DEFAULT_LIMIT.limit * 1.2);
  });

  it('token bucket allows bursts; leaky bucket delays instead of rejecting; sliding log stores per-request state', () => {
    const r = byAlgo('bursty');
    expect(r.tokenBucket.allowed).toBeGreaterThan(r.slidingCounter.allowed * 0.9);
    expect(r.leakyBucket.avgDelayMs).toBeGreaterThan(100);
    expect(r.tokenBucket.avgDelayMs).toBe(0);
    expect(r.slidingLog.peakState).toBe(DEFAULT_LIMIT.limit);
  });

  it('allows nearly everything under the limit and caps sustained overload at the rate', () => {
    const steady = byAlgo('steady');
    const n = arrivals('steady', DEFAULT_LIMIT).length;
    // Random arrivals clump, so even at 80% of the limit a strict limiter rejects a few; a bucket absorbs them.
    expect(steady.slidingLog.allowed / n).toBeGreaterThan(0.9);
    expect(steady.tokenBucket.allowed).toBeGreaterThanOrEqual(steady.slidingLog.allowed);
    const over = runLimiter('tokenBucket', DEFAULT_LIMIT, arrivals('overload', DEFAULT_LIMIT));
    expect(over.allowed).toBeLessThanOrEqual(DEFAULT_LIMIT.limit * 5 + DEFAULT_LIMIT.burst);
  });
});

describe('session consistency', () => {
  it('shows all three anomalies under eventual consistency in the story', () => {
    const r = run(story(), 'eventual', 500);
    const kinds = new Set(r.map((x) => x.anomaly));
    expect(kinds).toEqual(new Set(['read-your-writes', 'causal', 'monotonic', 'stale', null]));
    expect(consistencyAchieved('eventual', r)).toContain('see-anomalies');
  });

  it('each guarantee removes its own anomaly; causal removes all three', () => {
    const anomalies = (level: Parameters<typeof run>[1]) => new Set(run(story(), level, 500).map((x) => x.anomaly).filter(Boolean));
    expect(anomalies('ryw').has('read-your-writes')).toBe(false);
    expect(anomalies('ryw').has('causal')).toBe(true);
    expect(anomalies('monotonic').has('monotonic')).toBe(false);
    expect(anomalies('causal')).toEqual(new Set(['stale']));
    expect(consistencyAchieved('ryw', run(story(), 'ryw', 500))).toContain('ryw-cheap');
    expect(consistencyAchieved('causal', run(story(), 'causal', 500))).toContain('causal');
    expect(consistencyAchieved('strong', run(story(), 'strong', 500))).toEqual([]);
  });

  it('trades primary load for anomalies across levels', () => {
    const s = Object.fromEntries(compareLevels(500).map((x) => [x.level, x]));
    expect(s.strong.primaryShare).toBe(1);
    expect(s.eventual.primaryShare).toBe(0);
    expect(s.causal.primaryShare).toBeLessThan(0.5);
    expect(s.causal.anomalies['read-your-writes'] + s.causal.anomalies.monotonic + s.causal.anomalies.causal).toBe(0);
    expect(s.eventual.anomalies.causal).toBeGreaterThan(0);
  });
});

describe('distributed lock', () => {
  const lock = (patch: Partial<LockConfig>) => {
    const cfg = { ...DEFAULT_LOCK, ...patch };
    return { cfg, run: runLock(cfg) };
  };

  it('is safe when the holder finishes inside its lease', () => {
    expect(lock({ pauseMs: 300 }).run.outcome).toBe('safe');
  });

  it('loses B\'s update when A pauses past its lease, even with a lease check after the pause window', () => {
    const a = lock({ pauseMs: 1500 });
    expect(a.run.outcome).toBe('corrupted');
    expect(a.run.finalValue).toBe("A's update");
    expect(lockAchieved(a.cfg, a.run)).toEqual(['corrupt']);
    const b = lock({ pauseMs: 1500, checkBeforeWrite: true, pauseAfterCheck: true });
    expect(b.run.outcome).toBe('corrupted');
    expect(lockAchieved(b.cfg, b.run)).toEqual(['check-not-enough']);
  });

  it('a check after the pause aborts, and fencing rejects the stale write', () => {
    expect(lock({ pauseMs: 1500, checkBeforeWrite: true, pauseAfterCheck: false }).run.outcome).toBe('aborted');
    const f = lock({ pauseMs: 1500, fencing: true });
    expect(f.run.outcome).toBe('fenced');
    expect(f.run.finalValue).toBe("B's update");
    expect(lockAchieved(f.cfg, f.run)).toEqual(['fenced']);
    // A longer lease only moves the problem: a longer pause still corrupts.
    expect(lock({ leaseMs: 5000, pauseMs: 6000 }).run.outcome).toBe('corrupted');
  });
});

describe('clocks', () => {
  it('with no skew, every strategy keeps the causally later write', () => {
    const ev = runClocks(DEFAULT_CLOCKS);
    for (const r of resolve(ev)) expect(r.kept).toEqual([2]);
    expect(receiveBeforeSend(ev)).toBe(false);
  });

  it('skew makes wall-clock LWW keep the older write; Lamport does not care', () => {
    const cfg = { ...DEFAULT_CLOCKS, skew: [0, -100, 0] as [number, number, number] };
    const ev = runClocks(cfg);
    const r = Object.fromEntries(resolve(ev).map((x) => [x.strategy, x]));
    expect(r.wall.kept).toEqual([1]);
    expect(r.wall.causalViolation).toBe(true);
    expect(r.lamport.kept).toEqual([2]);
    expect(receiveBeforeSend(ev)).toBe(true);
    expect(clocksAchieved(cfg, ev).sort()).toEqual(['recv-before-send', 'skew-loss']);
  });

  it('only vector clocks keep both concurrent writes', () => {
    const cfg = { ...DEFAULT_CLOCKS, concurrent: true };
    const ev = runClocks(cfg);
    const r = Object.fromEntries(resolve(ev).map((x) => [x.strategy, x]));
    expect(r.vector.kept.sort()).toEqual([2, 3]);
    expect(r.lamport.kept).toHaveLength(1);
    expect(r.lamport.lost).toHaveLength(1);
    expect(clocksAchieved(cfg, ev)).toContain('concurrent');
  });
});

describe('two-phase commit vs saga', () => {
  const tx = (patch: Partial<TxConfig>) => {
    const cfg: TxConfig = { mode: '2pc', failure: 'none', recoveryMs: 3000, ...patch };
    return { cfg, run: runTx(cfg) };
  };
  const states = (r: ReturnType<typeof runTx>) => new Set(Object.values(r.final));

  it('both place the order on the happy path; 2PC holds locks longer, the saga exposes partial state', () => {
    const a = tx({}).run;
    const b = tx({ mode: 'saga' }).run;
    expect(a.outcome).toBe('order placed');
    expect(b.outcome).toBe('order placed');
    expect(states(a)).toEqual(new Set(['committed']));
    expect(a.inconsistentMs).toBe(0);
    expect(b.inconsistentMs).toBeGreaterThan(0);
    expect(a.lockMs).toBeGreaterThan(b.lockMs);
  });

  it('every failure ends all-or-nothing in both modes', () => {
    for (const failure of ['inventory-rejects', 'coordinator-crash', 'shipping-timeout'] as const) {
      for (const mode of ['2pc', 'saga'] as const) {
        const r = tx({ mode, failure }).run;
        const st = states(r);
        if (r.outcome === 'order placed') expect(st).toEqual(new Set(['committed']));
        else expect(st.has('committed')).toBe(false);
      }
    }
  });

  it('a coordinator crash blocks 2PC participants; the saga resumes from its log and compensates on failure', () => {
    const blocked = tx({ failure: 'coordinator-crash' });
    expect(blocked.run.blockedMs).toBeGreaterThan(3 * 2900);
    expect(transactionsAchieved(blocked.cfg, blocked.run)).toEqual(['blocking']);
    const resumed = tx({ mode: 'saga', failure: 'coordinator-crash' }).run;
    expect(resumed.outcome).toBe('order placed');
    expect(resumed.blockedMs).toBe(0);
    const comp = tx({ mode: 'saga', failure: 'inventory-rejects' });
    expect(comp.run.final.Payment).toBe('compensated');
    expect(transactionsAchieved(comp.cfg, comp.run)).toEqual(['compensate']);
  });
});

describe('lab registry', () => {
  it('has unique ids, at least one challenge each, and exactly one correct option per quiz', () => {
    expect(new Set(LABS.map((l) => l.id)).size).toBe(LABS.length);
    for (const lab of LABS) {
      expect(lab.challenges.length).toBeGreaterThan(0);
      for (const ch of lab.challenges) {
        if (ch.quiz) expect(ch.quiz.options.filter((o) => o.correct).length).toBe(1);
      }
    }
  });
});
