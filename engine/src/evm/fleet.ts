import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, nonceManager, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from './sepoliaFees';
import { withTxRetry } from './retry';
import type { FleetCaps, FleetPort } from '../tree/ports';

const load = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const abi = (n: string) => load(`../../abi/${n}.json`);
export interface FleetConfig {
  registry: Hex; router: Hex; hook: Hex; tUSD: Hex; tETH: Hex; currency0: Hex; currency1: Hex; fee: number; tickSpacing: number;
}
export const loadFleetConfig = (): FleetConfig => load('../../../config/sepolia.json');

export interface PoolKeyArg { currency0: Hex; currency1: Hex; fee: number; tickSpacing: number; hooks: Hex }

/** Root-side controls (register/deactivate agents) and the agent-side swap through FleetRouter. */
export function createFleet(opts: { rpcUrl: string; privateKey: Hex; config?: FleetConfig; gasTopUp?: string }) {
  const cfg = opts.config ?? loadFleetConfig();
  const account = privateKeyToAccount(opts.privateKey, { nonceManager });
  const transport = http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  const poolKey: PoolKeyArg = { currency0: cfg.currency0, currency1: cfg.currency1, fee: cfg.fee, tickSpacing: cfg.tickSpacing, hooks: cfg.hook };

  const wait = async (hash: Hex) => {
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`reverted ${hash}`);
    return hash;
  };

  const setAgent = (agent: Hex, active: boolean, caps: FleetCaps) =>
    withTxRetry(account.address, (o) => wallet.writeContract({ address: cfg.registry, abi: abi('FleetRegistry'), functionName: 'setAgent', args: [agent, active, caps.maxPerSwap, caps.maxPerDay], account, chain: sepolia, ...o })).then(wait);

  const port: FleetPort = {
    /** Register the agent, give it tUSD up to its daily cap and a little ETH for gas. */
    async addAgent(agent, caps) {
      await setAgent(agent, true, caps);
      await wait(await withTxRetry(account.address, (o) => wallet.writeContract({ address: cfg.tUSD, abi: abi('MockERC20'), functionName: 'mint', args: [agent, caps.maxPerDay], account, chain: sepolia, ...o })));
      await wait(await withTxRetry(account.address, (o) => wallet.sendTransaction({ to: agent, value: parseEther(opts.gasTopUp ?? '0.0005'), account, chain: sepolia, ...o })));
    },
    async setCaps(agent, caps) {
      await setAgent(agent, true, caps);
    },
    /** Swaps from this address revert from now on; caps are kept so it can be re-enabled. */
    async deactivate(agent) {
      const cur = (await pub.readContract({ address: cfg.registry, abi: abi('FleetRegistry'), functionName: 'agents', args: [agent] })) as [boolean, bigint, bigint];
      await setAgent(agent, false, { maxPerSwap: cur[1], maxPerDay: cur[2] });
    },
  };

  return {
    ...port,
    cfg,
    poolKey,
    /** Mint extra tUSD to an address (test tokens; open mint). */
    async fund(to: Hex, amount: bigint) {
      return wait(await withTxRetry(account.address, (o) => wallet.writeContract({ address: cfg.tUSD, abi: abi('MockERC20'), functionName: 'mint', args: [to, amount], account, chain: sepolia, ...o })));
    },
    isActive: async (agent: Hex) =>
      ((await pub.readContract({ address: cfg.registry, abi: abi('FleetRegistry'), functionName: 'agents', args: [agent] })) as [boolean, bigint, bigint])[0],
    /** Agent-side: approve (if needed) and swap tUSD -> tETH through the fleet router. The hook decides. */
    async swapExactIn(agentKey: Hex, zeroForOne: boolean, amountIn: bigint, minOut = 0n): Promise<Hex> {
      const a = privateKeyToAccount(agentKey, { nonceManager });
      const w = createWalletClient({ account: a, chain: sepolia, transport });
      const tokenIn = zeroForOne ? cfg.currency0 : cfg.currency1;
      const allowance = (await pub.readContract({ address: tokenIn, abi: abi('MockERC20'), functionName: 'allowance', args: [a.address, cfg.router] })) as bigint;
      // the root wallet (keeper) may have only one transaction in flight: retry the transient send errors like every other write
      if (allowance < amountIn) await wait(await withTxRetry(a.address, (o) => w.writeContract({ address: tokenIn, abi: abi('MockERC20'), functionName: 'approve', args: [cfg.router, 2n ** 255n], account: a, chain: sepolia, ...o })));
      return wait(await withTxRetry(a.address, (o) => w.writeContract({ address: cfg.router, abi: abi('FleetRouter'), functionName: 'swapExactIn', args: [poolKey, zeroForOne, amountIn, minOut], account: a, chain: sepolia, ...o })));
    },
  };
}
