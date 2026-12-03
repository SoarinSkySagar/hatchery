/** ENSIP-11: coinType for an EVM chain. */
export function coinTypeForEvmChain(chainId: number): number {
  return (0x80000000 | chainId) >>> 0;
}

/** ENSIP-25 text-record key linking a name to an ERC-8004 registration. */
export function agentRegistrationKey(registryInterop: string, agentId: bigint): string {
  return `agent-registration[${registryInterop}][${agentId}]`;
}
