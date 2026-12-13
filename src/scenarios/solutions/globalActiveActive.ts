import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { Config } from '../../engine/types';
import type { SolutionGuide } from '../schema';

/** Two regional stacks behind DNS, sharing one data node (`db`) that both app tiers call. */
const twoRegions = (db: NodeTuple, dns: Config = { routing: 'latency', ttlSec: 30, healthChecks: true }, instances = 8) =>
  design(
    [
      [['client', 'client', {}, 'Users (US + EU)']],
      [['dns', 'dns', dns]],
      [['lbUS', 'loadBalancer', {}, 'LB', 'us-east'], ['lbEU', 'loadBalancer', {}, 'LB', 'eu-west']],
      [['appUS', 'appServer', { instances }, 'App', 'us-east'], ['appEU', 'appServer', { instances }, 'App', 'eu-west']],
      [['cacheUS', 'redis', { memoryGB: 16 }, 'Redis', 'us-east'], db, ['cacheEU', 'redis', { memoryGB: 16 }, 'Redis', 'eu-west']],
    ],
    [
      ['client', 'dns'],
      ['dns', 'lbUS'],
      ['dns', 'lbEU'],
      ['lbUS', 'appUS'],
      ['lbEU', 'appEU'],
      ['appUS', 'cacheUS', { timeoutMs: 100 }],
      ['appEU', 'cacheEU', { timeoutMs: 100 }],
      ['appUS', db[0], { timeoutMs: 500 }],
      ['appEU', db[0], { timeoutMs: 500 }],
    ] as EdgeTuple[],
    { metrics: true, alerting: true },
  );
const globalTable: NodeTuple = ['ddb', 'dynamodb', { mode: 'on_demand', globalTable: true }, 'DynamoDB global table', 'us-east'];

export const globalActiveActiveSolution: SolutionGuide = {
  walkthrough: [
    'Half the users are in Europe, half in the US. A transatlantic round trip is ~80 ms, and the p99 target is 120 ms, so one region cannot serve both continents. Each continent needs its own running stack.',
    'Latency-based DNS sends each user to the nearest region. Health checks take a dead region out of the answers, and the 30 s TTL bounds how long clients keep the old answer. Recovery time is detection plus TTL: ~59 s measured, against a 90 s RTO.',
    'Each region must carry all 20K req/s on its own when the other is gone (N+1 regions). 8 instances per region run at ~43% normally, and the survivor runs at ~85% after failover.',
    'The data must already be in both regions when one disappears. A DynamoDB global table replicates every write to the other region, usually within about a second, so the data-loss window (RPO) is ~1 s against the 5 s limit.',
    'Both regions accept writes (multi-active). Concurrent writes to the same record are resolved by "last writer wins", which is acceptable here because the brief says such conflicts are rare.',
    'Each region has its own Redis cache, so reads stay local. Caches are not replicated: after a failover, the survivor\'s cache refills from its local copy of the table.',
    'About $7.5K/month against $14K. The availability target (85%) counts the 100 s outage; ~87% is measured because users in the dead region fail until DNS moves them.',
  ],
  nodeNotes: {
    dns: 'Latency-based routing with health checks and a 30 s TTL. This is the failover mechanism: nobody flips a switch, the dead region simply stops appearing in DNS answers.',
    lbUS: 'Entry point for us-east. Regional: it fails with its region, and DNS routes around it.',
    lbEU: 'Entry point for eu-west, close to European users so they skip the transatlantic round trip.',
    appUS: '8 instances: ~43% CPU on a normal day, enough to carry all 20K req/s alone if eu-west fails.',
    appEU: 'A mirror of the US tier with the same N+1 sizing. Nothing in it depends on the other region.',
    cacheUS: 'Region-local cache for profile and settings reads. Losing it in the outage costs nothing: the US users are elsewhere by then.',
    ddb: 'Drawn in us-east, but as a global table it has a full replica in eu-west that keeps serving reads and writes when us-east is gone. Replicated writes are billed in both regions (~$1.3K/month).',
    cacheEU: 'The eu-west cache. After failover it takes US users too and fills from the eu-west table replica.',
  },
  alternatives: [
    {
      id: 'single-primary',
      title: 'Stacks in both regions, one Postgres primary in us-east',
      idea: 'Run the app in both regions, but keep a single Postgres primary in us-east with a standby and an async cross-region replica in eu-west.',
      design: twoRegions(['db', 'postgres', { size: 'large', standby: true, crossRegionReplica: true }, 'Postgres', 'us-east']),
      expect: 'fail',
      pros: ['Familiar SQL and strong consistency for writes', 'RTO ~60 s and RPO ~1 s once the replica is promoted', 'No write conflicts: one primary decides'],
      cons: ['EU app servers call the US database on every cache miss: p99 rises to 132 ms, over the 120 ms target', 'Availability 84.7%, just under the target', 'Promoting the replica must be automated and tested, or it becomes a manual step during the outage'],
      whenToChoose: 'Write-heavy relational data where conflicts are unacceptable, and EU latency targets that allow a transatlantic hop.',
    },
    {
      id: 'active-passive',
      title: 'Active-passive: everyone in us-east until it fails',
      idea: 'The same two stacks and global table, but DNS failover routing sends all users to us-east and only uses eu-west when us-east is down.',
      design: twoRegions(globalTable, { routing: 'failover', ttlSec: 30, healthChecks: true }),
      expect: 'fail',
      pros: ['Simple mental model: one live region at a time', 'The passive region can run smaller until it is needed (here it is fully sized)'],
      cons: ['European users pay ~80 ms on every request: p99 144 ms', 'Only ~74% of requests succeed over the run', 'You pay for a second region that serves no one on a normal day'],
      whenToChoose: 'Users in one geography, where the second region exists only for disaster recovery.',
    },
    {
      id: 'long-ttl',
      title: 'The reference with a 5-minute DNS TTL',
      idea: 'Identical, but DNS answers are cached for 300 s instead of 30 s.',
      design: twoRegions(globalTable, { routing: 'latency', ttlSec: 300, healthChecks: true }),
      expect: 'fail',
      pros: ['10× fewer DNS queries', 'Fewer lookups on the client'],
      cons: ['Clients keep sending traffic to the dead region until their cached answer expires: recovery takes 100 s here (the outage ends first), over the 90 s RTO', 'Availability falls to ~73%'],
      whenToChoose: 'Records that never fail over. For anything health-checked, the TTL is part of your RTO.',
    },
    {
      id: 'half-sized',
      title: 'Each region sized only for its own half',
      idea: '4 app instances per region: enough for a normal day, half the compute cost.',
      design: twoRegions(globalTable, undefined, 4),
      expect: 'fail',
      pros: ['$6.9K/month instead of $7.5K', 'Both regions run at a comfortable ~85% on a normal day'],
      cons: ['When us-east fails, eu-west receives twice its capacity and saturates: it never recovers during the outage', 'Availability drops to ~61%: the failover moves the outage instead of ending it'],
      whenToChoose: 'Never for real disaster recovery, unless autoscaling can double the survivor faster than your RTO (it usually cannot).',
    },
    {
      id: 'short-ttl',
      title: 'The reference with a 10-second TTL',
      idea: 'Identical, but DNS answers expire after 10 s, so clients move to the healthy region sooner.',
      design: twoRegions(globalTable, { routing: 'latency', ttlSec: 10, healthChecks: true }),
      expect: 'pass',
      pros: ['Recovery in ~40 s instead of ~59 s', 'Availability rises to ~90%', 'Costs only a little more in DNS queries'],
      cons: ['Some resolvers and client runtimes cache answers longer than the TTL, so real failover is slower than the number says', 'More DNS lookups add latency to cold connections'],
      whenToChoose: 'When RTO is tight and you control the clients (mobile apps, SDKs) well enough to know they honor the TTL.',
    },
  ],
  facts: [
    {
      text: 'In October 2018, 43 seconds of lost connectivity between GitHub\'s East Coast network hub and its primary data center led to 24 hours and 11 minutes of degraded service. Automated failover promoted databases on the West Coast, writes landed in both regions, and reconciling them took most of that time.',
      source: 'GitHub blog, October 21 post-incident analysis (2018)',
    },
    {
      text: 'DynamoDB global tables are multi-active: every replica accepts writes, changes usually reach other regions within about a second, and concurrent writes to the same item are resolved by last writer wins.',
      source: 'Amazon DynamoDB developer guide, Global tables',
    },
    {
      text: 'Light in optical fiber travels at about 200,000 km/s, two thirds of its speed in a vacuum. That is roughly 1 ms of round trip per 100 km of fiber, a floor no software can remove.',
    },
    {
      text: 'Netflix practices region failure with "Chaos Kong", which evacuates traffic from an entire AWS region to check that the remaining regions can absorb it.',
      source: 'Netflix tech blog, Chaos Engineering Upgraded (2015)',
    },
  ],
};
