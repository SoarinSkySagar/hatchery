import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { beforeEach, expect, test } from 'vitest';
import { registerPlatform, type PlatformApiOptions } from '../src/api/platform';
import { custom } from 'viem';
import type { EnsReader } from '../src/api/ensSearch';
import { createEnsReader } from '../src/ens/ensAdapter';
import { Auth, makeToken } from '../src/platform/auth';
import { reserve, updateUser, userDir, type Owner } from '../src/platform/registry';
import { fileStore } from '../src/tree/store';
import type { AgentNode, Role, Tree } from '../src/tree/types';

const SECRET = 's3cret';
const P = 'hatchery.eth';
let dir: string;
let clock: number;
let ensCalls: string[];
let ensDown: boolean;

const owners: Record<string, Owner> = {
  alice: { kind: 'evm', address: '0x00000000000000000000000000000000000a11ce' },
  bob: { kind: 'evm', address: '0x0000000000000000000000000000000000000b0b' },
  carol: { kind: 'evm', address: '0x00000000000000000000000000000000000ca201' },
  dave: { kind: 'evm', address: '0x0000000000000000000000000000000000000da7' },
  erin: { kind: 'evm', address: '0x00000000000000000000000000000000000e5115' },
};
const tokenOf = (u: string) => makeToken({ a: owners[u]!.address, k: 'evm', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
const bearer = (u: string) => ({ authorization: `Bearer ${tokenOf(u)}` });

const node = (name: string, role: Role, parent: string | null, extra: Partial<AgentNode> = {}): AgentNode => ({
  name, label: name.split('.')[0]!, role, parent, hederaAccountId: '0.0.1', evmAddress: '0x0000000000000000000000000000000000000001',
  topics: { log: '0.0.2' }, status: 'active', limit: 0, fitness: 0, strikes: 0, generation: 0, genome: {}, ...extra,
});

function treeOf(username: string, extra: AgentNode[] = []): Tree {
  const r = `${username}.${P}`;
  const d = `hbar-desk.${r}`;
  const nodes = [
    node(r, 'root', null),
    node(`elder.${r}`, 'elder', r),
    node(d, 'desk', r, { rep: 1.2, venue: 'hedera', team: 'hbar-desk' }),
    node(`intel.${d}`, 'intel', d, { venue: 'hedera' }),
    node(`news.intel.${d}`, 'researcher', `intel.${d}`, { topic: 'news', generation: 2 }),
    node(`spot.${d}`, 'trader', d, { instrument: 'spot', venue: 'hedera', rep: 0.9 }),
    node(`perps.${d}`, 'trader', d, { instrument: 'perps', venue: 'hedera', status: 'pruned' }),
    ...extra,
  ];
  return { root: r, nodes: Object.fromEntries(nodes.map((n) => [n.name, n])), commonsTopic: '0.0.3', epoch: 4, budget: 0 };
}

function addUser(username: string, opts: { ready?: boolean; tree?: Tree | null; visibility?: 'public' | 'private' } = {}) {
  expect(reserve(dir, owners[username]!, username, P)).toMatchObject({ ok: true });
  if (opts.ready !== false) updateUser(dir, username, { status: 'ready', rootAccountId: '0.0.4242' });
  if (opts.visibility) updateUser(dir, username, { visibility: opts.visibility });
  const t = opts.tree === undefined ? treeOf(username) : opts.tree;
  if (t) fileStore(userDir(dir, username)).save(t);
}

const records: Record<string, Record<string, string>> = {
  [`spot.hbar-desk.alice.${P}`]: { 'hatchery.kind': 'trader', role: 'trader', parent: `hbar-desk.alice.${P}`, 'hatchery.rep': '0.900', 'hatchery.desk': 'hbar-desk', status: 'active', limit: '25', description: 'Hatchery trader agent of team hbar-desk' },
};
const reader: EnsReader = {
  getText: async (name, key) => {
    ensCalls.push(`${name}#${key}`);
    if (ensDown) throw new Error('fetch failed https://sepolia.example/v2/SECRETKEY');
    return records[name]?.[key] ?? null;
  },
  getAddr: async (name, coin) => {
    ensCalls.push(`${name}@${coin}`);
    if (ensDown) throw new Error('fetch failed https://sepolia.example/v2/SECRETKEY');
    return name === `spot.hbar-desk.alice.${P}` && coin === 60 ? '0x00000000000000000000000000000000000005e9' : null;
  },
};

const build = (extra: Partial<PlatformApiOptions> = {}) => {
  const app = Fastify();
  registerPlatform(app, {
    dir,
    auth: new Auth({ secret: SECRET, origins: ['https://hatchery.example'] }),
    signup: async () => ({ code: 500, body: {} }),
    cacheSeconds: 0,
    readerDeps: { readRecent: async () => [], remainingAllowance: async () => 0, sepoliaSpentToday: async () => 0 },
    now: () => clock,
    ensReader: reader,
    platformName: P,
    ...extra,
  });
  return app;
};
let app: ReturnType<typeof build>;

beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/hatchery-ens-`);
  clock = 1_000_000;
  ensCalls = [];
  ensDown = false;
  app = build();
});

// ---- visibility ----

test('visibility: public by default (also for records written before the field), /api/me shows it', async () => {
  addUser('alice');
  expect((await app.inject({ url: '/api/me', headers: bearer('alice') })).json()).toMatchObject({ username: 'alice', visibility: 'public' });
  expect((await app.inject('/api/users/alice')).statusCode).toBe(200);
  expect((await app.inject('/api/u/alice/snapshot')).statusCode).toBe(200);
});

test('POST /api/me/visibility: needs a token and a tree, takes public or private, owner only', async () => {
  addUser('alice');
  expect((await app.inject({ method: 'POST', url: '/api/me/visibility', payload: { visibility: 'private' } })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url: '/api/me/visibility', headers: bearer('alice'), payload: { visibility: 'hidden' } })).statusCode).toBe(400);
  expect((await app.inject({ method: 'POST', url: '/api/me/visibility', headers: bearer('bob'), payload: { visibility: 'private' } })).statusCode).toBe(403);
  const r = await app.inject({ method: 'POST', url: '/api/me/visibility', headers: bearer('alice'), payload: { visibility: 'private' } });
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({ username: 'alice', visibility: 'private' });
  expect((await app.inject({ url: '/api/me', headers: bearer('alice') })).json().visibility).toBe('private');
  await app.inject({ method: 'POST', url: '/api/me/visibility', headers: bearer('alice'), payload: { visibility: 'public' } });
  expect((await app.inject('/api/users/alice')).statusCode).toBe(200);
});

test('a private tree is 404 for everyone but its owner, exactly like an unknown user', async () => {
  app = build({ funds: { funds: async () => ({ ok: true }), withdraw: async () => ({ code: 200, body: {} }) } as never });
  addUser('alice', { visibility: 'private' });
  addUser('bob');
  for (const path of ['/api/users/%s', '/api/u/%s/snapshot', '/api/u/%s/epochs/0/leaves', '/api/u/%s/proofs/e0-0', '/api/u/%s/funds']) {
    const priv = await app.inject(path.replace('%s', 'alice'));
    const unknown = await app.inject(path.replace('%s', 'nobody'));
    expect(priv.statusCode, path).toBe(404);
    expect(priv.body, path).toBe(unknown.body);
    expect((await app.inject({ url: path.replace('%s', 'alice'), headers: bearer('bob') })).statusCode, path).toBe(404);
  }
  expect((await app.inject({ url: '/api/users/alice', headers: bearer('alice') })).statusCode).toBe(200);
  expect((await app.inject({ url: '/api/u/alice/snapshot', headers: bearer('alice') })).statusCode).toBe(200);
  expect((await app.inject({ url: '/api/u/alice/epochs/0/leaves', headers: bearer('alice') })).statusCode).toBe(200);
  expect((await app.inject({ url: '/api/u/alice/funds', headers: bearer('alice') })).statusCode).toBe(200);
});

// ---- search ----

const search = (q: string, headers: Record<string, string> = {}) => app.inject({ url: `/api/ens/search?q=${encodeURIComponent(q)}`, headers });

test('search: substring over every ready public tree, best matches first, private and unready trees never', async () => {
  addUser('alice');
  addUser('bob');
  addUser('carol', { visibility: 'private' });
  addUser('dave', { ready: false });
  const r = await search('desk');
  expect(r.statusCode).toBe(200);
  const names = r.json().results.map((x: { name: string }) => x.name);
  expect(names.every((n: string) => /\.(alice|bob)\.hatchery\.eth$/.test(n))).toBe(true);
  // all substrings here: ties by depth, then name
  expect(names.slice(0, 2)).toEqual([`hbar-desk.alice.${P}`, `hbar-desk.bob.${P}`]);
  expect(names).toContain(`news.intel.hbar-desk.alice.${P}`);
  expect(names).not.toContain(`hbar-desk.carol.${P}`);
  expect(names).not.toContain(`hbar-desk.dave.${P}`);
  expect(r.json().truncated).toBe(false);
  expect(r.json().results[0]).toEqual({ name: `hbar-desk.alice.${P}`, username: 'alice', role: 'desk', label: 'hbar-desk', status: 'active', depth: 1 });

  // exact name first, then names starting with q
  const exact = (await search(`spot.hbar-desk.bob.${P}`)).json().results;
  expect(exact.map((x: { name: string }) => x.name)).toEqual([`spot.hbar-desk.bob.${P}`]);
  const starts = (await search('bob.hatchery')).json().results.map((x: { name: string }) => x.name);
  expect(starts[0]).toBe(`bob.${P}`);
  expect(starts.length).toBe(7);
  // the root names are found; case does not matter
  expect((await search('ALICE.HATCHERY.ETH')).json().results[0]).toMatchObject({ name: `alice.${P}`, role: 'root', depth: 0, username: 'alice' });
  // the owner of a private tree finds it when signed in
  expect((await search('carol', bearer('carol'))).json().results.length).toBe(7);
  expect((await search('carol')).json().results).toEqual([]);
});

test('search: at most 50 results, with truncated', async () => {
  const many = Array.from({ length: 60 }, (_, i) => node(`r${String(i).padStart(2, '0')}.intel.hbar-desk.erin.${P}`, 'researcher', `intel.hbar-desk.erin.${P}`));
  addUser('erin', { tree: treeOf('erin', many) });
  const r = (await search('intel')).json();
  expect(r.results.length).toBe(50);
  expect(r.truncated).toBe(true);
  expect(r.results[0].name).toBe(`intel.hbar-desk.erin.${P}`); // its label starts with q
});

test('search: q is 2-100 characters of a-z 0-9 . -', async () => {
  for (const q of ['', 'a', 'x'.repeat(101), 'a b', 'desk$', 'ä']) expect((await search(q)).statusCode, q).toBe(400);
  expect((await app.inject('/api/ens/search')).statusCode).toBe(400);
  expect((await search('ab')).statusCode).toBe(200);
});

test('search: trees are cached for 30 s, but a tree made private disappears at once', async () => {
  addUser('alice');
  expect((await search('newbie')).json().results).toEqual([]);
  fileStore(userDir(dir, 'alice')).save(treeOf('alice', [node(`newbie.hbar-desk.alice.${P}`, 'trader', `hbar-desk.alice.${P}`)]));
  expect((await search('newbie')).json().results).toEqual([]);
  clock += 31_000;
  expect((await search('newbie')).json().results.length).toBe(1);
  updateUser(dir, 'alice', { visibility: 'private' });
  expect((await search('newbie')).json().results).toEqual([]);
});

test('search and name lookups are rate limited per IP', async () => {
  addUser('alice');
  const a = build({ rateLimits: { search: [3, 60_000] } });
  for (let i = 0; i < 3; i++) expect((await a.inject({ url: '/api/ens/search?q=alice', remoteAddress: '10.0.0.1' })).statusCode).toBe(200);
  expect((await a.inject({ url: '/api/ens/search?q=alice', remoteAddress: '10.0.0.1' })).statusCode).toBe(429);
  expect((await a.inject({ url: `/api/ens/name/alice.${P}`, remoteAddress: '10.0.0.1' })).statusCode).toBe(429);
  expect((await a.inject({ url: '/api/ens/search?q=alice', remoteAddress: '10.0.0.2' })).statusCode).toBe(200);
});

// ---- one name ----

const byName = (name: string, headers: Record<string, string> = {}) => app.inject({ url: `/api/ens/name/${encodeURIComponent(name)}`, headers });

test('name: must end with the platform name; the username is the label before it; else 400 or 404', async () => {
  addUser('alice');
  addUser('carol', { visibility: 'private' });
  for (const n of ['hatchery.eth', 'alice.other.eth', 'alicehatchery.eth', 'a..hatchery.eth', 'Al ice.hatchery.eth']) expect((await byName(n)).statusCode, n).toBe(400);
  expect((await byName(`nobody.${P}`)).statusCode).toBe(404);
  expect((await byName(`ghost.alice.${P}`)).statusCode).toBe(404);
  const priv = await byName(`carol.${P}`);
  expect(priv.statusCode).toBe(404);
  expect(priv.body).toBe((await byName(`nobody.${P}`)).body);
  expect((await byName(`carol.${P}`, bearer('carol'))).statusCode).toBe(200);
});

test('name: a nested name gives the node, its whole subtree (active and retired), ENS records and the ENS app link', async () => {
  addUser('alice');
  const desk = `hbar-desk.alice.${P}`;
  const r = await byName(desk);
  expect(r.statusCode).toBe(200);
  const j = r.json();
  expect(j).toMatchObject({ name: desk, username: 'alice', rootName: `alice.${P}`, ensAppUrl: `https://sepolia.app.ens.domains/${desk}`, truncated: false });
  expect(j.node).toEqual({ name: desk, label: 'hbar-desk', role: 'desk', status: 'active', rep: 1.2, depth: 1, parent: `alice.${P}`, venue: 'hedera', generation: 0 });
  expect(j.subtree.map((n: { name: string }) => n.name).sort()).toEqual([desk, `intel.${desk}`, `news.intel.${desk}`, `perps.${desk}`, `spot.${desk}`].sort());
  expect(j.subtree[0].name).toBe(desk);
  expect(j.subtree.find((n: { name: string }) => n.name === `perps.${desk}`)).toMatchObject({ status: 'pruned', instrument: 'perps', depth: 2 });
  expect(j.subtree.find((n: { name: string }) => n.name === `news.intel.${desk}`)).toMatchObject({ topic: 'news', generation: 2, depth: 3 });
  expect(j.ens).toEqual({ records: {} });

  const spot = (await byName(`spot.${desk}`)).json();
  expect(spot.subtree.length).toBe(1);
  expect(spot.ens).toEqual({ records: records[`spot.${desk}`], addr60: '0x00000000000000000000000000000000000005e9' });
  // the root name is the whole tree
  const root = (await byName(`alice.${P}`)).json();
  expect(root.node).toMatchObject({ role: 'root', depth: 0, parent: null });
  expect(root.subtree.length).toBe(7);
});

test('name: the subtree is capped at 300', async () => {
  const many = Array.from({ length: 320 }, (_, i) => node(`r${i}.intel.hbar-desk.erin.${P}`, 'researcher', `intel.hbar-desk.erin.${P}`));
  addUser('erin', { tree: treeOf('erin', many) });
  const j = (await byName(`erin.${P}`)).json();
  expect(j.subtree.length).toBe(300);
  expect(j.truncated).toBe(true);
  expect(j.subtree[0].name).toBe(`erin.${P}`);
});

test('name: ENS records are cached 60 s; a failed read gives ens null and a plain error, never the raw one', async () => {
  addUser('alice');
  const spot = `spot.hbar-desk.alice.${P}`;
  await byName(spot);
  const first = ensCalls.length;
  expect(first).toBeGreaterThan(0);
  await byName(spot);
  expect(ensCalls.length).toBe(first);
  clock += 61_000;
  ensDown = true;
  const r = await byName(spot);
  expect(r.statusCode).toBe(200);
  expect(r.json().ens).toBeNull();
  expect(r.json().ensError).toBe('could not read ENS right now');
  expect(r.body).not.toMatch(/SECRETKEY|sepolia\.example/);
  expect(r.json().node.name).toBe(spot);
  // a failure is not cached: the next read tries again
  ensDown = false;
  expect((await byName(spot)).json().ens.records.role).toBe('trader');
});

test('the live reader (createEnsReader) surfaces RPC failures instead of reading them as empty records', async () => {
  const down = createEnsReader({ rpcUrl: 'http://unused.invalid', transport: custom({ request: async () => { throw new Error('rpc down'); } }) });
  await expect(down.getText(`alice.${P}`, 'role')).rejects.toThrow();
  await expect(down.getAddr(`alice.${P}`, 60)).rejects.toThrow();
});

test('the ENS routes are public reads (CORS for any origin)', async () => {
  addUser('alice');
  const r = await app.inject({ url: '/api/ens/search?q=alice', headers: { origin: 'https://elsewhere.example' } });
  expect(r.headers['access-control-allow-origin']).toBe('*');
  const pre = await app.inject({ method: 'OPTIONS', url: '/api/ens/search?q=alice', headers: { origin: 'https://hatchery.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
  expect(pre.statusCode).toBe(204);
});
