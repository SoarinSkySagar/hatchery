import { readFileSync } from 'node:fs';
import { parseEther, type Hex } from 'viem';
import { hAbi, hederaPublic, hederaWallet, loadHederaConfig } from '../evm/hederaEvm';
import { withTxRetry } from '../evm/retry';
import { hederaIO, makeVenue } from '../evm/venues';
import { createChildAccount } from '../hedera/accounts';
import { createOperator, withRetry } from '../hedera/client';
import { loadDesk } from '../stack/desk';
import { buildLiveCtx, platformEns } from '../tree/ctx';
import { liveBalances } from './balances';
import { signupLimitsFromEnv, type SignupDeps } from './signup';

/** HBAR the operator gives a new user root for its own fees (spec decision 3). */
export const ROOT_HBAR = 30;

/** Mint test tUSD on Hedera EVM (MockERC20.mint is public), sent by the operator. */
export function tusdMinter(env: Record<string, string>) {
  const cfg = loadHederaConfig();
  const pub = hederaPublic();
  const { account, wallet } = hederaWallet(env.HEDERA_OPERATOR_KEY as Hex);
  const abi = hAbi('MockERC20');
  return async (to: Hex, usd: number) => {
    const h = await withTxRetry(account.address, () => wallet.writeContract({ address: cfg.tUSD, abi, functionName: 'mint', args: [to, parseEther(String(usd))], account, chain: wallet.chain } as never), 8, false);
    const r = await pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error(`tUSD mint reverted ${h}`);
    return h;
  };
}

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
    mint: tusdMinter(env),
    ctxFor: (dataDir, root) => buildLiveCtx(env, dataDir, root, { handleSignals: false }), // the platform owns shutdown
    venueFor: (root) => makeVenue('hedera', hederaIO(env, root)),
    desk: loadDesk(readFileSync(new URL('../../../templates/hbar-desk.yaml', import.meta.url), 'utf8')),
    // admission: PLATFORM_MAX_USERS, SIGNUP_DAILY_MAX, SIGNUP_MIN_SEPOLIA_ETH, SIGNUP_MIN_HBAR
    limits: signupLimitsFromEnv(env),
    balances: liveBalances(env),
    ...extra,
  };
}
