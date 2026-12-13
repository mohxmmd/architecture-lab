import { chat } from './chat';
import { costChallengeScenario } from './costChallenges';
import { ddos } from './ddos';
import { fileUpload } from './fileUpload';
import { flashSale } from './flashSale';
import { generateScenario, parseGeneratedId } from './generator';
import { globalApp } from './globalApp';
import { iotTelemetry } from './iotTelemetry';
import { leaderboard } from './leaderboard';
import { LESSONS } from './lessons';
import { multiTenant } from './multiTenant';
import { newsFeed } from './newsFeed';
import { notifications } from './notifications';
import { payment } from './payment';
import { productSearch } from './productSearch';
import { ragAssistant } from './ragAssistant';
import { rateLimiter } from './rateLimiter';
import { rideSharing } from './rideSharing';
import type { Scenario } from './schema';
import { ticketing } from './ticketing';
import { urlShortener } from './urlShortener';
import { videoStreaming } from './videoStreaming';
import { webCrawler } from './webCrawler';

export const SCENARIOS: Scenario[] = [
  ...LESSONS,
  urlShortener,
  fileUpload,
  rateLimiter,
  notifications,
  chat,
  newsFeed,
  payment,
  rideSharing,
  videoStreaming,
  multiTenant,
  productSearch,
  iotTelemetry,
  globalApp,
  ddos,
  ragAssistant,
  flashSale,
  ticketing,
  leaderboard,
  webCrawler,
];

export function getScenario(id: string): Scenario | undefined {
  const found = SCENARIOS.find((s) => s.id === id);
  if (found) return found;
  if (id.startsWith('cost-')) return costChallengeScenario(id);
  const g = parseGeneratedId(id);
  return g ? generateScenario(g.seed, g.difficulty, g.family) : undefined;
}

/**
 * The linear study path: the guided lessons first, then every scenario from fundamentals to
 * staff level. A level unlocks once the one before it has passed.
 */
export const STUDY_PATH: string[] = [...LESSONS.map((s) => s.id), ...SCENARIOS.filter((s) => !s.guide).sort((a, b) => a.tier - b.tier).map((s) => s.id)];
