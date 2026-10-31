# ADR-0002: Flow-level discrete-time simulation + sampled tracing

**Status:** Accepted (2026-10-30)

## Context
The spec asks for a deterministic discrete-event simulation. Players set traffic from 100
to 100M req/s. A per-request DES at 1M RPS would need about 10⁸ events per simulated
minute, which is far beyond a browser's budget. It also could not run "instantly" for
scoring and tests.

## Decision
Simulate **rates (flows)**, not individual requests, on a fixed 100ms tick:
- Per-node capacity, utilization, bounded backlogs and drops, using queueing-theory latency (Sakasegawa M/M/c).
- End-to-end success and mean latency computed analytically over the forward graph.
- Retries, breakers, timeouts and Little's-law concurrency limits feed back with a one-tick lag. That lag acts like real retry and backoff delay, and the feedback is what makes cascading failures emerge.
- A **sampled tracer**: a few hundred seeded probe requests per tick walk the graph, producing p50/p95/p99, the animated dots and the investigation traces.

## Consequences
- Cost does not depend on traffic volume: 100M RPS costs the same to simulate as 100 RPS.
- The results are approximations, but stable and explainable: every number comes from a formula we can show the player.
- Effects that need per-request identity (exact ordering violations, exact lock contention) are modeled statistically or deferred to the dedicated "labs" (roadmap), which can use true DES at small scale.
