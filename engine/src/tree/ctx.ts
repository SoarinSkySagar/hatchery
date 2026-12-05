import { readFileSync } from 'node:fs';
import { createPublicClient, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { createEnsAdapter, ETH_REGISTRY } from '../ens/ensAdapter';
import { createOperator } from '../hedera/client';
import { createIdentity } from '../identity/erc8004';
import { hcsLogger, liveHedera } from './live';
import { existsSync } from 'node:fs';
import { createFleet } from '../evm/fleet';
import { noopFleet, type EngineCtx } from './ports';
import { Journal } from '../proofs/journal';
import { acquireLock } from './lock';
import { fileStore } from './store';

/** Wire the engine to the real chains from the env. Needs HEDERA_*, SEPOLIA_*, ENS_PARENT_NAME, API_URL. */
export async function buildLiveCtx(env: Record<string, string>, dataDir: string): Promise<EngineCtx & { close(): void; journal: Journal }> {
  const release = acquireLock(dataDir); // one writer at a time
  const rootName = env.ENS_PARENT_NAME!;
  const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL!) });
  const abi = JSON.parse(readFileSync(new URL('../../abi/UserRegistryImpl.json', import.meta.url), 'utf8'));
  const resolver = (await pub.readContract({ address: ETH_REGISTRY, abi, functionName: 'getResolver', args: [rootName.replace(/\.eth$/, '')] })) as Hex;

  const key = env.SEPOLIA_ROOT_KEY as Hex;
  const ens = createEnsAdapter({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key, resolver });
  const identity = createIdentity({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key, ens });
  const store = fileStore(dataDir);
  const hedera = liveHedera(op.client);
  const base = {
    store, hedera, ens,
    identity: {
      registerAgent: identity.registerAgent,
      linkEnsName: identity.linkEnsName,
      linkKey: (id: bigint) => `agent-registration[${identity.registryInterop}][${id}]`,
    },
    // The real FleetGuard registry when config/sepolia.json exists (Task 9), otherwise a no-op
    fleet: existsSync(new URL('../../../config/sepolia.json', import.meta.url)) ? createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key }) : noopFleet,
    rootName, rootAccountId: op.accountId, rootKey: op.key,
    ensOwner: ens.account.address, apiUrl: env.API_URL ?? 'http://localhost:8787',
  };
  const journal = new Journal(`${dataDir}/journal`);
  return { ...base, journal, log: hcsLogger(base, journal), close: () => { op.client.close(); release(); } };
}
