import { createPublicClient, formatEther, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import type { SignupDeps } from './signup';

/** Hedera testnet mirror node, account records. */
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1/accounts';

/** HBAR held by a Hedera testnet account, from the mirror node. Throws when it cannot be read. */
export async function mirrorHbar(accountId: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!/^\d+\.\d+\.\d+$/.test(accountId)) throw new Error(`not a Hedera account id: ${accountId}`);
  const r = await fetchImpl(`${MIRROR}/${accountId}`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`mirror node answered ${r.status}`);
  const j = (await r.json()) as { balance?: { balance?: unknown } };
  const tinybars = j.balance?.balance;
  if (typeof tinybars !== 'number' || !Number.isFinite(tinybars)) throw new Error('mirror node sent no balance');
  return tinybars / 1e8;
}

/** Sepolia ETH held by an address, through a public client. */
export const sepoliaEthReader = (client: { getBalance(a: { address: Hex }): Promise<bigint> }) => async (address: Hex): Promise<number> =>
  Number(formatEther(await client.getBalance({ address })));

/** The live balance readers of the signup admission check. */
export function liveBalances(env: Record<string, string>, fetchImpl: typeof fetch = fetch): SignupDeps['balances'] {
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL!) });
  return { sepoliaEth: sepoliaEthReader(pub), hbar: (id) => mirrorHbar(id, fetchImpl) };
}
