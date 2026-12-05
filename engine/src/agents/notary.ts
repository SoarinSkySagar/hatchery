import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Hex } from 'viem';
import { Journal } from '../proofs/journal';
import { buildTree, leafHash } from '../proofs/merkle';
import type { EngineCtx } from '../tree/ports';
import { now } from './common';

export interface Seal {
  epoch: number;
  root: Hex;
  leaves: number;
  hcsTx: string;
  sealedAt: number;
}

/**
 * The notary turns an epoch's journal into a Merkle tree and anchors its root on Hedera (root log topic) and in ENS
 * (`hatchery.merkle` = "<epoch>:<root>"). Anyone can then check a single decision against the root without trusting us.
 */
export class Notary {
  constructor(private ctx: EngineCtx, private journal: Journal) {}

  async seal(epoch: number): Promise<Seal> {
    const path = this.journal.sealPath(epoch);
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as Seal; // idempotent
    const entries = this.journal.epoch(epoch);
    const tree = buildTree(entries.map(leafHash));
    const rootNode = this.ctx.store.load()!.nodes[this.ctx.store.load()!.root]!;
    const hcsTx = await this.ctx.hedera.postMessage(rootNode.topics.log, this.ctx.rootKey, { kind: 'seal', epoch, root: tree.root, leaves: entries.length, ts: now() });
    // The root is already anchored on Hedera; a flaky Sepolia RPC must not lose the seal. The ENS record is a convenience mirror.
    await this.ctx.ens.setRecords(rootNode.name, { text: { 'hatchery.merkle': `${epoch}:${tree.root}` } }).catch((e) => console.error('[notary] ens record not set:', String(e).slice(0, 120)));
    const seal: Seal = { epoch, root: tree.root, leaves: entries.length, hcsTx, sealedAt: now() };
    writeFileSync(path, JSON.stringify(seal, null, 2));
    return seal;
  }
}
