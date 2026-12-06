import type { PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import type { VenuePort } from '../evm/venues';
import type { DeskSpec } from '../stack/desk';
import type { UserRoot } from '../tree/ctx';
import type { ChildAccount, EngineCtx } from '../tree/ports';
import { initUserRoot } from '../tree/spawn';
import { ensurePermanent, spawnDesk as realSpawnDesk, type SpawnDeskOptions } from '../tree/spawnV2';
import { fileStore } from '../tree/store';
import { getUser, loadRegistry, ownerKey, recordSignup, reserve, saveRegistry, signupsSince, unreserve, updateUser, userDir, validUsername, type Owner, type User } from './registry';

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
  /** A new Hedera account for the user's root: created with a small fee float (ROOT_HBAR) by the operator, control [root, operator]. */
  createRootAccount(): Promise<ChildAccount>;
  /** The engine context of the user's tree (buildLiveCtx with the user's root). */
  ctxFor(dataDir: string, root: UserRoot): Promise<EngineCtx & { close?(): void }>;
  /** The user's Hedera venue (hederaIO with the user's root). */
  venueFor(root: { accountId: string; key: PrivateKey }): VenuePort;
  /** The desk every user gets at signup (hbar-desk). */
  desk: DeskSpec;
  spawnDesk?: (spec: DeskSpec, ctx: EngineCtx, venue: VenuePort, opts?: SpawnDeskOptions) => Promise<unknown>;
  /** Seconds. */
  now?: () => number;
  /** Called when a user's tree is ready (the platform then starts its engine). */
  onReady?: (user: User) => void;
  /** Progress lines for the operator's console. */
  log?: (line: string) => void;
  /** Admission limits (default DEFAULT_SIGNUP_LIMITS; the platform reads them from the env). */
  limits?: Partial<SignupLimits>;
  /** Balance readers for the admission check (the live ones read Sepolia and the Hedera mirror node). */
  balances: {
    /** Sepolia ETH held by an address. */
    sepoliaEth(address: Hex): Promise<number>;
    /** HBAR held by a Hedera testnet account. */
    hbar(accountId: string): Promise<number>;
  };
}

/** HBAR each trader of a user's desk starts with for its fees (the user's root keeps it topped up afterwards). */
export const USER_TRADER_HBAR = 2;

/**
 * Every signup costs the operator (the root's fee float, the traders' starting HBAR, Sepolia gas for the ENS name and
 * an engine for good), so:
 * at most `maxUsers` users, at most `dailyMax` new signups per rolling 24 h, and the wallet must hold some testnet
 * funds of its own (`minSepoliaEth` for `evm`, `minHbar` for `hedera`) so wallets are not free to mint.
 */
export interface SignupLimits {
  maxUsers: number;
  dailyMax: number;
  minSepoliaEth: number;
  minHbar: number;
}
export const DEFAULT_SIGNUP_LIMITS: SignupLimits = { maxUsers: 25, dailyMax: 20, minSepoliaEth: 0.005, minHbar: 5 };

/** PLATFORM_MAX_USERS, SIGNUP_DAILY_MAX, SIGNUP_MIN_SEPOLIA_ETH, SIGNUP_MIN_HBAR; a missing or bad value keeps the default. */
export function signupLimitsFromEnv(env: Record<string, string | undefined>): SignupLimits {
  const num = (v: string | undefined, def: number, int: boolean) => {
    const n = v === undefined || v.trim() === '' ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 && (!int || Number.isInteger(n)) ? n : def;
  };
  const d = DEFAULT_SIGNUP_LIMITS;
  return {
    maxUsers: num(env.PLATFORM_MAX_USERS, d.maxUsers, true),
    dailyMax: num(env.SIGNUP_DAILY_MAX, d.dailyMax, true),
    minSepoliaEth: num(env.SIGNUP_MIN_SEPOLIA_ETH, d.minSepoliaEth, false),
    minHbar: num(env.SIGNUP_MIN_HBAR, d.minHbar, false),
  };
}

const SEPOLIA_FAUCET = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';
const HEDERA_FAUCET = 'https://portal.hedera.com/faucet';
const DAY = 86400;

export type SignupResult =
  | { code: 202; body: { username: string; status: 'claiming' }; job: Promise<void> }
  | { code: 400 | 403 | 409 | 429 | 502; body: { error: string } };

const fmt = (n: number) => String(Number(n.toPrecision(4)));

/** The wallet's own testnet funds, before anything is spent on it: null when enough, else the refusal. */
async function admission(deps: SignupDeps, owner: Owner, limits: SignupLimits): Promise<SignupResult | null> {
  let held: number;
  try {
    if (owner.kind === 'hedera') {
      if (!owner.accountId) return { code: 403, body: { error: `your Hedera testnet account needs at least ${fmt(limits.minHbar)} HBAR to sign up, and this address has no account yet. Get testnet HBAR from the Hedera faucet (${HEDERA_FAUCET}), then sign in and try again.` } };
      held = await deps.balances.hbar(owner.accountId);
    } else {
      held = await deps.balances.sepoliaEth(owner.address as Hex);
    }
  } catch (e) {
    deps.log?.(`[signup] balance check for ${owner.kind}:${owner.address} failed: ${String((e as Error)?.message ?? e)}`);
    return { code: 502, body: { error: 'could not check your balance; try again in a minute' } };
  }
  if (owner.kind === 'hedera' && held < limits.minHbar) {
    return { code: 403, body: { error: `your Hedera testnet account needs at least ${fmt(limits.minHbar)} HBAR to sign up (it holds ${fmt(held)}). Get free testnet HBAR from the Hedera faucet (${HEDERA_FAUCET}), then try again.` } };
  }
  if (owner.kind === 'evm' && held < limits.minSepoliaEth) {
    return { code: 403, body: { error: `your wallet needs at least ${fmt(limits.minSepoliaEth)} Sepolia ETH to sign up (it holds ${fmt(held)}). Get free test ETH from a Sepolia faucet (for example ${SEPOLIA_FAUCET}), then try again.` } };
  }
  return null;
}

const SEPOLIA = 11155111;
const ownerRecord = (o: Owner) => (o.kind === 'hedera' ? `hedera:testnet:${o.accountId ?? o.address}` : `eip155:${SEPOLIA}:${o.address}`);

/**
 * Sign a user up (spec "Signup flow"): claim the name now, then build the tree as a background job. The answer comes
 * back once the name is reserved; the job moves the user through `spawning` to `ready`, or to `failed` with the error.
 * The owner of a failed signup calls this again with the same name to resume.
 */
export async function signup(deps: SignupDeps, req: { owner: Owner; username: string }): Promise<SignupResult> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const limits = { ...DEFAULT_SIGNUP_LIMITS, ...deps.limits };
  // Admission, before anything is reserved or spent. A new user must fit under the caps; the owner's retry of a
  // failed signup is not a new user. Name conflicts are left to reserve() (409), which costs nothing.
  if (validUsername(req.username)) {
    const reg = loadRegistry(deps.dir);
    const existing = reg.users[req.username];
    const isNew = !existing && !reg.byOwner[ownerKey(req.owner)];
    const isRetry = !!existing && existing.status === 'failed' && ownerKey(existing.owner) === ownerKey(req.owner);
    if (isNew) {
      if (Object.keys(reg.users).length >= limits.maxUsers) return { code: 429, body: { error: `Hatchery is full for now (${limits.maxUsers} users); try again later` } };
      if (signupsSince(reg, now() - DAY) >= limits.dailyMax) return { code: 429, body: { error: `the signups for the last 24 hours are all taken (${limits.dailyMax} a day); try again later` } };
    }
    if (isNew || isRetry) {
      const refused = await admission(deps, req.owner, limits);
      if (refused) return refused;
    }
  }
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
    recordSignup(deps.dir, now(), DAY); // spending starts now: it counts against the daily cap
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

    // 3. Hedera: the root account (its key is saved the moment it exists). No capital: the user deposits it.
    step = 'creating the root account';
    const keys = fileStore(udir).keys;
    let accountId = getUser(dir, label)!.rootAccountId;
    let key: PrivateKey;
    if (accountId && keys.has(name)) {
      key = keys.get(name);
    } else {
      const acct = await deps.createRootAccount();
      keys.set(name, acct.key);
      updateUser(dir, label, { rootAccountId: acct.accountId });
      accountId = acct.accountId;
      key = acct.key;
    }
    updateUser(dir, label, { status: 'spawning' });
    log(`[signup] ${label}: root account ${accountId}`);

    // 4-5. The tree: root topics, elder and records, the permanent children, then the hbar desk on the user's venue.
    // The desk starts empty (no allowances); the epoch hands the traders whatever the user deposits to the root.
    step = 'building the root agent';
    const root: UserRoot = { name, accountId, key };
    ctx = await deps.ctxFor(udir, root);
    await initUserRoot(ctx, 0);
    await ensurePermanent(ctx);
    const tree = ctx.store.load()!;
    step = 'spawning the first desk';
    const deskName = `${deps.desk.desk}.${name}`;
    if (!tree.nodes[deskName] || tree.nodes[deskName]!.status === 'pruned') {
      await (deps.spawnDesk ?? realSpawnDesk)(deps.desk, ctx, deps.venueFor({ accountId, key }), { capital: 0, traderHbar: USER_TRADER_HBAR });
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

export interface SignupService {
  /** signup() for one request at a time: while one is being admitted or its job runs, others get 429. */
  signup(req: { owner: Owner; username: string }): Promise<SignupResult>;
  /** True while a request is being admitted or a signup job runs. */
  readonly busy: boolean;
  /** Resolves when no signup job runs (the platform's graceful stop waits for it). */
  idle(): Promise<void>;
}

/**
 * One signup in flight at a time (the platform wallet sends one Sepolia transaction at a time, and each job spends
 * operator funds). A second request is refused, never queued.
 */
export function signupService(deps: SignupDeps): SignupService {
  let running: Promise<void> | null = null;
  let admitting = false;
  return {
    get busy() {
      return admitting || running !== null;
    },
    async signup(req) {
      if (admitting || running) return { code: 429, body: { error: 'another signup is being set up, try again in a few minutes' } };
      admitting = true;
      try {
        const r = await signup(deps, req);
        if ('job' in r) {
          const job = r.job.finally(() => { if (running === job) running = null; });
          running = job;
          return { ...r, job };
        }
        return r;
      } finally {
        admitting = false;
      }
    },
    async idle() {
      while (running) await running;
    },
  };
}
