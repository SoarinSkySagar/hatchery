import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { createApi } from '../src/api/server';
import { registerPlatform, type PlatformApiOptions } from '../src/api/platform';
import { Auth } from '../src/platform/auth';
import { reserve, updateUser, userDir, type Owner } from '../src/platform/registry';
import { initUserRoot } from '../src/tree/spawn';
import { fileStore } from '../src/tree/store';
import { makeEnv } from './fakes';

const SECRET = 's3cret';
const wallet = privateKeyToAccount(generatePrivateKey());
const addr = wallet.address.toLowerCase();
let dir: string;
let app: ReturnType<typeof Fastify>;
let signups: { owner: Owner; username: string }[];

const mirror = (async (url: string) => {
  const a = url.split('/').pop()!.toLowerCase();
  return a === addr ? new Response(JSON.stringify({ account: '0.0.8008' })) : new Response('{}', { status: 404 });
}) as unknown as typeof fetch;

const ORIGIN = 'https://hatchery.example';
const build = (base = Fastify(), extra: Partial<PlatformApiOptions> = {}) => {
  registerPlatform(base, {
    dir,
    auth: new Auth({ secret: SECRET, fetch: mirror, origins: [ORIGIN, 'https://x.example'] }),
    signup: async (owner, username) => {
      signups.push({ owner, username });
      const r = reserve(dir, owner, username, 'hatchery.eth');
      return r.ok ? { code: 202, body: { username, status: 'claiming' } } : { code: r.code, body: { error: r.error } };
    },
    cacheSeconds: 0.001,
    readerDeps: { readRecent: async () => [], remainingAllowance: async () => 0, sepoliaSpentToday: async () => 0 },
    ...extra,
  });
  return base;
};

beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-papi-`);
  signups = [];
  app = build();
});

const site = { origin: ORIGIN };
const nonceOf = async (kind: 'evm' | 'hedera' = 'evm', w = wallet, a = app) => (await a.inject({ url: `/api/auth/nonce?address=${w.address}&kind=${kind}`, headers: site })).json() as { nonce: string; message: string };
const signIn = async (kind: 'evm' | 'hedera' = 'evm') => {
  const n = await nonceOf(kind);
  const signature = await wallet.signMessage({ message: n.message });
  return app.inject({ method: 'POST', url: '/api/auth/verify', headers: site, payload: { message: n.message, signature } });
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

test('nonce: an EIP-4361 message for the calling site; bad input is 400; another origin is 403', async () => {
  const r = await app.inject({ url: `/api/auth/nonce?address=${wallet.address}&kind=evm`, headers: site });
  expect(r.statusCode).toBe(200);
  expect(r.json().message).toMatch(new RegExp(`^hatchery\\.example wants you to sign in with your Ethereum account:\\n${wallet.address}\\n\\nSign in to Hatchery\\n\\nURI: https://hatchery\\.example\\nVersion: 1\\nChain ID: 11155111\\nNonce: ${r.json().nonce}\\nIssued At: `));
  expect((await app.inject({ url: '/api/auth/nonce?address=nope&kind=evm', headers: site })).statusCode).toBe(400);
  expect((await app.inject({ url: `/api/auth/nonce?address=${wallet.address}&kind=btc`, headers: site })).statusCode).toBe(400);
  expect((await app.inject({ url: `/api/auth/nonce?address=${wallet.address}&kind=evm`, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
  expect((await app.inject(`/api/auth/nonce?address=${wallet.address}&kind=evm`)).statusCode).toBe(403); // no Origin
});

test('verify: a good signature gives a token and no username yet; a bad one is 401', async () => {
  const r = await signIn();
  expect(r.statusCode).toBe(200);
  expect(r.json()).toMatchObject({ address: addr, kind: 'evm', username: null, token: expect.any(String) });
  const n = await nonceOf();
  const other = privateKeyToAccount(generatePrivateKey());
  const bad = await app.inject({ method: 'POST', url: '/api/auth/verify', headers: site, payload: { message: n.message, signature: await other.signMessage({ message: n.message }) } });
  expect(bad.statusCode).toBe(401);
});

test('verify from another origin than the one that asked is 401', async () => {
  const n = await nonceOf();
  const signature = await wallet.signMessage({ message: n.message });
  const r = await app.inject({ method: 'POST', url: '/api/auth/verify', headers: { origin: 'https://x.example' }, payload: { message: n.message, signature } });
  expect(r.statusCode).toBe(401);
});

test('verify on hedera returns the account id; an address without one is 400', async () => {
  const r = await signIn('hedera');
  expect(r.json()).toMatchObject({ kind: 'hedera', accountId: '0.0.8008' });
  const stranger = privateKeyToAccount(generatePrivateKey());
  const n = await nonceOf('hedera', stranger);
  const bad = await app.inject({ method: 'POST', url: '/api/auth/verify', headers: site, payload: { message: n.message, signature: await stranger.signMessage({ message: n.message }) } });
  expect(bad.statusCode).toBe(400);
});

test('per-IP rate limits: nonce 20/min, verify 10/min, signup 3/hour; 429 past them, other IPs unaffected', async () => {
  let clock = 1_000_000;
  const a = build(Fastify(), { now: () => clock });
  const from = (ip: string) => ({ remoteAddress: ip, headers: site });
  const nonce = (ip: string) => a.inject({ url: `/api/auth/nonce?address=${wallet.address}&kind=evm`, ...from(ip) });
  for (let i = 0; i < 20; i++) expect((await nonce('10.0.0.1')).statusCode).toBe(200);
  const over = await nonce('10.0.0.1');
  expect(over.statusCode).toBe(429);
  expect(over.json().error).toMatch(/too many/i);
  expect((await nonce('10.0.0.2')).statusCode).toBe(200);
  clock += 60_000;
  expect((await nonce('10.0.0.1')).statusCode).toBe(200); // a new window

  const verify = (ip: string) => a.inject({ method: 'POST', url: '/api/auth/verify', payload: {}, ...from(ip) });
  for (let i = 0; i < 10; i++) expect((await verify('10.0.0.3')).statusCode).toBe(400);
  expect((await verify('10.0.0.3')).statusCode).toBe(429);

  const n = await nonceOf('evm', wallet, a);
  const { token } = (await a.inject({ method: 'POST', url: '/api/auth/verify', headers: site, payload: { message: n.message, signature: await wallet.signMessage({ message: n.message }) } })).json();
  const signup = (ip: string) => a.inject({ method: 'POST', url: '/api/signup', remoteAddress: ip, headers: bearer(token), payload: { username: 'No!' } });
  for (let i = 0; i < 3; i++) expect((await signup('10.0.0.4')).statusCode).toBe(400);
  expect((await signup('10.0.0.4')).statusCode).toBe(429);
  clock += 59 * 60_000;
  expect((await signup('10.0.0.4')).statusCode).toBe(429);
  clock += 60_000;
  expect((await signup('10.0.0.4')).statusCode).toBe(400);
});

test('behind a proxy (trustProxy) the client IP comes from X-Forwarded-For; without it the header is ignored', async () => {
  const nonce = (a: ReturnType<typeof Fastify>, xff: string) => a.inject({ url: `/api/auth/nonce?address=${wallet.address}&kind=evm`, headers: { ...site, 'x-forwarded-for': xff } });
  const proxied = build(Fastify({ trustProxy: true }));
  for (let i = 0; i < 20; i++) expect((await nonce(proxied, '203.0.113.1')).statusCode).toBe(200);
  expect((await nonce(proxied, '203.0.113.1')).statusCode).toBe(429);
  expect((await nonce(proxied, '203.0.113.2')).statusCode).toBe(200);
  const direct = build(Fastify());
  for (let i = 0; i < 20; i++) expect((await nonce(direct, `203.0.113.${i}`)).statusCode).toBe(200);
  expect((await nonce(direct, '203.0.113.99')).statusCode).toBe(429); // one client: the spoofed header changes nothing
  // createApi passes the switch to Fastify (TRUST_PROXY in the platform script)
  for (const trustProxy of [true, false]) {
    const api = createApi({ dataDir: mkdtempSync(`${tmpdir()}/hatchery-legacy-`), rootAccountId: '0.0.1', apiUrl: 'http://api', trustProxy });
    api.get('/ip', async (req) => ({ ip: req.ip }));
    expect((await api.inject({ url: '/ip', headers: { 'x-forwarded-for': '198.51.100.7' } })).json().ip).toBe(trustProxy ? '198.51.100.7' : '127.0.0.1');
  }
});

test('me needs a valid token', async () => {
  expect((await app.inject('/api/me')).statusCode).toBe(401);
  expect((await app.inject({ url: '/api/me', headers: bearer('forged.token') })).statusCode).toBe(401);
  const { token } = (await signIn()).json();
  expect((await app.inject({ url: '/api/me', headers: bearer(token) })).json()).toEqual({ address: addr, kind: 'evm', username: null });
});

test('signup needs a token, passes the signed-in owner, and me then shows the username and status', async () => {
  expect((await app.inject({ method: 'POST', url: '/api/signup', payload: { username: 'alice' } })).statusCode).toBe(401);
  const { token } = (await signIn('hedera')).json();
  const r = await app.inject({ method: 'POST', url: '/api/signup', headers: bearer(token), payload: { username: 'alice' } });
  expect(r.statusCode).toBe(202);
  expect(r.json()).toEqual({ username: 'alice', status: 'claiming' });
  expect(signups).toEqual([{ owner: { kind: 'hedera', address: addr, accountId: '0.0.8008' }, username: 'alice' }]);
  expect((await app.inject({ url: '/api/me', headers: bearer(token) })).json()).toEqual({ address: addr, kind: 'hedera', accountId: '0.0.8008', username: 'alice', status: 'claiming', visibility: 'public' });
  // the next sign-in already knows the username
  expect((await signIn('hedera')).json().username).toBe('alice');
  updateUser(dir, 'alice', { status: 'failed', error: 'boom' });
  expect((await app.inject({ url: '/api/me', headers: bearer(token) })).json()).toMatchObject({ status: 'failed', error: 'boom' });
});

test('signup errors pass through: 400 invalid, 409 taken', async () => {
  const { token } = (await signIn()).json();
  expect((await app.inject({ method: 'POST', url: '/api/signup', headers: bearer(token), payload: { username: 'No!' } })).statusCode).toBe(400);
  expect((await app.inject({ method: 'POST', url: '/api/signup', headers: bearer(token), payload: {} })).statusCode).toBe(400);
  reserve(dir, { kind: 'evm', address: '0x0000000000000000000000000000000000000001' }, 'taken', 'hatchery.eth');
  const r = await app.inject({ method: 'POST', url: '/api/signup', headers: bearer(token), payload: { username: 'taken' } });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe('username taken');
});

test('users/:username is public, 404 when unknown', async () => {
  reserve(dir, { kind: 'evm', address: addr }, 'alice', 'hatchery.eth', 77);
  updateUser(dir, 'alice', { rootAccountId: '0.0.5', funded: true });
  expect((await app.inject('/api/users/alice')).json()).toEqual({ username: 'alice', rootName: 'alice.hatchery.eth', status: 'claiming', owner: { kind: 'evm', address: addr }, createdAt: 77 });
  expect((await app.inject('/api/users/nobody')).statusCode).toBe(404);
  expect((await app.inject('/api/users/..%2F..%2Fetc')).statusCode).toBe(404);
});

describe_ready();
function describe_ready() {
  const ready = async (name: string) => {
    expect(reserve(dir, { kind: 'evm', address: privateKeyToAccount(generatePrivateKey()).address }, name, 'hatchery.eth')).toMatchObject({ ok: true });
    const e = makeEnv();
    e.ctx.store = fileStore(userDir(dir, name));
    e.ctx.rootName = `${name}.hatchery.eth`;
    e.ctx.rootAccountId = '0.0.4242';
    await initUserRoot(e.ctx, 300);
    // one decision in epoch 0 of the user's journal
    const { Journal } = await import('../src/proofs/journal');
    new Journal(`${userDir(dir, name)}/journal`).append(0, { agent: `${name}.hatchery.eth`, kind: 'spawn', data: { x: 1 }, ts: 1, txId: 'tx-1' });
    return e;
  };

  test('a user tree is 404 until ready, then its snapshot, leaves and proofs are served', async () => {
    await ready('alice');
    expect((await app.inject('/api/u/alice/snapshot')).statusCode).toBe(404);
    expect((await app.inject('/api/u/alice/epochs/0/leaves')).statusCode).toBe(404);
    expect((await app.inject('/api/u/alice/proofs/e0-0')).statusCode).toBe(404);
    updateUser(dir, 'alice', { status: 'ready', rootAccountId: '0.0.4242' });

    const snap = await app.inject('/api/u/alice/snapshot');
    expect(snap.statusCode).toBe(200);
    expect(snap.json().rootName).toBe('alice.hatchery.eth');
    expect(snap.json().agents.map((a: { name: string }) => a.name)).toContain('elder.alice.hatchery.eth');

    const leaves = (await app.inject('/api/u/alice/epochs/0/leaves')).json();
    expect(leaves).toEqual([{ id: 'e0-0', agent: 'alice.hatchery.eth', kind: 'spawn', ts: 1, txId: 'tx-1' }]);
    const proof = (await app.inject('/api/u/alice/proofs/e0-0')).json();
    expect(proof).toMatchObject({ leafId: 'e0-0', epoch: 0, sealed: false, proof: [] });
    expect((await app.inject('/api/u/alice/proofs/bad')).statusCode).toBe(400);
    expect((await app.inject('/api/u/alice/epochs/x/leaves')).statusCode).toBe(400);
    expect((await app.inject('/api/u/nobody/snapshot')).statusCode).toBe(404);
  });

  test('each user has their own tree', async () => {
    await ready('alice');
    await ready('bob');
    updateUser(dir, 'alice', { status: 'ready', rootAccountId: '0.0.4242' });
    updateUser(dir, 'bob', { status: 'ready', rootAccountId: '0.0.4243' });
    expect((await app.inject('/api/u/alice/snapshot')).json().rootName).toBe('alice.hatchery.eth');
    expect((await app.inject('/api/u/bob/snapshot')).json().rootName).toBe('bob.hatchery.eth');
  });
}

describe_cors();
function describe_cors() {
  let full: ReturnType<typeof createApi>;
  beforeAll(() => {
    dir = mkdtempSync(`${tmpdir()}/hatchery-papi-cors-`);
    full = createApi({ dataDir: mkdtempSync(`${tmpdir()}/hatchery-legacy-`), rootAccountId: '0.0.1', apiUrl: 'http://api', cacheSeconds: 0 });
    build(full);
  });

  test('alongside the legacy API: auth and signup POSTs are allowed from the allowed origins, with the authorization header', async () => {
    const pre = await full.inject({ method: 'OPTIONS', url: '/api/signup', headers: { origin: 'https://hatchery.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('https://hatchery.example');
    expect(String(pre.headers['access-control-allow-headers'])).toMatch(/authorization/);
    expect(String(pre.headers['access-control-allow-methods'])).toMatch(/POST/);
    const v = await full.inject({ method: 'POST', url: '/api/auth/verify', headers: { origin: 'https://hatchery.example' }, payload: {} });
    expect(v.headers['access-control-allow-origin']).toBe('https://hatchery.example');
    const g = await full.inject({ url: '/api/users/x', headers: { origin: 'https://hatchery.example' } });
    expect(g.headers['access-control-allow-origin']).toBe('*');
    // the legacy action routes keep their origin rule
    const act = await full.inject({ method: 'POST', url: '/api/actions/epoch', headers: { origin: 'https://evil.example' } });
    expect(act.headers['access-control-allow-origin']).toBe('null');
    // another site gets no CORS grant for the sign-in and signup routes (reads stay public)
    const evil = await full.inject({ method: 'OPTIONS', url: '/api/auth/verify', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(evil.headers['access-control-allow-origin']).toBe('null');
    expect((await full.inject({ url: '/api/auth/nonce?kind=evm', headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBe('null');
    expect((await full.inject({ url: '/api/users/x', headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBe('*');
  });

  test('a standalone platform app answers the preflight too', async () => {
    const solo = build(Fastify());
    const pre = await solo.inject({ method: 'OPTIONS', url: '/api/auth/verify', headers: { origin: 'https://x.example', 'access-control-request-method': 'POST' } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('https://x.example');
  });
}
