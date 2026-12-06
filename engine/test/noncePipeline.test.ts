import { expect, test } from 'vitest';
import { NoncePipeline, type PipelineChain } from '../src/evm/noncePipeline';

type Hex = `0x${string}`;

/** A fake chain: a mempool keyed by nonce, blocks mined by hand, and failures injected per call. */
function fakeChain() {
  let mined = 0; // nonces below this are mined
  const pool = new Map<number, { req: string; hash: Hex }>();
  const waiters = new Map<Hex, (ok: boolean) => void>();
  const results = new Map<Hex, boolean>();
  const sends: { req: string; nonce: number; bump?: number }[] = [];
  const failSend: (string | null)[] = []; // queued errors for the next sends (null = no error)
  let staleNonce: number | null = null;
  let maxPending = 0;
  const chain: PipelineChain<string> = {
    async nonce() {
      if (staleNonce !== null) { const s = staleNonce; staleNonce = null; return s; }
      let n = mined;
      while (pool.has(n)) n++;
      return n;
    },
    async send(req, nonce, bump) {
      const err = failSend.shift();
      if (err) throw new Error(err);
      if (nonce < mined) throw new Error('nonce too low');
      if (pool.has(nonce)) throw new Error('replacement transaction underpriced');
      const hash = `0x${req}-${nonce}${bump ? `-bump${bump}` : ''}` as Hex;
      pool.set(nonce, { req, hash });
      sends.push(bump ? { req, nonce, bump } : { req, nonce });
      maxPending = Math.max(maxPending, pool.size);
      return hash;
    },
    receipt: (hash, ms) => {
      if (results.has(hash)) return Promise.resolve(results.get(hash)!);
      if (ms <= 0) return Promise.resolve(null);
      return new Promise<boolean | null>((resolve) => {
        const t = setTimeout(() => resolve(null), ms);
        waiters.set(hash, (ok) => { clearTimeout(t); resolve(ok); });
      });
    },
    known: async (hash) => results.has(hash) || [...pool.values()].some((t) => t.hash === hash),
  };
  /** Mine every contiguous pending transaction (`revert` names requests that revert). */
  const mine = (revert: string[] = []) => {
    while (pool.has(mined)) {
      const tx = pool.get(mined)!;
      pool.delete(mined);
      mined++;
      results.set(tx.hash, !revert.includes(tx.req));
      waiters.get(tx.hash)?.(!revert.includes(tx.req));
    }
  };
  /** Drop a pending transaction (evicted from the mempool): its receipt never comes. */
  const drop = (nonce: number) => {
    const tx = pool.get(nonce)!;
    pool.delete(nonce);
    return tx.hash;
  };
  return { chain, sends, failSend, mine, drop, waiters, pool, setStale: (n: number) => { staleNonce = n; }, get maxPending() { return maxPending; } };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await tick(); };
const noSleep = { sleep: async () => undefined, confirm: { waitMs: 20, maxWaits: 1000, maxResends: 3 } };

test('several sends go out with consecutive nonces before the first is mined, at most maxInFlight', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const all = ['a', 'b', 'c', 'd', 'e', 'f'].map((r) => p.submit(r));
  await settle();
  expect(f.sends).toEqual([{ req: 'a', nonce: 0 }, { req: 'b', nonce: 1 }, { req: 'c', nonce: 2 }, { req: 'd', nonce: 3 }]);
  f.mine();
  await settle();
  f.mine();
  expect(await Promise.all(all)).toEqual(['0xa-0', '0xb-1', '0xc-2', '0xd-3', '0xe-4', '0xf-5']);
  expect(f.maxPending).toBe(4);
});

test('a send that fails with a nonce error resyncs the nonce from the chain and is retried', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const a = p.submit('a');
  await settle();
  // another process used nonce 1 meanwhile: our next send gets "nonce too low" once, then the chain's nonce
  f.failSend.push('nonce too low');
  const b = p.submit('b');
  await settle();
  f.mine();
  await settle();
  expect(await a).toBe('0xa-0');
  expect(await b).toBe('0xb-1');
  expect(f.sends.map((s) => s.req)).toEqual(['a', 'b']);
});

test('a stale nonce read never replaces a pending transaction: the clash is retried with a fresh read', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const a = p.submit('a');
  await settle();
  f.failSend.push('connection reset'); // forces a resync
  f.setStale(0); // the RPC lags: says 0 although 0 is pending
  const b = p.submit('b');
  await settle(20);
  f.mine();
  await settle();
  expect(await a).toBe('0xa-0');
  expect(await b).toBe('0xb-1');
});

test('a reverted transaction rejects its own submit only; the others still land', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const a = p.submit('a');
  const b = p.submit('bad');
  const c = p.submit('c');
  await settle();
  f.mine(['bad']);
  await expect(b).rejects.toThrow(/reverted/);
  expect(await a).toBe('0xa-0');
  expect(await c).toBe('0xc-2');
});

test('a dropped transaction (unknown to the node) is sent again with the same nonce and bumped fees', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const gone = p.submit('gone');
  await settle();
  f.drop(0); // evicted: the node no longer knows it
  for (let i = 0; i < 50 && f.sends.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  expect(f.sends).toEqual([{ req: 'gone', nonce: 0 }, { req: 'gone', nonce: 0, bump: 1 }]);
  f.mine();
  expect(await gone).toBe('0xgone-0-bump1');
});

test('a transaction the node still has is waited for, not sent again', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const slow = p.submit('slow');
  await new Promise((r) => setTimeout(r, 100)); // several receipt timeouts
  expect(f.sends).toEqual([{ req: 'slow', nonce: 0 }]);
  f.mine();
  expect(await slow).toBe('0xslow-0');
});

test('dropped again after every re-send: a clear error, the nonce is re-read for the next send', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 4, ...noSleep });
  const gone = expect(p.submit('gone')).rejects.toThrow(/dropped by the node 4 times/);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 50 && f.sends.length < i + 1; j++) await new Promise((r) => setTimeout(r, 10));
    f.drop(0);
  }
  await gone;
  const next = p.submit('next');
  await settle();
  expect(f.sends.at(-1)).toEqual({ req: 'next', nonce: 0 });
  f.mine();
  expect(await next).toBe('0xnext-0');
});

test('a non-transient send error (execution reverted in estimation) is thrown at once and frees its slot', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 1, ...noSleep });
  f.failSend.push('execution reverted: LabelAlreadyRegistered');
  await expect(p.submit('a')).rejects.toThrow(/LabelAlreadyRegistered/);
  const b = p.submit('b');
  await settle();
  f.mine();
  expect(await b).toBe('0xb-0');
});

test('transient send errors are retried a bounded number of times', async () => {
  const f = fakeChain();
  const p = new NoncePipeline(f.chain, { maxInFlight: 2, tries: 3, ...noSleep });
  f.failSend.push('fetch failed', 'fetch failed', 'fetch failed');
  await expect(p.submit('a')).rejects.toThrow(/fetch failed/);
  expect(f.sends).toEqual([]);
});
