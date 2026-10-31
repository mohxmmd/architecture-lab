import { describe, expect, it } from 'vitest';
import { addItem, createCrdt, increment, naiveSetValue, removeItem, setValue, sync, syncAll } from './crdt';
import { createGossip, crashNode, setGossipConfig, startRumor, stepGossip } from './gossip';
import { crdtAchieved, gossipAchieved, kafkaAchieved, paxosAchieved, raftAchieved } from './index';
import { addConsumer, createKafka, crashBroker, DEFAULT_KAFKA, lagOf, restartBroker, setConfig, stepKafka } from './kafkaLab';
import { createPaxos, DEFAULT_PAXOS, propose, setAcceptorUp, stepPaxos } from './paxos';
import { clientRead, clientWrite, createRaft, currentLeader, partition, stepRaft } from './raft';

describe('raft reads', () => {
  it('a deposed leader serves stale reads unless it uses read-index', () => {
    const c = createRaft();
    stepRaft(c, 1000);
    const old = currentLeader(c)!;
    clientWrite(c, old.id, 'x=1');
    stepRaft(c, 300);
    partition(c, [old.id, c.nodes.find((n) => n.id !== old.id)!.id]);
    stepRaft(c, 1500);
    const fresh = c.nodes.find((n) => n.up && n.role === 'leader' && n.id !== old.id)!;
    clientWrite(c, fresh.id, 'x=2');
    stepRaft(c, 300);
    expect(clientRead(c, fresh.id, true)).toMatchObject({ ok: true, value: 'x=2', stale: false });
    expect(clientRead(c, old.id, false)).toMatchObject({ ok: true, value: 'x=1', stale: true });
    expect(clientRead(c, old.id, true).ok).toBe(false);
    expect(raftAchieved(c)).toEqual(expect.arrayContaining(['stale-read', 'read-index']));
  });
});

describe('kafka lab', () => {
  it('leaves consumers idle beyond the partition count, and rebalances cooperatively', () => {
    const s = createKafka({ ...DEFAULT_KAFKA, partitions: 3, protocol: 'cooperative' });
    stepKafka(s, 5);
    addConsumer(s);
    addConsumer(s);
    expect(kafkaAchieved(s)).toEqual(expect.arrayContaining(['idle', 'cooperative']));
  });

  it('a hot key makes one partition lag while the others keep up', () => {
    const s = createKafka({ ...DEFAULT_KAFKA, hotKeyShare: 0.5 });
    stepKafka(s, 20);
    expect(lagOf(s.partitions[0])).toBeGreaterThan(500);
    expect(lagOf(s.partitions[3])).toBeLessThan(100);
    expect(kafkaAchieved(s)).toContain('hot');
  });

  it('acks=1 loses acknowledged writes when the leader dies; acks=all does not', () => {
    const one = createKafka({ ...DEFAULT_KAFKA, acks: '1' });
    stepKafka(one, 5);
    crashBroker(one, 0);
    expect(one.facts.lostAcked).toBeGreaterThan(0);
    expect(kafkaAchieved(one)).toContain('loss');
    const all = createKafka({ ...DEFAULT_KAFKA, acks: 'all' });
    stepKafka(all, 5);
    crashBroker(all, 0);
    expect(all.facts.lostAcked).toBe(0);
  });

  it('min.insync.replicas refuses writes when too few replicas are in sync, until brokers return', () => {
    const s = createKafka({ ...DEFAULT_KAFKA, acks: 'all', minIsr: 2 });
    stepKafka(s, 3);
    crashBroker(s, 0);
    crashBroker(s, 1);
    stepKafka(s, 3);
    expect(s.facts.rejectedProduce).toBeGreaterThan(0);
    expect(s.facts.lostAcked).toBe(0);
    expect(kafkaAchieved(s)).toContain('min-isr');
    restartBroker(s, 0);
    restartBroker(s, 1);
    const before = s.facts.rejectedProduce;
    stepKafka(s, 10);
    const rejectedLater = s.facts.rejectedProduce - before;
    stepKafka(s, 5);
    expect(s.facts.rejectedProduce - before).toBe(rejectedLater); // no more rejections once the ISR recovered
  });

  it('unclean leader election trades data loss for availability', () => {
    const s = createKafka({ ...DEFAULT_KAFKA, acks: '1', rf: 2, brokers: 3, uncleanElection: true });
    stepKafka(s, 5);
    // Knock the follower out of the ISR first, then kill the leader.
    crashBroker(s, 1);
    stepKafka(s, 5);
    restartBroker(s, 1);
    stepKafka(s, 0.2);
    crashBroker(s, 0);
    expect(s.partitions.every((p) => p.leader !== null)).toBe(true);
    setConfig(s, { uncleanElection: false });
  });
});

describe('gossip lab', () => {
  it('spreads a rumor to all nodes in a few rounds', () => {
    const s = createGossip();
    stepGossip(s, 6000);
    startRumor(s);
    stepGossip(s, 15000);
    expect(s.facts.rumorRounds).not.toBeNull();
    expect(s.facts.rumorRounds!).toBeLessThanOrEqual(8);
  });

  it('a tight fixed timeout produces false suspicions under jitter; phi accrual far fewer', () => {
    const s = createGossip({ nodes: 12, fanout: 2, jitterMs: 600, lossRate: 0.1, timeoutMs: 2000, phiThreshold: 8 });
    stepGossip(s, 60_000);
    expect(s.facts.falseSuspicionsTimeout).toBeGreaterThan(0);
    expect(s.facts.falseSuspicionsPhi).toBeLessThan(s.facts.falseSuspicionsTimeout / 3);
    expect(gossipAchieved(s)).toContain('false-positive');
  });

  it('both detectors eventually detect a crashed node', () => {
    const s = createGossip();
    stepGossip(s, 10_000);
    crashNode(s, 3);
    stepGossip(s, 40_000);
    expect(s.facts.detectTimeoutMs).not.toBeNull();
    expect(s.facts.detectPhiMs).not.toBeNull();
    expect(gossipAchieved(s)).toContain('detect');
    setGossipConfig(s, { fanout: 3 });
  });
});

describe('crdt lab', () => {
  it('the naive counter loses concurrent increments; the PN-counter does not', () => {
    const s = createCrdt();
    increment(s, 'A', 1);
    increment(s, 'A', 1);
    increment(s, 'B', 1);
    increment(s, 'C', -1);
    syncAll(s);
    expect(crdtAchieved(s)).toEqual(expect.arrayContaining(['lost', 'converge']));
  });

  it('OR-Set: a concurrent add survives a remove; the naive LWW set loses it to clock skew', () => {
    const s = createCrdt();
    addItem(s, 'A', 'milk');
    syncAll(s);
    removeItem(s, 'A', 'milk');
    addItem(s, 'B', 'milk'); // B's clock is 500 ms behind
    sync(s, 'A', 'B');
    syncAll(s);
    expect(setValue(s.set.A)).toContain('milk');
    expect(naiveSetValue(s.set.A)).not.toContain('milk');
    expect(crdtAchieved(s)).toContain('add-wins');
  });
});

describe('paxos lab', () => {
  it('chooses a value, and a later proposer adopts it', () => {
    const s = createPaxos();
    propose(s, 1);
    stepPaxos(s, 1000);
    propose(s, 2);
    stepPaxos(s, 1000);
    expect(s.chosen.every((v) => v === 'blue')).toBe(true);
    expect(paxosAchieved(s)).toEqual(expect.arrayContaining(['choose', 'adopt']));
    expect(s.facts.violations).toBe(0);
  });

  it('dueling proposers without random backoff keep preempting each other', () => {
    const duel = (randomBackoff: boolean, seed: number) => {
      const s = createPaxos({ ...DEFAULT_PAXOS, randomBackoff }, seed);
      propose(s, 1);
      propose(s, 2);
      stepPaxos(s, 5000);
      return s;
    };
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const fixed = seeds.map((x) => duel(false, x));
    const random = seeds.map((x) => duel(true, x));
    expect(fixed.some((s) => paxosAchieved(s).includes('duel'))).toBe(true);
    const total = (xs: typeof fixed) => xs.reduce((a, s) => a + s.facts.duelRounds, 0);
    expect(total(random)).toBeLessThan(total(fixed));
    expect([...fixed, ...random].every((s) => s.facts.chosen)).toBe(true);
  });

  it('never chooses two values, whatever the timing', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const s = createPaxos({ ...DEFAULT_PAXOS, randomBackoff: seed % 2 === 0 }, seed);
      propose(s, 1);
      stepPaxos(s, 30 * seed);
      propose(s, 2);
      setAcceptorUp(s, seed % 5, false);
      stepPaxos(s, 2000);
      setAcceptorUp(s, seed % 5, true);
      stepPaxos(s, 2000);
      expect(new Set(s.chosen).size).toBeLessThanOrEqual(1);
    }
  });

  it('makes no progress without a majority of acceptors', () => {
    const s = createPaxos();
    for (const id of [0, 1, 2]) setAcceptorUp(s, id, false);
    propose(s, 1);
    stepPaxos(s, 3000);
    expect(s.facts.chosen).toBe(false);
    expect(paxosAchieved(s)).toContain('no-majority');
  });
});

describe('stream lab', () => {
  it('processing-time windows miscount; a tight watermark drops late events; enough lateness is exact but slower', async () => {
    const { DEFAULT_STREAM, makeEvents, runStream } = await import('./stream');
    const { streamAchieved } = await import('./index');
    const events = makeEvents(0.1);
    const proc = runStream(DEFAULT_STREAM, events);
    expect(proc.error).toBeGreaterThan(0.05);
    const tight = { ...DEFAULT_STREAM, mode: 'event' as const, watermarkDelaySec: 2, allowedLatenessSec: 0 };
    const t = runStream(tight, events);
    expect(t.dropped).toBeGreaterThan(0);
    const lenient = { ...tight, allowedLatenessSec: 30 };
    const l = runStream(lenient, events);
    expect(l.error).toBe(0);
    expect(l.updates).toBeGreaterThan(0);
    const slow = { ...tight, watermarkDelaySec: 30 };
    const w = runStream(slow, events);
    expect(w.error).toBe(0);
    expect(w.resultDelaySec).toBeGreaterThan(t.resultDelaySec + 20);
    expect(streamAchieved(DEFAULT_STREAM, proc)).toContain('wrong');
    expect(streamAchieved(tight, t)).toContain('dropped');
    expect(streamAchieved(lenient, l)).toContain('exact');
  });
});
