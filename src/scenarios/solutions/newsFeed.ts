import { design } from '../builder';
import type { SolutionGuide } from '../schema';

const M = { metrics: true, alerting: true };

/** The reference pipeline (app → Kafka → workers → Redis timelines) with a given fanout strategy. */
const pipeline = (fanout: 'write' | 'hybrid', workers: number, partitions = 24) =>
  design(
    [
      [['client', 'client']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 14, fanout, dbPoolSize: 10 }]],
      [['kafka', 'kafka', { partitions }]],
      [['workers', 'worker', { instances: workers, fanout }]],
      [['cache', 'redis', { shards: 4, replicas: 1, memoryGB: 12 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }]],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['kafka', 'workers'],
      ['workers', 'cache', { timeoutMs: 200 }],
      ['workers', 'db', { timeoutMs: 1000 }],
    ],
    M,
  );

export const newsFeedSolution: SolutionGuide = {
  walkthrough: [
    '50M daily users load their feed ~36K times/s at peak, and post ~4K times/s. Reads outnumber writes ~10:1, so make reads cheap even if writes cost more.',
    'Fanout-on-read builds each feed when it is opened: ~20 followee queries per load is ~720K database reads/s. No reasonable database tier serves that.',
    'Fanout-on-write precomputes feeds: each post is pushed into the cached timelines of its active followers (~50 on average), ~200K cheap Redis inserts/s. A feed load becomes one Redis read.',
    'But follower counts follow a power law. One post by a 50M-follower account is 50M inserts on its own. During the awards show these posts flood the workers and every feed goes stale.',
    'Hybrid fanout fixes it: push posts from normal accounts, and for the few celebrity accounts skip the push and merge their recent posts into the feed at read time. The read path does a few extra lookups; the write path loses its worst case.',
    'Posts go to Kafka and 6 workers do the fanout asynchronously (the freshness target is 60 s). Timelines live in 4 Redis shards of 12 GB; only active users\' timelines are cached.',
    'The app tier runs at ~90% CPU at peak and Postgres at ~74%. The biggest costs are ~70 TB/month of feed responses to the internet (~$5.9K) and 20 TB of posts on gp3, stored by the primary and its replica (~$4.6K), out of ~$16.2K in total.',
  ],
  nodeNotes: {
    lb: 'Spreads ~40K req/s over the app tier.',
    app: 'Serves feed loads from Redis timelines and merges in recent celebrity posts (hybrid fanout). Writes new posts to Postgres and Kafka. 14 instances run at ~90% CPU at peak, the tightest part of the design.',
    kafka: 'Queues new posts for fanout so posting stays fast and a burst of posts waits instead of failing.',
    workers: 'Push each normal post into followers\' cached timelines and skip celebrity accounts. 6 workers run at ~44% at peak.',
    cache: 'Precomputed timelines (lists of post ids) for active users, across 4 shards. Replicas matter: losing timelines means rebuilding them from the database.',
    db: 'Posts, users and the follow graph. It serves celebrity posts merged at read time and timeline rebuilds for users whose cache entry expired.',
  },
  alternatives: [
    {
      id: 'pull-cache',
      title: 'Fanout-on-read with a cache',
      idea: 'No fanout pipeline: build each feed at read time from followees\' posts, with Redis caching and three read replicas.',
      design: design(
        [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 14, fanout: 'read' }]], [['cache', 'redis', { shards: 4, replicas: 1, memoryGB: 12 }], ['db', 'postgres', { size: 'large', readReplicas: 3 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        M,
      ),
      expect: 'fail',
      pros: ['Posting is instant and cheap', 'Celebrity posts cost nothing extra', 'No timelines to store or rebuild'],
      cons: ['Each feed load still does ~20 lookups: the app tier saturates and only ~38% of requests succeed, p99 ~3 s', 'Work grows with readers × followees, the expensive side'],
      whenToChoose: 'Write-heavy or rarely read feeds, or as the celebrity half of a hybrid design.',
    },
    {
      id: 'pull-big-db',
      title: 'Fanout-on-read on a bigger database',
      idea: 'No cache at all: an XLarge Postgres with five read replicas answers every feed query.',
      design: design(
        [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 14, fanout: 'read' }]], [['db', 'postgres', { size: 'xlarge', readReplicas: 5 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }]],
        M,
      ),
      expect: 'fail',
      pros: ['One data store, always consistent'],
      cons: ['Six XLarge instances cost ~$8.6K/month and still cannot serve ~720K reads/s: ~10% availability', 'Each of the six copies stores all 20 TB (~$13.8K of storage): ~$30K/month, far over budget'],
      whenToChoose: 'Never at this scale. It shows why feeds are precomputed.',
    },
    {
      id: 'pure-push',
      title: 'Pure fanout-on-write',
      idea: 'The reference pipeline, but every post is pushed to every follower, celebrities included.',
      design: pipeline('write', 6),
      expect: 'fail',
      pros: ['The simplest read path: one Redis read per feed', 'Works well on a normal day'],
      cons: ['Celebrity posts create millions of inserts: the fanout backlog reaches ~217 s, far past the 60 s freshness target', 'Most of those inserts go to followers who will not open the app today'],
      whenToChoose: 'When no account has a huge following (e.g. a team or family app).',
    },
    {
      id: 'push-more-workers',
      title: 'Pure push with 5× the workers',
      idea: 'Keep pushing to everyone, and add workers (30) and partitions (60) to keep up with celebrity posts.',
      design: pipeline('write', 30, 60),
      expect: 'fail',
      pros: ['No change to the read path or the code'],
      cons: ['The bottleneck moves to Redis, which now takes the insert storm: p99 ~830 ms, availability ~99.66% and still ~125 s of delay', '~$1.7K/month more to pay for the amplification instead of removing it'],
      whenToChoose: 'Never as the fix: adding capacity for a cost that grows with follower count only buys time.',
    },
    {
      id: 'hybrid-lean',
      title: 'Hybrid with fewer workers',
      idea: 'The reference with 3 fanout workers instead of 6.',
      design: pipeline('hybrid', 3),
      expect: 'pass',
      pros: ['~$210/month cheaper', 'Hybrid fanout already removed the expensive work, so 3 workers keep up'],
      cons: ['Less room for a burst of posts or a slow Redis shard', 'The workers become the bottleneck during the incident'],
      whenToChoose: 'When monitoring shows fanout lag well under the freshness target.',
    },
  ],
  facts: [
    {
      text: 'Twitter precomputed home timelines in Redis by fanning out each tweet to followers\' lists, served ~300K timeline reads per second (2012), and merged tweets from very high-follower accounts at read time.',
      source: 'Raffi Krikorian, Timelines at Scale, QCon San Francisco (2012)',
    },
    { text: 'Facebook\'s TAO, the cache in front of its social graph, was reported to sustain about a billion reads per second.', source: 'Bronson et al., TAO: Facebook\'s Distributed Data Store for the Social Graph, USENIX ATC 2013' },
    { text: 'Follower counts follow a power law: a tiny fraction of accounts have most of the followers. Averages hide the accounts that decide your architecture.' },
  ],
};
