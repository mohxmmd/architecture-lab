# 05 — Component Catalog

Numbers are **approximate but proportionally realistic**. They are tuned to teach, not to
benchmark. The source of truth is `src/catalog/<kind>.ts`. Keep this table in sync with it.

**Prices** follow AWS us-east-1 public list prices. Shared unit prices and volume tiers (internet
egress, CloudFront, ALB LCUs, API Gateway, ElastiCache, DynamoDB) live in `src/catalog/pricing.ts`.
Always-on compute uses Graviton with a 1-year Savings Plan (on-demand is ~1.5× higher). Each
component's `pricing` field explains which real product and SKU its cost line stands for; the
review page's solution panel shows it.
`platform.pricingModel: 'onDemand'` prices always-on EC2 compute at on-demand list (1.5×; Cassandra ×1.11).
Autoscaled pools are billed for their average instance count, not their minimum or peak.

## MVP components

| Kind | Role | Per-instance capacity | Base latency | Cost (USD/mo) | Key config |
|---|---|---|---|---|---|
| **Client** | source | — | client RTT from scenario (default 40ms) | — | (edge retry policy) |
| **CDN** | edge cache | ~50M rps (effectively unbounded) | 15ms at edge | CloudFront list tiers: $0.085/GB (first 10 TB) down to $0.02/GB (over 5 PB) + $1.00/M HTTPS requests | hit ratio, origin shield, cache API responses |
| **Load Balancer** | split | 250k rps / node | 1ms | $16.43/node (ALB hourly) + $5.84 per LCU-month (LCU = max of GB/hour processed, new connections ÷ 25) | nodes, health checks (off: a dead instance keeps getting its share of requests) |
| **API Gateway** | split + policy | self-hosted 20k rps/node · managed unbounded | 3ms (+2 auth) | self-hosted $150/node · managed $3.50/M req, tiered down to $1.51/M | mode, auth, rate limiting (off/local/distributed), tenant quotas (exact with distributed counters or managed mode; per-node counters let a tenant through N× on N nodes) |
| **App Server** | compute | small/medium/large: 1.5k/3k/6k CPU ops/s · 200 threads · 1.25 GB/s NIC | 5ms | $35 / $70 / $140 (Graviton, 1-year Savings Plan) + tiered internet egress | instances, size, autoscale (+max), DB pool size, WebSocket mode, local cache, idempotency keys, fanout strategy |
| **Worker** | async compute | same CPU · 50 concurrent jobs | 5ms | $35 / $70 / $140 (Graviton, 1-year Savings Plan) + tiered internet egress | instances, size, idempotency keys, fanout strategy |
| **Redis** | cache / KV / pub-sub | 100k ops/s per shard (+80k reads per replica) | 0.5ms | $13 per GB of memory per node (ElastiCache r7g) | shards, replicas/shard, memory GB, request coalescing, stale-while-revalidate, TTL jitter, partition key |
| **PostgreSQL** | relational DB | small→xlarge: 5k/10k/20k/40k reads/s · 1.5k/3k/6k/12k writes/s per shard | 2ms read · 5ms write | $180 / $360 / $720 / $1440 per node + gp3 storage $0.115/GB-month per copy (primary, standby, each replica) | size, read replicas, shards, max connections, pooler (PgBouncer), standby (Multi-AZ), partition key |
| **Kafka** | log / queue | 150k msgs/s per broker · 30k msgs/s per partition | 4ms publish (acks=all) | $250/broker | brokers, partitions, replication factor, DLQ |
| **Object Storage** | blob store | ~1M rps | 30ms + transfer | $0.023/GB-mo + $0.40/M GET + $5/M PUT + internet egress tiers $0.09 → $0.05/GB | storage class (n/a in MVP) |
| **External Service** | 3rd-party provider (scenario-placed) | scenario rate limit | scenario | per-call (business cost, not counted) | — |

## Phase 2 components
| Kind | Role | Capacity model | Base latency | Cost (USD/mo) | Key config |
|---|---|---|---|---|---|
| **DNS** | `dns` (entry routing, not a proxy) | unbounded | ~0.4ms amortized (2% of requests look up) | $0.50 zone + $0.40/M lookups (+ health checks, secondary provider) | routing (simple / failover), TTL, health checks, secondary provider |
| **WAF** | `waf` (edge filter) | unbounded (managed) | 1ms | $5 ACL + rules + $0.60/M req (+ bot control) | managed rules, bot control, rate-based rule |
| **Memcached** | `cache` | 400k ops/s per node (multi-threaded) | 0.4ms | $12 per GB per node | nodes, memory, consistent vs mod-N hashing |
| **Cassandra** | `db` (leaderless) | 25k writes/s and 10k reads/s per node, ÷ replicas touched | 2ms write · 4ms read, × consistency wait | $450/node (local NVMe) + cross-AZ replication $0.02/GB per extra replica | nodes, replication factor, consistency (ONE / QUORUM / ALL), partition key |
| **DynamoDB** | `db` (managed) | on-demand 40k units/s quota or provisioned RCU/WCU; **1k WCU / 3k RCU per partition key** | 5ms | on-demand $0.625/M writes, $0.125/M reads (Nov 2024 prices); provisioned per unit-hour; $0.25/GB of `dbStorageGB` (per region for global tables); throttled requests are not billed | mode, RCU, WCU, consistent reads, partition key |
| **Elasticsearch** | `search` | small/medium/large: 400/900/2,000 searches/s per node; indexing ÷ (1 + replicas), ×0.6 at 1 s refresh | 12ms search · 5ms index | $180 / $360 / $720 per node | data nodes, size, replicas, refresh interval |
| **Message Queue (SQS)** | `queue` (competing consumers) | standard unbounded · FIFO 3k msgs/s | 12ms | $0.40/M requests (×3 per message), FIFO $0.50 | standard / FIFO, DLQ, visibility timeout |
| **Coordination (ZooKeeper / etcd)** | `coord` | 4k/8k/15k consensus writes/s, slower with more nodes | 2ms + 0.4ms per node | 1.2 × instance price per node | ensemble size, size |
| **Vector Database** | `search` (ANN) | HNSW low/medium/high: 3,000/1,500/600 queries/s per copy (recall 0.90/0.97/0.995); IVF ~half; flat 40 | 4–250ms by index | $400 per node copy | nodes, replicas, index (HNSW/IVF/flat), search breadth |
| **ID Generator** | `idgen` | Snowflake 4M ids/s per node · ticket server 5k/s per node | 0.3ms · 3ms | $35 / $120 per node | scheme, nodes |

**Phase 4 options on existing components.**
- **App Server / Worker:** `runtime` (VM / Kubernetes), `memoryLimits`, `pdb`.
- **DynamoDB:** `globalTable` (multi-region, ~1 s RPO, writes and storage billed per region).
- **PostgreSQL:** `crossRegionReplica` (survives a region outage after a ~60 s promotion; RPO = replication lag).
- **DNS:** `latency` routing (each user region goes to its nearest region).
- **Any regional node:** `region`.

A semantic cache works with the existing Redis: a cacheable request that would call a search index or an external provider only does so on a cache miss.

**How the new roles are used.** Request types carry three flags that the app and workers route on:
- `search` queries go to a search index, or cost `searchCost` database operations (a scan) without one.
- `indexed` writes also update the index.
- `needsLock` types take a lock: coordination service, else Redis, else a row lock.
- `needsId` types call the ID generator.

Clients, CDNs, DNS and WAFs route entry traffic with `pickEntry` (static content to a CDN, the rest to the first gateway, LB or app).

**Failure behavior (node_down).**
- Memcached cools the dead node's key share (nearly all keys with mod-N), recovering over ~90 s.
- Cassandra fails `RF/N` of requests only when `RF − 1` live replicas cannot satisfy the consistency level.
- Elasticsearch without replicas loses its shards (errors).
- ZooKeeper with 3+ nodes has a ~2 s election; with fewer it loses the majority.
- DNS goes down unless there is a secondary provider.
- DNS failover detection counts only while health checks are on (~30 s), then shifts traffic at the speed of the TTL.

### Platform (global, not a node): observability
| Toggle | Cost | Effect in incidents |
|---|---|---|
| Metrics | $20 per node | Without it, Investigate shows only client-side symptoms. |
| Logs | $0.10/GB ingested (~0.3KB per request) | Without it, there is no log tab. |
| Tracing | $50 + 1% sampled spans | Without it, there are no trace waterfalls. |
| Alerting | free (requires metrics) | Without it, the incident is detected late, which lowers the detection score. |

## Library
Search box, a "Recommended for this level" section for study-path lessons (ticked once on the
canvas), and each block's monthly cost at its default config with no traffic (`baseMonthlyCost`;
"per use" when it is all usage-based). Components a lesson introduces have an optional `learn`
briefing (why it matters, scaling behavior, real world, pairs well with): App Server, Postgres,
Load Balancer, Redis, CDN, Object Storage, SQS, Worker.

Clients connected straight to object storage get static and media requests when no CDN is
connected (a public bucket); uploads always go there.

## Tradeoffs (shown in the library)
### PostgreSQL
**Pros:** strong consistency, transactions, rich relational queries, mature tooling.
**Cons:** writes scale vertically (one primary per shard), connection limits (each connection is a process), replication lag on replicas, and resharding is painful.
**Failure modes:** primary failure (no standby means a long RTO), connection exhaustion, hot partition, replication lag, disk full.

### Redis
**Pros:** sub-millisecond latency, ~100k ops/s per shard, versatile (cache, counters, pub/sub, geo, locks).
**Cons:** data lives in memory (cost per GB), single-threaded per shard (one hot key overloads one shard), persistence and failover tradeoffs.
**Failure modes:** cache stampede, cold cache after a flush, hot key, memory exhaustion leading to eviction.

### Kafka
**Pros:** durable replayable log, very high throughput, decouples producers from consumers, absorbs spikes.
**Cons:** operational complexity, ordering only within a partition, consumer parallelism capped by partition count, consumer lag, async adds delay.
**Failure modes:** consumer lag, hot partition, broker loss, poison messages (without a DLQ).

### CDN
**Pros:** serves cacheable bytes near users, cuts origin load and egress cost.
**Cons:** invalidation is hard, dynamic or personalized content doesn't cache, a cold cache after a deploy or purge hits the origin.

### API Gateway
**Pros:** a central place for auth, rate limiting, quotas and routing.
**Cons:** another hop, a possible SPOF when self-hosted with one node, and managed per-request pricing gets very expensive at high RPS.

### App Server / Worker
**Pros:** stateless, so they scale horizontally. Autoscaling follows load.
**Cons:** thread pools couple you to downstream latency (Little's law). Autoscaling reacts in minutes, not seconds. More instances mean more DB connections.

### Object Storage
**Pros:** practically unlimited, durable, cheap per GB. Presigned URLs let clients upload directly.
**Cons:** higher latency than a DB, egress to the internet is expensive (put a CDN in front).

## Backlog components (roadmap)
GeoDNS / latency routing, Service Mesh, Rate Limiter (standalone), Kubernetes primitives
(Pod/HPA/PDB), Serverless functions, MySQL, MongoDB, CockroachDB/Spanner, ClickHouse,
time-series DB, vector DB, Pub/Sub, Flink, circuit breaker as a node,
Prometheus/Grafana/Jaeger, and multi-region primitives. Cloud-specific variants (AWS/GCP/Azure) map onto the same
behaviors with different cost tables.
