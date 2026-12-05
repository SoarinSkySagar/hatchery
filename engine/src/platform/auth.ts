import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isAddress, verifyMessage, type Hex } from 'viem';
import type { OwnerKind } from './registry';

/**
 * Sign-in (v3): the wallet signs a one-time message (`personal_sign`), the server checks it and hands back an HMAC
 * session token. Hedera sign-in is MetaMask on Hedera testnet: same signature check, plus the account id from the
 * mirror node.
 */

export const MIRROR_ACCOUNTS = 'https://testnet.mirrornode.hedera.com/api/v1/accounts';
const NONCE_TTL_MS = 10 * 60_000;
const TOKEN_TTL_SEC = 7 * 86400;
const NETWORK: Record<OwnerKind, string> = { evm: 'Ethereum Sepolia', hedera: 'Hedera Testnet' };

export function signinMessage(address: string, kind: OwnerKind, nonce: string, issuedIso: string): string {
  return `Sign in to Hatchery\nAddress: ${address}\nNetwork: ${NETWORK[kind]}\nNonce: ${nonce}\nIssued: ${issuedIso}`;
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
  /** Mirror-node lookups (tests pass a fake). */
  fetch?: typeof fetch;
  /** Milliseconds. */
  now?: () => number;
}

export type VerifyResult =
  | { ok: true; token: string; address: string; kind: OwnerKind; accountId?: string }
  | { ok: false; code: 400 | 401 | 502; error: string };

const validKind = (k: unknown): k is OwnerKind => k === 'evm' || k === 'hedera';

export class Auth {
  private pending = new Map<string, { nonce: string; message: string; expires: number }>();
  private fetch: typeof fetch;
  private now: () => number;

  constructor(private opts: AuthOptions) {
    if (!opts.secret) throw new Error('PLATFORM_SECRET is required to sign session tokens');
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** A fresh nonce for this wallet and network (replaces an earlier unused one). */
  nonce(address: string, kind: OwnerKind): { nonce: string; message: string } | { error: string } {
    if (typeof address !== 'string' || !isAddress(address, { strict: false })) return { error: 'address must be a 0x EVM address' };
    if (!validKind(kind)) return { error: 'kind must be evm or hedera' };
    const now = this.now();
    for (const [k, v] of this.pending) if (v.expires <= now) this.pending.delete(k);
    const nonce = randomBytes(16).toString('hex');
    const message = signinMessage(address, kind, nonce, new Date(now).toISOString());
    this.pending.set(`${kind}:${address.toLowerCase()}`, { nonce, message, expires: now + NONCE_TTL_MS });
    return { nonce, message };
  }

  async verify(body: { address?: unknown; kind?: unknown; signature?: unknown }): Promise<VerifyResult> {
    const { address, kind, signature } = body ?? {};
    if (typeof address !== 'string' || !isAddress(address, { strict: false }) || !validKind(kind) || typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
      return { ok: false, code: 400, error: 'needs address, kind (evm or hedera) and a hex signature' };
    }
    const key = `${kind}:${address.toLowerCase()}`;
    const p = this.pending.get(key);
    this.pending.delete(key); // single use: any attempt spends the nonce
    if (!p || p.expires <= this.now()) return { ok: false, code: 401, error: 'no live sign-in nonce for this address; ask for a new one' };
    const good = await verifyMessage({ address: address as Hex, message: p.message, signature: signature as Hex }).catch(() => false);
    if (!good) return { ok: false, code: 401, error: 'bad signature' };

    const a = address.toLowerCase();
    let accountId: string | undefined;
    if (kind === 'hedera') {
      let r: Response;
      try {
        r = await this.fetch(`${MIRROR_ACCOUNTS}/${a}`);
      } catch (e) {
        return { ok: false, code: 502, error: `mirror node unreachable: ${String(e).slice(0, 80)}` };
      }
      const j = r.ok ? ((await r.json().catch(() => ({}))) as { account?: string }) : {};
      if (!j.account || !/^\d+\.\d+\.\d+$/.test(j.account)) return { ok: false, code: 400, error: 'this address has no Hedera testnet account' };
      accountId = j.account;
    }
    const exp = Math.floor(this.now() / 1000) + TOKEN_TTL_SEC;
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
