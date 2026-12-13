import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const C: NodeTuple[] = [['client', 'client']];
const queued = (queue: NodeTuple, workers: number, db: 'medium' | 'large') =>
  design(
    [C, [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 3 }]], [queue], [['workers', 'worker', { instances: workers }]], [['db', 'postgres', { size: db }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db'], ['queue', 'workers'], ['workers', 'db', { retries: 2 }]],
  );
const direct = (edge: EdgeTuple[2], standby = false) =>
  design([C, [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 3 }]], [['db', 'postgres', { size: 'large', standby }]]], [['client', 'lb'], ['lb', 'app'], ['app', 'db', edge]]);

export const lessonQueueSolution: SolutionGuide = {
  walkthrough: [
    '3,000 requests/s during the show, 95% of them votes: ~2,850 votes/s. A vote must be accepted at once but only counted within 60 s.',
    'The database restarts for 20 s mid-show. Writing votes synchronously, every vote in that window fails: availability drops to 88.3% against a 99% target.',
    'So accept the vote into a queue and answer "thanks" right away. SQS accepts messages whether or not the database is up; ~57,000 votes (2,850/s × 20 s) wait there safely.',
    'Workers read the queue and write votes to Postgres. When the database is back, 4 medium workers (~36% busy normally) drain the backlog quickly: the oldest vote waits ~5.6 s, far under 60 s.',
    'Reading results (5% of traffic) still goes straight to the database and fails during the restart. That is why availability is 99.4%, not 100%, and still above the 99% target.',
    'A large Postgres has to absorb the normal writes, the results reads and the drain burst after the restart (~50% at peak).',
    'Cost: ~$1,800/month against $2,500. The queue is $449: each vote is about three SQS requests (send, receive, delete) at $0.40 per million.',
  ],
  nodeNotes: {
    lb: 'One entry point for the voting app; spreads 3,000 req/s over three servers.',
    app: 'Puts each vote on the queue and answers immediately; reads results from Postgres. Three medium servers at ~18% CPU: enqueueing is cheap.',
    queue: 'The buffer that turns a database outage into a delay. It keeps accepting votes during the restart and holds them until workers catch up.',
    workers: 'Four workers write queued votes to Postgres, with retries for transient errors. Their spare capacity is what drains the post-restart backlog in seconds.',
    db: 'Stores votes and serves results. Large, so the burst of queued votes after the restart does not slow down results reads.',
  },
  alternatives: [
    {
      id: 'standby',
      title: 'A database standby instead of a queue',
      idea: 'Keep writing votes synchronously, but give Postgres a Multi-AZ standby.',
      design: direct({}, true),
      expect: 'fail',
      pros: ['Protects against the database host dying', 'No change to the application code'],
      cons: ['A maintenance restart or failover still refuses writes for a while, and every vote in that window fails: 88.3% availability', 'Doubles the database cost ($1,761/month in total)'],
      whenToChoose: 'Alongside a queue, to shorten outages of data that cannot wait. Not as a substitute for one.',
    },
    {
      id: 'retries',
      title: 'Retry failed writes',
      idea: 'No queue: the app retries each vote up to three times when the database errors.',
      design: direct({ retries: 3 }),
      expect: 'fail',
      pros: ['A one-line change', 'Helps with very short blips'],
      cons: ['A 20-second restart outlasts every retry, so the votes still fail: 88.1% availability', 'Retries multiply load on a database that is just coming back'],
      whenToChoose: 'For brief, transient errors only, with backoff and a limit. A queue is a retry that can wait minutes.',
    },
    {
      id: 'two-workers',
      title: 'Fewer workers',
      idea: 'The reference with two workers instead of four.',
      design: queued(['queue', 'sqs'], 2, 'large'),
      expect: 'pass',
      pros: ['Cheaper: $1,665/month', 'The database sees a gentler drain after the restart'],
      cons: ['Workers run flat out at peak, and the oldest vote waits ~14 s instead of ~6 s', 'Little room if the show runs longer or traffic grows'],
      whenToChoose: 'When the delay budget is generous: queue depth and age tell you when to add workers.',
    },
    {
      id: 'kafka',
      title: 'Kafka instead of SQS',
      idea: 'Votes go to a three-broker Kafka cluster; workers consume them from its partitions.',
      design: queued(['queue', 'kafka'], 4, 'large'),
      expect: 'pass',
      pros: ['Keeps the vote log for days: you can replay it to recount', 'Many consumers (counting, fraud checks, analytics) can read the same stream'],
      cons: ['$2,105/month: three brokers cost more than SQS at this volume', 'Brokers, partitions and consumer groups to run; votes waited up to ~21 s in this run'],
      whenToChoose: 'When several systems need the same events, or you need to replay them. For "do this job later", a managed queue is simpler.',
    },
    {
      id: 'medium-db',
      title: 'A smaller database behind the queue',
      idea: 'The reference with a medium Postgres.',
      design: queued(['queue', 'sqs'], 4, 'medium'),
      expect: 'fail',
      pros: ['$360/month cheaper ($1,445 in total)', 'Votes are still never lost'],
      cons: ['The workers\' vote writes and the results reads together saturate a medium database at peak: results reads slow to a P99 of 311 ms against a 200 ms target'],
      whenToChoose: 'If the workers are rate-limited so their writes cannot crowd out the reads, or results are served from a cache.',
    },
  ],
  facts: [
    {
      text: 'Little\'s law: the number of items waiting equals the arrival rate × how long each waits. 2,850 votes/s arriving during a 20 s outage means ~57,000 votes in the queue.',
      source: 'John Little, A Proof for the Queuing Formula L = λW (1961)',
    },
    {
      text: 'SQS standard queues deliver every message at least once and may occasionally deliver it twice or out of order. Consumers should be idempotent, for example by storing each vote id once.',
      source: 'Amazon SQS documentation',
    },
    {
      text: 'SQS keeps messages for 4 days by default (up to 14 days), and a received message stays hidden for a 30-second visibility timeout. If the worker does not delete it in time, it reappears for another worker.',
      source: 'Amazon SQS documentation',
    },
    {
      text: 'Sending, receiving and deleting in batches of up to 10 messages costs the same as a single request, which can cut an SQS bill by up to 10×.',
      source: 'Amazon SQS pricing',
    },
  ],
};
