import { keccak256, toBytes, type Hex } from 'viem';

/** JSON with object keys sorted at every depth, so the same data always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export const leafHash = (entry: unknown): Hex => keccak256(toBytes(canonicalJson(entry)));
const pair = (a: Hex, b: Hex): Hex => (a < b ? keccak256(`0x${a.slice(2)}${b.slice(2)}`) : keccak256(`0x${b.slice(2)}${a.slice(2)}`));
export const EMPTY_ROOT: Hex = keccak256('0x');

/** Sorted-pair keccak Merkle tree. An odd node out is carried up unchanged (never duplicated). */
export function buildTree(leaves: Hex[]): { root: Hex; proof(i: number): Hex[] } {
  if (leaves.length === 0) return { root: EMPTY_ROOT, proof: () => { throw new Error('empty tree has no proofs'); } };
  const levels: Hex[][] = [leaves];
  while (levels[levels.length - 1]!.length > 1) {
    const cur = levels[levels.length - 1]!;
    const next: Hex[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? pair(cur[i]!, cur[i + 1]!) : cur[i]!);
    levels.push(next);
  }
  return {
    root: levels[levels.length - 1]![0]!,
    proof(index: number) {
      if (index < 0 || index >= leaves.length) throw new Error('leaf index out of range');
      const out: Hex[] = [];
      let i = index;
      for (const level of levels.slice(0, -1)) {
        const sib = i % 2 === 0 ? i + 1 : i - 1;
        if (sib < level.length) out.push(level[sib]!);
        i = Math.floor(i / 2);
      }
      return out;
    },
  };
}

export function verify(leaf: Hex, proof: Hex[], root: Hex): boolean {
  return proof.reduce((h, p) => pair(h, p), leaf) === root;
}
