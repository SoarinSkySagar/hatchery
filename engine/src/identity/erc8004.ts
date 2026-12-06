import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, decodeEventLog, http, nonceManager, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from '../evm/sepoliaFees';
import { withTxRetry } from '../evm/retry';
import { encodeInteropAddress } from '../ens/erc7930';
import { agentRegistrationKey } from '../ens/ensip';
import type { createEnsAdapter } from '../ens/ensAdapter';

// ERC-8004 Identity Registry on Ethereum Sepolia: github.com/erc-8004/erc-8004-contracts
export const IDENTITY_REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e' as const;
const abi = JSON.parse(readFileSync(new URL('../../abi/IdentityRegistry.json', import.meta.url), 'utf8'));

export function createIdentity(opts: { rpcUrl: string; privateKey: Hex; ens: ReturnType<typeof createEnsAdapter> }) {
  const account = privateKeyToAccount(opts.privateKey, { nonceManager });
  const transport = http(opts.rpcUrl);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  const registryInterop = encodeInteropAddress(BigInt(sepolia.id), IDENTITY_REGISTRY);

  return {
    registryInterop,

    /** Mint an agent identity (ERC-721). Returns the agentId parsed from the Registered event. */
    async registerAgent(agentURI: string): Promise<bigint> {
      const hash = await withTxRetry(account.address, (o) => wallet.writeContract({ address: IDENTITY_REGISTRY, abi, functionName: 'register', args: [agentURI], account, chain: sepolia, ...o }));
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`register reverted: ${hash}`);
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== IDENTITY_REGISTRY.toLowerCase()) continue;
        try {
          const ev = decodeEventLog({ abi, data: log.data, topics: log.topics }) as { eventName: string; args: unknown };
          if (ev.eventName === 'Registered') return (ev.args as { agentId: bigint }).agentId;
        } catch {
          /* not one of ours */
        }
      }
      throw new Error(`no Registered event in ${hash}`);
    },

    /** ENSIP-25: bind the ENS name to the registration by setting agent-registration[<registry>][<id>] = "1". */
    async linkEnsName(name: string, agentId: bigint): Promise<Hex[]> {
      return opts.ens.setRecords(name, { text: { [agentRegistrationKey(registryInterop, agentId)]: '1' } });
    },

    async readLink(name: string, agentId: bigint): Promise<string | null> {
      return opts.ens.getText(name, agentRegistrationKey(registryInterop, agentId));
    },

    async ownerOf(agentId: bigint): Promise<Hex> {
      return (await pub.readContract({ address: IDENTITY_REGISTRY, abi, functionName: 'ownerOf', args: [agentId] })) as Hex;
    },

    async tokenURI(agentId: bigint): Promise<string> {
      return (await pub.readContract({ address: IDENTITY_REGISTRY, abi, functionName: 'tokenURI', args: [agentId] })) as string;
    },
  };
}
