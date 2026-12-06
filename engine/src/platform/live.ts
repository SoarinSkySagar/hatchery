import { AccountId, Hbar, TransferTransaction, type PrivateKey } from '@hashgraph/sdk';
import { createPublicClient, createWalletClient, formatEther, http, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from '../evm/sepoliaFees';
import { loadFleetConfig } from '../evm/fleet';
import { hAbi, hederaPublic, loadHederaConfig } from '../evm/hederaEvm';
import { liveHederaLow } from '../evm/venues';
import { createChildAccount } from '../hedera/accounts';
import { clientFor, createOperator, withRetry } from '../hedera/client';
import { buildLiveCtx, platformAddress, platformEns } from '../tree/ctx';
import { fileStore } from '../tree/store';
import { liveBalances, mirrorHbar } from './balances';
import { sepoliaKeyName } from './desks';
import { fundsService, type EthPort, type FundsChain, type FundsDeps, type FundsService, type HbarPort, type SepoliaChain, type SepoliaFunds } from './funds';
import { userDir, type User } from './registry';
import { signupLimitsFromEnv, type SignupDeps } from './signup';

/** HBAR the operator gives a new user root as a fee float (spec decision 3); the user's own HBAR deposits do the rest. */
export const ROOT_HBAR = 5;

/**
 * The live signup dependencies: Sepolia ENS through the platform's ENS adapter (the ENS writer when set, the platform
 * wallet otherwise; the platform wallet owns the names either way), Hedera through the operator. The user's tree
 * queues its agents' names (the user's engine writes them in the background).
 */
export async function liveSignupDeps(env: Record<string, string>, dir: string, extra: Pick<SignupDeps, 'onReady' | 'log'> = {}): Promise<SignupDeps> {
  const ens = await platformEns(env);
  const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
  return {
    dir,
    platformName: env.ENS_PARENT_NAME!,
    ensOwner: platformAddress(env),
    ens,
    // control [root key, operator key]; the operator pays and funds it
    createRootAccount: () => withRetry(() => createChildAccount(op.client, op.key, ROOT_HBAR)),
    ctxFor: (dataDir, root) => buildLiveCtx(env, dataDir, root, { handleSignals: false }, { ensQueue: true }), // the platform owns shutdown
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

// ---- the user's own Sepolia root wallet (eth-desk) ----

const viemKey = (k: PrivateKey) => `0x${k.toStringRaw()}` as Hex;

/** The user's Sepolia root (address and key from the user's key store), or null before the first ETH desk start. */
export function userSepoliaRoot(dir: string, u: User): { address: Hex; key: PrivateKey } | null {
  if (!u.sepoliaRoot) return null;
  const keys = fileStore(userDir(dir, u.username)).keys;
  const name = sepoliaKeyName(u.rootName);
  return keys.has(name) ? { address: u.sepoliaRoot as Hex, key: keys.get(name) } : null;
}

/** The Sepolia mock tUSD (config/sepolia.json) and ETH, read through SEPOLIA_RPC_URL. */
export function liveSepoliaChain(env: Record<string, string>): SepoliaChain {
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const token = loadFleetConfig().tUSD;
  const abi = hAbi('MockERC20');
  const read = (functionName: string, args: unknown[]) => pub.readContract({ address: token, abi, functionName, args } as never) as Promise<bigint>;
  return {
    tusd: async (a) => Number(formatEther(await read('balanceOf', [a]))),
    allowance: async (o, sp) => Number(formatEther(await read('allowance', [o, sp]))),
    eth: async (a) => Number(formatEther(await pub.getBalance({ address: a }))),
  };
}

/**
 * Sepolia ETH and tUSD sent from the user's Sepolia root, signed by its key. Never retried: a send whose receipt timed
 * out may still land, and a second one would pay twice.
 */
export function liveSepoliaSenders(env: Record<string, string>): { eth: EthPort; sendTusd: SepoliaFunds['sendTusd'] } {
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const token = loadFleetConfig().tUSD;
  const abi = hAbi('MockERC20');
  const wallet = (key: PrivateKey) => {
    const account = privateKeyToAccount(viemKey(key));
    return { account, w: createWalletClient({ account, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) }) };
  };
  const mined = async (hash: Hex) => {
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`reverted ${hash}`);
    return hash;
  };
  return {
    eth: {
      balance: async (a) => Number(formatEther(await pub.getBalance({ address: a as Hex }))),
      async transfer(_from, key, to, eth) {
        const { account, w } = wallet(key);
        return mined(await w.sendTransaction({ to: to as Hex, value: parseEther(eth.toFixed(18)), account, chain: sepolia }));
      },
    },
    async sendTusd(key, to, usd) {
      const { account, w } = wallet(key);
      return mined(await w.writeContract({ address: token, abi, functionName: 'transfer', args: [to, parseEther(usd.toFixed(12))], account, chain: sepolia } as never));
    },
  };
}

/** The live funds service of the platform API (`/api/u/:username/funds`, `/api/u/:username/desks`, `/api/withdraw`). */
export function liveFunds(env: Record<string, string>, dir: string, extra: Pick<FundsDeps, 'record' | 'log'> = {}): FundsService {
  const senders = liveSepoliaSenders(env);
  return fundsService({
    sepolia: {
      chain: liveSepoliaChain(env),
      eth: senders.eth,
      sendTusd: senders.sendTusd,
      tokenAddress: loadFleetConfig().tUSD,
      root: (u) => userSepoliaRoot(dir, u),
    },
    chain: liveFundsChain(),
    hbar: liveHbarPort(),
    sendTusd: liveTusdSender(env),
    tokenAddress: loadHederaConfig().tUSD,
    treeOf: (u) => fileStore(userDir(dir, u.username)).load(),
    rootKey: (u) => fileStore(userDir(dir, u.username)).keys.get(u.rootName),
    ...extra,
  });
}
