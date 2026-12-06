import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { privateKeyToAccount } from 'viem/accounts';
import { expect, test } from 'vitest';
import { ROLES_ALL } from '../src/ens/ensAdapter';
import { ensureEnsWriterKey, grantableRoles, knownNames, missingRoles, planWriterSetup, storedEnsWriterKey, topUpWei, writerCovered } from '../src/ens/writer';

const LOW_ALL = ROLES_ALL & ((1n << 128n) - 1n);
const W = '0x00000000000000000000000000000000000000aa' as const;

test('the writer may get the regular roles whose admin role the platform holds; admin roles only on request', () => {
  expect(grantableRoles(ROLES_ALL)).toBe(LOW_ALL);
  expect(grantableRoles(ROLES_ALL, true)).toBe(ROLES_ALL);
  // regular roles without their admin cannot be passed on
  expect(grantableRoles(LOW_ALL)).toBe(0n);
  // admin of role 0 only (bit 128), holding role 0 and role 1
  expect(grantableRoles(0b10001n | (1n << 128n))).toBe(1n);
});

test('missing roles: only what the writer does not hold yet; covered when it holds them all', () => {
  expect(missingRoles(ROLES_ALL, 0n)).toBe(LOW_ALL);
  expect(missingRoles(ROLES_ALL, LOW_ALL)).toBe(0n);
  expect(writerCovered(ROLES_ALL, LOW_ALL)).toBe(true);
  expect(writerCovered(ROLES_ALL, 1n)).toBe(false);
  expect(writerCovered(LOW_ALL, LOW_ALL)).toBe(false); // nothing grantable: never "covered"
});

test('funding tops the writer up to the target only', () => {
  expect(topUpWei(0n, 50n)).toBe(50n);
  expect(topUpWei(20n, 50n)).toBe(30n);
  expect(topUpWei(60n, 50n)).toBe(0n);
});

test('the setup plan funds, grants what is missing on each contract once, and a second run is all ok', () => {
  const targets = [
    { label: 'registry of hatchery.eth', kind: 'registry' as const, address: '0x0000000000000000000000000000000000000001' as const, platformRoles: ROLES_ALL, writerRoles: 0n },
    { label: 'resolver', kind: 'resolver' as const, address: '0x0000000000000000000000000000000000000002' as const, platformRoles: ROLES_ALL, writerRoles: 0n },
    { label: 'resolver again', kind: 'resolver' as const, address: '0x0000000000000000000000000000000000000002' as const, platformRoles: ROLES_ALL, writerRoles: 0n },
    { label: 'registry made by the writer', kind: 'registry' as const, address: '0x0000000000000000000000000000000000000003' as const, platformRoles: ROLES_ALL, writerRoles: ROLES_ALL },
    { label: 'foreign registry', kind: 'registry' as const, address: '0x0000000000000000000000000000000000000004' as const, platformRoles: 0n, writerRoles: 0n },
  ];
  const plan = planWriterSetup({ writer: W, balance: 10n, targetWei: 50n, targets });
  expect(plan).toEqual([
    { op: 'fund', to: W, wei: 40n },
    { op: 'grant', label: 'registry of hatchery.eth', kind: 'registry', address: targets[0]!.address, roles: LOW_ALL },
    { op: 'grant', label: 'resolver', kind: 'resolver', address: targets[1]!.address, roles: LOW_ALL },
    { op: 'ok', label: 'registry made by the writer' },
    { op: 'cannot', label: 'foreign registry', reason: 'the platform wallet holds no admin role there' },
  ]);
  const again = planWriterSetup({ writer: W, balance: 50n, targetWei: 50n, targets: targets.map((t) => ({ ...t, writerRoles: t.writerRoles | grantableRoles(t.platformRoles) })) });
  expect(again.filter((a) => a.op === 'fund' || a.op === 'grant')).toEqual([]);
});

test('known names: platform name, user roots and every agent under the platform name, parents first', () => {
  const names = knownNames('hatchery.eth', [
    { nodes: { 'hatchery.eth': {}, 'hbar-desk.hatchery.eth': {}, 'spot.hbar-desk.hatchery.eth': {} } },
    { nodes: { 'alice.hatchery.eth': {}, 'gate.embassy.alice.hatchery.eth': {}, 'embassy.alice.hatchery.eth': {}, 'x.other.eth': {} } },
    null,
  ], ['alice.hatchery.eth', 'bob.hatchery.eth']);
  expect(names).toEqual(['hatchery.eth', 'alice.hatchery.eth', 'bob.hatchery.eth', 'hbar-desk.hatchery.eth', 'embassy.alice.hatchery.eth', 'spot.hbar-desk.hatchery.eth', 'gate.embassy.alice.hatchery.eth']);
});

test('the writer key: ENS_WRITER_KEY wins; otherwise one is generated once into the data dir and reused', () => {
  const dir = mkdtempSync(`${tmpdir()}/hatchery-writer-`);
  expect(storedEnsWriterKey(dir)).toBeNull();
  const first = ensureEnsWriterKey({}, dir);
  expect(first.source).toBe('new');
  expect(readFileSync(`${dir}/ens-writer.key`, 'utf8').trim()).toBe(first.key);
  const second = ensureEnsWriterKey({}, dir);
  expect(second).toMatchObject({ key: first.key, source: 'store' });
  expect(storedEnsWriterKey(dir)).toBe(first.key);
  const envKey = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;
  expect(ensureEnsWriterKey({ ENS_WRITER_KEY: envKey }, dir)).toEqual({ key: envKey, address: privateKeyToAccount(envKey).address, source: 'env' });
});
