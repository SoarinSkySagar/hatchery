import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PrivateKey } from '@hashgraph/sdk';
import { dbScopeOf } from '../db/install';
import type { DbState } from '../db/state';
import type { Tree } from './types';

export interface KeyVault {
  get(agentName: string): PrivateKey;
  has(agentName: string): boolean;
  /**
   * Persisted immediately: a key must never exist only in memory once its account holds funds. (Database mode: queued
   * at once, ahead of every later write of the tree, and flushed on a graceful stop.)
   */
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

/**
 * Files: <dir>/tree.json and <dir>/keys.json (mode 0600, gitignored via data/). In database mode (db/install.ts) the
 * platform's directories read and write the database instead: the tree as a document, keys encrypted.
 */
export function fileStore(dir: string): TreeStore {
  const db = dbScopeOf(dir);
  if (db) return dbStore(db.state, db.scope);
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

/** The tree and keys of a scope from the database's in-memory copy; writes are queued to the database in order. */
function dbStore(state: DbState, scope: string): TreeStore {
  state.assertServed(scope);
  return {
    load: () => {
      const text = state.getDoc(scope, 'tree');
      return text ? (JSON.parse(text, dec) as Tree) : null;
    },
    save: (t) => {
      state.setDoc(scope, 'tree', JSON.stringify(t, enc));
      state.noteEpoch(scope, t.epoch);
    },
    keys: {
      has: (n) => state.hasSecret(scope, n),
      get: (n) => {
        const hex = state.getSecret(scope, n);
        if (!hex) throw new Error(`no key stored for ${n}`);
        return PrivateKey.fromStringECDSA(hex);
      },
      set: (n, k) => state.setSecret(scope, n, k.toStringRaw()),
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
