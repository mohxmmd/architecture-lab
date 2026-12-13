import { design } from '../builder';
import type { SolutionGuide } from '../schema';

export const lessonStaticSiteSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 3,000 file requests/s × ~35 KB ≈ 105 MB/s. The average is ~150 requests/s, which adds up to ~14 TB of downloads a month.',
    'Visitors are ~120 ms from any one data center. A P99 target of 150 ms leaves almost nothing for the server, so no single origin can meet it, however fast: the bucket alone gives a P99 of 259 ms.',
    'The files never change between deploys, so they do not need code. Object storage keeps the originals durably for a few cents a month (2 GB costs well under $1).',
    'A CDN keeps copies at edge locations a few milliseconds from visitors. With a 95% hit ratio, only 1 request in 20 travels to the bucket, and P99 drops to ~54 ms.',
    'The 1.5× viral burst is absorbed by the edge. Both CDNs and object storage scale far beyond this traffic, so there is nothing to size.',
    'Cost: ~$1,600/month against $2,000. Almost all of it is CDN bandwidth (13.5 TB at CloudFront list tiers, ~$1,155) and request fees (~394M HTTPS requests at $1 per million, ~$394).',
  ],
  nodeNotes: {
    cdn: 'Edge caches near every visitor. A 95% hit ratio means most requests never leave the visitor\'s region, which is the only way to get under 150 ms at P99.',
    storage: 'The origin: holds the original files and serves the 5% of requests the edges miss. Transfer from S3 to CloudFront is free, so the origin costs almost nothing.',
  },
  alternatives: [
    {
      id: 'bucket-only',
      title: 'Serve straight from the bucket',
      idea: 'Point visitors at the object storage bucket and skip the CDN.',
      design: design([[['client', 'client']], [['storage', 'objectStorage']]], [['client', 'storage']]),
      expect: 'fail',
      pros: ['Simplest possible setup', 'Slightly cheaper: $1,402/month, because there are no CDN request fees'],
      cons: ['Every request pays the full ~120 ms distance: P99 is 259 ms against a 150 ms target', 'Every byte is billed as bucket egress ($0.09/GB for the first 10 TB)'],
      whenToChoose: 'Downloads where latency does not matter (backups, large datasets) or users who all sit near one region.',
    },
    {
      id: 'origin-shield',
      title: 'Add an origin shield',
      idea: 'The reference plus a mid-tier cache that collapses misses from all edge locations before they reach the bucket.',
      design: design([[['client', 'client']], [['cdn', 'cdn', { hitRatio: 0.95, originShield: true }]], [['storage', 'objectStorage']]], [['client', 'cdn'], ['cdn', 'storage']]),
      expect: 'pass',
      pros: ['Lower P99 (~45 ms): more misses are answered by the shield', 'About 75% fewer requests reach the origin, which matters after a cache purge'],
      cons: ['$1,791/month: the shield fee buys little when the origin is a bucket that scales anyway'],
      whenToChoose: 'When the origin is expensive or fragile (app servers, a database-backed renderer) and must be protected from cold caches.',
    },
    {
      id: 'app-servers',
      title: 'Serve the files from web servers',
      idea: 'A load balancer and three medium servers (nginx, say) that read the files from local disk.',
      design: design([[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 3 }]]], [['client', 'lb'], ['lb', 'app']]),
      expect: 'fail',
      pros: ['Full control over headers, redirects and rewrites', 'Familiar setup'],
      cons: ['Still one location: P99 is 231 ms, far over the target', 'Costs $1,618/month for servers and egress, and someone has to patch them'],
      whenToChoose: 'Pages that need code on every request. For files that never change, a server adds cost and nothing else.',
    },
    {
      id: 'cdn-to-servers',
      title: 'CDN in front of small web servers',
      idea: 'Keep the CDN, but use two small web servers as the origin instead of a bucket.',
      design: design([[['client', 'client']], [['cdn', 'cdn', { hitRatio: 0.95 }]], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2, size: 'small' }]]], [['client', 'cdn'], ['cdn', 'lb'], ['lb', 'app']]),
      expect: 'pass',
      pros: ['Meets the target with a lower P99 (~21 ms): a warm web server answers misses faster than a bucket\'s first byte', 'The same setup can later serve dynamic pages'],
      cons: ['$1,780/month, more than the bucket origin', 'Servers to run, patch and keep up, while a bucket needs none'],
      whenToChoose: 'Sites that mix static files with some server-rendered pages.',
    },
  ],
  facts: [
    {
      text: 'Light in optical fiber travels at about 200,000 km/s, two thirds of its speed in a vacuum. Every 1,000 km between a user and a server adds about 10 ms of round trip before any server does any work.',
    },
    {
      text: 'Data transfer from S3 to CloudFront is free. You pay for bytes once, when the CDN delivers them to users.',
      source: 'Amazon CloudFront pricing',
    },
    {
      text: 'S3 Standard is designed for 99.999999999% (eleven nines) durability: it stores every object redundantly across several availability zones.',
      source: 'Amazon S3 documentation',
    },
    {
      text: 'Build tools put a content hash in file names (app.3f9a1c.js) so files can be cached "forever" with Cache-Control: immutable. A new deploy gets new names, so nothing has to be purged from the CDN.',
      source: 'RFC 8246, HTTP Immutable Responses',
    },
  ],
};
