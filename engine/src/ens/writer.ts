import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createPublicClient, http, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { dbScopeOf } from '../db/install';
import { ensureRaterKey } from '../identity/reputation';
import { sepolia } from '../evm/sepoliaFees';
import { ETH_REGISTRY } from './ensAdapter';

/**
 * The ENS writer: a second platform key (a plain EOA, no EIP-7702 delegation) that signs every ENS write when set, so
 * ENS writes no longer queue behind the delegated platform wallet's keeper, registry and identity writes, and can be
 * pipelined (several transactions in flight). The platform wallet (SEPOLIA_ROOT_KEY) keeps owning hatchery.eth and
 * every name; it grants the writer roles on the registries and the resolver (scripts/ens-writer-setup.ts).
 *
 * ENSv2 permissions (EnhancedAccessControl, docs/notes/ensv2.md): every registry and the PermissionedResolver keep a
 * role bitmap per (resource, account); resource ROOT_RESOURCE (0) covers every name of that contract. Each role is one
 * nybble of the low 128 bits and its admin role sits 128 bits higher; an account may grant the roles whose admin role
 * it holds (`grantRootRoles(roleBitmap, account)`). The writer gets, on each contract, the regular roles the platform
 * wallet administers there (`--with-admin` adds the admin roles too).
 */

export const ENS_WRITER_FILE = 'ens-writer.key';
const LOW = (1n << 128n) - 1n;

/** Regular roles the holder may grant (its admin bit for them is set); with `admin`, those admin roles too. */
export function grantableRoles(held: bigint, admin = false): bigint {
  const regular = held & LOW & (held >> 128n);
  return admin ? regular | (regular << 128n) : regular;
}

/** The roles still to grant the writer on one contract (0: nothing to do). */
export function missingRoles(platformHeld: bigint, writerHeld: bigint, admin = false): bigint {
  return grantableRoles(platformHeld, admin) & ~writerHeld;
}

/** True when the writer holds every regular role the platform administers there (and there is at least one). */
export function writerCovered(platformHeld: bigint, writerHeld: bigint): boolean {
  const need = grantableRoles(platformHeld);
  return need !== 0n && (writerHeld & need) === need;
}

/** Wei to send the writer so it holds `target` (0 when it already does). */
export function topUpWei(balance: bigint, target: bigint): bigint {
  return balance >= target ? 0n : target - balance;
}

/** The writer key saved by the setup script (encrypted in the database in database mode), or null. Never generates. */
export function storedEnsWriterKey(dataDir: string): Hex | null {
  const path = `${dataDir}/${ENS_WRITER_FILE}`;
  const db = dbScopeOf(dirname(path));
  if (db) return (db.state.getSecret(db.scope, `file:${basename(path)}`) as Hex | null) ?? null;
  return existsSync(path) ? (readFileSync(path, 'utf8').trim() as Hex) : null;
}

/** The writer key: ENS_WRITER_KEY, else the saved one, else a new one saved now (the setup script). */
export function ensureEnsWriterKey(env: Record<string, string | undefined>, dataDir: string): { key: Hex; address: Hex; source: 'env' | 'store' | 'new' } {
  if (env.ENS_WRITER_KEY) return { key: env.ENS_WRITER_KEY as Hex, address: privateKeyToAccount(env.ENS_WRITER_KEY as Hex).address, source: 'env' };
  const had = storedEnsWriterKey(dataDir);
  const k = ensureRaterKey(`${dataDir}/${ENS_WRITER_FILE}`); // same store as the rater key: a file, or a database secret
  return { ...k, source: had ? 'store' : 'new' };
}

const regAbi = JSON.parse(readFileSync(new URL('../../abi/UserRegistryImpl.json', import.meta.url), 'utf8'));
const resolverAbi = JSON.parse(readFileSync(new URL('../../abi/PermissionedResolverImpl.json', import.meta.url), 'utf8'));
export const ensAbis = { registry: regAbi, resolver: resolverAbi };

/** Root-resource roles of `account` on a registry or resolver (`roles(ROOT_RESOURCE, account)`). */
export async function rootRoles(pub: Pick<PublicClient, 'readContract'>, contract: Hex, kind: 'registry' | 'resolver', account: Hex): Promise<bigint> {
  const a = kind === 'registry' ? regAbi : resolverAbi;
  const root = (await pub.readContract({ address: contract, abi: a, functionName: 'ROOT_RESOURCE', args: [] } as never)) as bigint;
  return (await pub.readContract({ address: contract, abi: a, functionName: 'roles', args: [root, account] } as never)) as bigint;
}

/** hatchery.eth's registry (its children) and resolver, read from the ETHRegistry. */
export async function platformContracts(pub: Pick<PublicClient, 'readContract'>, platformName: string): Promise<{ registry: Hex; resolver: Hex }> {
  const label = platformName.replace(/\.eth$/, '');
  const read = (functionName: string) => pub.readContract({ address: ETH_REGISTRY, abi: regAbi, functionName, args: [label] } as never) as Promise<Hex>;
  return { registry: await read('getSubregistry'), resolver: await read('getResolver') };
}

/**
 * The writer the platform should use: ENS_WRITER_KEY or the saved key, but only when it holds the roles on the platform
 * name's registry and resolver (else every ENS write would revert): null means the platform wallet writes ENS itself.
 */
export async function resolveEnsWriter(env: Record<string, string>, dataDir: string, log: (l: string) => void = console.log): Promise<Hex | null> {
  const key = (env.ENS_WRITER_KEY as Hex | undefined) || storedEnsWriterKey(dataDir);
  if (!key) return null;
  const writer = privateKeyToAccount(key).address;
  const platform = privateKeyToAccount(env.SEPOLIA_ROOT_KEY as Hex).address;
  try {
    const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
    const { registry, resolver } = await platformContracts(pub, env.ENS_PARENT_NAME!);
    const ok = writerCovered(await rootRoles(pub, registry, 'registry', platform), await rootRoles(pub, registry, 'registry', writer))
      && writerCovered(await rootRoles(pub, resolver, 'resolver', platform), await rootRoles(pub, resolver, 'resolver', writer));
    if (!ok) {
      log(`[ens] writer ${writer} lacks its roles on ${env.ENS_PARENT_NAME}'s registry or resolver (run scripts/ens-writer-setup.ts); the platform wallet writes ENS`);
      return null;
    }
    const eth = await pub.getBalance({ address: writer });
    if (eth < 5_000_000_000_000_000n) log(`[ens] writer ${writer} holds under 0.005 Sepolia ETH; top it up (scripts/ens-writer-setup.ts)`);
    log(`[ens] ENS writes signed by the writer ${writer} (pipelined), names owned by ${platform}`);
    return key;
  } catch (e) {
    log(`[ens] could not check the ENS writer (${String((e as Error)?.message ?? e).slice(0, 120)}); the platform wallet writes ENS`);
    return null;
  }
}

// ---- the setup plan (scripts/ens-writer-setup.ts) ----

export interface RoleTarget {
  /** What it is, for the printout (e.g. "registry of alice.hatchery.eth"). */
  label: string;
  kind: 'registry' | 'resolver';
  address: Hex;
  platformRoles: bigint;
  writerRoles: bigint;
}

export type SetupAction =
  | { op: 'fund'; to: Hex; wei: bigint }
  | { op: 'grant'; label: string; kind: 'registry' | 'resolver'; address: Hex; roles: bigint }
  | { op: 'ok'; label: string }
  | { op: 'cannot'; label: string; reason: string };

/**
 * What the setup does, in order: fund the writer up to `targetWei`, then `grantRootRoles` on each contract where the
 * writer still lacks a role the platform wallet administers. Idempotent: a second run plans only `ok` lines.
 */
export function planWriterSetup(o: { writer: Hex; balance: bigint; targetWei: bigint; targets: RoleTarget[]; admin?: boolean }): SetupAction[] {
  const out: SetupAction[] = [];
  const wei = topUpWei(o.balance, o.targetWei);
  if (wei > 0n) out.push({ op: 'fund', to: o.writer, wei });
  const seen = new Set<string>();
  for (const t of o.targets) {
    const k = `${t.kind}:${t.address.toLowerCase()}`;
    if (seen.has(k) || /^0x0+$/.test(t.address)) continue;
    seen.add(k);
    if (grantableRoles(t.platformRoles) === 0n) {
      out.push({ op: 'cannot', label: t.label, reason: 'the platform wallet holds no admin role there' });
      continue;
    }
    const roles = missingRoles(t.platformRoles, t.writerRoles, o.admin);
    out.push(roles === 0n ? { op: 'ok', label: t.label } : { op: 'grant', label: t.label, kind: t.kind, address: t.address, roles });
  }
  return out;
}

/**
 * Every name the platform knows that may have a registry of its own (children): the platform name, each user's root
 * and every agent of every tree (legacy and users'), parents before children.
 */
export function knownNames(platformName: string, trees: ({ nodes: Record<string, unknown> } | null)[], roots: string[]): string[] {
  const all = new Set<string>([platformName, ...roots]);
  for (const t of trees) for (const n of Object.keys(t?.nodes ?? {})) if (n.endsWith(`.${platformName}`)) all.add(n);
  return [...all].sort((a, b) => a.split('.').length - b.split('.').length || a.localeCompare(b));
}
