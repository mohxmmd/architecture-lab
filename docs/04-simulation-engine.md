# 04 — Simulation Engine

A **deterministic, discrete-time, flow-level queueing-network simulation** with **sampled
request tracing**. ADR-0002 explains why the engine does not simulate each request.

## Clock & determinism
- A fixed tick of `dt = 0.1s` of simulated time. Wall-clock speed (1×/5×/20×) only changes how many ticks run per animation frame.
- All randomness comes from a seeded mulberry32 PRNG, so the same design, traffic, seed and failures always produce identical frames.

## Vocabulary
- **RequestType:** a scenario-defined kind of request, e.g. `redirect`, `create`, `upload-bytes`. Each one has a class (`read|write|static|media|upload|realtime`), a share of traffic, request/response size, and optional flags: `cacheable`, `asyncOk`, `external`, `sideEffect`, `dbOps`, `fanoutWrite`, `hotKeyShare`, `fineHotKeyShare`, `malicious`, `tenant`.
- **Flow:** `Record<requestTypeId, rps>`, the rate of each request type on an edge or at a node.
- **Forward:** a node's decision to send flow to a neighbor. There are three modes:
  - `split`: the request goes to **one** of several targets (load balancing). Weights sum to 1.
  - `call`: the node **depends** on the target. `k` = expected calls per request (`k<1` is probabilistic, as with cache misses; `k>1` is fanout). `optional` calls do not fail the parent (a cache miss falls back to the DB).
  - `async`: the request is handed off (Kafka → worker). It counts toward the async delay, not the user's latency.

## Per tick
```
1. Apply active failures → per-node modifiers (down, latency×, capacity×, error%, hot key, cold cache…)
2. Clients emit traffic: rps(t) × request mix × incident traffic multipliers
3. For each node in topological order:
     inflow = Σ incoming forwards + carried backlog + scheduled retries
     ComponentDefinition.process(inflow, ctx) →
        capacity, utilization (per resource), served / dropped / queued,
        own latency, forwards[]
     engine adds retries on call-edges (using the child's failure prob from the previous tick),
     enforces circuit breakers, removes deduplicated retries at idempotent nodes
4. Bottom-up over the forward graph: per node × type
     success(n) = (1 − fail_n) · Σ_split w·success(child) · Π_call callSuccess(child)
     latency(n) = own_n + Σ_split w·lat(child) + Σ_call k·E[min(lat(child), timeout)]
5. Sampled tracer: ~300 seeded probe requests walk the graph (lognormal per-hop latency,
   Bernoulli calls, timeouts, retries) → p50/p95/p99 + example traces
6. Emit a SimFrame (global + per-node metrics), update runtime state (backlogs, lag, breakers,
   autoscaling, replication lag)
```

## Capacity & queueing
- `capacity = perInstance × instances × capacityMod`. Each component defines its resources (CPU, connections, bandwidth, write capacity, hot shard…) and reports the **limiting resource**. That resource's name appears in bottleneck explanations.
- Utilization is `ρ = offered / capacity`.
  - **ρ < 1:** the waiting time uses the Sakasegawa M/M/c approximation, `Wq ≈ S · ρ^(√(2(c+1))−1) / (c(1−ρ))`, where c is the parallelism. Many small servers queue far less than one big one at the same ρ.
  - **ρ ≥ 1:** the excess goes into a bounded backlog (`maxQueueSec` of capacity). Queue wait is `backlog / capacity`. Anything beyond the bound is **dropped** and counts as errors (503s).
- **Tail widening:** per-hop latency is lognormal with σ = 0.25 + 1.0·min(ρ,1)⁶, so the p99 explodes before the mean does. Real systems behave the same way.
- **Little's-law concurrency cap** (app servers, workers): `maxRps = threads / downstreamLatency`. When a dependency slows down, the caller's throughput collapses. Cascading failures emerge from this rule.

## Resource models (catalog)
| Resource | Model |
|---|---|
| Cache hit ratio | `maxHit × min(1, memory / workingSet)^0.5 × warmness`. An expired hot key (stampede) sends that key's share to the DB unless request coalescing or SWR is on. |
| Hot keys / partitions | `hottest shard share = hot + (1 − hot)/shards`. Utilization is measured on the **hottest** shard. A fine-grained partition key lowers `hot`. |
| DB connections | `demand = Σ upstream instances × poolSize`. If `demand > maxConnections` without a pooler, a fraction `1 − max/demand` fails ("too many clients"). |
| Replication lag | grows while `writes/shard > replica apply rate`. Stale reads are tracked. |
| Kafka | ingest limited by broker count. Consumption = `min(consumers, partitions) × per-consumer rate`. Lag accumulates. Async delay = `lag / consumption rate`. |
| Bandwidth | `rps × respKB` vs NIC capacity. CDN and object-storage egress is charged per GB. |
| WebSocket connections | `concurrent connections` vs `instances × maxConnsPerInstance`. |

## Resilience mechanics (per edge config)
- **Timeout:** `P(timeout) = P(lat(child) > timeout)` (lognormal tail). A timed-out call fails, but **the child keeps doing the work**, so the work is wasted.
- **Retries:** `extra = base × Σ_{k=1..r} e^k`, where `e` is the child's failure probability from the previous tick.
  - Without backoff, retries land in the same tick.
  - With exponential backoff, they are delayed `2^k` ticks.
  - With jitter, they are spread across that window.
  - The **retry budget** caps extra flow at a share of the base flow.
- **Circuit breaker:** closed → open when the 1s-average `e > 50%`. While open, calls fail fast (no load sent downstream) for 5s. Half-open lets 10% through. It closes again when `e < 20%`.
- **Retry storms emerge:** a slow child → timeouts → retries → more load → slower child → more retries.
- **Queue consumers and backoff:** a worker whose edge backs off re-queues the failed message and frees its
  thread; without backoff the thread retries back to back, so its effective call time is `timeout × attempts`
  and the pool drains the queue more slowly. Bounded worker concurrency also caps how hard workers can hit a
  degraded provider, which is why the queued design survives a slow provider and the synchronous one does not.
- **Health checks:** when one instance of a multi-instance node dies (`node_down`), the node sets
  `mods.deadShare = 1/instances`. A load balancer with health checks off keeps sending that share to the dead
  instance, and those requests fail (502s in the logs). With health checks on, it routes around it.
- **Background work:** a request type with `needsWorker` (photo thumbnails) is only complete once a worker
  serves it. If no worker processes it for 10 s, the async delay is reported as 3,600 s ("never").
- **Idempotency:** retries that follow a timeout are tagged. They reach a node with `sideEffect` handling, such as a payment provider, and are counted as **duplicate side effects**, unless an upstream node has idempotency keys enabled together with a key store (Redis or Postgres neighbor). That node then answers retries from the store.

## Health
| State | Rule |
|---|---|
| Down | failure flag set |
| Failing | errors > 5% |
| Saturated | ρ ≥ 1 or the backlog is growing |
| Warning | ρ ≥ 0.75 |
| Recovering | failure just cleared and the backlog is draining |
| Healthy | otherwise |

## Outputs
- `SimFrame` = `{ t, offeredRps, goodputRps, errorRate, p50, p95, p99, blockedRps, asyncDelaySec, duplicatesPerSec, lostPerSec, staleReadRate, costPerMonth, nodes: { [id]: NodeMetrics } }`
- `NodeMetrics` = `{ inRps, servedRps, droppedRps, utilization, limitingResource, latencyMs, errorRate, health, instances, queue, extra (lag, hitRatio, connections, replLag…) }`
- **Analysis:** bottleneck = the highest-utilization node on the live path, with a generated explanation that includes the numbers. `findMaxSustainableRps()` binary-searches a traffic multiplier with short steady-state runs (errors < 1% and p99 within target).

## Extension points
- **New component:** a `ComponentDefinition` with `process()`, `cost()`, `configSchema`, `tradeoffs` and `failureModes`.
- **New failure:** an entry in `FAILURES` with `apply(mods, params, t)`, symptoms and teaching text.
- **Scenario hooks:** `extraTraffic(design)`, for example HTTP polling load when WebSockets are not used.

## Regions (`engine/regions.ts`)
- **Placement.** Nodes may set `region` (`us-east` default, `eu-west`, `ap-south`). Users are spread by
  `scenario.userRegions`. Clients, DNS, CDN edges and external providers are global.
- **Network time** (`Simulator.net(edge)`):
  - A node → node edge across regions adds the RTT between them (us↔eu 80 ms, us↔ap 200 ms, eu↔ap 130 ms).
  - An edge from users (a client or a DNS answer) adds the RTT with probability equal to the share of that edge's users who are in another region. DNS publishes that share per target as `state["remote:<id>"]`.
  - The analytic model adds the mean; the Monte-Carlo walk samples it, so p99 is bimodal.
  - Calls to a DynamoDB global table never cross regions, because a replica sits next to every caller.
- **Regional failures.** A failure with `regional: true` (`region_outage`) targets a region name and is applied to every non-global node in it. Survival rules are kind-specific: global tables survive, and a Postgres cross-region replica is promoted after 60 s.
- **RTO and RPO.** `evaluate()` measures RTO as the time from the incident until the error rate stays under 1%. RPO is the worst `extra.rpoSec` that a hit database reported on the last healthy frame: replication lag for async cross-region copies, and 3,600 s ("restore from backup") otherwise.

## Cloud catalogs (`engine/clouds.ts`, `catalog/clouds.ts`)
`platform.cloud` selects indicative per-kind price factors in `costBreakdown()` and product
names in the UI. Capacity and behavior do not change.

## Cost
- Usage-based lines use an EMA of each node's traffic (offered flow, and `servedFlow` for services that do
  not bill rejected requests, like DynamoDB), scaled to the scenario's average rps.
- **Autoscaled nodes** bill their average instance count scaled to average traffic, clamped to
  `[instances, maxInstances]`, not the configured minimum or the peak.
- `platform.pricingModel` (`committed` default, or `onDemand`) reaches cost functions as
  `UsageContext.pricingModel`: always-on EC2 compute (app servers, workers, coordination, ID generators,
  Cassandra) costs more on demand; managed services are already on-demand list prices.
- **Storage:** object storage bills `context.storageGB`; databases bill `context.dbStorageGB ?? storageGB`
  (Postgres per copy on gp3, DynamoDB per region). Scenarios whose `storageGB` is mostly files set `dbStorageGB`.
- `evaluate()` reads the bill in steady state, just before the incident, so an outage or failover at the
  end of the run does not skew usage lines.

## Kubernetes runtime
App servers and workers can set `runtime: 'k8s'`:
- Autoscaled pods join after 15 s instead of 45 s.
- With `memoryLimits`, a memory leak becomes staggered OOMKill restarts: bounded latency, a constant share of pods restarting, and `OOMKILLED` logs.
- `node_drain` evicts pods one at a time with `pdb: true`. Without it, a drain takes every replica packed on the node (~8 per node), so small deployments go fully down.

## Running a different request mix live
`Simulator.setTypes()` swaps the request mix of a running simulation (the sandbox uses it), keeping
runtime state, history and active failures.
