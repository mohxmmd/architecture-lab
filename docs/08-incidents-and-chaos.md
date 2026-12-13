# 08 — Incidents & Chaos

Every failure is defined in `src/engine/failures.ts` and works as a **modifier** on node
runtime state. The simulation produces the consequences. Nothing is scripted after the
failure is applied.

| Failure | Applies to | Modifier | Symptoms the player sees | Root cause chain | Fixes (tradeoffs) |
|---|---|---|---|---|---|
| **Node down** | any | `down`, or one instance of N: capacity × (1 − 1/N) and `deadShare` | errors spike; with LB health checks off, 1/N of requests keep failing (502) | lost capacity / SPOF | redundancy, standby, health checks |
| **Slow node / dependency** | any, external | latency ×k, capacity ×c | p99 ↑, thread pools saturate upstream, timeouts in logs | slow dependency → Little's law → cascade | timeouts, breaker, bulkheads, async (complexity) |
| **Capacity drop** | compute, DB | capacity ×c | CPU ↑, queueing ↑ | noisy host / CPU throttling | headroom, autoscaling (reaction delay) |
| **Cache stampede** | Redis | hot key expired | DB CPU 99%, hit ratio dips, p99 ↑ | expiry → thundering herd → DB overload | request coalescing, SWR (staleness), jittered TTL, lock (latency) |
| **Cold cache / flush** | Redis, CDN | warmness → 0, recovers | hit ratio collapses then recovers, origin overload | cold start | cache warming, origin shield, DB headroom |
| **Hot key / hot partition** | Redis, Postgres, Kafka | hot share boosted | one shard at 100% while others idle | skewed key → uneven load | finer partition key, key salting (fan-in cost), local cache, replicas |
| **Traffic spike** | client | traffic ×k | RPS ↑ everywhere | demand > capacity | autoscaling, queues, load shedding, rate limits |
| **Malicious burst** | client | malicious share ↑ | RPS ↑ from few clients, auth failures in logs | abuse | gateway rate limiting (distributed needs Redis), WAF |
| **Noisy neighbor** | client | one tenant's share ×k | everyone slows, one tenant dominates the logs | no tenant isolation | tenant quotas, fair scheduling, tenant sharding |
| **Bad deploy** | app, worker | error rate × `fraction`, latency mix, optional leak; "BAD_DEPLOY" log | errors (or p99) right after a deploy | regression | canary, metrics-based rollback. `fraction` is moved live by deploy drills |
| **Region outage** | every non-global node in a region (target = region name) | `down` (global tables survive; cross-region Postgres replica promoted after 60 s) | everything in one region fails at once | provider region failure | multi-region routing, replicated data (RTO = detection + TTL, RPO = replication lag) |
| **Node drain** (Kubernetes) | app, worker | capacity × (1 − 1/pods) with a PDB; all packed pods (~8/node) without | errors in 30 s bursts during upgrades | voluntary disruption without a PodDisruptionBudget | PDB, anti-affinity, N−1 capacity |
| **Memory leak** | app, worker | latency × (1+g), capacity ÷ (1+g/2), g grows with time; GC logs. On Kubernetes with memory limits: staggered OOMKill restarts instead | p99 creeps up over minutes, then collapse (VMs), or steady restarts (pods) | heap grows until GC thrashes | rollback the leaking build; restart only resets the clock |
| **Reconnect storm** | client | connect traffic ×k, or ×(1 + (k−1)/3) when every client edge uses jittered backoff | connections spike, LB/app saturate | synchronized reconnects | jittered client backoff, connection capacity headroom |
| **Provider degradation** | external | latency ×, capacity × | timeouts, retries ↑, worker lag | dependency slow + retries | backoff + jitter, retry budget, breaker, DLQ |
| **Replica lag** | Postgres | apply rate ×c | stale reads | writes > replica apply rate | read from primary for read-your-writes, scale writes |

## Incident flow in a scenario
1. At `incident.atSec` the failure activates. An **alert** shows symptoms only: "P99 180ms → 4.8s · Errors 0.2% → 17% · DB CPU 54% → 99% · Kafka: healthy".
2. **Investigate** tabs:
   - **Metrics:** per-node charts. Requires Metrics. Without it, only client-side RPS, errors and latency are shown.
   - **Logs:** generated from node state ("FATAL: sorry, too many clients already", "provider timeout after 2000ms (attempt 3/3)"). Requires Logs.
   - **Traces:** waterfall of sampled slow requests from the tracer. Requires Tracing.
   - **Service map:** the canvas, colored by health (always available).
   - **Recent deploys / config changes:** a scenario-defined event list.
3. **Diagnose:** pick the root cause from 4–5 options. The score depends on correctness and number of attempts.
4. **Fix:** change the design (live) and run again.

## Chaos panel (sandbox and post-pass)
Once a design places components in two or more regions, the panel also offers **Region outage**.
Kill node · Add latency · Reduce capacity · Hot key · Cache stampede · Flush cache ·
Traffic spike ×5 · Malicious burst · Slow dependency · Bad deploy · Clear all.

## On-call shifts and deploy drills
The failures above also drive the On-call mode (see [11-oncall.md](11-oncall.md)). Shifts script
them as events, and runbook actions clear them: rollback clears `bad_deploy` and a leak from the
last deploy; restart clears `slow`, `node_down` and resets a leak; failover clears `slow`,
`replica_lag` and `node_down` on a database. "Drop packets" (`packet_loss`) is only offered on
components whose behavior reads the error-rate modifier (app, worker, Postgres, external).
