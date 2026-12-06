import { parseGwei, type Hex } from 'viem';
import { expect, test } from 'vitest';
import { bumpFees, confirmOrResend, DroppedTxError, flooredFees, minPriorityWei, RevertedTxError, sepolia, type ConfirmPort } from '../src/evm/sepoliaFees';
import { confirmSend } from '../src/evm/retry';

process.env.SEPOLIA_MIN_PRIORITY_GWEI = '1.5'; // the default floor, whatever a local .env says

const GWEI = 1_000_000_000n;

test('fees never go under the floor: priority at least SEPOLIA_MIN_PRIORITY_GWEI, max fee at least 2x base + priority', () => {
  // publicnode reports 0 gwei: the floor (1.5 gwei) applies
  expect(flooredFees(10n * GWEI, 0n, parseGwei('1.5'))).toEqual({ maxPriorityFeePerGas: parseGwei('1.5'), maxFeePerGas: parseGwei('21.5') });
  // a higher estimate is kept
  expect(flooredFees(10n * GWEI, 3n * GWEI, parseGwei('1.5'))).toEqual({ maxPriorityFeePerGas: 3n * GWEI, maxFeePerGas: 23n * GWEI });
});

test('the floor comes from SEPOLIA_MIN_PRIORITY_GWEI (default 1.5)', () => {
  expect(minPriorityWei({})).toBe(parseGwei('1.5'));
  expect(minPriorityWei({ SEPOLIA_MIN_PRIORITY_GWEI: '3' })).toBe(3n * GWEI);
  expect(minPriorityWei({ SEPOLIA_MIN_PRIORITY_GWEI: 'nope' })).toBe(parseGwei('1.5'));
});

test('a re-send bumps both fees by at least 25% per attempt', () => {
  const f = { maxFeePerGas: 100n, maxPriorityFeePerGas: 8n };
  expect(bumpFees(f, 1)).toEqual({ maxFeePerGas: 125n, maxPriorityFeePerGas: 10n });
  const two = bumpFees(f, 2);
  expect(two.maxFeePerGas).toBeGreaterThanOrEqual(156n);
  expect(two.maxPriorityFeePerGas).toBeGreaterThanOrEqual(12n);
});

test('the Sepolia chain used for sends floors the fees viem estimates', async () => {
  const client = { request: async ({ method }: { method: string }) => (method === 'eth_maxPriorityFeePerGas' ? '0x0' : null) };
  const est = await sepolia.fees!.estimateFeesPerGas!({ block: { baseFeePerGas: 10n * GWEI } as never, client: client as never, multiply: (x: bigint) => x, request: undefined, type: 'eip1559' } as never);
  expect(est).toEqual({ maxPriorityFeePerGas: parseGwei('1.5'), maxFeePerGas: parseGwei('21.5') });
});

/** A fake node: each hash is mined, pending (known) or dropped (unknown); re-sends are recorded. */
function node(states: Record<string, 'mined' | 'reverted' | 'pending' | 'dropped'>, opts: { minedAfterWaits?: Record<string, number>; resendFails?: string } = {}) {
  const resends: number[] = [];
  const waits: Record<string, number> = {};
  const port: ConfirmPort = {
    async receipt(hash) {
      waits[hash] = (waits[hash] ?? 0) + 1;
      if (opts.minedAfterWaits?.[hash] !== undefined && waits[hash]! > opts.minedAfterWaits[hash]!) return true;
      const s = states[hash];
      return s === 'mined' ? true : s === 'reverted' ? false : null;
    },
    known: async (hash) => states[hash] === 'pending',
    async resend(bump) {
      resends.push(bump);
      if (opts.resendFails) throw new Error(opts.resendFails);
      return `0xresend${bump}` as Hex;
    },
  };
  return { port, resends, waits };
}
const fast = { waitMs: 1, maxWaits: 3, maxResends: 3 };

test('a mined transaction is confirmed with no re-send', async () => {
  const n = node({ '0xa': 'mined' });
  expect(await confirmOrResend(n.port, '0xa', fast)).toBe('0xa');
  expect(n.resends).toEqual([]);
});

test('a receipt timeout while the node still has the transaction keeps waiting (bounded), no re-send', async () => {
  const n = node({ '0xa': 'pending' }, { minedAfterWaits: { '0xa': 2 } });
  expect(await confirmOrResend(n.port, '0xa', fast)).toBe('0xa');
  expect(n.resends).toEqual([]);
  const stuck = node({ '0xb': 'pending' });
  await expect(confirmOrResend(stuck.port, '0xb', fast)).rejects.toThrow(/still pending/);
  expect(stuck.resends).toEqual([]);
});

test('a dropped transaction (unknown to the node) is re-sent with the same nonce and bumped fees', async () => {
  const n = node({ '0xa': 'dropped', '0xresend1': 'mined' });
  expect(await confirmOrResend(n.port, '0xa', fast)).toBe('0xresend1');
  expect(n.resends).toEqual([1]);
});

test('dropped again and again: re-sent a few times, then a clear error', async () => {
  const n = node({ '0xa': 'dropped', '0xresend1': 'dropped', '0xresend2': 'dropped', '0xresend3': 'dropped' });
  const err = await confirmOrResend(n.port, '0xa', fast).catch((e) => e);
  expect(err).toBeInstanceOf(DroppedTxError);
  expect(String(err.message)).toMatch(/dropped .*4 times/);
  expect(n.resends).toEqual([1, 2, 3]);
});

test('a re-send refused because the nonce is used means the first one landed after all', async () => {
  const states: Record<string, 'mined' | 'dropped'> = { '0xa': 'dropped' };
  const n = node(states, { resendFails: 'nonce too low' });
  const resend = n.port.resend;
  n.port.resend = async (b) => { states['0xa'] = 'mined'; return resend(b); };
  expect(await confirmOrResend(n.port, '0xa', fast)).toBe('0xa');
});

test('a revert is reported as such, never re-sent', async () => {
  const n = node({ '0xa': 'reverted' });
  await expect(confirmOrResend(n.port, '0xa', fast)).rejects.toBeInstanceOf(RevertedTxError);
  expect(n.resends).toEqual([]);
});

test('withTxRetry (the platform wallet): a dropped send is sent again with bumped fee overrides', async () => {
  const sent: unknown[] = [];
  const states: Record<string, 'mined' | 'dropped'> = { '0xfirst': 'dropped', '0xagain': 'mined' };
  const port = {
    receipt: async (h: Hex) => (states[h] === 'mined' ? true : null),
    known: async () => false,
    fees: async () => ({ maxFeePerGas: 100n, maxPriorityFeePerGas: 10n }),
  };
  const out = await confirmSend('0x00000000000000000000000000000000000000cc', '0xfirst', async (o) => { sent.push(o); return '0xagain' as Hex; }, port, fast);
  expect(out).toBe('0xagain');
  expect(sent).toEqual([{ maxFeePerGas: 125n, maxPriorityFeePerGas: 13n }]);
});
