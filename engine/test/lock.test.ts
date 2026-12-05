import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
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

const signalCounts = () => ({ int: process.listenerCount('SIGINT'), term: process.listenerCount('SIGTERM'), exit: process.listenerCount('exit') });

test('release removes the signal and exit handlers the lock installed', () => {
  const before = signalCounts();
  const release = acquireLock(dir());
  expect(signalCounts()).toEqual({ int: before.int + 1, term: before.term + 1, exit: before.exit + 1 });
  release();
  expect(signalCounts()).toEqual(before);
});

test('a script lock still releases and exits on a signal', () => {
  const d = dir();
  const before = process.listeners('SIGINT');
  const release = acquireLock(d);
  const handler = process.listeners('SIGINT').find((l) => !before.includes(l))!;
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  try {
    handler('SIGINT');
    expect(exit).toHaveBeenCalledWith(130);
    expect(existsSync(`${d}/engine.lock`)).toBe(false);
    expect(signalCounts().int).toBe(before.length); // the handler removed itself and its siblings
  } finally {
    exit.mockRestore();
    release();
  }
});

test('opted out (a library caller such as the platform): no process handlers, so nothing here ever calls process.exit', () => {
  const d = dir();
  const before = signalCounts();
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  try {
    const release = acquireLock(d, { handleSignals: false });
    expect(signalCounts()).toEqual(before);
    expect(existsSync(`${d}/engine.lock`)).toBe(true);
    release();
    expect(existsSync(`${d}/engine.lock`)).toBe(false);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    exit.mockRestore();
  }
});
