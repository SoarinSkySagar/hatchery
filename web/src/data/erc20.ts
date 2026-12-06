/**
 * Just enough ABI encoding for the deposit panel: `mint(address,uint256)` and `transfer(address,uint256)` on the test
 * tUSD contract, and decimal amounts as integers. No wallet library: the calls go straight to MetaMask.
 */

const SELECTOR = {
  /** keccak256("transfer(address,uint256)")[0..4] */
  transfer: 'a9059cbb',
  /** keccak256("mint(address,uint256)")[0..4] */
  mint: '40c10f19',
} as const;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const word = (hex: string) => hex.padStart(64, '0');

/** Call data for `fn(to, amount)`; `amount` in the token's smallest unit. */
export function encodeCall(fn: keyof typeof SELECTOR, to: string, amount: bigint): `0x${string}` {
  if (!ADDRESS.test(to)) throw new Error(`not an address: ${to}`);
  if (amount < 0n || amount >= 1n << 256n) throw new Error('amount out of range');
  return `0x${SELECTOR[fn]}${word(to.slice(2).toLowerCase())}${word(amount.toString(16))}`;
}

/**
 * A decimal amount ("12.5") as an integer with `decimals` decimals, or null when it is not a positive number with at
 * most `maxDecimals` decimals (HBAR on the JSON-RPC relay: 18 decimals, but nothing below a tinybar, so 8).
 */
export function parseAmount(text: string, decimals: number, maxDecimals = decimals): bigint | null {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (!m) return null;
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > maxDecimals) return null;
  const v = BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return v > 0n ? v : null;
}

export const toQuantity = (v: bigint): `0x${string}` => `0x${v.toString(16)}`;
