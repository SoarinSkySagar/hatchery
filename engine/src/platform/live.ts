import { readFileSync } from 'node:fs';
import { hederaIO, makeVenue } from '../evm/venues';
import { createChildAccount } from '../hedera/accounts';
import { createOperator, withRetry } from '../hedera/client';
import { loadDesk } from '../stack/desk';
import { buildLiveCtx, platformEns } from '../tree/ctx';
import { liveBalances } from './balances';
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
