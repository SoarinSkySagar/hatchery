import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeFunctionData, toHex, type Hex } from 'viem';
import { packetToBytes } from 'viem/ens';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const abi = (n: string) => JSON.parse(readFileSync(new URL(`../abi/${n}.json`, import.meta.url), 'utf8'));
const env: Record<string, string> = Object.fromEntries(
  readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const account = privateKeyToAccount(env.SEPOLIA_ROOT_KEY as Hex);
const transport = http(env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ account, chain: sepolia, transport });

const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4' as const;
const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991' as const;
const USER_REGISTRY_IMPL = '0x9bd8a88719068d09ecee662f36c0e3856708366a' as const;
const RESOLVER = '0xb597a48f4CA6a95c9C025E0DC01F7Fa1B8603131' as const;
const ROLES_ALL = BigInt('0x' + '1'.repeat(20)) | (BigInt('0x' + '1'.repeat(20)) << 128n); // nybbles 0..19 + admins

const send = async (p: Parameters<typeof wallet.writeContract>[0]) => {
  const h = await wallet.writeContract(p);
  const r = await pub.waitForTransactionReceipt({ hash: h });
  if (r.status !== 'success') throw new Error('tx reverted ' + h);
  console.log('  tx', h);
  return r;
};

const parent = 'hatchery.eth';
const tokenId = (await pub.readContract({ address: ETH_REGISTRY, abi: abi('ETHRegistry'), functionName: 'findTokenId', args: ['hatchery'] })) as bigint;

let sub = (await pub.readContract({ address: ETH_REGISTRY, abi: abi('ETHRegistry'), functionName: 'getSubregistry', args: ['hatchery'] })) as Hex;
if (/^0x0+$/.test(sub)) {
  console.log('deploying UserRegistry for', parent);
  const salt = BigInt(Date.now());
  const data = encodeFunctionData({ abi: abi('UserRegistryImpl'), functionName: 'initialize', args: [[{ account: account.address, roleBitmap: ROLES_ALL }]] });
  sub = (await pub.readContract({ address: FACTORY, abi: abi('VerifiableFactory'), functionName: 'predictProxyAddress', args: [account.address, salt] })) as Hex;
  await send({ address: FACTORY, abi: abi('VerifiableFactory'), functionName: 'deployProxy', args: [USER_REGISTRY_IMPL, salt, data], account, chain: sepolia });
  console.log('  registry', sub);
  await send({ address: ETH_REGISTRY, abi: abi('ETHRegistry'), functionName: 'setSubregistry', args: [tokenId, sub], account, chain: sepolia });
}
console.log('subregistry', sub);

const label = 'smoke-' + Math.floor(Date.now() / 1000);
const full = `${label}.${parent}`;
const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
console.log('registering', full);
await send({ address: sub, abi: abi('UserRegistryImpl'), functionName: 'register', args: [label, account.address, '0x0000000000000000000000000000000000000000', RESOLVER, ROLES_ALL, expiry], account, chain: sepolia });

const dnsName = toHex(packetToBytes(full));
console.log('setText role=smoke');
await send({ address: RESOLVER, abi: abi('PermissionedResolverImpl'), functionName: 'setText', args: [dnsName, 'role', 'smoke'], account, chain: sepolia });
console.log('setAddress hedera coinType');
await send({ address: RESOLVER, abi: abi('PermissionedResolverImpl'), functionName: 'setAddress', args: [dnsName, 2147483944n, account.address], account, chain: sepolia });

console.log('read text :', await pub.getEnsText({ name: full, key: 'role' }));
console.log('read addr :', await pub.getEnsAddress({ name: full, coinType: 2147483944n }));
console.log('owner     :', await pub.readContract({ address: sub, abi: abi('UserRegistryImpl'), functionName: 'findOwner', args: [label] }));
