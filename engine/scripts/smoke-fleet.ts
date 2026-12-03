import { createPublicClient, formatEther, http, parseEther, toFunctionSelector, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { readEnv } from '../src/env';
import { createFleet } from '../src/evm/fleet';
import { readFileSync } from 'node:fs';

const env = readEnv();
const fleet = createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: env.SEPOLIA_ROOT_KEY as Hex });
const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL!) });
const erc20 = JSON.parse(readFileSync(new URL('../abi/MockERC20.json', import.meta.url), 'utf8'));
const bal = async (token: Hex, who: Hex) => (await pub.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [who] })) as bigint;

const SEL = Object.fromEntries(['NotFleetRouter()', 'NotActive(address)', 'ExactOutputNotAllowed()', 'OverSwapCap(uint256)', 'OverDailyCap(uint256)'].map((s) => [toFunctionSelector(s).slice(2), s.split('(')[0]]));
const reasonOf = (e: unknown) => {
  const text = JSON.stringify(e, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) + String(e);
  return Object.entries(SEL).find(([sel]) => text.includes(sel))?.[1] ?? `unknown: ${String(e).slice(0, 120)}`;
};
const expectRevert = async (label: string, want: string, f: () => Promise<unknown>) => {
  try { await f(); } catch (e) { const got = reasonOf(e); if (got !== want) throw new Error(`${label}: wanted ${want}, got ${got}`); return console.log(`ok ${label}: reverted with ${got}`); }
  throw new Error(`${label}: expected revert ${want}, but it succeeded`);
};

const key = generatePrivateKey();
const agent = privateKeyToAddress(key);
const tUSD = fleet.cfg.tUSD, tETH = fleet.cfg.tETH;
const e18 = (n: string) => parseEther(n);
console.log('agent', agent, 'hook', fleet.cfg.hook);

await fleet.addAgent(agent, { maxPerSwap: e18('2'), maxPerDay: e18('3') });
await fleet.fund(agent, e18('10')); // balance must never be what stops a swap in this test
console.log(`ok registered: ${formatEther(await bal(tUSD, agent))} tUSD funded, active=${await fleet.isActive(agent)}`);

await fleet.swapExactIn(key, true, e18('1'));
const got = await bal(tETH, agent);
if (got === 0n) throw new Error('swap produced no tETH');
console.log(`ok swap 1 tUSD within caps -> ${formatEther(got)} tETH`);

await expectRevert('swap 3 tUSD above per-swap cap 2', 'OverSwapCap', () => fleet.swapExactIn(key, true, e18('3')));
await fleet.swapExactIn(key, true, e18('2'));
console.log('ok swap 2 tUSD (daily total now 3)');
await expectRevert('swap 1 more tUSD above daily cap 3', 'OverDailyCap', () => fleet.swapExactIn(key, true, e18('1')));

await fleet.deactivate(agent);
await expectRevert('swap after prune (deactivated)', 'NotActive', () => fleet.swapExactIn(key, true, e18('0.1')));
console.log('all fleet checks passed');
