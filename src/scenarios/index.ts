import { chat } from './chat';
import { ddos } from './ddos';
import { fileUpload } from './fileUpload';
import { generateScenario, parseGeneratedId } from './generator';
import { globalApp } from './globalApp';
import { iotTelemetry } from './iotTelemetry';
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
import { urlShortener } from './urlShortener';
import { videoStreaming } from './videoStreaming';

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
];

export function getScenario(id: string): Scenario | undefined {
  const found = SCENARIOS.find((s) => s.id === id);
  if (found) return found;
  const g = parseGeneratedId(id);
  return g ? generateScenario(g.seed, g.difficulty) : undefined;
}

/**
 * The linear study path: the guided lessons first, then every scenario from fundamentals to
 * staff level. A level unlocks once the one before it has passed.
 */
export const STUDY_PATH: string[] = [...LESSONS.map((s) => s.id), ...SCENARIOS.filter((s) => !s.guide).sort((a, b) => a.tier - b.tier).map((s) => s.id)];
