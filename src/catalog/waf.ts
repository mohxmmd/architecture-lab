import type { ComponentDefinition, Flow, Forward, Role } from '../engine/types';
import { bool, MONTH_SEC, pickEntry, split, standard } from './common';

const ENTRY: Role[] = ['gateway', 'lb', 'compute'];

export const waf: ComponentDefinition = {
  kind: 'waf',
  role: 'waf',
  label: 'WAF',
  category: 'Edge',
  icon: 'Shield',
  color: '#dc2626',
  description: 'Web application firewall at the edge. Blocks known attack patterns, bad bots and per-IP floods before they reach your services. Stricter rules also block some real users.',
  defaults: { managedRules: true, botControl: false, rateBasedRule: false },
  configSchema: [
    { key: 'managedRules', label: 'Managed rule sets (SQLi, XSS, known bad IPs)', type: 'boolean' },
    { key: 'botControl', label: 'Bot control', type: 'boolean', help: 'Challenges automated clients. Catches more bots, and more false positives.' },
    { key: 'rateBasedRule', label: 'Rate-based rule (per IP)', type: 'boolean', help: 'Blocks IPs above a request rate. Offices and mobile carriers behind one NAT IP can trip it.' },
  ],
  connectsTo: ['cdn', 'gateway', 'lb', 'compute'],
  instances: () => 1,
  process(inflow: Flow, ctx) {
    const cfg = ctx.node.config;
    const managed = bool(cfg, 'managedRules');
    const bots = bool(cfg, 'botControl');
    const rate = bool(cfg, 'rateBasedRule');
    const catchRate = 1 - (1 - (managed ? 0.5 : 0)) * (1 - (bots ? 0.8 : 0)) * (1 - (rate ? 0.6 : 0));
    const falsePositive = (managed ? 0.0005 : 0) + (bots ? 0.003 : 0) + (rate ? 0.001 : 0);
    const blocked: Flow = {};
    const allowed: Flow = {};
    const rejectedLegit: Flow = {};
    for (const id in inflow) {
      const t = ctx.types[id];
      const r = inflow[id];
      if (t?.malicious) {
        blocked[id] = r * catchRate;
        allowed[id] = r - blocked[id];
      } else {
        // A real user getting a 403 is an error, not a policy decision.
        rejectedLegit[id] = r * falsePositive;
        allowed[id] = r - rejectedLegit[id];
      }
    }
    const rps = Object.values(inflow).reduce((a, b) => a + b, 0);
    const st = standard(allowed, [{ name: 'WAF', used: rps, capacity: 50_000_000 }], ctx, { baseLatencyMs: 1, parallelism: 64, maxQueueSec: 0.1 });
    const forwards: Forward[] = [];
    const dropped: Flow = { ...st.dropped };
    for (const id in rejectedLegit) if (rejectedLegit[id] > 0) dropped[id] = (dropped[id] ?? 0) + rejectedLegit[id];
    for (const id in st.served) {
      const t = ctx.types[id];
      const targets = t ? pickEntry(ctx.out, t, ENTRY) : [];
      if (targets.length) forwards.push(...split(targets, id, st.served[id]));
      else dropped[id] = (dropped[id] ?? 0) + st.served[id];
    }
    const blockedRps = Object.values(blocked).reduce((a, b) => a + b, 0);
    return {
      served: st.served,
      dropped,
      blocked,
      backlog: st.backlog,
      forwards,
      latencyMs: st.latencyMs,
      resources: [],
      instances: 1,
      extra: { blockedPct: rps > 0 ? blockedRps / rps : 0, falsePositivePct: falsePositive },
      events: [...(blockedRps > 1 ? ['WAF_BLOCKING'] : []), ...(falsePositive >= 0.003 && rps > 0 ? ['WAF_FALSE_POSITIVE'] : [])],
    };
  },
  cost(cfg, u) {
    const rps = Object.values(u.avgFlow).reduce((a, b) => a + b, 0);
    const millions = (rps * MONTH_SEC) / 1e6;
    const lines = [{ label: 'Web ACL + rules', usd: 5 + (bool(cfg, 'managedRules') ? 3 : 0) + (bool(cfg, 'rateBasedRule') ? 1 : 0) }, { label: 'Inspected requests', usd: millions * 0.6 }];
    if (bool(cfg, 'botControl')) lines.push({ label: 'Bot control', usd: 10 + millions * 1 });
    return lines;
  },
  pricing:
    'AWS WAF: $5 per web ACL, $1 per rule per month and $0.60 per million requests inspected. Bot Control (common level) adds $10/month plus $1 per million requests.',
  tradeoffs: {
    pros: ['Stops attacks before they cost compute', 'Managed rule sets maintained by the provider', 'Per-IP rate limits at the edge'],
    cons: ['False positives block real users', 'Per-request pricing at high RPS', 'Sophisticated bots rotate IPs and mimic browsers', 'Not a substitute for auth, quotas and app-level limits'],
  },
  failureModes: [],
  redundant: () => true,
  summary: (cfg) => [bool(cfg, 'managedRules') && 'managed', bool(cfg, 'botControl') && 'bots', bool(cfg, 'rateBasedRule') && 'rate'].filter(Boolean).join(' · ') || 'no rules',
};
