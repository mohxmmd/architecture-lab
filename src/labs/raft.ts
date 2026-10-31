import { Rng } from '../engine/rng';

/**
 * Raft leader election and log replication as a small discrete-event simulation.
 * Time is in ms of simulated time and only moves through stepRaft(). Messages take
 * a random network delay, can be dropped, and never cross a partition.
 */

export type RaftRole = 'follower' | 'candidate' | 'leader';

export interface LogEntry {
  term: number;
  cmd: string;
}

export interface RaftNode {
  id: number;
  up: boolean;
  role: RaftRole;
  // Persistent state (survives a crash).
  term: number;
  votedFor: number | null;
  log: LogEntry[];
  // Volatile state (lost on a crash).
  commitIndex: number; // number of committed entries
  electionDeadline: number;
  electionStartedAt: number;
  votes: number[];
  leaderId: number | null;
  nextIndex: number[];
  matchIndex: number[];
  heartbeatDue: number;
}

export type RaftMsg =
  | { kind: 'RequestVote'; term: number; lastLogIndex: number; lastLogTerm: number }
  | { kind: 'Vote'; term: number; granted: boolean }
  | { kind: 'Append'; term: number; prevLen: number; prevTerm: number; entries: LogEntry[]; leaderCommit: number }
  | { kind: 'AppendResp'; term: number; success: boolean; matchLen: number };

export interface InFlight {
  id: number;
  from: number;
  to: number;
  sentAt: number;
  deliverAt: number;
  msg: RaftMsg;
}

export interface RaftEvent {
  t: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

export interface RaftConfig {
  electionMinMs: number;
  electionMaxMs: number;
  heartbeatMs: number;
  latencyMinMs: number;
  latencyMaxMs: number;
  dropRate: number;
}

export const DEFAULT_RAFT_CONFIG: RaftConfig = {
  electionMinMs: 150,
  electionMaxMs: 300,
  heartbeatMs: 50,
  latencyMinMs: 8,
  latencyMaxMs: 25,
  dropRate: 0,
};

/** Facts the lab's challenges are checked against. */
export interface RaftFacts {
  leadersElected: number;
  leaderCrashedThenReplaced: boolean;
  minorityWriteStuck: boolean;
  majorityCommittedDuringPartition: boolean;
  entriesOverwritten: number;
  stepDownsAfterHeal: number;
  electionsWithoutQuorum: number;
  /** A deposed leader answered a read from its own (stale) state. */
  staleReadsServed: number;
  /** A leader refused a read because it could not confirm leadership with a majority. */
  readIndexRefused: number;
}

export interface RaftCluster {
  t: number;
  nodes: RaftNode[];
  msgs: InFlight[];
  /** Partition group per node; nodes only talk inside their group. null = fully connected. */
  groups: number[] | null;
  config: RaftConfig;
  events: RaftEvent[];
  rng: Rng;
  msgSeq: number;
  writeSeq: number;
  /** Term → leader id. Election safety means a term never gets two entries. */
  leaderOfTerm: Record<number, number>;
  /** Committed entries as first observed by any leader, by index. */
  committed: LogEntry[];
  violations: string[];
  facts: RaftFacts;
  /** Leader that was crashed and is still waiting for a successor. */
  crashedLeaderTerm: number | null;
  /** Writes sent to a leader stuck on the minority side of a partition. */
  minorityWrites: { nodeId: number; index: number; term: number }[];
  /** Set once a partition has been healed, so later step-downs can be attributed to it. */
  healedAt: number | null;
}

export const STEP_MS = 1;

export function createRaft(n = 5, seed = 7, config: RaftConfig = DEFAULT_RAFT_CONFIG): RaftCluster {
  const rng = new Rng(seed);
  const nodes: RaftNode[] = Array.from({ length: n }, (_, id) => ({
    id,
    up: true,
    role: 'follower',
    term: 0,
    votedFor: null,
    log: [],
    commitIndex: 0,
    electionDeadline: 0,
    electionStartedAt: 0,
    votes: [],
    leaderId: null,
    nextIndex: Array(n).fill(0),
    matchIndex: Array(n).fill(0),
    heartbeatDue: 0,
  }));
  const c: RaftCluster = {
    t: 0,
    nodes,
    msgs: [],
    groups: null,
    config,
    events: [],
    rng,
    msgSeq: 0,
    writeSeq: 0,
    leaderOfTerm: {},
    committed: [],
    violations: [],
    facts: {
      leadersElected: 0,
      leaderCrashedThenReplaced: false,
      minorityWriteStuck: false,
      majorityCommittedDuringPartition: false,
      entriesOverwritten: 0,
      stepDownsAfterHeal: 0,
      electionsWithoutQuorum: 0,
      staleReadsServed: 0,
      readIndexRefused: 0,
    },
    crashedLeaderTerm: null,
    minorityWrites: [],
    healedAt: null,
  };
  for (const node of nodes) resetElectionTimer(c, node);
  return c;
}

const majority = (c: RaftCluster) => Math.floor(c.nodes.length / 2) + 1;
const lastTerm = (n: RaftNode) => n.log[n.log.length - 1]?.term ?? 0;
const label = (id: number) => `S${id + 1}`;

function log(c: RaftCluster, text: string, tone: RaftEvent['tone'] = 'info') {
  c.events.push({ t: c.t, text, tone });
  if (c.events.length > 300) c.events.splice(0, c.events.length - 300);
}

function resetElectionTimer(c: RaftCluster, n: RaftNode) {
  const { electionMinMs, electionMaxMs } = c.config;
  n.electionDeadline = c.t + electionMinMs + c.rng.next() * (electionMaxMs - electionMinMs);
}

export const connected = (c: RaftCluster, a: number, b: number) => !c.groups || c.groups[a] === c.groups[b];

function send(c: RaftCluster, from: number, to: number, msg: RaftMsg) {
  const { latencyMinMs, latencyMaxMs, dropRate } = c.config;
  // Draw both numbers every time so a change in drop rate does not shift later delays.
  const drop = c.rng.next() < dropRate;
  const delay = latencyMinMs + c.rng.next() * (latencyMaxMs - latencyMinMs);
  if (drop || !connected(c, from, to)) return;
  c.msgs.push({ id: ++c.msgSeq, from, to, sentAt: c.t, deliverAt: c.t + delay, msg });
}

function becomeFollower(c: RaftCluster, n: RaftNode, term: number) {
  const wasLeader = n.role === 'leader';
  n.term = term;
  n.role = 'follower';
  n.votedFor = null;
  n.votes = [];
  if (wasLeader) {
    log(c, `${label(n.id)} sees term ${term} and steps down as leader`, 'warn');
    if (!c.groups && c.healedAt !== null) c.facts.stepDownsAfterHeal++;
  }
}

function startElection(c: RaftCluster, n: RaftNode) {
  // An election that ran its full timeout without winning: count it when a majority is unreachable.
  if (n.role === 'candidate') {
    const reachable = c.nodes.filter((m) => m.up && connected(c, n.id, m.id)).length;
    if (reachable < majority(c)) c.facts.electionsWithoutQuorum++;
  }
  n.role = 'candidate';
  n.term++;
  n.votedFor = n.id;
  n.votes = [n.id];
  n.leaderId = null;
  n.electionStartedAt = c.t;
  resetElectionTimer(c, n);
  log(c, `${label(n.id)} timed out and starts an election for term ${n.term}`);
  for (const peer of c.nodes) {
    if (peer.id !== n.id) send(c, n.id, peer.id, { kind: 'RequestVote', term: n.term, lastLogIndex: n.log.length, lastLogTerm: lastTerm(n) });
  }
}

function becomeLeader(c: RaftCluster, n: RaftNode) {
  n.role = 'leader';
  n.leaderId = n.id;
  n.nextIndex = c.nodes.map(() => n.log.length);
  n.matchIndex = c.nodes.map((m) => (m.id === n.id ? n.log.length : 0));
  n.heartbeatDue = c.t;
  const prev = c.leaderOfTerm[n.term];
  if (prev !== undefined && prev !== n.id) c.violations.push(`Two leaders in term ${n.term}: ${label(prev)} and ${label(n.id)}`);
  c.leaderOfTerm[n.term] = n.id;
  c.facts.leadersElected++;
  if (c.crashedLeaderTerm !== null && n.term > c.crashedLeaderTerm) {
    c.facts.leaderCrashedThenReplaced = true;
    c.crashedLeaderTerm = null;
  }
  log(c, `${label(n.id)} won term ${n.term} with ${n.votes.length}/${c.nodes.length} votes and is now leader`, 'good');
  // A new leader commits entries from earlier terms only once an entry of its own term commits.
  // Real Raft appends a no-op for this; we do the same so recovery is visible.
  n.log.push({ term: n.term, cmd: 'no-op' });
  n.matchIndex[n.id] = n.log.length;
}

function replicate(c: RaftCluster, leader: RaftNode) {
  for (const peer of c.nodes) {
    if (peer.id === leader.id) continue;
    const prevLen = Math.min(leader.nextIndex[peer.id], leader.log.length);
    send(c, leader.id, peer.id, {
      kind: 'Append',
      term: leader.term,
      prevLen,
      prevTerm: leader.log[prevLen - 1]?.term ?? 0,
      entries: leader.log.slice(prevLen, prevLen + 20),
      leaderCommit: leader.commitIndex,
    });
  }
  leader.heartbeatDue = c.t + c.config.heartbeatMs;
}

function advanceCommit(c: RaftCluster, leader: RaftNode) {
  for (let len = leader.log.length; len > leader.commitIndex; len--) {
    // Only entries from the leader's own term are committed by counting replicas (Raft §5.4.2).
    if (leader.log[len - 1].term !== leader.term) break;
    const replicas = leader.matchIndex.filter((m) => m >= len).length;
    if (replicas >= majority(c)) {
      for (let i = leader.commitIndex; i < len; i++) recordCommit(c, leader, i);
      leader.commitIndex = len;
      break;
    }
  }
}

function recordCommit(c: RaftCluster, leader: RaftNode, i: number) {
  const e = leader.log[i];
  const known = c.committed[i];
  if (known && (known.term !== e.term || known.cmd !== e.cmd)) {
    c.violations.push(`Index ${i + 1} committed twice with different entries`);
  }
  if (!known) {
    c.committed[i] = e;
    if (e.cmd !== 'no-op') log(c, `"${e.cmd}" committed at index ${i + 1} (replicated on a majority)`, 'good');
    if (c.groups) c.facts.majorityCommittedDuringPartition = true;
  }
}

function deliver(c: RaftCluster, m: InFlight) {
  const n = c.nodes[m.to];
  if (!n.up || !connected(c, m.from, m.to)) return;
  const msg = m.msg;
  if (msg.term > n.term) becomeFollower(c, n, msg.term);

  switch (msg.kind) {
    case 'RequestVote': {
      const upToDate = msg.lastLogTerm > lastTerm(n) || (msg.lastLogTerm === lastTerm(n) && msg.lastLogIndex >= n.log.length);
      const granted = msg.term === n.term && (n.votedFor === null || n.votedFor === m.from) && upToDate;
      if (granted) {
        n.votedFor = m.from;
        resetElectionTimer(c, n);
      }
      send(c, n.id, m.from, { kind: 'Vote', term: n.term, granted });
      break;
    }
    case 'Vote': {
      if (n.role !== 'candidate' || msg.term !== n.term || !msg.granted) break;
      if (!n.votes.includes(m.from)) n.votes.push(m.from);
      if (n.votes.length >= majority(c)) {
        becomeLeader(c, n);
        replicate(c, n);
      }
      break;
    }
    case 'Append': {
      if (msg.term < n.term) {
        send(c, n.id, m.from, { kind: 'AppendResp', term: n.term, success: false, matchLen: 0 });
        break;
      }
      if (n.role !== 'follower') becomeFollower(c, n, msg.term);
      n.leaderId = m.from;
      resetElectionTimer(c, n);
      const consistent = n.log.length >= msg.prevLen && (msg.prevLen === 0 || n.log[msg.prevLen - 1].term === msg.prevTerm);
      if (!consistent) {
        send(c, n.id, m.from, { kind: 'AppendResp', term: n.term, success: false, matchLen: Math.min(n.log.length, msg.prevLen - 1) });
        break;
      }
      msg.entries.forEach((e, k) => {
        const i = msg.prevLen + k;
        const existing = n.log[i];
        if (existing && existing.term !== e.term) {
          const dropped = n.log.length - i;
          const lostWrites = n.log.slice(i).filter((x) => x.cmd !== 'no-op').map((x) => `"${x.cmd}"`);
          n.log.length = i;
          c.facts.entriesOverwritten += dropped;
          log(c, `${label(n.id)} discards ${dropped} uncommitted entr${dropped === 1 ? 'y' : 'ies'}${lostWrites.length ? ` (${lostWrites.join(', ')})` : ''} that conflict with the leader`, 'warn');
        }
        if (!n.log[i]) n.log[i] = e;
      });
      const matchLen = msg.prevLen + msg.entries.length;
      n.commitIndex = Math.max(n.commitIndex, Math.min(msg.leaderCommit, matchLen));
      send(c, n.id, m.from, { kind: 'AppendResp', term: n.term, success: true, matchLen });
      break;
    }
    case 'AppendResp': {
      if (n.role !== 'leader' || msg.term !== n.term) break;
      if (msg.success) {
        n.matchIndex[m.from] = Math.max(n.matchIndex[m.from], msg.matchLen);
        n.nextIndex[m.from] = Math.max(n.nextIndex[m.from], msg.matchLen);
        advanceCommit(c, n);
      } else {
        n.nextIndex[m.from] = Math.max(0, Math.min(n.nextIndex[m.from] - 1, msg.matchLen));
      }
      break;
    }
  }
}

/** Advances the cluster by `ms` of simulated time in fixed 1 ms steps. */
export function stepRaft(c: RaftCluster, ms: number) {
  const end = c.t + ms;
  while (c.t < end) {
    c.t = Math.min(end, c.t + STEP_MS);
    const due = c.msgs.filter((m) => m.deliverAt <= c.t).sort((a, b) => a.deliverAt - b.deliverAt || a.id - b.id);
    if (due.length) {
      c.msgs = c.msgs.filter((m) => m.deliverAt > c.t);
      for (const m of due) deliver(c, m);
    }
    for (const n of c.nodes) {
      if (!n.up) continue;
      if (n.role === 'leader') {
        if (c.t >= n.heartbeatDue) replicate(c, n);
      } else if (c.t >= n.electionDeadline) {
        startElection(c, n);
      }
    }
    checkMinorityWrites(c);
  }
}

function checkMinorityWrites(c: RaftCluster) {
  if (!c.minorityWrites.length || c.facts.minorityWriteStuck) return;
  for (const w of c.minorityWrites) {
    const n = c.nodes[w.nodeId];
    // The write is stuck if, a while later, it is still uncommitted and a newer term has a leader.
    const newerLeader = Object.keys(c.leaderOfTerm).some((t) => Number(t) > w.term);
    if (newerLeader && n.commitIndex <= w.index && c.facts.majorityCommittedDuringPartition) c.facts.minorityWriteStuck = true;
  }
}

/** Sends a client write to node `id`. Only a node that believes it is leader accepts it. */
export function clientWrite(c: RaftCluster, id: number, cmd?: string): { ok: boolean; reason?: string } {
  const n = c.nodes[id];
  if (!n.up) return { ok: false, reason: `${label(id)} is down.` };
  if (n.role !== 'leader') return { ok: false, reason: `${label(id)} is not the leader${n.leaderId !== null ? `; it redirects you to ${label(n.leaderId)}` : ''}.` };
  const text = cmd ?? `x=${++c.writeSeq}`;
  n.log.push({ term: n.term, cmd: text });
  n.matchIndex[n.id] = n.log.length;
  const reach = c.nodes.filter((m) => m.up && connected(c, n.id, m.id)).length;
  if (reach < majority(c)) c.minorityWrites.push({ nodeId: id, index: n.log.length - 1, term: n.term });
  log(c, `Client writes "${text}" to ${label(id)} (term ${n.term}, index ${n.log.length})`);
  replicate(c, n);
  return { ok: true };
}

export function crash(c: RaftCluster, id: number) {
  const n = c.nodes[id];
  if (!n.up) return;
  if (n.role === 'leader') c.crashedLeaderTerm = n.term;
  n.up = false;
  n.role = 'follower';
  n.votes = [];
  n.leaderId = null;
  n.commitIndex = 0;
  c.msgs = c.msgs.filter((m) => m.to !== id && m.from !== id);
  log(c, `${label(id)} crashed (keeps its term, vote and log on disk)`, 'bad');
}

export function restart(c: RaftCluster, id: number) {
  const n = c.nodes[id];
  if (n.up) return;
  n.up = true;
  resetElectionTimer(c, n);
  log(c, `${label(id)} restarted as a follower in term ${n.term}`);
}

/** Splits the cluster into two groups; `side` lists the node ids of one side. */
export function partition(c: RaftCluster, side: number[]) {
  c.groups = c.nodes.map((n) => (side.includes(n.id) ? 1 : 0));
  c.msgs = c.msgs.filter((m) => connected(c, m.from, m.to));
  const a = c.nodes.filter((n) => side.includes(n.id)).map((n) => label(n.id));
  const b = c.nodes.filter((n) => !side.includes(n.id)).map((n) => label(n.id));
  log(c, `Network partition: {${a.join(', ')}} cannot reach {${b.join(', ')}}`, 'bad');
}

export function heal(c: RaftCluster) {
  if (!c.groups) return;
  c.groups = null;
  c.healedAt = c.t;
  log(c, 'Partition healed: all nodes can talk again', 'good');
}

export function currentLeader(c: RaftCluster): RaftNode | undefined {
  return c.nodes.filter((n) => n.up && n.role === 'leader').sort((a, b) => b.term - a.term)[0];
}

const lastValue = (entries: LogEntry[]) => [...entries].reverse().find((e) => e.cmd !== 'no-op')?.cmd ?? '(empty)';

export interface ReadResult {
  ok: boolean;
  value?: string;
  stale?: boolean;
  reason?: string;
}

/**
 * Client read on node `id`. A plain leader read answers from local committed state. With read-index
 * (`linearizable`), the leader first confirms with a heartbeat round that a majority still follows it.
 */
export function clientRead(c: RaftCluster, id: number, linearizable: boolean): ReadResult {
  const n = c.nodes[id];
  if (!n.up) return { ok: false, reason: `${label(id)} is down.` };
  if (n.role !== 'leader') return { ok: false, reason: `${label(id)} is not the leader${n.leaderId !== null ? `; it redirects you to ${label(n.leaderId)}` : ''}.` };
  if (linearizable) {
    const reach = c.nodes.filter((m) => m.up && connected(c, n.id, m.id)).length;
    if (reach < majority(c)) {
      c.facts.readIndexRefused++;
      log(c, `${label(id)} could not confirm leadership with a majority (read index): read refused rather than risk a stale answer`, 'good');
      return { ok: false, reason: 'Cannot confirm leadership with a majority: refusing to serve a possibly stale read.' };
    }
  }
  const value = lastValue(n.log.slice(0, n.commitIndex));
  const latest = lastValue(c.committed.filter(Boolean));
  const stale = value !== latest;
  if (stale) {
    c.facts.staleReadsServed++;
    log(c, `STALE READ: ${label(id)} still thinks it is leader and answered "${value}", but "${latest}" was already committed by the new leader`, 'bad');
  } else log(c, `Read from ${label(id)}: "${value}"${linearizable ? ' (leadership confirmed)' : ''}`);
  return { ok: true, value, stale };
}
