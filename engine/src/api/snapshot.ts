import { exposure } from '../policy/cppi';
import { FindingMsg } from '../messages/schema';
import type { AgentNode, Tree } from '../tree/types';

/** Shapes the dashboard consumes (mirrors web/src/data/demo.ts). */
export interface TeamView {
  label: string; name: string; job: string; venue: 'hedera' | 'sepolia'; score: string; status: string;
  limit: number; drawn: number; unit: 'HBAR' | 'tUSD'; fitness: number; generation: number; parent: string | null;
  maxTrade: number; utilityBlock: string; traderBlock: string; prompt: string; strikes: number;
}
export interface AgentView {
  name: string; label: string; role: string; team: string | null; status: string; holds: string;
  records: Record<string, string>; hederaAccountId: string;
}
export interface LogView { t: string; agent: string; kind: string; text: string; chain: 'Hedera' | 'Sepolia' | 'ENS' | 'Engine'; tone?: 'ok' | 'bad' | 'warn' }
export interface TraderView {
  name: string; instrument: string; venue: string; status: string; rep: number; limit: number;
  V0: number; floor: number; stopLoss: number; takeProfit: number | null;
  value: number | null; exposure: number | null;
  position: { isLong: boolean; margin: number; size: number } | null; orders: number;
}
export interface DeskView {
  label: string; name: string; venue: string; asset: string; capital: number; rep: number; status: string;
  price: number | null; stale: boolean; traders: TraderView[];
}
export interface EpochView { epoch: number; root: string; leaves: number; sealed: boolean; hcsTx: string | null }

export interface Snapshot {
  risk: { rho: number; cleanEpochs: number };
  desks: DeskView[];
  epochs: EpochView[];
  rootName: string;
  budget: { total: number; unit: 'HBAR'; epoch: number };
  teams: TeamView[]; agents: AgentView[]; activity: LogView[]; findings: FindingView[];
  generatedAt: number;
}

export interface SnapshotDeps {
  /** Remaining HBAR the trader may still draw. */
  remainingAllowance(owner: string, spender: string): Promise<number>;
  /** Newest-first log messages of an HCS topic. */
  readRecent(topic: string, n: number): Promise<{ seq: number; json: unknown; ts: string }[]>;
  /** tUSD a Sepolia agent has spent through FleetGuard today. */
  sepoliaSpentToday(address: `0x${string}`): Promise<number>;
  rootAccountId: string;
  /** Live chain reads for v2 desks; absent in a read-only API without venues. */
  desk?: {
    price(venue: string, asset: string): Promise<{ price: number; stale: boolean }>;
    value(venue: string, address: `0x${string}`): Promise<number>;
    position(venue: string, address: `0x${string}`, asset: string): Promise<{ isLong: boolean; margin: number; size: number } | null>;
  };
  /** Sealed and open epochs from the decision journal. */
  epochs?: () => EpochView[] | Promise<EpochView[]>;
  /** Finding ids the user dismissed. */
  dismissed?: () => Set<string>;
  erc8004Registry?: string; // interop address, for the ENSIP-25 record
}

const fmtTime = (consensus: string) => {
  const d = new Date(Number(consensus.split('.')[0]) * 1000);
  return d.toISOString().slice(11, 19);
};
const short = (v: unknown, n = 90) => String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, n);

export function formatLog(e: { agent: string; kind: string; data: unknown; txId?: string }): Pick<LogView, 'text' | 'chain' | 'tone'> {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const dir = (x: unknown) => (x === 1 ? 'up' : x === -1 ? 'down' : String(x));
  const conf = (x: unknown) => (typeof x === 'number' ? x.toFixed(2) : String(x));
  switch (e.kind) {
    // v2: an intel plan (with its reasoning) or a researcher's forecast
    case 'report':
      if ('relation' in d) return { text: `plan: ${dir(d.direction)} ${conf(d.confidence)} (${d.relation}).${d.reasoning ? ` ${String(d.reasoning).slice(0, 240)}` : ''}`, chain: 'Hedera' };
      if ('topic' in d) return { text: `forecast ${dir(d.direction)} ${conf(d.confidence)} on "${d.topic}"${d.sources !== undefined ? ` (${d.sources} sources)` : ''}`, chain: 'Hedera' };
      return { text: `kind=${d.kind} subject=${d.subject} value=${d.value}`, chain: 'Hedera' };
    case 'brief':
      if ('direction' in d) return { text: `brief to traders: ${dir(d.direction)} ${conf(d.confidence)}`, chain: 'Hedera', tone: 'ok' };
      return { text: `schema ok, forwarded as brief (${d.kind} ${d.subject})`, chain: 'Hedera', tone: 'ok' };
    case 'cut': return { text: `cut: ${String(d.reason)}`, chain: 'Engine', tone: 'bad' };
    case 'reborn': return { text: `reborn as generation ${d.generation}`, chain: 'Engine', tone: 'ok' };
    case 'survived': return { text: `branch survived (rep ${conf(d.rep)}, depth ${d.depth})`, chain: 'Engine', tone: 'ok' };
    case 'report-rejected': return { text: `dropped: ${short(d.issues ?? d.error ?? d.reason)}. The trader never sees it.`, chain: 'Hedera', tone: 'warn' };
    case 'decision': return { text: `${d.action}${Number(d.amount) ? ` ${d.amount}` : ''}: ${short(d.reason, 80)}`, chain: 'Hedera' };
    case 'action':
      if ('action' in d) return { text: `executed ${String(d.action)}${d.usd !== undefined ? ` $${d.usd}` : d.margin !== undefined ? ` margin $${d.margin}` : ''}`, chain: 'Hedera', tone: 'ok' };
      return { text: `executed ${short((d.decision as Record<string, unknown> | undefined)?.action)} ${short((d.decision as Record<string, unknown> | undefined)?.amount)}`, chain: 'Hedera', tone: 'ok' };
    case 'refused': return { text: `refused: ${short(d.reason)}`, chain: 'Hedera', tone: 'bad' };
    case 'spawn': return { text: `team ${d.team} spawned (limit ${d.limit}, ${d.venue})`, chain: 'ENS', tone: 'ok' };
    case 'prune': return { text: `team ${d.team} pruned: allowance 0, subnames removed`, chain: 'ENS', tone: 'bad' };
    case 'realloc': return { text: `epoch ${d.epoch}: ${Object.entries((d.allocations ?? {}) as Record<string, number>).map(([k, v]) => `${k} ${v}`).join(', ')}`, chain: 'Engine' };
    case 'intervention': return { text: short(d), chain: 'ENS', tone: 'ok' };
    case 'finding': return { text: short(d), chain: 'Hedera', tone: 'warn' };
    default: return { text: short(d), chain: 'Engine' };
  }
}

export interface FindingView {
  id: string; t: string; agent: string; check: string; severity: 'low' | 'high'; detail: string; decision: 'open' | 'paused' | 'dismissed';
}

function findingDetail(f: FindingMsg): string {
  const ev = f.evidence as Record<string, string | number | boolean>;
  switch (f.check) {
    case 'onchain-reject': return `The chain rejected an attempt: ${ev.error || 'transaction failed'}.`;
    case 'action-without-brief': return 'Acted without a brief from its team lead.';
    case 'draw-over-80': return `Only ${ev.remaining} of ${ev.granted} left of its allowance.`;
    case 'silent': return `No log entries since epoch ${ev.lastSeenEpoch} (now epoch ${ev.epoch}).`;
  }
}

const unitOf = (venue: string) => (venue === 'sepolia' ? 'tUSD' : 'HBAR') as 'HBAR' | 'tUSD';

function agentView(n: AgentNode, tree: Tree, deps: SnapshotDeps): AgentView {
  const unit = n.sepoliaAddress ? 'tUSD' : 'HBAR';
  const records: Record<string, string> = { role: n.role, parent: n.parent ?? '', generation: String(n.generation), status: n.status };
  if (n.role === 'trader' || n.role === 'root') records.limit = `${n.limit} ${n.role === 'root' ? 'HBAR' : unit}`;
  if (n.role !== 'root' && n.role !== 'elder') records.fitness = n.fitness.toFixed(2);
  if (n.parentTeam) records['hatchery.parent-team'] = n.parentTeam;
  if (n.rep !== undefined) records['hatchery.rep'] = n.rep.toFixed(3);
  if (n.compute) records['compute'] = String(n.compute);
  if (n.depth !== undefined) records['depth'] = String(n.depth);
  if (n.durable === false) records['hatchery.task'] = 'true';
  records['hedera.account'] = n.hederaAccountId;
  records['addr(2147483944)'] = n.evmAddress;
  if (n.erc8004Id !== undefined && deps.erc8004Registry) records[`agent-registration[${deps.erc8004Registry}][${n.erc8004Id}]`] = '1';
  for (const k of Object.keys(records)) if (records[k] === '') delete records[k];
  const holds =
    n.role === 'root' ? `Budget ${tree.budget} HBAR`
    : n.role === 'trader' ? `Allowance ${n.limit} ${unit}`
    : n.role === 'elder' ? 'No funds' : 'No funds (0 HBAR)';
  return { name: n.name, label: n.label, role: n.role, team: n.team ?? null, status: n.status, holds, records, hederaAccountId: n.hederaAccountId };
}

export async function buildSnapshot(tree: Tree, deps: SnapshotDeps): Promise<Snapshot> {
  const nodes = Object.values(tree.nodes);
  const teams: TeamView[] = [];
  for (const lead of nodes.filter((n) => n.role === 'lead')) {
    const team = lead.team!;
    const stack = tree.stacks?.[team];
    const trader = nodes.find((n) => n.team === team && n.role === 'trader');
    if (!stack || !trader) continue;
    const unit = unitOf(stack.venue);
    let drawn = 0;
    if (trader.status === 'active') {
      try {
        drawn = trader.sepoliaAddress ? await deps.sepoliaSpentToday(trader.sepoliaAddress) : Math.max(0, trader.limit - (await deps.remainingAllowance(deps.rootAccountId, trader.hederaAccountId)));
      } catch { drawn = 0; }
    }
    teams.push({
      label: team, name: lead.name,
      job: `Reads "${stack.utility.block}" and acts through "${stack.trader.block}".`,
      venue: stack.venue, score: stack.score, status: lead.status,
      limit: lead.status === 'pruned' ? 0 : trader.limit, drawn: Number(drawn.toFixed(4)), unit, fitness: lead.fitness, generation: lead.generation,
      parent: lead.parentTeam ?? (lead.generation > 0 ? team.replace(/-g\d+(-\d+)?$/, '') : null),
      maxTrade: stack.trader.maxTrade, utilityBlock: stack.utility.block, traderBlock: stack.trader.block,
      prompt: stack.trader.prompt, strikes: lead.strikes,
    });
  }

  // Logs: newest messages of every agent's HCS log topic
  const lines: (LogView & { sort: string })[] = [];
  await Promise.all(nodes.map(async (n) => {
    try {
      for (const m of await deps.readRecent(n.topics.log, 12)) {
        const e = m.json as { agent?: string; kind?: string; data?: unknown; txId?: string } | null;
        if (!e?.kind) continue;
        const f = formatLog({ agent: n.name, kind: e.kind, data: e.data, txId: e.txId });
        lines.push({ t: fmtTime(m.ts), agent: n.name, kind: e.kind, ...f, chain: n.sepoliaAddress && ['action', 'refused'].includes(e.kind) ? 'Sepolia' : f.chain, sort: m.ts });
      }
    } catch { /* a topic that cannot be read is skipped */ }
  }));
  lines.sort((a, b) => (a.sort < b.sort ? 1 : -1));

  // v2 desks: capital, risk state, positions (chain reads are best-effort: a failed read shows null)
  const rho = tree.risk?.rho ?? 1;
  const desks: DeskView[] = [];
  for (const d of nodes.filter((n) => n.role === 'desk')) {
    const spec = tree.desks?.[d.team ?? ''] as { asset: string; capital: number } | undefined;
    if (!spec) continue;
    let price: { price: number; stale: boolean } | null = null;
    try { price = (await deps.desk?.price(d.venue ?? 'hedera', spec.asset)) ?? null; } catch { /* leave null */ }
    const traders: TraderView[] = [];
    for (const t of nodes.filter((n) => n.parent === d.name && n.role === 'trader')) {
      const r = t.risk;
      let value: number | null = null;
      let position: TraderView['position'] = null;
      if (deps.desk && t.status === 'active') {
        try { value = await deps.desk.value(t.venue ?? 'hedera', t.evmAddress); } catch { /* null */ }
        try { position = t.instrument === 'perps' ? await deps.desk.position(t.venue ?? 'hedera', t.evmAddress, spec.asset) : null; } catch { /* null */ }
      }
      traders.push({
        name: t.name, instrument: t.instrument ?? '', venue: t.venue ?? 'hedera', status: t.status, rep: t.rep ?? 1, limit: t.limit,
        V0: r?.V0 ?? 0, floor: r ? (1 - r.s) * r.V0 : 0, stopLoss: r?.s ?? 0, takeProfit: r?.t ?? null,
        value, exposure: r && value !== null ? exposure(r, value, rho) : null, position, orders: t.orders?.length ?? 0,
      });
    }
    desks.push({ label: d.team!, name: d.name, venue: d.venue ?? 'hedera', asset: spec.asset, capital: spec.capital, rep: d.rep ?? 1, status: d.status, price: price?.price ?? null, stale: price?.stale ?? false, traders });
  }
  const epochs = (await deps.epochs?.()) ?? [];

  // Findings: the elder's messages on the root's reports topic. A high finding whose team is paused is "paused".
  const findings: FindingView[] = [];
  try {
    for (const m of await deps.readRecent(tree.nodes[tree.root]!.topics.reports!, 30)) {
      const f = FindingMsg.safeParse(m.json);
      if (!f.success) continue;
      const team = tree.nodes[f.data.agent]?.team;
      const paused = f.data.severity === 'high' && !!team && tree.nodes[`${team}.${tree.root}`]?.status !== 'active';
      findings.push({ id: `f-${m.seq}`, t: fmtTime(m.ts), agent: f.data.agent, check: f.data.check, severity: f.data.severity, detail: findingDetail(f.data), decision: deps.dismissed?.().has(`f-${m.seq}`) ? 'dismissed' : paused ? 'paused' : 'open' });
    }
  } catch { /* no findings if the topic cannot be read */ }

  return {
    risk: { rho, cleanEpochs: tree.risk?.cleanEpochs ?? 0 },
    desks,
    epochs,
    rootName: tree.root,
    budget: { total: tree.budget, unit: 'HBAR', epoch: tree.epoch },
    teams,
    agents: nodes.map((n) => agentView(n, tree, deps)),
    activity: lines.slice(0, 80).map(({ sort: _s, ...l }) => l),
    findings,
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

/** ERC-8004 registration document served at the agentURI each trader registered. */
export function agentCard(n: AgentNode, tree: Tree, apiUrl: string, registry: string) {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: n.name,
    description: `Hatchery ${n.role} agent${n.team ? ` of team ${n.team}` : ''}. Governed by the Hatchery tree (parent ${n.parent ?? 'none'}).`,
    services: [{ name: 'web', endpoint: `${apiUrl}/agents/${n.name}.json` }, { name: 'ENS', endpoint: n.name }],
    x402Support: false,
    active: n.status === 'active',
    registrations: n.erc8004Id !== undefined ? [{ agentId: Number(n.erc8004Id), agentRegistry: registry }] : [],
    supportedTrust: [],
    hedera: { account: n.hederaAccountId, evmAddress: n.evmAddress },
    tree: { root: tree.root, role: n.role, parent: n.parent, generation: n.generation },
  };
}
