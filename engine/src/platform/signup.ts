import type { PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import { longZeroAddress, type VenuePort } from '../evm/venues';
import type { DeskSpec } from '../stack/desk';
import type { UserRoot } from '../tree/ctx';
import type { ChildAccount, EngineCtx } from '../tree/ports';
import { initUserRoot } from '../tree/spawn';
import { ensurePermanent, spawnDesk as realSpawnDesk } from '../tree/spawnV2';
import { fileStore } from '../tree/store';
import { getUser, loadRegistry, reserve, saveRegistry, unreserve, updateUser, userDir, type Owner, type User } from './registry';

/** Everything signup touches outside this module; the platform process passes the live ones, tests pass fakes. */
export interface SignupDeps {
  /** Platform data dir (holds platform.json and users/). */
  dir: string;
  /** The platform's ENS name, `hatchery.eth`. */
  platformName: string;
  /** The platform wallet: it owns every name under the platform name. */
  ensOwner: Hex;
  ens: {
    isRegistered(name: string): Promise<boolean>;
    createSubname(parent: string, label: string, owner: Hex): Promise<string>;
    setRecords(name: string, rec: { text?: Record<string, string>; addr?: Record<number, Hex> }): Promise<unknown>;
  };
  /** A new Hedera account for the user's root: created and funded (30 HBAR) by the operator, control [root, operator]. */
  createRootAccount(): Promise<ChildAccount>;
  /** Mint test tUSD (in USD units) to an address on Hedera EVM. */
  mint(to: Hex, usd: number): Promise<unknown>;
  /** The engine context of the user's tree (buildLiveCtx with the user's root). */
  ctxFor(dataDir: string, root: UserRoot): Promise<EngineCtx & { close?(): void }>;
  /** The user's Hedera venue (hederaIO with the user's root). */
  venueFor(root: { accountId: string; key: PrivateKey }): VenuePort;
  /** The desk every user gets at signup (hbar-desk). */
  desk: DeskSpec;
  spawnDesk?: (spec: DeskSpec, ctx: EngineCtx, venue: VenuePort) => Promise<unknown>;
  /** Seconds. */
  now?: () => number;
  /** Called when a user's tree is ready (the platform then starts its engine). */
  onReady?: (user: User) => void;
  /** Progress lines for the operator's console. */
  log?: (line: string) => void;
}

export type SignupResult =
  | { code: 202; body: { username: string; status: 'claiming' }; job: Promise<void> }
  | { code: 400 | 409 | 502; body: { error: string } };

const SEPOLIA = 11155111;
const ownerRecord = (o: Owner) => (o.kind === 'hedera' ? `hedera:testnet:${o.accountId ?? o.address}` : `eip155:${SEPOLIA}:${o.address}`);

/**
 * Sign a user up (spec "Signup flow"): claim the name now, then build the tree as a background job. The answer comes
 * back once the name is reserved; the job moves the user through `spawning` to `ready`, or to `failed` with the error.
 * The owner of a failed signup calls this again with the same name to resume.
 */
export async function signup(deps: SignupDeps, req: { owner: Owner; username: string }): Promise<SignupResult> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const r = reserve(deps.dir, req.owner, req.username, deps.platformName, now());
  if (!r.ok) return { code: r.code, body: { error: r.error } };
  const user = r.user;
  if (!r.retry) {
    // A name that exists on ENS but not here (for example a v2 agent, hbar-desk.hatchery.eth) is taken
    let onEns: boolean;
    try {
      onEns = await deps.ens.isRegistered(user.rootName);
    } catch (e) {
      unreserve(deps.dir, user.username);
      deps.log?.(`[signup] ${user.username}: ENS check failed: ${String((e as Error)?.message ?? e)}`);
      return { code: 502, body: { error: 'could not check the name on ENS; try again in a minute' } };
    }
    if (onEns) {
      unreserve(deps.dir, user.username);
      return { code: 409, body: { error: 'username taken' } };
    }
  }
  const job = runSignup(deps, user, r.retry);
  return { code: 202, body: { username: user.username, status: 'claiming' }, job };
}

async function runSignup(deps: SignupDeps, user: User, retry: boolean): Promise<void> {
  const { dir, ens } = deps;
  const log = deps.log ?? (() => undefined);
  const name = user.rootName;
  const label = user.username;
  const udir = userDir(dir, label);
  let ctx: (EngineCtx & { close?(): void }) | null = null;
  // What failed, for the owner: errors from the chains can carry the RPC URL (and its API key), so only this is stored
  let step = 'setting up the ENS name';
  try {
    // 2. ENS: the user's name under the platform name, held by the platform wallet, with the owner's records
    if (!retry || !(await ens.isRegistered(name))) await ens.createSubname(deps.platformName, label, deps.ensOwner);
    await ens.setRecords(name, {
      addr: { 60: user.owner.address as Hex },
      text: { 'hatchery.owner': ownerRecord(user.owner), 'hatchery.kind': 'root', description: `Hatchery root agent of ${label}` },
    });
    log(`[signup] ${label}: ENS name ${name}`);

    // 3. Hedera: the root account (its key is saved the moment it exists), then the desk's capital in test tUSD
    step = 'creating the root account';
    const keys = fileStore(udir).keys;
    let accountId = getUser(dir, label)!.rootAccountId;
    let key: PrivateKey;
    if (accountId && keys.has(name)) {
      key = keys.get(name);
    } else {
      const acct = await deps.createRootAccount();
      keys.set(name, acct.key);
      updateUser(dir, label, { rootAccountId: acct.accountId, funded: undefined });
      accountId = acct.accountId;
      key = acct.key;
    }
    step = 'minting the test capital';
    if (!getUser(dir, label)!.funded) {
      await deps.mint(longZeroAddress(accountId), deps.desk.capital);
      updateUser(dir, label, { funded: true });
    }
    updateUser(dir, label, { status: 'spawning' });
    log(`[signup] ${label}: root account ${accountId} funded`);

    // 4-5. The tree: root topics, elder and records, the permanent children, then the hbar desk on the user's venue
    step = 'building the root agent';
    const root: UserRoot = { name, accountId, key };
    ctx = await deps.ctxFor(udir, root);
    await initUserRoot(ctx, deps.desk.capital);
    await ensurePermanent(ctx);
    const tree = ctx.store.load()!;
    step = 'spawning the first desk';
    const deskName = `${deps.desk.desk}.${name}`;
    if (!tree.nodes[deskName] || tree.nodes[deskName]!.status === 'pruned') {
      await (deps.spawnDesk ?? realSpawnDesk)(deps.desk, ctx, deps.venueFor({ accountId, key }));
    }
    ctx.close?.();
    ctx = null;

    // 6. Ready: the platform loop starts the user's engine (only now: one writer per data directory)
    const ready = updateUser(dir, label, { status: 'ready', error: undefined, desks: [deps.desk.desk] });
    log(`[signup] ${label}: ready`);
    deps.onReady?.(ready);
  } catch (e) {
    try { ctx?.close?.(); } catch { /* already closed */ }
    // the full error is for the operator's console only; the record (public) names the step
    log(`[signup] ${label}: ${step} failed: ${String((e as Error)?.stack ?? (e as Error)?.message ?? e)}`);
    updateUser(dir, label, { status: 'failed', error: `${step} failed` });
  }
}

/**
 * At start: a signup that was `claiming` or `spawning` when the process stopped has no job any more. Mark it failed so
 * its owner can retry (the retry resumes from the saved progress). Returns the usernames marked.
 */
export function recoverInterrupted(dir: string): string[] {
  const reg = loadRegistry(dir);
  const out: string[] = [];
  for (const u of Object.values(reg.users)) {
    if (u.status !== 'claiming' && u.status !== 'spawning') continue;
    u.status = 'failed';
    u.error = 'signup was interrupted by a restart; sign up again with the same name to resume';
    out.push(u.username);
  }
  if (out.length) saveRegistry(dir, reg);
  return out;
}
