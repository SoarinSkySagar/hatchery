import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, nonceManager, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';

const load = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
export const hAbi = (n: string) => load(`../../abi/${n}.json`);

export interface HederaEvmConfig {
  tUSD: Hex;
  registry: Hex;
  oracle: Hex;
  amm: Hex;
  perp: Hex;
  owner: Hex;
}
export const loadHederaConfig = (): HederaEvmConfig => load('../../../config/hedera.json');

export const HASHIO = 'https://testnet.hashio.io/api';
/** 1 HBAR: contracts see tinybars (1e8); values sent through the JSON-RPC relay are weibars (1e18). */
export const TINYBARS = 1e8;

export function hederaPublic(rpcUrl = HASHIO) {
  return createPublicClient({ chain: hederaTestnet, transport: http(rpcUrl) });
}

export function hederaWallet(privateKey: Hex, rpcUrl = HASHIO) {
  const account = privateKeyToAccount(privateKey, { nonceManager });
  return { account, wallet: createWalletClient({ account, chain: hederaTestnet, transport: http(rpcUrl) }) };
}
