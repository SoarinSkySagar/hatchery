import { createChildAccount } from '../src/hedera/accounts';
import { createOperator, sleep } from '../src/hedera/client';
import { readEnv } from '../src/env';
import { hederaIO, longZeroAddress, makeVenue, type TraderRef } from '../src/evm/venues';

// A fresh Hedera trader (KeyList [trader, root]) trades spot and perps on Hedera EVM through the venue port.
const env = readEnv();
const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
const venue = makeVenue('hedera', hederaIO(env));
const acct = await createChildAccount(op.client, op.key, 10);
const t: TraderRef = { key: acct.key.toStringRaw(), address: longZeroAddress(acct.accountId), account: acct.accountId };
console.log('trader', acct.accountId, t.address);
console.log('price', JSON.stringify(await venue.price('HBAR')), JSON.stringify(await venue.price('ETH')));
await venue.registerAgent(t.address, { maxPerSwapUsd: 20, maxPerDayUsd: 50, maxLeverage: 3 });
await venue.allow(t.address, 10);
console.log('ok registered and allowed 10 tUSD; remaining', await venue.remaining(t.address));
await venue.draw(t, 10);
console.log('ok drew 10');
await venue.spot(t, 'buy', 1);
console.log('ok spot buy $1 of HBAR');
await venue.perpOpen(t, 'ETH', true, 3, 2);
console.log('ok perp long ETH margin $3 at 2x');
await sleep(4000);
console.log('value', JSON.stringify(await venue.value(t.address)));
await venue.perpClose(t, 'ETH');
await venue.spot(t, 'sell', 0.5);
console.log('ok closed perp, sold $0.50 of HBAR');
await sleep(4000);
console.log('value', JSON.stringify(await venue.value(t.address)));
await venue.deactivate(t.address);
try { await venue.spot(t, 'buy', 1); console.log('FAIL: deactivated trader could trade'); } catch { console.log('ok deactivated trader is refused'); }
op.client.close();
