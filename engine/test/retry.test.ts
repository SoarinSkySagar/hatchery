import { expect, test } from 'vitest';
import { withTxRetry } from '../src/evm/retry';

const addr = '0x77Be51127025b4247d48CEd62Dedde357315F79c' as const;

test('a gapped-nonce error from a delegated account is retried', async () => {
  let n = 0;
  const out = await withTxRetry(addr, async () => {
    if (n++ < 1) throw Object.assign(new Error('Missing or invalid parameters.'), { details: 'gapped-nonce tx from delegated accounts' });
    return 'ok';
  }, 3);
  expect(out).toBe('ok');
  expect(n).toBe(2);
}, 15000);

test('an unrelated error is thrown at once', async () => {
  let n = 0;
  await expect(withTxRetry(addr, async () => { n++; throw new Error('execution reverted'); }, 3)).rejects.toThrow('reverted');
  expect(n).toBe(1);
});

test('sends from one address never overlap: the second waits for the first', async () => {
  const a = '0x00000000000000000000000000000000000000aa' as const;
  const log: string[] = [];
  const slow = (tag: string, ms: number) => async () => { log.push(`start ${tag}`); await new Promise((r) => setTimeout(r, ms)); log.push(`end ${tag}`); return tag; };
  const [x, y] = await Promise.all([withTxRetry(a, slow('one', 50), 1, false), withTxRetry(a, slow('two', 10), 1, false)]);
  expect([x, y]).toEqual(['one', 'two']);
  expect(log).toEqual(['start one', 'end one', 'start two', 'end two']);
});

test('a failed send does not block the next one from the same address', async () => {
  const a = '0x00000000000000000000000000000000000000bb' as const;
  const first = withTxRetry(a, async () => { throw new Error('execution reverted'); }, 1, false);
  const second = withTxRetry(a, async () => 'ok', 1, false);
  await expect(first).rejects.toThrow('reverted');
  await expect(second).resolves.toBe('ok');
});
