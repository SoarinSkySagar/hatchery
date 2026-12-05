import { readFileSync, existsSync } from 'node:fs';
import { buildTree, leafHash, verify } from '../src/proofs/merkle';

/**
 * usage: tsx scripts/proof-epochs.ts <from epoch> <to epoch> [journal dir] [--from-ts N --to-ts N]
 * For each epoch: rebuild the Merkle tree from the journal file, compare its root with the local seal and with the
 * seal message the notary posted on the root's Hedera log topic (read back from the public mirror node). Then give a
 * Merkle proof for every trade (`action` entry) and check it. Prints JSON. Needs no keys and no engine.
 */
const args = process.argv.slice(2);
const flag = (k: string) => (args.includes(k) ? Number(args[args.indexOf(k) + 1]) : undefined);
const [from, to] = [Number(args[0]), Number(args[1])];
const dir = args[2] && !args[2].startsWith('--') ? args[2] : new URL('../../data/journal', import.meta.url).pathname;
const fromTs = flag('--from-ts') ?? 0, toTs = flag('--to-ts') ?? Infinity;
const tree = JSON.parse(readFileSync(new URL('../../data/tree.json', import.meta.url), 'utf8'));
const topic: string = process.env.ROOT_LOG_TOPIC ?? tree.nodes[tree.root].topics.log;
const MIRROR = 'https://testnet.mirrornode.hedera.com';

// every seal message on the root log topic
const seals = new Map<number, { root: string; leaves: number; consensus: string; sequence: number }>();
let next: string | null = `/api/v1/topics/${topic}/messages?limit=100&order=asc`;
while (next) {
  const page = (await (await fetch(MIRROR + next)).json()) as { messages: { message: string; consensus_timestamp: string; sequence_number: number }[]; links: { next: string | null } };
  for (const m of page.messages) {
    try {
      const j = JSON.parse(Buffer.from(m.message, 'base64').toString());
      if (j.kind === 'seal' && !seals.has(j.epoch)) seals.set(j.epoch, { root: j.root, leaves: j.leaves, consensus: m.consensus_timestamp, sequence: m.sequence_number });
    } catch { /* not JSON: skip */ }
  }
  next = page.links.next;
}

const epochs: unknown[] = [];
const trades: unknown[] = [];
for (let e = from; e <= to; e++) {
  const file = `${dir}/epoch-${e}.jsonl`;
  if (!existsSync(file)) continue;
  const entries = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const sealPath = `${dir}/epoch-${e}.seal.json`;
  const local = existsSync(sealPath) ? JSON.parse(readFileSync(sealPath, 'utf8')) : null;
  const onChain = seals.get(e) ?? null;
  // An entry written while the seal was being posted lands after the sealed ones: the seal covers the first `leaves`.
  const sealedCount = onChain?.leaves ?? entries.length;
  const leaves = entries.slice(0, sealedCount).map(leafHash);
  const t = buildTree(leaves);
  epochs.push({
    epoch: e, entries: entries.length, sealedLeaves: sealedCount, lateEntries: entries.slice(sealedCount).map((x) => ({ agent: x.agent, kind: x.kind, ts: x.ts })),
    root: t.root,
    localSeal: local ? { root: local.root, hcsTx: local.hcsTx, matches: local.root === t.root } : null,
    hedera: onChain ? { ...onChain, topic, matches: onChain.root === t.root } : null,
  });
  entries.forEach((entry, i) => {
    if (entry.kind !== 'action' || entry.ts < fromTs || entry.ts > toTs) return;
    if (i >= sealedCount) { trades.push({ leafId: `e${e}-${i}`, entry, leaf: leafHash(entry), proof: null, root: null, verifies: false, sealedOnHedera: false }); return; }
    const proof = t.proof(i);
    trades.push({ leafId: `e${e}-${i}`, entry, leaf: leaves[i], proof, root: t.root, verifies: verify(leaves[i]!, proof, t.root), sealedOnHedera: !!onChain && onChain.root === t.root });
  });
}
console.log(JSON.stringify({ topic, epochs, trades }, null, 2));
