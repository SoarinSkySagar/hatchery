import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import Fastify from 'fastify';
import type { Hex } from 'viem';
import { beforeEach, expect, test } from 'vitest';
import { registerPlatform } from '../src/api/platform';
import type { VenuePort } from '../src/evm/venues';
import { Auth, makeToken } from '../src/platform/auth';
import { DESK_TEMPLATES, desksService, recoverDeskJobs, sepoliaKeyName, type DesksDeps } from '../src/platform/desks';
import type { Network, NetworkBalances } from '../src/platform/funds';
import { getUser, reserve, updateUser, userDir, type Owner, type User } from '../src/platform/registry';
import { USER_TRADER_HBAR } from '../src/platform/signup';
import { loadDesk } from '../src/stack/desk';
import { initUserRoot } from '../src/tree/spawn';
import { ensurePermanent } from '../src/tree/spawnV2';
import { fileStore } from '../src/tree/store';
import type { EngineCtx } from '../src/tree/ports';
import { makeEnv } from './fakes';

const spec = (t: string) => loadDesk(readFileSync(new URL(`../../templates/${t}.yaml`, import.meta.url), 'utf8'));
const SECRET = 'x'.repeat(16);
const alice: Owner = { kind: 'evm', address: '0x00000000000000000000000000000000000a11ce' };
const bob: Owner = { kind: 'hedera', address: '0x0000000000000000000000000000000000000b0b', accountId: '0.0.7007' };
const tokenFor = (o: Owner) => makeToken({ a: o.address, k: o.kind, ...(o.accountId ? { h: o.accountId } : {}), exp: 4_000_000_000 }, SECRET);
const HEDERA_TUSD = '0x13d31D271FC7405e95e0654caF49Fd7e283a07D2' as Hex;
const SEPOLIA_TUSD = '0x60620890C211EA4dE6c926b2b812746ee9449F0E' as Hex;

let dir: string;
let ctxs: Map<string, ReturnType<typeof makeEnv>>;
let venueCalls: string[];
let spawnOpts: unknown[];
let started: string[];
let fail: { spawn?: boolean; engine?: boolean };
let lines: string[];
let gate: Promise<void> | null;

const venue = (network: Network, user: User): VenuePort =>
  ({
    kind: network, asset: network === 'hedera' ? 'HBAR' : 'ETH',
    allow: async (a: string, usd: number) => { venueCalls.push(`${network}:allow:${a}:${usd}`); return 'tx'; },
    registerAgent: async (a: string) => { venueCalls.push(`${network}:register:${a}:root=${network === 'sepolia' ? user.sepoliaRoot : user.rootAccountId}`); },
    price: async () => ({ price: 1, stale: false }),
  }) as unknown as VenuePort;

/** The user's engine: one context per user tree, as the platform keeps it. */
const engineCtx = async (u: User): Promise<EngineCtx> => {
  let e = ctxs.get(u.username);
  if (!e) {
    e = makeEnv();
    e.ctx.store = fileStore(userDir(dir, u.username));
    e.ctx.rootName = u.rootName;
    e.ctx.rootAccountId = u.rootAccountId!;
    e.ctx.rootKey = PrivateKey.generateECDSA();
    await initUserRoot(e.ctx, 0);
    await ensurePermanent(e.ctx);
    ctxs.set(u.username, e);
  }
  return e.ctx;
};

const deps = (): DesksDeps => ({
  dir,
  specs: { 'hbar-desk': spec('hbar-desk'), 'eth-desk': spec('eth-desk') },
  tokens: { hedera: HEDERA_TUSD, sepolia: SEPOLIA_TUSD },
  withCtx: async (u, fn) => {
    if (fail.engine) throw new Error('engine down at https://rpc.example/KEY');
    return fn(await engineCtx(u));
  },
  venueFor: (u, n) => venue(n, u),
  balances: async (u, n): Promise<NetworkBalances | null> => (n === 'hedera' ? { tusdFree: 12, tusdAllocated: 3, gas: 4.5 } : u.sepoliaRoot ? { tusdFree: 7, tusdAllocated: 0, gas: 0.01 } : null),
  onStarted: (u, t) => { started.push(`${u.username}:${t}`); },
  spawnDesk: async (s, ctx, v, o) => {
    if (gate) await gate;
    if (fail.spawn) throw new Error('HTTP request failed. URL: https://rpc.example/KEY');
    spawnOpts.push({ desk: s.desk, ...o });
    const { spawnDesk } = await import('../src/tree/spawnV2');
    return spawnDesk(s, ctx, v, o);
  },
  log: (l) => void lines.push(l),
});

const ready = (owner: Owner, username: string): User => {
  reserve(dir, owner, username, 'hatchery.eth');
  return updateUser(dir, username, { status: 'ready', rootAccountId: '0.0.4242' });
};
const tree = (u: string) => fileStore(userDir(dir, u)).load()!;

beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-desks-`);
  ctxs = new Map(); venueCalls = []; spawnOpts = []; started = []; fail = {}; lines = []; gate = null;
});

const start = async (svc: ReturnType<typeof desksService>, u: User, t: unknown) => {
  const r = await svc.start(u, t);
  if ('job' in r && r.job) await r.job;
  return r;
};

// ---- the service ----

test('two desks are offered, neither started: what they trade, where, and what money they need', async () => {
  const u = ready(alice, 'alice');
  await engineCtx(u);
  const list = await desksService(deps()).list(u);
  expect(DESK_TEMPLATES).toEqual(['hbar-desk', 'eth-desk']);
  expect(list).toEqual([
    {
      template: 'hbar-desk', title: 'HBAR desk', venue: 'hedera', network: 'Hedera Testnet', chainId: 296,
      trades: 'HatchAMM spot, HatchPerp perps and HatchBoard orders', status: 'not started',
      funding: {
        address: '0x0000000000000000000000000000000000001092', // the root's long-zero address (0.0.4242)
        tokens: [{ symbol: 'tUSD', address: HEDERA_TUSD, purpose: 'trading capital' }, { symbol: 'HBAR', purpose: 'fees/gas' }],
        balances: { tusdFree: 12, tusdAllocated: 3, gas: 4.5 },
      },
    },
    {
      template: 'eth-desk', title: 'ETH desk', venue: 'sepolia', network: 'Ethereum Sepolia', chainId: 11155111,
      trades: 'Uniswap v4 pool (tETH/tUSD) through the FleetGuard hook', status: 'not started',
      funding: {
        address: null, // made at the first ETH desk start
        tokens: [{ symbol: 'tUSD', address: SEPOLIA_TUSD, purpose: 'trading capital' }, { symbol: 'ETH', purpose: 'fees/gas' }],
        balances: null,
      },
    },
  ]);
});

test('starting the HBAR desk spawns it under the user\'s root in the background, empty, and the engine picks it up', async () => {
  const u = ready(alice, 'alice');
  const svc = desksService(deps());
  const r = await svc.start(u, 'hbar-desk');
  expect(r).toMatchObject({ code: 202, body: { template: 'hbar-desk', status: 'starting' } });
  expect((await svc.list(u))[0]!.status).toBe('starting');
  if ('job' in r) await r.job;
  expect(spawnOpts).toEqual([{ desk: 'hbar-desk', capital: 0, traderHbar: USER_TRADER_HBAR }]);
  const t = tree('alice');
  expect(t.nodes['hbar-desk.alice.hatchery.eth']!.status).toBe('active');
  expect(venueCalls.filter((c) => c.startsWith('hedera:register:')).length).toBe(3);
  expect(venueCalls.filter((c) => c.includes(':allow:'))).toEqual([]); // the epoch funds it from the deposits
  expect(started).toEqual(['alice:hbar-desk']);
  expect(getUser(dir, 'alice')).toMatchObject({ desks: ['hbar-desk'] });
  expect(getUser(dir, 'alice')!.deskJobs?.['hbar-desk']).toBeUndefined();
  expect((await svc.list(getUser(dir, 'alice')!))[0]!.status).toBe('active');
  expect(ctxs.get('alice')!.logs.filter((l) => l.kind === 'intervention').map((l) => l.data)).toEqual([{ action: 'desk-start', desk: 'hbar-desk' }]);
});

test('the first ETH desk start makes the user\'s Sepolia root wallet (key in the user\'s key store), then spawns on it', async () => {
  const u = ready(bob, 'bob');
  const svc = desksService(deps());
  await start(svc, u, 'eth-desk');
  const after = getUser(dir, 'bob')!;
  expect(after.sepoliaRoot).toMatch(/^0x[0-9a-f]{40}$/);
  const key = fileStore(userDir(dir, 'bob')).keys.get(sepoliaKeyName('bob.hatchery.eth'));
  expect(`0x${key.publicKey.toEvmAddress()}`).toBe(after.sepoliaRoot);
  // the venue the desk was spawned on is the user's Sepolia root (FleetGuard caps written for each trader)
  expect(venueCalls.filter((c) => c.startsWith('sepolia:register:')).every((c) => c.endsWith(`root=${after.sepoliaRoot}`))).toBe(true);
  expect(venueCalls.filter((c) => c.startsWith('sepolia:register:')).length).toBe(2);
  const eth = (await svc.list(after))[1]!;
  expect(eth).toMatchObject({ status: 'active', funding: { address: after.sepoliaRoot, balances: { tusdFree: 7, tusdAllocated: 0, gas: 0.01 } } });
  expect(tree('bob').nodes['spot.eth-desk.bob.hatchery.eth']).toMatchObject({ venue: 'sepolia', status: 'active' });
});

test('one desk per template per user; a bad template is 400; a tree not ready is 409', async () => {
  const u = ready(alice, 'alice');
  const svc = desksService(deps());
  expect((await svc.start(u, 'btc-desk')).code).toBe(400);
  await start(svc, u, 'hbar-desk');
  expect(await svc.start(getUser(dir, 'alice')!, 'hbar-desk')).toMatchObject({ code: 409, body: { error: expect.stringMatching(/already started/) } });
  reserve(dir, bob, 'bob', 'hatchery.eth');
  expect((await svc.start(getUser(dir, 'bob')!, 'hbar-desk')).code).toBe(409);
});

test('one desk job at a time for the whole platform: a second start while one runs is 429, not queued', async () => {
  const a = ready(alice, 'alice');
  const b = ready(bob, 'bob');
  let open!: () => void;
  gate = new Promise((r) => { open = r; });
  const svc = desksService(deps());
  const first = await svc.start(a, 'hbar-desk');
  expect(first.code).toBe(202);
  expect(svc.busy).toBe(true);
  expect(await svc.start(b, 'hbar-desk')).toMatchObject({ code: 429, body: { error: expect.stringMatching(/another desk/) } });
  expect(await svc.start(a, 'eth-desk')).toMatchObject({ code: 429 });
  open();
  await svc.idle();
  expect(svc.busy).toBe(false);
  expect((await start(svc, b, 'hbar-desk')).code).toBe(202);
});

test('a failed start is stored as the failed step only (never the chain error) and can be retried', async () => {
  const u = ready(alice, 'alice');
  fail.spawn = true;
  const svc = desksService(deps());
  await start(svc, u, 'hbar-desk');
  const f = getUser(dir, 'alice')!;
  expect(f.deskJobs?.['hbar-desk']).toEqual({ status: 'failed', error: 'spawning the desk failed' });
  expect(JSON.stringify(f)).not.toMatch(/rpc\.example|KEY/);
  expect(lines.join('\n')).toContain('https://rpc.example/KEY'); // the operator's console has it
  expect((await svc.list(f))[0]).toMatchObject({ status: 'failed', error: 'spawning the desk failed' });
  fail = {};
  await start(svc, f, 'hbar-desk');
  expect((await svc.list(getUser(dir, 'alice')!))[0]!.status).toBe('active');
});

test('an engine that cannot be reached fails the start at its step', async () => {
  const u = ready(alice, 'alice');
  fail.engine = true;
  await start(desksService(deps()), u, 'eth-desk');
  expect(getUser(dir, 'alice')!.deskJobs?.['eth-desk']).toEqual({ status: 'failed', error: 'creating the Sepolia root wallet failed' });
});

test('pause marks the desk and its agents paused; resume makes them active again; both are journaled', async () => {
  const u = ready(alice, 'alice');
  const svc = desksService(deps());
  await start(svc, u, 'hbar-desk');
  const D = 'hbar-desk.alice.hatchery.eth';
  // a trader the warden stopped stays stopped through a pause and a resume
  const s = fileStore(userDir(dir, 'alice'));
  const t0 = s.load()!;
  t0.nodes[`perps.${D}`]!.status = 'stopped';
  s.save(t0);
  expect(await svc.pause(u, 'hbar-desk')).toEqual({ code: 200, body: { template: 'hbar-desk', status: 'paused' } });
  const t = tree('alice');
  const desk = Object.values(t.nodes).filter((n) => n.name === D || n.name.endsWith(`.${D}`));
  expect(desk.filter((n) => n.status === 'active')).toEqual([]);
  expect(desk.filter((n) => n.status === 'paused').length).toBe(desk.length - 1);
  expect(t.nodes[`perps.${D}`]!.status).toBe('stopped');
  expect(t.nodes['warden.alice.hatchery.eth']!.status).toBe('active'); // the root's own agents are untouched
  expect((await svc.list(u))[0]!.status).toBe('paused');
  expect((await svc.pause(u, 'hbar-desk')).code).toBe(200); // pausing twice is fine

  expect(await svc.resume(u, 'hbar-desk')).toEqual({ code: 200, body: { template: 'hbar-desk', status: 'active' } });
  const t2 = tree('alice');
  expect(Object.values(t2.nodes).filter((n) => n.status === 'paused')).toEqual([]);
  expect(t2.nodes[`perps.${D}`]!.status).toBe('stopped');
  expect(ctxs.get('alice')!.logs.filter((l) => l.kind === 'intervention').map((l) => (l.data as { action: string }).action)).toEqual(['desk-start', 'desk-pause', 'desk-resume']);
});

test('pause or resume of a desk not started is 409; a bad template is 400', async () => {
  const u = ready(alice, 'alice');
  const svc = desksService(deps());
  await engineCtx(u);
  expect((await svc.pause(u, 'eth-desk')).code).toBe(409);
  expect((await svc.resume(u, 'eth-desk')).code).toBe(409);
  expect((await svc.pause(u, 'nope')).code).toBe(400);
});

test('desk jobs interrupted by a restart are marked failed so their owners can start them again', () => {
  ready(alice, 'alice');
  updateUser(dir, 'alice', { deskJobs: { 'eth-desk': { status: 'starting' } } });
  expect(recoverDeskJobs(dir)).toEqual(['alice:eth-desk']);
  expect(getUser(dir, 'alice')!.deskJobs!['eth-desk']).toMatchObject({ status: 'failed', error: expect.stringMatching(/restart/) });
});

// ---- the API ----

const app = (svc = desksService(deps())) => registerPlatform(Fastify(), { dir, auth: new Auth({ secret: SECRET, origins: ['https://site.example'] }), signup: async () => ({ code: 500, body: {} }), desks: svc });
const post = (a: ReturnType<typeof app>, path: string, o: Owner | null, payload: Record<string, unknown>, ip = '10.0.0.1') =>
  a.inject({ method: 'POST', url: path, remoteAddress: ip, headers: o ? { authorization: `Bearer ${tokenFor(o)}` } : {}, payload });

test('GET /api/u/:username/desks is public for a public tree, 404 for a private one (except its owner) and unknown users', async () => {
  const u = ready(alice, 'alice');
  await engineCtx(u);
  const a = app();
  const r = await a.inject('/api/u/alice/desks');
  expect(r.statusCode).toBe(200);
  expect(r.json().desks.map((d: { template: string; status: string }) => [d.template, d.status])).toEqual([['hbar-desk', 'not started'], ['eth-desk', 'not started']]);
  expect((await a.inject('/api/u/nobody/desks')).statusCode).toBe(404);
  updateUser(dir, 'alice', { visibility: 'private' });
  expect((await a.inject('/api/u/alice/desks')).statusCode).toBe(404);
  expect((await a.inject({ url: '/api/u/alice/desks', headers: { authorization: `Bearer ${tokenFor(alice)}` } })).statusCode).toBe(200);
});

test('start, pause and resume: the signed-in owner only, on their own tree', async () => {
  ready(alice, 'alice');
  const svc = desksService(deps());
  const a = app(svc);
  expect((await post(a, '/api/desks/start', null, { template: 'hbar-desk' })).statusCode).toBe(401);
  expect((await post(a, '/api/desks/start', bob, { template: 'hbar-desk' })).statusCode).toBe(403); // no tree
  const r = await post(a, '/api/desks/start', alice, { template: 'hbar-desk' });
  expect(r.statusCode).toBe(202);
  expect(r.json()).toEqual({ template: 'hbar-desk', status: 'starting' });
  await svc.idle();
  expect((await post(a, '/api/desks/pause', alice, { template: 'hbar-desk' })).json()).toEqual({ template: 'hbar-desk', status: 'paused' });
  expect((await post(a, '/api/desks/resume', alice, { template: 'hbar-desk' })).json()).toEqual({ template: 'hbar-desk', status: 'active' });
  expect((await post(a, '/api/desks/pause', alice, { template: 'x' })).statusCode).toBe(400);
});

test('desk actions are rate limited per IP and get a CORS grant only for the allowed origins', async () => {
  ready(alice, 'alice');
  const a = app();
  await engineCtx(getUser(dir, 'alice')!);
  for (let i = 0; i < 20; i++) expect((await post(a, '/api/desks/pause', alice, { template: 'eth-desk' })).statusCode).toBe(409);
  expect((await post(a, '/api/desks/pause', alice, { template: 'eth-desk' })).statusCode).toBe(429);
  const ok = await a.inject({ method: 'OPTIONS', url: '/api/desks/start', headers: { origin: 'https://site.example', 'access-control-request-method': 'POST' } });
  expect(ok.statusCode).toBe(204);
  expect(ok.headers['access-control-allow-origin']).toBe('https://site.example');
  const evil = await a.inject({ method: 'OPTIONS', url: '/api/desks/start', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  expect(evil.headers['access-control-allow-origin']).toBe('null');
});

test('an engine error on pause answers 502 without the error text', async () => {
  const u = ready(alice, 'alice');
  const svc = desksService(deps());
  await start(svc, u, 'hbar-desk');
  fail.engine = true;
  const r = await post(app(svc), '/api/desks/pause', alice, { template: 'hbar-desk' });
  expect(r.statusCode).toBe(502);
  expect(r.body).not.toMatch(/rpc\.example|KEY/);
});
