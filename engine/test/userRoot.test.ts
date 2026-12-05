import { PrivateKey } from '@hashgraph/sdk';
import { beforeEach, expect, test } from 'vitest';
import { hederaIO, longZeroAddress, type TraderRef } from '../src/evm/venues';
import { loadHederaConfig } from '../src/evm/hederaEvm';
import { rootIdentity } from '../src/tree/ctx';
import { initUserRoot } from '../src/tree/spawn';
import { makeEnv } from './fakes';

const opKey = PrivateKey.generateECDSA();
const env = { HEDERA_OPERATOR_ID: '0.0.2', HEDERA_OPERATOR_KEY: `0x${opKey.toStringRaw()}`, ENS_PARENT_NAME: 'hatchery.eth' };

test('without a user root the context root is the operator under ENS_PARENT_NAME', () => {
  const r = rootIdentity(env, { accountId: '0.0.2', key: opKey });
  expect(r).toEqual({ rootName: 'hatchery.eth', rootAccountId: '0.0.2', rootKey: opKey });
});

test('a user root overrides the root name, account and key', () => {
  const key = PrivateKey.generateECDSA();
  const r = rootIdentity(env, { accountId: '0.0.2', key: opKey }, { name: 'alice.hatchery.eth', accountId: '0.0.77', key });
  expect(r).toEqual({ rootName: 'alice.hatchery.eth', rootAccountId: '0.0.77', rootKey: key });
});

// ---- hederaIO with a user root: no network, the low-level senders are injected ----
const cfg = loadHederaConfig();
let sent: { via: string; signer?: string; address: string; fn: string; args: unknown[] }[];
let reads: { address: string; fn: string; args: unknown[] }[];
const fakeLow = () => ({
  evmWrite: async (address: `0x${string}`, _abi: unknown, fn: string, args: unknown[]) => { sent.push({ via: 'operator', address, fn, args }); return '0xhash'; },
  sdkCall: async (accountId: string, _key: PrivateKey, address: `0x${string}`, _abi: unknown, fn: string, args: unknown[]) => { sent.push({ via: 'sdk', signer: accountId, address, fn, args }); return 'txid'; },
  read: async <T>(address: `0x${string}`, _abi: unknown, fn: string, args: unknown[] = []) => { reads.push({ address, fn, args }); return (fn === 'agents' ? [true, 5n, 9n] : 0n) as T; },
});
beforeEach(() => { sent = []; reads = []; });

const userKey = PrivateKey.generateECDSA();
const userRoot = { accountId: '0.0.4242', key: userKey };
const rootAddr = longZeroAddress('0.0.4242').toLowerCase();
const trader: TraderRef = { key: PrivateKey.generateECDSA().toStringRaw(), address: '0x00000000000000000000000000000000000009a1', account: '0.0.9001' };

test('a user root approves traders with its own key through the Hedera SDK', async () => {
  const io = hederaIO(env, userRoot, fakeLow());
  await io.write.approveTrader('0x00000000000000000000000000000000000009a1', 7n);
  expect(sent).toEqual([{ via: 'sdk', signer: '0.0.4242', address: cfg.tUSD, fn: 'approve', args: ['0x00000000000000000000000000000000000009a1', 7n] }]);
});

test('with a user root the allowance, draw and refund use the root long-zero address', async () => {
  const io = hederaIO(env, userRoot, fakeLow());
  await io.allowance('0x00000000000000000000000000000000000009a1');
  expect(String(reads[0]!.args[0]).toLowerCase()).toBe(rootAddr);
  await io.write.draw(trader, 3n);
  await io.write.refund(trader, 2n);
  expect(sent.map((s) => [s.via, s.signer, s.fn, String(s.args[0]).toLowerCase()])).toEqual([
    ['sdk', '0.0.9001', 'transferFrom', rootAddr],
    ['sdk', '0.0.9001', 'transfer', rootAddr],
  ]);
});

test('registry and leverage writes stay with the operator, who owns those contracts', async () => {
  const io = hederaIO(env, userRoot, fakeLow());
  await io.write.register('0x00000000000000000000000000000000000009a1', 1n, 2n, 300n);
  await io.write.deactivate('0x00000000000000000000000000000000000009a1');
  expect(sent.map((s) => [s.via, s.fn])).toEqual([['operator', 'setAgent'], ['operator', 'setMaxLeverage'], ['operator', 'setAgent']]);
});

test('without a user root the operator approves traders and is the root address', async () => {
  const io = hederaIO(env, undefined, fakeLow());
  await io.write.approveTrader('0x00000000000000000000000000000000000009a1', 7n);
  expect(sent[0]!.via).toBe('operator');
  await io.allowance('0x00000000000000000000000000000000000009a1');
  expect(String(reads[0]!.args[0]).toLowerCase()).toBe(`0x${opKey.publicKey.toEvmAddress()}`.toLowerCase());
});

// ---- initUserRoot ----
test('initUserRoot builds root topics, elder and records without creating the root name', async () => {
  const e = makeEnv();
  e.ctx.rootName = 'alice.hatchery.eth';
  e.ctx.rootAccountId = '0.0.4242';
  const tree = await initUserRoot(e.ctx, 300);
  expect(tree.root).toBe('alice.hatchery.eth');
  expect(Object.keys(tree.nodes).sort()).toEqual(['alice.hatchery.eth', 'elder.alice.hatchery.eth']);
  const root = tree.nodes['alice.hatchery.eth']!;
  expect(root.hederaAccountId).toBe('0.0.4242');
  expect(root.evmAddress.toLowerCase()).toBe(rootAddr); // the address Hedera contracts see for the root
  expect(root.topics.log && root.topics.commands && root.topics.reports).toBeTruthy();
  expect(e.calls.filter((c) => c.startsWith('ens.create'))).toEqual(['ens.create:elder.alice.hatchery.eth']);
  expect(e.records['alice.hatchery.eth']!.text!['hatchery.kind']).toBe('root');
  // the description signup wrote is kept, and addr(60) (the user's wallet) is never overwritten
  expect(e.records['alice.hatchery.eth']!.text!.description).toBeUndefined();
  expect(e.records['alice.hatchery.eth']!.addr?.[60]).toBeUndefined();
  expect(e.ctx.store.load()!.budget).toBe(300);
  // idempotent
  await initUserRoot(e.ctx, 300);
  expect(e.calls.filter((c) => c.startsWith('createChildAccount')).length).toBe(1);
});
