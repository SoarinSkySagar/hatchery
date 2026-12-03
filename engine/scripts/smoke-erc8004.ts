import { createEnsAdapter } from '../src/ens/ensAdapter';
import { createIdentity } from '../src/identity/erc8004';
import { readEnv } from '../src/env';
import { agentRegistrationKey } from '../src/ens/ensip';
import { sleep } from '../src/hedera/client';

const env = readEnv();
const key = env.SEPOLIA_ROOT_KEY as `0x${string}`;
const ens = createEnsAdapter({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key, resolver: '0xb597a48f4CA6a95c9C025E0DC01F7Fa1B8603131' });
const id = createIdentity({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: key, ens });

const name = await ens.createSubname(env.ENS_PARENT_NAME!, `id-smoke-${Math.floor(Date.now() / 1000)}`, ens.account.address);
const agentId = await id.registerAgent(`${env.API_URL}/agents/smoke.json`);
console.log(`agentId=${agentId}`);

let owner = '';
for (let i = 0; i < 10 && owner === ''; i++) {
  owner = await id.ownerOf(agentId).catch(() => '');
  if (!owner) await sleep(2500);
}
console.log(owner.toLowerCase() === ens.account.address.toLowerCase() ? 'owner ok' : `owner MISMATCH ${owner}`);

await id.linkEnsName(name, agentId);
let v: string | null = null;
for (let i = 0; i < 10 && v !== '1'; i++) {
  v = await id.readLink(name, agentId);
  if (v !== '1') await sleep(2500);
}
console.log(v === '1' ? 'ensip25 ok' : `ensip25 FAILED (${v})`);
console.log('key:', agentRegistrationKey(id.registryInterop, agentId));

await ens.removeSubname(name, [agentRegistrationKey(id.registryInterop, agentId)]);
process.exit(v === '1' && owner.toLowerCase() === ens.account.address.toLowerCase() ? 0 : 1);
