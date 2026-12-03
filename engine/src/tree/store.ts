import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PrivateKey } from '@hashgraph/sdk';
import type { Tree } from './types';

export interface KeyVault {
  get(agentName: string): PrivateKey;
  has(agentName: string): boolean;
  /** Persisted immediately: a key must never exist only in memory once its account holds funds. */
  set(agentName: string, key: PrivateKey): void;
}

export interface TreeStore {
  load(): Tree | null;
  save(t: Tree): void;
  keys: KeyVault;
}

const enc = (_: string, v: unknown) => (typeof v === 'bigint' ? { $bigint: v.toString() } : v);
const dec = (_: string, v: unknown) =>
  v && typeof v === 'object' && '$bigint' in (v as object) ? BigInt((v as { $bigint: string }).$bigint) : v;

function writeJson(path: string, data: unknown, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, enc, 2));
  if (mode) chmodSync(path, mode);
}

/** Files: <dir>/tree.json and <dir>/keys.json (mode 0600, gitignored via data/). */
export function fileStore(dir: string): TreeStore {
  const treePath = `${dir}/tree.json`;
  const keysPath = `${dir}/keys.json`;
  const readKeys = (): Record<string, string> => (existsSync(keysPath) ? JSON.parse(readFileSync(keysPath, 'utf8')) : {});
  return {
    load: () => (existsSync(treePath) ? (JSON.parse(readFileSync(treePath, 'utf8'), dec) as Tree) : null),
    save: (t) => writeJson(treePath, t),
    keys: {
      has: (n) => n in readKeys(),
      get: (n) => {
        const hex = readKeys()[n];
        if (!hex) throw new Error(`no key stored for ${n}`);
        return PrivateKey.fromStringECDSA(hex);
      },
      set: (n, k) => writeJson(keysPath, { ...readKeys(), [n]: k.toStringRaw() }, 0o600),
    },
  };
}

export function memoryStore(): TreeStore {
  let tree: Tree | null = null;
  const keys = new Map<string, PrivateKey>();
  return {
    load: () => (tree ? structuredClone(tree) : null),
    save: (t) => { tree = structuredClone(t); },
    keys: {
      has: (n) => keys.has(n),
      get: (n) => { const k = keys.get(n); if (!k) throw new Error(`no key stored for ${n}`); return k; },
      set: (n, k) => { keys.set(n, k); },
    },
  };
}
