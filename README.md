# Architecture Lab

> Design it. Run it. Break it. Fix it. Scale it.

A browser-based flight simulator for **system design and distributed systems**.
Don't just read about distributed systems. Build one, put traffic through it, break it,
investigate it, fix it, and understand why it broke.

## What you can do
- **Study path:** a linear course of 20 levels. Five guided lessons (request path, static site, load balancing, caching, queues) each introduce one or two components with a "Meet your components" briefing; then every scenario from fundamentals to staff level. Each level unlocks the next.
- **Random challenges** at Easy, Medium, Hard or Expert (or "Surprise me"): a fresh, solvable system to design from a seed. Share the seed and compare designs and budgets.
- **Predict, then find out:** before the verdict, commit to what will break first.
- **Test cases and a mission rating:** every submission runs normal load, the hidden incident, a 2× surge and a component failure, then shows 0–3 stars, a grade and the budget you saved per month and year.
- **Pick a scenario** such as a URL shortener, payment system or video streaming. You ask clarifying questions, estimate the scale, then design.
- **Design on a canvas** using real components: DNS, WAF, CDN, load balancer, API gateway, app servers, workers, Redis, Memcached, PostgreSQL, Cassandra, DynamoDB, Elasticsearch, a vector database, Kafka, SQS, object storage, ZooKeeper/etcd, an ID generator and external providers. Every component has capacity, latency, cost and failure behavior.
- **Choose the traffic load**, from 100 to 100M req/s, as constant, ramp, flash crowd, viral spike, periodic or random traffic.
- **Watch it run** with live RPS, p50/p95/p99, error rate, utilization, queue lag, cost and bottleneck detection.
- **Survive incidents** such as a cache stampede, retry storm, hot partition, connection-pool exhaustion or provider outage. You see the symptoms first and investigate with metrics, logs and traces.
- **Get reviewed.** You get a score on 8 dimensions, a list of bottlenecks and single points of failure, questions from a reviewer and a postmortem.
- **Iterate.** Save versions v1, v2 and v3, compare them and replay them.
- **Sandbox mode** lets you build anything and break it with chaos controls, including region outages once you place components in several regions.
- **Multi-region, Kubernetes and cloud catalogs:** place components in us-east / eu-west / ap-south, run app tiers as pods (HPA, OOMKill, PodDisruptionBudgets), and see AWS / GCP / Azure product names and indicative prices.
- **On-call shifts** drop you into a running system that is breaking. Get paged, investigate, mitigate with rollbacks, restarts, failovers or live changes, and hold the SLO. **Deploy drills** have you ship releases with rolling, blue/green or canary rollouts and decide from noisy canary metrics whether to promote or roll back.
- **Distributed systems labs** cover Raft consensus (including linearizable reads), Paxos, quorum reads and writes, Kafka internals, gossip and failure detection, CRDTs, stream processing (watermarks, late data), consistent hashing, rate-limiting algorithms, session consistency, distributed locks with fencing tokens, clocks (skew, Lamport, vector) and two-phase commit vs saga. Each is a step-by-step simulation where you provoke a failure, then fix it.

## Run it
```bash
npm install
npm run dev     # open http://localhost:5173
npm run test    # engine, scenario solvability, lab and on-call tests
```
Requires Node 20.17+.

## Deploy
The app is fully static: no backend, no network calls, no environment variables. Progress lives
in the player's browser (localStorage), with "Download my data" on the home page.
```bash
npm ci && npm run build     # typecheck + production bundle in dist/
npm run preview             # serve dist/ locally to check it
```
Upload `dist/` to any static host (Netlify, Vercel, Cloudflare Pages, S3 + CloudFront, nginx).
There is no client-side router, so no rewrite rules are needed.
- Cache `dist/assets/*` forever (file names contain content hashes); serve `index.html` with `Cache-Control: no-cache` so a deploy is picked up on the next load. An open tab that requests a chunk from the previous deploy reloads itself once.
- The build adds a Content-Security-Policy meta tag (see `vite.config.ts`). If your host can set headers, also send `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- CI (`.github/workflows/ci.yml`) runs typecheck, tests and the build on every push.

## Docs
| Doc | What it covers |
|---|---|
| [01 Product vision](docs/01-product-vision.md) | Philosophy, audience, definition of success |
| [02 Game design](docs/02-game-design.md) | Core loop, modes, progression, feedback rules |
| [03 App architecture](docs/03-app-architecture.md) | Modules, data flow, state, persistence |
| [04 Simulation engine](docs/04-simulation-engine.md) | The math model and extension points |
| [05 Component catalog](docs/05-component-catalog.md) | Components, properties, tradeoffs, failure modes |
| [06 Scenarios](docs/06-scenarios.md) | Scenario schema, the 10 MVP scenarios, backlog |
| [07 Scoring & review](docs/07-scoring-and-review.md) | Score dimensions, reviewer, postmortems |
| [08 Incidents & chaos](docs/08-incidents-and-chaos.md) | Failure catalog: symptoms → root cause → fixes |
| [09 Roadmap](docs/09-roadmap.md) | Everything after the MVP |
| [10 Labs](docs/10-labs.md) | The protocol labs and how to add one |
| [11 On-call](docs/11-oncall.md) | On-call shifts, runbook, deploy drills |
| [ADRs](docs/adr/) | Key decisions |

Stack: Vite + React 19 + TypeScript, React Flow (@xyflow/react), Zustand, Tailwind CSS v4,
Recharts and Vitest. There is no backend. Everything runs in the browser and is saved to
localStorage.
