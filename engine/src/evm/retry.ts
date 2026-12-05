import { nonceManager, type Address } from 'viem';
import { sepolia } from 'viem/chains';

const TRANSIENT = /in-flight transaction limit|gapped-nonce|nonce too low|nonce has already been used|replacement transaction underpriced|already known/i;

/**
 * Run a transaction send, retrying transient mempool errors. Some accounts (for example ones MetaMask upgraded with an
 * EIP-7702 delegation) may only have one transaction in flight, and public RPCs return stale nonces. On a failure
 * the local nonce counter is reset so a skipped nonce can never wedge later sends.
 */
export async function withTxRetry<T>(address: Address, send: () => Promise<T>, tries = 8): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await send();
    } catch (e) {
      last = e;
      nonceManager.reset({ address, chainId: sepolia.id });
      if (!TRANSIENT.test(String(e)) && !TRANSIENT.test(JSON.stringify((e as { details?: string }).details ?? ''))) throw e;
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
    }
  }
  throw last;
}
