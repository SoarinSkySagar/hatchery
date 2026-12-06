import { PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import { longZeroAddress, type VenuePort } from '../evm/venues';
import type { DeskSpec } from '../stack/desk';
import type { EngineCtx } from '../tree/ports';
import { spawnDesk as realSpawnDesk, type SpawnDeskOptions } from '../tree/spawnV2';
import { fileStore } from '../tree/store';
import type { AgentStatus, Tree } from '../tree/types';
import { HEDERA_CHAIN_ID, SEPOLIA_CHAIN_ID, type Network, type NetworkBalances } from './funds';
import { getUser, loadRegistry, saveRegistry, updateUser, userDir, type User } from './registry';
import { USER_TRADER_HBAR } from './signup';

/**
 * Desks the owner switches on and off from the dashboard (v3). Signup builds no desk; the owner starts the HBAR desk
 * (Hedera) or the ETH desk (Uniswap v4 on Sepolia), each at most once, pauses and resumes it. Every desk is funded by
 * deposits to its network's root: the Hedera root account for hbar-desk, the user's own Sepolia root wallet (made at
 * the first ETH desk start) for eth-desk. Chain and engine access come in through DesksDeps, so tests use fakes.
 */

export type DeskTemplate = 'hbar-desk' | 'eth-desk';
export const DESK_TEMPLATES: readonly DeskTemplate[] = ['hbar-desk', 'eth-desk'];
export type DeskStatus = 'not started' | 'starting' | 'active' | 'paused' | 'failed';

export const DESK_INFO: Record<DeskTemplate, { title: string; venue: Network; network: string; chainId: number; trades: string; gas: 'HBAR' | 'ETH' }> = {
  'hbar-desk': { title: 'HBAR desk', venue: 'hedera', network: 'Hedera Testnet', chainId: HEDERA_CHAIN_ID, trades: 'HatchAMM spot, HatchPerp perps and HatchBoard orders', gas: 'HBAR' },
  'eth-desk': { title: 'ETH desk', venue: 'sepolia', network: 'Ethereum Sepolia', chainId: SEPOLIA_CHAIN_ID, trades: 'Uniswap v4 pool (tETH/tUSD) through the FleetGuard hook', gas: 'ETH' },
};

/** `GET /api/u/:username/desks`, one per template. */
export interface DeskView {
  template: DeskTemplate;
  title: string;
  venue: Network;
  network: string;
  chainId: number;
  trades: string;
  status: DeskStatus;
  error?: string;
  funding: {
    /** Where to send this desk's money on its network (null: the Sepolia root is made at the first ETH desk start). */
    address: string | null;
    tokens: { symbol: 'tUSD' | 'HBAR' | 'ETH'; address?: Hex; purpose: 'trading capital' | 'fees/gas' }[];
    /** The network root's balances (shared by that network's desks); null when unknown or unreadable. */
    balances: NetworkBalances | null;
  };
}

/** The user's Sepolia root key, kept with the user's keys (encrypted in database mode). */
export const sepoliaKeyName = (rootName: string) => `${rootName}#sepolia`;
export const evmAddressOf = (k: PrivateKey) => `0x${k.publicKey.toEvmAddress()}` as Hex;

export interface DesksDeps {
  /** Platform data dir (platform.json and users/). */
  dir: string;
  specs: Record<DeskTemplate, DeskSpec>;
  /** The mock tUSD of each network (config/hedera.json, config/sepolia.json). */
  tokens: Record<Network, Hex>;
  /**
   * Run `fn` with the user's engine context: the running engine's own (one writer per data directory). Rejects when
   * the engine cannot be reached.
   */
  withCtx<T>(user: User, fn: (ctx: EngineCtx) => Promise<T>): Promise<T>;
  /** The user's venue on a network; Sepolia with the user's own Sepolia root (from the record passed). */
  venueFor(user: User, network: Network): VenuePort;
  /** The network root's balances (FundsService.networkBalances). */
  balances?(user: User, network: Network): Promise<NetworkBalances | null>;
  /** A desk was started: the platform's engine starts ticking it (Runner.addTeam) and uses the user's Sepolia root. */
  onStarted?(user: User, template: DeskTemplate): void | Promise<void>;
  /** The user's tree (default: the user's store, read only). */
  treeOf?(user: User): Tree | null;
  /** New Sepolia root keys (default: a fresh secp256k1 key). */
  newKey?: () => PrivateKey;
  spawnDesk?: (spec: DeskSpec, ctx: EngineCtx, venue: VenuePort, opts?: SpawnDeskOptions) => Promise<unknown>;
  /** Operator console (full errors go here only). */
  log?: (line: string) => void;
  now?: () => number;
}

export type DeskResult = { code: number; body: unknown; job?: Promise<void> };

export interface DesksService {
  list(user: User): Promise<DeskView[]>;
  /** 202 and a background job, or a refusal. */
  start(user: User, template: unknown): Promise<DeskResult>;
  pause(user: User, template: unknown): Promise<DeskResult>;
  resume(user: User, template: unknown): Promise<DeskResult>;
  /** True while a desk job runs (one at a time for the platform). */
  readonly busy: boolean;
  /** Resolves when no desk job runs (the platform's graceful stop waits for it). */
  idle(): Promise<void>;
}

const isTemplate = (t: unknown): t is DeskTemplate => typeof t === 'string' && (DESK_TEMPLATES as readonly string[]).includes(t);
const badTemplate = { code: 400, body: { error: "template is 'hbar-desk' or 'eth-desk'" } };
const deskNameOf = (u: User, t: DeskTemplate) => `${t}.${u.rootName}`;

/** The desk node and every agent below it (its intel, researchers, task nodes and traders). */
const deskNodes = (tree: Tree, deskName: string) => Object.values(tree.nodes).filter((n) => n.name === deskName || n.name.endsWith(`.${deskName}`));

/** Move a desk's agents from one status to another (stopped and pruned agents are left as they are). Returns the names moved. */
export function setDeskStatus(tree: Tree, deskName: string, from: AgentStatus, to: AgentStatus): string[] {
  const moved: string[] = [];
  for (const n of deskNodes(tree, deskName)) {
    if (n.status !== from) continue;
    n.status = to;
    moved.push(n.name);
  }
  return moved;
}

/** A desk's status from its job (starting, failed) or its node in the tree. */
export function deskStatus(user: User, tree: Tree | null, t: DeskTemplate): { status: DeskStatus; error?: string } {
  const job = user.deskJobs?.[t];
  if (job) return job.status === 'failed' ? { status: 'failed', error: job.error ?? 'starting the desk failed' } : { status: 'starting' };
  const node = tree?.nodes[deskNameOf(user, t)];
  if (node?.status === 'active') return { status: 'active' };
  if (node?.status === 'paused') return { status: 'paused' };
  return { status: 'not started' };
}

function setJob(dir: string, username: string, t: DeskTemplate, job: { status: 'starting' | 'failed'; error?: string } | undefined, extra: Partial<User> = {}) {
  const u = getUser(dir, username)!;
  const jobs = { ...(u.deskJobs ?? {}) };
  if (job) jobs[t] = job;
  else delete jobs[t];
  return updateUser(dir, username, { ...extra, deskJobs: Object.keys(jobs).length ? jobs : undefined });
}

/**
 * At start: a desk job that was `starting` when the process stopped has no job any more. Mark it failed so its owner
 * can start it again (the start resumes: an existing Sepolia root or desk is kept). Returns `username:template`.
 */
export function recoverDeskJobs(dir: string): string[] {
  const reg = loadRegistry(dir);
  const out: string[] = [];
  for (const u of Object.values(reg.users)) {
    for (const [t, job] of Object.entries(u.deskJobs ?? {})) {
      if (job.status !== 'starting') continue;
      u.deskJobs![t] = { status: 'failed', error: 'starting the desk was interrupted by a restart; start it again' };
      out.push(`${u.username}:${t}`);
    }
  }
  if (out.length) saveRegistry(dir, reg);
  return out;
}

export function desksService(deps: DesksDeps): DesksService {
  const { dir } = deps;
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const treeOf = deps.treeOf ?? ((u: User) => fileStore(userDir(dir, u.username)).load());
  let running: Promise<void> | null = null;
  const fresh = (u: User) => getUser(dir, u.username) ?? u;
  const intervention = (ctx: EngineCtx, u: User, data: Record<string, unknown>) =>
    ctx.log({ agent: u.rootName, kind: 'intervention', ts: now(), data });

  const view = async (u: User, tree: Tree | null, t: DeskTemplate): Promise<DeskView> => {
    const info = DESK_INFO[t];
    const net = info.venue;
    const address = net === 'hedera' ? (u.rootAccountId ? longZeroAddress(u.rootAccountId) : null) : (u.sepoliaRoot ?? null);
    let balances: NetworkBalances | null = null;
    if (address && deps.balances) {
      try {
        balances = await deps.balances(u, net);
      } catch (e) {
        log(`[desks] ${u.username}: ${net} balances: ${String((e as Error)?.message ?? e)}`);
      }
    }
    return {
      template: t, title: info.title, venue: net, network: info.network, chainId: info.chainId, trades: info.trades,
      ...deskStatus(u, tree, t),
      funding: {
        address,
        tokens: [{ symbol: 'tUSD', address: deps.tokens[net], purpose: 'trading capital' }, { symbol: info.gas, purpose: 'fees/gas' }],
        balances,
      },
    };
  };

  /** The user's Sepolia root: made once (its key saved first, through the engine), then recorded on the user. */
  const ensureSepoliaRoot = async (u: User): Promise<User> => {
    const name = sepoliaKeyName(u.rootName);
    const address = await deps.withCtx(u, async (ctx) => {
      if (!ctx.store.keys.has(name)) ctx.store.keys.set(name, (deps.newKey ?? (() => PrivateKey.generateECDSA()))());
      return evmAddressOf(ctx.store.keys.get(name));
    });
    return u.sepoliaRoot === address ? u : updateUser(dir, u.username, { sepoliaRoot: address });
  };

  const runStart = async (user: User, t: DeskTemplate) => {
    const spec = deps.specs[t];
    // what failed, for the owner: chain errors can carry an RPC URL and its key, so only the step is stored
    let step = spec.venue === 'sepolia' ? 'creating the Sepolia root wallet' : 'spawning the desk';
    try {
      let u = fresh(user);
      if (spec.venue === 'sepolia') u = await ensureSepoliaRoot(u);
      step = 'spawning the desk';
      await deps.withCtx(u, async (ctx) => {
        const tree = ctx.store.load();
        if (!tree) throw new Error('the user tree is not initialised');
        const node = tree.nodes[deskNameOf(u, t)];
        // a start that failed after the desk's nodes were saved resumes with them
        if (!node || node.status === 'pruned') {
          await (deps.spawnDesk ?? realSpawnDesk)(spec, ctx, deps.venueFor(u, spec.venue), { capital: 0, traderHbar: USER_TRADER_HBAR });
        }
        await intervention(ctx, u, { action: 'desk-start', desk: t });
      });
      const cur = fresh(u);
      const done = setJob(dir, u.username, t, undefined, { desks: [...new Set([...(cur.desks ?? []), t])] });
      log(`[desks] ${u.username}: ${t} started`);
      try {
        await deps.onStarted?.(done, t);
      } catch (e) {
        log(`[desks] ${u.username}: ${t} is started but the engine did not pick it up yet: ${String((e as Error)?.message ?? e)}`);
      }
    } catch (e) {
      log(`[desks] ${user.username}: ${t}: ${step} failed: ${String((e as Error)?.stack ?? (e as Error)?.message ?? e)}`);
      setJob(dir, user.username, t, { status: 'failed', error: `${step} failed` });
    }
  };

  const toggle = async (user: User, template: unknown, from: 'active' | 'paused', to: 'active' | 'paused'): Promise<DeskResult> => {
    if (!isTemplate(template)) return badTemplate;
    const u = fresh(user);
    if (u.status !== 'ready') return { code: 409, body: { error: 'your tree is not ready yet' } };
    if (u.deskJobs?.[template]?.status === 'starting') return { code: 409, body: { error: 'this desk is still starting; try again when it is active' } };
    try {
      return await deps.withCtx(u, async (ctx) => {
        const tree = ctx.store.load();
        const deskName = deskNameOf(u, template);
        const node = tree?.nodes[deskName];
        if (!tree || !node || (node.status !== 'active' && node.status !== 'paused')) return { code: 409, body: { error: 'this desk is not started' } };
        if (node.status === to) return { code: 200, body: { template, status: to } };
        const moved = setDeskStatus(tree, deskName, from, to);
        ctx.store.save(tree);
        await intervention(ctx, u, { action: to === 'paused' ? 'desk-pause' : 'desk-resume', desk: template, agents: moved.length });
        log(`[desks] ${u.username}: ${template} ${to}`);
        return { code: 200, body: { template, status: to } };
      });
    } catch (e) {
      log(`[desks] ${u.username}: ${template} ${to}: ${String((e as Error)?.stack ?? e)}`);
      return { code: 502, body: { error: 'could not reach your tree right now; try again in a minute' } };
    }
  };

  return {
    get busy() {
      return running !== null;
    },
    async list(user) {
      const u = fresh(user);
      const tree = treeOf(u);
      return Promise.all(DESK_TEMPLATES.map((t) => view(u, tree, t)));
    },
    async start(user, template) {
      if (!isTemplate(template)) return badTemplate;
      const u = fresh(user);
      if (u.status !== 'ready' || !u.rootAccountId) return { code: 409, body: { error: 'your tree is not ready yet' } };
      const { status } = deskStatus(u, treeOf(u), template);
      if (status === 'active' || status === 'paused') return { code: 409, body: { error: 'this desk is already started; pause or resume it instead' } };
      if (status === 'starting') return { code: 409, body: { error: 'this desk is already starting' } };
      // one desk job at a time: each spends operator HBAR and platform Sepolia gas, and the platform wallet sends one
      // Sepolia transaction at a time. A second request is refused, never queued.
      if (running) return { code: 429, body: { error: 'another desk is being started, try again in a few minutes' } };
      setJob(dir, u.username, template, { status: 'starting' });
      const job: Promise<void> = runStart(u, template).finally(() => { if (running === job) running = null; });
      running = job;
      return { code: 202, body: { template, status: 'starting' }, job };
    },
    pause: (user, template) => toggle(user, template, 'active', 'paused'),
    resume: (user, template) => toggle(user, template, 'paused', 'active'),
    async idle() {
      while (running) await running;
    },
  };
}
