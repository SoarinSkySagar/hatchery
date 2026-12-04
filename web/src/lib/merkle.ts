import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/** Same canonical JSON as the engine: object keys sorted at every depth. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

const hex = (b: Uint8Array) => `0x${bytesToHex(b)}`;
const unhex = (h: string) => Uint8Array.from(h.slice(2).match(/../g)!.map((x) => parseInt(x, 16)));
export const leafHash = (entry: unknown) => hex(keccak_256(utf8ToBytes(canonicalJson(entry))));
const pair = (a: string, b: string) => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return hex(keccak_256(new Uint8Array([...unhex(x), ...unhex(y)])));
};

/** Check a Merkle path in the browser: leaf -> root, sorted-pair keccak256. */
export function verifyPath(leaf: string, proof: string[], root: string): boolean {
  return proof.reduce((h, p) => pair(h, p), leaf) === root;
}
