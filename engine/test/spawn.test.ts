import { PrivateKey } from '@hashgraph/sdk';
import { beforeEach, expect, test } from 'vitest';
import type { LogEntry } from '../src/messages/schema';
import { loadStack } from '../src/stack/load';
import { pruneTeam } from '../src/tree/prune';
import type { EngineCtx } from '../src/tree/ports';
import { initRoot, spawnTeam } from '../src/tree/spawn';
import { memoryStore } from '../src/tree/store';

const stackText = (team: string, limit = 300, venue = 'hedera') => `
team: ${team}
utility: { block: noop-utility, every: 5m, params: {} }
trader: { block: noop-trader, params: {}, prompt: go, maxTrade: 50 }
limit: ${limit}
venue: ${venue}
score: pnl
genome: { aggression: 0.5 }
`;

let calls: string[];
let logs: LogEntry[];
let records: Record<string, { text?: Record<string, string>; addr?: Record<number, string> }>;
let created: { parentKey: PrivateKey; hbar: number }[];
let ctx: EngineCtx;
let tokenList: { tokenId: string; balance: number }[];
let n: number;

beforeEach(() => {
  calls = []; logs = []; records = {}; created = []; tokenList = []; n = 100;
  const rootKey = PrivateKey.generateECDSA();
  ctx = {
    store: memoryStore(),
    rootName: 'hatchery.eth', rootAccountId: '0.0.1', rootKey,
    ensOwner: '0x0000000000000000000000000000000000000abc', apiUrl: 'http://api',
    hedera: {
      createChildAccount: async (parentKey, hbar) => {
        calls.push(`createChildAccount:${hbar}`); created.push({ parentKey, hbar });
        const key = PrivateKey.generateECDSA();
        return { accountId: `0.0.${++n}`, key, evmAddress: `0x${key.publicKey.toEvmAddress()}` as `0x${string}` };
      },
      createTopic: async (_k, memo) => { calls.push(`createTopic:${memo}`); return `0.0.${++n}`; },
      updateSubmitKey: async (t) => { calls.push(`updateSubmitKey:${t}`); return 'tx'; },
      postMessage: async (_t, _s, msg) => { calls.push(`postMessage:${(msg as { type?: string }).type ?? 'log'}`); return 'tx'; },
      setHbarAllowance: async (_o, _k, s, h) => { calls.push(`setHbarAllowance:${h}`); void s; return 'tx'; },
      sweepHbar: async () => { calls.push('sweepHbar'); return 'tx'; },
      drawHbar: async () => 'tx',
      payApproved: async () => 'tx',
      remainingAllowance: async () => 0,
      readMessages: async () => [],
      tokenBalances: async () => tokenList,
    },
    ens: {
      createSubname: async (p, l) => { calls.push(`ens.create:${l}.${p}`); return `${l}.${p}`; },
      setRecords: async (name, rec) => { calls.push(`ens.set:${name}`); records[name] = rec; },
      removeSubname: async (name) => { calls.push(`ens.remove:${name}`); },
    },
    identity: {
      registerAgent: async () => { calls.push('registerAgent'); return 42n; },
      linkEnsName: async () => { calls.push('linkEnsName'); },
      linkKey: (id) => `agent-registration[0xreg][${id}]`,
    },
    fleet: { addAgent: async (_a, _c) => { calls.push('fleet.add'); }, deactivate: async () => { calls.push('deactivate'); }, setCaps: async () => {} },
    log: async (e) => { logs.push(e); },
  };
});

const spawn = (team: string, limit?: number, venue?: string) => spawnTeam(loadStack(stackText(team, limit, venue)), ctx);

test('spawn rejects a duplicate live team before any call', async () => {
  await initRoot(ctx, 1000);
  await spawn('alpha');
  calls.length = 0;
  await expect(spawn('alpha')).rejects.toThrow(/exists/);
  expect(calls).toEqual([]);
});

test('spawn rejects a team over the remaining budget before any call', async () => {
  await initRoot(ctx, 500);
  await spawn('alpha', 300);
  calls.length = 0;
  await expect(spawn('beta', 300)).rejects.toThrow(/budget/);
  expect(calls).toEqual([]);
});

test('spawn sets the trader allowance equal to the stack limit and funds only the trader', async () => {
  await initRoot(ctx, 1000);
  calls.length = 0; created.length = 0;
  await spawn('alpha', 300);
  expect(calls).toContain('setHbarAllowance:300');
  expect(created.map((c) => c.hbar)).toEqual([0, 0, 2]);
});

test('child accounts are controlled by their parent: lead under root, utility and trader under the lead', async () => {
  await initRoot(ctx, 1000);
  created.length = 0;
  const lead = await spawn('alpha');
  expect(created[0]!.parentKey.toStringRaw()).toBe(ctx.rootKey.toStringRaw());
  const leadKey = ctx.store.keys.get(lead.name);
  expect(created[1]!.parentKey.toStringRaw()).toBe(leadKey.toStringRaw());
  expect(created[2]!.parentKey.toStringRaw()).toBe(leadKey.toStringRaw());
});

test('spawn writes hatchery.stack only on the team node', async () => {
  await initRoot(ctx, 1000);
  await spawn('alpha');
  expect(records['alpha.hatchery.eth']!.text!['hatchery.stack']).toContain('"team":"alpha"');
  expect(records['utility.alpha.hatchery.eth']!.text!['hatchery.stack']).toBeUndefined();
  expect(records['trader.alpha.hatchery.eth']!.text!['hatchery.stack']).toBeUndefined();
  expect(records['trader.alpha.hatchery.eth']!.text!.role).toBe('trader');
  expect(records['trader.alpha.hatchery.eth']!.addr![2147483944]).toMatch(/^0x/);
});

test('spawn registers the trader identity and logs a spawn entry with the stack hash', async () => {
  await initRoot(ctx, 1000);
  await spawn('alpha');
  expect(calls).toContain('registerAgent');
  const tree = ctx.store.load()!;
  expect(tree.nodes['trader.alpha.hatchery.eth']!.erc8004Id).toBe(42n);
  const e = logs.find((l) => l.kind === 'spawn')!;
  expect((e.data as { stackSha256: string }).stackSha256).toMatch(/^[0-9a-f]{64}$/);
});

test('only sepolia teams are added to the fleet', async () => {
  await initRoot(ctx, 1000);
  await spawn('alpha');
  expect(calls).not.toContain('fleet.add');
  await spawn('beta', 100, 'sepolia');
  expect(calls).toContain('fleet.add');
});

test('prune deactivates fleet before zeroing allowance and sweeping', async () => {
  await initRoot(ctx, 1000);
  await spawn('beta', 100, 'sepolia');
  calls.length = 0;
  await pruneTeam('beta', ctx);
  const order = calls.filter((c) => ['deactivate', 'setHbarAllowance:0', 'postMessage:exit', 'sweepHbar'].includes(c));
  expect(order).toEqual(['deactivate', 'setHbarAllowance:0', 'postMessage:exit', 'sweepHbar']);
});

test('prune logs leftover token balances', async () => {
  await initRoot(ctx, 1000);
  await spawn('alpha');
  tokenList = [{ tokenId: '0.0.5', balance: 12 }];
  await pruneTeam('alpha', ctx);
  const e = logs.find((l) => l.kind === 'prune')!;
  expect((e.data as { tokens: unknown }).tokens).toEqual([{ tokenId: '0.0.5', balance: 12 }]);
});

test('prune removes the three names, marks the team pruned and frees the label and budget', async () => {
  await initRoot(ctx, 300);
  await spawn('alpha', 300);
  await pruneTeam('alpha', ctx);
  for (const x of ['trader.alpha.hatchery.eth', 'utility.alpha.hatchery.eth', 'alpha.hatchery.eth']) expect(calls).toContain(`ens.remove:${x}`);
  const tree = ctx.store.load()!;
  expect(Object.values(tree.nodes).filter((x) => x.team === 'alpha').every((x) => x.status === 'pruned')).toBe(true);
  await expect(spawn('alpha', 300)).resolves.toBeDefined(); // label and budget are free again
});

test('pruning an unknown or already pruned team fails', async () => {
  await initRoot(ctx, 1000);
  await expect(pruneTeam('ghost', ctx)).rejects.toThrow(/no live team/);
  await spawn('alpha');
  await pruneTeam('alpha', ctx);
  await expect(pruneTeam('alpha', ctx)).rejects.toThrow(/no live team/);
});
