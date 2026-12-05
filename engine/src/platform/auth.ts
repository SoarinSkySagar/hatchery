import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getAddress, isAddress, verifyMessage, type Hex } from 'viem';
import type { OwnerKind } from './registry';

/**
 * Sign-in (v3): the wallet signs a one-time EIP-4361 (Sign-In with Ethereum) message bound to the site's origin
 * (`personal_sign`), the server checks it and hands back an HMAC session token. Hedera sign-in is MetaMask on Hedera
 * testnet: same signature check, chain id 296, plus the account id from the mirror node.
 */

export const MIRROR_ACCOUNTS = 'https://testnet.mirrornode.hedera.com/api/v1/accounts';
const NONCE_TTL_MS = 10 * 60_000;
const TOKEN_TTL_SEC = 7 * 86400;
/** Pending sign-ins kept at most (the oldest is dropped past this). */
export const MAX_PENDING = 10_000;
export const CHAIN_ID: Record<OwnerKind, number> = { evm: 11155111, hedera: 296 };
/** Origins (the site) allowed to ask for a sign-in message; PLATFORM_ORIGINS overrides. */
export const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://hatchery-iota.vercel.app'];
const STATEMENT = 'Sign in to Hatchery';

export interface SigninFields {
  /** The site's host (with port when it has one), from the request's Origin. */
  domain: string;
  /** The site's origin. */
  uri: string;
  /** EIP-55 checksum address. */
  address: string;
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

/** The EIP-4361 message the wallet signs (spec "Sign-in message"). */
export function signinMessage(f: SigninFields): string {
  return (
    `${f.domain} wants you to sign in with your Ethereum account:\n${f.address}\n\n${STATEMENT}\n\n` +
    `URI: ${f.uri}\nVersion: 1\nChain ID: ${f.chainId}\nNonce: ${f.nonce}\nIssued At: ${f.issuedAt}\nExpiration Time: ${f.expirationTime}`
  );
}

const SIWE = /^(\S+) wants you to sign in with your Ethereum account:\n(0x[0-9a-fA-F]{40})\n\nSign in to Hatchery\n\nURI: (\S+)\nVersion: 1\nChain ID: (\d+)\nNonce: ([0-9a-zA-Z]+)\nIssued At: (\S+)\nExpiration Time: (\S+)$/;

/** The fields of a Hatchery sign-in message, or null when it is not one. */
export function parseSigninMessage(message: string): SigninFields | null {
  const m = typeof message === 'string' ? SIWE.exec(message) : null;
  if (!m) return null;
  return { domain: m[1]!, address: m[2]!, uri: m[3]!, chainId: Number(m[4]), nonce: m[5]!, issuedAt: m[6]!, expirationTime: m[7]! };
}

/** Comma-separated origins (PLATFORM_ORIGINS), trailing slashes dropped; empty or unset gives the defaults. */
export function originsFromEnv(value: string | undefined): string[] {
  const list = (value ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return list.length ? list : DEFAULT_ORIGINS;
}

export interface TokenPayload {
  a: string;
  k: OwnerKind;
  h?: string;
  exp: number;
}

const sign = (json: string, secret: string) => createHmac('sha256', secret).update(json).digest('base64url');

/** `base64url(JSON payload) + '.' + base64url(HMAC-SHA256(payload, secret))`. */
export function makeToken(payload: TokenPayload, secret: string): string {
  const json = JSON.stringify(payload);
  return `${Buffer.from(json).toString('base64url')}.${sign(json, secret)}`;
}

/** The payload of a valid, unexpired token, or null. */
export function parseToken(token: string, secret: string, nowSec: number): TokenPayload | null {
  if (typeof token !== 'string') return null;
  const [p, s, extra] = token.split('.');
  if (!p || !s || extra !== undefined) return null;
  const json = Buffer.from(p, 'base64url').toString();
  const want = Buffer.from(sign(json, secret));
  const got = Buffer.from(s);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const t = JSON.parse(json) as TokenPayload;
    if (typeof t.a !== 'string' || (t.k !== 'evm' && t.k !== 'hedera') || typeof t.exp !== 'number') return null;
    return t.exp > nowSec ? t : null;
  } catch {
    return null;
  }
}

export interface AuthOptions {
  /** PLATFORM_SECRET: signs the session tokens. */
  secret: string;
  /** Origins allowed to sign in (PLATFORM_ORIGINS); default DEFAULT_ORIGINS. */
  origins?: string[];
  /** Mirror-node lookups (tests pass a fake). */
  fetch?: typeof fetch;
  /** Milliseconds. */
  now?: () => number;
  /** Pending sign-ins kept at most; default MAX_PENDING. */
  maxPending?: number;
}

export type NonceResult = { nonce: string; message: string } | { code: 400 | 403; error: string };

export type VerifyResult =
  | { ok: true; token: string; address: string; kind: OwnerKind; accountId?: string }
  | { ok: false; code: 400 | 401 | 502; error: string };

const validKind = (k: unknown): k is OwnerKind => k === 'evm' || k === 'hedera';

interface Pending {
  address: string;
  kind: OwnerKind;
  message: string;
  expires: number;
}

export class Auth {
  /** Pending sign-ins by nonce, oldest first (a Map keeps insertion order). */
  private pending = new Map<string, Pending>();
  private fetch: typeof fetch;
  private now: () => number;
  readonly origins: string[];

  constructor(private opts: AuthOptions) {
    if (!opts.secret) throw new Error('PLATFORM_SECRET is required to sign session tokens');
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.origins = opts.origins ?? DEFAULT_ORIGINS;
  }

  allowedOrigin(origin: string | undefined): origin is string {
    return typeof origin === 'string' && this.origins.includes(origin);
  }

  /** A fresh sign-in message for this wallet and network, bound to the calling site's origin (must be allowed). */
  nonce(address: string, kind: OwnerKind, origin: string | undefined): NonceResult {
    if (!this.allowedOrigin(origin)) return { code: 403, error: 'sign-in is only offered to the Hatchery site (this origin is not allowed)' };
    if (typeof address !== 'string' || !isAddress(address, { strict: false })) return { code: 400, error: 'address must be a 0x EVM address' };
    if (!validKind(kind)) return { code: 400, error: 'kind must be evm or hedera' };
    const now = this.now();
    // expired ones go first (oldest first, so stop at the first live one); past the cap, the oldest go
    for (const [k, v] of this.pending) {
      if (v.expires > now) break;
      this.pending.delete(k);
    }
    const max = this.opts.maxPending ?? MAX_PENDING;
    while (this.pending.size >= max) this.pending.delete(this.pending.keys().next().value!);
    const nonce = randomBytes(16).toString('hex');
    const message = signinMessage({
      domain: new URL(origin).host, uri: origin, address: getAddress(address), chainId: CHAIN_ID[kind], nonce,
      issuedAt: new Date(now).toISOString(), expirationTime: new Date(now + NONCE_TTL_MS).toISOString(),
    });
    this.pending.set(nonce, { address: address.toLowerCase(), kind, message, expires: now + NONCE_TTL_MS });
    return { nonce, message };
  }

  /**
   * Check a signed sign-in message. The nonce in it picks the pending sign-in (so one person's attempts never touch
   * another's); the message must be exactly the one issued, and its domain, URI, chain id and expiry are re-checked.
   * `origin` is the request's Origin header: when present it must be the message's URI.
   */
  async verify(body: { message?: unknown; signature?: unknown }, origin?: string): Promise<VerifyResult> {
    const { message, signature } = body ?? {};
    const f = typeof message === 'string' ? parseSigninMessage(message) : null;
    if (!f || typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
      return { ok: false, code: 400, error: 'needs the signed sign-in message and a hex signature' };
    }
    const p = this.pending.get(f.nonce);
    if (!p) return { ok: false, code: 401, error: 'no live sign-in for this message; ask for a new one' };
    // single use: any attempt with the issued message spends it (a message that is not it leaves it alone)
    if (message === p.message) this.pending.delete(f.nonce);
    const now = this.now();
    let uriHost: string | null = null;
    try { uriHost = new URL(f.uri).host; } catch { /* not a URL */ }
    const expiry = Date.parse(f.expirationTime);
    if (
      message !== p.message ||
      !this.allowedOrigin(f.uri) || uriHost !== f.domain ||
      f.chainId !== CHAIN_ID[p.kind] ||
      f.address.toLowerCase() !== p.address ||
      p.expires <= now || !(expiry > now) ||
      (origin !== undefined && origin !== f.uri)
    ) {
      return { ok: false, code: 401, error: 'this sign-in message is not the one issued, has expired or is for another site; ask for a new one' };
    }
    const good = await verifyMessage({ address: p.address as Hex, message: p.message, signature: signature as Hex }).catch(() => false);
    if (!good) return { ok: false, code: 401, error: 'bad signature' };

    const { address: a, kind } = p;
    let accountId: string | undefined;
    if (kind === 'hedera') {
      let r: Response;
      try {
        r = await this.fetch(`${MIRROR_ACCOUNTS}/${a}`);
      } catch {
        return { ok: false, code: 502, error: 'the Hedera mirror node is unreachable; try again' };
      }
      const j = r.ok ? ((await r.json().catch(() => ({}))) as { account?: string }) : {};
      if (!j.account || !/^\d+\.\d+\.\d+$/.test(j.account)) return { ok: false, code: 400, error: 'this address has no Hedera testnet account' };
      accountId = j.account;
    }
    const exp = Math.floor(now / 1000) + TOKEN_TTL_SEC;
    const token = makeToken({ a, k: kind, ...(accountId ? { h: accountId } : {}), exp }, this.opts.secret);
    return { ok: true, token, address: a, kind, ...(accountId ? { accountId } : {}) };
  }

  /** The session behind a token, or null when it is missing, forged or expired. */
  parse(token: string | undefined): TokenPayload | null {
    return token ? parseToken(token, this.opts.secret, Math.floor(this.now() / 1000)) : null;
  }

  /** The session from an `Authorization: Bearer <token>` header. */
  fromHeader(header: string | string[] | undefined): TokenPayload | null {
    const h = Array.isArray(header) ? header[0] : header;
    const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
    return m ? this.parse(m[1]) : null;
  }
}
