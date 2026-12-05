import { PrivateKey } from '@hashgraph/sdk';
import type { LogEntry } from '../src/messages/schema';
import type { EngineCtx } from '../src/tree/ports';
import { memoryStore } from '../src/tree/store';

/** An in-memory EngineCtx that records every port call. */
export function makeEnv() {
  const calls: string[] = [];
  const logs: LogEntry[] = [];
  const records: Record<string, { text?: Record<string, string>; addr?: Record<number, string> }> = {};
  const allowances: Record<string, number> = {};
  const caps: Record<string, { maxPerSwap: bigint; maxPerDay: bigint; active: boolean }> = {};
  const topics = new Map<string, unknown[]>();
  const remaining: Record<string, number> = {};
  let n = 100;
  const ctx: EngineCtx = {
    store: memoryStore(), rootName: 'hatchery.eth', rootAccountId: '0.0.1', rootKey: PrivateKey.generateECDSA(),
    ensOwner: '0x0000000000000000000000000000000000000abc', apiUrl: 'http://api',
    hedera: {
      createChildAccount: async (_p, hbar) => {
        calls.push(`createChildAccount:${hbar}`);
        const key = PrivateKey.generateECDSA();
        return { accountId: `0.0.${++n}`, key, evmAddress: `0x${key.publicKey.toEvmAddress()}` as `0x${string}` };
      },
      createTopic: async (_k, memo) => { calls.push(`createTopic:${memo}`); return `0.0.${++n}`; },
      updateSubmitKey: async (t) => { calls.push(`updateSubmitKey:${t}`); return 'tx'; },
      postMessage: async (t, _s, msg) => {
        calls.push(`postMessage:${(msg as { type?: string }).type ?? 'log'}`);
        topics.set(t, [...(topics.get(t) ?? []), JSON.parse(JSON.stringify(msg))]);
        return 'tx';
      },
      setHbarAllowance: async (_o, _k, s, h) => { calls.push(`setHbarAllowance:${s}:${h}`); allowances[s] = h; return 'tx'; },
      sweepHbar: async () => { calls.push('sweepHbar'); return 'tx'; },
      drawHbar: async () => 'tx',
      payApproved: async (_o, spender, _k, payTo, tinybars, memo) => { calls.push(`pay:${spender}:${payTo}:${tinybars}:${memo}`); return `0.0.${spender.split('.')[2]}@1800000000.000000001`; },
      remainingAllowance: async (_o, spender) => remaining[spender] ?? 1e9,
      readMessages: async (t, after) => (topics.get(t) ?? []).map((json, i) => ({ seq: i + 1, json, ts: '' })).filter((m) => m.seq > after),
      tokenBalances: async () => [],
    },
    ens: {
      createSubname: async (p, l) => { calls.push(`ens.create:${l}.${p}`); return `${l}.${p}`; },
      setRecords: async (name, rec) => { calls.push(`ens.set:${name}`); records[name] = { text: { ...(records[name]?.text ?? {}), ...(rec.text ?? {}) }, addr: rec.addr ?? records[name]?.addr }; },
      removeSubname: async (name) => { calls.push(`ens.remove:${name}`); delete records[name]; },
    },
    identity: {
      registerAgent: async () => { calls.push('registerAgent'); return BigInt(++n); },
      linkEnsName: async () => undefined,
      linkKey: (id) => `agent-registration[0xreg][${id}]`,
    },
    fleet: {
      addAgent: async (a, c) => { calls.push(`fleet.add:${a}`); caps[a] = { ...c, active: true }; },
      deactivate: async (a) => { calls.push(`fleet.deactivate:${a}`); if (caps[a]) caps[a]!.active = false; },
      setCaps: async (a, c) => { calls.push(`fleet.setCaps:${a}`); caps[a] = { ...c, active: true }; },
    },
    log: async (e) => { logs.push(e); },
  };
  return { ctx, calls, logs, records, allowances, caps, topics, remaining };
}
