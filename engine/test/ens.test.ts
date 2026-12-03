import { expect, test } from 'vitest';
import { encodeInteropAddress } from '../src/ens/erc7930';
import { agentRegistrationKey, coinTypeForEvmChain } from '../src/ens/ensip';

test('ERC-7930 matches the ENSIP-25 mainnet vector', () => {
  expect(encodeInteropAddress(1n, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'))
    .toBe('0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432');
});
test('ERC-7930 encodes Sepolia chain ref as 3 bytes', () => {
  expect(encodeInteropAddress(11155111n, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'))
    .toMatch(/^0x0001000003aa36a714/);
});
test('ENSIP-11 coin types for Hedera', () => {
  expect(coinTypeForEvmChain(296)).toBe(2147483944);
  expect(coinTypeForEvmChain(295)).toBe(2147483943);
});
test('ENSIP-25 key format', () => {
  expect(agentRegistrationKey('0xabc', 167n)).toBe('agent-registration[0xabc][167]');
});
