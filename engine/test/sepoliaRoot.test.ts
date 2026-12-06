import { PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { beforeEach, expect, test } from 'vitest';
import { loadFleetConfig } from '../src/evm/fleet';
import { sepoliaIO, type SepoliaLow, type TraderRef } from '../src/evm/venues';

// ---- sepoliaIO with a user's Sepolia root: no network, the low-level senders are injected ----
const cfg = loadFleetConfig();
const opKey = `0x${PrivateKey.generateECDSA().toStringRaw()}` as Hex;
const env = { SEPOLIA_RPC_URL: 'http://rpc.invalid', SEPOLIA_ROOT_KEY: opKey };
const userKey = `0x${PrivateKey.generateECDSA().toStringRaw()}` as Hex;
const userAddr = privateKeyToAccount(userKey).address;
const opAddr = privateKeyToAccount(opKey).address;
const traderKey = PrivateKey.generateECDSA().toStringRaw();
const trader: TraderRef = { key: traderKey, address: privateKeyToAccount(`0x${traderKey}`).address };

let writes: { signer: string; address: string; fn: string; args: unknown[] }[];
let reads: { address: string; fn: string; args: unknown[] }[];
let eth: { signer: string; to: string; wei: bigint }[];
let fleet: string[];
let balance: bigint;

const low = (): SepoliaLow => ({
  write: async (key, address, _abi, fn, args) => { writes.push({ signer: privateKeyToAccount(key).address, address, fn, args }); return '0xhash'; },
  read: async <T>(address: Hex, _abi: unknown, fn: string, args: unknown[] = []) => { reads.push({ address, fn, args }); return 0n as T; },
  ethBalance: async () => balance,
  sendEth: async (key, to, wei) => { eth.push({ signer: privateKeyToAccount(key).address, to, wei }); return '0xeth'; },
  poolDepth: async () => 0n,
  fleet: {
    setCaps: async (a) => { fleet.push(`setCaps:${a}`); },
    deactivate: async (a) => { fleet.push(`deactivate:${a}`); },
    swapExactIn: async (k) => { fleet.push(`swap:${privateKeyToAccount(k).address}`); return '0xswap'; },
  },
});
beforeEach(() => { writes = []; reads = []; eth = []; fleet = []; balance = 0n; });

test('a user\'s Sepolia root approves its traders with its own key; allowances are read from it', async () => {
  const io = sepoliaIO(env, { key: userKey }, low());
  await io.write.approveTrader(trader.address, 5n);
  expect(writes).toEqual([{ signer: userAddr, address: cfg.tUSD, fn: 'approve', args: [trader.address, 5n] }]);
  await io.allowance(trader.address);
  expect(reads.at(-1)).toEqual({ address: cfg.tUSD, fn: 'allowance', args: [userAddr, trader.address] });
});

test('a trader draws from, and refunds to, the user\'s Sepolia root, signing itself', async () => {
  const io = sepoliaIO(env, { key: userKey }, low());
  await io.write.draw(trader, 7n);
  await io.write.refund(trader, 3n);
  expect(writes).toEqual([
    { signer: trader.address, address: cfg.tUSD, fn: 'transferFrom', args: [userAddr, trader.address, 7n] },
    { signer: trader.address, address: cfg.tUSD, fn: 'transfer', args: [userAddr, 3n] },
  ]);
});

test('registry caps stay an operator write (FleetGuard registry is onlyOwner); a user tree\'s trader gas is not paid by the platform', async () => {
  const io = sepoliaIO(env, { key: userKey }, low());
  await io.write.register(trader.address, 1n, 2n, 100n);
  expect(fleet).toEqual([`setCaps:${trader.address}`]);
  expect(eth).toEqual([]); // the epoch tops it up from the user's root (sepoliaFuel)
});

test('without a user root the platform wallet is the root, and tops a new agent up with gas as before', async () => {
  const io = sepoliaIO(env, undefined, low());
  await io.write.approveTrader(trader.address, 5n);
  expect(writes[0]!.signer).toBe(opAddr);
  await io.write.register(trader.address, 1n, 2n, 100n);
  expect(eth).toEqual([{ signer: opAddr, to: trader.address, wei: 500_000_000_000_000n }]);
});
