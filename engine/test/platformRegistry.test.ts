import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import {
  findByOwner, loadRegistry, ownerKey, publicUser, RESERVED, reserve, unreserve, updateUser, userDir, validUsername, type Owner,
} from '../src/platform/registry';

let dir: string;
beforeEach(() => { dir = mkdtempSync(`${tmpdir()}/hatchery-platform-`); });
const alice: Owner = { kind: 'evm', address: '0xAbC0000000000000000000000000000000000001' };
const bob: Owner = { kind: 'hedera', address: '0x00000000000000000000000000000000000000b0', accountId: '0.0.5005' };

test('usernames: 3 to 20 chars, lowercase letters, digits and inner hyphens, starting with a letter', () => {
  for (const ok of ['abc', 'alice', 'a-b', 'trader-42', 'a'.repeat(20)]) expect(validUsername(ok)).toBe(true);
  for (const bad of ['ab', 'a'.repeat(21), 'Alice', '1abc', '-abc', 'abc-', 'a_b', 'a.b', 'ali ce', '']) expect(validUsername(bad)).toBe(false);
});

test('reserved names are refused', () => {
  expect(RESERVED).toEqual(['hatchery', 'www', 'api', 'app', 'admin', 'root', 'platform', 'elder', 'warden', 'notary', 'embassy', 'gate', 'scout', 'purse']);
  for (const r of RESERVED) expect(validUsername(r)).toBe(false);
});

test('owner keys are kind and lowercase address', () => {
  expect(ownerKey(alice)).toBe('evm:0xabc0000000000000000000000000000000000001');
  expect(ownerKey(bob)).toBe('hedera:0x00000000000000000000000000000000000000b0');
});

test('an empty platform dir has an empty registry; a user dir sits under users/', () => {
  expect(loadRegistry(dir)).toEqual({ users: {}, byOwner: {} });
  expect(userDir(dir, 'alice')).toBe(`${dir}/users/alice`);
});

test('reserving records a claiming user and the owner index, on disk', () => {
  const r = reserve(dir, alice, 'alice', 'hatchery.eth', 1000);
  expect(r).toMatchObject({ ok: true, retry: false });
  const reg = JSON.parse(readFileSync(`${dir}/platform.json`, 'utf8'));
  expect(reg.users.alice).toEqual({ username: 'alice', rootName: 'alice.hatchery.eth', owner: alice, status: 'claiming', desks: [], createdAt: 1000 });
  expect(reg.byOwner['evm:0xabc0000000000000000000000000000000000001']).toBe('alice');
  expect(findByOwner(dir, alice)?.username).toBe('alice');
  expect(findByOwner(dir, bob)).toBeNull();
});

test('invalid names are 400, taken names and a second name for one wallet are 409', () => {
  expect(reserve(dir, alice, 'Al', 'hatchery.eth')).toMatchObject({ ok: false, code: 400 });
  expect(reserve(dir, alice, 'admin', 'hatchery.eth')).toMatchObject({ ok: false, code: 400 });
  reserve(dir, alice, 'alice', 'hatchery.eth');
  expect(reserve(dir, bob, 'alice', 'hatchery.eth')).toMatchObject({ ok: false, code: 409 });
  expect(reserve(dir, alice, 'alice2', 'hatchery.eth')).toMatchObject({ ok: false, code: 409, error: expect.stringMatching(/already has/) });
  // the same wallet on the other network is another owner
  expect(reserve(dir, { kind: 'hedera', address: alice.address }, 'alice2', 'hatchery.eth')).toMatchObject({ ok: true });
});

test('a failed user may retry with the same wallet and name; a claiming, spawning or ready one may not', () => {
  reserve(dir, alice, 'alice', 'hatchery.eth', 1000);
  expect(reserve(dir, alice, 'alice', 'hatchery.eth')).toMatchObject({ ok: false, code: 409 });
  updateUser(dir, 'alice', { status: 'failed', error: 'boom', rootAccountId: '0.0.9' });
  const r = reserve(dir, alice, 'alice', 'hatchery.eth', 2000);
  expect(r).toMatchObject({ ok: true, retry: true });
  const u = loadRegistry(dir).users.alice!;
  expect(u.status).toBe('claiming');
  expect(u.error).toBeUndefined();
  expect(u.rootAccountId).toBe('0.0.9'); // progress is kept so the retry resumes
  expect(u.createdAt).toBe(1000);
  // a failed name still belongs to its owner
  expect(reserve(dir, bob, 'alice', 'hatchery.eth')).toMatchObject({ ok: false, code: 409 });
});

test('the public view has no internal fields', () => {
  reserve(dir, bob, 'bob', 'hatchery.eth', 5);
  updateUser(dir, 'bob', { status: 'failed', error: 'no hbar', rootAccountId: '0.0.1234', funded: true });
  expect(publicUser(loadRegistry(dir).users.bob!)).toEqual({ username: 'bob', rootName: 'bob.hatchery.eth', status: 'failed', owner: bob, createdAt: 5, error: 'no hbar' });
});

test('a reservation can be dropped (the name turned out to be taken on ENS)', () => {
  reserve(dir, alice, 'alice', 'hatchery.eth');
  unreserve(dir, 'alice');
  expect(loadRegistry(dir)).toEqual({ users: {}, byOwner: {} });
});
