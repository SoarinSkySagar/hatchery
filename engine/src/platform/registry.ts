import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dbDocOf } from '../db/install';

/**
 * The platform registry (v3): every user's username, owner wallet and signup status, in `<dir>/platform.json`.
 * One platform process writes it (spec decision 7), so a read-modify-write here never races another writer.
 */

export type OwnerKind = 'evm' | 'hedera';
export interface Owner {
  kind: OwnerKind;
  address: string;
  /** Hedera account id (kind `hedera`), from the mirror node at sign-in. */
  accountId?: string;
}
export type UserStatus = 'claiming' | 'spawning' | 'ready' | 'failed';
/** Who sees a tree on Hatchery. Private hides it from search and every read except its owner's (ENS stays public). */
export type Visibility = 'public' | 'private';
export interface User {
  username: string;
  rootName: string;
  owner: Owner;
  status: UserStatus;
  error?: string;
  rootAccountId?: string;
  desks: string[];
  createdAt: number;
  /** Written by older builds, which minted the root's tUSD at signup (the user deposits it now). Unused. */
  funded?: boolean;
  /** Default (and records without the field): public. */
  visibility?: Visibility;
  /** The user's own Sepolia root wallet (eth-desk money), made at the first ETH desk start; its key is in the user's key store. */
  sepoliaRoot?: string;
  /** Desk start jobs that are running or failed (a started desk has no entry: its status is its node's in the tree). */
  deskJobs?: Record<string, { status: 'starting' | 'failed'; error?: string }>;
}
export interface Registry {
  users: Record<string, User>;
  byOwner: Record<string, string>;
  /** When new signups started spending (unix seconds), kept for the rolling daily cap (survives restarts). */
  signups?: number[];
}

export const RESERVED = ['hatchery', 'www', 'api', 'app', 'admin', 'root', 'platform', 'elder', 'warden', 'notary', 'embassy', 'gate', 'scout', 'purse'];
const USERNAME = /^[a-z][a-z0-9-]{1,18}[a-z0-9]$/;

export const validUsername = (name: string): boolean => typeof name === 'string' && USERNAME.test(name) && !RESERVED.includes(name);
export const ownerKey = (o: Pick<Owner, 'kind' | 'address'>): string => `${o.kind}:${o.address.toLowerCase()}`;
export const userDir = (dir: string, username: string): string => `${dir}/users/${username}`;
const registryPath = (dir: string) => `${dir}/platform.json`;

export function loadRegistry(dir: string): Registry {
  const p = registryPath(dir);
  const db = dbDocOf(p); // database mode: the registry is a document of scope platform
  if (db) {
    const text = db.state.getDoc(db.scope, db.key);
    return text ? (JSON.parse(text) as Registry) : { users: {}, byOwner: {} };
  }
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Registry) : { users: {}, byOwner: {} };
}

export function saveRegistry(dir: string, reg: Registry): void {
  const p = registryPath(dir);
  const db = dbDocOf(p);
  if (db) return db.state.setDoc(db.scope, db.key, JSON.stringify(reg));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${p}.tmp`, JSON.stringify(reg, null, 2));
  renameSync(`${p}.tmp`, p); // a crash mid-write never leaves a half file
}

export function getUser(dir: string, username: string): User | null {
  return loadRegistry(dir).users[username] ?? null;
}

export function findByOwner(dir: string, owner: Pick<Owner, 'kind' | 'address'>): User | null {
  const reg = loadRegistry(dir);
  const name = reg.byOwner[ownerKey(owner)];
  return name ? reg.users[name] ?? null : null;
}

export function updateUser(dir: string, username: string, patch: Partial<Omit<User, 'username' | 'owner'>>): User {
  const reg = loadRegistry(dir);
  const u = reg.users[username];
  if (!u) throw new Error(`unknown user ${username}`);
  const next: User = { ...u, ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as unknown as Record<string, unknown>)[k];
  reg.users[username] = next;
  saveRegistry(dir, reg);
  return next;
}

export type ReserveResult = { ok: true; user: User; retry: boolean } | { ok: false; code: 400 | 409; error: string };

/**
 * Claim `username` for `owner` (status `claiming`). One username per wallet; a name is never shared. The owner of a
 * `failed` signup may claim the same name again: it resumes from the progress kept in the record.
 */
export function reserve(dir: string, owner: Owner, username: string, platformName: string, now = Math.floor(Date.now() / 1000)): ReserveResult {
  if (!validUsername(username)) return { ok: false, code: 400, error: 'a username is 3 to 20 lowercase letters, digits or inner hyphens, starts with a letter and is not reserved' };
  const reg = loadRegistry(dir);
  const key = ownerKey(owner);
  const mine = reg.byOwner[key];
  if (mine && mine !== username) return { ok: false, code: 409, error: `this wallet already has a username (${mine})` };
  const existing = reg.users[username];
  if (existing && ownerKey(existing.owner) !== key) return { ok: false, code: 409, error: 'username taken' };
  if (existing) {
    if (existing.status !== 'failed') return { ok: false, code: 409, error: existing.status === 'ready' ? `this wallet already has a username (${username})` : 'signup already in progress' };
    const { error: _drop, ...rest } = existing;
    const user: User = { ...rest, status: 'claiming', owner: { ...existing.owner, ...owner } };
    reg.users[username] = user;
    saveRegistry(dir, reg);
    return { ok: true, user, retry: true };
  }
  const user: User = { username, rootName: `${username}.${platformName}`, owner, status: 'claiming', desks: [], createdAt: now };
  reg.users[username] = user;
  reg.byOwner[key] = username;
  saveRegistry(dir, reg);
  return { ok: true, user, retry: false };
}

/** New signups started at or after `sinceSec`. */
export function signupsSince(reg: Registry, sinceSec: number): number {
  return (reg.signups ?? []).filter((t) => t >= sinceSec).length;
}

/** Count a new signup at `nowSec` (entries older than `keepSec` are dropped). */
export function recordSignup(dir: string, nowSec: number, keepSec: number): void {
  const reg = loadRegistry(dir);
  reg.signups = [...(reg.signups ?? []).filter((t) => t > nowSec - keepSec), nowSec];
  saveRegistry(dir, reg);
}

/** Drop a fresh reservation (the name turned out to be taken on ENS). */
export function unreserve(dir: string, username: string): void {
  const reg = loadRegistry(dir);
  const u = reg.users[username];
  if (!u) return;
  delete reg.users[username];
  if (reg.byOwner[ownerKey(u.owner)] === username) delete reg.byOwner[ownerKey(u.owner)];
  saveRegistry(dir, reg);
}

export const visibilityOf = (u: Pick<User, 'visibility'>): Visibility => (u.visibility === 'private' ? 'private' : 'public');

/** True when `who` (a signed-in wallet, or null) owns the user's tree. */
export const isOwner = (u: Pick<User, 'owner'>, who: Pick<Owner, 'kind' | 'address'> | null | undefined): boolean => !!who && ownerKey(u.owner) === ownerKey(who);

/** A public tree, or a private one asked for by its owner. */
export const visibleTo = (u: User, who: Pick<Owner, 'kind' | 'address'> | null | undefined): boolean => visibilityOf(u) === 'public' || isOwner(u, who);

/** Any URL in a text replaced by `[url]` (an RPC URL can carry an API key). */
export const stripUrls = (text: string): string => text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, '[url]');

/** A user's signup error as it may be shown (records written by older builds may hold raw chain errors). */
export const shownError = (u: Pick<User, 'error'>): string | undefined => (u.error ? stripUrls(u.error).slice(0, 300) : undefined);

/** What anyone may see about a user. */
export function publicUser(u: User) {
  const error = shownError(u);
  return { username: u.username, rootName: u.rootName, status: u.status, owner: u.owner, createdAt: u.createdAt, ...(error ? { error } : {}) };
}
