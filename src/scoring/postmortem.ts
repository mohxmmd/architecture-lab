import type { EvaluationResult } from '../engine/evaluate';
import type { Scenario } from '../scenarios/schema';

export interface Postmortem {
  incident: string;
  impact: string[];
  timeline: string[];
  rootCause: string;
  contributing: string[];
  detection: string;
  mitigation: string[];
  permanentFix: string[];
  lessons: string[];
}

export interface IncidentPlay {
  /** Simulated time when the player's alert fired (live run), if any. */
  alertAt?: number;
  /** Diagnosis attempts in order (option ids). */
  attempts: string[];
  /** Wall-clock seconds from alert to correct diagnosis. */
  diagnoseSeconds?: number;
  /** Human-readable design changes made after the incident (from the version diff). */
  changes: string[];
}

export function buildPostmortem(s: Scenario, ev: EvaluationResult, play: IncidentPlay, alerting: boolean): Postmortem {
  const inc = s.incident;
  const incPoints = ev.timeline.filter((p) => p.t >= inc.atSec && p.t <= inc.atSec + inc.durationSec + 15);
  const failedShare = incPoints.length ? incPoints.reduce((a, p) => a + p.errorRate, 0) / incPoints.length : 0;
  const peakErr = incPoints.reduce((a, p) => Math.max(a, p.errorRate), 0);
  const requests = incPoints.reduce((a, p) => a + p.rps * p.errorRate, 0);
  const correct = inc.diagnosis.find((d) => d.correct);
  const firstTry = play.attempts[0] === correct?.id;
  return {
    incident: inc.title,
    impact: [
      `${(failedShare * 100).toFixed(1)}% of requests failed on average during the incident window (peak ${(peakErr * 100).toFixed(1)}%).`,
      `≈ ${Math.round(requests).toLocaleString('en-US')} failed requests over ~${inc.durationSec}s.`,
      `P99 during the incident: ${Math.round(ev.p99Incident)}ms (vs ${Math.round(ev.p99Peak)}ms normally).`,
    ],
    timeline: [
      ...inc.changes.map((c) => `T+${c.atSec}s: ${c.text}`),
      `T+${inc.atSec}s: incident begins`,
      play.alertAt !== undefined ? `T+${Math.round(play.alertAt)}s: alert fired` : alerting ? 'Alert fires as soon as SLOs are breached' : 'No alerting: detected through customer reports',
      play.attempts.length ? `Diagnosis: ${firstTry ? 'correct on the first attempt' : `${play.attempts.length} attempts`}${play.diagnoseSeconds ? ` in ${Math.round(play.diagnoseSeconds)}s` : ''}` : 'Not diagnosed',
    ],
    rootCause: inc.rootCause,
    contributing: [
      ...(ev.incidentBottleneck ? [`${ev.incidentBottleneck.explanation}`] : []),
      ...ev.checks.filter((c) => !c.pass).map((c) => `${c.label} missed: ${c.actual} (target ${c.target})`),
    ],
    detection: alerting ? 'Alerting on SLO symptoms (error rate / latency) detected the incident quickly.' : 'No alerting was deployed: detection depended on someone noticing.',
    mitigation: play.changes.length ? play.changes : ['No design changes recorded yet.'],
    permanentFix: s.teaching.fixes.map((f) => `${f.fix} (tradeoff: ${f.tradeoff})`),
    lessons: [s.teaching.why, s.teaching.seniorView],
  };
}
