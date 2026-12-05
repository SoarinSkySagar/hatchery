import { expect, test } from 'vitest';
import { mirrorHbar, sepoliaEthReader } from '../src/platform/balances';

test('HBAR from the mirror node: tinybars of the account, in HBAR', async () => {
  const urls: string[] = [];
  const fetchFake = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ account: '0.0.7007', balance: { balance: 512_345_678, timestamp: '1' } }));
  }) as unknown as typeof fetch;
  expect(await mirrorHbar('0.0.7007', fetchFake)).toBeCloseTo(5.12345678, 8);
  expect(urls).toEqual(['https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.7007']);
});

test('a mirror-node error or a malformed answer throws (the signup then answers 502); a bad account id is never fetched', async () => {
  const notFound = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  await expect(mirrorHbar('0.0.1', notFound)).rejects.toThrow();
  const junk = (async () => new Response(JSON.stringify({ balance: {} }))) as unknown as typeof fetch;
  await expect(mirrorHbar('0.0.1', junk)).rejects.toThrow();
  let called = false;
  const spy = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
  await expect(mirrorHbar('../../x', spy)).rejects.toThrow();
  expect(called).toBe(false);
});

test('Sepolia ETH from a public client, in ETH', async () => {
  const seen: string[] = [];
  const read = sepoliaEthReader({ getBalance: async ({ address }) => { seen.push(address); return 5_000_000_000_000_000n; } });
  expect(await read('0x00000000000000000000000000000000000a11ce')).toBe(0.005);
  expect(seen).toEqual(['0x00000000000000000000000000000000000a11ce']);
});
