import type { Scenario, SolutionGuide } from '../schema';
import { chatSolution } from './chat';
import { ddosSolution } from './ddos';
import { fileUploadSolution } from './fileUpload';
import { flashSaleSolution } from './flashSale';
import { globalActiveActiveSolution } from './globalActiveActive';
import { iotTelemetrySolution } from './iotTelemetry';
import { leaderboardSolution } from './leaderboard';
import { lessonCacheSolution } from './lessonCache';
import { lessonLoadBalancerSolution } from './lessonLoadBalancer';
import { lessonQueueSolution } from './lessonQueue';
import { lessonRequestPathSolution } from './lessonRequestPath';
import { lessonStaticSiteSolution } from './lessonStaticSite';
import { multiTenantSolution } from './multiTenant';
import { newsFeedSolution } from './newsFeed';
import { notificationsSolution } from './notifications';
import { paymentSolution } from './payment';
import { productSearchSolution } from './productSearch';
import { ragAssistantSolution } from './ragAssistant';
import { rateLimiterSolution } from './rateLimiter';
import { rideSharingSolution } from './rideSharing';
import { ticketingSolution } from './ticketing';
import { urlShortenerSolution } from './urlShortener';
import { videoStreamingSolution } from './videoStreaming';
import { webCrawlerSolution } from './webCrawler';

/** Answer keys for the hand-written scenarios, by scenario id. Generated scenarios carry their own. */
export const SOLUTIONS: Record<string, SolutionGuide> = {
  'url-shortener': urlShortenerSolution,
  'lesson-request-path': lessonRequestPathSolution,
  'lesson-static-site': lessonStaticSiteSolution,
  'lesson-load-balancer': lessonLoadBalancerSolution,
  'lesson-cache': lessonCacheSolution,
  'lesson-queue': lessonQueueSolution,
  'file-upload': fileUploadSolution,
  'rate-limiter': rateLimiterSolution,
  'notifications': notificationsSolution,
  'chat': chatSolution,
  'news-feed': newsFeedSolution,
  'payment': paymentSolution,
  'ride-sharing': rideSharingSolution,
  'video-streaming': videoStreamingSolution,
  'multi-tenant': multiTenantSolution,
  'product-search': productSearchSolution,
  'iot-telemetry': iotTelemetrySolution,
  'global-active-active': globalActiveActiveSolution,
  'ddos': ddosSolution,
  'rag-assistant': ragAssistantSolution,
  'flash-sale': flashSaleSolution,
  ticketing: ticketingSolution,
  leaderboard: leaderboardSolution,
  'web-crawler': webCrawlerSolution,
};

export const getSolution = (s: Scenario): SolutionGuide | undefined => s.solution ?? SOLUTIONS[s.id];
