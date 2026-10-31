# 10 — Distributed systems labs

Scenarios teach capacity: queues, caches, pools and retries under load. Labs teach the
**protocols** that scenarios treat as black boxes. Each lab is a small, exact simulation of
one mechanism. The player provokes a specific failure, then fixes it.

Labs are opened from the **Distributed systems labs** section on Home, or from **Labs** in the
top bar.

## How a lab is built
| Part | Where | Notes |
|---|---|---|
| Model | `src/labs/<id>.ts` | Pure TS, same rules as `engine/`: no React, no `Math.random`, only `engine/rng.ts`. |
| Registry | `src/labs/index.ts` | `LabDef`: title, concepts, challenges (with optional quiz), teaching text. Plus an `<id>Achieved()` function that derives completed challenges from model state. |
| UI | `src/ui/labs/<Name>Lab.tsx` | Wrapped in `LabShell` (challenge checklist, "How it works", production examples, interview angle). Registered in `LabView.tsx`. Timeline-style labs reuse `Swimlanes.tsx`. |
| Tests | `src/labs/labs.test.ts` | Each auto-detected challenge is played through in code, so every challenge is provably reachable. |

Labs that animate (Raft, Quorum) keep a mutable model in a `useRef` and step it from
`useAnimationLoop` with wall time × speed. The model itself only moves via its `step`
function, so it stays deterministic. The other labs are pure functions of their inputs,
recomputed with `useMemo`.

**Progress:** each challenge is worth `POINTS_PER_CHALLENGE` (20) points and counts toward
rank. Finishing every challenge in a lab adds its concepts to concept mastery. Completions
are stored under `labs` in `al.progress`.

## The labs
Fourteen labs: the first eight below, then Raft reads, Kafka, gossip, CRDTs, Paxos and stream processing.

### Raft consensus (`raft.ts`)
Five servers with real Raft rules: randomized election timeouts, RequestVote with the
log up-to-date check, AppendEntries with consistency check and conflict truncation, commit
only by majority and only for current-term entries (each new leader appends a no-op), crash
with persistent term/vote/log, network partitions and packet loss. Times are in simulated
ms (heartbeat 50, election 150–300, network 8–25), shown in slow motion.

The model records **safety violations**: two leaders in one term, or an index committed
with two different entries. The chaos test runs random crashes, partitions and loss and
asserts there are none.

Challenges: first election · leader crash and replacement · write to a minority leader
(never commits, majority side commits) · heal (old leader steps down, discards its entry)
· a server running elections it cannot win.

### Quorum reads & writes (`quorum.ts`)
Dynamo-style leaderless replication. A write is applied synchronously to W random live
replicas and asynchronously to the rest after the replication lag. A read asks R random live
replicas and returns the highest version. Down replicas lose in-flight replication. Optional
read repair, and an anti-entropy button. The **R × W matrix** runs 400 seeded write-then-read
pairs per cell and shows stale-read rate, availability with f replicas down, and p99 quorum
latency (the k-th fastest of lognormal replica response times).

Challenges: stale read · fresh read during replication with R + W > N · rejected write ·
read repair.

### Consistent hashing (`hashring.ts`)
FNV-1a + murmur finalizer hash, a ring with virtual nodes, 3,000 keys. Compares keys moved
on add/remove against `hash mod N`, and shows per-server load (busiest / average).

Challenges: add a server · remove a server · busiest under 1.25× average with 4+ servers.

### Rate-limiting algorithms (`ratelimit.ts`)
Fixed window, sliding log, sliding window counter, token bucket and leaky bucket (as a
queue) run on the same seeded arrival sequence. Patterns: steady, burst at a window boundary,
bursty client, sustained overload. Metrics: allowed, rejected, max let through in any sliding
window, average queueing delay, state per client.

Challenges are quizzes: which algorithm leaks at the boundary, which suits bursty clients,
which delays instead of rejecting, which costs the most memory.

### Session consistency (`consistency.ts`)
Two shards (posts, replies), each with a remote primary (80 ms) and three local replicas
(3 ms) with different lag. A scripted story (Alice posts, Bob replies, Carol follows the
reply, Alice edits, Bob refreshes) runs under Eventual, Read-your-writes, Monotonic, Causal
or Strong. Each session guarantee is a version requirement, and a read whose replica is
behind it is redirected to the primary. A table compares all levels on 300 randomized stories:
violations, stale (allowed) reads, primary share and latency.

Challenges: find all three anomalies · fix read-your-writes cheaply · fix everything
without Strong · quiz on why not Strong everywhere.

### Distributed locks & fencing (`lock.ts`)
A lease-based lock. Client A takes the lock (token 33), works 200 ms, freezes for a
configurable pause, then writes. Client B polls for the lock from 300 ms and gets token 34
once A's lease expires. Options: lease length, pause length, a lease check before writing
(with the pause before or after the check), and fencing tokens at the storage. Outcomes:
safe, aborted (the check caught it), fenced (storage rejected token 33), or corrupted (a
stale holder's write was accepted, usually overwriting B).

Challenges: lose an update with a working lock service · show the lease check is not enough
· fence the stale writer · quiz on why longer leases do not help.

### Clocks & ordering (`clocks.ts`)
Three processes on a space-time diagram. P1 writes x=1 and messages P2. P2 writes x=2 after
receiving it, and optionally P3 writes x=3 concurrently. Each process has an adjustable
clock skew. The result is resolved three ways: last-write-wins by wall clock, last-write-wins by
Lamport timestamp, and vector clocks keeping concurrent siblings. The diagram can label events
with wall, Lamport or vector timestamps.

Challenges: lose the causally newer write to skew · receive a message before it was sent
(by wall clock) · find the strategy that detects the conflict · quiz on what Lamport
timestamps can and cannot tell you.

### Two-phase commit vs saga (`transactions.ts`)
One checkout across Payment, Inventory and Shipping, run as 2PC (prepare/vote/decide,
presumed abort after a coordinator crash) or as an orchestrated saga (local commits, a saga log,
compensations in reverse order, retries on timeout). Failures: out of stock, coordinator
crash (configurable downtime), shipping timeout. Timelines use `Swimlanes`, which compresses
long idle gaps so 10 ms hops and multi-second outages fit on one axis. A table compares both
approaches for the same failure: final state per service, duration, lock time, blocked time,
and how long a partial order is visible.

Challenges: block a 2PC transaction · undo a saga with compensations · quiz on what a saga gives
up (isolation) · quiz on where 2PC fits.

### Raft reads (part of the Raft lab)
`clientRead(cluster, node, linearizable)`. A plain leader read answers from local committed
state, so a deposed leader cut off in the minority serves stale data. With read-index, the
leader must reach a majority first, so the deposed leader refuses. Challenges: stale read ·
read-index refusal.

### Kafka internals (`kafkaLab.ts`)
Brokers, partitions with replicas, leader and ISR, log end offset per replica, high watermark,
committed offset. Followers fetch every ~0.5 s and drop out of the ISR beyond 3 s of lag; a
returning replica truncates to the high watermark. Producer `acks` 0/1/all with
`min.insync.replicas` (NotEnoughReplicas refusals) and optional unclean leader election
(acknowledged data loss). One consumer group with range assignment and eager or cooperative
rebalances (3 s pause of all or only moved partitions). Challenges: idle consumer · hot
partition lag · acked messages lost with acks=1 · writes refused by min ISR · cooperative
rebalance.

### Gossip & failure detection (`gossip.ts`)
Twelve nodes push their heartbeat tables to `fanout` random peers every second over a network
with exponential jitter and packet loss. Every node judges every other with a fixed timeout and
a phi accrual detector (normal model of recent inter-arrival times). The lab counts false
suspicions of live nodes per detector, time until every live node suspects a crashed one, and
rounds for a rumor to reach everyone. Challenges: rumor spread · false positive · crash
detection · quiz on phi accrual.

### CRDTs (`crdt.ts`)
Three replicas with one clock skewed by −500 ms. Every operation updates both a naive
last-writer-wins value and a CRDT: PN-counter (per-replica increment/decrement maps, merge by
max) and OR-Set (unique add tags, removes tombstone only observed tags). Manual pairwise sync.
Challenges: lost increments (naive) · convergence (PN-counter) · add-wins vs clock-skew loss ·
quiz on invariants CRDTs cannot keep.

### Paxos (`paxos.ts`)
Single-decree Paxos with two proposers and five acceptors, randomized message latency,
crashable acceptors (state kept on disk) and optional randomized backoff (without it a
rejected proposer retries immediately). Proposers adopt the highest-ballot accepted value from
their promises. The model records any second chosen value as a safety violation; a
randomized test asserts there are none. Challenges: choose · adopt · duel · no majority.

### Stream processing (`stream.ts`)
About 8 events/s for 60 s, with a configurable share delayed 4–25 s (offline phones), counted in 10 s windows.
- **Processing-time windows** bucket by arrival.
- **Event-time windows** close when the watermark (max event time − delay) passes their end. Late events update a closed window within the allowed lateness, and are dropped after it.

The lab shows count error, dropped events, the first-result delay and the number of corrections.
Challenges: wrong counts · dropped late data · exact results · quiz on the watermark's cost.

## Backlog
Leader leases (clock-bounded) next to read-index, SWIM indirect probes, delta-state CRDTs and
sequence CRDTs for text, Multi-Paxos with a stable leader, Byzantine fault tolerance.
See [09-roadmap.md](09-roadmap.md).
