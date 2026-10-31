import { Rng } from '../engine/rng';

/**
 * Single-decree Paxos: proposers try to get one value chosen by a majority of
 * acceptors. Phase 1 (prepare/promise) claims a ballot and learns any value that
 * may already be chosen; phase 2 (accept/accepted) asks acceptors to accept it.
 */

export interface Acceptor {
  id: number;
  up: boolean;
  promised: number;
  accepted: { ballot: number; value: string } | null;
}

export type ProposerPhase = 'idle' | 'preparing' | 'accepting' | 'done' | 'waiting';

export interface Proposer {
  id: number;
  value: string;
  ballot: number;
  phase: ProposerPhase;
  promises: { from: number; accepted: Acceptor['accepted'] }[];
  accepts: number[];
  /** The value this proposer is pushing in phase 2 (its own, or one it adopted). */
  proposing: string | null;
  retryAt: number;
  rounds: number;
  adopted: boolean;
}

type MsgBody =
  | { kind: 'prepare'; ballot: number; from: number; to: number }
  | { kind: 'promise'; ballot: number; accepted: Acceptor['accepted']; from: number; to: number }
  | { kind: 'accept'; ballot: number; value: string; from: number; to: number }
  | { kind: 'accepted'; ballot: number; from: number; to: number }
  | { kind: 'nack'; ballot: number; promised: number; from: number; to: number };

export type Msg = MsgBody & { sent: number; at: number };

export interface PaxosEvent {
  t: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

export interface PaxosConfig {
  acceptors: number;
  latencyMs: number;
  /** Randomized backoff before retrying after a rejected ballot. */
  randomBackoff: boolean;
}

export const DEFAULT_PAXOS: PaxosConfig = { acceptors: 5, latencyMs: 40, randomBackoff: true };

export interface PaxosState {
  t: number;
  config: PaxosConfig;
  acceptors: Acceptor[];
  proposers: Proposer[];
  msgs: Msg[];
  rng: Rng;
  events: PaxosEvent[];
  /** Values a proposer saw accepted by a majority, in order. Safety: never two different ones. */
  chosen: string[];
  facts: { chosen: boolean; adopted: boolean; duelRounds: number; stuckWithoutMajority: boolean; violations: number };
}

export function createPaxos(config: PaxosConfig = DEFAULT_PAXOS, seed = 4): PaxosState {
  return {
    t: 0,
    config,
    acceptors: Array.from({ length: config.acceptors }, (_, id) => ({ id, up: true, promised: 0, accepted: null })),
    proposers: [
      { id: 1, value: 'blue', ballot: 0, phase: 'idle', promises: [], accepts: [], proposing: null, retryAt: 0, rounds: 0, adopted: false },
      { id: 2, value: 'green', ballot: 0, phase: 'idle', promises: [], accepts: [], proposing: null, retryAt: 0, rounds: 0, adopted: false },
    ],
    msgs: [],
    rng: new Rng(seed),
    events: [],
    chosen: [],
    facts: { chosen: false, adopted: false, duelRounds: 0, stuckWithoutMajority: false, violations: 0 },
  };
}

const majority = (s: PaxosState) => Math.floor(s.acceptors.length / 2) + 1;
const P = (id: number) => `P${id}`;
const A = (id: number) => `A${id + 1}`;

function log(s: PaxosState, text: string, tone: PaxosEvent['tone'] = 'info') {
  s.events.push({ t: s.t, text, tone });
  if (s.events.length > 200) s.events.splice(0, s.events.length - 200);
}

function send(s: PaxosState, m: MsgBody) {
  const jitter = s.config.latencyMs * (0.5 + s.rng.next());
  s.msgs.push({ ...m, sent: s.t, at: s.t + jitter });
}

/** Ballots are unique per proposer: round × 10 + proposer id. */
function nextBallot(s: PaxosState, p: Proposer) {
  const seen = Math.max(p.ballot, ...s.acceptors.map((a) => a.promised));
  return (Math.floor(seen / 10) + 1) * 10 + p.id;
}

export function propose(s: PaxosState, id: number) {
  const p = s.proposers.find((x) => x.id === id)!;
  if (p.phase === 'done') return;
  p.ballot = nextBallot(s, p);
  p.phase = 'preparing';
  p.promises = [];
  p.accepts = [];
  p.proposing = null;
  p.rounds++;
  log(s, `${P(p.id)} starts ballot ${p.ballot} (phase 1: prepare)`);
  for (const a of s.acceptors) send(s, { kind: 'prepare', ballot: p.ballot, from: p.id, to: a.id });
}

function onAcceptorMsg(s: PaxosState, m: Msg) {
  const a = s.acceptors[m.to];
  if (!a.up) return;
  if (m.kind === 'prepare') {
    if (m.ballot > a.promised) {
      a.promised = m.ballot;
      send(s, { kind: 'promise', ballot: m.ballot, accepted: a.accepted, from: a.id, to: m.from });
    } else send(s, { kind: 'nack', ballot: m.ballot, promised: a.promised, from: a.id, to: m.from });
  } else if (m.kind === 'accept') {
    if (m.ballot >= a.promised) {
      a.promised = m.ballot;
      a.accepted = { ballot: m.ballot, value: m.value };
      send(s, { kind: 'accepted', ballot: m.ballot, from: a.id, to: m.from });
    } else send(s, { kind: 'nack', ballot: m.ballot, promised: a.promised, from: a.id, to: m.from });
  }
}

function onProposerMsg(s: PaxosState, m: Msg) {
  const p = s.proposers.find((x) => x.id === m.to)!;
  if (m.ballot !== p.ballot) return;
  if (m.kind === 'nack') {
    if (p.phase !== 'preparing' && p.phase !== 'accepting') return;
    p.phase = 'waiting';
    const backoff = s.config.randomBackoff ? 60 + s.rng.next() * 400 : 0;
    p.retryAt = s.t + backoff;
    s.facts.duelRounds++;
    log(s, `${P(p.id)} ballot ${p.ballot} rejected by ${A(m.from)} (promised ${m.promised}); retrying in ${Math.round(backoff)} ms`, 'warn');
    return;
  }
  if (m.kind === 'promise' && p.phase === 'preparing') {
    if (!p.promises.some((x) => x.from === m.from)) p.promises.push({ from: m.from, accepted: m.accepted });
    if (p.promises.length >= majority(s)) {
      // The key rule: if any acceptor in the majority already accepted a value, propose the highest-ballot one.
      const prior = p.promises.map((x) => x.accepted).filter(Boolean).sort((x, y) => y!.ballot - x!.ballot)[0];
      p.proposing = prior ? prior.value : p.value;
      if (prior && prior.value !== p.value) {
        p.adopted = true;
        s.facts.adopted = true;
        log(s, `${P(p.id)} got a majority of promises, but one already accepted "${prior.value}": it must propose "${prior.value}", not its own "${p.value}"`, 'warn');
      } else log(s, `${P(p.id)} got promises from a majority (phase 2: accept "${p.proposing}")`);
      p.phase = 'accepting';
      for (const a of s.acceptors) send(s, { kind: 'accept', ballot: p.ballot, value: p.proposing, from: p.id, to: a.id });
    }
  }
  if (m.kind === 'accepted' && p.phase === 'accepting') {
    if (!p.accepts.includes(m.from)) p.accepts.push(m.from);
    if (p.accepts.length >= majority(s)) {
      p.phase = 'done';
      const v = p.proposing!;
      if (s.chosen.length && s.chosen[0] !== v) {
        s.facts.violations++;
        log(s, `SAFETY VIOLATION: "${v}" chosen after "${s.chosen[0]}"`, 'bad');
      }
      s.chosen.push(v);
      s.facts.chosen = true;
      log(s, `"${v}" is chosen: accepted by a majority in ballot ${p.ballot}`, 'good');
    }
  }
}

export function stepPaxos(s: PaxosState, ms: number) {
  const end = s.t + ms;
  while (s.t < end) {
    s.t += 5;
    const due = s.msgs.filter((m) => m.at <= s.t).sort((a, b) => a.at - b.at);
    if (due.length) {
      s.msgs = s.msgs.filter((m) => m.at > s.t);
      for (const m of due) {
        if (m.kind === 'prepare' || m.kind === 'accept') onAcceptorMsg(s, m);
        else onProposerMsg(s, m);
      }
    }
    for (const p of s.proposers) if (p.phase === 'waiting' && s.t >= p.retryAt) propose(s, p.id);
    // Without a live majority, proposers keep trying forever.
    const live = s.acceptors.filter((a) => a.up).length;
    if (live < majority(s) && s.proposers.some((p) => p.phase === 'preparing' && s.t - p.retryAt > 500)) s.facts.stuckWithoutMajority = true;
  }
}

export function setAcceptorUp(s: PaxosState, id: number, up: boolean) {
  s.acceptors[id].up = up;
  log(s, `${A(id)} ${up ? 'is back (it kept its promises and accepted value on disk)' : 'crashed'}`, up ? 'info' : 'bad');
}
