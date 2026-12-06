import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import Fastify from 'fastify';
import { beforeEach, expect, test } from 'vitest';
import { registerPlatform } from '../src/api/platform';
import { Auth, makeToken } from '../src/platform/auth';
import type { VenuePort } from '../src/evm/venues';
import { ROOT_HBAR } from '../src/platform/live';
import { getUser, loadRegistry, reserve, updateUser, userDir, type Owner } from '../src/platform/registry';
import { DEFAULT_SIGNUP_LIMITS, recoverInterrupted, signup, signupLimitsFromEnv, signupService, USER_TRADER_HBAR, type SignupDeps } from '../src/platform/signup';
import { loadDesk } from '../src/stack/desk';
import { fileStore } from '../src/tree/store';
import { makeEnv } from './fakes';

const desk = loadDesk(readFileSync(new URL('../../templates/hbar-desk.yaml', import.meta.url), 'utf8'));
const PLATFORM_WALLET = '0x00000000000000000000000000000000000000ee' as const;
const alice: Owner = { kind: 'evm', address: '0x00000000000000000000000000000000000a11ce' };
const bob: Owner = { kind: 'hedera', address: '0x0000000000000000000000000000000000000b0b', accountId: '0.0.7007' };

let dir: string;
let ensCalls: string[];
let ensRecords: Record<string, { text?: Record<string, string>; addr?: Record<number, string> }>;
let registered: Set<string>;
let spawnOpts: unknown[];
let rootAccounts: number;
let venueCalls: string[];
let closed: number;
let fail: { at?: 'ctx' | 'desk' | 'ens' };
let balances: { eth: number; hbar: number; read: string[]; down?: boolean };
let envs: ReturnType<typeof makeEnv>[];

const venue = (): VenuePort =>
  ({
    kind: 'hedera', asset: 'HBAR',
    allow: async (a: string, usd: number) => { venueCalls.push(`allow:${a}:${usd}`); return 'tx'; },
    registerAgent: async (a: string) => { venueCalls.push(`register:${a}`); },
    price: async () => ({ price: 1, stale: false }),
  }) as unknown as VenuePort;

const deps = (): SignupDeps => ({
  dir,
  platformName: 'hatchery.eth',
  ensOwner: PLATFORM_WALLET,
  ens: {
    isRegistered: async (name) => registered.has(name),
    createSubname: async (parent, label, owner) => {
      if (fail.at === 'ens') throw new Error('sepolia rpc down');
      ensCalls.push(`create:${label}.${parent}:${owner}`);
      registered.add(`${label}.${parent}`);
      return `${label}.${parent}`;
    },
    setRecords: async (name, rec) => { ensCalls.push(`set:${name}`); ensRecords[name] = rec as never; },
  },
  createRootAccount: async () => {
    rootAccounts++;
    const key = PrivateKey.generateECDSA();
    return { accountId: `0.0.${4241 + rootAccounts}`, key, evmAddress: `0x${key.publicKey.toEvmAddress()}` as `0x${string}` };
  },
  ctxFor: async (dataDir, root) => {
    if (fail.at === 'ctx') throw new Error('hedera busy');
    const e = makeEnv();
    envs.push(e);
    e.ctx.store = fileStore(dataDir);
    e.ctx.rootName = root.name;
    e.ctx.rootAccountId = root.accountId;
    e.ctx.rootKey = root.key;
    return { ...e.ctx, close: () => { closed++; } };
  },
  venueFor: () => venue(),
  desk,
  spawnDesk: async (spec, ctx, v, opts) => {
    if (fail.at === 'desk') throw new Error('desk spawn failed');
    spawnOpts.push(opts);
    const { spawnDesk } = await import('../src/tree/spawnV2');
    return spawnDesk(spec, ctx, v, opts);
  },
  now: () => 1_800_000_000,
  balances: {
    sepoliaEth: async (a) => { balances.read.push(`eth:${a}`); if (balances.down) throw new Error('rpc https://x.example/KEY down'); return balances.eth; },
    hbar: async (id) => { balances.read.push(`hbar:${id}`); if (balances.down) throw new Error('mirror down'); return balances.hbar; },
  },
});

beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-signup-`);
  ensCalls = []; ensRecords = {}; registered = new Set(); spawnOpts = []; rootAccounts = 0; venueCalls = []; closed = 0; fail = {}; envs = [];
  balances = { eth: 1, hbar: 100, read: [] };
});

const run = async (owner: Owner, username: string) => {
  const r = await signup(deps(), { owner, username });
  if ('job' in r) await r.job;
  return r;
};

test('signup claims the name, then builds the user tree in the background and ends ready', async () => {
  const r = await signup(deps(), { owner: alice, username: 'alice' });
  expect(r.code).toBe(202);
  expect(r.body).toEqual({ username: 'alice', status: 'claiming' });
  if (!('job' in r)) throw new Error('no job');
  await r.job;

  const u = getUser(dir, 'alice')!;
  expect(u).toMatchObject({ status: 'ready', rootName: 'alice.hatchery.eth', rootAccountId: '0.0.4242', desks: ['hbar-desk'], owner: alice, createdAt: 1_800_000_000 });
  expect(u.error).toBeUndefined();

  // ENS: the name under the platform name, owned by the platform wallet, with the owner records of decision 2
  expect(ensCalls.slice(0, 2)).toEqual([`create:alice.hatchery.eth:${PLATFORM_WALLET}`, 'set:alice.hatchery.eth']);
  expect(ensRecords['alice.hatchery.eth']).toEqual({
    addr: { 60: alice.address },
    text: { 'hatchery.owner': `eip155:11155111:${alice.address}`, 'hatchery.kind': 'root', description: 'Hatchery root agent of alice' },
  });

  // Hedera: one root account, its key in the user's key store; no capital is minted (the user deposits it)
  expect(rootAccounts).toBe(1);
  const store = fileStore(userDir(dir, 'alice'));
  expect(store.keys.has('alice.hatchery.eth')).toBe(true);

  // The tree: user root, elder, permanent children and the hbar desk, all under alice.hatchery.eth
  const tree = store.load()!;
  expect(tree.root).toBe('alice.hatchery.eth');
  expect(tree.nodes['alice.hatchery.eth']!.hederaAccountId).toBe('0.0.4242');
  for (const n of ['elder', 'warden', 'notary', 'embassy', 'hbar-desk', 'intel.hbar-desk', 'smart.intel.hbar-desk', 'perps.hbar-desk']) expect(tree.nodes[`${n}.alice.hatchery.eth`]).toBeTruthy();
  // the root's own name is not created again by the engine
  expect(envs[0]!.calls.filter((c) => c === 'ens.create:alice.hatchery.eth')).toEqual([]);
  // the desk starts empty: traders registered on the user's venue, no allowances, 2 HBAR each for fees
  expect(spawnOpts).toEqual([{ capital: 0, traderHbar: USER_TRADER_HBAR }]);
  expect(USER_TRADER_HBAR).toBe(2);
  expect(venueCalls.filter((c) => c.startsWith('register:')).length).toBe(3);
  expect(venueCalls.filter((c) => c.startsWith('allow:'))).toEqual([]);
  expect(tree.budget).toBe(0);
  expect(closed).toBe(1);
});

test('the user root gets a small fee float, not 30 HBAR', () => {
  expect(ROOT_HBAR).toBe(5);
});

test('a hedera owner is recorded with its account id', async () => {
  await run(bob, 'bob');
  expect(ensRecords['bob.hatchery.eth']!.text!['hatchery.owner']).toBe('hedera:testnet:0.0.7007');
  expect(ensRecords['bob.hatchery.eth']!.addr).toEqual({ 60: bob.address });
});

test('the user passes through spawning before ready', async () => {
  const seen: string[] = [];
  const d = deps();
  const inner = d.ctxFor;
  d.ctxFor = async (dd, root) => { seen.push(getUser(dir, 'alice')!.status); return inner(dd, root); };
  const r = await signup(d, { owner: alice, username: 'alice' });
  expect(getUser(dir, 'alice')!.status).toBe('claiming');
  if ('job' in r) await r.job;
  expect(seen).toEqual(['spawning']);
});

test('an invalid name is 400 and nothing is reserved', async () => {
  expect(await run(alice, 'Alice!')).toMatchObject({ code: 400, body: { error: expect.any(String) } });
  expect(await run(alice, 'admin')).toMatchObject({ code: 400 });
  expect(loadRegistry(dir).users).toEqual({});
});

test('a name taken in the registry is 409', async () => {
  await run(alice, 'alice');
  expect(await run(bob, 'alice')).toMatchObject({ code: 409, body: { error: 'username taken' } });
});

test('a name already registered on ENS is 409 and is not reserved', async () => {
  registered.add('hbar-desk.hatchery.eth'); // a v2 agent name
  expect(await run(alice, 'hbar-desk')).toMatchObject({ code: 409, body: { error: 'username taken' } });
  expect(loadRegistry(dir)).toEqual({ users: {}, byOwner: {} }); // nor counted against the daily cap
  expect(rootAccounts).toBe(0);
});

test('one username per wallet', async () => {
  await run(alice, 'alice');
  expect(await run(alice, 'alice-two')).toMatchObject({ code: 409, body: { error: expect.stringMatching(/already has a username/) } });
  expect(await run(alice, 'alice')).toMatchObject({ code: 409 });
});

test('a failure marks the user failed with the error; the name stays reserved for its owner', async () => {
  fail.at = 'desk';
  const r = await run(alice, 'alice');
  expect(r.code).toBe(202);
  expect(getUser(dir, 'alice')).toMatchObject({ status: 'failed', error: 'spawning the first desk failed' });
  expect(closed).toBe(1); // the user's context is closed even on failure
  expect(await run(bob, 'alice')).toMatchObject({ code: 409 });
});

test('a retry after a failure resumes: no second root account, no second ENS name', async () => {
  fail.at = 'desk';
  await run(alice, 'alice');
  expect(getUser(dir, 'alice')!.status).toBe('failed');
  fail = {};
  const r = await run(alice, 'alice');
  expect(r).toMatchObject({ code: 202, body: { username: 'alice', status: 'claiming' } });
  expect(getUser(dir, 'alice')).toMatchObject({ status: 'ready', rootAccountId: '0.0.4242' });
  expect(getUser(dir, 'alice')!.error).toBeUndefined();
  expect(rootAccounts).toBe(1);
  expect(ensCalls.filter((c) => c.startsWith('create:')).length).toBe(1);
  expect(fileStore(userDir(dir, 'alice')).load()!.nodes['hbar-desk.alice.hatchery.eth']).toBeTruthy();
});

test('a retry after an early failure (building the root) starts the rest over with the same root account', async () => {
  fail.at = 'ctx';
  await run(alice, 'alice');
  expect(getUser(dir, 'alice')).toMatchObject({ status: 'failed', error: 'building the root agent failed', rootAccountId: '0.0.4242' });
  fail = {};
  await run(alice, 'alice');
  expect(getUser(dir, 'alice')!.status).toBe('ready');
  expect(rootAccounts).toBe(1);
});

test('an ENS failure in the job is recorded as failed too', async () => {
  fail.at = 'ens';
  await run(alice, 'alice');
  expect(getUser(dir, 'alice')).toMatchObject({ status: 'failed', error: 'setting up the ENS name failed' });
});

const LEAK = 'https://eth-sepolia.example/v2/SECRETKEY';
const leaky = () => new Error(`HTTP request failed.\n\nStatus: 429\nURL: ${LEAK}\nRequest body: {"method":"eth_call"}`);

test('a failed step is stored and served only as a generic message; the full error goes to the server log only', async () => {
  const lines: string[] = [];
  const d = { ...deps(), log: (l: string) => void lines.push(l) };
  d.ens = { ...d.ens, createSubname: async () => { throw leaky(); } };
  const r = await signup(d, { owner: alice, username: 'alice' });
  if ('job' in r) await r.job;
  expect(getUser(dir, 'alice')!.error).toBe('setting up the ENS name failed');
  expect(readFileSync(`${dir}/platform.json`, 'utf8')).not.toMatch(/SECRETKEY|eth-sepolia\.example/);
  expect(lines.join('\n')).toContain(LEAK); // the operator still sees what went wrong

  // through the API: neither the public record nor /api/me shows it
  const app = registerPlatform(Fastify(), { dir, auth: new Auth({ secret: 'x'.repeat(16) }), signup: async () => ({ code: 500, body: {} }) });
  const token = makeToken({ a: alice.address, k: 'evm', exp: 4_000_000_000 }, 'x'.repeat(16));
  const pub = await app.inject('/api/users/alice');
  const me = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token}` } });
  expect(pub.json()).toMatchObject({ status: 'failed', error: 'setting up the ENS name failed' });
  expect(me.json()).toMatchObject({ status: 'failed', error: 'setting up the ENS name failed' });
  for (const body of [pub.body, me.body]) expect(body).not.toMatch(/SECRETKEY|eth-sepolia\.example/);
});

test('every step names itself when it fails, and no URL survives', async () => {
  const cases: [Partial<SignupDeps>, string][] = [
    [{ createRootAccount: async () => { throw leaky(); } }, 'creating the root account failed'],
    [{ ctxFor: async () => { throw leaky(); } }, 'building the root agent failed'],
    [{ spawnDesk: async () => { throw leaky(); } }, 'spawning the first desk failed'],
  ];
  for (const [patch, error] of cases) {
    dir = mkdtempSync(`${tmpdir()}/hatchery-signup-`);
    registered = new Set(); // a fresh platform each time
    const r = await signup({ ...deps(), ...patch }, { owner: alice, username: 'alice' });
    if ('job' in r) await r.job;
    expect(getUser(dir, 'alice')!.error).toBe(error);
  }
});

test('an ENS check that fails before the reservation answers 502 without the error text', async () => {
  const d = deps();
  d.ens = { ...d.ens, isRegistered: async () => { throw leaky(); } };
  const r = await signup(d, { owner: alice, username: 'alice' });
  expect(r).toMatchObject({ code: 502, body: { error: 'could not check the name on ENS; try again in a minute' } });
});

test('an error stored by an older build is served without its URLs', async () => {
  reserve(dir, alice, 'alice', 'hatchery.eth');
  updateUser(dir, 'alice', { status: 'failed', error: `HTTP request failed. URL: ${LEAK} Details: x` });
  const app = registerPlatform(Fastify(), { dir, auth: new Auth({ secret: 'x'.repeat(16) }), signup: async () => ({ code: 500, body: {} }) });
  const token = makeToken({ a: alice.address, k: 'evm', exp: 4_000_000_000 }, 'x'.repeat(16));
  for (const r of [await app.inject('/api/users/alice'), await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token}` } })]) {
    expect(r.body).not.toMatch(/SECRETKEY|eth-sepolia\.example/);
    expect(r.json().error).toBe('HTTP request failed. URL: [url] Details: x');
  }
});

test('signups interrupted by a restart are marked failed so their owners can retry', () => {
  reserve(dir, alice, 'alice', 'hatchery.eth');
  reserve(dir, bob, 'bob', 'hatchery.eth');
  updateUser(dir, 'bob', { status: 'ready' });
  expect(recoverInterrupted(dir)).toEqual(['alice']);
  expect(getUser(dir, 'alice')).toMatchObject({ status: 'failed', error: expect.stringMatching(/restart/) });
  expect(getUser(dir, 'bob')!.status).toBe('ready');
});

// ---- admission (C1): caps, one job at a time, a funded wallet ----

const evmOwner = (n: number): Owner => ({ kind: 'evm', address: `0x${n.toString(16).padStart(40, '0')}` });

test('the default limits, and the env overrides', () => {
  expect(DEFAULT_SIGNUP_LIMITS).toEqual({ maxUsers: 25, dailyMax: 20, minSepoliaEth: 0.005, minHbar: 5 });
  expect(signupLimitsFromEnv({})).toEqual(DEFAULT_SIGNUP_LIMITS);
  expect(signupLimitsFromEnv({ PLATFORM_MAX_USERS: '3', SIGNUP_DAILY_MAX: '2', SIGNUP_MIN_SEPOLIA_ETH: '0.01', SIGNUP_MIN_HBAR: '10' })).toEqual({ maxUsers: 3, dailyMax: 2, minSepoliaEth: 0.01, minHbar: 10 });
  expect(signupLimitsFromEnv({ PLATFORM_MAX_USERS: 'lots', SIGNUP_MIN_HBAR: '-1' })).toEqual(DEFAULT_SIGNUP_LIMITS);
});

test('the platform holds at most PLATFORM_MAX_USERS users: a new one past it is 429 and nothing is spent', async () => {
  const d = { ...deps(), limits: { maxUsers: 2 } };
  expect((await run(alice, 'alice')).code).toBe(202);
  fail.at = 'desk';
  const b = await signup(d, { owner: bob, username: 'bob' });
  if ('job' in b) await b.job;
  fail = {};
  const r = await signup(d, { owner: evmOwner(3), username: 'carol' });
  expect(r).toMatchObject({ code: 429, body: { error: expect.stringMatching(/full/) } });
  expect(getUser(dir, 'carol')).toBeNull();
  expect(rootAccounts).toBe(2);
  // an existing user's retry is not a new user: still allowed when full
  const retry = await signup(d, { owner: bob, username: 'bob' });
  expect(retry.code).toBe(202);
  if ('job' in retry) await retry.job;
  expect(getUser(dir, 'bob')!.status).toBe('ready');
});

test('at most SIGNUP_DAILY_MAX new signups per rolling 24 h, kept in platform.json across restarts', async () => {
  let now = 1_800_000_000;
  const d = () => ({ ...deps(), limits: { dailyMax: 2 }, now: () => now });
  for (const [i, name] of ['ann', 'ben'].entries()) {
    const r = await signup(d(), { owner: evmOwner(10 + i), username: name });
    if ('job' in r) await r.job;
    now += 3600;
  }
  expect(loadRegistry(dir).signups).toHaveLength(2);
  const r = await signup(d(), { owner: evmOwner(12), username: 'cat' }); // a fresh deps: as after a restart
  expect(r).toMatchObject({ code: 429, body: { error: expect.stringMatching(/24 hours/) } });
  expect(getUser(dir, 'cat')).toBeNull();
  now = 1_800_000_000 + 86400 + 1; // the first one left the window
  const later = await signup(d(), { owner: evmOwner(12), username: 'cat' });
  expect(later.code).toBe(202);
  if ('job' in later) await later.job;
  expect(loadRegistry(dir).signups).toHaveLength(2); // pruned to the last 24 h
});

test('one signup job at a time: a second request while one runs is 429, not queued', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const d = deps();
  const inner = d.ens.createSubname;
  d.ens = { ...d.ens, createSubname: async (...a) => { await gate; return inner(...a); } };
  const svc = signupService(d);
  const first = await svc.signup({ owner: alice, username: 'alice' });
  expect(first.code).toBe(202);
  expect(svc.busy).toBe(true);
  const second = await svc.signup({ owner: bob, username: 'bob' });
  expect(second).toEqual({ code: 429, body: { error: 'another signup is being set up, try again in a few minutes' } });
  expect(getUser(dir, 'bob')).toBeNull();
  let idle = false;
  const waiting = svc.idle().then(() => { idle = true; });
  await Promise.resolve();
  expect(idle).toBe(false);
  open();
  await waiting;
  expect(svc.busy).toBe(false);
  expect(getUser(dir, 'alice')!.status).toBe('ready');
  const third = await svc.signup({ owner: bob, username: 'bob' });
  expect(third.code).toBe(202);
  if ('job' in third) await third.job;
});

test('two requests at the same moment: only one goes through', async () => {
  const svc = signupService(deps());
  const [a, b] = await Promise.all([svc.signup({ owner: alice, username: 'alice' }), svc.signup({ owner: bob, username: 'bob' })]);
  expect([a.code, b.code].sort()).toEqual([202, 429]);
  await svc.idle();
  // a refused request (400) frees the slot at once
  expect((await svc.signup({ owner: bob, username: 'No!' })).code).toBe(400);
  expect(svc.busy).toBe(false);
});

test('an evm wallet needs Sepolia ETH to sign up: 403 with the faucet, nothing reserved or spent', async () => {
  balances.eth = 0.001;
  const r = await run(alice, 'alice');
  expect(r).toMatchObject({ code: 403, body: { error: expect.stringMatching(/0\.005 Sepolia ETH.*faucet/s) } });
  expect(balances.read).toEqual([`eth:${alice.address}`]);
  expect(getUser(dir, 'alice')).toBeNull();
  expect(ensCalls).toEqual([]);
  expect(rootAccounts).toBe(0);
  balances.eth = 0.005;
  expect((await run(alice, 'alice')).code).toBe(202);
});

test('a hedera account needs testnet HBAR (mirror node) to sign up: 403 with the faucet', async () => {
  balances.hbar = 4.9;
  const r = await run(bob, 'bob');
  expect(r).toMatchObject({ code: 403, body: { error: expect.stringMatching(/5 HBAR.*faucet/s) } });
  expect(balances.read).toEqual(['hbar:0.0.7007']);
  expect(getUser(dir, 'bob')).toBeNull();
  expect((await run({ kind: 'hedera', address: bob.address }, 'bob')).code).toBe(403); // no account id: no balance
});

test('a balance that cannot be read is 502 with a generic message', async () => {
  balances.down = true;
  const r = await run(alice, 'alice');
  expect(r).toMatchObject({ code: 502, body: { error: 'could not check your balance; try again in a minute' } });
  expect(JSON.stringify(r.body)).not.toMatch(/x\.example/);
  expect(getUser(dir, 'alice')).toBeNull();
});
