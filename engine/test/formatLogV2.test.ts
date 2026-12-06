import { expect, test } from 'vitest';
import { formatLog } from '../src/api/snapshot';

test('v2 activity reads as plans, briefs and forecasts, never "undefined"', () => {
  const plan = formatLog({ agent: 'intel.hbar-desk.u.hatchery.eth', kind: 'report', data: { direction: 1, confidence: 0.62, relation: 'agree', reasoning: 'winners long into the news' } });
  expect(plan.text).toBe('plan: up 0.62 (agree). winners long into the news');
  const brief = formatLog({ agent: 'hbar-desk.u.hatchery.eth', kind: 'brief', data: { direction: -1, confidence: 0.5 } });
  expect(brief.text).toBe('brief to traders: down 0.50');
  const forecast = formatLog({ agent: 'news.intel.hbar-desk.u.hatchery.eth', kind: 'report', data: { topic: 'etf flows', direction: 1, confidence: 0.7, sources: 4 } });
  expect(forecast.text).toBe('forecast up 0.70 on "etf flows" (4 sources)');
  for (const t of [plan.text, brief.text, forecast.text]) expect(t).not.toContain('undefined');
});
