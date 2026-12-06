import { loadRegistry, userDir, visibleTo, type Owner, type User } from '../platform/registry';
import { fileStore } from '../tree/store';
import type { AgentNode, Tree } from '../tree/types';

/**
 * ENS search across the public trees (spec "ENS search"): every agent name in every ready, public user's tree, by
 * substring, and one name with its subtree and its on-chain ENS records. Trees are read from the users' data dirs and
 * kept 30 s; visibility is read from the registry on every request, so a tree made private disappears at once.
 */

/** Reads a name's ENS records (live: viem through the Universal Resolver). Throws when ENS cannot be read. */
export interface EnsReader {
  getText(name: string, key: string): Promise<string | null>;
  getAddr(name: string, coinType: number): Promise<string | null>;
}

export interface SearchResult {
  name: string;
  username: string;
  role: string;
  label: string;
  status: string;
  depth: number;
}

export interface NodeView {
  name: string;
  label: string;
  role: string;
  status: string;
  rep: number;
  depth: number;
  parent: string | null;
  instrument?: string;
  venue?: string;
  topic?: string;
  generation?: number;
}

export const SEARCH_MAX = 50;
export const SUBTREE_MAX = 300;
export const TREE_TTL_MS = 30_000;
export const ENS_TTL_MS = 60_000;
const ENS_TIMEOUT_MS = 8_000;
/** The text records shown for a name (whatever is set). */
export const ENS_KEYS = ['hatchery.kind', 'role', 'parent', 'hatchery.rep', 'hatchery.desk', 'status', 'limit', 'description'];
export const ENS_ERROR = 'could not read ENS right now';
export const ensAppUrl = (name: string) => `https://sepolia.app.ens.domains/${name}`;

const QUERY = /^[a-z0-9.-]{2,100}$/;
const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** The lowercased query, or null when it is not 2-100 characters of a-z 0-9 . - */
export function searchQuery(q: unknown): string | null {
  if (typeof q !== 'string') return null;
  const s = q.trim().toLowerCase();
  return QUERY.test(s) ? s : null;
}

/** `<...>.<username>.<platform>` → its username; null when the name is malformed or not under the platform name. */
export function parseAgentName(raw: unknown, platformName: string): { name: string; username: string } | null {
  if (typeof raw !== 'string' || raw.length > 255) return null;
  const name = raw.toLowerCase();
  const suffix = `.${platformName}`;
  if (!NAME.test(name) || !name.endsWith(suffix)) return null;
  const rest = name.slice(0, -suffix.length);
  const username = rest.split('.').pop()!;
  return username ? { name, username } : null;
}

const labelsOf = (name: string) => name.split('.').length;
const depthIn = (name: string, rootName: string) => Math.max(0, labelsOf(name) - labelsOf(rootName));

function viewOf(n: AgentNode, rootName: string): NodeView {
  return {
    name: n.name, label: n.name.split('.')[0]!, role: n.role, status: n.status, rep: n.rep ?? 1, depth: depthIn(n.name, rootName), parent: n.parent ?? null,
    ...(n.instrument ? { instrument: n.instrument } : {}),
    ...(n.venue ? { venue: n.venue } : {}),
    ...(n.topic ? { topic: n.topic } : {}),
    ...(n.generation !== undefined ? { generation: n.generation } : {}),
  };
}

/** Every node of a user's tree, plus the root name even before the tree file exists. */
function nodesOf(u: User, tree: Tree | null): NodeView[] {
  const views = Object.values(tree?.nodes ?? {}).map((n) => viewOf(n, u.rootName));
  if (!views.some((v) => v.name === u.rootName)) views.push({ name: u.rootName, label: u.username, role: 'root', status: 'active', rep: 1, depth: 0, parent: null });
  return views;
}

const byDepthThenName = (a: { depth: number; name: string }, b: { depth: number; name: string }) => a.depth - b.depth || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** 0 exact name, 1 name starts with q, 2 label starts with q, 3 substring, -1 no match. */
function tier(v: { name: string; label: string }, q: string): number {
  if (v.name === q) return 0;
  if (v.name.startsWith(q)) return 1;
  if (v.label.startsWith(q)) return 2;
  return v.name.includes(q) ? 3 : -1;
}

export interface EnsSearchOptions {
  /** Platform data dir (platform.json, users/<username>/). */
  dir: string;
  /** Milliseconds. */
  now?: () => number;
  reader?: EnsReader;
}

export function createEnsSearch(opts: EnsSearchOptions) {
  const now = opts.now ?? Date.now;
  const trees = new Map<string, { at: number; tree: Tree | null }>();
  const ens = new Map<string, { at: number; value: { records: Record<string, string>; addr60?: string } }>();

  const treeOf = (u: User): Tree | null => {
    const c = trees.get(u.username);
    if (c && now() - c.at < TREE_TTL_MS) return c.tree;
    let tree: Tree | null = null;
    try { tree = fileStore(userDir(opts.dir, u.username)).load(); } catch { /* unreadable: no nodes */ }
    trees.set(u.username, { at: now(), tree });
    return tree;
  };

  /** Ready users this caller may see (public, or their own). */
  const visibleUsers = (who: Owner | null): User[] => Object.values(loadRegistry(opts.dir).users).filter((u) => u.status === 'ready' && visibleTo(u, who));

  const withTimeout = <T>(p: Promise<T>): Promise<T> =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ENS_TIMEOUT_MS).unref?.())]);

  async function readEns(name: string): Promise<{ records: Record<string, string>; addr60?: string }> {
    const c = ens.get(name);
    if (c && now() - c.at < ENS_TTL_MS) return c.value;
    if (!opts.reader) throw new Error('no ENS reader');
    const r = opts.reader;
    const [texts, addr] = await withTimeout(Promise.all([Promise.all(ENS_KEYS.map((k) => r.getText(name, k))), r.getAddr(name, 60)]));
    const records: Record<string, string> = {};
    ENS_KEYS.forEach((k, i) => { if (texts[i]) records[k] = texts[i]!; });
    const value = { records, ...(addr && !/^0x0+$/.test(addr) ? { addr60: addr } : {}) };
    ens.set(name, { at: now(), value });
    if (ens.size > 5000) ens.delete(ens.keys().next().value!);
    return value;
  }

  return {
    /** Best matches first, at most SEARCH_MAX. `q` must already be valid (searchQuery). */
    search(q: string, who: Owner | null): { results: SearchResult[]; truncated: boolean } {
      const hits: (SearchResult & { tier: number })[] = [];
      for (const u of visibleUsers(who)) {
        for (const v of nodesOf(u, treeOf(u))) {
          const t = tier(v, q);
          if (t >= 0) hits.push({ name: v.name, username: u.username, role: v.role, label: v.label, status: v.status, depth: v.depth, tier: t });
        }
      }
      hits.sort((a, b) => a.tier - b.tier || byDepthThenName(a, b));
      return { results: hits.slice(0, SEARCH_MAX).map(({ tier: _t, ...r }) => r), truncated: hits.length > SEARCH_MAX };
    },

    /** One name of a tree this caller may see, its subtree and its ENS records; null when there is no such name. */
    async name(name: string, username: string, who: Owner | null) {
      const u = visibleUsers(who).find((x) => x.username === username);
      if (!u) return null;
      const all = nodesOf(u, treeOf(u));
      const node = all.find((v) => v.name === name);
      if (!node) return null;
      const under = all.filter((v) => v.name.endsWith(`.${name}`)).sort(byDepthThenName);
      const subtree = [node, ...under];
      let ensPart: { ens: { records: Record<string, string>; addr60?: string } | null; ensError?: string };
      try {
        ensPart = { ens: await readEns(name) };
      } catch {
        // RPC errors can carry the RPC URL and its key: never sent
        ensPart = { ens: null, ensError: ENS_ERROR };
      }
      return {
        name, username, rootName: u.rootName, node,
        subtree: subtree.slice(0, SUBTREE_MAX), truncated: subtree.length > SUBTREE_MAX,
        ...ensPart, ensAppUrl: ensAppUrl(name),
      };
    },
  };
}

export type EnsSearch = ReturnType<typeof createEnsSearch>;
