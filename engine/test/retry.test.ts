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
