import { encodeAbiParameters, keccak256, toHex, type Hex, type PublicClient } from 'viem';

const EXTSLOAD = [{ type: 'function', name: 'extsload', stateMutability: 'view', inputs: [{ name: 'slot', type: 'bytes32' }], outputs: [{ type: 'bytes32' }] }] as const;
const Q96 = 2 ** 96;

export interface PoolKeyLike { currency0: Hex; currency1: Hex; fee: number; tickSpacing: number; hooks: Hex }

/**
 * Price and virtual reserves of a Uniswap v4 pool, read straight from PoolManager storage (extsload):
 * `slot0` holds sqrtPrice, the next-but-two slot holds liquidity. Reserves are for the concentrated range around the
 * price, which for our full-range pool equals the whole pool.
 */
export async function readUniswapPool(pub: PublicClient, poolManager: Hex, key: PoolKeyLike, usdIs0: boolean) {
  const poolId = keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
    [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
  ));
  const state = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n])));
  const slot = (i: bigint) => pub.readContract({ address: poolManager, abi: EXTSLOAD, functionName: 'extsload', args: [toHex(state + i, { size: 32 })] });
  const slot0 = BigInt(await slot(0n));
  const liq = BigInt(await slot(3n));
  const sqrtP = Number(slot0 & ((1n << 160n) - 1n)) / Q96; // sqrt(token1 per token0)
  const L = Number(liq & ((1n << 128n) - 1n)) / 1e18;
  const x0 = L / sqrtP;
  const y1 = L * sqrtP;
  const [usd, eth] = usdIs0 ? [x0, y1] : [y1, x0];
  return { price: usd / eth, base: eth, quote: usd, fee: key.fee / 1e6 };
}
