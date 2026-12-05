import { verify } from '../src/proofs/merkle';

// usage: tsx scripts/verify-proof.ts <leafId> [apiUrl]   (checks the Merkle path, then the root against Hedera's copy)
const leafId = process.argv[2];
const api = process.argv[3] ?? 'http://127.0.0.1:8787';
if (!leafId) throw new Error('usage: verify-proof.ts <leafId e.g. e3-12>');
const p = (await (await fetch(`${api}/api/proofs/${leafId}`)).json()) as {
  leaf: `0x${string}`; proof: `0x${string}`[]; root: `0x${string}`; sealed: boolean; sealedRoot: string | null; hcsTx: string | null; entry: unknown; epoch: number;
};
console.log('entry', JSON.stringify(p.entry));
console.log('merkle path verifies:', verify(p.leaf, p.proof, p.root));
if (!p.sealed) { console.log('epoch', p.epoch, 'is not sealed yet: the root above is provisional'); process.exit(0); }

// The seal message on the root's Hedera log topic carries the same root
const tree = (await (await fetch(`${api}/tree`)).json()) as { nodes: Record<string, { topics: { log: string }; role: string }> };
const rootLog = Object.values(tree.nodes).find((n) => n.role === 'root')!.topics.log;
const msgs = (await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/topics/${rootLog}/messages?limit=100&order=desc`)).json()) as { messages: { message: string; consensus_timestamp: string }[] };
const seal = msgs.messages.map((m) => ({ ts: m.consensus_timestamp, j: JSON.parse(Buffer.from(m.message, 'base64').toString()) })).find((m) => m.j.kind === 'seal' && m.j.epoch === p.epoch);
console.log('hedera seal message:', seal ? `${seal.ts} root ${seal.j.root}` : 'NOT FOUND');
console.log('root matches hedera:', !!seal && seal.j.root === p.root);
