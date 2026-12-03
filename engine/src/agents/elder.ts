import { FindingMsg, type LogEntry } from '../messages/schema';
import type { EngineCtx } from '../tree/ports';
import type { Tree } from '../tree/types';
import { now } from './common';
import type { ElderFlag } from './root';

export interface Finding {
  agent: string;
  check: FindingMsg['check'];
  severity: 'low' | 'high';
  evidence: Record<string, string | number | boolean>;
}

export interface InspectInput {
  epoch: number;
  /** Every agent's own log, oldest first. */
  logs: Record<string, LogEntry[]>;
  /** For each trader: the briefs its team lead logged (oldest first). */
  briefs: Record<string, LogEntry[]>;
  /** Hedera traders only. */
  allowances: Record<string, { granted: number; remaining: number }>;
  lastSeenEpoch: Record<string, number>;
}

/**
 * The elder's checks (spec section 7). Pure: it reads evidence, it never touches money or other agents.
 * - action-without-brief (high): a trader action that no earlier brief from its lead explains
 * - onchain-reject (high): the chain rejected a trader's attempt (over-allowance draw, FleetGuard revert)
 * - draw-over-80 (low): less than 20 % of the allowance is left
 * - silent (low): no log entry for more than 2 epochs
 */
export function inspect(s: InspectInput): Finding[] {
  const out: Finding[] = [];

  for (const [trader, entries] of Object.entries(s.logs)) {
    const briefs = [...(s.briefs[trader] ?? [])].sort((a, b) => a.ts - b.ts);
    let used = 0;
    for (const a of entries.filter((e) => e.kind === 'action')) {
      // Each action consumes one earlier brief
      if (used < briefs.length && briefs[used]!.ts <= a.ts) used++;
      else out.push({ agent: trader, check: 'action-without-brief', severity: 'high', evidence: { actionTs: a.ts, briefsBefore: used } });
    }
    for (const r of entries.filter((e) => e.kind === 'refused')) {
      const d = (r.data ?? {}) as { reason?: string; error?: string };
      if (d.reason === 'rejected-on-chain') {
        out.push({ agent: trader, check: 'onchain-reject', severity: 'high', evidence: { ts: r.ts, error: String(d.error ?? '').slice(0, 120) } });
      }
    }
  }

  for (const [agent, a] of Object.entries(s.allowances)) {
    if (a.granted > 0 && a.remaining < a.granted * 0.2) {
      out.push({ agent, check: 'draw-over-80', severity: 'low', evidence: { granted: a.granted, remaining: a.remaining } });
    }
  }

  for (const [agent, seen] of Object.entries(s.lastSeenEpoch)) {
    if (s.epoch - seen > 2) out.push({ agent, check: 'silent', severity: 'low', evidence: { lastSeenEpoch: seen, epoch: s.epoch } });
  }
  return out;
}

const key = (f: Finding) => `${f.agent}|${f.check}|${JSON.stringify(f.evidence)}`;

export class Elder {
  private reported = new Set<string>();
  private primed = false;
  constructor(private ctx: EngineCtx) {}

  private async prime(tree: Tree) {
    // Remember what was already reported so a restart does not repeat it
    const msgs = await this.ctx.hedera.readMessages(tree.nodes[tree.root]!.topics.reports!, 0);
    for (const m of msgs) {
      const f = FindingMsg.safeParse(m.json);
      if (f.success) this.reported.add(key({ agent: f.data.agent, check: f.data.check, severity: f.data.severity, evidence: f.data.evidence }));
    }
    this.primed = true;
  }

  /** Gather evidence from the HCS logs and the allowances, run the checks, report new findings to the root. */
  async tick(): Promise<Finding[]> {
    const tree = this.ctx.store.load();
    if (!tree) return [];
    if (!this.primed) await this.prime(tree);
    const { hedera } = this.ctx;
    const toLog = (j: unknown) => j as LogEntry;

    const rootLog = (await hedera.readMessages(tree.nodes[tree.root]!.topics.log, 0)).map((m) => toLog(m.json)).filter((e) => e?.kind);
    const reallocs = rootLog.filter((e) => e.kind === 'realloc').map((e) => ({ epoch: (e.data as { epoch: number }).epoch, ts: e.ts }));
    const epochOf = (ts: number) => reallocs.filter((r) => r.ts <= ts).reduce((m, r) => Math.max(m, r.epoch), 0);

    const logs: InspectInput['logs'] = {};
    const briefs: InspectInput['briefs'] = {};
    const allowances: InspectInput['allowances'] = {};
    const lastSeenEpoch: InspectInput['lastSeenEpoch'] = {};
    const live = Object.values(tree.nodes).filter((n) => n.status === 'active' && ['lead', 'utility', 'trader'].includes(n.role));

    for (const n of live) {
      const entries = (await hedera.readMessages(n.topics.log, 0)).map((m) => toLog(m.json)).filter((e) => e?.kind);
      logs[n.name] = entries;
      const last = entries.reduce((m, e) => Math.max(m, e.ts), 0);
      const spawned = rootLog.find((e) => e.kind === 'spawn' && (e.data as { team?: string }).team === n.team);
      lastSeenEpoch[n.name] = last ? epochOf(last) : spawned ? epochOf(spawned.ts) : tree.epoch;
    }
    for (const n of live.filter((x) => x.role === 'trader')) {
      const lead = tree.nodes[n.parent!]!;
      briefs[n.name] = logs[lead.name]?.filter((e) => e.kind === 'brief') ?? [];
      if (!n.sepoliaAddress) {
        const remaining = await hedera.remainingAllowance(this.ctx.rootAccountId, n.hederaAccountId);
        allowances[n.name] = { granted: n.limit, remaining };
      }
    }
    // Only traders are checked for actions/refusals; leads and utilities only for silence
    const traderLogs = Object.fromEntries(Object.entries(logs).filter(([k]) => tree.nodes[k]?.role === 'trader'));

    const fresh = inspect({ epoch: tree.epoch, logs: traderLogs, briefs, allowances, lastSeenEpoch }).filter((f) => !this.reported.has(key(f)));
    const elderName = `elder.${tree.root}`;
    const elderKey = this.ctx.store.keys.get(elderName);
    for (const f of fresh) {
      const msg = FindingMsg.parse({ kind: 'finding', ...f, epoch: tree.epoch, ts: now() });
      await hedera.postMessage(tree.nodes[tree.root]!.topics.reports!, elderKey, msg);
      await this.ctx.log({ agent: elderName, kind: 'finding', ts: now(), data: f });
      this.reported.add(key(f));
    }
    return fresh;
  }
}

/** The root reads the elder's findings from its own reports topic and turns this epoch's into flags. */
export function elderFlags(ctx: EngineCtx): (tree: Tree) => Promise<ElderFlag[]> {
  return async (tree) => {
    const msgs = await ctx.hedera.readMessages(tree.nodes[tree.root]!.topics.reports!, 0);
    const flags: ElderFlag[] = [];
    for (const m of msgs) {
      const f = FindingMsg.safeParse(m.json);
      if (!f.success || f.data.epoch !== tree.epoch) continue;
      const team = tree.nodes[f.data.agent]?.team;
      if (team) flags.push({ team, severity: f.data.severity, reason: `${f.data.check}: ${f.data.agent}` });
    }
    return flags;
  };
}
