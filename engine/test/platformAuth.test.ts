import { createHmac } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeEach, expect, test } from 'vitest';
import { Auth, CHAIN_ID, DEFAULT_ORIGINS, makeToken, originsFromEnv, parseToken, signinMessage } from '../src/platform/auth';

const SECRET = 'test-secret';
let clock: number;
let fetched: string[];
const mirror = (accounts: Record<string, string>) => (async (url: string) => {
  fetched.push(url);
  const addr = url.split('/').pop()!.toLowerCase();
  const id = accounts[addr];
  return new Response(id ? JSON.stringify({ account: id, evm_address: addr }) : JSON.stringify({ _status: { messages: [{ message: 'Not found' }] } }), { status: id ? 200 : 404 });
}) as unknown as typeof fetch;

const wallet = privateKeyToAccount(generatePrivateKey());
const addr = wallet.address.toLowerCase();
let auth: Auth;
beforeEach(() => {
  clock = Date.UTC(2026, 11, 6, 12, 0, 0);
  fetched = [];
  auth = new Auth({ secret: SECRET, now: () => clock, fetch: mirror({ [addr]: '0.0.6006' }) });
});

const ORIGIN = 'https://hatchery-iota.vercel.app';
const iso = (ms: number) => new Date(ms).toISOString();

test('the sign-in message is EIP-4361 (Sign-In with Ethereum), exactly as in the design', () => {
  expect(signinMessage({ domain: 'hatchery-iota.vercel.app', uri: ORIGIN, address: '0xAbC', chainId: 11155111, nonce: 'n1234567', issuedAt: '2026-12-06T12:00:00.000Z', expirationTime: '2026-12-06T12:10:00.000Z' })).toBe(
    'hatchery-iota.vercel.app wants you to sign in with your Ethereum account:\n0xAbC\n\nSign in to Hatchery\n\nURI: https://hatchery-iota.vercel.app\nVersion: 1\nChain ID: 11155111\nNonce: n1234567\nIssued At: 2026-12-06T12:00:00.000Z\nExpiration Time: 2026-12-06T12:10:00.000Z',
  );
  expect(CHAIN_ID).toEqual({ evm: 11155111, hedera: 296 });
  expect(DEFAULT_ORIGINS).toEqual(['http://localhost:5173', 'http://127.0.0.1:5173', 'https://hatchery-iota.vercel.app']);
});

test('a nonce comes with the message to sign, bound to the calling origin, the checksum address and the chain', () => {
  const r = auth.nonce(addr, 'evm', ORIGIN);
  if (!('nonce' in r)) throw new Error('no nonce');
  expect(r.nonce).toMatch(/^[0-9a-zA-Z]{16,}$/);
  expect(r.message).toBe(signinMessage({ domain: 'hatchery-iota.vercel.app', uri: ORIGIN, address: wallet.address, chainId: 11155111, nonce: r.nonce, issuedAt: iso(clock), expirationTime: iso(clock + 10 * 60_000) }));
  const h = auth.nonce(addr, 'hedera', 'http://localhost:5173') as { message: string };
  expect(h.message).toMatch(/^localhost:5173 wants you to sign in/);
  expect(h.message).toContain('\nURI: http://localhost:5173\n');
  expect(h.message).toContain('\nChain ID: 296\n');
});

test('a nonce for an origin outside the allowlist (or none) is 403; a bad address or kind is 400', () => {
  expect(auth.nonce(addr, 'evm', 'https://evil.example')).toMatchObject({ code: 403, error: expect.any(String) });
  expect(auth.nonce(addr, 'evm', undefined)).toMatchObject({ code: 403 });
  expect(auth.nonce('0x123', 'evm', ORIGIN)).toMatchObject({ code: 400 });
  expect(auth.nonce(addr, 'solana' as never, ORIGIN)).toMatchObject({ code: 400 });
  const custom = new Auth({ secret: SECRET, origins: ['https://mine.example'], now: () => clock });
  expect(custom.nonce(addr, 'evm', 'https://mine.example')).toMatchObject({ nonce: expect.any(String) });
  expect(custom.nonce(addr, 'evm', ORIGIN)).toMatchObject({ code: 403 });
});

const ask = (kind: 'evm' | 'hedera' = 'evm', w = wallet, a = auth) => a.nonce(w.address, kind, ORIGIN) as { nonce: string; message: string };
const signIn = async (kind: 'evm' | 'hedera', w = wallet) => {
  const { message } = ask(kind, w);
  return auth.verify({ message, signature: await w.signMessage({ message }) }, ORIGIN);
};

test('a good EVM signature returns a token for the address', async () => {
  const r = await signIn('evm');
  expect(r).toMatchObject({ ok: true, address: addr, kind: 'evm' });
  if (!r.ok) throw new Error('no');
  expect(r.accountId).toBeUndefined();
  expect(auth.parse(r.token)).toMatchObject({ a: addr, k: 'evm', exp: Math.floor(clock / 1000) + 7 * 86400 });
  expect(fetched).toEqual([]); // no mirror lookup for EVM
});

test("a tampered signature, an edited message or another wallet's signature is 401", async () => {
  const { message } = ask();
  const sig = await wallet.signMessage({ message });
  const tampered = (sig.slice(0, 10) + (sig[10] === 'a' ? 'b' : 'a') + sig.slice(11)) as `0x${string}`;
  expect(await auth.verify({ message, signature: tampered }, ORIGIN)).toMatchObject({ ok: false, code: 401 });

  // the same nonce on another domain (a phishing page relaying it), signed by the wallet
  const { message: m2 } = ask();
  const evil = m2.replace('hatchery-iota.vercel.app wants', 'evil.example wants').replace(`URI: ${ORIGIN}`, 'URI: https://evil.example');
  expect(await auth.verify({ message: evil, signature: await wallet.signMessage({ message: evil }) }, ORIGIN)).toMatchObject({ ok: false, code: 401 });

  // another wallet signing this address's message
  const other = privateKeyToAccount(generatePrivateKey());
  const { message: m3 } = ask();
  expect(await auth.verify({ message: m3, signature: await other.signMessage({ message: m3 }) }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
});

test('verify from another origin than the one the message names is 401; garbage is 400', async () => {
  const { message } = ask();
  const signature = await wallet.signMessage({ message });
  expect(await auth.verify({ message, signature }, 'http://localhost:5173')).toMatchObject({ ok: false, code: 401 });
  expect(await auth.verify({ message: 'hello', signature })).toMatchObject({ ok: false, code: 400 });
  expect(await auth.verify({ message, signature: 'nope' })).toMatchObject({ ok: false, code: 400 });
  expect(await auth.verify({} as never)).toMatchObject({ ok: false, code: 400 });
});

test('a nonce is single use', async () => {
  const { message } = ask();
  const signature = await wallet.signMessage({ message });
  expect(await auth.verify({ message, signature }, ORIGIN)).toMatchObject({ ok: true });
  expect(await auth.verify({ message, signature }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
});

test('a nonce expires after 10 minutes', async () => {
  const { message } = ask();
  const signature = await wallet.signMessage({ message });
  clock += 10 * 60_000 + 1;
  expect(await auth.verify({ message, signature }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
});

test('several sign-ins may be pending for one address; asking again does not cancel the first', async () => {
  const first = ask();
  const second = ask();
  expect(first.nonce).not.toBe(second.nonce);
  expect(await auth.verify({ message: first.message, signature: await wallet.signMessage({ message: first.message }) }, ORIGIN)).toMatchObject({ ok: true });
  expect(await auth.verify({ message: second.message, signature: await wallet.signMessage({ message: second.message }) }, ORIGIN)).toMatchObject({ ok: true });
});

test("a stranger cannot block someone else's sign-in: their nonces and junk verifies touch only their own nonces", async () => {
  const mine = ask();
  const stranger = privateKeyToAccount(generatePrivateKey());
  for (let i = 0; i < 5; i++) {
    const theirs = auth.nonce(wallet.address, 'evm', ORIGIN) as { message: string }; // for MY address
    expect(await auth.verify({ message: theirs.message, signature: await stranger.signMessage({ message: theirs.message }) }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
  }
  // junk aimed at my nonce without my exact message (they do not know it) changes nothing either
  const forged = mine.message.replace(/Issued At: .*/, 'Issued At: 2020-01-01T00:00:00.000Z');
  expect(await auth.verify({ message: forged, signature: await stranger.signMessage({ message: forged }) }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
  expect(await auth.verify({ message: mine.message, signature: await wallet.signMessage({ message: mine.message }) }, ORIGIN)).toMatchObject({ ok: true });
});

test('pending sign-ins are capped: the oldest is dropped', async () => {
  const small = new Auth({ secret: SECRET, now: () => clock, maxPending: 3 });
  const msgs = [0, 1, 2, 3].map(() => ask('evm', wallet, small).message);
  expect(await small.verify({ message: msgs[0]!, signature: await wallet.signMessage({ message: msgs[0]! }) }, ORIGIN)).toMatchObject({ ok: false, code: 401 });
  for (const m of msgs.slice(1)) expect(await small.verify({ message: m, signature: await wallet.signMessage({ message: m }) }, ORIGIN)).toMatchObject({ ok: true });
});

test('hedera sign-in looks the account id up on the mirror node', async () => {
  const r = await signIn('hedera');
  expect(r).toMatchObject({ ok: true, kind: 'hedera', accountId: '0.0.6006' });
  expect(fetched).toEqual([`https://testnet.mirrornode.hedera.com/api/v1/accounts/${addr}`]);
  if (r.ok) expect(auth.parse(r.token)).toMatchObject({ a: addr, k: 'hedera', h: '0.0.6006' });
});

test('hedera sign-in for an address without a Hedera account is 400', async () => {
  const stranger = privateKeyToAccount(generatePrivateKey());
  expect(await signIn('hedera', stranger)).toMatchObject({ ok: false, code: 400 });
});

test('tokens: HMAC-SHA256 over the payload, 7 days, tampering and expiry rejected', () => {
  const now = 1_800_000_000;
  const t = makeToken({ a: addr, k: 'evm', exp: now + 100 }, SECRET);
  const [p, s] = t.split('.');
  expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toEqual({ a: addr, k: 'evm', exp: now + 100 });
  expect(s).toBe(createHmac('sha256', SECRET).update(Buffer.from(p!, 'base64url').toString()).digest('base64url'));
  expect(parseToken(t, SECRET, now)).toEqual({ a: addr, k: 'evm', exp: now + 100 });
  expect(parseToken(t, SECRET, now + 101)).toBeNull(); // expired
  expect(parseToken(t, 'other-secret', now)).toBeNull();
  const forged = `${Buffer.from(JSON.stringify({ a: '0xevil', k: 'evm', exp: now + 100 })).toString('base64url')}.${s}`;
  expect(parseToken(forged, SECRET, now)).toBeNull();
  expect(parseToken('garbage', SECRET, now)).toBeNull();
  expect(parseToken('', SECRET, now)).toBeNull();
});

test('an expired session token is refused by the auth service', async () => {
  const r = await signIn('evm');
  if (!r.ok) throw new Error('no');
  clock += 7 * 86400_000 + 1000;
  expect(auth.parse(r.token)).toBeNull();
});

test('auth needs a secret', () => {
  expect(() => new Auth({ secret: '' })).toThrow(/PLATFORM_SECRET/);
});

test('PLATFORM_ORIGINS: comma-separated, trailing slashes dropped; unset or empty gives the defaults', () => {
  expect(originsFromEnv('https://a.example/, http://localhost:3000')).toEqual(['https://a.example', 'http://localhost:3000']);
  expect(originsFromEnv(undefined)).toEqual(DEFAULT_ORIGINS);
  expect(originsFromEnv(' , ')).toEqual(DEFAULT_ORIGINS);
});
