import { Client, Hbar, PrivateKey } from '@hashgraph/sdk';

export const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';

export function parseKey(hex: string): PrivateKey {
  return PrivateKey.fromStringECDSA(hex.replace(/^0x/, ''));
}

/** A testnet client where `accountId` pays fees and signs with `key`. */
export function clientFor(accountId: string, key: PrivateKey): Client {
  // The SDK's default fee cap is too low once a topic's key list holds many children (a big transaction costs more)
  return Client.forTestnet().setOperator(accountId, key).setDefaultMaxTransactionFee(new Hbar(20));
}

export interface Operator {
  accountId: string;
  key: PrivateKey;
  client: Client;
}

export function createOperator(accountId: string, keyHex: string): Operator {
  const key = parseKey(keyHex);
  return { accountId, key, client: clientFor(accountId, key) };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry transient network errors (BUSY, platform not active, timeouts) with backoff. */
export async function withRetry<T>(f: () => Promise<T>, tries = 6): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await f();
    } catch (e) {
      last = e;
      if (!/BUSY|PLATFORM|UNAVAILABLE|timeout|ECONN|unhealthy|fetch failed/i.test(String(e))) throw e;
      await sleep(3000 * (i + 1));
    }
  }
  throw last;
}
