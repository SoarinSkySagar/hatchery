import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { intelTick, type V2Deps } from '../src/agents/desk';
import type { Llm } from '../src/llm/client';
import type { Forecast } from '../src/messages/schema';
import type { VenuePort } from '../src/evm/venues';
import { planDecision } from '../src/research/plan';
import { loadDesk } from '../src/stack/desk';
import { initRoot } from '../src/tree/spawn';
import { spawnDesk } from '../src/tree/spawnV2';
import { makeEnv } from './fakes';

const fc = (by: string, direction: 1 | -1, confidence: number, topic = 'x'): Forecast => ({ kind: 'forecast', asset: 'HBAR', direction, confidence, horizon: 'epoch', topic, sourceHashes: ['a'.repeat(64)], by, epoch: 0, ts: 1 });
const llmSaying = (reply: unknown) => ({ chat: vi.fn(async () => (typeof reply === 'string' ? reply : JSON.stringify(reply))) }) as unknown as Llm & { chat: ReturnType<typeof vi.fn> };

test('agreeing groups: the model call decides, never above the most confident group', async () => {
  const r = await planDecision(llmSaying({ direction: 1, confidence: 0.95, relation: 'agree', reasoning: 'ETF inflows explain the longs' }), 'HBAR', {
    smart: fc('s', 1, 0.6), news: [{ topic: 'etf inflows', direction: 1, confidence: 0.7, rep: 1 }], newsMerged: fc('n', 1, 0.7), outside: null,
  });
  expect(r).toMatchObject({ direction: 1, confidence: 0.7, relation: 'agree', reasoning: 'ETF inflows explain the longs', fallback: false });
});

test('conflicting groups cap confidence at 0.5', async () => {
  const r = await planDecision(llmSaying({ direction: 1, confidence: 0.8, relation: 'agree', reasoning: 'r' }), 'HBAR', {
    smart: fc('s', 1, 0.8), news: [{ topic: 'hack', direction: -1, confidence: 0.7, rep: 1 }], newsMerged: fc('n', -1, 0.7), outside: null,
  });
  expect(r).toMatchObject({ relation: 'conflict', confidence: 0.5 });
});

test('a reply that is not usable falls back to the reputation merge', async () => {
  for (const bad of ['not json', { direction: 0, confidence: 0.5 }, { direction: 1, confidence: 1.5 }]) {
    const r = await planDecision(llmSaying(bad), 'HBAR', { smart: fc('s', 1, 0.6), news: [], newsMerged: null, outside: null });
    expect(r).toMatchObject({ direction: 1, confidence: 0.6, fallback: true, relation: 'one-sided' });
  }
});

test('the planning call sees topics and numbers only', async () => {
  const llm = llmSaying({ direction: -1, confidence: 0.5, relation: 'one-sided', reasoning: 'r' });
  await planDecision(llm, 'HBAR', { smart: null, news: [{ topic: 'etf outflows', direction: -1, confidence: 0.6, rep: 1.2 }], newsMerged: fc('n', -1, 0.6), outside: null });
  const sent = JSON.stringify(llm.chat.mock.calls[0]);
  expect(sent).toContain('etf outflows');
  expect(sent).not.toContain('a'.repeat(64)); // no source hashes, no headlines
});

// ---- intel ----
const D = 'hbar-desk.hatchery.eth';
const I = `intel.${D}`;
const venue = { kind: 'hedera', asset: 'HBAR', allow: async () => 'tx', registerAgent: async () => undefined } as unknown as VenuePort;
let env: ReturnType<typeof makeEnv>;
const tree = () => env.ctx.store.load()!;
const post = (...fs: Forecast[]) => { const t = tree().nodes[I]!.topics.reports!; env.topics.set(t, [...(env.topics.get(t) ?? []), ...fs]); };
const deskReports = () => env.topics.get(tree().nodes[D]!.topics.reports!) ?? [];
const depsWith = (llm: Llm) => ({ ctx: env.ctx, llm, registry: undefined as never, cursors: new Map(), halted: new Map(), venues: { hedera: venue, sepolia: venue } }) as unknown as V2Deps;

beforeEach(async () => {
  env = makeEnv();
  await initRoot(env.ctx, 1000);
  await spawnDesk(loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue);
});

test('intel plans the desk call from smart money and news and journals the reasoning', async () => {
  const llm = llmSaying({ direction: 1, confidence: 0.6, relation: 'agree', reasoning: 'winners long into the upgrade news' });
  post(fc(`smart.${I}`, 1, 0.7, 'smart money'), fc(`news.${I}`, 1, 0.6, 'upgrade'));
  await intelTick(depsWith(llm), I);
  expect(deskReports()).toHaveLength(1);
  expect(deskReports()[0]).toMatchObject({ direction: 1, confidence: 0.6, by: I });
  const log = env.logs.find((l) => l.agent === I && l.kind === 'report')!;
  expect(log.data).toMatchObject({ relation: 'agree', reasoning: 'winners long into the upgrade news', fallback: false, smart: { direction: 1, confidence: 0.7 }, news: { direction: 1, confidence: 0.6 } });
});

test('social forecasts are not part of the decision: only social means no desk call', async () => {
  const llm = llmSaying({ direction: 1, confidence: 0.6, relation: 'one-sided', reasoning: 'r' });
  post(fc(`social.${I}`, 1, 0.9));
  await intelTick(depsWith(llm), I);
  expect(deskReports()).toHaveLength(0);
  expect(llm.chat).not.toHaveBeenCalled();
});

test('at most one planning call per 240 s; forecasts that arrive meanwhile wait for the next one', async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  try {
    const llm = llmSaying({ direction: 1, confidence: 0.6, relation: 'one-sided', reasoning: 'r' });
    const deps = depsWith(llm);
    post(fc(`news.${I}`, 1, 0.6));
    await intelTick(deps, I);
    post(fc(`news.${I}`, -1, 0.6));
    vi.advanceTimersByTime(10_000);
    await intelTick(deps, I);
    expect(llm.chat).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(240_000);
    await intelTick(deps, I); // nothing new on the topic, but the waiting forecast is planned now
    expect(llm.chat).toHaveBeenCalledTimes(2);
    expect(deskReports()).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test('the model cannot reverse a direction every group agrees on', async () => {
  const r = await planDecision(llmSaying({ direction: -1, confidence: 0.6, relation: 'agree', reasoning: 'contrarian' }), 'HBAR', {
    smart: fc('s', 1, 0.6), news: [{ topic: 'up', direction: 1, confidence: 0.6, rep: 1 }], newsMerged: fc('n', 1, 0.6), outside: null,
  });
  expect(r).toMatchObject({ direction: 1, fallback: true });
});

test('forecasts from another epoch or from retired nodes are not part of the plan', async () => {
  const llm = llmSaying({ direction: 1, confidence: 0.6, relation: 'one-sided', reasoning: 'r' });
  const t = tree();
  const { createTaskNode } = await import('../src/tree/taskNodes');
  const gone = createTaskNode(t, t.nodes[`news.${I}`]!, 'gone', 'researcher', { source: 'news' });
  gone.status = 'pruned';
  t.epoch = 3;
  env.ctx.store.save(t);
  post({ ...fc(`news.${I}`, -1, 0.9), epoch: 2 }, { ...fc(gone.name, -1, 0.9), epoch: 3 });
  await intelTick(depsWith(llm), I);
  expect(llm.chat).not.toHaveBeenCalled();
  expect(deskReports()).toHaveLength(0);
});

test('a social post alone does not trigger another planning call', async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  try {
    const llm = llmSaying({ direction: 1, confidence: 0.6, relation: 'one-sided', reasoning: 'r' });
    const deps = depsWith(llm);
    post(fc(`news.${I}`, 1, 0.6));
    await intelTick(deps, I);
    post(fc(`social.${I}`, -1, 0.9));
    vi.advanceTimersByTime(300_000);
    await intelTick(deps, I);
    expect(llm.chat).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
