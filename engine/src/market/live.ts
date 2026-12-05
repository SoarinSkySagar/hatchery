import { encodeAbiParameters, keccak256, parseEther, parseUnits, toHex, type Hex } from 'viem';
import { createPublicClient, createWalletClient, http, nonceManager } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet, sepolia } from 'viem/chains';
import { createFleet, loadFleetConfig } from '../evm/fleet';
import { hAbi, HASHIO, loadHederaConfig } from '../evm/hederaEvm';
import { withTxRetry } from '../evm/retry';
import type { Asset, Chain, KeeperChains, PoolPort } from './keeper';

const ORACLE_ABI = hAbi('MirrorOracle');
const AMM_ABI = hAbi('HatchAMM');
const ERC20_ABI = hAbi('MockERC20');
const EXTSLOAD = [{ type: 'function', name: 'extsload', stateMutability: 'view', inputs: [{ name: 'slot', type: 'bytes32' }], outputs: [{ type: 'bytes32' }] }] as const;
const Q96 = 2 ** 96;

export const assetId = (a: Asset): Hex => keccak256(toHex(a));

/** Wire the keeper to Sepolia (Uniswap v4 mirror pool + oracle) and Hedera EVM (HatchAMM + oracle). */
export function liveKeeperChains(env: Record<string, string>): KeeperChains {
  const scfg = loadFleetConfig() as ReturnType<typeof loadFleetConfig> & { oracle: Hex; poolManager: Hex };
  const hcfg = loadHederaConfig();
  const sKey = env.SEPOLIA_ROOT_KEY as Hex;
  const hKey = env.HEDERA_OPERATOR_KEY as Hex;
  const sPub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const sAcct = privateKeyToAccount(sKey, { nonceManager });
  const sWallet = createWalletClient({ account: sAcct, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const hPub = createPublicClient({ chain: hederaTestnet, transport: http(HASHIO) });
  const hAcct = privateKeyToAccount(hKey, { nonceManager });
  const hWallet = createWalletClient({ account: hAcct, chain: hederaTestnet, transport: http(HASHIO) });
  const fleet = createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: sKey });
  const usdIs0 = scfg.currency0.toLowerCase() === scfg.tUSD.toLowerCase();

  const uniswap: PoolPort = {
    name: 'uniswap-v4 tETH/tUSD',
    asset: 'ETH',
    async read() {
      const key = fleet.poolKey;
      const poolId = keccak256(encodeAbiParameters(
        [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
        [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
      ));
      const state = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n])));
      const slot0 = BigInt(await sPub.readContract({ address: scfg.poolManager, abi: EXTSLOAD, functionName: 'extsload', args: [toHex(state, { size: 32 })] }));
      const liq = BigInt(await sPub.readContract({ address: scfg.poolManager, abi: EXTSLOAD, functionName: 'extsload', args: [toHex(state + 3n, { size: 32 })] }));
      const sqrtP = Number(slot0 & ((1n << 160n) - 1n)) / Q96; // sqrt(token1 per token0)
      const L = Number(liq & ((1n << 128n) - 1n)) / 1e18;
      const x0 = L / sqrtP; // token0 virtual reserve
      const y1 = L * sqrtP; // token1 virtual reserve
      const [usd, eth] = usdIs0 ? [x0, y1] : [y1, x0];
      return { price: usd / eth, base: eth, quote: usd, fee: scfg.fee / 1e6 };
    },
    async trade(side, amountIn) {
      // buy-base = tUSD in; sell-base = tETH in
      const usdIn = side === 'buy-base';
      const zeroForOne = usdIn === usdIs0;
      return fleet.swapExactIn(sKey, zeroForOne, parseEther(amountIn.toFixed(12)));
    },
  };

  const hatchAmm: PoolPort = {
    name: 'HatchAMM HBAR/tUSD',
    asset: 'HBAR',
    async read() {
      const [rH, rU] = await Promise.all([
        hPub.readContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'reserveHbar' }) as Promise<bigint>,
        hPub.readContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'reserveUsd' }) as Promise<bigint>,
      ]);
      const base = Number(rH) / 1e8;
      const quote = Number(rU) / 1e18;
      return { price: quote / base, base, quote, fee: 0.003 };
    },
    async trade(side, amountIn) {
      if (side === 'sell-base') {
        return withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'swapHbarForUsd', args: [0n], value: parseEther(amountIn.toFixed(8)), account: hAcct, chain: hederaTestnet }));
      }
      const amt = parseUnits(amountIn.toFixed(12), 18);
      const allowance = (await hPub.readContract({ address: hcfg.tUSD, abi: ERC20_ABI, functionName: 'allowance', args: [hAcct.address, hcfg.amm] })) as bigint;
      if (allowance < amt) {
        const h = await withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.tUSD, abi: ERC20_ABI, functionName: 'approve', args: [hcfg.amm, 2n ** 255n], account: hAcct, chain: hederaTestnet }));
        await hPub.waitForTransactionReceipt({ hash: h });
      }
      return withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'swapUsdForHbar', args: [amt, 0n], account: hAcct, chain: hederaTestnet }));
    },
  };

  return {
    async postOracle(chain: Chain, asset: Asset, price: number) {
      const p = BigInt(Math.round(price * 1e8));
      if (chain === 'sepolia') {
        const h = await withTxRetry(sAcct.address, () => sWallet.writeContract({ address: scfg.oracle, abi: ORACLE_ABI, functionName: 'set', args: [assetId(asset), p], account: sAcct, chain: sepolia }));
        return sPub.waitForTransactionReceipt({ hash: h });
      }
      const h = await withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.oracle, abi: ORACLE_ABI, functionName: 'set', args: [assetId(asset), p], account: hAcct, chain: hederaTestnet }));
      return hPub.waitForTransactionReceipt({ hash: h });
    },
    pools: [uniswap, hatchAmm],
  };
}
