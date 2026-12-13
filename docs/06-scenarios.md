# 06 — Scenarios

## Schema (`src/scenarios/schema.ts`)
```ts
Scenario {
  id, tier (1–4), title, tagline, brief            // vague prompt shown first
  concepts: ConceptTag[]                            // awarded on pass
  clarify: { maxAsks, questions: [{ q, quality: 'critical'|'useful'|'irrelevant', answer }] }
  estimation: [{ id, label, unit, truth, steps: string[] }]   // back-of-the-envelope truth
  requestTypes: RequestType[]                       // traffic mix (see engine doc); needsWorker marks
                                                    // background work that only counts once a worker serves it
  peakRps, clientRttMs, workingSetGB, storageGB, concurrentConnections?
  dbStorageGB?               // the database's share of storageGB, when most of it is files in object
                             // storage; Postgres pays gp3 per copy and DynamoDB per GB on this (default: storageGB)
  timeline: { durationSec, keyframes: [tSec, multiplierOfPeak][] }
  requirements: { availability, p99Ms, budget, maxAsyncDelaySec?, maxDuplicates?, maxLostMessages? }
  externalServices?: [{ id, label, capacityRps, latencyMs, errorRate }]   // pre-placed, locked
  incident: { atSec, durationSec, failure, target, params, alert, symptoms, rootCause,
              diagnosisOptions: [{ text, correct }], teaching }
  hooks?: { extraTraffic?(design) }                 // e.g. polling load
  naiveSolution: Design      // MUST fail requirements (tested)
  referenceSolution: Design  // MUST pass requirements (tested)
}
```

## MVP scenarios

| # | Scenario | Tier | Core lesson | Hidden incident | Naive design fails because… | Reference fix |
|---|---|---|---|---|---|---|
| 1 | **URL Shortener** | 1 | read-heavy caching | Viral link plus cache expiry → **cache stampede** | 40k redirects/s hit one Postgres | LB → App ×N → Redis (coalescing) → Postgres + replica |
| 2 | **Rate Limiter / API platform** | 2 | rate limiting, abuse | **Credential-stuffing burst** of 10× malicious traffic | The app and DB serve attackers until they collapse | API Gateway with distributed rate limiting (Redis) |
| 3 | **Notification System** | 2 | async, retries, backpressure | Provider slows to 3s → **retry storm** | Synchronous provider calls with retries and no backoff | App → Kafka → Workers (backoff + jitter, breaker, DLQ) |
| 4 | **Chat System** | 3 | WebSockets, pub/sub, connection limits | **Reconnect storm** after a deploy | HTTP polling: 2M connections → huge read load | WebSocket app tier + Redis pub/sub + Kafka → workers → sharded Postgres |
| 5 | **News Feed** | 3 | fanout-on-write vs read | **Celebrity post** (huge fanout) | Fanout-on-read: every feed read hits the DB ×20 | Hybrid fanout via Kafka + workers + Redis timelines |
| 6 | **File Upload** | 1 | presigned uploads, object storage, async processing | **Upload surge** of 3× → processing backlog | Bytes flow through app servers into Postgres | Client → Object Storage direct; storage events → Kafka → workers; downloads via CDN |
| 7 | **Payment System** | 3 | idempotency, timeouts, retries | Provider latency spike → client timeouts → **duplicate charges** | Retries with no idempotency key | Idempotency keys (Postgres/Redis) + sane timeouts + breaker |
| 8 | **Ride Sharing** | 3 | write-heavy geo, partitioning, hot shards | **Stadium event:** one city cell gets 40% of updates → hot shard | 250k location writes/s into Postgres | Location in Redis (sharded by fine geohash), history via Kafka |
| 9 | **Video Streaming** | 3 | CDN, egress, origin protection | **Premiere:** flash crowd plus a cold CDN | App servers stream bytes, so bandwidth and egress explode | CDN + origin shield → object storage; metadata API cached |
| 10 | **Multi-Tenant SaaS** | 4 | tenant isolation, connection pools | **Noisy neighbor** (one tenant ×20) | 30 app instances × 100 pool = 3,000 > 500 DB connections | Gateway tenant quotas, PgBouncer, Redis cache, tenant sharding |
| 11 | **Product Search** | 2 | search indexes, dual writes, index replicas | **A search node dies** during a sale | 7,200 full-text searches/s × 25-row-scan each on Postgres | Elasticsearch (5 large nodes, 1 replica) for search; Redis + Postgres for product pages |
| 13 | **Global Active-Active** | 4 | multi-region, DNS routing, RTO/RPO | **us-east region outage** (100 s) | Single region: EU users +80 ms, total outage, RPO = last backup | DNS latency routing + health checks (TTL 30 s), a stack per region, DynamoDB global table |
| 14 | **Survive a DDoS** | 4 | L7 floods, edge filtering | **HTTP flood of 25× normal** from a botnet | App servers serve bots until real users time out | WAF (managed rules + bot control + rate rule) → CDN for pages → LB |
| 15 | **RAG Assistant** | 4 | vector search, semantic cache, LLM limits | **LLM provider A throttles** (½ capacity, 2× latency) | Vector scans in Postgres + every question to one rate-limited provider; 3 s default timeouts | Vector DB (HNSW), Redis semantic cache, two providers, 10 s timeouts on the request path |
| 12 | **IoT Telemetry** | 3 | write-heavy storage, partition keys, queues as buffers | **Firmware update**: devices resend buffered readings (1.7× ingest) | 58k writes/s against one Postgres primary | App → Kafka (24 partitions) → workers → Cassandra (10 nodes, RF 3, QUORUM, device+day key) |
| 16 | **Flash Sale** | 3 | hot keys, queue-based load leveling, partition keys | **Influencer link**: more traffic piles onto the one hot product | Synchronous orders wait on the hot inventory row: 40% success, p99 3 s | Redis for the page; orders → Kafka keyed by order id → 6 workers → XLarge Postgres + standby |
| 17 | **Concert Ticketing** | 4 | distributed locks, lock rate vs consensus, connection limits | **Second date announced**: 1.4× surge on the on-sale peak | Seat locks in a 3-node ZooKeeper: 16K lock ops/s on an ensemble that commits ~8K | Seat holds as Redis keys with expiry (SET NX PX); checkout → Kafka → workers; PgBouncer for 24 app instances |
| 18 | **Game Leaderboard** | 2 | sorted sets, local caches, failover windows | **Cache node reboots**: Redis fails over in ~10 s | Ranks computed with SQL (sort / COUNT over millions of rows): 29% success | Redis sorted set + replica, local copy of the top 100 on each app server, Postgres with 2 read replicas |
| 19 | **Web Crawler** | 3 | Little's law, async I/O, URL frontier | **Sites slow down 5×** | Synchronous fetching in the API: threads wait on slow sites | API → Kafka frontier → 6 async workers (1,000 fetches each) with timeouts, backoff and a breaker → Postgres |

**Random challenges** (`scenarios/generator.ts`). `getScenario('random-<seed>')` (Medium) or
`getScenario('random-<easy|hard|expert>-<seed>')` regenerates a seeded challenge with these steps:
1. Pick a family and draw its numbers. Implicit ids draw from read-heavy API, event ingestion and
   media delivery only, so old seeds stay the same challenge. Ids that name a family,
   `random-<read|ingest|media|search|jobs>-[difficulty-]<seed>`, can also use the search-heavy
   catalog (Elasticsearch sized at ~50% per node, medium nodes when three are enough) and background
   jobs (Kafka → large workers sized by `processingCost`, Postgres sharded by job id past ~3K jobs/s,
   2-minute delay limit). `randomChallengeId(seed, difficulty)` rolls a new id across every family
   (no ingestion or jobs on Easy).
2. Size a reference design from those numbers, with ~40% headroom (more on Hard/Expert).
3. Measure the reference's cost and set the budget above it by the difficulty's slack.
4. Pick an incident it survives (a cache stampede, a search node dying, or a traffic burst).
5. Generate clarify questions and estimates from the same numbers.

| Difficulty | Traffic | Targets | Budget slack | Incident | Clarify asks |
|---|---|---|---|---|---|
| Easy | 0.25× medium (no ingestion) | p99 300–500 ms, 99–99.5% | 60% | 1.2× burst | 6, plus a hint naming the parts |
| Medium | 5K–60K req/s | p99 150–400 ms, 99.5–99.9% | 30% | 1.3× burst | 5 |
| Hard | 2× | p99 120–250 ms, 99.9% | 15% | 1.45× burst | 4 |
| Expert | 3.5× | p99 100–200 ms, 99.95% | 8% | 1.6× burst | 3 |

All difficulties draw from the rng in the same order, so Medium seeds are unchanged from before
difficulties existed. `generator.test.ts` checks, for 12 seeds per difficulty (and 6 per difficulty
for the search and jobs families), that the reference passes and the naive design fails, that each
step up is harder, and that naming the family a seed already draws does not change its numbers.
Each generated challenge carries a solution guide from `generatorSolution.ts`.

**Cost challenges** (`scenarios/costChallenges.ts`). `getScenario('cost-<baseId>')` turns a scenario
into "cut the bill": the canvas starts from a working but bloated design (~1.7–2× the reference's
cost) and the budget is tight (the reference uses ~86–95% of it). Bases: URL shortener,
notifications, product search, IoT telemetry. `COST_CHALLENGES` lists them for the home page; each
guide shows where the money goes, the starting design and an over-cut design that fails the brief.
`costChallenges.test.ts` checks that the starting design fails only on budget at the quoted cost,
the reference passes, and the over-cut design fails on something other than cost.

## Study path (linear)
`STUDY_PATH` in `scenarios/index.ts` is the order of the linear mode: the five guided lessons
(`scenarios/lessons.ts`), then every interview scenario sorted by tier. Level *n* unlocks when
level *n−1* has passed (or when it was already played from the free grid). Lessons set
`guide: { insight, components }`: the brief shows the contract (targets, budget, traffic shape),
the key insight and a "Meet your components" card per kind (from the component's `learn` field),
and the library lists those kinds as "Recommended for this level". Lessons still have clarify and
estimate data, so "Interview mode" works on them too.

| # | Lesson | Introduces | Incident | Naive design fails because… |
|---|---|---|---|---|
| 1 | The request path | App Server, Postgres | Deploy restarts the server (node down) | One server instance: 40 s of 100% errors |
| 2 | The static site | CDN, Object Storage | 1.5× burst | Users 120 ms from a bucket: p99 259 ms (at 14 TB/month, CDN and bucket bandwidth cost about the same) |
| 3 | Spread the load | Load Balancer | An app instance dies | One large server: CPU at 105% at peak |
| 4 | Cache the hot reads | Redis | 1.3× burst | 23K reads/s on a 20K reads/s database (an XLarge DB without a cache is over budget) |
| 5 | Queue the work | SQS, Worker | Database restarts for 20 s | Synchronous vote writes fail during the restart (a standby does not help) |

Every scenario also includes:
- **Clarify:** 10–14 questions (≈4–6 critical, several useful, 2–3 irrelevant traps).
- **Estimate:** 4–6 quantities with worked steps, e.g. `1B redirects/day ÷ 86,400 ≈ 11.6K/s avg × ~3.5 peak factor ≈ 40K/s`.
- **Teaching:** what happened, why, signals, fixes, tradeoffs, senior view.
- **Solution guide** (`scenarios/solutions/<id>.ts`, shown on the review page): a walkthrough that
  derives the reference from the numbers, a note for every reference node, 3–5 alternative designs
  (pros, cons, when to choose them) and real-world facts with sources. Alternatives with a `design`
  are simulated on the review page; their `expect` (pass/fail) is checked by `solutions.test.ts`, so
  their text can quote measured costs and availability. Generated challenges build their guide from
  the same numbers as their reference (`scenarios/generatorSolution.ts`); those alternatives have no
  `expect` because the verdict depends on the seed.

## Backlog (roadmap; ~100 scenarios by tier)
**Beginner:** static website, three-tier web app, background job system, pastebin, simple blog with comments.
**Intermediate:** search autocomplete (P99 < 100ms), image processing, distributed counter (Redis vs DB vs CRDT), nearby places (geo index), job scheduler, web crawler, leaderboard.
**Advanced:** WhatsApp (100M concurrent), Slack (100K-member channels), YouTube (upload → transcode → CDN), Netflix, Uber matching, Amazon flash sale (inventory race / overselling), Twitter timeline + trending, Instagram, Dropbox (chunking, dedup, sync conflicts), Google Docs (OT/CRDT), ticketing (Ticketmaster queueing).
**Distributed systems builds:** build DynamoDB (consistent hashing, quorum, vector clocks), build Kafka (partitions, ISR, offsets), build Redis Cluster, Postgres sharding (hash/range/tenant/geo), distributed lock (Redis vs ZooKeeper vs etcd, fencing tokens), leader election (Raft), distributed scheduler, ID generation (Snowflake, clock drift).
**Senior / staff incidents:** retry storm, cache stampede, cache avalanche, cache penetration, DB hot partition, Kafka hot partition, connection explosion, memory leak, cascading failure (bulkheads), split brain, region failure (active/active vs passive), replication lag, disk full (WAL), bad deployment (canary + rollback), DNS failure, certificate expiry, third-party outage (fallback provider), partial transaction (saga), queue explosion (load shedding), celebrity user, noisy neighbor, global active-active (conflict resolution), event ordering, exactly-once (effectively-once).
**AI systems:** RAG platform, LLM gateway / model router, inference autoscaling (GPU exhaustion), token explosion, provider outage fallback, prompt injection.
