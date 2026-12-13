import { design, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const withApp = (app: NodeTuple[2]) =>
  design([[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', app]], [['db', 'postgres', { size: 'medium' }]]], [['client', 'lb'], ['lb', 'app'], ['app', 'db']]);

export const lessonLoadBalancerSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 6,000 requests/s at dinner time, 90% reads. One medium server handles ~3,000 simple requests/s, so a single large server runs at ~105% at peak and falls over (66.5% availability).',
    'At a safe ~60–70% load, 6,000 req/s needs 3 medium servers. That is N: enough on a good day.',
    'The incident kills one server. With 3, the 2 survivors run above 100% and requests fail (93.6% availability). Plan for N+1: 4 medium servers run at ~53% each, and ~70% after one dies.',
    'A load balancer gives users one address, health-checks every server and stops sending requests to the dead one within seconds. Two LB nodes so the entry point is not a new single point of failure.',
    'Postgres (medium) is the busiest part at ~76% at peak. It holds for this lesson; it is the next bottleneck, and the next lesson takes load off it with a cache.',
    'Cost: ~$1,290/month against $1,600. Internet egress (5.3 TB, $490) costs more than the four servers ($280).',
  ],
  nodeNotes: {
    lb: 'One address for users. Spreads requests over the healthy servers and routes around the crashed one. ~12 load balancer capacity units at average load.',
    app: 'Four medium servers: N+1 for 6,000 req/s. Each runs at ~53% at peak, so the other three can absorb a crashed one\'s share.',
    db: 'A medium Postgres at ~76% at peak: the busiest component and the next thing to fix as traffic grows.',
  },
  alternatives: [
    {
      id: 'three-servers',
      title: 'Exactly enough servers (N, no spare)',
      idea: 'Three medium servers: enough for peak at ~70% load, with nothing spare.',
      design: withApp({ instances: 3 }),
      expect: 'fail',
      pros: ['$70/month cheaper ($1,223)', 'Fine on a normal day'],
      cons: ['When one server dies, the other two run above 100% and 6.4% of requests fail (93.6% availability)'],
      whenToChoose: 'Only when an occasional failure at peak is acceptable, for example an internal tool.',
    },
    {
      id: 'two-large',
      title: 'Two large servers instead of four medium',
      idea: 'The same total CPU and the same price ($1,293), in fewer, bigger boxes.',
      design: withApp({ instances: 2, size: 'large' }),
      expect: 'fail',
      pros: ['Fewer machines to manage', 'Same cost and the same capacity on a normal day'],
      cons: ['Losing one server loses half the capacity, not a quarter: availability drops to 93.5%'],
      whenToChoose: 'Workloads that need big machines (large in-memory data). Otherwise, smaller and more servers fail more gracefully.',
    },
    {
      id: 'eight-small',
      title: 'Eight small servers',
      idea: 'The same CPU and price again, spread over eight small instances.',
      design: withApp({ instances: 8, size: 'small' }),
      expect: 'pass',
      pros: ['Losing one costs only 1/8 of capacity', 'Finer steps when scaling up or down', 'Same price as the reference ($1,293)'],
      cons: ['More instances means more database connections and more machines to deploy', 'Each small instance has less memory for caches'],
      whenToChoose: 'Stateless services with modest memory needs: the more pieces, the smaller each failure.',
    },
    {
      id: 'autoscale',
      title: 'Start with two and let autoscaling add more',
      idea: 'Two medium servers with autoscaling up to eight, so you only pay for extra servers when traffic needs them.',
      design: withApp({ instances: 2, autoscale: true, maxInstances: 8 }),
      expect: 'fail',
      pros: ['Cheap at night when traffic is low', 'Follows long, gradual traffic changes well'],
      cons: ['New instances take ~45 s to boot, so the dinner ramp overloads the first two: 81.9% availability and P99 over 3 s', 'It is cheaper on average ($1,153/month, since the pool shrinks when traffic is low), but cheap does not matter when the peak fails'],
      whenToChoose: 'Combined with a sensible minimum (N+1 for the expected peak), not instead of it.',
    },
  ],
  facts: [
    {
      text: 'By default, an AWS Application Load Balancer checks each target every 30 seconds and marks it unhealthy after 2 failed checks, so a dead server can keep receiving requests for up to a minute unless you tighten those settings.',
      source: 'Elastic Load Balancing documentation, target group health checks',
    },
    {
      text: 'Netflix built Chaos Monkey to terminate production instances at random during working hours, so every service is forced to survive losing a server.',
      source: 'Netflix Tech Blog, The Netflix Simian Army (2011)',
    },
    {
      text: 'Google\'s SRE book describes planning for N+2: one instance can be down for planned maintenance while another fails unexpectedly.',
      source: 'Site Reliability Engineering (Google, 2016)',
    },
  ],
};
