import { Journal, type Seal } from '../proofs/journal';
import { buildTree, leafHash } from '../proofs/merkle';
import type { EngineCtx } from '../tree/ports';
import { now } from './common';

export type { Seal };

/**
 * The notary turns an epoch's journal into a Merkle tree and anchors its root on Hedera (root log topic) and in ENS
 * (`hatchery.merkle` = "<epoch>:<root>"). Anyone can then check a single decision against the root without trusting us.
 */
export class Notary {
  constructor(private ctx: EngineCtx, private journal: Journal) {}

  async seal(epoch: number): Promise<Seal> {
    const done = await this.journal.readSeal(epoch);
    if (done) return done; // idempotent
    const entries = await this.journal.readEpoch(epoch);
    const tree = buildTree(entries.map(leafHash));
    const rootNode = this.ctx.store.load()!.nodes[this.ctx.store.load()!.root]!;
    const hcsTx = await this.ctx.hedera.postMessage(rootNode.topics.log, this.ctx.rootKey, { kind: 'seal', epoch, root: tree.root, leaves: entries.length, ts: now() });
    // The root is already anchored on Hedera; a flaky Sepolia RPC must not lose the seal. The ENS record is a convenience mirror.
    await this.ctx.ens.setRecords(rootNode.name, { text: { 'hatchery.merkle': `${epoch}:${tree.root}` } }).catch((e) => console.error('[notary] ens record not set:', String(e).slice(0, 120)));
    const seal: Seal = { epoch, root: tree.root, leaves: entries.length, hcsTx, sealedAt: now() };
    await this.journal.writeSeal(seal);
    return seal;
  }
}
