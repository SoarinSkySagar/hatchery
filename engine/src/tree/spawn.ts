import { createHash } from 'node:crypto';
import { KeyList, PrivateKey } from '@hashgraph/sdk';
import { parseUnits } from 'viem';
import { longZeroAddress } from '../evm/venues';
import type { Stack } from '../stack/schema';
import type { EngineCtx } from './ports';
import { recordsFor } from './records';
import type { AgentNode, Role, Tree } from './types';

const now = () => Math.floor(Date.now() / 1000);
const evmOf = (k: PrivateKey) => `0x${k.publicKey.toEvmAddress()}` as `0x${string}`;
const clean = (r: ReturnType<typeof recordsFor>) => ({ ...r, text: Object.fromEntries(Object.entries(r.text).filter(([, v]) => v !== '')) });

function mk(name: string, label: string, role: Role, parent: string | null, acct: { accountId: string; evm: `0x${string}` }, topics: AgentNode['topics'], extra: Partial<AgentNode> = {}): AgentNode {
  return {
    name, label, role, parent, hederaAccountId: acct.accountId, evmAddress: acct.evm, topics,
    status: 'active', limit: 0, fitness: 0, strikes: 0, generation: 0, genome: {}, ...extra,
  };
}

/** Submit key for root `reports`: threshold 1 of the root's live children (elder + leads). */
export function rootReportsKey(ctx: EngineCtx, tree: Tree, withLeads: string[] = [], without: string[] = []): KeyList {
  const names = Object.values(tree.nodes)
    .filter((n) => n.parent === tree.root && n.status === 'active' && !without.includes(n.name))
    .map((n) => n.name);
  for (const l of withLeads) if (!names.includes(l)) names.push(l);
  return new KeyList(names.map((n) => ctx.store.keys.get(n).publicKey), 1);
}

export async function initRoot(ctx: EngineCtx, budgetHbar: number): Promise<Tree> {
  return makeRoot(ctx, budgetHbar, { evm: evmOf(ctx.rootKey), extraText: {} });
}

/**
 * v3: the root of a user's tree, `<username>.<platform>`. Same as `initRoot` (root topics, elder, records), but its
 * address on the EVM is the long-zero address of its account (it has no alias), and the records signup wrote on the
 * name (description, the owner's `addr(60)`) are kept. The name itself already exists: signup created it.
 */
export async function initUserRoot(ctx: EngineCtx, budgetHbar: number): Promise<Tree> {
  return makeRoot(ctx, budgetHbar, { evm: longZeroAddress(ctx.rootAccountId), extraText: { 'hatchery.kind': 'root' }, dropText: ['description'] });
}

async function makeRoot(ctx: EngineCtx, budgetHbar: number, o: { evm: `0x${string}`; extraText: Record<string, string>; dropText?: string[] }): Promise<Tree> {
  const existing = ctx.store.load();
  if (existing) return existing;
  const { hedera, ens, store, rootKey, rootName } = ctx;

  const elderName = `elder.${rootName}`;
  const elderAcct = await hedera.createChildAccount(rootKey, 0);
  store.keys.set(elderName, elderAcct.key);

  const rootLog = await hedera.createTopic(rootKey.publicKey, `${rootName}/log`);
  const rootCommands = await hedera.createTopic(rootKey.publicKey, `${rootName}/commands`);
  const rootReports = await hedera.createTopic(new KeyList([elderAcct.key.publicKey], 1), `${rootName}/reports`, rootKey);
  const commons = await hedera.createTopic(null, 'hatchery/commons');
  const elderLog = await hedera.createTopic(elderAcct.key.publicKey, `${elderName}/log`);

  const root = mk(rootName, rootName, 'root', null, { accountId: ctx.rootAccountId, evm: o.evm }, { log: rootLog, commands: rootCommands, reports: rootReports }, { limit: budgetHbar });
  const elder = mk(elderName, 'elder', 'elder', rootName, { accountId: elderAcct.accountId, evm: elderAcct.evmAddress }, { log: elderLog });
  const tree: Tree = { root: rootName, nodes: { [root.name]: root, [elder.name]: elder }, commonsTopic: commons, epoch: 0, budget: budgetHbar };

  const rootRec = clean(recordsFor(root, ctx.apiUrl, o.extraText));
  for (const k of o.dropText ?? []) delete rootRec.text[k];
  const elderRec = clean(recordsFor(elder, ctx.apiUrl));
  if (ctx.ensQueue) {
    // v3 user tree: in the background (the user's engine drains the queue); the root's name already exists
    ctx.ensQueue.enqueue({ op: 'records', name: rootName, records: rootRec.text, addr: rootRec.addr, durable: true });
    ctx.ensQueue.enqueue({ op: 'create', name: elderName, parent: rootName, label: 'elder', records: elderRec.text, addr: elderRec.addr, durable: true });
  } else {
    await ens.createSubname(rootName, 'elder', ctx.ensOwner);
    await ens.setRecords(rootName, rootRec);
    await ens.setRecords(elderName, elderRec);
  }
  store.save(tree);
  return tree;
}

export interface SpawnOpts {
  /** Set when a team is bred from another: records the parent team and its generation + 1. */
  lineage?: { parentTeam: string; generation: number };
}

export async function spawnTeam(stack: Stack, ctx: EngineCtx, opts: SpawnOpts = {}): Promise<AgentNode> {
  const tree = ctx.store.load();
  if (!tree) throw new Error('tree not initialised: run initRoot first');
  const { hedera, ens, identity, fleet, store, rootKey, rootName } = ctx;

  const leadName = `${stack.team}.${rootName}`;
  if (tree.nodes[leadName] && tree.nodes[leadName]!.status !== 'pruned') throw new Error(`team "${stack.team}" already exists`);
  const allocated = Object.values(tree.nodes).filter((n) => n.role === 'trader' && n.status !== 'pruned').reduce((s, n) => s + n.limit, 0);
  if (allocated + stack.limit > tree.budget) throw new Error(`limit ${stack.limit} exceeds remaining budget ${tree.budget - allocated}`);

  const utilName = `utility.${leadName}`;
  const traderName = `trader.${leadName}`;

  // Accounts: every key is persisted the moment the account exists.
  const lead = await hedera.createChildAccount(rootKey, 0);
  store.keys.set(leadName, lead.key);
  const util = await hedera.createChildAccount(lead.key, 0);
  store.keys.set(utilName, util.key);
  const trader = await hedera.createChildAccount(lead.key, 2); // traders pay their own allowance-draw fees
  store.keys.set(traderName, trader.key);

  // Topics
  const leadLog = await hedera.createTopic(lead.key.publicKey, `${leadName}/log`);
  const commands = await hedera.createTopic(lead.key.publicKey, `${leadName}/commands`);
  const reports = await hedera.createTopic(new KeyList([util.key.publicKey, trader.key.publicKey], 1), `${leadName}/reports`, lead.key);
  const utilLog = await hedera.createTopic(util.key.publicKey, `${utilName}/log`);
  const traderLog = await hedera.createTopic(trader.key.publicKey, `${traderName}/log`);

  // The new lead may now report to root
  const rootNode = tree.nodes[tree.root]!;
  await hedera.updateSubmitKey(rootNode.topics.reports!, rootKey, rootReportsKey(ctx, tree, [leadName]));

  // Money: the trader's cap is the Hedera allowance, enforced by the network
  await hedera.setHbarAllowance(ctx.rootAccountId, rootKey, trader.accountId, stack.limit);

  const sepolia = stack.venue === 'sepolia';
  const base = { team: stack.team, generation: opts.lineage?.generation ?? 0, genome: stack.genome, ...(opts.lineage ? { parentTeam: opts.lineage.parentTeam } : {}) };
  const lineageText: Record<string, string> = opts.lineage ? { 'hatchery.parent-team': opts.lineage.parentTeam } : {};
  const leadNode = mk(leadName, stack.team, 'lead', rootName, { accountId: lead.accountId, evm: lead.evmAddress }, { log: leadLog, commands, reports }, base);
  const utilNode = mk(utilName, 'utility', 'utility', leadName, { accountId: util.accountId, evm: util.evmAddress }, { log: utilLog }, base);
  const traderNode = mk(traderName, 'trader', 'trader', leadName, { accountId: trader.accountId, evm: trader.evmAddress }, { log: traderLog }, {
    ...base, limit: stack.limit, ...(sepolia ? { sepoliaAddress: trader.evmAddress } : {}),
  });

  // Names (ENSv2 on Sepolia): team, then its two children
  await ens.createSubname(rootName, stack.team, ctx.ensOwner);
  await ens.createSubname(leadName, 'utility', ctx.ensOwner);
  await ens.createSubname(leadName, 'trader', ctx.ensOwner);
  const stackJson = JSON.stringify(stack);
  await ens.setRecords(leadName, clean(recordsFor(leadNode, ctx.apiUrl, { 'hatchery.stack': stackJson, ...lineageText })));
  await ens.setRecords(utilName, clean(recordsFor(utilNode, ctx.apiUrl, lineageText)));
  await ens.setRecords(traderName, clean(recordsFor(traderNode, ctx.apiUrl, lineageText)));

  // Identity: ERC-8004 for the agent that holds money, linked to its name (ENSIP-25)
  const agentId = await identity.registerAgent(`${ctx.apiUrl}/agents/${traderName}.json`);
  await identity.linkEnsName(traderName, agentId);
  traderNode.erc8004Id = agentId;

  if (sepolia) {
    // On Sepolia the stack's numbers are tUSD: per-swap cap = maxTrade, per-day cap = limit
    await fleet.addAgent(trader.evmAddress, { maxPerSwap: parseUnits(String(stack.trader.maxTrade), 18), maxPerDay: parseUnits(String(stack.limit), 18) });
  }

  for (const n of [leadNode, utilNode, traderNode]) tree.nodes[n.name] = n;
  tree.stacks = { ...(tree.stacks ?? {}), [stack.team]: stack };
  store.save(tree);
  await ctx.log({
    agent: rootName, kind: 'spawn', ts: now(),
    data: { team: stack.team, stackSha256: createHash('sha256').update(stackJson).digest('hex'), trader: trader.accountId, limit: stack.limit, venue: stack.venue },
  });
  return leadNode;
}
