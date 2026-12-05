import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { createApi } from '../src/api/server';
import { loadStack } from '../src/stack/load';
import { initRoot, spawnTeam } from '../src/tree/spawn';
import { fileStore } from '../src/tree/store';
import { makeEnv } from './fakes';

const OK = { origin: 'http://localhost:5173', 'x-hatchery-action': '1' };
let env: ReturnType<typeof makeEnv>;
let api: ReturnType<typeof createApi>;
let dir: string;

const stack = (team: string, limit = 100) => loadStack(`
team: ${team}
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: go, maxTrade: 10 }
limit: ${limit}
venue: hedera
score: pnl
genome: {}
`);

async function waitJob(id: string) {
  for (let i = 0; i < 200; i++) {
    const j = (await api.inject(`/api/jobs/${id}`)).json();
    if (j.state === 'done' || j.state === 'failed') return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('job did not finish');
}
const post = (url: string, headers: Record<string, string> = OK, payload?: object) => api.inject({ method: 'POST', url, headers, payload });
const tree = () => env.ctx.store.load()!;

beforeEach(async () => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-act-`);
  env = makeEnv();
  env.ctx.store = fileStore(dir);
  await initRoot(env.ctx, 1000);
  await spawnTeam(stack('a'), env.ctx);
  await spawnTeam(stack('b'), env.ctx);
  api = createApi({
    dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://api.test', cacheSeconds: 0.001,
    actions: { ctx: env.ctx, token: 'secret' },
    deps: { remainingAllowance: async () => 100, sepoliaSpentToday: async () => 0, readRecent: async () => [] },
  });
});

test('actions are refused from other websites, without the action header, and with no origin and no token', async () => {
  expect((await post('/api/actions/epoch', { origin: 'https://evil.example', 'x-hatchery-action': '1' })).statusCode).toBe(403);
  expect((await post('/api/actions/epoch', { origin: 'http://localhost:5173' })).statusCode).toBe(403);
  expect((await post('/api/actions/epoch', {})).statusCode).toBe(403);
  expect(env.calls.filter((c) => c.startsWith('setHbarAllowance'))).toHaveLength(2); // only the two spawns
});

test('a foreign origin gets no CORS permission to read the reply', async () => {
  const r = await post('/api/actions/epoch', { origin: 'https://evil.example', 'x-hatchery-action': '1' });
  expect(r.headers['access-control-allow-origin']).toBe('null');
  const ok = await post('/api/actions/epoch');
  expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
});

test('the admin token works for non-browser clients', async () => {
  const r = await post('/api/actions/epoch', { 'x-hatchery-token': 'secret' });
  expect(r.statusCode).toBe(202);
  await waitJob(r.json().id);
  expect((await post('/api/actions/epoch', { 'x-hatchery-token': 'wrong' })).statusCode).toBe(403);
});

test('a read-only API has no action routes', async () => {
  const ro = createApi({ dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://x', deps: { readRecent: async () => [] } });
  expect((await ro.inject({ method: 'POST', url: '/api/actions/epoch', headers: OK })).statusCode).toBe(404);
});

test('prune runs as a job and removes the team', async () => {
  const r = await post('/api/actions/teams/a/prune');
  expect(r.statusCode).toBe(202);
  const job = await waitJob(r.json().id);
  expect(job.state).toBe('done');
  expect(tree().nodes['a.hatchery.eth']!.status).toBe('pruned');
});

test('pause runs as a job and zeroes the team budget', async () => {
  const job = await waitJob((await post('/api/actions/teams/b/pause')).json().id);
  expect(job.state).toBe('done');
  expect(tree().nodes['b.hatchery.eth']!.status).toBe('paused');
  expect(tree().nodes['trader.b.hatchery.eth']!.limit).toBe(0);
});

test('edit limit changes the limit, and refuses one that does not fit the budget', async () => {
  const ok = await waitJob((await post('/api/actions/teams/a/limit', OK, { limit: 250 })).json().id);
  expect(ok.state).toBe('done');
  expect(tree().nodes['trader.a.hatchery.eth']!.limit).toBe(250);
  expect(env.records['a.hatchery.eth']!.text!.limit).toBe('250');
  const bad = await waitJob((await post('/api/actions/teams/a/limit', OK, { limit: 5000 })).json().id);
  expect(bad.state).toBe('failed');
  expect(bad.error).toMatch(/budget/);
  expect(tree().nodes['trader.a.hatchery.eth']!.limit).toBe(250);
});

test('bad requests are rejected before any job exists', async () => {
  expect((await post('/api/actions/teams/ghost/prune')).statusCode).toBe(400);
  expect((await post('/api/actions/teams/a/limit', OK, { limit: 'lots' })).statusCode).toBe(400);
  expect((await post('/api/actions/teams/a/limit', OK, { limit: 1.5 })).statusCode).toBe(400);
  expect((await api.inject('/api/jobs')).json().jobs).toEqual([]);
});

test('epoch runs the elder then the root, holding fitness when no scorer is registered', async () => {
  const job = await waitJob((await post('/api/actions/epoch')).json().id);
  expect(job.state).toBe('done');
  expect(job.result.v1.epoch).toBe(1);
  expect(job.result.v2).toBeNull(); // no desks, no venues
  expect(Object.values(job.result.v1.allocations as Record<string, number>).reduce((x, y) => x + y, 0)).toBe(1000);
});

test('jobs run one at a time, in order', async () => {
  const j1 = (await post('/api/actions/teams/a/limit', OK, { limit: 120 })).json();
  const j2 = (await post('/api/actions/teams/b/limit', OK, { limit: 130 })).json();
  const d2 = await waitJob(j2.id);
  const d1 = (await api.inject(`/api/jobs/${j1.id}`)).json();
  expect(d1.state).toBe('done');
  expect(d1.finishedAt).toBeLessThanOrEqual(d2.startedAt);
});

test('dismissing a finding is remembered across restarts', async () => {
  expect((await post('/api/actions/findings/f-7/dismiss')).json()).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(`${dir}/dismissed.json`, 'utf8'))).toEqual(['f-7']);
  expect((await post('/api/actions/findings/nope/dismiss')).statusCode).toBe(400);
});
