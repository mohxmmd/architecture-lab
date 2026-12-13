import type { Design, NodeSpec } from '../../engine/types';
import { design } from '../builder';
import type { SolutionGuide } from '../schema';
import { videoStreaming } from '../videoStreaming';

/** The reference with a few settings changed. */
const variant = (patch: (n: Record<string, NodeSpec>) => void): Design => {
  const d = structuredClone(videoStreaming.referenceSolution);
  patch(Object.fromEntries(d.nodes.map((n) => [n.id, n])));
  return d;
};

const metadata: Parameters<typeof design>[0][number] = [['cache', 'redis', { replicas: 1 }], ['db', 'postgres', { readReplicas: 1 }]];

export const videoStreamingSolution: SolutionGuide = {
  walkthrough: [
    '80K viewers at ~2 Mbps fetch a 4-second segment (~500 KB) each: ~19K segment requests/s and ~1K API calls/s at peak.',
    '19K × 500 KB is ~9.5 GB/s (~76 Gbps). An app server NIC moves ~1.25 GB/s, so streaming through app servers needs dozens of boxes for bandwidth alone, before any CPU.',
    'Over a month that is ~9.5 PB. As internet egress from the cloud it costs ~$500K; through a CDN at list volume tiers it is ~$240K, a blended ~$0.025/GB. Bandwidth is the whole budget.',
    'So the bytes take a path with no servers on it: viewers → CDN → object storage. Segments never change once encoded, so edges can cache them for a long time: ~97% hit ratio.',
    'The app tier only serves the small API (titles, manifests): 3 instances, Redis for hot metadata and Postgres for the catalog. It is a control plane, not a data plane.',
    'On release day the new episode is not yet cached at any edge. The misses go to object storage, which serves a million requests/s without noticing. Had the origin been app servers, they would have fallen over.',
    'The total is ~$285K/month against $310K: 84% is CDN egress, 7% CDN requests, 8% storing 1 PB of video.',
  ],
  nodeNotes: {
    cdn: 'Serves ~97% of segments from edges near viewers. Origin shield adds a regional cache layer so a miss in 100 edges becomes one request to the bucket, not 100.',
    lb: 'Fronts the small API tier only. It carries ~1K req/s, so it costs almost nothing.',
    storage: 'The origin for every segment, and the master copy of the 1 PB catalog. Transfer from the bucket to the CDN is free, and it absorbs release-day misses easily.',
    app: 'Serves titles, manifests and playback authorization. 3 instances at ~11% CPU: kept for redundancy, not load.',
    cache: 'Hot metadata (the title page of a new release is read by everyone at once). One replica so a node loss does not move that load to Postgres.',
    db: 'The catalog, entitlements and watch history. One read replica for headroom and failover.',
  },
  alternatives: [
    {
      id: 'through-app',
      title: 'Stream video through the app servers',
      idea: 'Viewers ask the app tier for each segment; app servers read it from the bucket and send it on.',
      design: videoStreaming.naiveSolution,
      expect: 'fail',
      pros: ['Easy access control: the app checks every request', 'One code path for everything'],
      cons: ['10 app servers need ~19 GB/s of NIC and CPU; they run at ~190% and only ~36% of requests succeed', 'Every byte is paid twice: bucket egress plus app egress, and the load balancer bills by GB processed. ~$960K/month', 'Viewers 120 ms away wait for every segment'],
      whenToChoose: 'Never for video. Use signed CDN URLs or cookies for access control instead.',
    },
    {
      id: 'bucket-direct',
      title: 'Players fetch segments straight from the bucket',
      idea: 'No CDN: players download segments directly from object storage, which scales to the request rate on its own.',
      design: design(
        [
          [['client', 'client', {}, 'Viewers (global)']],
          [['storage', 'objectStorage'], ['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 3 }]],
          metadata,
        ],
        [['client', 'storage'], ['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['No CDN to configure or purge', 'The bucket never runs out of capacity'],
      cons: ['9.5 PB of internet egress costs ~$500K/month at tiered list price: ~$536K in total, far over budget', 'Every viewer pays the full distance to one region: p99 ~265 ms instead of ~170 ms'],
      whenToChoose: 'Small audiences or internal tools, where egress is a few TB a month.',
    },
    {
      id: 'app-origin',
      title: 'A CDN with the app servers as its origin',
      idea: 'The CDN fetches misses from the app tier, which reads from the bucket. The app can then check entitlements on every miss.',
      design: design(
        [
          [['client', 'client', {}, 'Viewers (global)']],
          [['cdn', 'cdn', { hitRatio: 0.97, originShield: true }]],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 3 }]],
          [['storage', 'objectStorage'], ...metadata],
        ],
        [['client', 'cdn'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'storage', { timeoutMs: 3000 }], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['Fine on a normal day: the app tier sits at ~16% CPU behind a 97% hit ratio', 'One place to apply business logic to misses'],
      cons: ['On release day the hit ratio collapses and the misses land on 3 app servers: availability falls to ~97.4%', 'Bytes on the miss path are paid as app egress too (~$299K/month in total)', 'Without origin shield it is worse: ~83% availability and over budget'],
      whenToChoose: 'For dynamic, personalized responses. Static bytes should have a static origin.',
    },
    {
      id: 'no-shield',
      title: 'The reference without origin shield',
      idea: 'Same design, but every edge location fetches its misses from the bucket directly.',
      design: variant((n) => {
        n.cdn.config.originShield = false;
      }),
      expect: 'pass',
      pros: ['Saves the shield fee', 'One fewer hop on a miss'],
      cons: ['With hundreds of edges, a new episode is fetched from the origin once per edge instead of once per region', 'Fine here only because object storage absorbs the spike; an origin with real limits (a packager, a transcoder, app servers) would not'],
      whenToChoose: 'When the origin is a bucket and the catalog is small. Turn the shield on when the origin is expensive or limited.',
    },
  ],
  facts: [
    {
      text: 'Netflix runs its own CDN, Open Connect: caching appliances installed inside internet providers\' networks, filled overnight with the content that region is expected to watch. The control plane (browsing, recommendations, playback authorization) runs on AWS.',
      source: 'openconnect.netflix.com',
    },
    { text: "Apple's HLS authoring guidelines recommend 6-second segments. Each segment is encoded at several bitrates, and the player switches between them as bandwidth changes (adaptive bitrate).", source: 'Apple HLS Authoring Specification' },
    { text: 'Data transfer from S3 to CloudFront is free. You pay CloudFront egress to viewers, which is why a bucket is the usual origin for media.', source: 'Amazon CloudFront pricing' },
    { text: 'More than 500 hours of video are uploaded to YouTube every minute (YouTube, 2019). Every upload is transcoded into several resolutions before it can be streamed.' },
  ],
};
