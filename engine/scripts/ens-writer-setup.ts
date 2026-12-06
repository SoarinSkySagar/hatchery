import { createPublicClient, createWalletClient, formatEther, http, nonceManager, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { installDb } from '../src/db/install';
import { DbState } from '../src/db/state';
import { ETH_REGISTRY, recordCalls, ROLES_ALL } from '../src/ens/ensAdapter';
import { ensAbis, ensureEnsWriterKey, knownNames, planWriterSetup, rootRoles, storedEnsWriterKey, type RoleTarget } from '../src/ens/writer';
import { readEnv } from '../src/env';
import { withTxRetry } from '../src/evm/retry';
import { sepolia } from '../src/evm/sepoliaFees';
import { loadRegistry, userDir } from '../src/platform/registry';
import { fileStore } from '../src/tree/store';

/**
 * Set up the ENS writer: a second platform key (a plain EOA, no EIP-7702 delegation) that signs every ENS write so
 * those writes no longer wait behind the delegated platform wallet and can be pipelined.
 *   (a) the writer key: ENS_WRITER_KEY, else the one saved in the data directory (database: an encrypted secret of the
 *       platform scope), else a new one saved there. Never printed.
 *   (b) funds it from the platform wallet up to --fund ETH (default 0.05).
 *   (c) grants it, from the platform wallet, the regular roles the platform administers (`grantRootRoles`) on the
 *       registry of hatchery.eth, on every registry under it the platform knows (each user root, each agent with
 *       children, the legacy tree) and on every resolver those names use. Prints each transaction hash.
 *   (d) idempotent: what the writer already holds is skipped. --dry-run only prints the plan (no key is generated).
 * Then it checks, by simulation from the writer's address, that a registration and a record write would succeed.
 * Stop the platform first in database mode (DATABASE_URL): it holds the database's lock.
 * usage: tsx scripts/ens-writer-setup.ts [--dry-run] [--fund 0.05] [--with-admin] [--data <dir>]
 */
const env = readEnv();
const argv = process.argv.slice(2);
const dry = argv.includes('--dry-run');
const admin = argv.includes('--with-admin');
const fundEth = argv.includes('--fund') ? argv[argv.indexOf('--fund') + 1]! : '0.05';
const dataDir = argv.includes('--data') ? argv[argv.indexOf('--data') + 1]! : env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname;
const platformName = env.ENS_PARENT_NAME ?? 'hatchery.eth';
for (const k of ['SEPOLIA_RPC_URL', 'SEPOLIA_ROOT_KEY'] as const) if (!env[k]) throw new Error(`${k} is required`);

const db = env.DATABASE_URL ? await DbState.open({ url: env.DATABASE_URL, secret: env.KEY_ENCRYPTION_SECRET }) : null;
if (db) installDb(dataDir, db);
const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const platform = privateKeyToAccount(env.SEPOLIA_ROOT_KEY as Hex, { nonceManager });
const wallet = createWalletClient({ account: platform, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const { registry: regAbi, resolver: resolverAbi } = ensAbis;
const say = (l: string) => console.log(l);
say(`${dry ? '[dry run] ' : ''}ENS writer setup for ${platformName}, platform wallet ${platform.address}, state in ${db ? 'the database' : dataDir}`);

// (a) the writer key
let writer: Hex | null;
if (dry) {
  const k = (env.ENS_WRITER_KEY as Hex | undefined) || storedEnsWriterKey(dataDir);
  writer = k ? privateKeyToAccount(k).address : null;
  say(writer ? `writer ${writer} (${env.ENS_WRITER_KEY ? 'ENS_WRITER_KEY' : 'saved key'})` : 'would generate a new writer key and save it (no key yet)');
} else {
  const k = ensureEnsWriterKey(env, dataDir);
  writer = k.address;
  say(`writer ${writer} (${k.source === 'env' ? 'ENS_WRITER_KEY' : k.source === 'store' ? 'saved key' : `new key, saved to ${db ? 'the database' : `${dataDir}/ens-writer.key`}`})`);
}

// the names the platform knows: its own, each user's root and every agent of every tree
const reg = loadRegistry(dataDir);
const users = Object.values(reg.users);
const trees = [fileStore(dataDir).load(), ...users.map((u) => fileStore(userDir(dataDir, u.username)).load())];
const names = knownNames(platformName, trees, users.map((u) => u.rootName));
say(`${names.length} known names (${users.length} users)`);

// their registries (where children live) and resolvers, read from the chain parents first
const read = <T>(address: Hex, abi: unknown, functionName: string, args: unknown[]) => pub.readContract({ address, abi: abi as never, functionName, args } as never) as Promise<T>;
const zero = (a: string) => /^0x0+$/.test(a);
const childReg = new Map<string, Hex | null>([['eth', ETH_REGISTRY]]);
const targets: RoleTarget[] = [];
const resolvers = new Set<string>();
for (const name of names) {
  const parent = name.split('.').slice(1).join('.');
  const holder = childReg.get(parent);
  if (!holder) { childReg.set(name, null); continue; } // the parent has no registry: nothing below it either
  const label = name.split('.')[0]!;
  const [sub, res] = await Promise.all([read<Hex>(holder, regAbi, 'getSubregistry', [label]), read<Hex>(holder, regAbi, 'getResolver', [label])]);
  childReg.set(name, zero(sub) ? null : sub);
  if (!zero(sub)) targets.push({ label: `registry of ${name}`, kind: 'registry', address: sub, platformRoles: 0n, writerRoles: 0n });
  if (!zero(res) && !resolvers.has(res.toLowerCase())) {
    resolvers.add(res.toLowerCase());
    targets.push({ label: `resolver ${res} (of ${name})`, kind: 'resolver', address: res, platformRoles: 0n, writerRoles: 0n });
  }
}
for (const t of targets) {
  t.platformRoles = await rootRoles(pub, t.address, t.kind, platform.address);
  t.writerRoles = writer ? await rootRoles(pub, t.address, t.kind, writer) : 0n;
}

// (b), (c): the plan
const balance = writer ? await pub.getBalance({ address: writer }) : 0n;
const plan = planWriterSetup({ writer: writer ?? '0x0000000000000000000000000000000000000000', balance, targetWei: parseEther(fundEth), targets, admin });
const hex = (b: bigint) => `0x${b.toString(16)}`;
for (const a of plan) {
  if (a.op === 'fund') say(`fund: send ${formatEther(a.wei)} ETH to the writer (it holds ${formatEther(balance)}, target ${fundEth})`);
  else if (a.op === 'grant') say(`grant: ${a.label}: grantRootRoles(${hex(a.roles)}, writer)`);
  else if (a.op === 'ok') say(`ok: ${a.label}: the writer already holds its roles`);
  else say(`CANNOT: ${a.label}: ${a.reason}`);
}

let failed = plan.some((a) => a.op === 'cannot');
if (!dry) {
  for (const a of plan) {
    try {
      if (a.op === 'fund') {
        const hash = await withTxRetry(platform.address, (o) => wallet.sendTransaction({ to: writer!, value: a.wei, account: platform, chain: sepolia, ...o }));
        say(`  funded: ${hash}`);
      } else if (a.op === 'grant') {
        const abi = a.kind === 'registry' ? regAbi : resolverAbi;
        const hash = await withTxRetry(platform.address, (o) => wallet.writeContract({ address: a.address, abi, functionName: 'grantRootRoles', args: [a.roles, writer!], account: platform, chain: sepolia, ...o } as never));
        const r = await pub.waitForTransactionReceipt({ hash });
        say(`  ${a.label}: ${hash}${r.status === 'success' ? '' : ' REVERTED'}`);
        if (r.status !== 'success') failed = true;
      }
    } catch (e) {
      failed = true;
      say(`  ${a.op === 'fund' ? 'fund' : a.label} FAILED: ${String((e as Error)?.message ?? e).split('\n')[0]}`);
    }
  }
}

// check by simulation from the writer's address: a registration under the platform name and a record write
const top = childReg.get(platformName);
const resolver = [...resolvers][0] as Hex | undefined;
if (writer && top && resolver && (!dry || !plan.some((a) => a.op === 'grant'))) {
  const probe = `writer-probe-${Date.now()}`;
  const expiry = await read<bigint>(ETH_REGISTRY, regAbi, 'findExpiry', [platformName.replace(/\.eth$/, '')]);
  const sim = async (what: string, req: Record<string, unknown>) => {
    try {
      await pub.simulateContract({ account: writer!, ...req } as never);
      say(`check ok: the writer can ${what}`);
    } catch (e) {
      failed = true;
      say(`check FAILED: the writer cannot ${what}: ${String((e as Error)?.message ?? e).split('\n')[0]}`);
    }
  };
  await sim(`register a name under ${platformName}`, { address: top, abi: regAbi, functionName: 'register', args: [probe, platform.address, '0x0000000000000000000000000000000000000000', resolver, ROLES_ALL, expiry] });
  await sim(`write records on ${platformName}'s resolver`, { address: resolver, abi: resolverAbi, functionName: 'multicall', args: [recordCalls(`${probe}.${platformName}`, { text: { 'hatchery.probe': '1' } })] });
} else if (dry) say('check: skipped in a dry run until the grants are made');

if (db) {
  const r = await db.flush(60_000);
  if (r.pending || r.failed) { failed = true; say(`database: ${r.pending} writes pending, ${r.failed} failed`); }
  await db.close();
}
say(failed ? 'NOT DONE: see the lines above' : dry ? 'dry run: nothing was sent' : `done. The platform uses the writer at its next start (${env.ENS_WRITER_KEY ? 'ENS_WRITER_KEY' : 'the saved key'}); it checks the roles first.`);
process.exit(failed ? 1 : 0);
