import { readFileSync } from 'node:fs';
import type { PrivateKey } from '@hashgraph/sdk';
import { createPublicClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { createEnsAdapter, ETH_REGISTRY } from '../ens/ensAdapter';
import { createOperator } from '../hedera/client';
import { createIdentity } from '../identity/erc8004';
import { hcsLogger, liveHedera } from './live';
import { existsSync } from 'node:fs';
import { createFleet } from '../evm/fleet';
import { noopFleet, type EngineCtx } from './ports';
import { Journal } from '../proofs/journal';
import { acquireLock, type LockOptions } from './lock';
import { EnsQueue, queuedEns } from './ensQueue';
import { fileStore } from './store';

/** A user's own root agent (v3): its ENS name, Hedera account and key. */
export interface UserRoot {
  name: string;
  accountId: string;
  key: PrivateKey;
}

/** The tree's root: the operator under ENS_PARENT_NAME, or a user's own root agent when given. */
export function rootIdentity(env: Record<string, string>, op: { accountId: string; key: PrivateKey }, root?: UserRoot) {
  return root
    ? { rootName: root.name, rootAccountId: root.accountId, rootKey: root.key }
    : { rootName: env.ENS_PARENT_NAME!, rootAccountId: op.accountId, rootKey: op.key };
}

/** The platform wallet's address (SEPOLIA_ROOT_KEY): it owns every name under ENS_PARENT_NAME. */
export const platformAddress = (env: Record<string, string>) => privateKeyToAccount(env.SEPOLIA_ROOT_KEY as Hex).address;

/** Transactions the ENS writer keeps in flight at most. */
export const ENS_WRITER_PIPELINE = 4;

/**
 * The ENS adapter for names under ENS_PARENT_NAME, writing through that name's resolver. With ENS_WRITER_KEY (a plain
 * EOA the platform granted roles to, scripts/ens-writer-setup.ts; the platform sets it only after checking those
 * roles) the writer signs and pipelines every ENS write, and the platform wallet is co-admin of the registries it
 * deploys; without it the delegated platform wallet writes, one transaction at a time.
 */
export async function platformEns(env: Record<string, string>) {
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL!) });
  const abi = JSON.parse(readFileSync(new URL('../../abi/UserRegistryImpl.json', import.meta.url), 'utf8'));
  const platformName = env.ENS_PARENT_NAME!;
  const resolver = (await pub.readContract({ address: ETH_REGISTRY, abi, functionName: 'getResolver', args: [platformName.replace(/\.eth$/, '')] })) as Hex;
  const writer = env.ENS_WRITER_KEY as Hex | undefined;
  return writer
    ? createEnsAdapter({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: writer, resolver, coAdmin: platformAddress(env), pipeline: ENS_WRITER_PIPELINE })
    : createEnsAdapter({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: env.SEPOLIA_ROOT_KEY as Hex, resolver });
}

export interface LiveCtxOptions {
  /** v3 user trees: durable agents' names go through the tree's ENS queue (`<dataDir>/ens-queue.json`). */
  ensQueue?: boolean;
}

/**
 * Wire the engine to the real chains from the env. Needs HEDERA_*, SEPOLIA_*, ENS_PARENT_NAME, API_URL.
 * With `root` the tree belongs to a user's root agent (v3); the operator still pays Hedera fees and the platform wallet
 * still owns and writes every ENS name (all under ENS_PARENT_NAME, served by its resolver).
 * `lock.handleSignals: false` (the platform): the data-dir lock installs no process handlers; close() releases it.
 */
export async function buildLiveCtx(env: Record<string, string>, dataDir: string, root?: UserRoot, lock?: LockOptions, opts: LiveCtxOptions = {}): Promise<EngineCtx & { close(): void; journal: Journal }> {
  const release = acquireLock(dataDir, lock); // one writer at a time
  const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
  const { rootName, rootAccountId, rootKey } = rootIdentity(env, op, root);
  const key = env.SEPOLIA_ROOT_KEY as Hex;
  let ens: Awaited<ReturnType<typeof platformEns>>;
  try {
    ens = await platformEns(env);
  } catch (e) {
    op.client.close(); // nothing half-built is kept: the lock and the client go with the failure
    release();
    throw e;
  }
  // ERC-8004 identities stay with the platform wallet (it owns them); their ENSIP-25 link is an ENS write
  const identity = createIdentity({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key, ens });
  const store = fileStore(dataDir);
  const hedera = liveHedera(op.client);
  const ensQueue = opts.ensQueue ? new EnsQueue(`${dataDir}/ens-queue.json`) : undefined;
  // with a queue, a record write on a name still waiting there joins its job instead of racing its creation
  const ensPort = ensQueue ? queuedEns(ens, ensQueue) : ens;
  const linkKey = (id: bigint) => `agent-registration[${identity.registryInterop}][${id}]`;
  const base = {
    store, hedera, ens: ensPort, ...(ensQueue ? { ensQueue } : {}),
    identity: {
      registerAgent: identity.registerAgent,
      linkEnsName: (name: string, id: bigint) => ensPort.setRecords(name, { text: { [linkKey(id)]: '1' } }),
      linkKey,
    },
    // The real FleetGuard registry when config/sepolia.json exists (Task 9), otherwise a no-op
    fleet: existsSync(new URL('../../../config/sepolia.json', import.meta.url)) ? createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key }) : noopFleet,
    rootName, rootAccountId, rootKey,
    // the platform wallet owns every name, whoever signs the writes
    ensOwner: platformAddress(env), apiUrl: env.API_URL ?? 'http://localhost:8787',
  };
  const journal = new Journal(`${dataDir}/journal`);
  return { ...base, journal, log: hcsLogger(base, journal), close: () => { op.client.close(); release(); } };
}
