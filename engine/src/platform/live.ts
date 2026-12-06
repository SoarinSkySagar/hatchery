import { readFileSync } from 'node:fs';
import { AccountId, Hbar, TransferTransaction } from '@hashgraph/sdk';
import { formatEther, parseEther, type Hex } from 'viem';
import { hAbi, hederaPublic, loadHederaConfig } from '../evm/hederaEvm';
import { hederaIO, liveHederaLow, makeVenue } from '../evm/venues';
import { createChildAccount } from '../hedera/accounts';
import { clientFor, createOperator, withRetry } from '../hedera/client';
import { loadDesk } from '../stack/desk';
import { buildLiveCtx, platformEns } from '../tree/ctx';
import { fileStore } from '../tree/store';
import { liveBalances, mirrorHbar } from './balances';
import { fundsService, type FundsChain, type FundsDeps, type FundsService, type HbarPort } from './funds';
import { userDir } from './registry';
import { signupLimitsFromEnv, type SignupDeps } from './signup';

/** HBAR the operator gives a new user root as a fee float (spec decision 3); the user's own HBAR deposits do the rest. */
export const ROOT_HBAR = 5;

/** The live signup dependencies: Sepolia ENS through the platform wallet, Hedera through the operator. */
export async function liveSignupDeps(env: Record<string, string>, dir: string, extra: Pick<SignupDeps, 'onReady' | 'log'> = {}): Promise<SignupDeps> {
  const ens = await platformEns(env);
  const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
  return {
    dir,
    platformName: env.ENS_PARENT_NAME!,
    ensOwner: ens.account.address,
    ens,
    // control [root key, operator key]; the operator pays and funds it
    createRootAccount: () => withRetry(() => createChildAccount(op.client, op.key, ROOT_HBAR)),
    ctxFor: (dataDir, root) => buildLiveCtx(env, dataDir, root, { handleSignals: false }), // the platform owns shutdown
    venueFor: (root) => makeVenue('hedera', hederaIO(env, root)),
    desk: loadDesk(readFileSync(new URL('../../../templates/hbar-desk.yaml', import.meta.url), 'utf8')),
    // admission: PLATFORM_MAX_USERS, SIGNUP_DAILY_MAX, SIGNUP_MIN_SEPOLIA_ETH, SIGNUP_MIN_HBAR
    limits: signupLimitsFromEnv(env),
    balances: liveBalances(env),
    ...extra,
  };
}

// ---- deposit model: balances, fee top-ups and withdrawals ----

/** tUSD through the Hedera JSON-RPC relay (as venues.ts reads it), HBAR from the mirror node. */
export function liveFundsChain(fetchImpl: typeof fetch = fetch): FundsChain {
  const cfg = loadHederaConfig();
  const pub = hederaPublic();
  const abi = hAbi('MockERC20');
  const read = (functionName: string, args: unknown[]) => pub.readContract({ address: cfg.tUSD, abi, functionName, args } as never) as Promise<bigint>;
  return {
    tusd: async (a) => Number(formatEther(await read('balanceOf', [a]))),
    allowance: async (o, s) => Number(formatEther(await read('allowance', [o, s]))),
    hbar: (id) => mirrorHbar(id, fetchImpl),
  };
}

/**
 * HBAR moves signed by the sender's own key (the user's root pays its own fee). Never retried: a transfer whose
 * receipt timed out may still have gone through, and a second one would send the money twice.
 */
export function liveHbarPort(fetchImpl: typeof fetch = fetch): HbarPort {
  return {
    balance: (id) => mirrorHbar(id, fetchImpl),
    async transfer(from, key, to, hbar) {
      const client = clientFor(from, key);
      try {
        // an EVM address is an alias: Hedera credits the account behind it (or creates one for it)
        const target = /^0x[0-9a-fA-F]{40}$/.test(to) ? AccountId.fromEvmAddress(0, 0, to) : AccountId.fromString(to);
        const amount = Hbar.fromTinybars(Math.round(hbar * 1e8));
        const res = await new TransferTransaction().addHbarTransfer(from, amount.negated()).addHbarTransfer(target, amount).execute(client);
        const receipt = await res.getReceipt(client);
        if (receipt.status.toString() !== 'SUCCESS') throw new Error(`HBAR transfer: ${receipt.status}`);
        return res.transactionId.toString();
      } finally {
        client.close();
      }
    },
  };
}

/** tUSD out of a user's root: an ERC-20 transfer signed by the root's key through the Hedera SDK (long-zero sender). */
export function liveTusdSender(env: Record<string, string>): FundsDeps['sendTusd'] {
  const low = liveHederaLow(env);
  const cfg = loadHederaConfig();
  const abi = hAbi('MockERC20');
  return (root, to: Hex, usd) => low.sdkCall(root.accountId, root.key, cfg.tUSD, abi, 'transfer', [to, parseEther(usd.toFixed(12))]);
}

/** The live funds service of the platform API (`/api/u/:username/funds`, `/api/withdraw`). */
export function liveFunds(env: Record<string, string>, dir: string, extra: Pick<FundsDeps, 'record' | 'log'> = {}): FundsService {
  return fundsService({
    chain: liveFundsChain(),
    hbar: liveHbarPort(),
    sendTusd: liveTusdSender(env),
    tokenAddress: loadHederaConfig().tUSD,
    treeOf: (u) => fileStore(userDir(dir, u.username)).load(),
    rootKey: (u) => fileStore(userDir(dir, u.username)).keys.get(u.rootName),
    ...extra,
  });
}
