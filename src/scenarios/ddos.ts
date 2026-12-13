import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

export const ddos: Scenario = {
  id: 'ddos',
  tier: 4,
  title: 'Survive a DDoS',
  tagline: 'A botnet sends 25× your real traffic. Real customers still need to check out.',
  brief: 'Our online shop gets extorted: "pay or we take you down". Make sure real customers can still buy things during an application-layer flood.',
  concepts: ['ddos', 'waf', 'edge-caching', 'bot-mitigation'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'size', q: 'How big could the attack be?', quality: 'critical', answer: 'Past attacks on similar shops: 20–30× normal traffic, HTTP floods from tens of thousands of IPs.' },
      { id: 'layer', q: 'Network-level or application-level attack?', quality: 'critical', answer: 'Layer 7: real-looking HTTP requests against search and product APIs. Network floods are absorbed by the cloud provider.' },
      { id: 'cacheable', q: 'Which pages can be cached?', quality: 'critical', answer: 'Product and category pages (~40% of requests) are the same for everyone and can be cached at the edge.' },
      { id: 'availability', q: 'What availability do real users need during the attack?', quality: 'critical', answer: '99% of real requests must succeed, even mid-attack.' },
      { id: 'fp', q: 'Is it OK to block some real users by mistake?', quality: 'useful', answer: 'A tiny share is acceptable; blocking real customers is the attacker\'s goal.' },
      { id: 'traffic', q: 'Normal traffic?', quality: 'useful', answer: '~5,000 requests/s at peak.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$22,000/month (edge protection is billed per request).' },
      { id: 'pay', q: 'Should we just pay the ransom?', quality: 'irrelevant', answer: 'No. And it would not stop the next attacker.' },
    ],
  },
  estimation: [
    { id: 'attack', label: 'Attack requests per second', unit: 'req/s', truth: 125_000, steps: ['5,000 req/s normal × 25', '≈ 125,000 req/s of attack traffic'] },
    { id: 'origin', label: 'Requests that reach origin with a 96% effective WAF', unit: 'req/s', truth: 5000, steps: ['125,000 × (1 − 0.96) ≈ 5,000 attack req/s', 'plus ~3,000 real uncached requests: plan origin capacity for ~2× normal'] },
  ],
  types: [
    { id: 'page', label: 'GET /product/:id (page)', share: 0.4, cls: 'static', reqKB: 0.4, respKB: 40 },
    { id: 'api', label: 'GET /api/search', share: 0.5, cls: 'read', reqKB: 0.4, respKB: 2, cacheable: true },
    { id: 'checkout', label: 'POST /checkout', share: 0.1, cls: 'write', reqKB: 1, respKB: 0.5 },
    { id: 'bot', label: 'Bots (scrapers, then a flood)', share: 0.05, cls: 'read', reqKB: 0.4, respKB: 2, malicious: true },
  ],
  peakRps: 5_000,
  avgRps: 2_000,
  context: { clientRttMs: 40, workingSetGB: 8, storageGB: 200, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.99, p99Ms: 300, budget: 22000 },
  starter: design([[['client', 'client', {}, 'Shoppers + botnet']]], [], {}, ['client']),
  incident: {
    atSec: 60,
    durationSec: 90,
    failure: 'malicious_burst',
    target: 'role:client',
    params: { factor: 500 },
    title: 'HTTP flood: 25× normal traffic',
    changes: [{ atSec: 55, text: 'Ransom email received: "pay 5 BTC or we take you down at 14:00"' }],
    rootCause: 'A botnet of rented machines sent ~125,000 requests/s of real-looking HTTP traffic at the search API. Without filtering, origin servers spent all their capacity on bots and real customers timed out.',
    diagnosis: [
      { id: 'flood', text: 'An application-layer flood from many IPs (L7 DDoS)', correct: true, feedback: 'Yes. The extra traffic comes from tens of thousands of IPs hitting the same endpoints, with user agents and request patterns that do not match real shoppers.' },
      { id: 'viral', text: 'A viral marketing moment', correct: false, feedback: 'Real shoppers browse many products and convert; this traffic only hammers search and never checks out.' },
      { id: 'db', text: 'A slow database', correct: false, feedback: 'The database slows down only because bots reach it. The cause is upstream.' },
    ],
  },
  teaching: {
    whatHappened: 'Bot traffic looked like normal HTTP requests, so load balancers passed it on and app servers saturated serving bots. Real customers were starved of capacity.',
    why: 'An L7 flood is cheap for the attacker (rented botnets) and expensive for you if every request reaches origin. Defense is layered: absorb what you can at the edge (CDN caching), filter what you can identify (WAF rules, bot detection, per-IP rate limits), and keep origin headroom for what gets through.',
    signals: ['Requests/s up 25× while conversions stay flat', 'Traffic from far more distinct IPs than usual, on a few endpoints', 'App CPU pegged; WAF (if present) shows high block counts'],
    fixes: [
      { fix: 'WAF with managed rules, bot control and per-IP rate-based rules', tradeoff: 'Per-request cost; some false positives block real users.' },
      { fix: 'CDN for cacheable pages, so floods on those never reach origin', tradeoff: 'Cache invalidation; attackers then target uncacheable endpoints.' },
      { fix: 'Origin headroom and autoscaling', tradeoff: 'Paying to serve attackers; autoscaling alone can bankrupt you.' },
      { fix: 'Challenge suspicious clients (CAPTCHA / proof-of-work)', tradeoff: 'Friction for real users.' },
    ],
    seniorView: 'You cannot out-scale a botnet economically. Push the fight to the edge where filtering is cheap, and make sure the most valuable path (checkout) degrades last.',
  },
  hints: [
    '125,000 req/s of attack traffic would need ~40 app servers just for the bots.',
    'Which requests can be answered without reaching your servers at all?',
    'What can recognize and drop bot requests before your load balancer?',
  ],
  naiveSolution: design(
    [[['client', 'client', {}, 'Shoppers + botnet']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 8 }]], [['cache', 'redis', { memoryGB: 8 }], ['db', 'postgres', { size: 'large' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
    { metrics: true, alerting: true },
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Shoppers + botnet']],
      [['waf', 'waf', { managedRules: true, botControl: true, rateBasedRule: true }]],
      [['cdn', 'cdn'], ['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 8 }]],
      [['cache', 'redis', { memoryGB: 8, replicas: 1 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }]],
    ],
    [['client', 'waf'], ['waf', 'cdn'], ['waf', 'lb'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
    { metrics: true, alerting: true },
  ),
};
