# 09 — Roadmap

## Phase 1: MVP (this build)
- [x] Context and design docs
- [x] Flow-level deterministic engine (11 components, retries/breakers/timeouts, hot keys, pools, Kafka lag)
- [x] Canvas, library, inspector, traffic panel (presets 100 → 100M, patterns), live metrics, bottleneck detection, animated flow, cost meter
- [x] 10 scenarios with the full loop: clarify, estimate, design, run, incident, investigate, diagnose, review, postmortem
- [x] Chaos panel and sandbox
- [x] Scoring (8 dimensions), rule-based reviewer, versions, diff, replay compare
- [x] Progression: ranks, concepts, stats

### Known MVP limitations / next polish
- [x] Heavy work off the main thread: scenario evaluation (~1 s of headless simulation) runs in a Web Worker. The live simulation stays on the main thread; it is cheap per tick (<50 nodes).
- [x] Sandbox request mix covers reads, writes, static, search queries, locks and ids; changing it no longer restarts the run.
- [x] UI/state audit fixes: draft autosave scoped to its owner, undo across version loads and deletions, clarify/estimate answers persisted with drafts, stats counted once, design validation on load/import, numeric field clamping, unique version names.
- Still statistical by design: one consumer group per worker node; read-your-writes and ordering tracked as rates (see the labs for per-request models).

## Phase 2: Labs & depth
- [x] Labs framework: lab registry, challenges (auto-detected + quiz), points and concepts, lazy-loaded UI ([10-labs.md](10-labs.md))
- [x] Raft lab: leader election, log replication, crash/restart, partitions and split brain, packet loss, safety checks
- [x] Quorum lab: N/R/W, replication lag, read repair, anti-entropy, R × W staleness/availability/latency matrix
- [x] Consistent hashing lab: ring vs mod N, virtual nodes, load balance
- [x] Rate-limiting algorithms lab: fixed window, sliding log, sliding counter, token bucket, leaky bucket
- [x] Consistency lab: eventual, read-your-writes, monotonic, causal, strong on lagging replicas
- [x] Distributed locks lab: leases, GC pauses, lease checks, fencing tokens
- [x] Clocks lab: clock skew, last-write-wins, Lamport clocks, vector clocks and siblings
- [x] Transactions lab: two-phase commit (blocking on coordinator crash) vs orchestrated saga (compensations)
- [x] Labs: gossip & phi-accrual failure detection, CRDTs (PN-counter, OR-Set), Paxos, Raft read-index reads
- [x] Kafka internals lab: partitions, ISR, high watermark, acks + min.insync.replicas, unclean election, consumer groups, eager vs cooperative rebalancing
- [x] More components: DNS (failover + TTL), WAF, Cassandra, DynamoDB, Elasticsearch, SQS, Memcached, coordination service (ZooKeeper/etcd), ID generator, plus the Product Search and IoT Telemetry scenarios that need them
- [x] On-Call mode: 5 shifts. Inherit a running system, get paged, use runbook actions (rollback, restart, failover) and live design changes, hold the SLO ([11-oncall.md](11-oncall.md))
- [x] Deploy drills: rolling, blue/green and canary rollouts of 4 releases (good, erroring, slow, leaking), per-version canary analysis with sampling noise, error budget
- [x] On-call: shifts on other scenarios (Kafka backlog, hot partition, region failover), a multi-incident shift, feature-flag kill switches, a false-alarm shift (alert fatigue)

## Phase 3: AI interviewer (deferred)
Skipped for now: it needs an Anthropic API key (user-provided) or a backend proxy. The rule-based reviewer covers the design questions offline.
- Staff Engineer interviewer powered by Claude, adapting to the design (Postgres questions for Postgres, partition and lag questions for Kafka…)
- Requirements clarification that scores free-form questions

## Phase 4: Scale & realism
- [x] Multi-region: node regions, cross-region RTT on edges, user geography, DNS latency routing with health-checked failover, region outages, DynamoDB global tables, Postgres cross-region replicas, the **Global Active-Active** scenario
- [x] SLO mode: RTO and RPO requirements checked by evaluation; security: the **Survive a DDoS** scenario (WAF + CDN), credential stuffing (Rate Limiter), tenant-leakage and multi-region reviewer questions
- [x] Kubernetes: VM vs pod runtime (HPA boot 15 s vs 45 s), memory limits → OOMKill, PodDisruptionBudgets and node drains, the **Cluster upgrade** on-call shift; cloud catalogs (AWS / GCP / Azure names, indicative price factors)
- [x] Stream processing lab (event time, watermarks, allowed lateness); Vector DB component and the **RAG Assistant** scenario (semantic cache, LLM rate limits, two providers)
- [x] Scenario generator: seeded random challenges (read API, ingestion, media) with a sized reference design and a budget from its measured cost
- [x] Random challenge difficulties (Easy → Expert) and "Surprise me"; linear study path with five guided lessons ("Meet your components"); mission result with stars and budget saved; library search, per-level recommendations and prices; Brief tab beside the canvas
- [x] Test cases per submission (normal load, incident, bonus 2× surge and component failure), "predict before you play", wiring hints for unconnected components
- [x] Production hardening: error boundaries, evaluation timeout/fallback and error state, validated saved data, stale-chunk reload, small-screen notice, reset/download data, CSP on builds, CI workflow, deploy docs
- [x] Web Worker for evaluation (see above)
- Later: Rust/WASM hot paths, GeoDNS per-country routing, multi-DC Cassandra, cross-region transfer pricing

## Phase 5: Community (needs a server)
- Backend (Node/Go + Postgres): accounts, shareable design links, leaderboards
- Challenges ("1M RPS under $5,000/month"), tournaments, classroom mode (teacher sets scenario/traffic/budget/SLA; compare student architectures)
