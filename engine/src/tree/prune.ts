import type { EngineCtx } from './ports';
import { AGENT_TEXT_KEYS } from './records';
import { rootReportsKey } from './spawn';

const now = () => Math.floor(Date.now() / 1000);

/**
 * Remove a team. Order matters: stop new swaps first, cut the allowance, tell the trader to exit,
 * recover funds, record what could not be recovered, then drop the name and reporting rights.
 */
export async function pruneTeam(team: string, ctx: EngineCtx): Promise<void> {
  const tree = ctx.store.load();
  if (!tree) throw new Error('tree not initialised');
  const { hedera, ens, identity, fleet, store, rootKey, rootName } = ctx;

  const leadName = `${team}.${rootName}`;
  const lead = tree.nodes[leadName];
  if (!lead || lead.status === 'pruned') throw new Error(`no live team "${team}"`);
  const children = Object.values(tree.nodes).filter((n) => n.parent === leadName && n.status !== 'pruned');
  const trader = children.find((n) => n.role === 'trader');
  const leadKey = store.keys.get(leadName);

  if (trader) {
    if (trader.sepoliaAddress) await fleet.deactivate(trader.sepoliaAddress);
    await hedera.setHbarAllowance(ctx.rootAccountId, rootKey, trader.hederaAccountId, 0);
    await hedera.postMessage(lead.topics.commands!, leadKey, { type: 'exit', payload: {}, epoch: tree.epoch, ts: now() });
    // The trader's account is controlled by [traderKey, leadKey]; the engine holds the lead key
    await hedera.sweepHbar(trader.hederaAccountId, leadKey, ctx.rootAccountId);
    const tokens = await hedera.tokenBalances(trader.hederaAccountId);
    await ctx.log({ agent: rootName, kind: 'prune', ts: now(), data: { team, tokens } });
  }

  await hedera.updateSubmitKey(tree.nodes[tree.root]!.topics.reports!, rootKey, rootReportsKey(ctx, tree, [], [leadName]));

  for (const n of [...children, lead]) {
    const extra = n.erc8004Id !== undefined ? [identity.linkKey(n.erc8004Id)] : [];
    await ens.removeSubname(n.name, [...AGENT_TEXT_KEYS, ...extra]);
  }

  for (const n of [...children, lead]) tree.nodes[n.name]!.status = 'pruned';
  store.save(tree);
}
