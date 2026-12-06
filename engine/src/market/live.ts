import { encodeAbiParameters, keccak256, parseEther, parseUnits, toHex, type Hex } from 'viem';
import { createPublicClient, createWalletClient, http, nonceManager } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { sepolia } from '../evm/sepoliaFees';
import { createFleet, loadFleetConfig } from '../evm/fleet';
import { hAbi, HASHIO, loadHederaConfig } from '../evm/hederaEvm';
import { withTxRetry } from '../evm/retry';
import { readUniswapPool } from '../evm/poolState';
import type { Asset, Chain, KeeperChains, PoolPort } from './keeper';

const ORACLE_ABI = hAbi('MirrorOracle');
const AMM_ABI = hAbi('HatchAMM');
const ERC20_ABI = hAbi('MockERC20');
const EXTSLOAD = [{ type: 'function', name: 'extsload', stateMutability: 'view', inputs: [{ name: 'slot', type: 'bytes32' }], outputs: [{ type: 'bytes32' }] }] as const;
const Q96 = 2 ** 96;

export const assetId = (a: Asset): Hex => keccak256(toHex(a));

/** Wire the keeper to Sepolia (Uniswap v4 mirror pool + oracle) and Hedera EVM (HatchAMM + oracle). */
/** How long a keeper send waits for its receipt; without a timeout a dropped transaction waits forever. */
const RECEIPT_TIMEOUT_MS = 120_000;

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
    chain: 'sepolia',
    asset: 'ETH',
    async read() {
      return readUniswapPool(sPub, scfg.poolManager, fleet.poolKey, usdIs0);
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
    chain: 'hedera',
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
        // never spend the root below a fee reserve: a partial correction beats a failed one (the relay reports 18-decimal weibars)
        const have = Number(await hPub.getBalance({ address: hAcct.address })) / 1e18;
        amountIn = Math.min(amountIn, Math.max(0, have - 25));
        if (amountIn < 0.5) throw new Error(`keeper: root HBAR too low to correct the pool (${have.toFixed(1)} HBAR)`);
        return withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'swapHbarForUsd', args: [0n], value: parseEther(amountIn.toFixed(8)), account: hAcct, chain: hederaTestnet }), 8, false);
      }
      const amt = parseUnits(amountIn.toFixed(12), 18);
      const allowance = (await hPub.readContract({ address: hcfg.tUSD, abi: ERC20_ABI, functionName: 'allowance', args: [hAcct.address, hcfg.amm] })) as bigint;
      if (allowance < amt) {
        const h = await withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.tUSD, abi: ERC20_ABI, functionName: 'approve', args: [hcfg.amm, 2n ** 255n], account: hAcct, chain: hederaTestnet }), 8, false);
        await hPub.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
      }
      return withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.amm, abi: AMM_ABI, functionName: 'swapUsdForHbar', args: [amt, 0n], account: hAcct, chain: hederaTestnet }), 8, false);
    },
  };

  return {
    async postOracle(chain: Chain, asset: Asset, price: number) {
      const p = BigInt(Math.round(price * 1e8));
      if (chain === 'sepolia') {
        const h = await withTxRetry(sAcct.address, (o) => sWallet.writeContract({ address: scfg.oracle, abi: ORACLE_ABI, functionName: 'set', args: [assetId(asset), p], account: sAcct, chain: sepolia, ...o }));
        return sPub.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
      }
      const h = await withTxRetry(hAcct.address, () => hWallet.writeContract({ address: hcfg.oracle, abi: ORACLE_ABI, functionName: 'set', args: [assetId(asset), p], account: hAcct, chain: hederaTestnet }), 8, false);
      return hPub.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
    },
    pools: [uniswap, hatchAmm],
  };
}
