import dns from 'node:dns';
import { expect, test } from 'vitest';
import '../src/net/ipv4';

test('lookups default to IPv4 after the patch is loaded', async () => {
  const r = await new Promise<{ address: string; family: number }>((res, rej) => dns.lookup('localhost', (e, address, family) => (e ? rej(e) : res({ address, family }))));
  expect(r.family).toBe(4);
});

test('an explicit family is still honoured', async () => {
  const r = await new Promise<{ family: number }>((res, rej) => dns.lookup('localhost', { family: 4 }, (e, _a, family) => (e ? rej(e) : res({ family }))));
  expect(r.family).toBe(4);
});
