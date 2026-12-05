import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { acquireLock } from '../src/tree/lock';

const dir = () => mkdtempSync(`${tmpdir()}/hatchery-lock-`);

test('a second engine process on the same data directory is refused', () => {
  const d = dir();
  writeFileSync(`${d}/engine.lock`, String(process.ppid)); // a different, live process (this test's parent)
  expect(() => acquireLock(d)).toThrow(/another engine process/);
  writeFileSync(`${d}/engine.lock`, '999999999');
  const release = acquireLock(d);
  release();
  expect(() => acquireLock(d)()).not.toThrow(); // free again after release
});

test('a lock left by a dead process is taken over', () => {
  const d = dir();
  writeFileSync(`${d}/engine.lock`, '999999999'); // no such pid
  expect(() => acquireLock(d)()).not.toThrow();
});

test('HATCHERY_NO_LOCK skips the lock', () => {
  const d = dir();
  writeFileSync(`${d}/engine.lock`, String(process.ppid));
  process.env.HATCHERY_NO_LOCK = '1';
  try { expect(() => acquireLock(d)()).not.toThrow(); } finally { delete process.env.HATCHERY_NO_LOCK; }
});
