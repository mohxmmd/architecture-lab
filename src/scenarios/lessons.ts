import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

/**
 * Study-path lessons: small, single-idea scenarios that come before the interview-style
 * scenarios. Each one introduces one or two components (`guide.components`), and its naive
 * design is exactly the mistake the lesson is about.
 */

const starter = design([[['client', 'client']]], [], {}, ['client']);

export const requestPath: Scenario = {
  id: 'lesson-request-path',
  tier: 1,
  title: 'The request path',
  tagline: 'One server and one database: the smallest real backend.',
  brief: 'TaskNote, a small note-taking app, needs its first backend.',
  concepts: ['request-path', 'stateless-servers'],
  guide: {
    insight: 'A server runs the logic but keeps nothing; the database remembers. Because servers are stateless, you can run two copies, and a restart stops being an outage.',
    components: ['appServer', 'postgres'],
  },
  clarify: {
    maxAsks: 4,
    questions: [
      { id: 'traffic', q: 'How much traffic?', quality: 'critical', answer: 'About 13 million requests a day, peaking near 450 per second in the evening.' },
      { id: 'mix', q: 'Reads or writes?', quality: 'critical', answer: 'Mostly reads (opening notes): about 82% reads, 18% saves.' },
      { id: 'sla', q: 'Latency and uptime targets?', quality: 'critical', answer: 'P99 under 300 ms, 99% of requests succeed, including during deploys.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$500/month.' },
      { id: 'font', q: 'Which font do notes use?', quality: 'irrelevant', answer: 'Not an architecture question.' },
    ],
  },
  estimation: [{ id: 'peak', label: 'Peak requests per second', unit: 'req/s', truth: 450, steps: ['13M/day ÷ 86,400 s ≈ 150 req/s average', '× 3 evening peak ≈ 450 req/s'] }],
  types: [
    { id: 'read', label: 'GET /notes/:id', share: 0.82, cls: 'read', reqKB: 0.4, respKB: 3, cacheable: true },
    { id: 'write', label: 'PUT /notes/:id', share: 0.18, cls: 'write', reqKB: 2, respKB: 0.3 },
  ],
  peakRps: 450,
  avgRps: 150,
  context: { clientRttMs: 40, workingSetGB: 2, storageGB: 20, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.99, p99Ms: 300, budget: 500 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'node_down',
    target: 'role:compute',
    title: 'Server restart during a deploy',
    changes: [{ atSec: 69, text: 'Deploy v42: server process restarted' }],
    rootCause: 'A deploy restarted the server process; it was unavailable while it came back up.',
    diagnosis: [
      { id: 'restart', text: 'The server was restarting', correct: true, feedback: 'Yes: the deploy restarted the server. With a single copy, every request fails until it is back; with two, the other copy keeps serving.' },
      { id: 'db', text: 'The database lost the notes', correct: false, feedback: 'The database stayed up; requests never reached it.' },
      { id: 'spike', text: 'Traffic spiked', correct: false, feedback: 'Requests per second did not change.' },
    ],
  },
  teaching: {
    whatHappened: 'Every request travels user → server → database and back. A deploy restarted the only server, so for 40 seconds nothing could answer.',
    why: 'The server keeps no data (the notes live in the database), so any copy of it can answer any request. One copy is a single point of failure; two copies means a restart takes away half the capacity, not all of it.',
    signals: ['Errors jump to 100% right after "Deploy v42"', 'Database load drops to zero: requests never get that far'],
    fixes: [
      { fix: 'Run two server instances', tradeoff: 'Survives restarts and crashes for one more server\'s cost; each copy needs headroom to carry the other\'s traffic.' },
      { fix: 'A bigger single server', tradeoff: 'More capacity, still down during every restart.' },
    ],
    seniorView: 'Stateless servers are cheap to duplicate; that is why state goes in the database. Check each tier\'s load: "server at 40% at peak" is how you know one copy can carry the other\'s traffic.',
  },
  hints: ['Drag an App Server and a Postgres onto the canvas.', 'Connect User → App Server → Postgres.', 'Select the server and set Instances to 2. Small servers are enough here.'],
  naiveSolution: design([[['client', 'client']], [['app', 'appServer', { instances: 1, size: 'small' }]], [['db', 'postgres', { size: 'small' }]]], [['client', 'app'], ['app', 'db']]),
  referenceSolution: design([[['client', 'client']], [['app', 'appServer', { instances: 2, size: 'small' }]], [['db', 'postgres', { size: 'small' }]]], [['client', 'app'], ['app', 'db']], {}, ['client']),
};

export const staticSite: Scenario = {
  id: 'lesson-static-site',
  tier: 1,
  title: 'The static site',
  tagline: 'Serve files to the whole world fast, without servers.',
  brief: 'Host a portfolio site for visitors all over the world.',
  concepts: ['cdn', 'object-storage'],
  guide: {
    insight: 'Static files do not need a server: keep them in object storage and let a CDN serve copies from the edge, close to every user.',
    components: ['cdn', 'objectStorage'],
  },
  clarify: {
    maxAsks: 4,
    questions: [
      { id: 'traffic', q: 'How many visitors?', quality: 'critical', answer: 'Up to 3,000 file requests per second when a project trends.' },
      { id: 'where', q: 'Where are the visitors?', quality: 'critical', answer: 'Everywhere. The average visitor is ~120 ms away from any one data center.' },
      { id: 'sla', q: 'Latency and uptime targets?', quality: 'critical', answer: 'P99 under 150 ms for every region, 99.5% success.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$2,000/month (about 14 TB of downloads a month).' },
      { id: 'cms', q: 'Which CMS should we use?', quality: 'irrelevant', answer: 'Out of scope.' },
    ],
  },
  estimation: [{ id: 'bw', label: 'Peak bandwidth', unit: 'MB/s', truth: 105, steps: ['3,000 files/s × ~35 KB', '≈ 105 MB/s at peak'] }],
  types: [
    { id: 'page', label: 'GET /index.html', share: 0.2, cls: 'static', reqKB: 0.3, respKB: 15 },
    { id: 'asset', label: 'GET /assets/*', share: 0.8, cls: 'static', reqKB: 0.3, respKB: 40 },
  ],
  peakRps: 3000,
  avgRps: 150,
  context: { clientRttMs: 120, workingSetGB: 1, storageGB: 2, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.995, p99Ms: 150, budget: 2000 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 30,
    failure: 'traffic_spike',
    target: 'role:client',
    params: { factor: 1.5 },
    title: 'A project went viral',
    changes: [{ atSec: 68, text: 'A project was shared on a popular forum' }],
    rootCause: 'A share on a forum brought 1.5× peak traffic for half a minute.',
    diagnosis: [
      { id: 'burst', text: 'A burst of visitors', correct: true, feedback: 'Yes: requests rose 50%. Edge caches absorb this without the origin noticing.' },
      { id: 'storage', text: 'Object storage lost files', correct: false, feedback: 'Files were served the whole time.' },
      { id: 'dns', text: 'DNS broke', correct: false, feedback: 'Requests kept arriving; DNS was fine.' },
    ],
  },
  teaching: {
    whatHappened: 'Visitors are ~120 ms from the origin. Every request that crosses that distance pays it, no matter how fast the origin is.',
    why: 'A CDN keeps copies at edges a few milliseconds from users, so most requests never travel to the origin. Object storage holds the originals durably and cheaply, with no servers to run.',
    signals: ['P99 dominated by network distance, not by server load', 'CDN hit ratio: every hit saves a trip to the origin'],
    fixes: [
      { fix: 'CDN in front of object storage', tradeoff: 'Fast; updated files take a while to reach every edge (cache invalidation). At 14 TB/month CDN bandwidth costs about the same as bucket egress at list price ($0.085 vs $0.09/GB): the win is latency and origin protection, and CDN prices drop with volume.' },
      { fix: 'Serve files from app servers', tradeoff: 'Works, but pays for servers and egress and is still far from users.' },
    ],
    seniorView: 'Ask "does this request need code at all?" Bytes that never change belong on a CDN.',
  },
  hints: ['Users → CDN → Object Storage.', 'Object storage is the origin: the CDN fetches misses from it.', 'Compare P99 with and without the CDN.'],
  naiveSolution: design([[['client', 'client']], [['storage', 'objectStorage']]], [['client', 'storage']]),
  referenceSolution: design([[['client', 'client']], [['cdn', 'cdn', { hitRatio: 0.95 }]], [['storage', 'objectStorage']]], [['client', 'cdn'], ['cdn', 'storage']], {}, ['client']),
};

export const spreadTheLoad: Scenario = {
  id: 'lesson-load-balancer',
  tier: 1,
  title: 'Spread the load',
  tagline: 'One server is a single point of failure. A load balancer fixes that.',
  brief: 'A recipe app outgrew its single server.',
  concepts: ['load-balancing', 'horizontal-scaling', 'redundancy'],
  guide: {
    insight: 'A load balancer spreads requests across identical servers and stops sending to one that dies, so you scale out and survive crashes.',
    components: ['loadBalancer', 'appServer'],
  },
  clarify: {
    maxAsks: 4,
    questions: [
      { id: 'traffic', q: 'How much traffic?', quality: 'critical', answer: 'Peaks of about 6,000 requests per second at dinner time.' },
      { id: 'mix', q: 'Reads or writes?', quality: 'critical', answer: '90% reads (viewing recipes), 10% writes.' },
      { id: 'sla', q: 'Targets?', quality: 'critical', answer: 'P99 under 250 ms and 99.5% success, even when a server crashes.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$1,600/month.' },
      { id: 'logo', q: 'Can we change the logo?', quality: 'irrelevant', answer: 'Not architecture.' },
    ],
  },
  estimation: [{ id: 'servers', label: 'Medium servers needed at 60% load', unit: 'servers', truth: 4, steps: ['One medium server ≈ 3,000 simple req/s of CPU', '6,000 ÷ (3,000 × 0.6) ≈ 3.3 → 4 servers'] }],
  types: [
    { id: 'read', label: 'GET /recipes/:id', share: 0.9, cls: 'read', reqKB: 0.4, respKB: 1.5, cacheable: true },
    { id: 'write', label: 'POST /recipes', share: 0.1, cls: 'write', reqKB: 3, respKB: 0.3 },
  ],
  peakRps: 6000,
  avgRps: 1500,
  context: { clientRttMs: 40, workingSetGB: 4, storageGB: 50, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.995, p99Ms: 250, budget: 1600 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'node_down',
    target: 'role:compute',
    title: 'A server crashed',
    changes: [{ atSec: 69, text: 'The cloud provider retired an underlying host' }],
    rootCause: 'One app server instance died when its host was retired.',
    diagnosis: [
      { id: 'crash', text: 'An app server instance died', correct: true, feedback: 'Yes: one instance stopped answering. With a load balancer and spare servers, the others absorb its share.' },
      { id: 'db', text: 'The database is slow', correct: false, feedback: 'Database latency is flat; the errors start at the app tier.' },
      { id: 'spike', text: 'Traffic spiked', correct: false, feedback: 'Requests per second did not change.' },
    ],
  },
  teaching: {
    whatHappened: 'A single server is both a capacity ceiling and a single point of failure: when it dies, everything is down.',
    why: 'A load balancer health-checks each server and spreads requests across the healthy ones. N+1 servers means one can die while the rest still carry peak.',
    signals: ['Server CPU above ~70% at peak means no room for a crash or spike', 'Errors at the app tier right after "host retired"'],
    fixes: [
      { fix: 'Load balancer + N+1 servers', tradeoff: 'Costs one spare server; survives one crash.' },
      { fix: 'A bigger single server', tradeoff: 'More capacity, still one point of failure.' },
    ],
    seniorView: 'Size for peak with one instance missing. Capacity planning is "N+1 at peak", not "N at average".',
  },
  hints: ['Users → Load Balancer → App Server (several instances) → Postgres.', 'Size so that peak fits even with one server missing.'],
  naiveSolution: design([[['client', 'client']], [['app', 'appServer', { instances: 1, size: 'large' }]], [['db', 'postgres', { size: 'medium' }]]], [['client', 'app'], ['app', 'db']]),
  referenceSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 4 }]], [['db', 'postgres', { size: 'medium' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db']],
    {},
    ['client'],
  ),
};

export const cacheHotReads: Scenario = {
  id: 'lesson-cache',
  tier: 1,
  title: 'Cache the hot reads',
  tagline: 'Most reads ask for the same things. Answer them from memory.',
  brief: 'A sports scores API is drowning its database in reads.',
  concepts: ['caching', 'read-heavy'],
  guide: {
    insight: 'A cache keeps popular answers in memory. If 90% of reads hit it, the database only sees the other 10%, and a smaller database is enough.',
    components: ['redis'],
  },
  clarify: {
    maxAsks: 4,
    questions: [
      { id: 'traffic', q: 'How much traffic?', quality: 'critical', answer: 'Up to 24,000 requests per second during matches.' },
      { id: 'mix', q: 'Reads or writes?', quality: 'critical', answer: '97% reads. Scores change a few times a minute per match.' },
      { id: 'sla', q: 'Targets?', quality: 'critical', answer: 'P99 under 150 ms, 99.5% success.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$3,000/month.' },
      { id: 'data', q: 'How much data is read often?', quality: 'useful', answer: 'Today\'s matches: well under 8 GB.' },
      { id: 'color', q: 'Team colors in the API?', quality: 'irrelevant', answer: 'Not architecture.' },
    ],
  },
  estimation: [{ id: 'dbReads', label: 'Database reads/s with a 90% hit ratio', unit: 'req/s', truth: 2330, steps: ['24,000 × 97% reads ≈ 23,300 reads/s', '10% miss → ≈ 2,300 reads/s reach the database'] }],
  types: [
    { id: 'read', label: 'GET /matches/:id', share: 0.97, cls: 'read', reqKB: 0.3, respKB: 0.6, cacheable: true, hotKeyShare: 0.05 },
    { id: 'write', label: 'PUT /matches/:id/score', share: 0.03, cls: 'write', reqKB: 0.5, respKB: 0.2, cacheable: true },
  ],
  peakRps: 24000,
  avgRps: 5000,
  context: { clientRttMs: 40, workingSetGB: 4, storageGB: 100, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.995, p99Ms: 150, budget: 3000 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 30,
    failure: 'traffic_spike',
    target: 'role:client',
    params: { factor: 1.3 },
    title: 'Last-minute goal',
    changes: [{ atSec: 68, text: 'A final was decided in stoppage time' }],
    rootCause: 'A late goal in a final sent 1.3× peak traffic for half a minute.',
    diagnosis: [
      { id: 'burst', text: 'More fans checked scores at once', correct: true, feedback: 'Yes: reads rose 30%. With a cache, the database only sees the extra misses.' },
      { id: 'cache', text: 'The cache was flushed', correct: false, feedback: 'The hit ratio stayed steady.' },
      { id: 'writes', text: 'Too many score updates', correct: false, feedback: 'Writes are 3% of traffic and did not change.' },
    ],
  },
  teaching: {
    whatHappened: 'Almost every request reads the same few matches. Without a cache, each one is a database query.',
    why: 'A large database handles ~20K reads/s; 23K reads/s saturate it and latency explodes. A cache in front absorbs the repeats so the database sees only misses.',
    signals: ['Database load above 100% while app servers are fine', 'Cache hit ratio once a cache is added'],
    fixes: [
      { fix: 'Redis cache (cache-aside)', tradeoff: 'Cheap per read; cached data can be slightly stale until it expires or is invalidated.' },
      { fix: 'Read replicas', tradeoff: 'Fresh data, but each replica costs a full database.' },
    ],
    seniorView: 'Decide how stale a read may be. "A score up to 2 seconds old is fine" is what makes the cache legal.',
  },
  hints: ['Add Redis next to Postgres and connect the app to both.', 'The app reads the cache first and falls back to the database on a miss.'],
  naiveSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 13 }]], [['db', 'postgres', { size: 'large' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db']],
  ),
  referenceSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 13 }]], [['cache', 'redis', { memoryGB: 4, replicas: 1 }], ['db', 'postgres', { size: 'medium' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db']],
    {},
    ['client'],
  ),
};

export const queueTheWork: Scenario = {
  id: 'lesson-queue',
  tier: 1,
  title: 'Queue the work',
  tagline: 'Accept work now, do it a moment later, even while the database is away.',
  brief: 'A live TV poll collects votes during a show.',
  concepts: ['queues', 'async-processing', 'decoupling'],
  guide: {
    insight: 'A queue decouples accepting work from doing it: votes wait safely in line while the database is busy or restarting, and workers write them when it is back.',
    components: ['sqs', 'worker'],
  },
  clarify: {
    maxAsks: 4,
    questions: [
      { id: 'traffic', q: 'How many votes?', quality: 'critical', answer: 'About 3,000 requests per second during the show, almost all of them votes.' },
      { id: 'async', q: 'Must a vote be counted instantly?', quality: 'critical', answer: 'No. Accept it instantly; counting it within a minute is fine.' },
      { id: 'sla', q: 'Targets?', quality: 'critical', answer: 'P99 under 200 ms, 99% of requests succeed, every vote counted within 60 s.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$2,500/month.' },
      { id: 'maint', q: 'Can the database ever be unavailable?', quality: 'useful', answer: 'Its maintenance window restarts it for ~20 s, and the window overlaps the show.' },
      { id: 'host', q: 'Who is the host?', quality: 'irrelevant', answer: 'Does not change the design.' },
    ],
  },
  estimation: [{ id: 'backlog', label: 'Votes queued during a 20 s database restart', unit: 'votes', truth: 57_000, steps: ['3,000 req/s × 95% votes ≈ 2,850 votes/s', '× 20 s ≈ 57,000 votes waiting in the queue'] }],
  types: [
    { id: 'vote', label: 'POST /votes', share: 0.95, cls: 'write', reqKB: 0.3, respKB: 0.1, asyncOk: true },
    { id: 'results', label: 'GET /results', share: 0.05, cls: 'read', reqKB: 0.3, respKB: 1, cacheable: true },
  ],
  peakRps: 3000,
  avgRps: 150,
  context: { clientRttMs: 40, workingSetGB: 1, storageGB: 50, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.99, p99Ms: 200, budget: 2500, maxAsyncDelaySec: 60 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 20,
    failure: 'node_down',
    target: 'role:db',
    title: 'Database maintenance restart',
    changes: [{ atSec: 69, text: 'Managed database maintenance window started' }],
    rootCause: 'The managed database restarted for maintenance and refused connections for 20 seconds.',
    diagnosis: [
      { id: 'restart', text: 'The database was restarting', correct: true, feedback: 'Yes: the database refused connections for 20 s. Synchronous writes fail; queued votes wait and are written afterwards.' },
      { id: 'burst', text: 'A burst of votes', correct: false, feedback: 'Requests per second were flat.' },
      { id: 'app', text: 'The app servers crashed', correct: false, feedback: 'App servers were up and returning errors from their database calls.' },
    ],
  },
  teaching: {
    whatHappened: 'For 20 seconds the database refused connections while it restarted.',
    why: 'Written synchronously, every vote during the restart fails: the request cannot finish without the database. Put on a queue, the vote is accepted at once, waits safely, and a worker writes it when the database is back.',
    signals: ['Errors at the app tier, and the database marked down', 'With a queue: queue depth rises, then drains; vote errors stay at zero'],
    fixes: [
      { fix: 'Queue + workers for votes', tradeoff: 'Survives database restarts and bursts; counts lag by seconds, and retried messages can be delivered twice (make the write idempotent).' },
      { fix: 'Database standby', tradeoff: 'Shortens the outage to the failover time, but writes still fail during it.' },
    ],
    seniorView: 'Ask which work must finish before the response. Anything that can be "accepted now, done soon" can go through a queue, and then a dependency outage becomes a delay instead of an error.',
  },
  hints: ['App → Queue (SQS) → Workers → Postgres for votes; keep App → Postgres for reading results.', 'Workers need spare capacity to drain the backlog after the restart.'],
  naiveSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 3 }]], [['db', 'postgres', { size: 'large' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db']],
  ),
  referenceSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 3 }]], [['queue', 'sqs']], [['workers', 'worker', { instances: 4 }]], [['db', 'postgres', { size: 'large' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db'], ['queue', 'workers'], ['workers', 'db', { retries: 2 }]],
    {},
    ['client'],
  ),
};

export const LESSONS: Scenario[] = [requestPath, staticSite, spreadTheLoad, cacheHotReads, queueTheWork];
