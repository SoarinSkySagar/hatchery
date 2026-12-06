import { KeyList, PrivateKey } from '@hashgraph/sdk';
import type { Hex } from 'viem';
import { longZeroAddress, type VenuePort } from '../evm/venues';
import type { DeskSpec } from '../stack/desk';
import type { EngineCtx } from './ports';
import { recordsFor } from './records';
import { rootReportsKey } from './spawn';
import type { AgentNode, Role, Tree } from './types';

const evmOf = (k: PrivateKey) => `0x${k.publicKey.toEvmAddress()}` as Hex;
const clean = (r: ReturnType<typeof recordsFor>) => ({ ...r, text: Object.fromEntries(Object.entries(r.text).filter(([, v]) => v !== '')) });
/** HBAR a Hedera trader keeps for the fees of its own contract calls (legacy tree; user trees pass their own). */
export const TRADER_GAS_HBAR = 15;
/** Registry caps (USD per swap) of a trader that starts without capital; the epoch raises them once money arrives. */
export const DEFAULT_START_CAP_USD = 25;

export interface SpawnDeskOptions {
  /** USD split across the traders as allowances (default: the spec's capital). 0: no allowances, the money comes later. */
  capital?: number;
  /** HBAR each Hedera trader starts with for its fees (default TRADER_GAS_HBAR). */
  traderHbar?: number;
}

interface Plan {
  node: AgentNode;
  key: PrivateKey;
  parentKey: PrivateKey;
}

async function makeAccount(ctx: EngineCtx, name: string, parentKey: PrivateKey, hbar: number) {
  const acct = await ctx.hedera.createChildAccount(parentKey, hbar);
  ctx.store.keys.set(name, acct.key);
  return acct;
}

function baseNode(name: string, label: string, role: Role, parent: string, acct: { accountId: string; evmAddress: Hex }, extra: Partial<AgentNode>): AgentNode {
  return {
    name, label, role, parent, hederaAccountId: acct.accountId, evmAddress: acct.evmAddress,
    topics: { log: '' }, status: 'active', limit: 0, fitness: 0, strikes: 0, generation: 0, genome: {},
    durable: true, rep: 1, compute: 0, ...extra,
  };
}

async function topics(ctx: EngineCtx, plans: Plan[], parents: Record<string, Plan[]>) {
  const { hedera } = ctx;
  for (const p of plans) p.node.topics.log = await hedera.createTopic(p.key.publicKey, `${p.node.name}/log`);
  for (const [parentName, kids] of Object.entries(parents)) {
    const parent = plans.find((p) => p.node.name === parentName)!;
    const kidKeys = new KeyList(kids.map((k) => k.key.publicKey), 1);
    parent.node.topics.commands = await hedera.createTopic(parent.key.publicKey, `${parentName}/commands`);
    parent.node.topics.reports = await hedera.createTopic(kidKeys, `${parentName}/reports`, parent.key);
    if (parent.node.role === 'intel') parent.node.topics.peers = await hedera.createTopic(kidKeys, `${parentName}/peers`, parent.key);
  }
}

/**
 * Each agent's ENS name and its records (one create, one records transaction). With an ENS queue (v3 user trees) they
 * are queued in order, parents first, and the user's engine writes them in the background.
 */
async function names(ctx: EngineCtx, plans: Plan[], extra: (n: AgentNode) => Record<string, string>) {
  for (const p of plans) {
    const parent = p.node.parent!;
    const rec = clean(recordsFor(p.node, ctx.apiUrl, { 'hatchery.kind': p.node.role, 'hatchery.rep': String(p.node.rep ?? 1), ...extra(p.node) }));
    if (ctx.ensQueue) {
      ctx.ensQueue.enqueue({ op: 'create', name: p.node.name, parent, label: p.node.label, records: rec.text, addr: rec.addr, durable: true });
      continue;
    }
    await ctx.ens.createSubname(parent, p.node.label, ctx.ensOwner);
    await ctx.ens.setRecords(p.node.name, rec);
  }
}

/** ENSIP-25: link the name to its ERC-8004 identity; queued into the name's pending create when names are queued. */
async function linkIdentity(ctx: EngineCtx, name: string, agentId: bigint) {
  if (ctx.ensQueue) return ctx.ensQueue.enqueue({ op: 'records', name, records: { [ctx.identity.linkKey(agentId)]: '1' }, durable: true });
  await ctx.identity.linkEnsName(name, agentId);
}

const PERMANENT: { label: string; role: Role; children?: { label: string; role: Role }[] }[] = [
  { label: 'warden', role: 'warden' },
  { label: 'notary', role: 'notary' },
  { label: 'embassy', role: 'embassy', children: [{ label: 'gate', role: 'gate' }, { label: 'scout', role: 'scout' }, { label: 'purse', role: 'purse' }] },
];

/** The children every tree has (spec 5): warden, notary and the embassy with its gate, scout and purse. Idempotent. */
export async function ensurePermanent(ctx: EngineCtx): Promise<void> {
  const tree = ctx.store.load();
  if (!tree) throw new Error('tree not initialised');
  const root = tree.root;
  if (tree.nodes[`warden.${root}`]) return;

  const plans: Plan[] = [];
  const kidsOf: Record<string, Plan[]> = {};
  for (const p of PERMANENT) {
    const name = `${p.label}.${root}`;
    const acct = await makeAccount(ctx, name, ctx.rootKey, 0);
    const plan: Plan = { node: baseNode(name, p.label, p.role, root, acct, {}), key: acct.key, parentKey: ctx.rootKey };
    plans.push(plan);
    for (const c of p.children ?? []) {
      const cn = `${c.label}.${name}`;
      const ca = await makeAccount(ctx, cn, acct.key, 0);
      const cp: Plan = { node: baseNode(cn, c.label, c.role, name, ca, { depth: 2 }), key: ca.key, parentKey: acct.key };
      plans.push(cp);
      (kidsOf[name] ??= []).push(cp);
    }
  }
  await topics(ctx, plans, kidsOf);
  for (const p of plans) tree.nodes[p.node.name] = p.node;
  await ctx.hedera.updateSubmitKey(tree.nodes[root]!.topics.reports!, ctx.rootKey, rootReportsKey(ctx, tree));
  ctx.store.save(tree);
  await names(ctx, plans, () => ({}));
}

/**
 * Spawn a desk (a selectable job): desk -> intel -> one researcher per source, plus one trader per instrument.
 * Money: each trader gets an equal share of `capital` as a tUSD allowance from the root, registered on the venue.
 * With `opts.capital` 0 (a user tree, funded by deposits) the traders get no allowance and small default caps; the
 * epoch hands them the root's free balance once the user deposits.
 */
export async function spawnDesk(spec: DeskSpec, ctx: EngineCtx, venue: VenuePort, opts: SpawnDeskOptions = {}): Promise<AgentNode> {
  const tree = ctx.store.load();
  if (!tree) throw new Error('tree not initialised');
  const root = tree.root;
  const deskName = `${spec.desk}.${root}`;
  if (tree.nodes[deskName] && tree.nodes[deskName]!.status !== 'pruned') throw new Error(`desk "${spec.desk}" already exists`);

  const intelName = `intel.${deskName}`;
  const common = { team: spec.desk, venue: spec.venue };
  const deskAcct = await makeAccount(ctx, deskName, ctx.rootKey, 0);
  const desk: Plan = { node: baseNode(deskName, spec.desk, 'desk', root, deskAcct, { ...common, depth: 1 }), key: deskAcct.key, parentKey: ctx.rootKey };
  const intelAcct = await makeAccount(ctx, intelName, desk.key, 0);
  const intel: Plan = { node: baseNode(intelName, 'intel', 'intel', deskName, intelAcct, { ...common, depth: 2, compute: 20 }), key: intelAcct.key, parentKey: desk.key };

  const researchers: Plan[] = [];
  for (const src of spec.intel.sources) {
    const n = `${src}.${intelName}`;
    const a = await makeAccount(ctx, n, intel.key, 0);
    researchers.push({ node: baseNode(n, src, 'researcher', intelName, a, { ...common, depth: 3, topic: src, compute: 20 }), key: a.key, parentKey: intel.key });
  }

  const share = (opts.capital ?? spec.capital) / spec.instruments.length;
  const traders: Plan[] = [];
  for (const ins of spec.instruments) {
    const n = `${ins}.${deskName}`;
    const a = await makeAccount(ctx, n, desk.key, spec.venue === 'hedera' ? (opts.traderHbar ?? TRADER_GAS_HBAR) : 0);
    const onChain = spec.venue === 'hedera' ? longZeroAddress(a.accountId) : a.evmAddress;
    traders.push({
      node: baseNode(n, ins, 'trader', deskName, { accountId: a.accountId, evmAddress: onChain }, {
        ...common, depth: 2, instrument: ins, limit: share, risk: { V0: share, ...spec.risk },
        ...(spec.venue === 'sepolia' ? { sepoliaAddress: onChain } : {}),
      }),
      key: a.key,
      parentKey: desk.key,
    });
  }

  const all = [desk, intel, ...researchers, ...traders];
  await topics(ctx, all, { [deskName]: [intel, ...traders], [intelName]: researchers });
  for (const p of all) tree.nodes[p.node.name] = p.node;
  tree.desks = { ...(tree.desks ?? {}), [spec.desk]: spec };
  await ctx.hedera.updateSubmitKey(tree.nodes[root]!.topics.reports!, ctx.rootKey, rootReportsKey(ctx, tree, [deskName]));

  // Money: an on-chain allowance and a registry entry per trader (leverage only for the perps trader). Without
  // capital there is no allowance yet and the caps start small (recorded so the epoch knows when to rewrite them).
  for (const t of traders) {
    const cap = share > 0 ? share : DEFAULT_START_CAP_USD;
    await venue.registerAgent(t.node.evmAddress, {
      maxPerSwapUsd: cap,
      maxPerDayUsd: cap * 2,
      maxLeverage: t.node.instrument === 'perps' ? 3 : 1,
    });
    if (share > 0) await venue.allow(t.node.evmAddress, share);
    else t.node.capUsd = cap;
  }
  ctx.store.save(tree);

  await names(ctx, all, (n) => ({ 'hatchery.desk': spec.desk, ...(n.instrument ? { 'hatchery.instrument': n.instrument } : {}) }));
  for (const t of traders) {
    const id = await ctx.identity.registerAgent(`${ctx.apiUrl}/agents/${t.node.name}.json`);
    tree.nodes[t.node.name]!.erc8004Id = id;
    ctx.store.save(tree); // the identity is minted: never mint it twice
    await linkIdentity(ctx, t.node.name, id);
  }
  ctx.store.save(tree);
  return tree.nodes[deskName]!;
}

/**
 * Give a live desk one more durable researcher (for example `smart`): a Hedera account under intel, its own log topic,
 * a place in the KeyList that may post on intel's reports and peers topics, and an ENS name. Idempotent.
 */
export async function addResearcher(ctx: EngineCtx, desk: string, source: 'news' | 'social' | 'smart'): Promise<AgentNode> {
  const tree = ctx.store.load()!;
  const intelName = `intel.${desk}.${tree.root}`;
  const intel = tree.nodes[intelName];
  if (!intel) throw new Error(`no desk "${desk}"`);
  const name = `${source}.${intelName}`;
  if (tree.nodes[name]) return tree.nodes[name]!;
  const intelKey = ctx.store.keys.get(intelName);
  const a = await makeAccount(ctx, name, intelKey, 0);
  const plan: Plan = { node: baseNode(name, source, 'researcher', intelName, a, { team: intel.team, venue: intel.venue, depth: 3, topic: source, compute: 20 }), key: a.key, parentKey: intelKey };
  plan.node.topics.log = await ctx.hedera.createTopic(a.key.publicKey, `${name}/log`);
  const posters = Object.values(tree.nodes).filter((n) => n.parent === intelName && n.role === 'researcher' && n.durable !== false).map((n) => ctx.store.keys.get(n.name).publicKey);
  const kidKeys = new KeyList([...posters, a.key.publicKey], 1);
  if (intel.topics.reports) await ctx.hedera.updateSubmitKey(intel.topics.reports, intelKey, kidKeys);
  if (intel.topics.peers) await ctx.hedera.updateSubmitKey(intel.topics.peers, intelKey, kidKeys);
  tree.nodes[name] = plan.node;
  ctx.store.save(tree);
  await names(ctx, [plan], () => ({ 'hatchery.desk': intel.team ?? '' }));
  return plan.node;
}

export type { Tree };
