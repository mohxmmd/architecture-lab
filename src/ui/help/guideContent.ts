import type { GuideSection } from '../../state/helpStore';

/** The Guide: how to play, the canvas, system design basics, reading the numbers, a glossary. */

export const SECTIONS: { id: GuideSection; label: string; blurb: string }[] = [
  { id: 'start', label: 'Start here', blurb: 'What this is, in one minute' },
  { id: 'play', label: 'How a level works', blurb: 'The five steps and how you are scored' },
  { id: 'canvas', label: 'Using the canvas', blurb: 'Add, connect, configure, run' },
  { id: 'basics', label: 'System design basics', blurb: 'The building blocks and the big ideas' },
  { id: 'numbers', label: 'Reading the numbers', blurb: 'Traffic, latency, errors, cost' },
  { id: 'glossary', label: 'Glossary', blurb: 'Every term, in plain words' },
];

export interface Block {
  title: string;
  body: string[];
  /** Optional two-column table, e.g. availability → downtime. */
  table?: { head: [string, string]; rows: [string, string][] };
}

export const START: Block[] = [
  {
    title: 'What is Architecture Lab?',
    body: [
      'A practice ground for system design. You get a product to build (a URL shortener, a chat app, a video site), you draw its architecture from real building blocks (servers, databases, caches, queues), and a simulator sends real traffic through it.',
      'You see what happens: which part slows down first, what fails when traffic doubles, what it costs per month. Then something goes wrong on purpose, and you find out whether your design survives.',
    ],
  },
  {
    title: 'The loop',
    body: [
      '1. Read the brief: what to build, how much traffic, how fast, how reliable, for how much money.',
      '2. Build: drag components onto the canvas and connect them in the order a request travels.',
      '3. Run: press Run and watch traffic flow. Green means healthy; orange and red mean a part is overloaded.',
      '4. Submit: the review tells you what passed, what failed and why, and shows a reference solution with other ways to build it.',
    ],
  },
  {
    title: 'New to system design?',
    body: [
      'Start with the study path on the home page. The first five levels are guided lessons: each one introduces one or two components and tells you exactly what to build. After that, each level is a real interview-style problem.',
      'Read "System design basics" in this guide first if words like cache, load balancer or p99 are new. It takes about five minutes.',
    ],
  },
  {
    title: 'You cannot break anything',
    body: [
      'Your design is saved automatically. Undo with Ctrl+Z (Cmd+Z on a Mac), save versions from the Versions tab, and submit as often as you like. Failing a level costs nothing: the review is where most of the learning happens.',
    ],
  },
];

export const PLAY: Block[] = [
  {
    title: 'The five steps',
    body: [
      'Brief: the problem, deliberately vague, the way an interviewer would say it. Guided lessons show the targets here.',
      'Clarify: ask questions to uncover the real requirements (traffic, latency, budget). You have a limited number of questions, so pick the ones that change the design. Skipping is allowed.',
      'Estimate: rough numbers before you build, like requests per second at peak. You compare your guesses with worked answers.',
      'Design & Run: build on the canvas and run the scenario test. Change anything while it runs and see the effect immediately.',
      'Review: your score, what broke, the incident postmortem, and the reference solution.',
    ],
  },
  {
    title: 'What "passing" means',
    body: [
      'A level passes when every requirement holds over the whole test, including the incident: enough requests succeed (availability), requests are fast enough (p99 latency) and the monthly cost stays within the budget. Some levels add rules, such as no duplicate payments or a maximum queue delay.',
    ],
  },
  {
    title: 'The hidden incident',
    body: [
      'Every scenario test runs about three minutes of simulated time. Traffic ramps up to its peak, and about a minute in, something goes wrong: a traffic burst, a server dying, a slow provider, a cache key expiring. A red banner appears. Open the Investigate tab, read the logs and metrics, and pick the root cause. You can also change the design while the incident is running.',
    ],
  },
  {
    title: 'Stars and score',
    body: [
      'One star: every requirement met. Two stars: an architecture score of 70 or more. Three stars: a score of 85 or more while spending no more than 80% of the budget.',
      'The score looks at scalability, availability, latency, consistency, cost, security, observability and simplicity. A design that passes with fewer parts usually scores higher than one with everything in it.',
    ],
  },
  {
    title: 'Stuck?',
    body: [
      'Use the hints in the right-hand panel (they get more specific each time). Submit anyway: the review names the part that broke first and shows a reference solution, alternatives and their measured results. You can open any of them in the canvas and try it.',
    ],
  },
];

export const CANVAS: Block[] = [
  {
    title: 'Add a component',
    body: ['Drag it from the list on the left onto the canvas, or click it to drop it in the middle. The price next to each one is its starting cost per month.'],
  },
  {
    title: 'Connect two components',
    body: [
      'Drag from the small dot on the right edge of one component to another component. Connect them in the order a request travels: Clients → Load Balancer → App Server → Database. A component with nothing pointing at it gets no traffic.',
    ],
  },
  {
    title: 'Configure',
    body: ['Click a component to open its settings on the right: how many instances, what size, replicas, cache options. Every field has a short explanation. Click a connection to set its timeout and retries.'],
  },
  {
    title: 'Delete and undo',
    body: ['Select a component or connection and press Backspace or Delete. Undo with Ctrl+Z (Cmd+Z), redo with Ctrl+Shift+Z.'],
  },
  {
    title: 'Run',
    body: [
      'Press Run (or the space bar). The top bar shows live traffic, successful requests, p99 latency, errors and cost. Each component shows its load: green is comfortable, yellow is busy, orange is saturated, red is failing. Use 5× or 20× to fast-forward, and the reset button to start over.',
    ],
  },
  {
    title: 'The tabs under the canvas',
    body: [
      'Brief: the problem and hints. Metrics: charts over time. Traffic: change the load and its shape. Chaos: break things on purpose (kill a server, slow a database). Investigate: logs and alerts during an incident. Cost: the monthly bill, line by line. Versions: save and restore designs.',
    ],
  },
];

export const BASICS: Block[] = [
  {
    title: 'How a request travels',
    body: [
      'A user\'s phone or browser (the client) sends a request. It usually reaches a load balancer, which hands it to one of several app servers. The app server runs your code and asks a cache or a database for data, then sends a response back the same way.',
      'Every hop adds a little time, and every component can only handle so much work per second. System design is deciding which components to use, how many of each, and how to connect them so the whole path stays fast and reliable at the traffic you expect, for a price you can afford.',
    ],
  },
  {
    title: 'The building blocks',
    body: [
      'App server: runs your code. Keep it stateless (no data stored on it) so you can run many copies.',
      'Load balancer: spreads requests across app servers and stops sending to ones that die.',
      'Database (Postgres, Cassandra, DynamoDB): stores data durably. The hardest part to scale, because every write must land somewhere safe.',
      'Cache (Redis, Memcached): keeps frequently read data in memory, so most reads never reach the database. Much faster and cheaper per read.',
      'Queue (Kafka, SQS) and workers: accept work now and do it a moment later. Absorbs bursts and outages of whatever is behind it.',
      'CDN: copies of files on servers close to users around the world. Serves images and video without touching your servers.',
      'Object storage (S3): cheap, durable storage for files. Usually sits behind a CDN.',
    ],
  },
  {
    title: 'Scaling up vs scaling out',
    body: [
      'Scaling up means a bigger machine. It is simple but has a ceiling and a single point of failure. Scaling out means more machines sharing the work. It needs a load balancer and stateless servers, but it keeps growing and survives losing one machine.',
    ],
  },
  {
    title: 'Making reads cheap: caching and replicas',
    body: [
      'Most products read far more than they write. A cache answers repeated reads from memory. Read replicas are copies of the database that serve reads. Both trade a little freshness for a lot of capacity: a replica or cache can be a moment behind the latest write.',
    ],
  },
  {
    title: 'Making writes scale: sharding and queues',
    body: [
      'Writes must go to the primary copy of the data. When one database cannot take them all, split the data across several databases by a key (user id, device id). That is sharding. A queue in front lets you accept writes faster than the database stores them, as long as the backlog drains later.',
    ],
  },
  {
    title: 'Staying up: redundancy',
    body: [
      'Anything you have only one of is a single point of failure: when it dies, everything stops. Run at least two of everything on the request path: two app instances, a database standby, a cache replica. Then a failure is a blip instead of an outage.',
    ],
  },
  {
    title: 'Every choice is a tradeoff',
    body: [
      'There is no perfect design, only one that fits the requirements. A cache adds speed but can serve stale data. A queue adds resilience but delays the work. More servers add capacity but cost money. Good answers name the tradeoff out loud.',
    ],
  },
];

export const NUMBERS: Block[] = [
  {
    title: 'Traffic: requests per second (req/s)',
    body: [
      'How many requests arrive each second. Products quote daily numbers, so divide: 1 million requests a day is about 12 per second on average. Traffic is uneven, so plan for the peak, often 2–4× the average.',
    ],
  },
  {
    title: 'Latency: p50 and p99',
    body: [
      'How long a request takes, measured in milliseconds (ms). p50 is the median: half of requests are faster. p99 means 99% of requests are faster than this number; the slowest 1% are slower. Targets use p99 because the slow tail is what users notice, and a busy user makes many requests.',
      'Latency grows sharply as a component gets close to full: at 50% busy, requests barely wait; at 90%, queues form and p99 shoots up.',
    ],
  },
  {
    title: 'Availability and "nines"',
    body: ['The share of requests that succeed. Each extra nine cuts the allowed failures by 10×.'],
    table: {
      head: ['Availability', 'Downtime allowed per month'],
      rows: [
        ['99% ("two nines")', '~7.3 hours'],
        ['99.9% ("three nines")', '~44 minutes'],
        ['99.95%', '~22 minutes'],
        ['99.99% ("four nines")', '~4.4 minutes'],
      ],
    },
  },
  {
    title: 'Load (utilization)',
    body: [
      'The percentage on each component: how busy it is compared with what it can handle. Aim for about 50–70% at peak. That leaves headroom for bursts and for a neighbour failing. At 100% the component is saturated: requests queue, slow down, then fail.',
    ],
  },
  {
    title: 'Cost per month',
    body: [
      'What the design would cost on a real cloud (AWS list prices). Servers cost per hour whether busy or idle; managed services like CDNs, queues and DynamoDB charge per request or per GB. The Cost tab breaks the bill down line by line.',
    ],
  },
  {
    title: 'Latency numbers worth knowing',
    body: ['Rough, but the ratios matter more than the exact values.'],
    table: {
      head: ['Operation', 'Time'],
      rows: [
        ['Read from memory (cache hit)', '~0.1 µs – 1 ms with the network hop'],
        ['Round trip inside a data center', '~0.5 ms'],
        ['Simple database query', '~1–5 ms'],
        ['Read 1 MB from SSD', '~1 ms'],
        ['Round trip US ↔ Europe', '~70–90 ms'],
        ['Round trip California ↔ Netherlands ↔ California', '~150 ms'],
      ],
    },
  },
];

export interface Term {
  id: string;
  term: string;
  def: string;
}

export const GLOSSARY: Term[] = [
  { id: 'availability', term: 'Availability', def: 'The share of requests that succeed. 99.9% means at most 1 in 1,000 may fail.' },
  { id: 'async', term: 'Asynchronous (async)', def: 'Accept a request, answer right away and do the work later, usually through a queue and workers.' },
  { id: 'backoff', term: 'Backoff and jitter', def: 'Waiting longer between each retry (backoff), with a random spread (jitter), so retries do not all arrive at once and overload a struggling service.' },
  { id: 'bottleneck', term: 'Bottleneck', def: 'The first component to run out of capacity as traffic grows. It decides how much the whole system can handle.' },
  { id: 'cache', term: 'Cache', def: 'A fast in-memory copy of data that is read often. A hit is served from the cache; a miss goes to the database.' },
  { id: 'hit-ratio', term: 'Cache hit ratio', def: 'The share of reads the cache answers. 90% means only 1 in 10 reads reaches the database.' },
  { id: 'stampede', term: 'Cache stampede', def: 'A popular cache entry expires and thousands of requests miss at once, all hitting the database together. Fixed by request coalescing or refreshing early.' },
  { id: 'cdn', term: 'CDN', def: 'Content delivery network: servers around the world that keep copies of files close to users.' },
  { id: 'circuit-breaker', term: 'Circuit breaker', def: 'Stops calling a failing dependency for a while and fails fast instead, so threads are not stuck waiting.' },
  { id: 'client', term: 'Client', def: 'The user\'s browser or app that sends requests. On the canvas, "Clients" is where traffic starts.' },
  { id: 'coalescing', term: 'Request coalescing', def: 'When many requests miss the cache for the same key, only one goes to the database; the rest wait for its answer.' },
  { id: 'consistency', term: 'Consistency', def: 'Whether every reader sees the latest write. Caches and replicas can be briefly behind (eventual consistency).' },
  { id: 'cost', term: 'Cost / month', def: 'What the design would cost per month on a real cloud, at the scenario\'s average traffic.' },
  { id: 'dlq', term: 'Dead-letter queue (DLQ)', def: 'Where messages go after failing too many times, so they can be inspected instead of retried forever.' },
  { id: 'egress', term: 'Egress', def: 'Data sent out of the cloud to users. Billed per GB, and often the biggest cost for media.' },
  { id: 'error-rate', term: 'Error rate', def: 'The share of requests that fail right now (timeouts, overloads, dead components).' },
  { id: 'fanout', term: 'Fanout', def: 'One action creating many pieces of work, like one post appearing in a million followers\' feeds.' },
  { id: 'headroom', term: 'Headroom', def: 'Spare capacity above normal peak load, for bursts and failures. Usually 30–50%.' },
  { id: 'idempotency', term: 'Idempotency', def: 'Doing the same request twice has the same effect as doing it once. Essential for safe retries of payments.' },
  { id: 'instance', term: 'Instance', def: 'One running copy of a component, such as one app server machine.' },
  { id: 'latency', term: 'Latency', def: 'How long a request takes from the user\'s point of view, in milliseconds.' },
  { id: 'lb', term: 'Load balancer', def: 'Spreads requests across several servers and skips ones that are down.' },
  { id: 'p50', term: 'p50 (median latency)', def: 'Half of requests are faster than this.' },
  { id: 'p99', term: 'p99 latency', def: '99% of requests are faster than this; the slowest 1% are slower. The usual latency target.' },
  { id: 'partition', term: 'Partition key', def: 'The value used to decide which shard or partition stores an item (user id, device id). A bad key puts too much load on one partition (a hot partition).' },
  { id: 'queue', term: 'Queue', def: 'A buffer that holds work until a worker takes it. Lets you accept work faster than you process it, for a while.' },
  { id: 'replica', term: 'Read replica', def: 'A copy of a database that serves reads. Adds read capacity; slightly behind the primary.' },
  { id: 'retry', term: 'Retry', def: 'Sending a failed request again. Helpful for brief glitches; harmful without backoff when a service is overloaded (a retry storm).' },
  { id: 'rps', term: 'req/s (requests per second)', def: 'How many requests arrive each second. The main measure of traffic.' },
  { id: 'shard', term: 'Sharding', def: 'Splitting data across several databases by a key, so each one holds and serves only part of it.' },
  { id: 'sim-time', term: 'Sim time', def: 'Simulated seconds. A scenario test covers about 180 s of traffic, including the incident; 5× and 20× speed it up.' },
  { id: 'spof', term: 'Single point of failure (SPOF)', def: 'A component you have only one of, so the whole system stops when it fails.' },
  { id: 'standby', term: 'Standby', def: 'A database copy kept ready to take over if the primary dies (failover).' },
  { id: 'stateless', term: 'Stateless', def: 'A server that keeps no data between requests, so any copy can handle any request and copies can be added or removed freely.' },
  { id: 'success', term: 'Success (goodput)', def: 'Requests per second that were answered successfully. Traffic minus failures.' },
  { id: 'throughput', term: 'Throughput', def: 'How much work a component completes per second.' },
  { id: 'timeout', term: 'Timeout', def: 'How long a caller waits for an answer before giving up. Too short fails good requests; too long ties up threads.' },
  { id: 'utilization', term: 'Utilization (load)', def: 'How busy a component is compared with its capacity. Above ~70% latency rises quickly; at 100% it is saturated.' },
  { id: 'worker', term: 'Worker', def: 'A server that takes jobs from a queue and does them in the background.' },
];
