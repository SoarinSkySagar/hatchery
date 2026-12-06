import { describe, expect, test } from 'vitest';
import { openSecret, parseKeySecret, sealSecret } from '../src/db/crypto';
import { lockUrl, pgConfig } from '../src/db/pg';
import { isTransient, WriteQueue } from '../src/db/queue';

const SECRET = 'a'.repeat(64);

describe('key encryption (AES-256-GCM)', () => {
  test('KEY_ENCRYPTION_SECRET must be 64 hex characters', () => {
    expect(() => parseKeySecret(undefined)).toThrow(/KEY_ENCRYPTION_SECRET/);
    expect(() => parseKeySecret('')).toThrow(/64 hex/);
    expect(() => parseKeySecret('ab'.repeat(16))).toThrow(/64 hex/);
    expect(() => parseKeySecret('zz'.repeat(32))).toThrow(/64 hex/);
    expect(parseKeySecret('AB'.repeat(32))).toHaveLength(32);
  });

  test('round trip; the ciphertext is not the plaintext; a fresh IV each time', () => {
    const s = parseKeySecret(SECRET);
    const box = sealSecret(s, 'user:alice/alice.hatchery.eth', '0123456789abcdef');
    expect(box.iv).toHaveLength(12);
    expect(box.tag).toHaveLength(16);
    expect(box.ciphertext.toString('utf8')).not.toContain('0123456789abcdef');
    expect(openSecret(s, 'user:alice/alice.hatchery.eth', box)).toBe('0123456789abcdef');
    expect(sealSecret(s, 'x', 'y').iv.equals(sealSecret(s, 'x', 'y').iv)).toBe(false);
  });

  test('the wrong secret, or a ciphertext moved to another row, fails', () => {
    const box = sealSecret(parseKeySecret(SECRET), 'user:alice/k', 'secret-value');
    expect(() => openSecret(parseKeySecret('b'.repeat(64)), 'user:alice/k', box)).toThrow();
    expect(() => openSecret(parseKeySecret(SECRET), 'user:bob/k', box)).toThrow();
  });
});

describe('connection settings', () => {
  test('sslmode=require turns TLS on (certificates verified) and is removed from the URL handed to pg', () => {
    const c = pgConfig('postgres://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require&channel_binding=require');
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(c.connectionString).not.toMatch(/sslmode/);
    expect(c.connectionString).toMatch(/channel_binding=require/);
  });
  test('no sslmode (or disable): no TLS', () => {
    expect(pgConfig('postgres://postgres:test@localhost:54329/postgres').ssl).toBe(false);
    expect(pgConfig('postgres://h/db?sslmode=disable').ssl).toBe(false);
  });
  test('the lock connection skips a Neon pooler (session advisory locks need a direct connection)', () => {
    expect(lockUrl('postgres://u:p@ep-cool-1-pooler.eu-central-1.aws.neon.tech/db?sslmode=require')).toBe('postgres://u:p@ep-cool-1.eu-central-1.aws.neon.tech/db?sslmode=require');
    expect(lockUrl('postgres://postgres:test@localhost:54329/postgres')).toBe('postgres://postgres:test@localhost:54329/postgres');
  });
});

describe('the ordered write queue', () => {
  const noSleep = async () => undefined;

  test('runs writes one at a time in the order they were queued', async () => {
    const out: number[] = [];
    const q = new WriteQueue({ name: 't', sleep: noSleep });
    const ps = [1, 2, 3, 4].map((i) => q.push({ desc: `w${i}`, run: async () => { await new Promise((r) => setTimeout(r, 5 - i)); out.push(i); } }));
    expect(await Promise.all(ps)).toEqual([true, true, true, true]);
    expect(out).toEqual([1, 2, 3, 4]);
  });

  test('a newer write of the same row supersedes a waiting one and goes to the tail (a row only ever moves later)', async () => {
    const out: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const q = new WriteQueue({ name: 't', sleep: noSleep });
    const first = q.push({ desc: 'a1', key: 'a', run: async () => { await gate; out.push('a1'); } });
    const ps = [
      q.push({ desc: 'a2', key: 'a', run: async () => { out.push('a2'); } }),
      q.push({ desc: 'a3', key: 'a', run: async () => { out.push('a3'); } }),
      q.push({ desc: 'b1', key: 'b', run: async () => { out.push('b1'); } }),
      q.push({ desc: 'a4', key: 'a', run: async () => { out.push('a4'); } }),
    ];
    release();
    await Promise.all([first, ...ps]);
    expect(out).toEqual(['a1', 'b1', 'a4']); // a2 and a3 superseded while waiting; a4 after b1, which was queued first
  });

  test('transient errors retry with growing backoff; permanent errors are logged, surfaced and the queue moves on', async () => {
    const waits: number[] = [];
    const logs: string[] = [];
    const q = new WriteQueue({ name: 'user:x', sleep: async (ms) => { waits.push(ms); }, log: (l) => logs.push(l), baseMs: 100, maxMs: 1000 });
    let n = 0;
    const ok = await q.push({ desc: 'flaky', run: async () => { if (++n < 6) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); } });
    expect(ok).toBe(true);
    expect(waits).toEqual([100, 200, 400, 800, 1000]);
    const bad = await q.push({ desc: 'bad row', run: async () => { throw Object.assign(new Error('invalid input syntax'), { code: '22P02' }); } });
    expect(bad).toBe(false);
    expect(q.failures).toHaveLength(1);
    expect(q.failures[0]).toMatch(/user:x: bad row failed: invalid input syntax/);
    expect(logs.some((l) => /bad row/.test(l))).toBe(true);
    expect(await q.push({ desc: 'after', run: async () => undefined })).toBe(true);
  });

  test('idle() resolves when everything queued has run; close() surfaces what was never written', async () => {
    const q = new WriteQueue({ name: 't', sleep: async () => new Promise((r) => setTimeout(r, 1)), log: () => undefined });
    let done = 0;
    for (let i = 0; i < 5; i++) void q.push({ desc: `w${i}`, run: async () => { done++; } });
    await q.idle();
    expect(done).toBe(5);
    expect(q.pending()).toBe(0);
    const stuck = q.push({ desc: 'never', run: async () => { throw Object.assign(new Error('down'), { code: 'ECONNRESET' }); } });
    await new Promise((r) => setTimeout(r, 10));
    q.close();
    expect(await stuck).toBe(false);
    expect(q.failures.some((f) => /never/.test(f))).toBe(true);
  });

  test('which errors are worth retrying', () => {
    expect(isTransient(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isTransient(Object.assign(new Error('x'), { code: '08006' }))).toBe(true);
    expect(isTransient(Object.assign(new Error('x'), { code: '57P01' }))).toBe(true);
    expect(isTransient(Object.assign(new Error('x'), { code: '40001' }))).toBe(true);
    expect(isTransient(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
    expect(isTransient(Object.assign(new Error('x'), { code: '22P05' }))).toBe(false);
    expect(isTransient(new TypeError('bug'))).toBe(false);
    expect(isTransient(new Error('timeout'))).toBe(true);
  });
});
