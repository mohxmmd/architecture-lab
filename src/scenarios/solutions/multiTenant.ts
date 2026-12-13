import type { Design, NodeSpec } from '../../engine/types';
import { design } from '../builder';
import { multiTenant } from '../multiTenant';
import type { SolutionGuide } from '../schema';

/** The reference with a few settings changed. */
const variant = (patch: (n: Record<string, NodeSpec>) => void): Design => {
  const d = structuredClone(multiTenant.referenceSolution);
  patch(Object.fromEntries(d.nodes.map((n) => [n.id, n])));
  return d;
};

export const multiTenantSolution: SolutionGuide = {
  walkthrough: [
    '5,000 tenants send ~30K req/s at peak: 85% reads, 10% writes and 5% heavy report queries from one enterprise tenant, BigCo.',
    'Start with the connection math. Today 30 app servers × 100-connection pools = 3,000 possible connections against Postgres\'s max_connections of 500. Under load the pools fill, and new connections are refused.',
    'Fewer, fuller app servers fix it: 13 instances × 20 connections = 260, well under 500, so no pooler is needed. PgBouncer is the fix when you cannot shrink the pools (see the alternatives).',
    'Reads are cacheable: a 24 GB Redis takes most of them, and a large Postgres with 2 read replicas carries the rest at ~57% at peak.',
    'The incident is a noisy neighbor: BigCo\'s quarter-end export runs at 20× its normal rate. Without limits, its share of every shared resource grows until everyone else is slowed down.',
    'So the entry point is an API gateway with per-tenant quotas: BigCo gets its contracted share and a 429 beyond it, and the other 4,999 tenants never notice.',
    'The total is ~$8.3K/month against $10.5K. The database is the largest line: three large instances (~$2.2K) each storing 4 TB on gp3 (~$1.4K), then internet egress (~28 TB).',
  ],
  nodeNotes: {
    gw: 'Authenticates tenants and enforces per-tenant quotas, so one tenant cannot take the whole system. 4 self-hosted nodes; quota counters live in Redis so every node sees the same totals. With per-node counters, each of the 4 nodes would allow BigCo its full quota: 4× in total.',
    app: '13 medium instances at ~81% CPU at peak. Pools of 20 connections keep the total (260) far below max_connections.',
    cache: 'Caches tenant reads (keyed by tenant + object) and holds the gateway\'s rate-limit counters. One replica keeps it warm through a node loss.',
    db: 'A large primary for writes and 2 read replicas for reads and reports. 260 connections from right-sized pools fit under max_connections without a pooler.',
  },
  alternatives: [
    {
      id: 'no-quotas',
      title: 'Same design without per-tenant quotas',
      idea: 'Keep the gateway and cache, but treat all traffic alike: no limit per tenant.',
      design: variant((n) => {
        n.gw.config.tenantQuotas = false;
      }),
      expect: 'fail',
      pros: ['Nothing to configure or explain to customers', 'BigCo\'s export finishes faster'],
      cons: ['BigCo\'s 20× burst saturates the shared app tier; availability for everyone drops to ~75%', 'You find out which tenant caused it only after the fact'],
      whenToChoose: 'Single-tenant systems, or when every tenant is small and similar.',
    },
    {
      id: 'bigger-db',
      title: 'Buy a bigger database instead of limiting tenants',
      idea: 'A plain load balancer, an XLarge Postgres with 3 replicas and PgBouncer: enough capacity that the export should fit.',
      design: design(
        [
          [['client', 'client', {}, 'Tenants']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 13, dbPoolSize: 20 }]],
          [['cache', 'redis', { memoryGB: 24, replicas: 1 }], ['db', 'postgres', { size: 'xlarge', readReplicas: 3, pooler: true }]],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['No customer-facing limits', 'More headroom for normal growth'],
      cons: ['The noisy tenant floods the first shared resource, and here that is the app tier, not the database: availability still ~75%', '~$12.1K/month: over budget, and the next tenant to grow 20× breaks it again'],
      whenToChoose: 'Never as the fix for a noisy neighbor. Capacity does not create isolation.',
    },
    {
      id: 'managed-gateway',
      title: 'A managed API gateway with usage plans',
      idea: 'Use the cloud provider\'s API gateway with per-tenant usage plans instead of running gateway nodes yourself.',
      design: variant((n) => {
        n.gw.config.mode = 'managed';
      }),
      expect: 'fail',
      pros: ['No gateway servers to run, patch or scale', 'Per-API-key throttling and quotas are built in'],
      cons: ['Billed per request: ~26 billion requests a month is ~$58K at REST API prices, six times the whole budget', 'Adds a few milliseconds per request'],
      whenToChoose: 'Low-volume APIs (millions, not billions, of requests a month), where per-request pricing is cheaper than servers.',
    },
    {
      id: 'pooler-many-apps',
      title: 'Keep the old app fleet, fix connections with PgBouncer',
      idea: 'The reference gateway and quotas, but the original 30 app servers with 100-connection pools, all going through PgBouncer.',
      design: variant((n) => {
        n.app.config.instances = 30;
        n.app.config.dbPoolSize = 100;
        n.db.config.pooler = true;
      }),
      expect: 'pass',
      pros: ['No change to the application\'s pool settings', 'PgBouncer turns 3,000 client connections into a few dozen server connections', 'Plenty of app headroom (~35% CPU)'],
      cons: ['~$9.5K/month: 17 extra app servers that sit mostly idle', 'Transaction pooling breaks session state (SET, advisory locks, session-level prepared statements)'],
      whenToChoose: 'When you cannot change the application quickly. Right-size the pools afterwards.',
    },
  ],
  facts: [
    {
      text: 'Notion split its single Postgres database into 480 logical shards spread over 32 physical databases, keyed by workspace ID, so one workspace\'s data always lives together.',
      source: 'Notion, Herding elephants: lessons learned from sharding Postgres at Notion (2021)',
    },
    { text: 'Postgres starts a separate operating-system process for every connection, which is why max_connections is usually kept in the hundreds (the default is 100) and poolers like PgBouncer exist.', source: 'PostgreSQL documentation' },
    {
      text: 'Shuffle sharding gives each customer a random combination of a few workers out of many. A poison tenant takes down only its own combination, which almost no other tenant fully shares.',
      source: 'AWS Builders\' Library, Workload isolation using shuffle-sharding',
    },
    { text: 'Many SaaS companies isolate their largest customers in dedicated "cells": a full copy of the stack serving a subset of tenants, so a failure or overload is contained to one cell.' },
  ],
};
