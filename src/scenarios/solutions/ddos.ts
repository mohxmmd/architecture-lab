import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { Config } from '../../engine/types';
import type { SolutionGuide } from '../schema';

const shoppers: NodeTuple = ['client', 'client', {}, 'Shoppers + botnet'];
const origin = (instances = 8): NodeTuple[][] => [[['app', 'appServer', { instances }]], [['cache', 'redis', { memoryGB: 8, replicas: 1 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }]]];
const originEdges: EdgeTuple[] = [['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]];
/** WAF (when given) → CDN for pages and LB for everything else → origin. */
const shop = (waf: Config | null, instances = 8) =>
  design(
    [[shoppers], ...(waf ? [[['waf', 'waf', waf] as NodeTuple]] : []), [['cdn', 'cdn'], ['lb', 'loadBalancer']], ...origin(instances)],
    [...((waf ? [['client', 'waf'], ['waf', 'cdn'], ['waf', 'lb']] : [['client', 'cdn'], ['client', 'lb']]) as EdgeTuple[]), ['cdn', 'lb'], ...originEdges],
    { metrics: true, alerting: true },
  );

export const ddosSolution: SolutionGuide = {
  walkthrough: [
    'Normal peak is 5K req/s. The attack is 25× that: ~125K req/s of real-looking HTTP requests from tens of thousands of IPs, aimed at the search API.',
    'Scaling the origin does not work. Even 45 app servers only move the problem: the database saturates at ~180% and two thirds of real requests still fail. Every bot request you serve costs you money; it costs the attacker almost nothing.',
    'Layer 1 is a WAF at the edge, in front of everything. Managed rules drop known-bad patterns, bot control recognizes automated clients, and a per-IP rate-based rule caps how fast any one address can call you. Most attack traffic is dropped before it reaches your load balancer.',
    'Layer 2 is a CDN. Product and category pages (~40% of requests) are the same for everyone, so the edge answers them and floods on those pages never reach the origin.',
    'Layer 3 is origin headroom for what slips through: 8 app instances at ~14% CPU at peak, Redis for search results and a read replica for the database.',
    'Measured result: 99.55% of real requests succeed during the flood, against the 99% target.',
    'About $20.8K/month against $22K. WAF inspection and bot control (~$8.9K) are the largest lines: edge defense is billed per request, which is still far cheaper than serving the bots.',
  ],
  nodeNotes: {
    waf: 'Inspects every request before it costs you anything else: managed rules, bot control and a per-IP rate limit. ~$0.60 per million requests inspected plus $1 per million for bot control.',
    cdn: 'Serves the cacheable product pages from the edge, so attacks on those pages are absorbed by the CDN\'s capacity instead of yours. Misses and API calls go to the load balancer.',
    lb: 'Receives only traffic the WAF let through (API, checkout, page misses) and spreads it over the app tier.',
    app: '8 instances at ~14% CPU at peak. The spare capacity is for attack traffic that looks human enough to pass the filters.',
    cache: 'Caches search results, so repeated bot searches that do get through hit memory instead of the database. A replica keeps it warm if a node dies mid-attack.',
    db: 'Large primary plus a read replica for search reads. It is the component that collapses first when bots reach the origin, so every layer in front exists to protect it.',
  },
  alternatives: [
    {
      id: 'cdn-only',
      title: 'A CDN alone, no WAF',
      idea: 'Put a CDN in front of the shop and hope the edge absorbs the flood.',
      design: shop(null),
      expect: 'fail',
      pros: ['$12K/month: no per-request security fees', 'Cached pages survive any flood'],
      cons: ['The attack targets the search API, which the CDN cannot cache, so it passes straight through', 'The database saturates and only ~70% of real requests succeed'],
      whenToChoose: 'Sites that are almost entirely static. Attackers pick uncacheable endpoints on purpose.',
    },
    {
      id: 'scale-out',
      title: 'Outscale the botnet',
      idea: 'No filtering; a CDN for pages and 45 app servers instead of 8.',
      design: shop(null, 45),
      expect: 'fail',
      pros: ['No false positives: no real customer is ever blocked', 'Nothing new to configure'],
      cons: ['The app tier copes, but the database runs at ~180% and only ~65% of real requests succeed', '$14.6K/month to serve bots, and a bigger attack costs the attacker nothing extra'],
      whenToChoose: 'Never as the main defense. Headroom helps only behind filtering.',
    },
    {
      id: 'no-bot-control',
      title: 'WAF without bot control',
      idea: 'The reference, but the WAF uses only managed rules and a per-IP rate rule.',
      design: shop({ managedRules: true, botControl: false, rateBasedRule: true }),
      expect: 'fail',
      pros: ['~$5.5K/month cheaper than the reference', 'Stops simple floods from a few IPs'],
      cons: ['Tens of thousands of bots each stay under the per-IP limit, and their requests look valid to signature rules', 'Only ~80% of real requests succeed'],
      whenToChoose: 'Attacks from few sources, or as a first layer while bot detection is rolled out.',
    },
    {
      id: 'waf-no-cdn',
      title: 'WAF directly on the load balancer, no CDN',
      idea: 'Keep the full WAF but serve product pages from the origin instead of a CDN.',
      design: design(
        [[shoppers], [['waf', 'waf', { managedRules: true, botControl: true, rateBasedRule: true }]], [['lb', 'loadBalancer']], ...origin()],
        [['client', 'waf'], ['waf', 'lb'], ...originEdges],
        { metrics: true, alerting: true },
      ),
      expect: 'pass',
      pros: ['Passes too, and is cheaper ($19.0K vs $20.8K): at ~82 TB/month, CDN bandwidth and request fees at list price cost more than origin egress', 'One less layer to configure and purge'],
      cons: ['Every page view now reaches the origin, so less headroom for traffic that slips through the WAF', 'Users far from your region lose the edge latency benefit', 'A larger attack on pages has nothing to absorb it'],
      whenToChoose: 'Users close to one region and mostly uncacheable traffic, or while negotiating CDN pricing.',
    },
  ],
  facts: [
    {
      text: 'In October 2023, the "HTTP/2 Rapid Reset" technique produced record application-layer floods: Cloudflare mitigated 201 million requests per second and Google reported 398 million.',
      source: 'Cloudflare and Google Cloud blogs (October 2023)',
    },
    {
      text: 'In October 2016, the Mirai botnet, built from hacked cameras and routers, flooded the DNS provider Dyn and made sites such as Twitter, Reddit and GitHub unreachable for many users.',
    },
    {
      text: 'In February 2018, GitHub absorbed a 1.35 Tbps attack that abused exposed memcached servers to amplify traffic. That was a network-layer flood, which upstream scrubbing handles; layer 7 floods like this scenario need application-aware filtering.',
      source: 'GitHub engineering blog, February 28th DDoS Incident Report (2018)',
    },
    {
      text: 'AWS Shield Standard (network-layer protection) is included for every AWS customer at no cost. Shield Advanced costs $3,000/month with a 1-year commitment and adds DDoS cost protection and a response team.',
      source: 'AWS Shield pricing',
    },
  ],
};
