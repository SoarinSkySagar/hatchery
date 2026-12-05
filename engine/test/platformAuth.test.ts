import { createHmac } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeEach, expect, test } from 'vitest';
import { Auth, makeToken, parseToken, signinMessage } from '../src/platform/auth';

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

test('the sign-in message is exactly the one in the design', () => {
  expect(signinMessage('0xabc', 'evm', 'n1', '2026-12-06T12:00:00.000Z')).toBe('Sign in to Hatchery\nAddress: 0xabc\nNetwork: Ethereum Sepolia\nNonce: n1\nIssued: 2026-12-06T12:00:00.000Z');
  expect(signinMessage('0xabc', 'hedera', 'n1', '2026-12-06T12:00:00.000Z')).toContain('\nNetwork: Hedera Testnet\n');
});

test('a nonce comes with the message to sign; a bad address or kind is refused', () => {
  const r = auth.nonce(wallet.address, 'evm');
  expect('nonce' in r && r.message).toBe(signinMessage(wallet.address, 'evm', (r as { nonce: string }).nonce, new Date(clock).toISOString()));
  expect(auth.nonce('0x123', 'evm')).toMatchObject({ error: expect.any(String) });
  expect(auth.nonce(wallet.address, 'solana' as never)).toMatchObject({ error: expect.any(String) });
});

const signIn = async (kind: 'evm' | 'hedera', w = wallet) => {
  const { message } = auth.nonce(w.address, kind) as { message: string };
  return auth.verify({ address: w.address, kind, signature: await w.signMessage({ message }) });
};

test('a good EVM signature returns a token for the address', async () => {
  const r = await signIn('evm');
  expect(r).toMatchObject({ ok: true, address: addr, kind: 'evm' });
  if (!r.ok) throw new Error('no');
  expect(r.accountId).toBeUndefined();
  expect(auth.parse(r.token)).toMatchObject({ a: addr, k: 'evm', exp: Math.floor(clock / 1000) + 7 * 86400 });
  expect(fetched).toEqual([]); // no mirror lookup for EVM
});

test('a tampered signature or a signature of another message is 401', async () => {
  const { message } = auth.nonce(wallet.address, 'evm') as { message: string };
  const sig = await wallet.signMessage({ message });
  const tampered = (sig.slice(0, 10) + (sig[10] === 'a' ? 'b' : 'a') + sig.slice(11)) as `0x${string}`;
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature: tampered })).toMatchObject({ ok: false, code: 401 });

  const { message: m2 } = auth.nonce(wallet.address, 'evm') as { message: string };
  const wrong = await wallet.signMessage({ message: m2.replace('Hatchery', 'Hatchery!') });
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature: wrong })).toMatchObject({ ok: false, code: 401 });

  // another wallet signing this address's message
  const other = privateKeyToAccount(generatePrivateKey());
  const { message: m3 } = auth.nonce(wallet.address, 'evm') as { message: string };
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature: await other.signMessage({ message: m3 }) })).toMatchObject({ ok: false, code: 401 });
});

test('a nonce is single use', async () => {
  const { message } = auth.nonce(wallet.address, 'evm') as { message: string };
  const signature = await wallet.signMessage({ message });
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature })).toMatchObject({ ok: true });
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature })).toMatchObject({ ok: false, code: 401 });
});

test('a nonce expires after 10 minutes', async () => {
  const { message } = auth.nonce(wallet.address, 'evm') as { message: string };
  const signature = await wallet.signMessage({ message });
  clock += 10 * 60_000 + 1;
  expect(await auth.verify({ address: wallet.address, kind: 'evm', signature })).toMatchObject({ ok: false, code: 401 });
});

test('a nonce for one network does not sign in on the other', async () => {
  const { message } = auth.nonce(wallet.address, 'evm') as { message: string };
  const signature = await wallet.signMessage({ message });
  expect(await auth.verify({ address: wallet.address, kind: 'hedera', signature })).toMatchObject({ ok: false, code: 401 });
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
