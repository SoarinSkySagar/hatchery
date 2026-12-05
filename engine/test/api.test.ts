import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import { beforeAll, expect, test } from 'vitest';
import { createApi } from '../src/api/server';
import { formatLog } from '../src/api/snapshot';
import { loadStack } from '../src/stack/load';
import { fileStore } from '../src/tree/store';
import { initRoot, spawnTeam } from '../src/tree/spawn';
import { makeEnv } from './fakes';

let app: ReturnType<typeof createApi>;
let readRecentCalls: string[] = [];

beforeAll(async () => {
  const dir = mkdtempSync(`${tmpdir()}/hatchery-api-`);
  const env = makeEnv();
  env.ctx.store = fileStore(dir); // real file store so the API reads what the engine wrote
  await initRoot(env.ctx, 1000);
  const stack = (team: string, venue: string) => loadStack(`
team: ${team}
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: go, maxTrade: 10 }
limit: 100
venue: ${venue}
score: pnl
genome: { aggression: 0.5 }
`);
  await spawnTeam(stack('alpha', 'hedera'), env.ctx);
  await spawnTeam(stack('beta', 'sepolia'), env.ctx);
  app = createApi({
    dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://api.test', cacheSeconds: 0.001,
    deps: {
      remainingAllowance: async () => 60,
      sepoliaSpentToday: async () => 7,
      readRecent: async (topic) => {
        readRecentCalls.push(topic);
        return [{ seq: 1, ts: '1796329445.426333268', json: { agent: 'x', kind: 'refused', data: { reason: 'above-allowance' }, ts: 1 } }];
      },
    },
  });
});

test('snapshot has real teams with drawn amounts and venue units', async () => {
  const snap = (await app.inject('/api/snapshot')).json();
  expect(snap.rootName).toBe('hatchery.eth');
  const alpha = snap.teams.find((t: { label: string }) => t.label === 'alpha');
  expect(alpha).toMatchObject({ venue: 'hedera', unit: 'HBAR', limit: 100, drawn: 40, status: 'active' });
  const beta = snap.teams.find((t: { label: string }) => t.label === 'beta');
  expect(beta).toMatchObject({ venue: 'sepolia', unit: 'tUSD', drawn: 7 });
});

test('snapshot lists the agents with ENS-style records and no key material', async () => {
  const snap = (await app.inject('/api/snapshot')).json();
  const trader = snap.agents.find((a: { name: string }) => a.name === 'trader.alpha.hatchery.eth');
  expect(trader.records.role).toBe('trader');
  expect(trader.records['hedera.account']).toMatch(/^0\.0\./);
  expect(Object.keys(trader.records).some((k) => k.startsWith('agent-registration['))).toBe(true);
  expect(JSON.stringify(snap)).not.toMatch(/privateKey|keys\.json|302e/i);
});

test('snapshot activity turns log messages into readable lines', async () => {
  const snap = (await app.inject('/api/snapshot')).json();
  expect(snap.activity[0]).toMatchObject({ kind: 'refused', tone: 'bad' });
  expect(snap.activity[0].t).toMatch(/^\d\d:\d\d:\d\d$/);
  // refusals by a Sepolia trader are labelled Sepolia, the rest Hedera
  const chains = new Set(snap.activity.map((l: { chain: string }) => l.chain));
  expect(chains.has('Sepolia') && chains.has('Hedera')).toBe(true);
});

test('/tree is served without keys and with bigint ids as strings', async () => {
  const r = await app.inject('/tree');
  expect(r.statusCode).toBe(200);
  const body = r.body;
  expect(body).not.toMatch(/PrivateKey|keys/);
  expect(typeof r.json().nodes['trader.alpha.hatchery.eth'].erc8004Id).toBe('string');
});

test('agent card is a valid ERC-8004 registration document', async () => {
  const card = (await app.inject('/agents/trader.alpha.hatchery.eth.json')).json();
  expect(card.type).toBe('https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  expect(card.registrations[0].agentRegistry).toMatch(/^eip155:11155111:0x8004/);
  expect(card.hedera.account).toMatch(/^0\.0\./);
  expect((await app.inject('/agents/ghost.hatchery.eth.json')).statusCode).toBe(404);
});

test('agent log route and CORS', async () => {
  const r = await app.inject('/agents/trader.alpha.hatchery.eth/log');
  expect(r.json()[0].entry.kind).toBe('refused');
  expect(r.headers['access-control-allow-origin']).toBe('*');
});

test('the API is read-only', async () => {
  for (const method of ['POST', 'PUT', 'DELETE'] as const) expect((await app.inject({ method, url: '/api/snapshot' })).statusCode).toBe(404);
});

test('log formatting', () => {
  expect(formatLog({ agent: 'a', kind: 'report-rejected', data: { issues: ["Unrecognized key(s) in object: 'note'"] } }).tone).toBe('warn');
  expect(formatLog({ agent: 'a', kind: 'realloc', data: { epoch: 2, allocations: { a: 5, b: 6 } } }).text).toBe('epoch 2: a 5, b 6');
  void PrivateKey;
});

test('snapshot turns the elder findings into dashboard findings', async () => {
  const dir = mkdtempSync(`${tmpdir()}/hatchery-api-f-`);
  const env = makeEnv();
  env.ctx.store = fileStore(dir);
  await initRoot(env.ctx, 1000);
  await spawnTeam(loadStack(`
team: z
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: go, maxTrade: 10 }
limit: 100
venue: hedera
score: pnl
genome: {}
`), env.ctx);
  const rootReports = env.ctx.store.load()!.nodes['hatchery.eth']!.topics.reports!;
  const f = (check: string, severity: string, evidence: object) => ({ kind: 'finding', agent: 'trader.z.hatchery.eth', check, severity, evidence, epoch: 0, ts: 1 });
  const api = createApi({
    dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://api.test', cacheSeconds: 0.001,
    deps: {
      remainingAllowance: async () => 1, sepoliaSpentToday: async () => 0,
      readRecent: async (topic) => topic === rootReports
        ? [{ seq: 2, ts: '1796329500.0', json: f('onchain-reject', 'high', { error: 'AMOUNT_EXCEEDS_ALLOWANCE' }) }, { seq: 1, ts: '1796329400.0', json: f('draw-over-80', 'low', { granted: 100, remaining: 10 }) }, { seq: 3, ts: '1', json: { junk: true } }]
        : [],
    },
  });
  const snap = (await api.inject('/api/snapshot')).json();
  expect(snap.findings).toHaveLength(2);
  expect(snap.findings[0]).toMatchObject({ id: 'f-2', check: 'onchain-reject', severity: 'high', decision: 'open' });
  expect(snap.findings[0].detail).toContain('AMOUNT_EXCEEDS_ALLOWANCE');
  expect(snap.findings[1].detail).toBe('Only 10 of 100 left of its allowance.');
});

test('snapshot carries v2 desks with risk state, positions and the sealed epochs', async () => {
  const { spawnDesk } = await import('../src/tree/spawnV2');
  const { loadDesk } = await import('../src/stack/desk');
  const { readFileSync } = await import('node:fs');
  const { Journal } = await import('../src/proofs/journal');
  const dir = mkdtempSync(`${tmpdir()}/hatchery-api-v2-`);
  const env = makeEnv();
  env.ctx.store = fileStore(dir);
  await initRoot(env.ctx, 1000);
  const venue = { kind: 'hedera', asset: 'HBAR', allow: async () => 'tx', registerAgent: async () => undefined } as never;
  await spawnDesk(loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8')), env.ctx, venue);
  const t = env.ctx.store.load()!; t.risk = { rho: 0.8, cleanEpochs: 0 }; env.ctx.store.save(t);
  new Journal(`${dir}/journal`).append(1, { agent: 'a', kind: 'decision', data: {}, ts: 1 });
  const venues = {
    hedera: { price: async () => ({ price: 0.05, stale: false }), value: async () => ({ usd: 100, parts: {} }), position: async () => ({ isLong: true, margin: 5, size: 10 }) },
    sepolia: {},
  } as never;
  const api = createApi({ dataDir: dir, rootAccountId: '0.0.1', apiUrl: 'http://x', cacheSeconds: 0.001, venues, deps: { readRecent: async () => [] } });
  const snap = (await api.inject('/api/snapshot')).json();
  expect(snap.risk.rho).toBeCloseTo(0.8);
  const d = snap.desks[0];
  expect(d).toMatchObject({ label: 'hbar-desk', asset: 'HBAR', price: 0.05, stale: false });
  const perps = d.traders.find((x: { instrument: string }) => x.instrument === 'perps');
  expect(perps).toMatchObject({ value: 100, V0: 100, floor: 80, position: { isLong: true } });
  expect(perps.exposure).toBeCloseTo(0.8 * 20, 6); // CPPI at V0 = 1 x (V0 - floor), scaled by rho
  expect(snap.epochs[0]).toMatchObject({ epoch: 1, leaves: 1, sealed: false });
  expect(snap.agents.find((a: { name: string }) => a.name === 'perps.hbar-desk.hatchery.eth').records['hatchery.rep']).toBe('1.000');
});

test('a hosted dashboard on any origin may read: its preflight (also the private-network one) is allowed for GET', async () => {
  const api = createApi({ dataDir: mkdtempSync(`${tmpdir()}/api-pf-`), rootAccountId: '0.0.1', apiUrl: 'http://api', cacheSeconds: 0 });
  const r = await api.inject({ method: 'OPTIONS', url: '/api/snapshot', headers: { origin: 'https://hatchery.vercel.app', 'access-control-request-method': 'GET', 'access-control-request-private-network': 'true' } });
  expect(r.statusCode).toBe(204);
  expect(r.headers['access-control-allow-origin']).toBe('https://hatchery.vercel.app');
  expect(r.headers['access-control-allow-private-network']).toBe('true');
  const post = await api.inject({ method: 'OPTIONS', url: '/api/actions/epoch', headers: { origin: 'https://hatchery.vercel.app', 'access-control-request-method': 'POST' } });
  expect(post.headers['access-control-allow-origin']).toBe('null'); // actions stay limited to the dashboard origin
});
