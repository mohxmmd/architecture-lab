import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const M = { metrics: true, alerting: true };
const tail: NodeTuple[][] = [[['app', 'appServer', { instances: 9 }]], [['cache', 'redis', { memoryGB: 8, replicas: 1 }], ['db', 'postgres', { size: 'large' }]]];
const backend: EdgeTuple[] = [['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]];
const gateway = (cfg: Record<string, string | number>, sharedCounters: boolean) =>
  design(
    [[['client', 'client']], [['gw', 'apiGateway', cfg]], ...tail],
    [['client', 'gw'], ['gw', 'app'], ...(sharedCounters ? [['gw', 'cache', { timeoutMs: 50 }] as EdgeTuple] : []), ...backend],
    M,
  );

export const rateLimiterSolution: SolutionGuide = {
  walkthrough: [
    'Legitimate peak is ~15K req/s. During the attack, bots add ~45K req/s from a few thousand keys: about 4× normal load, almost all of it worthless.',
    'Every request that reaches the app costs CPU, a cache lookup and maybe a database query. Rejecting a request at the edge costs ~1% of serving it. So the design goal is: say no early and cheaply.',
    'The limit is per API key (100 req/s, bursts to 200) and must hold across all gateway nodes. A counter kept in each node\'s memory lets a client get N× its limit with N nodes, so the counters live in Redis.',
    'Counter traffic is one Redis operation per request: ~60K ops/s during the attack, well within one Redis shard (~100K ops/s). The counters for 2M keys take ~200 MB.',
    'Four self-hosted gateway nodes (~20K req/s each) have room for legit traffic plus the flood they reject. At peak they run at ~20%.',
    'Behind the gateway, only legitimate traffic arrives: 9 medium app servers (~60% CPU at peak), Redis for cached reads and counters, and a large Postgres (~43%).',
    'The total is about $3.6K/month against $5K. The biggest line is internet egress from the app tier, not the limiter.',
  ],
  nodeNotes: {
    gw: 'The front door: authenticates the API key, checks its token bucket in Redis and answers 429 with Retry-After when it is empty. Four nodes so the flood itself cannot saturate the edge.',
    app: 'Serves only requests that passed the limiter. Sized for legitimate peak (15K req/s), not for the attack: that is the whole point of limiting first.',
    cache: 'Two jobs: shared rate-limit counters for the gateway, and cached GET responses for the app. A replica so a Redis failure does not force the choice between failing open (no limits) and failing closed (no API).',
    db: 'Source of truth for the API resources. It only sees cache misses and writes from legitimate clients (~43% at peak).',
  },
  alternatives: [
    {
      id: 'local-limits',
      title: 'Rate limit inside each gateway node',
      idea: 'Same gateway tier, but each node counts requests in its own memory instead of sharing counters in Redis.',
      design: gateway({ nodes: 4, rateLimiting: 'local' }, false),
      expect: 'fail',
      pros: ['No network hop per request', 'Keeps working if Redis is down', 'Simple to build'],
      cons: ['With 4 nodes each one grants the full limit, so an attacker gets ~4× the allowed rate', 'Enough bot traffic gets through to overload Postgres: availability drops to ~88%'],
      whenToChoose: 'One or two gateway nodes, sticky routing by API key, or limits that only need to be roughly right (divide the limit by the node count).',
    },
    {
      id: 'autoscale',
      title: 'No limiter: autoscale the app tier instead',
      idea: 'A load balancer and app servers that scale out when CPU rises, so the system "absorbs" the attack.',
      design: design(
        [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 9, autoscale: true, maxInstances: 60 }]], [['cache', 'redis', { memoryGB: 8, replicas: 1 }], ['db', 'postgres', { size: 'large' }]]],
        [['client', 'lb'], ['lb', 'app'], ...backend],
        M,
      ),
      expect: 'fail',
      pros: ['No limiter to build or tune', 'Helps with genuine traffic growth'],
      cons: ['You pay to serve attackers', 'New instances take tens of seconds; the attack is already there', 'More app servers just pass the flood on to the database: availability ~78%'],
      whenToChoose: 'For legitimate growth, alongside a limiter, never instead of one.',
    },
    {
      id: 'managed-gateway',
      title: 'A managed API gateway',
      idea: 'Replace the self-hosted gateway nodes with a managed service (e.g. Amazon API Gateway) with distributed rate limiting.',
      design: gateway({ mode: 'managed', rateLimiting: 'distributed' }, true),
      expect: 'fail',
      pros: ['Nothing to patch or scale', 'Usage plans and API keys built in', 'Absorbs the flood without capacity planning'],
      cons: ['Billed per request: ~16 billion requests a month is ~$40K/month, eight times the budget', 'Less control over the limiting algorithm'],
      whenToChoose: 'Low or spiky traffic (millions, not billions, of requests a month), or a small team that cannot run gateway nodes.',
    },
    {
      id: 'waf',
      title: 'A WAF rate-based rule instead of a gateway',
      idea: 'Put a web application firewall in front of a load balancer and let its rate-based rule block abusive IPs.',
      design: design(
        [[['client', 'client']], [['waf', 'waf', { rateBasedRule: true }]], [['lb', 'loadBalancer']], ...tail],
        [['client', 'waf'], ['waf', 'lb'], ['lb', 'app'], ...backend],
        M,
      ),
      expect: 'fail',
      pros: ['Blocks floods before they reach your servers', 'Managed rules also stop common attacks (SQL injection, known bad bots)'],
      cons: ['$0.60 per million inspected requests is ~$10K/month at this volume: the design costs ~$13K', 'Limits by IP, not by API key: one customer behind a NAT can be blocked, and a botnet with many IPs stays under the limit'],
      whenToChoose: 'In front of a gateway when you face volumetric attacks from many IPs (see the DDoS scenario), not as the per-customer quota system.',
    },
    {
      id: 'two-nodes',
      title: 'A leaner gateway tier',
      idea: 'The reference with two gateway nodes instead of four.',
      design: gateway({ nodes: 2, rateLimiting: 'distributed' }, true),
      expect: 'pass',
      pros: ['~$300/month cheaper', 'Still redundant: one node can fail'],
      cons: ['The gateway itself becomes the bottleneck during the flood: ~0.1% of legitimate requests fail', 'If one node dies during an attack, the other cannot carry it'],
      whenToChoose: 'When attacks are rare and the error budget can absorb a little loss at the edge.',
    },
  ],
  facts: [
    {
      text: 'Stripe runs four kinds of limiters: a per-user request rate limiter, a concurrent-requests limiter, and two load shedders that drop low-priority traffic when the fleet is overloaded. The rate limiter is a token bucket in Redis.',
      source: 'Stripe engineering blog, Scaling your API with rate limiters (2017)',
    },
    { text: 'HTTP 429 Too Many Requests was standardised in 2012, together with the advice to send a Retry-After header telling the client when to try again.', source: 'RFC 6585' },
    { text: 'The GitHub REST API allows 5,000 requests per hour for an authenticated user and only 60 per hour for unauthenticated requests, which are counted per IP address.', source: 'GitHub REST API documentation' },
    { text: 'Amazon API Gateway throttles with a token bucket: by default 10,000 requests per second per account and region, with bursts up to 5,000 requests.', source: 'Amazon API Gateway documentation' },
    {
      text: 'Cloudflare approximates a sliding window with just two counters per client (this minute and the last one, weighted by how far into the minute you are), which avoids storing every request timestamp.',
      source: 'Cloudflare blog, How we built rate limiting capable of scaling to millions of domains (2017)',
    },
  ],
};
