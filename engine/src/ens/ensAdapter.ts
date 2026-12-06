import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, encodeFunctionData, http, nonceManager, toHex, type Hex, type Transport } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { packetToBytes } from 'viem/ens';
import { withTxRetry } from '../evm/retry';
import { sepolia } from 'viem/chains';

const abi = (n: string) => JSON.parse(readFileSync(new URL(`../../abi/${n}.json`, import.meta.url), 'utf8'));

// ENSv2 Sepolia deployment, see docs/notes/ensv2.md
export const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4' as const;
const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991' as const;
const USER_REGISTRY_IMPL = '0x9bd8a88719068d09ecee662f36c0e3856708366a' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
// nybbles 0..19 of lower roles plus their admin counterparts
const ROLES_ALL = BigInt('0x' + '1'.repeat(20)) | (BigInt('0x' + '1'.repeat(20)) << 128n);

export interface Records {
  text?: Record<string, string>;
  addr?: Record<number, `0x${string}`>;
}

/**
 * Read-only ENS records on Sepolia (no key): the API's ENS search reads a name's records through it. Unlike the
 * adapter's getText/getAddr it does not swallow failures: an unreachable RPC throws, a name without the record is null.
 */
export function createEnsReader(opts: { rpcUrl: string; transport?: Transport }) {
  const pub = createPublicClient({ chain: sepolia, transport: opts.transport ?? http(opts.rpcUrl) });
  return {
    getText: async (name: string, key: string): Promise<string | null> => (await pub.getEnsText({ name, key })) ?? null,
    getAddr: async (name: string, coinType: number): Promise<string | null> => (await pub.getEnsAddress({ name, coinType: BigInt(coinType) })) ?? null,
  };
}

export interface EnsAdapterOptions {
  rpcUrl: string;
  privateKey: Hex;
  /** PermissionedResolver that serves the parent name's records. Defaults to the parent's own resolver. */
  resolver?: Hex;
}

export function createEnsAdapter(opts: EnsAdapterOptions) {
  const account = privateKeyToAccount(opts.privateKey, { nonceManager });
  const transport = http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  const regAbi = abi('UserRegistryImpl'); // ETHRegistry exposes the same registry functions
  const resolverAbi = abi('PermissionedResolverImpl');

  const send = async (req: Parameters<typeof wallet.writeContract>[0]): Promise<Hex> => {
    const hash = await withTxRetry(account.address, () => wallet.writeContract(req));
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`transaction reverted: ${hash}`);
    return hash;
  };
  const read = <T>(address: Hex, a: unknown, functionName: string, args: unknown[]) =>
    pub.readContract({ address, abi: a as never, functionName, args } as never) as Promise<T>;

  /** Registry that holds the direct children of `name` (a name ending in .eth). */
  async function childRegistry(name: string, create: boolean): Promise<Hex> {
    const labels = name.split('.');
    if (labels.pop() !== 'eth') throw new Error('only .eth names are supported');
    let registry: Hex = ETH_REGISTRY;
    for (let i = labels.length - 1; i >= 0; i--) {
      const label = labels[i]!;
      let sub = await read<Hex>(registry, regAbi, 'getSubregistry', [label]);
      if (/^0x0+$/.test(sub)) {
        if (!create) throw new Error(`${labels.slice(i).join('.')}.eth has no subregistry`);
        sub = await deployRegistry();
        const tokenId = await read<bigint>(registry, regAbi, 'findTokenId', [label]);
        await send({ address: registry, abi: regAbi, functionName: 'setSubregistry', args: [tokenId, sub], account, chain: sepolia });
      }
      registry = sub;
    }
    return registry;
  }

  async function deployRegistry(): Promise<Hex> {
    const salt = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
    const data = encodeFunctionData({ abi: regAbi, functionName: 'initialize', args: [[{ account: account.address, roleBitmap: ROLES_ALL }]] });
    const proxy = await read<Hex>(FACTORY, abi('VerifiableFactory'), 'predictProxyAddress', [account.address, salt]);
    await send({ address: FACTORY, abi: abi('VerifiableFactory'), functionName: 'deployProxy', args: [USER_REGISTRY_IMPL, salt, data], account, chain: sepolia });
    return proxy;
  }

  async function resolverFor(name: string): Promise<Hex> {
    if (opts.resolver) return opts.resolver;
    const parent = name.split('.').slice(1).join('.');
    const registry = await childRegistry(parent.split('.').slice(1).join('.'), false);
    return read<Hex>(registry, regAbi, 'getResolver', [parent.split('.')[0]]);
  }

  return {
    account,

    async createSubname(parent: string, label: string, owner: Hex): Promise<string> {
      const registry = await childRegistry(parent, true);
      const parentLabels = parent.split('.');
      const parentRegistry = await childRegistry(parentLabels.slice(1).join('.'), false);
      const parentExpiry = await read<bigint>(parentRegistry, regAbi, 'findExpiry', [parentLabels[0]]);
      const wanted = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
      const expiry = wanted < parentExpiry ? wanted : parentExpiry;
      const resolver = opts.resolver ?? (await resolverFor(`${label}.${parent}`));
      await send({ address: registry, abi: regAbi, functionName: 'register', args: [label, owner, ZERO, resolver, ROLES_ALL, expiry], account, chain: sepolia });
      return `${label}.${parent}`;
    },

    /** All records in one transaction through the resolver's multicall. Returns the tx hash. */
    async setRecords(name: string, rec: Records): Promise<Hex[]> {
      const resolver = await resolverFor(name);
      const dns = toHex(packetToBytes(name));
      const calls: Hex[] = [
        ...Object.entries(rec.text ?? {}).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, k, v] })),
        ...Object.entries(rec.addr ?? {}).map(([coin, a]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, BigInt(coin), a] })),
      ];
      if (calls.length === 0) return [];
      return [await send({ address: resolver, abi: resolverAbi, functionName: 'multicall', args: [calls], account, chain: sepolia })];
    },

    /** The resolver contract that serves `name`. */
    resolverOf: (name: string) => resolverFor(name),

    async getText(name: string, key: string): Promise<string | null> {
      try {
        return (await pub.getEnsText({ name, key })) ?? null;
      } catch {
        return null;
      }
    },

    async getAddr(name: string, coinType: number): Promise<string | null> {
      try {
        return (await pub.getEnsAddress({ name, coinType: BigInt(coinType) })) ?? null;
      } catch {
        return null;
      }
    },

    /** True while the subname is registered (owner non-zero). */
    async isRegistered(name: string): Promise<boolean> {
      const labels = name.split('.');
      const registry = await childRegistry(labels.slice(1).join('.'), false);
      const owner = await read<Hex>(registry, regAbi, 'findOwner', [labels[0]]);
      return !/^0x0+$/.test(owner);
    },

    /**
     * Unregister a subname. Records live on the resolver and survive unregistration (an
     * unregistered name falls back to the parent's resolver), so pass `clearTextKeys` to blank them.
     */
    async removeSubname(name: string, clearTextKeys: string[] = []): Promise<Hex> {
      if (clearTextKeys.length) {
        const resolver = await resolverFor(name);
        const dns = toHex(packetToBytes(name));
        const calls = clearTextKeys.map((k) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, k, ''] }));
        await send({ address: resolver, abi: resolverAbi, functionName: 'multicall', args: [calls], account, chain: sepolia });
      }
      const labels = name.split('.');
      const registry = await childRegistry(labels.slice(1).join('.'), false);
      const tokenId = await read<bigint>(registry, regAbi, 'findTokenId', [labels[0]]);
      return send({ address: registry, abi: regAbi, functionName: 'unregister', args: [tokenId], account, chain: sepolia });
    },
  };
}
