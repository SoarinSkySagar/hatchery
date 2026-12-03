/** ERC-7930 interoperable address (EVM): version 0x0001, chain type 0x0000, chain ref, address. */
export function encodeInteropAddress(chainId: bigint, address: `0x${string}`): `0x${string}` {
  if (chainId < 0n) throw new Error('chainId must be non-negative');
  const addr = address.slice(2).toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(addr)) throw new Error('address must be 20 bytes');
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = '0' + ref;
  if (chainId === 0n) ref = '00';
  const refLen = (ref.length / 2).toString(16).padStart(2, '0');
  return `0x00010000${refLen}${ref}14${addr}`;
}
