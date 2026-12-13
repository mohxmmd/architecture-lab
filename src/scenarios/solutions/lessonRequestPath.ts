import { design } from '../builder';
import type { SolutionGuide } from '../schema';

export const lessonRequestPathSolution: SolutionGuide = {
  walkthrough: [
    '13 million requests a day is ~150/s on average and ~450/s at the evening peak. That is small: one small server (~1,500 simple requests/s) runs at about a third of its CPU.',
    'Load is not the problem. The incident is a deploy that restarts the server for 40 seconds, and with one copy every request fails until it is back (76.5% availability against a 99% target).',
    'The server keeps no data: notes live in Postgres. So any copy of the server can answer any request, and a second copy is all it takes to survive a restart.',
    'Two small instances run at ~16% CPU each at peak. When one restarts, the other carries everything at ~33%, so a bigger size buys nothing here.',
    'A small Postgres sees ~370 reads/s and ~80 writes/s at peak (~13% load). It stays a single point of failure, but the budget leaves no room for a standby, and the incident does not touch it.',
    'Total: ~$380/month against $500. Two small servers cost $70; the database ($180) and internet egress (~1 TB, $89) are the bigger lines.',
  ],
  nodeNotes: {
    app: 'Two small stateless instances. Either one can carry peak alone, so a deploy or crash restarts one while the other keeps serving. In production a load balancer or DNS spreads requests across them (the next lesson).',
    db: 'The memory of the system: every note lives here, which is what lets the servers be disposable. A small instance is ~13% busy at peak.',
  },
  alternatives: [
    {
      id: 'one-big-server',
      title: 'One bigger server',
      idea: 'Replace the small server with one large instance (8 vCPU) for more headroom.',
      design: design([[['client', 'client']], [['app', 'appServer', { instances: 1, size: 'large' }]], [['db', 'postgres', { size: 'small' }]]], [['client', 'app'], ['app', 'db']]),
      expect: 'fail',
      pros: ['Lots of spare CPU', 'Still one thing to deploy and watch'],
      cons: ['A restart still takes the whole site down: availability is 76.5%, the same as the small server', 'Costs more ($451/month) and fixes the wrong problem'],
      whenToChoose: 'When the server is short of CPU or memory, never as a fix for downtime.',
    },
    {
      id: 'load-balancer',
      title: 'Put a load balancer in front of the two servers',
      idea: 'The reference plus a managed load balancer that health-checks both instances and spreads requests between them.',
      design: design([[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2, size: 'small' }]], [['db', 'postgres', { size: 'small' }]]], [['client', 'lb'], ['lb', 'app'], ['app', 'db']]),
      expect: 'pass',
      pros: ['How it is done in production: one address for users, any number of servers behind it', 'Health checks stop traffic to a restarting server', 'Adding a third server needs no client change'],
      cons: ['~$60/month more ($444 in total)', 'One more component to configure'],
      whenToChoose: 'Almost always once you run more than one server. The next lesson is about it.',
    },
    {
      id: 'db-standby',
      title: 'Also add a database standby',
      idea: 'Two small servers plus a Multi-AZ standby, so a database failure is a 30-second failover instead of an outage.',
      design: design([[['client', 'client']], [['app', 'appServer', { instances: 2, size: 'small' }]], [['db', 'postgres', { size: 'small', standby: true }]]], [['client', 'app'], ['app', 'db']]),
      expect: 'fail',
      pros: ['No single point of failure left on the request path', 'Automatic failover if the database host dies'],
      cons: ['The standby is a second full database: $564/month, over the $500 budget', 'It sits idle until the day it is needed'],
      whenToChoose: 'As soon as the business can afford it. Losing the only database is much worse than losing a server, because data is involved.',
    },
    {
      id: 'dynamodb',
      title: 'DynamoDB instead of Postgres',
      idea: 'Store notes in DynamoDB on demand, paying per request instead of for an always-on database instance.',
      design: design([[['client', 'client']], [['app', 'appServer', { instances: 2, size: 'small' }]], [['db', 'dynamodb']]], [['client', 'app'], ['app', 'db']]),
      expect: 'pass',
      pros: ['Cheapest option at this size: $313/month', 'No database server to patch, restart or fail over', 'Replicated across three availability zones by default'],
      cons: ['Key-value access only: no joins or ad-hoc SQL queries over notes', 'Per-request pricing grows linearly with traffic, while an instance has a flat price'],
      whenToChoose: 'Small or very spiky workloads with simple access patterns (get a note by id), and teams that do not want to run a database.',
    },
  ],
  facts: [
    {
      text: 'The Twelve-Factor App made it a rule that processes are stateless and share nothing: anything that must persist goes in a backing service such as a database. That rule is what lets you restart or add servers freely.',
      source: 'The Twelve-Factor App, factor VI (Processes)',
    },
    {
      text: 'PostgreSQL starts a separate operating-system process for every client connection, and its default max_connections is 100. This is why connection pools matter as soon as you run many servers.',
      source: 'PostgreSQL documentation',
    },
    {
      text: 'A Kubernetes Deployment rolls out a new version gradually by default: at most 25% of pods may be unavailable at a time, and up to 25% extra pods may be started (maxUnavailable and maxSurge). Readiness probes tell it when a new pod can take traffic.',
      source: 'Kubernetes documentation, Deployments',
    },
  ],
};
