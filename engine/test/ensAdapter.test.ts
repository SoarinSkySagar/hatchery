import { readFileSync } from 'node:fs';
import { custom, decodeFunctionData, encodeAbiParameters, encodeFunctionResult, getAddress, keccak256, parseTransaction, recoverTransactionAddress, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeEach, expect, test } from 'vitest';
import { createEnsAdapter, ETH_REGISTRY, FACTORY, recordCalls } from '../src/ens/ensAdapter';

process.env.SEPOLIA_MIN_PRIORITY_GWEI = '1.5'; // the default floor, whatever a local .env says

const abi = (n: string) => JSON.parse(readFileSync(new URL(`../abi/${n}.json`, import.meta.url), 'utf8'));
const regAbi = abi('UserRegistryImpl');
const resolverAbi = abi('PermissionedResolverImpl');
const factoryAbi = abi('VerifiableFactory');

const RESOLVER = '0xb597a48f4ca6a95c9c025e0dc01f7fa1b8603131';
const HATCH_REG = '0x0aee0e0c584e9a47ced251846a004a92eea17a99';
const PLATFORM = '0x77be51127025b4247d48ced62dedde357315f79c' as const;
const ZERO = '0x0000000000000000000000000000000000000000';

interface Label { owner: string; sub: string; resolver: string; expiry: bigint }
type Tx = { from: string; to: string; fn: string; args: readonly unknown[]; nonce: number; hash: Hex; inner?: string[]; priority?: bigint; maxFee?: bigint };

/** A fake Sepolia behind an EIP-1193 transport: the ENSv2 registries, the factory and the resolver, one call per tx. */
function fakeSepolia(opts: { autoMine?: boolean } = {}) {
  const registries = new Map<string, Map<string, Label>>();
  registries.set(ETH_REGISTRY, new Map([['hatchery', { owner: PLATFORM, sub: HATCH_REG, resolver: RESOLVER, expiry: 1827880512n }]]));
  registries.set(HATCH_REG, new Map([['alice', { owner: PLATFORM, sub: ZERO, resolver: RESOLVER, expiry: 1827880512n }]]));
  const grants = new Map<string, { account: string; roleBitmap: bigint }[]>();
  const records = new Map<string, string>();
  const txs: Tx[] = [];
  const receipts = new Map<Hex, { status: 'success' | 'reverted'; block: number }>();
  const unmined: Tx[] = [];
  const dropped = new Set<Hex>();
  let block = 100;
  const tokenId = (label: string) => BigInt(keccak256(toHex(label)));
  const labelOf = (reg: Map<string, Label>, id: bigint) => [...reg.keys()].find((l) => tokenId(l) === id)!;
  const predict = (deployer: string, salt: bigint) => getAddress(`0x${keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [deployer as Hex, salt])).slice(26)}`).toLowerCase();

  const apply = (tx: Tx) => {
    const reg = registries.get(tx.to);
    if (reg && tx.fn === 'register') {
      const [label, owner, , resolver, , expiry] = tx.args as [string, string, string, string, bigint, bigint];
      if (reg.has(label)) return false;
      reg.set(label, { owner: owner.toLowerCase(), sub: ZERO, resolver: resolver.toLowerCase(), expiry });
    } else if (reg && tx.fn === 'setSubregistry') {
      const [id, sub] = tx.args as [bigint, string];
      reg.get(labelOf(reg, id))!.sub = sub.toLowerCase();
    } else if (reg && tx.fn === 'unregister') {
      reg.delete(labelOf(reg, tx.args[0] as bigint));
    } else if (tx.to === FACTORY && tx.fn === 'deployProxy') {
      const [, salt, data] = tx.args as [string, bigint, Hex];
      const addr = predict(tx.from, salt);
      registries.set(addr, new Map());
      grants.set(addr, (decodeFunctionData({ abi: regAbi, data }).args![0] as { account: string; roleBitmap: bigint }[]));
    } else if (tx.to === RESOLVER && tx.fn === 'multicall') {
      tx.inner = [];
      for (const c of tx.args[0] as Hex[]) {
        const d = decodeFunctionData({ abi: resolverAbi, data: c });
        tx.inner.push(d.functionName);
        const a = d.args as unknown[];
        records.set(`${a[0]}:${String(a[1])}`, String(a[2]));
      }
    }
    return true;
  };
  const mine = () => {
    block++;
    for (const tx of unmined.splice(0)) receipts.set(tx.hash, { status: apply(tx) ? 'success' : 'reverted', block });
  };

  const call = (to: string, data: Hex): Hex => {
    if (to === FACTORY) {
      const d = decodeFunctionData({ abi: factoryAbi, data });
      return encodeFunctionResult({ abi: factoryAbi, functionName: d.functionName, result: predict(d.args![0] as string, d.args![1] as bigint) as Hex });
    }
    const reg = registries.get(to);
    if (!reg) throw new Error(`no contract at ${to}`);
    const d = decodeFunctionData({ abi: regAbi, data });
    const l = reg.get(d.args![0] as string);
    const out: Record<string, unknown> = {
      getSubregistry: l?.sub ?? ZERO, getResolver: l?.resolver ?? ZERO, findOwner: l?.owner ?? ZERO,
      findExpiry: l?.expiry ?? 0n, findTokenId: tokenId(d.args![0] as string),
    };
    return encodeFunctionResult({ abi: regAbi, functionName: d.functionName, result: out[d.functionName] as never });
  };

  const request = async ({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> => {
    const p = (params ?? []) as unknown[];
    switch (method) {
      case 'eth_chainId': return '0xaa36a7';
      case 'eth_blockNumber': return toHex(block);
      case 'eth_maxPriorityFeePerGas': return '0x0'; // as publicnode reports
      case 'eth_gasPrice': return '0x2';
      case 'eth_estimateGas': return '0x100000';
      case 'eth_getBlockByNumber': return { number: toHex(block), hash: `0x${'1'.repeat(64)}`, parentHash: `0x${'0'.repeat(64)}`, baseFeePerGas: toHex(10n ** 9n), timestamp: '0x1', gasLimit: '0x1c9c380', gasUsed: '0x0', transactions: [], logsBloom: `0x${'0'.repeat(512)}`, miner: ZERO, difficulty: '0x0', extraData: '0x', nonce: '0x0000000000000000', sha3Uncles: `0x${'0'.repeat(64)}`, stateRoot: `0x${'0'.repeat(64)}`, receiptsRoot: `0x${'0'.repeat(64)}`, transactionsRoot: `0x${'0'.repeat(64)}`, size: '0x1', uncles: [] };
      case 'eth_getTransactionCount': return toHex(txs.filter((t) => t.from === String(p[0]).toLowerCase()).length);
      case 'eth_call': { const c = p[0] as { to: string; data: Hex }; return call(c.to.toLowerCase(), c.data); }
      case 'eth_sendRawTransaction': {
        const raw = p[0] as Hex;
        const t = parseTransaction(raw);
        const from = (await recoverTransactionAddress({ serializedTransaction: raw as never })).toLowerCase();
        const to = t.to!.toLowerCase();
        const a = to === FACTORY ? factoryAbi : to === RESOLVER ? resolverAbi : regAbi;
        const d = decodeFunctionData({ abi: a, data: t.data! });
        const tx: Tx = { from, to, fn: d.functionName, args: d.args ?? [], nonce: t.nonce!, hash: keccak256(raw), priority: t.maxPriorityFeePerGas, maxFee: t.maxFeePerGas };
        txs.push(tx);
        unmined.push(tx);
        if (opts.autoMine !== false) mine();
        return tx.hash;
      }
      case 'eth_getTransactionReceipt': {
        const r = receipts.get(p[0] as Hex);
        const tx = txs.find((t) => t.hash === p[0]);
        return r && tx ? {
          transactionHash: tx.hash, blockHash: `0x${'1'.repeat(64)}`, blockNumber: toHex(r.block), contractAddress: null, cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1',
          from: tx.from, to: tx.to, gasUsed: '0x1', logs: [], logsBloom: `0x${'0'.repeat(512)}`, status: r.status === 'success' ? '0x1' : '0x0', transactionIndex: '0x0', type: '0x2',
        } : null;
      }
      case 'eth_getTransactionByHash': {
        const tx = txs.find((t) => t.hash === p[0]);
        if (!tx || dropped.has(tx.hash)) return null;
        const r = receipts.get(tx.hash);
        return {
          hash: tx.hash, nonce: toHex(tx.nonce), from: tx.from, to: tx.to, input: '0x', value: '0x0', gas: '0x100000', type: '0x2', chainId: '0xaa36a7',
          maxFeePerGas: '0x3', maxPriorityFeePerGas: '0x1', v: '0x0', r: '0x1', s: '0x1', yParity: '0x0', accessList: [],
          blockHash: r ? `0x${'1'.repeat(64)}` : null, blockNumber: r ? toHex(r.block) : null, transactionIndex: r ? '0x0' : null,
        };
      }
      default: throw Object.assign(new Error(`fake sepolia: ${method}`), { code: -32601 });
    }
  };
  return { transport: custom({ request }, { retryCount: 0 }), txs, records, grants, registries, mine, unmined };
}

const name = (s: string) => toHex(new TextEncoder().encode(s));
let chain: ReturnType<typeof fakeSepolia>;
let writerKey: Hex;
const writer = () => privateKeyToAccount(writerKey).address.toLowerCase();
const adapter = (o: { pipeline?: number } = {}) =>
  createEnsAdapter({ rpcUrl: 'http://fake', privateKey: writerKey, resolver: RESOLVER, coAdmin: PLATFORM, pipeline: o.pipeline ?? 4, transport: chain.transport, pollingInterval: 5, receiptTimeoutMs: 5000 });

beforeEach(() => {
  chain = fakeSepolia();
  writerKey = generatePrivateKey();
});

test('recordCalls: one setText per text record and one setAddress per coin type', () => {
  const calls = recordCalls('warden.alice.hatchery.eth', { text: { role: 'warden', status: 'active' }, addr: { 60: PLATFORM, 2147483944: PLATFORM } });
  expect(calls.map((c) => decodeFunctionData({ abi: resolverAbi, data: c }).functionName)).toEqual(['setText', 'setText', 'setAddress', 'setAddress']);
  void name;
});

test('setRecords writes every text and addr record of a name in ONE transaction (resolver multicall)', async () => {
  const ens = adapter();
  await ens.setRecords('alice.hatchery.eth', { text: { role: 'root', 'hatchery.kind': 'root', description: 'x' }, addr: { 60: PLATFORM } });
  expect(chain.txs.map((t) => `${t.to}:${t.fn}`)).toEqual([`${RESOLVER}:multicall`]);
  expect(chain.txs[0]!.inner).toEqual(['setText', 'setText', 'setText', 'setAddress']);
  expect(chain.txs[0]!.from).toBe(writer()); // signed by the writer, not the platform wallet
  // the RPC says 0 gwei: the floor (1.5 gwei priority, max fee 2 x base + priority) applies
  expect(chain.txs[0]!.priority).toBe(1_500_000_000n);
  expect(chain.txs[0]!.maxFee).toBe(3_500_000_000n);
});

test('a name under a parent that has a registry costs one transaction: register, owned by the platform wallet', async () => {
  const ens = adapter();
  chain.registries.get(HATCH_REG)!.get('alice')!.sub = '0x00000000000000000000000000000000000000c1';
  chain.registries.set('0x00000000000000000000000000000000000000c1', new Map());
  await ens.createSubname('alice.hatchery.eth', 'warden', PLATFORM);
  expect(chain.txs.map((t) => t.fn)).toEqual(['register']);
  expect(String(chain.txs[0]!.args[1]).toLowerCase()).toBe(PLATFORM);
});

test('the first child of a name deploys its registry with the platform wallet as co-admin, attaches it, then registers (3 transactions)', async () => {
  const ens = adapter();
  await ens.createSubname('alice.hatchery.eth', 'elder', PLATFORM);
  expect(chain.txs.map((t) => t.fn)).toEqual(['deployProxy', 'setSubregistry', 'register']);
  const reg = chain.registries.get(HATCH_REG)!.get('alice')!.sub;
  expect(chain.grants.get(reg)!.map((g) => g.account.toLowerCase())).toEqual([writer(), PLATFORM]);
  // a second child reuses it
  await ens.createSubname('alice.hatchery.eth', 'warden', PLATFORM);
  expect(chain.txs.map((t) => t.fn)).toEqual(['deployProxy', 'setSubregistry', 'register', 'register']);
});

test('children created at the same time share one new registry', async () => {
  const ens = adapter();
  await Promise.all(['elder', 'warden', 'notary'].map((l) => ens.createSubname('alice.hatchery.eth', l, PLATFORM)));
  expect(chain.txs.filter((t) => t.fn === 'deployProxy')).toHaveLength(1);
  expect(chain.txs.filter((t) => t.fn === 'register')).toHaveLength(3);
});

test('a plain-EOA writer pipelines: several transactions with consecutive nonces are sent before the first is mined', async () => {
  chain = fakeSepolia({ autoMine: false });
  const ens = adapter({ pipeline: 4 });
  const writes = ['a', 'b', 'c'].map((l) => ens.setRecords(`${l}.alice.hatchery.eth`, { text: { role: l } }));
  for (let i = 0; i < 50 && chain.txs.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  expect(chain.txs.map((t) => t.nonce)).toEqual([0, 1, 2]);
  expect(chain.unmined).toHaveLength(3);
  chain.mine();
  await Promise.all(writes);
});

test('removing a name: clear its records and unregister, two transactions', async () => {
  const ens = adapter();
  await ens.createSubname('alice.hatchery.eth', 'tmp', PLATFORM);
  chain.txs.length = 0;
  await ens.removeSubname('tmp.alice.hatchery.eth', ['role', 'status']);
  expect(chain.txs.map((t) => t.fn).sort()).toEqual(['multicall', 'unregister']);
});
