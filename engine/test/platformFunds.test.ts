import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PrivateKey } from '@hashgraph/sdk';
import Fastify from 'fastify';
import type { Hex } from 'viem';
import { beforeEach, expect, test } from 'vitest';
import { registerPlatform } from '../src/api/platform';
import { longZeroAddress } from '../src/evm/venues';
import { Auth, makeToken } from '../src/platform/auth';
import { fundsService, hederaTraders, readFunds, rootFreeUsd, sepoliaFuel, sepoliaRootFreeUsd, sepoliaTraders, topUpFrom, userFuel, type EthPort, type FundsChain, type HbarPort, type SepoliaChain } from '../src/platform/funds';
import { reserve, updateUser, type Owner, type User } from '../src/platform/registry';
import type { Tree } from '../src/tree/types';

const TOKEN = '0x13d31D271FC7405e95e0654caF49Fd7e283a07D2' as Hex;
const SEP_TOKEN = '0x60620890C211EA4dE6c926b2b812746ee9449F0E' as Hex;
const rootKey = PrivateKey.generateECDSA();
const ROOT = '0.0.4242';
const rootAddr = longZeroAddress(ROOT);
const T1 = '0x00000000000000000000000000000000000009a1' as Hex;
const T2 = '0x00000000000000000000000000000000000009a2' as Hex;
const T3 = '0x00000000000000000000000000000000000009a3' as Hex;

// ---- fakes ----
let hbarOf: Record<string, number>;
let tusdOf: Record<string, number>;
let allowed: Record<string, number>;
let sent: { kind: 'hbar' | 'tusd'; from: string; signer: string; to: string; amount: number }[];
let chainDown: boolean;

const port: HbarPort = {
  balance: async (id) => hbarOf[id] ?? 0,
  transfer: async (from, key, to, hbar) => {
    sent.push({ kind: 'hbar', from, signer: key.publicKey.toStringRaw(), to, amount: hbar });
    hbarOf[from] = (hbarOf[from] ?? 0) - hbar;
    hbarOf[to] = (hbarOf[to] ?? 0) + hbar;
    return `${from}@1.1`;
  },
};
const chain: FundsChain = {
  tusd: async (a) => { if (chainDown) throw new Error('relay down https://x.example/KEY'); return tusdOf[a.toLowerCase()] ?? 0; },
  allowance: async (owner, spender) => (owner.toLowerCase() === rootAddr.toLowerCase() ? allowed[spender.toLowerCase()] ?? 0 : 0),
  hbar: async (id) => hbarOf[id] ?? 0,
};

const node = (name: string, evmAddress: Hex, extra: Record<string, unknown> = {}) => ({ name, role: 'trader', evmAddress, status: 'active', venue: 'hedera', ...extra });
const tree = {
  root: 'alice.hatchery.eth', epoch: 3, budget: 0,
  nodes: {
    a: node('a', T1), b: node('b', T2, { status: 'stopped' }), c: node('c', T3, { status: 'pruned' }),
    s: node('s', '0x00000000000000000000000000000000000005e9' as Hex, { venue: 'sepolia' }),
    r: { name: 'r', role: 'researcher', evmAddress: '0x0000000000000000000000000000000000000077', status: 'active' },
  },
} as unknown as Tree;

beforeEach(() => {
  hbarOf = { [ROOT]: 10, '0.0.9001': 0.5 };
  tusdOf = { [rootAddr.toLowerCase()]: 250, [T1.toLowerCase()]: 40 };
  allowed = { [T1.toLowerCase()]: 60, [T2.toLowerCase()]: 30 };
  sent = [];
  chainDown = false;
});

// ---- fee top-ups from the user's root ----

test('topUpFrom: a trader under the minimum is topped up to the target from the root, signed by the root key', async () => {
  const r = await topUpFrom(port, ROOT, rootKey, '0.0.9001', 1, 2);
  expect(r).toEqual({ sent: 1.5, txId: '0.0.4242@1.1' });
  expect(sent).toEqual([{ kind: 'hbar', from: ROOT, signer: rootKey.publicKey.toStringRaw(), to: '0.0.9001', amount: 1.5 }]);
});

test('topUpFrom: nothing is sent to a trader with enough HBAR', async () => {
  hbarOf['0.0.9001'] = 1.2;
  expect(await topUpFrom(port, ROOT, rootKey, '0.0.9001', 1, 2)).toEqual({ sent: 0 });
  expect(sent).toEqual([]);
});

test('topUpFrom: a root that would fall under its reserve skips the top-up (no throw)', async () => {
  hbarOf[ROOT] = 2.4; // 2.4 - 1.5 < 1
  expect(await topUpFrom(port, ROOT, rootKey, '0.0.9001', 1, 2)).toEqual({ sent: 0, skipped: 'sender-low', senderHbar: 2.4 });
  expect(sent).toEqual([]);
});

test('userFuel logs a finding when the root is too low, and when the transfer fails; it never throws', async () => {
  const logs: Record<string, unknown>[] = [];
  const log = async (d: Record<string, unknown>) => { logs.push(d); };
  hbarOf[ROOT] = 1.1;
  const fuel = userFuel(port, { name: 'alice.hatchery.eth', accountId: ROOT, key: rootKey }, log);
  expect(await fuel('0.0.9001')).toMatchObject({ skipped: 'sender-low' });
  expect(logs[0]).toMatchObject({ check: 'fee-top-up-skipped', trader: '0.0.9001', rootHbar: 1.1 });
  const broken = userFuel({ ...port, transfer: async () => { throw new Error('BUSY'); } }, { name: 'alice.hatchery.eth', accountId: ROOT, key: rootKey }, log);
  hbarOf[ROOT] = 10;
  await expect(broken('0.0.9001')).resolves.toBeNull();
  expect(logs[1]).toMatchObject({ check: 'fee-top-up-failed', trader: '0.0.9001' });
});

// ---- balances ----

test('hederaTraders: the Hedera traders not pruned', () => {
  expect(hederaTraders(tree)).toEqual([T1, T2]);
  expect(hederaTraders(null)).toEqual([]);
});

test('readFunds: free is the root balance minus its outstanding allowances; addresses, token and chain id', async () => {
  const f = await readFunds(chain, ROOT, [T1, T2], TOKEN);
  expect(f).toEqual({
    rootAccountId: ROOT, rootEvmAddress: rootAddr,
    tusd: { free: 160, allocated: 90, inTraders: 40 },
    hbar: { root: 10 },
    tokenAddress: TOKEN, chainId: 296,
  });
  allowed[T1.toLowerCase()] = 300;
  expect((await readFunds(chain, ROOT, [T1, T2], TOKEN)).tusd.free).toBe(0); // never below 0
});

test('rootFreeUsd: the epoch dependency reads the same free balance', async () => {
  expect(await rootFreeUsd(chain, ROOT, () => [T1, T2])()).toBe(160);
  expect(await rootFreeUsd(chain, ROOT, () => [])()).toBe(250);
});

// ---- the API ----

const SECRET = 'x'.repeat(16);
const evmOwner: Owner = { kind: 'evm', address: '0x00000000000000000000000000000000000a11ce' };
const hederaOwner: Owner = { kind: 'hedera', address: '0x0000000000000000000000000000000000000b0b', accountId: '0.0.7007' };
const tokenFor = (o: Owner) => makeToken({ a: o.address, k: o.kind, ...(o.accountId ? { h: o.accountId } : {}), exp: 4_000_000_000 }, SECRET);

let dir: string;
let tusdSent: { from: string; to: string; usd: number }[];
let recorded: { user: string; entry: unknown }[];

// ---- the user's Sepolia root (eth-desk) ----
const sepKey = PrivateKey.generateECDSA();
const SEP_ROOT = `0x${sepKey.publicKey.toEvmAddress()}` as Hex;
const S1 = '0x00000000000000000000000000000000000005e9' as Hex;
let ethOf: Record<string, number>;
let sepTusdOf: Record<string, number>;
let sepAllowed: Record<string, number>;
let sepSent: { kind: 'eth' | 'tusd'; signer: string; to: string; amount: number }[];
const sepChain: SepoliaChain = {
  tusd: async (a) => sepTusdOf[a.toLowerCase()] ?? 0,
  allowance: async (o, sp) => (o.toLowerCase() === SEP_ROOT.toLowerCase() ? sepAllowed[sp.toLowerCase()] ?? 0 : 0),
  eth: async (a) => ethOf[a.toLowerCase()] ?? 0,
};
const ethPort: EthPort = {
  balance: async (a) => ethOf[a.toLowerCase()] ?? 0,
  transfer: async (from, key, to, eth) => {
    sepSent.push({ kind: 'eth', signer: `0x${key.publicKey.toEvmAddress()}`, to, amount: eth });
    ethOf[from.toLowerCase()] = (ethOf[from.toLowerCase()] ?? 0) - eth;
    ethOf[to.toLowerCase()] = (ethOf[to.toLowerCase()] ?? 0) + eth;
    return '0xeth';
  },
};
beforeEach(() => {
  ethOf = { [SEP_ROOT.toLowerCase()]: 0.01, [S1.toLowerCase()]: 0.0001 };
  sepTusdOf = { [SEP_ROOT.toLowerCase()]: 80 };
  sepAllowed = { [S1.toLowerCase()]: 30 };
  sepSent = [];
});

const app = (extra: { now?: () => number } = {}) => {
  const funds = fundsService({
    chain, hbar: port, tokenAddress: TOKEN,
    sendTusd: async (root, to, usd) => { tusdSent.push({ from: root.accountId, to, usd }); return '0.0.4242@2.2'; },
    treeOf: () => tree,
    rootKey: () => rootKey,
    record: async (u, entry) => { recorded.push({ user: u.username, entry }); },
    cacheMs: 0,
    sepolia: {
      chain: sepChain,
      eth: ethPort,
      tokenAddress: SEP_TOKEN,
      sendTusd: async (key, to, usd) => { sepSent.push({ kind: 'tusd', signer: `0x${key.publicKey.toEvmAddress()}`, to, amount: usd }); return '0xtusd'; },
      root: (u) => (u.sepoliaRoot ? { address: u.sepoliaRoot as Hex, key: sepKey } : null),
    },
  });
  return registerPlatform(Fastify(), { dir, auth: new Auth({ secret: SECRET }), signup: async () => ({ code: 500, body: {} }), funds, now: extra.now });
};
const ready = (owner: Owner, username: string, rootAccountId = ROOT): User => {
  reserve(dir, owner, username, 'hatchery.eth');
  return updateUser(dir, username, { status: 'ready', rootAccountId });
};
const withdraw = (a: ReturnType<typeof app>, o: Owner | null, payload: Record<string, unknown>, ip = '10.0.0.1') =>
  a.inject({ method: 'POST', url: '/api/withdraw', remoteAddress: ip, headers: o ? { authorization: `Bearer ${tokenFor(o)}` } : {}, payload });

beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-funds-`);
  tusdSent = [];
  recorded = [];
});

test('GET /api/u/:username/funds is public: root account, its EVM address, tUSD split, HBAR, token and chain', async () => {
  ready(evmOwner, 'alice');
  const r = await app().inject('/api/u/alice/funds');
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({
    rootAccountId: ROOT, rootEvmAddress: rootAddr,
    tusd: { free: 160, allocated: 90, inTraders: 40 }, hbar: { root: 10 }, tokenAddress: TOKEN, chainId: 296,
  });
  expect((await app().inject('/api/u/nobody/funds')).statusCode).toBe(404);
});

test('funds: 404 before the root account exists, 502 without the error text when the chain cannot be read', async () => {
  reserve(dir, evmOwner, 'alice', 'hatchery.eth');
  expect((await app().inject('/api/u/alice/funds')).statusCode).toBe(404);
  updateUser(dir, 'alice', { status: 'ready', rootAccountId: ROOT });
  chainDown = true;
  const r = await app().inject('/api/u/alice/funds');
  expect(r.statusCode).toBe(502);
  expect(r.body).not.toMatch(/x\.example|KEY/);
});

test('withdraw needs a token; another user\'s tree is 403; a wallet without a tree is 403', async () => {
  ready(evmOwner, 'alice');
  ready(hederaOwner, 'bob', '0.0.5555');
  const a = app();
  expect((await withdraw(a, null, { asset: 'tusd', network: 'hedera', amount: 1 })).statusCode).toBe(401);
  const other = await withdraw(a, hederaOwner, { asset: 'tusd', network: 'hedera', amount: 1, username: 'alice' });
  expect(other.statusCode).toBe(403);
  expect(other.json().error).toMatch(/owner/);
  const stranger: Owner = { kind: 'evm', address: '0x0000000000000000000000000000000000000c0c' };
  expect((await withdraw(a, stranger, { asset: 'tusd', network: 'hedera', amount: 1 })).statusCode).toBe(403);
  expect(tusdSent).toEqual([]);
  expect(sent).toEqual([]);
});

test('withdraw: bad asset or amount is 400', async () => {
  ready(evmOwner, 'alice');
  const a = app();
  for (const p of [{ asset: 'btc', amount: 1 }, { asset: 'tusd', amount: 1 }, { asset: 'tusd', network: 'base', amount: 1 }, { asset: 'hbar', network: 'sepolia', amount: 1 }, { asset: 'eth', network: 'hedera', amount: 1 }, { asset: 'tusd', network: 'hedera', amount: 0 }, { asset: 'tusd', network: 'hedera', amount: -5 }, { asset: 'hbar', amount: 'lots' }, { asset: 'tusd' }]) {
    expect((await withdraw(a, evmOwner, p)).statusCode).toBe(400);
  }
});

test('withdraw tUSD: only the free balance; above it is 400 with a clear message', async () => {
  ready(evmOwner, 'alice');
  const r = await withdraw(app(), evmOwner, { asset: 'tusd', network: 'hedera', amount: 160.01 });
  expect(r.statusCode).toBe(400);
  expect(r.json().error).toMatch(/up to 160 tUSD.*free balance.*90 tUSD is allocated/);
  expect(tusdSent).toEqual([]);
});

test('withdraw HBAR keeps a 1 HBAR reserve on the root', async () => {
  ready(evmOwner, 'alice');
  const r = await withdraw(app(), evmOwner, { asset: 'hbar', amount: 9.5 });
  expect(r.statusCode).toBe(400);
  expect(r.json().error).toMatch(/up to 9 HBAR.*keeps 1 HBAR/);
  expect((await withdraw(app(), evmOwner, { asset: 'hbar', amount: 9 })).statusCode).toBe(200);
});

test('an evm owner gets tUSD and HBAR at their EVM address, signed by their root; each withdrawal is journaled with its tx id', async () => {
  ready(evmOwner, 'alice');
  const a = app();
  const t = await withdraw(a, evmOwner, { asset: 'tusd', network: 'hedera', amount: 100 });
  expect(t.statusCode).toBe(200);
  expect(t.json()).toEqual({ asset: 'tusd', network: 'hedera', amount: 100, to: evmOwner.address, txId: '0.0.4242@2.2' });
  expect(tusdSent).toEqual([{ from: ROOT, to: evmOwner.address, usd: 100 }]);
  const h = await withdraw(a, evmOwner, { asset: 'hbar', amount: '2.5' });
  expect(h.statusCode).toBe(200);
  expect(sent).toEqual([{ kind: 'hbar', from: ROOT, signer: rootKey.publicKey.toStringRaw(), to: evmOwner.address, amount: 2.5 }]);
  expect(recorded).toEqual([
    { user: 'alice', entry: { kind: 'intervention', data: { action: 'withdraw', asset: 'tusd', network: 'hedera', amount: 100, to: evmOwner.address, txId: '0.0.4242@2.2' }, txId: '0.0.4242@2.2' } },
    { user: 'alice', entry: { kind: 'intervention', data: { action: 'withdraw', asset: 'hbar', network: 'hedera', amount: 2.5, to: evmOwner.address, txId: '0.0.4242@1.1' }, txId: '0.0.4242@1.1' } },
  ]);
});

test('a hedera owner gets HBAR at their account id and tUSD at their EVM address (the account\'s alias)', async () => {
  ready(hederaOwner, 'bob');
  const a = app();
  expect((await withdraw(a, hederaOwner, { asset: 'hbar', amount: 1 })).json().to).toBe('0.0.7007');
  expect(sent[0]!.to).toBe('0.0.7007');
  expect((await withdraw(a, hederaOwner, { asset: 'tusd', network: 'hedera', amount: 5, username: 'bob' })).json().to).toBe(hederaOwner.address);
  expect(tusdSent[0]!.to).toBe(hederaOwner.address);
});

test('withdraw is rate limited per IP (10 an hour)', async () => {
  ready(evmOwner, 'alice');
  let clock = 1_000_000;
  const a = app({ now: () => clock });
  for (let i = 0; i < 10; i++) expect((await withdraw(a, evmOwner, { asset: 'tusd', network: 'hedera', amount: 0.01 })).statusCode).toBe(200);
  expect((await withdraw(a, evmOwner, { asset: 'tusd', network: 'hedera', amount: 0.01 })).statusCode).toBe(429);
  expect((await withdraw(a, evmOwner, { asset: 'tusd', network: 'hedera', amount: 0.01 }, '10.0.0.2')).statusCode).toBe(200);
  clock += 3_600_000;
  expect((await withdraw(a, evmOwner, { asset: 'tusd', network: 'hedera', amount: 0.01 })).statusCode).toBe(200);
});

test('withdraw gets a CORS grant only for the allowed origins', async () => {
  ready(evmOwner, 'alice');
  const a = registerPlatform(Fastify(), { dir, auth: new Auth({ secret: SECRET, origins: ['https://site.example'] }), signup: async () => ({ code: 500, body: {} }) });
  const ok = await a.inject({ method: 'OPTIONS', url: '/api/withdraw', headers: { origin: 'https://site.example', 'access-control-request-method': 'POST' } });
  expect(ok.statusCode).toBe(204);
  expect(ok.headers['access-control-allow-origin']).toBe('https://site.example');
  const evil = await a.inject({ method: 'OPTIONS', url: '/api/withdraw', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  expect(evil.headers['access-control-allow-origin']).toBe('null');
  // without a funds service the routes answer 503
  expect((await a.inject('/api/u/alice/funds')).statusCode).toBe(503);
});

// ---- Sepolia: the user's own Sepolia root wallet (eth-desk) ----

test('sepoliaTraders: the Sepolia traders not pruned; sepoliaRootFreeUsd: the Sepolia root\'s balance minus its allowances', async () => {
  expect(sepoliaTraders(tree)).toEqual([S1]);
  expect(await sepoliaRootFreeUsd(sepChain, SEP_ROOT, () => [S1])()).toBe(50);
});

test('sepoliaFuel: a trader low on gas is topped up from the user\'s Sepolia root; a root low on ETH skips with a finding', async () => {
  const logs: Record<string, unknown>[] = [];
  const fuel = sepoliaFuel(ethPort, { address: SEP_ROOT, key: sepKey }, async (d) => { logs.push(d); });
  expect(await fuel(S1)).toMatchObject({ sent: 0.0007 });
  expect(sepSent).toEqual([{ kind: 'eth', signer: SEP_ROOT.toLowerCase(), to: S1, amount: 0.0007 }]);
  ethOf[SEP_ROOT.toLowerCase()] = 0.0006;
  ethOf[S1.toLowerCase()] = 0;
  expect(await fuel(S1)).toMatchObject({ skipped: 'sender-low' });
  expect(logs[0]).toMatchObject({ check: 'gas-top-up-skipped', trader: S1, rootEth: 0.0006 });
  const broken = sepoliaFuel({ ...ethPort, transfer: async () => { throw new Error('nonce too low'); } }, { address: SEP_ROOT, key: sepKey }, async (d) => { logs.push(d); });
  ethOf[SEP_ROOT.toLowerCase()] = 1;
  await expect(broken(S1)).resolves.toBeNull();
  expect(logs[1]).toMatchObject({ check: 'gas-top-up-failed', trader: S1 });
});

test('withdraw from Sepolia needs the user\'s Sepolia root (the first ETH desk start creates it)', async () => {
  ready(evmOwner, 'alice');
  const r = await withdraw(app(), evmOwner, { asset: 'eth', amount: 0.001 });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toMatch(/ETH desk/);
});

test('withdraw Sepolia tUSD (free balance only) and ETH (above a reserve) from the user\'s Sepolia root to the owner\'s address', async () => {
  ready(hederaOwner, 'bob');
  updateUser(dir, 'bob', { sepoliaRoot: SEP_ROOT });
  const a = app();
  const tooMuch = await withdraw(a, hederaOwner, { asset: 'tusd', network: 'sepolia', amount: 50.01 });
  expect(tooMuch.statusCode).toBe(400);
  expect(tooMuch.json().error).toMatch(/up to 50 tUSD/);
  const t = await withdraw(a, hederaOwner, { asset: 'tusd', network: 'sepolia', amount: 50 });
  expect(t.json()).toEqual({ asset: 'tusd', network: 'sepolia', amount: 50, to: hederaOwner.address, txId: '0xtusd' });
  const e = await withdraw(a, hederaOwner, { asset: 'eth', amount: 0.0096 });
  expect(e.statusCode).toBe(400);
  expect(e.json().error).toMatch(/up to 0\.0095 ETH.*keeps 0\.0005 ETH/);
  const ok = await withdraw(a, hederaOwner, { asset: 'eth', network: 'sepolia', amount: 0.0095 });
  expect(ok.json()).toEqual({ asset: 'eth', network: 'sepolia', amount: 0.0095, to: hederaOwner.address, txId: '0xeth' });
  expect(sepSent).toEqual([
    { kind: 'tusd', signer: SEP_ROOT.toLowerCase(), to: hederaOwner.address, amount: 50 },
    { kind: 'eth', signer: SEP_ROOT.toLowerCase(), to: hederaOwner.address, amount: 0.0095 },
  ]);
  expect(tusdSent).toEqual([]); // nothing left the Hedera root
  expect(recorded.map((r) => (r.entry as { data: { network: string; asset: string } }).data)).toMatchObject([{ asset: 'tusd', network: 'sepolia' }, { asset: 'eth', network: 'sepolia' }]);
});

test('networkBalances: free and allocated tUSD and the gas of each network\'s root; null before the Sepolia root exists', async () => {
  const u = ready(evmOwner, 'alice');
  const f = fundsService({
    chain, hbar: port, tokenAddress: TOKEN, sendTusd: async () => 'x', treeOf: () => tree, rootKey: () => rootKey, cacheMs: 0,
    sepolia: { chain: sepChain, eth: ethPort, tokenAddress: SEP_TOKEN, sendTusd: async () => 'x', root: (x) => (x.sepoliaRoot ? { address: x.sepoliaRoot as Hex, key: sepKey } : null) },
  });
  expect(await f.networkBalances(u, 'hedera')).toEqual({ tusdFree: 160, tusdAllocated: 90, gas: 10 });
  expect(await f.networkBalances(u, 'sepolia')).toBeNull();
  const v = updateUser(dir, 'alice', { sepoliaRoot: SEP_ROOT });
  expect(await f.networkBalances(v, 'sepolia')).toEqual({ tusdFree: 50, tusdAllocated: 30, gas: 0.01 });
});
