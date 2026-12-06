import { createPublicClient, http, nonceManager, type Address, type Hex } from 'viem';
import { readEnv } from '../env';
import { bumpFees, confirmOrResend, currentFees, liveReceipts, RevertedTxError, sepolia, type ConfirmOptions, type Fees } from './sepoliaFees';

// "Missing or invalid parameters" (-32602): publicnode rejects a send now and then and accepts the same call seconds later
export const TRANSIENT = /in-flight transaction limit|gapped-nonce|nonce too low|nonce has already been used|replacement transaction underpriced|already known|Missing or invalid parameters/i;

/**
 * Run a transaction send, retrying transient mempool errors. Some accounts (for example ones MetaMask upgraded with an
 * EIP-7702 delegation) may only have one transaction in flight, and public RPCs return stale nonces. On a failure
 * the local nonce counter is reset so a skipped nonce can never wedge later sends.
 */
// One queue per sending address. A Sepolia account with an EIP-7702 delegation may have only ONE transaction pending;
// the epoch, keeper and ENS queue all send from the root, so in-process sends wait their turn until the last one is mined.
const queues = new Map<string, Promise<unknown>>();
let sepoliaPub: ReturnType<typeof createPublicClient> | undefined;
const pub = () => {
  if (!sepoliaPub) {
    let url = process.env.SEPOLIA_RPC_URL;
    try { url ??= readEnv().SEPOLIA_RPC_URL; } catch { /* no .env (tests): viem's default Sepolia RPC */ }
    sepoliaPub = createPublicClient({ chain: sepolia, transport: http(url) });
  }
  return sepoliaPub;
};

/** Fee overrides for a re-send of a dropped transaction (bumped); a first send passes none (the chain's floored fees). */
export type TxOverrides = Partial<Fees>;

/**
 * Like `sendWithRetry`, but sends from one address never overlap: on Sepolia (`confirm` true) the next send waits
 * until this one is mined. A send the node dropped (receipt timeout, unknown by hash) is sent again with the same
 * nonce and bumped fees (`send` receives them; senders that spread them into their request outbid the dropped one), a
 * few times, then fails with a clear error. Hedera relay sends pass `confirm = false` (no pending-tx limit there).
 */
export function withTxRetry<T>(address: Address, send: (o?: TxOverrides) => Promise<T>, tries = 8, confirm = true): Promise<T> {
  const key = address.toLowerCase();
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(async () => {
    const out = await sendWithRetry(address, () => send(), tries);
    if (confirm && typeof out === 'string' && /^0x[0-9a-f]{64}$/i.test(out)) {
      const p = pub();
      return (await confirmSend(address, out as Hex, (o) => sendWithRetry(address, () => send(o), tries) as Promise<Hex>, { ...liveReceipts(p), fees: () => currentFees(p) })) as T;
    }
    return out;
  });
  queues.set(key, run);
  return run;
}

/**
 * Confirm a send from the delegated platform wallet: the mined hash, or a re-send (same nonce: the dropped one never
 * counted, so the pending nonce is it again) with fees bumped 25% per attempt. A revert is left to the caller (it
 * reads the receipt), as before.
 */
export async function confirmSend(
  address: Address,
  first: Hex,
  resend: (o: TxOverrides) => Promise<Hex>,
  port: { receipt(h: Hex, ms: number): Promise<boolean | null>; known(h: Hex): Promise<boolean>; fees(): Promise<Fees> },
  opts: ConfirmOptions = {},
): Promise<Hex> {
  try {
    return await confirmOrResend({
      receipt: port.receipt,
      known: port.known,
      resend: async (bump) => {
        nonceManager.reset({ address, chainId: sepolia.id });
        return resend(bumpFees(await port.fees(), bump));
      },
    }, first, opts);
  } catch (e) {
    if (e instanceof RevertedTxError) return e.hash;
    throw e;
  }
}

async function sendWithRetry<T>(address: Address, send: () => Promise<T>, tries = 8): Promise<T> {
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
