import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, encodeFunctionData, http, nonceManager, toHex, type Hex, type Transport } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { packetToBytes } from 'viem/ens';
import { NoncePipeline } from '../evm/noncePipeline';
import { withTxRetry } from '../evm/retry';
import { sepolia } from 'viem/chains';

const abi = (n: string) => JSON.parse(readFileSync(new URL(`../../abi/${n}.json`, import.meta.url), 'utf8'));

// ENSv2 Sepolia deployment, see docs/notes/ensv2.md
export const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4' as const;
export const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991' as const;
export const USER_REGISTRY_IMPL = '0x9bd8a88719068d09ecee662f36c0e3856708366a' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
// nybbles 0..19 of lower roles plus their admin counterparts
export const ROLES_ALL = BigInt('0x' + '1'.repeat(20)) | (BigInt('0x' + '1'.repeat(20)) << 128n);

export interface Records {
  text?: Record<string, string>;
  addr?: Record<number, `0x${string}`>;
}

/**
 * The resolver calls that write a name's records: one `setText` per text record and one `setAddress` per coin type,
 * sent together as ONE transaction through the resolver's `multicall(bytes[])`.
 */
export function recordCalls(name: string, rec: Records, resolverAbi: unknown = abi('PermissionedResolverImpl')): Hex[] {
  const dns = toHex(packetToBytes(name));
  const enc = (functionName: string, args: unknown[]) => encodeFunctionData({ abi: resolverAbi, functionName, args } as never) as Hex;
  return [
    ...Object.entries(rec.text ?? {}).map(([k, v]) => enc('setText', [dns, k, v])),
    ...Object.entries(rec.addr ?? {}).map(([coin, a]) => enc('setAddress', [dns, BigInt(coin), a])),
  ];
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
  /** The key that signs every ENS write: the platform wallet, or the dedicated ENS writer (ENS_WRITER_KEY). */
  privateKey: Hex;
  /** PermissionedResolver that serves the parent name's records. Defaults to the parent's own resolver. */
  resolver?: Hex;
  /**
   * The platform wallet when a separate writer signs: it is made a co-admin of every registry the writer deploys, so
   * the platform keeps full control of the names (and can write them itself again without the writer).
   */
  coAdmin?: Hex;
  /**
   * The signer is a plain EOA (no EIP-7702 delegation): send up to this many transactions with consecutive nonces
   * before the first is mined (NoncePipeline). Unset: one transaction at a time (withTxRetry), as the delegated
   * platform wallet requires.
   */
  pipeline?: number;
  /** Tests: a fake chain. */
  transport?: Transport;
  pollingInterval?: number;
  receiptTimeoutMs?: number;
}

/** One pipeline per sending address for the whole process: every user's engine shares the writer's nonces. */
const pipelines = new Map<string, NoncePipeline<unknown>>();
export function createEnsAdapter(opts: EnsAdapterOptions) {
  const account = privateKeyToAccount(opts.privateKey, opts.pipeline ? {} : { nonceManager });
  const transport = opts.transport ?? http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport, ...(opts.pollingInterval ? { pollingInterval: opts.pollingInterval } : {}) });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  const regAbi = abi('UserRegistryImpl'); // ETHRegistry exposes the same registry functions
  const resolverAbi = abi('PermissionedResolverImpl');
  const factoryAbi = abi('VerifiableFactory');
  type Req = Parameters<typeof wallet.writeContract>[0];
  // per adapter (one per engine; a user's names are written by one engine at a time)
  /** Child registries being made, by parent name (one deployment per name even when several children wait for it). */
  const making = new Map<string, Promise<Hex>>();
  /** Registries deployed whose attachment failed: the retry attaches this one instead of deploying another. */
  const deployed = new Map<string, Hex>();
  /** Registries attached by this process, by name: a lagging RPC read must never make a second one. */
  const attached = new Map<string, Hex>();

  const pipeKey = `${account.address.toLowerCase()}:${opts.pipeline ?? 0}`;
  let pipe = opts.pipeline ? (pipelines.get(pipeKey) as NoncePipeline<Req> | undefined) : undefined;
  if (opts.pipeline && !pipe) {
    pipe = new NoncePipeline<Req>({
      nonce: () => pub.getTransactionCount({ address: account.address, blockTag: 'pending' }),
      send: (req, nonce) => wallet.writeContract({ ...req, nonce } as Req),
      async mined(hash) {
        let replaced: string | undefined;
        const r = await pub.waitForTransactionReceipt({ hash, timeout: opts.receiptTimeoutMs ?? 180_000, onReplaced: (x) => { replaced = x.reason; } });
        // a different transaction took this nonce (a stale nonce read): this one never ran
        if (replaced && replaced !== 'repriced') throw new Error(`transaction ${hash} was ${replaced}`);
        return r.status === 'success';
      },
    });
    pipelines.set(pipeKey, pipe as NoncePipeline<unknown>);
  }

  const send = async (req: Req): Promise<Hex> => {
    if (pipe) return pipe.submit(req);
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
      const here = `${labels.slice(i).join('.')}.eth`;
      let sub = await read<Hex>(registry, regAbi, 'getSubregistry', [label]);
      if (/^0x0+$/.test(sub)) sub = attached.get(here.toLowerCase()) ?? sub;
      if (/^0x0+$/.test(sub)) {
        if (!create) throw new Error(`${here} has no subregistry`);
        sub = await attachRegistry(here, registry, label);
      }
      registry = sub;
    }
    return registry;
  }

  /** Deploy a registry for `name`'s children and attach it (2 transactions), once per name in this process. */
  function attachRegistry(name: string, parentRegistry: Hex, label: string): Promise<Hex> {
    const key = name.toLowerCase();
    let p = making.get(key);
    if (!p) {
      p = (async () => {
        const sub = deployed.get(key) ?? (await deployRegistry());
        deployed.set(key, sub);
        const tokenId = await read<bigint>(parentRegistry, regAbi, 'findTokenId', [label]);
        await send({ address: parentRegistry, abi: regAbi, functionName: 'setSubregistry', args: [tokenId, sub], account, chain: sepolia });
        deployed.delete(key);
        attached.set(key, sub);
        return sub;
      })().finally(() => making.delete(key));
      making.set(key, p);
    }
    return p;
  }

  async function deployRegistry(): Promise<Hex> {
    const salt = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
    // the signer administers what it deploys; the platform wallet too when a separate writer signs
    const grants = [{ account: account.address, roleBitmap: ROLES_ALL }];
    if (opts.coAdmin && opts.coAdmin.toLowerCase() !== account.address.toLowerCase()) grants.push({ account: opts.coAdmin, roleBitmap: ROLES_ALL });
    const data = encodeFunctionData({ abi: regAbi, functionName: 'initialize', args: [grants] });
    const proxy = await read<Hex>(FACTORY, factoryAbi, 'predictProxyAddress', [account.address, salt]);
    await send({ address: FACTORY, abi: factoryAbi, functionName: 'deployProxy', args: [USER_REGISTRY_IMPL, salt, data], account, chain: sepolia });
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
    /** True when sends are pipelined (a plain-EOA writer): the ENS queue may run several jobs at once. */
    pipelined: !!pipe,

    /** One transaction (`register`) when the parent's registry exists; the first child of a name adds 2 (deploy + attach). */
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

    /** All records (text and addr) in ONE transaction through the resolver's multicall. Returns the tx hash. */
    async setRecords(name: string, rec: Records): Promise<Hex[]> {
      const calls = recordCalls(name, rec, resolverAbi);
      if (calls.length === 0) return [];
      const resolver = await resolverFor(name);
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
     * The two transactions are independent and go out together.
     */
    async removeSubname(name: string, clearTextKeys: string[] = []): Promise<Hex> {
      const labels = name.split('.');
      const clear = clearTextKeys.length
        ? (async () => send({ address: await resolverFor(name), abi: resolverAbi, functionName: 'multicall', args: [recordCalls(name, { text: Object.fromEntries(clearTextKeys.map((k) => [k, ''])) }, resolverAbi)], account, chain: sepolia }))()
        : Promise.resolve(undefined);
      const unregister = (async () => {
        const registry = await childRegistry(labels.slice(1).join('.'), false);
        const tokenId = await read<bigint>(registry, regAbi, 'findTokenId', [labels[0]]);
        return send({ address: registry, abi: regAbi, functionName: 'unregister', args: [tokenId], account, chain: sepolia });
      })();
      const [, hash] = await Promise.all([clear, unregister]);
      return hash;
    },
  };
}
