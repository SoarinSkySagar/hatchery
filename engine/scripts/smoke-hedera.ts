import { KeyList } from '@hashgraph/sdk';
import { createChildAccount, hbarBalance, sweepHbar } from '../src/hedera/accounts';
import { drawHbar, remainingAllowance, setHbarAllowance } from '../src/hedera/allowances';
import { createOperator, sleep } from '../src/hedera/client';
import { readMessages } from '../src/hedera/mirror';
import { createTopic, postMessage, updateSubmitKey } from '../src/hedera/topics';
import { readEnv } from '../src/env';

const env = readEnv();
const op = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!);
const ok = (s: string) => console.log('ok', s);
const mustThrow = async (label: string, f: () => Promise<unknown>, re: RegExp) => {
  try { await f(); } catch (e) { if (re.test(String(e))) return ok(label); throw new Error(`${label}: wrong error ${e}`); }
  throw new Error(`${label}: expected a failure`);
};
async function until<T>(f: () => Promise<T>, done: (v: T) => boolean, tries = 12): Promise<T> {
  let v = await f();
  for (let i = 0; i < tries && !done(v); i++) { await sleep(2500); v = await f(); }
  return v;
}

const A = await createChildAccount(op.client, op.key, 1);
ok(`1 child A created ${A.accountId}`);

await setHbarAllowance(op.client, op.accountId, op.key, A.accountId, 5);
ok(`2 allowance 5 -> remaining ${await until(() => remainingAllowance(op.accountId, A.accountId), (v) => v === 5)}`);

await drawHbar(op.accountId, A.accountId, A.key, 2);
const rem = await until(() => remainingAllowance(op.accountId, A.accountId), (v) => v === 3);
if (rem !== 3) throw new Error(`expected 3 remaining, got ${rem}`);
ok('3 A drew 2, remaining 3');

await mustThrow('4 draw above allowance rejected', () => drawHbar(op.accountId, A.accountId, A.key, 4), /ALLOWANCE|EXCEED/i);

const topic = await createTopic(op.client, A.key.publicKey, 'smoke commands', op.key);
await postMessage(op.client, topic, A.key, { hello: 'from A' });
await mustThrow('5 operator alone cannot post', () => postMessage(op.client, topic, null, { hello: 'op' }), /INVALID_SIGNATURE/);
ok('5 A posted');

const msgs = await until(() => readMessages(topic), (m) => m.length > 0);
if (JSON.stringify(msgs[0]?.json) !== '{"hello":"from A"}') throw new Error('6 wrong messages ' + JSON.stringify(msgs));
ok('6 readMessages returned A message');

await sweepHbar(op.client, A.accountId, op.key, op.accountId);
const left = await hbarBalance(A.accountId);
if (left > 0.001) throw new Error(`7 sweep left ${left}`);
ok(`7 sweep left ${left} HBAR`);

const B = await createChildAccount(op.client, op.key, 0);
await updateSubmitKey(op.client, topic, op.key, B.key.publicKey);
await postMessage(op.client, topic, B.key, { hello: 'from B' });
await mustThrow('8 A rejected after key update', () => postMessage(op.client, topic, A.key, { hello: 'A again' }), /INVALID_SIGNATURE/);
ok('8 B posts, A rejected');
void KeyList;
op.client.close();
