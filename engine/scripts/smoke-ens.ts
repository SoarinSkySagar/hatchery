import { createEnsAdapter } from '../src/ens/ensAdapter';
import { coinTypeForEvmChain } from '../src/ens/ensip';
import { readEnv } from '../src/env';

const env = readEnv();
const ens = createEnsAdapter({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, resolver: '0xb597a48f4CA6a95c9C025E0DC01F7Fa1B8603131' });
const parent = env.ENS_PARENT_NAME!;
const hedera = coinTypeForEvmChain(296);

const name = await ens.createSubname(parent, `smoke-${Math.floor(Date.now() / 1000)}`, ens.account.address);
console.log('created', name);
await ens.setRecords(name, { text: { role: 'smoke' }, addr: { [hedera]: ens.account.address } });
console.log(`role=${await ens.getText(name, 'role')}`);
const a = await ens.getAddr(name, hedera);
console.log(a?.toLowerCase() === ens.account.address.toLowerCase() ? 'addr ok' : `addr MISMATCH ${a}`);
await ens.removeSubname(name, ['role']);
console.log('removed');
let registered = true;
for (let i = 0; i < 10 && registered; i++) {
  registered = await ens.isRegistered(name);
  if (registered) await new Promise((r) => setTimeout(r, 3000));
}
const after = await ens.getText(name, 'role');
console.log(!registered ? 'unregistered' : 'STILL REGISTERED');
console.log(!after ? 'getText empty after removal' : `STILL RESOLVES: ${after}`);
process.exit(!registered && !after ? 0 : 1);
