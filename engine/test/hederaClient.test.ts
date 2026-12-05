import { PrivateKey } from '@hashgraph/sdk';
import { expect, test } from 'vitest';
import { clientFor } from '../src/hedera/client';

test('clients allow big transactions: updating a long key list must not hit the default fee cap', () => {
  const c = clientFor('0.0.1', PrivateKey.generateECDSA());
  expect(c.defaultMaxTransactionFee!.toBigNumber().toNumber()).toBeGreaterThanOrEqual(10);
  c.close();
});
