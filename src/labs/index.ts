import { receiveBeforeSend, resolve, type ClockConfig, type ClockEvent } from './clocks';
import type { Level, OpResult } from './consistency';
import type { LockConfig, LockRun } from './lock';
import type { QuorumState } from './quorum';
import type { CrdtState } from './crdt';
import type { GossipState } from './gossip';
import type { KafkaState } from './kafkaLab';
import type { PaxosState } from './paxos';
import type { RaftCluster } from './raft';
import type { StreamConfig, StreamRun } from './stream';
import type { TxConfig, TxRun } from './transactions';

/**
 * Labs are small, focused simulations of one distributed-systems mechanism.
 * Unlike scenarios they are not about capacity: they show the protocol itself,
 * step by step, and ask the player to provoke and then fix a specific behavior.
 */

export interface QuizOption {
  id: string;
  text: string;
  correct?: boolean;
  feedback: string;
}

export interface Challenge {
  id: string;
  title: string;
  hint: string;
  /** Quiz challenges are answered in the panel; the others are detected from the lab state. */
  quiz?: { question: string; options: QuizOption[] };
}

export interface LabDef {
  id: string;
  title: string;
  tagline: string;
  concepts: string[];
  challenges: Challenge[];
  /** What the mechanism is and why it exists. */
  explain: string[];
  realWorld: string;
  interview: string;
}

export const POINTS_PER_CHALLENGE = 20;

export const LABS: LabDef[] = [
  {
    id: 'raft',
    title: 'Raft consensus',
    tagline: 'Leader election, log replication, crashes and split brain on a 5-node cluster.',
    concepts: ['consensus', 'leader election', 'split brain'],
    challenges: [
      { id: 'elect', title: 'Watch the first leader get elected', hint: 'Press play. A follower that hears nothing before its election timer runs out becomes a candidate and asks for votes.' },
      { id: 'replace', title: 'Crash the leader and see it replaced', hint: 'Crash the node marked LEADER. The others stop getting heartbeats, time out, and elect a new leader in a higher term.' },
      {
        id: 'minority',
        title: 'Write to a leader cut off in the minority',
        hint: 'Use "Isolate leader + 1". Send a write to the old leader: it can only reach 2 of 5 nodes, so the write never commits. Meanwhile the other 3 elect a leader. Write to that one too.',
      },
      { id: 'heal', title: 'Heal the partition and watch the old leader give up its write', hint: 'After the minority write, press "Heal". The old leader sees a higher term, steps down, and discards the uncommitted entry.' },
      { id: 'no-quorum', title: 'Make a server run elections it can never win', hint: 'Crash 3 of the 5 servers, or isolate a node. Without a majority (3 of 5) nobody can become leader, so the cluster stops accepting writes.' },
      {
        id: 'stale-read',
        title: 'Get a stale read from a deposed leader',
        hint: 'Turn read-index off. Isolate the leader with one follower, write to the new leader on the majority side, then read from the old leader: it still believes it leads and answers from its own state.',
      },
      { id: 'read-index', title: 'Make the deposed leader refuse to answer', hint: 'Turn read-index on and read from the isolated old leader. It cannot confirm with a majority that it is still leader, so it refuses instead of lying.' },
    ],
    explain: [
      'Raft keeps a replicated log identical on a majority of servers. One server is leader for a numbered term; it takes every write, appends it to its log and replicates it. An entry is committed once a majority has stored it, and committed entries are never lost.',
      'Followers expect a heartbeat every ~50 ms. If none arrives before a randomized election timeout (150 to 300 ms here), a follower becomes a candidate, increments the term and asks for votes. Each server votes once per term, and only for a candidate whose log is at least as up to date as its own. The randomized timeout is what stops candidates from splitting the vote forever.',
      'A majority is required for both election and commit. Two majorities of 5 always overlap, so two leaders can never both commit in the same term. That is how Raft avoids split brain: a leader cut off in the minority still thinks it is leader, but nothing it accepts can commit.',
    ],
    realWorld: 'etcd (Kubernetes state), Consul, CockroachDB and TiKV ranges, Kafka KRaft controllers. ZooKeeper (ZAB) and Paxos-based systems make the same majority-quorum tradeoff.',
    interview: 'Why 5 nodes and not 4? 4 nodes need 3 for a majority, so they tolerate 1 failure, the same as 3 nodes but slower. Odd sizes give the most fault tolerance per node. What does an isolated node do when it rejoins? It has a higher term and disrupts the leader; the Pre-Vote extension fixes that. Are leader reads linearizable? Only with read-index (a heartbeat round per read batch) or leader leases, which assume bounded clock drift.',
  },
  {
    id: 'quorum',
    title: 'Quorum reads & writes',
    tagline: 'Tune N, R and W on a Dynamo-style store and see staleness, availability and latency move.',
    concepts: ['quorums', 'read repair', 'tunable consistency'],
    challenges: [
      { id: 'stale', title: 'Get a stale read', hint: 'With R + W ≤ N (e.g. N=3, R=1, W=1), write, then read straight away. The read may only ask a replica that has not received the write yet.' },
      { id: 'fresh', title: 'Read the latest value while replication is still in flight', hint: 'Set R + W > N (e.g. R=2, W=2 for N=3). Write, then read while replicas still show a pending bar. The read set must overlap the write set.' },
      { id: 'unavailable', title: 'Lose write availability', hint: 'Set W = N, take one replica down, and try to write. Strong durability costs availability.' },
      { id: 'repair', title: 'Fix a stale replica with read repair', hint: 'Turn on read repair. Take a replica down, write, bring it back, then read with R high enough to include it.' },
    ],
    explain: [
      'In a leaderless store every key is copied to N replicas. A write returns after W replicas acknowledge it; the rest catch up asynchronously. A read asks R replicas and keeps the newest version it gets back.',
      'If R + W > N, every read set overlaps every write set in at least one replica, so a read always sees the latest acknowledged write. If R + W ≤ N, a read can land entirely on replicas that have not caught up yet and return old data.',
      'Raising R or W buys consistency but costs latency (you wait for the slowest of more replicas) and availability (fewer failures can be tolerated). Read repair and anti-entropy are how stale replicas eventually converge.',
    ],
    realWorld: 'Cassandra and ScyllaDB (consistency levels ONE / QUORUM / ALL), Riak, Amazon Dynamo. DynamoDB exposes the same choice as eventually vs strongly consistent reads.',
    interview: 'Is R + W > N enough for linearizability? No: concurrent writes, sloppy quorums with hinted handoff, and last-write-wins clock skew can still produce anomalies. It gives "read your latest acknowledged write", not full linearizability.',
  },
  {
    id: 'hashring',
    title: 'Consistent hashing',
    tagline: 'Add and remove cache servers and count how many keys move: ring vs hash mod N.',
    concepts: ['consistent hashing', 'virtual nodes'],
    challenges: [
      { id: 'add', title: 'Add a server and compare keys moved', hint: 'Add a server. With hash mod N almost every key changes server; with the ring only about 1/(N+1) do.' },
      { id: 'remove', title: 'Remove a server and see only its keys move', hint: 'Remove a server. Its keys go to the next server clockwise; every other key stays put.' },
      { id: 'balance', title: 'Balance the load across 4+ servers', hint: 'With 1 virtual node per server, arcs are very uneven. Raise virtual nodes until the busiest server holds less than 1.25× the average.' },
    ],
    explain: [
      'With hash(key) mod N, changing N remaps almost every key. For a cache that means a near-total miss storm on the database every time you add or lose a node.',
      'Consistent hashing places servers and keys on the same ring. A key belongs to the first server clockwise. Adding a server only takes over the keys on the arc just before it, so about 1/N of the keys move.',
      'With a few points per server the arcs are very uneven, so some servers get several times the average load. Virtual nodes (many points per server) average this out, and they also spread a dead server\'s keys across many survivors instead of dumping them on one neighbour.',
    ],
    realWorld: 'Memcached client libraries (ketama), Cassandra and DynamoDB partitioning (token ring), Envoy and Nginx ring-hash load balancing, CDN request routing.',
    interview: 'What about hot keys? Consistent hashing balances the number of keys, not the traffic per key. A celebrity key still lands on one server, so you replicate or split hot keys separately.',
  },
  {
    id: 'ratelimit',
    title: 'Rate-limiting algorithms',
    tagline: 'Fixed window, sliding log, sliding counter, token bucket and leaky bucket on the same traffic.',
    concepts: ['rate limiting algorithms', 'token bucket'],
    challenges: [
      {
        id: 'leak',
        title: 'Find the limiter that leaks at a window boundary',
        hint: 'Pick the "Burst at a window boundary" pattern and compare "Max in any 1 s window" with the limit.',
        quiz: {
          question: 'With a full burst just before and just after a window boundary, which algorithm lets about twice the limit through within one second?',
          options: [
            { id: 'fixed', text: 'Fixed window counter', correct: true, feedback: 'Right. The counter resets at the boundary, so a client can spend a full limit at 0.95 s and another at 1.05 s: 2× the limit within 100 ms. The sliding algorithms look back a whole window from "now" and catch it.' },
            { id: 'slidingLog', text: 'Sliding window log', feedback: 'No. The log keeps every timestamp from the last window, so it always knows exactly how many requests fell in the past second. It never exceeds the limit.' },
            { id: 'tokenBucket', text: 'Token bucket', feedback: 'Not here. A token bucket allows a burst up to its capacity, but tokens refill at the steady rate, so it cannot hand out a second full burst 100 ms later.' },
          ],
        },
      },
      {
        id: 'burst',
        title: 'Find the limiter built for bursty clients',
        hint: 'Pick "Bursty client" and compare which algorithms let the start of each burst through.',
        quiz: {
          question: 'A mobile app sends a burst of requests when it opens, then goes quiet. Which algorithm allows that burst while still capping the long-run rate?',
          options: [
            { id: 'tokenBucket', text: 'Token bucket', correct: true, feedback: 'Right. Idle time refills the bucket up to its capacity, so a burst is allowed, and the refill rate caps the average. That is why AWS API Gateway and Stripe use it.' },
            { id: 'leakyBucket', text: 'Leaky bucket', feedback: 'Partly. It accepts the burst into its queue but releases it at a constant rate, so the client waits. It smooths traffic rather than allowing bursts.' },
            { id: 'fixed', text: 'Fixed window counter', feedback: 'It allows bursts only by accident, depending on where the window boundaries fall. That is unpredictable, not a burst policy.' },
          ],
        },
      },
      {
        id: 'delay',
        title: 'Find the limiter that delays instead of rejecting',
        hint: 'Look at the "Avg added delay" column.',
        quiz: {
          question: 'Which algorithm turns excess requests into waiting time rather than errors, as long as its queue has room?',
          options: [
            { id: 'leakyBucket', text: 'Leaky bucket (queue)', correct: true, feedback: 'Right. Requests drip out at a fixed rate; extras wait in the queue. Good for protecting a downstream that needs a smooth rate (Nginx limit_req, traffic shaping), bad for latency-sensitive APIs.' },
            { id: 'slidingCounter', text: 'Sliding window counter', feedback: 'No. It answers yes or no immediately. It never queues.' },
            { id: 'tokenBucket', text: 'Token bucket', feedback: 'No. Without tokens the request is rejected right away (or the client is told to retry later).' },
          ],
        },
      },
      {
        id: 'memory',
        title: 'Find the limiter with the biggest memory bill',
        hint: 'Look at the "State per client" column, then imagine 10 million clients in Redis.',
        quiz: {
          question: 'Which algorithm stores one entry per request, so its memory grows with the limit?',
          options: [
            { id: 'slidingLog', text: 'Sliding window log', correct: true, feedback: 'Right. It is exact, but storing every timestamp for 10M clients at 1,000 req/min is billions of entries. The sliding counter gets within a few percent using two counters.' },
            { id: 'fixed', text: 'Fixed window counter', feedback: 'No. It stores one counter and the window id.' },
            { id: 'tokenBucket', text: 'Token bucket', feedback: 'No. It stores two numbers: tokens left and last refill time.' },
          ],
        },
      },
    ],
    explain: [
      'All five limit one client to "L requests per window". They differ in what they remember, how exact they are at window edges, and whether they reject or delay.',
      'Fixed window: one counter per window, reset at the boundary. Cheap, but leaks up to 2× at the edge. Sliding log: exact, stores every timestamp. Sliding counter: weights the previous window\'s count by its overlap, nearly exact with two counters. Token bucket: tokens refill at the rate, up to a burst capacity, and each request spends one. Leaky bucket: a queue drained at a fixed rate.',
      'In a distributed limiter the state lives in Redis (INCR + EXPIRE for fixed window, a Lua script for the token bucket) so every gateway node sees the same count.',
    ],
    realWorld: 'Token bucket: AWS API Gateway, Stripe, Envoy local rate limit. Sliding window counter: Cloudflare. Leaky bucket: Nginx limit_req, network traffic shaping. Fixed window: many simple Redis limiters.',
    interview: 'How do you rate limit across 50 gateway nodes? Central Redis with atomic scripts (an extra network hop), or local buckets with a share of the limit each (no hop, less accurate). Fail open or closed when Redis is down? Usually open, plus a coarse local limit.',
  },
  {
    id: 'consistency',
    title: 'Session consistency',
    tagline: 'Read-your-writes, monotonic reads and causal consistency on lagging read replicas.',
    concepts: ['session consistency', 'causal consistency', 'replication lag'],
    challenges: [
      { id: 'see-anomalies', title: 'Find all three anomalies under eventual consistency', hint: 'Choose Eventual and read the story: Alice misses her own post, Carol sees a reply to a post that does not exist yet, and Bob sees the post disappear.' },
      { id: 'ryw-cheap', title: 'Let Alice see her own post without sending every read to the primary', hint: 'Strong works but sends every read to a primary 80 ms away. Which weaker guarantee fixes only the author\'s view?' },
      { id: 'causal', title: 'Fix every anomaly in the story without Strong', hint: 'Track what each session wrote, saw, and what those items depended on.' },
      {
        id: 'why-not-strong',
        title: 'Explain why not everything is Strong',
        hint: 'Compare the latency and primary-share columns.',
        quiz: {
          question: 'Strong has no anomalies. Why don\'t large systems read from the primary for everything?',
          options: [
            { id: 'cost', text: 'All reads hit one primary in one region: higher latency for remote users, and read throughput is capped by a single node.', correct: true, feedback: 'Right. Replicas exist to scale reads and serve them close to users. Session guarantees keep most reads on replicas and only go to the primary when this session would notice.' },
            { id: 'unsafe', text: 'Reading from the primary can return data that is later rolled back.', feedback: 'No. A committed write on the primary is the source of truth. The cost of Strong is latency and load, not correctness.' },
            { id: 'impossible', text: 'Strong consistency is impossible in a distributed system.', feedback: 'No. It is possible (one primary, or consensus), it just costs latency and availability during partitions (CAP / PACELC).' },
          ],
        },
      },
    ],
    explain: [
      'Read replicas apply the primary\'s changes after a delay. Reading them is fast and scales, but a replica can be behind, and each read may hit a different replica.',
      'Session guarantees fix the anomalies users actually notice, without making every read strong. Read-your-writes: you always see your own changes. Monotonic reads: time never goes backwards for you. Causal: if you see an effect (a reply) you also see its cause (the post).',
      'Each one is implemented the same way here: the session carries a small version token, and a read whose replica is behind that token falls back to the primary. Only the reads that would show an anomaly pay the primary\'s latency.',
    ],
    realWorld: 'MongoDB causal sessions, DynamoDB and Cosmos DB consistency levels (Cosmos offers session as its default), Facebook TAO read-after-write, Postgres replicas with a write-LSN token in the user\'s cookie.',
    interview: 'How do you give read-your-writes behind a load balancer? Pin the user to the primary for a few seconds after a write, or store the write\'s LSN or timestamp in the session and only read replicas that have reached it.',
  },
  {
    id: 'lock',
    title: 'Distributed locks & fencing',
    tagline: 'A lease expires while its holder is frozen. Watch two clients both "own" the lock, then fix it with fencing tokens.',
    concepts: ['distributed locks', 'fencing tokens', 'leases'],
    challenges: [
      { id: 'corrupt', title: 'Lose an update with a perfectly working lock service', hint: 'Make A\'s GC pause longer than its lease. A wakes up, writes, and overwrites B.' },
      { id: 'check-not-enough', title: 'Show that checking the lease before writing is not enough', hint: 'Turn on "check lease before write" with the pause after the check. The check passes, A freezes, then writes anyway.' },
      { id: 'fenced', title: 'Make storage reject the stale writer', hint: 'Turn on fencing tokens. Storage remembers the highest token it has seen and refuses anything older.' },
      {
        id: 'longer-lease',
        title: 'Explain why a longer lease does not fix it',
        hint: 'Compare a 1 s lease with a 5 s lease against a 6 s pause.',
        quiz: {
          question: 'Why doesn\'t a longer lease (say 30 s) make the lock safe?',
          options: [
            { id: 'unbounded', text: 'Pauses (GC, VM migration, swapping, network delay) have no upper bound, so any lease can expire while the holder is unaware.', correct: true, feedback: 'Right. A lease turns "the holder is dead" into "the holder is late", and lateness is unbounded. Longer leases only make failover slower. The resource itself has to reject stale writers, which is what a fencing token does.' },
            { id: 'clock', text: 'Because the lock service\'s clock might be wrong.', feedback: 'Clock drift makes it worse, but even with perfect clocks a paused process does not know time has passed.' },
            { id: 'network', text: 'Because the lock service might lose the lease record.', feedback: 'That is a separate problem (use a consensus-backed store like etcd or ZooKeeper). Here the lock service worked perfectly and data was still lost.' },
          ],
        },
      },
    ],
    explain: [
      'A lease is a lock with a timeout: if the holder dies, the lock frees itself. But the lock service cannot tell a dead client from a slow one. A process that is frozen by a GC pause, a VM migration or a page fault does not notice that time passed, so when it resumes it still believes it holds the lock.',
      'Checking "do I still hold the lease?" just before writing narrows the window but cannot close it: the pause can happen right after the check.',
      'The fix is a fencing token: every grant returns a number that only goes up. Clients send it with every write, and the storage rejects any write whose token is lower than one it has already accepted. Safety then depends on the resource, not on timing.',
    ],
    realWorld: 'ZooKeeper (zxid / znode version as token), etcd (lease revision), Chubby sequencers. Martin Kleppmann\'s critique of Redlock is about exactly this: without fencing, a Redis lock is a performance optimization, not a correctness guarantee.',
    interview: 'Is a Redis SETNX lock safe for exactly-once side effects? Only if the downstream checks a fencing token or the operation is idempotent. Otherwise treat the lock as "mostly one worker" and design for duplicates.',
  },
  {
    id: 'clocks',
    title: 'Clocks & ordering',
    tagline: 'Skewed wall clocks make last-write-wins drop the newer write. Lamport and vector clocks fix ordering, and only one detects conflicts.',
    concepts: ['clock skew', 'Lamport clocks', 'vector clocks'],
    challenges: [
      { id: 'skew-loss', title: 'Lose the newer write to clock skew', hint: 'Set P2\'s clock behind P1\'s. P2 writes x=2 after it heard about x=1, but its timestamp is smaller, so last-write-wins keeps x=1.' },
      { id: 'recv-before-send', title: 'Receive a message before it was sent', hint: 'With enough skew, P2\'s wall clock says it received m1 before P1 sent it.' },
      { id: 'concurrent', title: 'Find the strategy that notices a conflict', hint: 'Turn on the concurrent write from P3. Which strategy keeps both x=2 and x=3 instead of silently dropping one?' },
      {
        id: 'lamport-limit',
        title: 'Know what a Lamport timestamp can tell you',
        hint: 'Look at P3\'s Lamport value compared to P2\'s.',
        quiz: {
          question: 'Event a has Lamport timestamp 2 and event b has 4. What do you know?',
          options: [
            { id: 'either', text: 'Either a happened before b, or they are concurrent. You cannot tell which.', correct: true, feedback: 'Right. Lamport clocks guarantee a → b implies L(a) < L(b), but not the reverse. Vector clocks are needed to tell "before" from "concurrent".' },
            { id: 'before', text: 'a happened before b.', feedback: 'Not necessarily. P3\'s write has a small Lamport value and is concurrent with P2\'s, not before it.' },
            { id: 'realtime', text: 'a happened earlier in real time.', feedback: 'No. Lamport clocks carry no real-time information at all; they only track causality one way.' },
          ],
        },
      },
    ],
    explain: [
      'Every machine has its own clock, and NTP keeps them within milliseconds at best, often worse after a VM pause or a leap second. Ordering writes by wall-clock timestamp ("last write wins") silently discards a write whenever the writer\'s clock is behind.',
      'A Lamport clock is a counter: increment on every event, and on receive jump past the sender\'s value. If a caused b, a\'s number is smaller, whatever the wall clocks say. But concurrent events also get ordered, arbitrarily, so one of two concurrent writes is still dropped without anyone knowing.',
      'A vector clock keeps one counter per process. Comparing two vectors tells you whether one happened before the other or whether they are concurrent. Concurrent writes are kept as siblings for the application (or a CRDT) to merge.',
    ],
    realWorld: 'Cassandra uses last-write-wins with client timestamps (skew can drop writes). Riak and Amazon\'s original Dynamo used vector clocks and siblings. Spanner uses TrueTime (bounded clock uncertainty plus commit wait); CockroachDB uses hybrid logical clocks.',
    interview: 'Why not just use NTP? NTP bounds skew only loosely and clocks can jump backwards. If correctness depends on order, use logical clocks, a single sequencer, or bounded-uncertainty time like TrueTime.',
  },
  {
    id: 'transactions',
    title: 'Two-phase commit vs saga',
    tagline: 'One checkout across payment, inventory and shipping. Atomic and blocking, or available with compensations.',
    concepts: ['two-phase commit', 'sagas', 'compensating transactions'],
    challenges: [
      { id: 'blocking', title: 'Block a 2PC transaction', hint: 'Choose two-phase commit and crash the coordinator. Every participant voted YES and now holds its locks, unable to commit or abort alone.' },
      { id: 'compensate', title: 'Undo a saga with compensations', hint: 'Choose saga and make a later step fail. Earlier steps already committed, so the orchestrator runs their compensations (refund, release) in reverse.' },
      {
        id: 'isolation',
        title: 'Name what a saga gives up',
        hint: 'In the out-of-stock saga, the customer\'s card is charged and then refunded.',
        quiz: {
          question: 'During the out-of-stock saga, another service could see the charge before the refund. Which ACID property did the saga give up?',
          options: [
            { id: 'isolation', text: 'Isolation', correct: true, feedback: 'Right. Each step commits locally, so intermediate states are visible to everyone. Sagas keep atomicity in the eventual sense (all steps or all compensations) but not isolation. Countermeasures: semantic locks ("pending" status), commutative updates, re-reading before acting.' },
            { id: 'durability', text: 'Durability', feedback: 'No. Every local transaction is durable, and so is the saga log.' },
            { id: 'atomicity', text: 'Atomicity', feedback: 'Not quite. The saga still ends in "all done" or "all compensated". What leaks is the in-between state: that is isolation.' },
          ],
        },
      },
      {
        id: 'when-2pc',
        title: 'Pick the right tool',
        hint: 'Think about who owns the participants and how long they may hold locks.',
        quiz: {
          question: 'Where does two-phase commit fit well?',
          options: [
            { id: 'inside-db', text: 'Inside one distributed database (shards of Spanner or CockroachDB), where participants are reliable, nearby, and the coordinator is replicated.', correct: true, feedback: 'Right. 2PC is fine when participants are trustworthy and the coordinator is itself replicated (via Paxos/Raft) so it cannot block for long. Across microservices and third-party APIs, use sagas, the outbox pattern and idempotency.' },
            { id: 'microservices', text: 'Across microservices owned by different teams, including a third-party payment API.', feedback: 'No. A payment provider will not hold locks for your coordinator, and a slow or crashed coordinator would block every service at once.' },
            { id: 'everywhere', text: 'Everywhere, because it is the only way to stay consistent.', feedback: 'No. Sagas reach a consistent end state without distributed locks; they trade isolation for availability.' },
          ],
        },
      },
    ],
    explain: [
      'Two-phase commit: the coordinator asks every participant to PREPARE (do the work, lock the rows, promise to commit). If all vote YES it sends COMMIT, otherwise ABORT. It is atomic and isolated, but every participant holds locks for the whole protocol, and a participant that voted YES cannot decide alone. If the coordinator dies at that moment, participants block.',
      'A saga splits the transaction into local transactions, each committed immediately, with a compensating action for each (refund for charge, release for reserve). If a step fails, the orchestrator runs the compensations in reverse. Nothing blocks, but other readers can see the half-done state.',
      'Sagas need durable orchestration (a saga log or workflow engine), idempotent steps (they will be retried), and compensations that cannot fail permanently.',
    ],
    realWorld: '2PC: XA transactions, Spanner and CockroachDB cross-shard commits (with a replicated coordinator), Kafka transactions. Sagas: Temporal, AWS Step Functions, Uber Cadence, and most microservice checkouts.',
    interview: 'What if a compensation fails? Retry it with backoff (it must be idempotent), and if it keeps failing, park it for a human. Some actions cannot be compensated (an email was sent), so order steps with the least reversible one last.',
  },
  {
    id: 'kafka',
    title: 'Kafka internals',
    tagline: 'Partitions, replicas, the ISR, acks, and consumer-group rebalances.',
    concepts: ['in-sync replicas', 'producer acks', 'consumer groups', 'rebalancing'],
    challenges: [
      { id: 'idle', title: 'Add a consumer that has nothing to do', hint: 'Add consumers until there are more consumers than partitions. Each partition goes to exactly one consumer in a group, so the extra ones sit idle.' },
      { id: 'hot', title: 'Make one partition fall behind', hint: 'Raise the hot-key share. Every message with that key goes to the same partition, so one consumer drowns while the others idle.' },
      { id: 'loss', title: 'Lose messages the producer was told were saved', hint: 'Set acks=1 and crash the broker leading a partition. Followers had not fetched the newest messages yet, and the new leader never saw them.' },
      { id: 'min-isr', title: 'Choose durability over availability', hint: 'With acks=all and min.insync.replicas=2, crash two brokers. Producers to partitions with only one in-sync replica are refused rather than risk losing data.' },
      {
        id: 'cooperative',
        title: 'Rebalance without stopping the world',
        hint: 'Switch the rebalance protocol to cooperative and add a consumer. Only the partitions that move pause.',
      },
    ],
    explain: [
      'A topic is split into partitions. Each partition is an ordered log stored on RF brokers: one leader takes all reads and writes, and followers copy it. The in-sync replicas (ISR) are the copies that are caught up; the high watermark is the offset every ISR member has, and consumers only see messages below it.',
      'Producer acks decide when a write counts. acks=1 returns once the leader has it, so if the leader dies before a follower fetches, the write is gone. acks=all waits for the whole ISR; with min.insync.replicas the producer is refused when too few copies are in sync. That trades availability for durability.',
      'In a consumer group, each partition is read by exactly one member, so parallelism is capped by the partition count, and one hot key means one hot partition. When members join or leave, the group rebalances. The eager protocol pauses every partition; the cooperative protocol only pauses the partitions that move.',
    ],
    realWorld: 'acks=all + min.insync.replicas=2 + RF=3 is the standard durable setup (and unclean.leader.election=false). Kafka 2.4+ supports cooperative sticky assignment; static membership avoids rebalances on restarts. Redpanda and WarpStream make the same tradeoffs.',
    interview: 'How do you get ordering per customer? Key by customer id: ordering holds within a partition. And if you add partitions later? Keys remap to new partitions, so ordering breaks across the change. Over-provision partitions up front.',
  },
  {
    id: 'gossip',
    title: 'Gossip & failure detection',
    tagline: 'How a cluster learns who is alive without a central coordinator, and why a timeout is a guess.',
    concepts: ['gossip protocols', 'failure detectors', 'phi accrual'],
    challenges: [
      { id: 'spread', title: 'Watch a rumor reach every node', hint: 'Start a rumor. Each round, every node that knows it tells a few random peers: the informed set roughly doubles every round, about log₂(N) rounds in total.' },
      { id: 'false-positive', title: 'Declare a live node dead', hint: 'Tighten the fixed timeout and raise the network jitter or packet loss. Late heartbeats look exactly like a dead node.' },
      { id: 'detect', title: 'Detect a real crash', hint: 'Crash a node and wait until every live node suspects it. Compare how long each detector takes.' },
      {
        id: 'phi-quiz',
        title: 'Explain what phi accrual adds',
        hint: 'Compare the false suspicions of the two detectors under jitter.',
        quiz: {
          question: 'Why does Cassandra use a phi accrual detector instead of a fixed heartbeat timeout?',
          options: [
            { id: 'adaptive', text: "It learns each peer's normal heartbeat timing, so it reports a suspicion level that adapts to the network instead of one fixed cutoff.", correct: true, feedback: 'Right. Phi measures how surprising the silence is given the history of arrivals. On a jittery network the distribution widens and the detector waits longer; on a quiet one it reacts fast. You tune one threshold (confidence), not a timeout per environment.' },
            { id: 'faster', text: 'It always detects failures faster than a timeout.', feedback: 'No. On a noisy network it deliberately waits longer. It trades detection speed for fewer false positives, adaptively.' },
            { id: 'perfect', text: 'It can tell a crashed node from a slow one.', feedback: 'No detector can, in an asynchronous network (FLP). It only expresses how confident the suspicion is.' },
          ],
        },
      },
    ],
    explain: [
      'In gossip, every node periodically sends what it knows to a few random peers. Information spreads like an epidemic: the number of informed nodes roughly doubles each round, so a cluster of N nodes converges in O(log N) rounds. No node talks to everyone, which is why it scales to thousands of nodes.',
      'Membership piggybacks on gossip: each node increments its own heartbeat counter, and everyone keeps the highest counter they have heard for every peer. A peer whose counter stops rising is suspected dead.',
      'A fixed timeout either reacts slowly or fires on late heartbeats (jitter, GC pauses, packet loss). A phi accrual detector keeps a window of inter-arrival times per peer and computes how unlikely the current silence is; the suspicion threshold is a confidence level that adapts to the network.',
    ],
    realWorld: 'Cassandra and ScyllaDB (gossip + phi accrual), Consul and Serf (SWIM with indirect probes), Akka Cluster, DynamoDB-style membership. SWIM adds indirect pings so one bad link does not get a node evicted.',
    interview: 'What happens if the failure detector is wrong? A live node gets evicted, its data or leases move, and it must rejoin. That is why systems pair detection with fencing, and why a false positive is often worse than a slow detection.',
  },
  {
    id: 'crdt',
    title: 'CRDTs',
    tagline: 'Replicas that accept writes independently and still converge, with no coordination.',
    concepts: ['CRDTs', 'eventual consistency', 'last-writer-wins'],
    challenges: [
      { id: 'lost', title: 'Lose increments with a naive replicated counter', hint: 'Increment on A and on B without syncing, then sync. The naive counter keeps one replica\'s number (last writer wins) and drops the other\'s increments.' },
      { id: 'converge', title: 'See the CRDT counter converge to the right total', hint: 'After the same operations, sync all replicas. The PN-counter keeps per-replica counts and merges with max, so nothing is lost.' },
      { id: 'add-wins', title: 'Resolve a concurrent add and remove', hint: 'Add an item, sync, then remove it on A and add it again on B (whose clock is 500 ms behind) before syncing. The OR-Set keeps it (add wins); the naive set loses it to clock skew.' },
      {
        id: 'limits',
        title: 'Know what CRDTs cannot do',
        hint: 'Think about rules that span replicas.',
        quiz: {
          question: 'Which requirement can a CRDT not guarantee on its own?',
          options: [
            { id: 'invariant', text: 'A bank balance must never go below zero.', correct: true, feedback: 'Right. Two replicas can each approve a withdrawal that is fine locally and overdraws globally. Invariants across replicas need coordination (a lock, consensus, or escrow / reservations).' },
            { id: 'converge', text: 'All replicas end up with the same value once they have exchanged updates.', feedback: 'That is exactly what CRDTs guarantee (strong eventual consistency).' },
            { id: 'offline', text: 'A replica can accept writes while partitioned.', feedback: 'That is the point of CRDTs: local writes, no coordination, merge later.' },
          ],
        },
      },
    ],
    explain: [
      'When replicas accept writes independently (multi-leader, offline-first, geo-distributed), they must merge conflicting states later. "Last writer wins" by timestamp is simple but silently drops concurrent updates, and skewed clocks decide who "wins".',
      'A CRDT is a data type whose merge is commutative, associative and idempotent, so replicas converge no matter the order or duplication of syncs. A G-Counter keeps one count per replica and merges with max; a PN-Counter is two of them (increments and decrements).',
      'An OR-Set (observed-remove) tags every add uniquely; a remove only deletes the tags it has seen. A concurrent add (a tag the remover never saw) survives the merge: add wins. The cost is metadata: tags and tombstones grow.',
    ],
    realWorld: 'Riak data types, Redis Enterprise active-active (CRDBs), Azure Cosmos DB multi-region writes, Figma and Apple Notes style collaboration, Automerge and Yjs for collaborative editing.',
    interview: 'Shopping cart with multi-region writes: LWW can lose an item a user added on their phone. An OR-Set keeps it; a removed item might reappear if re-added concurrently, which is usually the better failure for a cart.',
  },
  {
    id: 'paxos',
    title: 'Paxos',
    tagline: 'Two proposers, five acceptors, one value. Why prepare before accept?',
    concepts: ['Paxos', 'consensus', 'ballots'],
    challenges: [
      { id: 'choose', title: 'Get a value chosen', hint: 'Start one proposer. It wins promises from a majority (phase 1), then gets its value accepted by a majority (phase 2).' },
      { id: 'adopt', title: 'Make a proposer give up its own value', hint: 'Let P1 get "blue" chosen, then start P2. Its promises reveal that "blue" was accepted, so it must propose "blue", not "green". That rule is what keeps a chosen value chosen.' },
      { id: 'duel', title: 'Make two proposers fight', hint: 'Turn off randomized backoff and start both proposers at once (try a few times). Each new ballot invalidates the other one\'s, and without a random wait they keep preempting each other.' },
      { id: 'no-majority', title: 'Stop progress by losing a majority', hint: 'Crash 3 of the 5 acceptors. No proposer can collect a majority of promises, so nothing can be chosen, and nothing wrong can be either.' },
    ],
    explain: [
      'Paxos gets a set of nodes to agree on one value even if messages are delayed, lost or reordered, and nodes crash. Acceptors vote; any two majorities overlap in at least one acceptor, and that overlap carries knowledge from one ballot to the next.',
      'Phase 1: a proposer picks a ballot number higher than any it has seen and asks acceptors to promise to ignore lower ballots. Their replies include any value they already accepted. Phase 2: the proposer asks acceptors to accept a value. It must be the highest-ballot value reported in phase 1 if there is one, otherwise its own.',
      'That rule makes a chosen value permanent: any later majority includes an acceptor that accepted it, so every later proposer adopts it. Paxos guarantees safety always, but not progress: dueling proposers can preempt each other forever, which is why real systems elect a stable leader (Multi-Paxos, Raft) and use randomized backoff.',
    ],
    realWorld: 'Google Chubby and Spanner (Multi-Paxos), Apache Cassandra lightweight transactions (Paxos per partition), ZooKeeper (ZAB, Paxos-like), Raft as a more understandable leader-based variant.',
    interview: 'Why not just have the proposer with the highest id win? Because messages are asynchronous: you cannot know whether a higher-id proposer is alive or just slow. Ballots plus majorities make the outcome safe without knowing.',
  },
  {
    id: 'stream',
    title: 'Stream processing',
    tagline: 'Event time, watermarks and late data: why a per-minute count is harder than it looks.',
    concepts: ['event time', 'watermarks', 'late data'],
    challenges: [
      { id: 'wrong', title: 'Get wrong counts from processing-time windows', hint: 'With processing-time windows, events are counted in the window they arrived in, not the one they happened in. Compare the bars with the truth.' },
      { id: 'dropped', title: 'Drop late events with a tight watermark', hint: 'Switch to event time with a short watermark delay and no allowed lateness. Events from phones that were offline arrive after their window closed.' },
      { id: 'exact', title: 'Get every window exactly right', hint: 'Allow enough lateness (or a long enough watermark) for the latest events. Look at what it costs: updates or delay.' },
      {
        id: 'tradeoff',
        title: 'Name the price of a long watermark',
        hint: 'Compare "first result after" for a 2 s and a 30 s watermark delay.',
        quiz: {
          question: 'Raising the watermark delay to 30 s makes every window exact. What did that cost?',
          options: [
            { id: 'latency', text: 'Every window result is emitted ~30 s later, even though most events arrived within a second or two.', correct: true, feedback: 'Right. The watermark is a bet on how late data can be; a conservative bet delays every result. Allowed lateness is the alternative: emit early, then send corrections.' },
            { id: 'memory', text: 'Nothing: it is free accuracy.', feedback: 'Windows stay open longer (more state in memory) and results wait for the watermark.' },
            { id: 'wrong', text: 'Results become less accurate.', feedback: 'The opposite: fewer late events are dropped, so results are more accurate, just later.' },
          ],
        },
      },
    ],
    explain: [
      'Events have two times: when they happened (event time) and when the processor sees them (processing time). Mobile apps, retries and partitions make the second lag the first, by seconds or minutes, and not in order.',
      'Windowing by processing time is simple but answers the wrong question: an event from 12:00:59 that arrives at 12:01:02 lands in the 12:01 window. Windowing by event time answers the right question, but then the system must decide when a window is complete.',
      'A watermark is that decision: "I believe no more events older than T will arrive". Windows close when the watermark passes their end. A short delay gives fast results and drops stragglers; a long one is accurate but slow. Allowed lateness keeps closed windows open for corrections, at the price of emitting a result more than once.',
    ],
    realWorld: 'Apache Flink (watermarks, allowed lateness, side outputs for late data), Google Dataflow / Apache Beam (triggers and accumulation modes), Kafka Streams (grace periods), Spark Structured Streaming (withWatermark).',
    interview: 'Downstream of a window that can update, consumers must handle retractions or upserts (e.g. write results keyed by window, idempotently). If they cannot, you choose between latency and completeness up front.',
  },
];

export const getLab = (id: string) => LABS.find((l) => l.id === id);

/** Auto-detected challenge completions, by lab. Quiz challenges are completed by answering. */
export function raftAchieved(c: RaftCluster): string[] {
  const f = c.facts;
  const out: string[] = [];
  if (f.leadersElected > 0) out.push('elect');
  if (f.leaderCrashedThenReplaced) out.push('replace');
  if (f.minorityWriteStuck) out.push('minority');
  if (f.stepDownsAfterHeal > 0 && f.entriesOverwritten > 0) out.push('heal');
  if (f.electionsWithoutQuorum > 0) out.push('no-quorum');
  if (f.staleReadsServed > 0) out.push('stale-read');
  if (f.readIndexRefused > 0) out.push('read-index');
  return out;
}

export function quorumAchieved(s: QuorumState): string[] {
  const out: string[] = [];
  if (s.facts.staleReads > 0) out.push('stale');
  if (s.facts.freshReadsDuringLag > 0) out.push('fresh');
  if (s.facts.rejectedWrites > 0) out.push('unavailable');
  if (s.facts.repaired > 0) out.push('repair');
  return out;
}

export function consistencyAchieved(level: Level, results: OpResult[]): string[] {
  const reads = results.filter((r) => r.op.kind === 'read');
  const kinds = new Set(reads.map((r) => r.anomaly));
  const primaryShare = reads.filter((r) => r.source === 'primary').length / Math.max(1, reads.length);
  // The guarantee must actually have done something: at zero lag there is nothing to fix.
  const worked = reads.some((r) => r.redirected);
  const out: string[] = [];
  if (level === 'eventual' && kinds.has('read-your-writes') && kinds.has('monotonic') && kinds.has('causal')) out.push('see-anomalies');
  if (worked && !kinds.has('read-your-writes') && primaryShare < 0.5) out.push('ryw-cheap');
  if (worked && !kinds.has('read-your-writes') && !kinds.has('monotonic') && !kinds.has('causal')) out.push('causal');
  return out;
}

export function lockAchieved(cfg: LockConfig, run: LockRun): string[] {
  const out: string[] = [];
  if (run.outcome === 'corrupted' && !cfg.checkBeforeWrite) out.push('corrupt');
  if (run.outcome === 'corrupted' && cfg.checkBeforeWrite) out.push('check-not-enough');
  if (run.outcome === 'fenced') out.push('fenced');
  return out;
}

export function clocksAchieved(cfg: ClockConfig, events: ClockEvent[]): string[] {
  const r = resolve(events);
  const out: string[] = [];
  if (r.find((x) => x.strategy === 'wall')?.causalViolation) out.push('skew-loss');
  if (receiveBeforeSend(events)) out.push('recv-before-send');
  if (cfg.concurrent && (r.find((x) => x.strategy === 'vector')?.kept.length ?? 0) > 1) out.push('concurrent');
  return out;
}

export function transactionsAchieved(cfg: TxConfig, run: TxRun): string[] {
  const out: string[] = [];
  if (cfg.mode === '2pc' && run.blockedMs > 0) out.push('blocking');
  if (cfg.mode === 'saga' && Object.values(run.final).includes('compensated')) out.push('compensate');
  return out;
}

export function kafkaAchieved(s: KafkaState): string[] {
  const f = s.facts;
  const out: string[] = [];
  if (f.idleConsumers) out.push('idle');
  if (f.hotPartitionLag) out.push('hot');
  if (f.lostAcked > 0) out.push('loss');
  if (f.rejectedProduce > 0 && s.config.acks === 'all') out.push('min-isr');
  if (f.cooperativeRebalance) out.push('cooperative');
  return out;
}

export function gossipAchieved(s: GossipState): string[] {
  const out: string[] = [];
  if (s.facts.rumorRounds !== null) out.push('spread');
  if (s.facts.falseSuspicionsTimeout > 0) out.push('false-positive');
  if (s.facts.detectTimeoutMs !== null || s.facts.detectPhiMs !== null) out.push('detect');
  return out;
}

export function crdtAchieved(s: CrdtState): string[] {
  const out: string[] = [];
  if (s.facts.lostIncrements) out.push('lost');
  if (s.facts.counterConverged) out.push('converge');
  if (s.facts.addWins && s.facts.naiveRemoveWon) out.push('add-wins');
  return out;
}

export function paxosAchieved(s: PaxosState): string[] {
  const out: string[] = [];
  if (s.facts.chosen) out.push('choose');
  if (s.facts.adopted) out.push('adopt');
  if (s.facts.duelRounds >= 3 && !s.config.randomBackoff) out.push('duel');
  if (s.facts.stuckWithoutMajority) out.push('no-majority');
  return out;
}

export function streamAchieved(cfg: StreamConfig, run: StreamRun): string[] {
  const out: string[] = [];
  if (cfg.mode === 'processing' && run.error > 0.05) out.push('wrong');
  if (cfg.mode === 'event' && run.dropped > 0) out.push('dropped');
  if (cfg.mode === 'event' && run.error === 0 && cfg.lateShare > 0) out.push('exact');
  return out;
}
