import type { Role } from './types';

export interface RoleInfo {
  role: Role;
  title: string;
  pattern: string;
  holds: string;
  can: string[];
  cannot: string[];
  enforced: { chain: 'ENS' | 'Hedera' | 'Uniswap'; how: string }[];
}

export const ROLE_INFO: Record<Role, RoleInfo> = {
  root: {
    role: 'root',
    title: 'Root agent',
    pattern: 'you.hatchery.eth',
    holds: 'The budget, and the keys to every child account.',
    can: [
      'Set each trader’s limit and move budget between teams',
      'Pause, command, sweep and prune any descendant',
      'Edit its children’s ENS records and the fleet registry',
    ],
    cannot: ['Act without a log line: every move is written to Hedera HCS'],
    enforced: [
      { chain: 'Hedera', how: 'Owns the allowances. Children’s keys are a threshold-1 list of the child and the root.' },
      { chain: 'ENS', how: 'Owns every child subname and its records.' },
      { chain: 'Uniswap', how: 'Owner of the FleetRegistry the hook reads.' },
    ],
  },
  elder: {
    role: 'elder',
    title: 'Elder',
    pattern: 'elder.you.hatchery.eth',
    holds: 'Nothing. No allowance and no budget share to compete for.',
    can: [
      'Read every team’s log, balances and hook events',
      'Post findings to the root’s reports topic',
    ],
    cannot: [
      'Trade, or post commands to anyone',
      'Edit records or change any limit',
    ],
    enforced: [
      { chain: 'Hedera', how: 'Submit key on the reports topic only. No allowance granted.' },
      { chain: 'Uniswap', how: 'Never registered, so any swap attempt reverts NotActive.' },
    ],
  },
  lead: {
    role: 'lead',
    title: 'Team lead',
    pattern: 'news-desk.you.hatchery.eth',
    holds: 'Nothing. It parents the two agents below it.',
    can: [
      'Validate each utility report against a strict schema',
      'Forward clean reports as briefs on the team’s commands topic',
      'Drop malformed reports and log the rejection',
    ],
    cannot: ['Trade, or hold a spending allowance'],
    enforced: [
      { chain: 'Hedera', how: 'Sole submit key on the team’s commands topic.' },
      { chain: 'ENS', how: 'Owns the two subnames beneath it.' },
    ],
  },
  utility: {
    role: 'utility',
    title: 'Utility agent',
    pattern: 'news.news-desk.you.hatchery.eth',
    holds: 'No funds. Its Hedera account holds 0 HBAR.',
    can: [
      'Fetch news, prices or any HTTP source you point it at',
      'Post structured reports to the team’s reports topic',
    ],
    cannot: [
      'Trade, draw an allowance, or issue commands',
      'Send raw web text to anyone with money',
    ],
    enforced: [
      { chain: 'Hedera', how: 'May post to reports only. Nothing in its account to steal.' },
      { chain: 'Uniswap', how: 'Never in the fleet registry, so swaps revert.' },
    ],
  },
  trader: {
    role: 'trader',
    title: 'Trading agent',
    pattern: 'trader.news-desk.you.hatchery.eth',
    holds: 'An allowance, not a balance. Hedera caps the total it can draw.',
    can: [
      'Act only on briefs and commands from its own team lead',
      'Draw up to its allowance, and trade within the per-swap cap',
    ],
    cannot: [
      'Read raw web content or anything on the commons channel as an order',
      'Exceed its allowance, or trade after it is paused or pruned',
    ],
    enforced: [
      { chain: 'Hedera', how: 'HIP-336 HBAR allowance. Over-draw fails with AMOUNT_EXCEEDS_ALLOWANCE.' },
      { chain: 'Uniswap', how: 'FleetGuard beforeSwap: registered, active, under per-swap and per-day caps.' },
      { chain: 'ENS', how: 'Limit and status published as records so anyone can check.' },
    ],
  },
  warden: {
    role: 'warden', title: 'Warden', pattern: 'warden.you.hatchery.eth',
    holds: 'Nothing. It never spends.',
    can: ['Enforce every trader’s stop-loss and take-profit', 'Close a stopped trader: positions first, then funds and access', 'Lower the whole tree’s risk factor after a stop-out'],
    cannot: ['Open positions or move money for profit', 'Skip the order: positions are closed before anything else'],
    enforced: [{ chain: 'Hedera', how: 'Allowance set to 0 and the venue registry entry deactivated.' }, { chain: 'ENS', how: 'Status record set to stopped.' }],
  },
  notary: {
    role: 'notary', title: 'Notary', pattern: 'notary.you.hatchery.eth',
    holds: 'Nothing.',
    can: ['Hash every decision of an epoch into a Merkle tree', 'Anchor the root on Hedera and in ENS (hatchery.merkle)'],
    cannot: ['Change or delete a journal entry', 'Act on any decision it records'],
    enforced: [{ chain: 'Hedera', how: 'The sealed root is a message on the root log topic.' }, { chain: 'ENS', how: 'The latest epoch and root sit in the hatchery.merkle record.' }],
  },
  embassy: {
    role: 'embassy', title: 'Embassy', pattern: 'embassy.you.hatchery.eth',
    holds: 'Nothing. Its gate, scout and purse each have one narrow job.',
    can: ['Be the only door to other agents', 'Publish how to reach us (A2A, MCP, HCS-10, payment preferences)'],
    cannot: ['Pass outside text to an agent that holds money', 'Give outside agents any control over the tree'],
    enforced: [{ chain: 'ENS', how: 'Discovery records on the embassy name.' }, { chain: 'Hedera', how: 'Inbound and outbound topics with submit keys.' }],
  },
  gate: {
    role: 'gate', title: 'Gate', pattern: 'gate.embassy.you.hatchery.eth',
    holds: 'Nothing.',
    can: ['Answer a fixed list of requests: signals, order list, quotes', 'Check payments before it answers'],
    cannot: ['Act on free text', 'Reach research or trading agents'],
    enforced: [{ chain: 'Hedera', how: 'Payments verified on the mirror node before any answer.' }],
  },
  scout: {
    role: 'scout', title: 'Scout', pattern: 'scout.embassy.you.hatchery.eth',
    holds: 'Nothing.',
    can: ['Find other agents and read their offers'],
    cannot: ['Pay anyone', 'Trade'],
    enforced: [{ chain: 'ENS', how: 'Reads other agents’ records and registry entries.' }],
  },
  purse: {
    role: 'purse', title: 'Purse', pattern: 'purse.embassy.you.hatchery.eth',
    holds: 'A small allowance for outside invoices.',
    can: ['Pay fixed-price invoices from allowlisted sellers'],
    cannot: ['Read outside text', 'Spend above its allowance'],
    enforced: [{ chain: 'Hedera', how: 'HBAR allowance from the root.' }],
  },
  desk: {
    role: 'desk', title: 'Desk', pattern: 'hbar-desk.you.hatchery.eth',
    holds: 'Nothing. Its traders hold the capital.',
    can: ['Turn the research brief into commands for its traders', 'Split its capital among traders by reputation'],
    cannot: ['Trade itself', 'Pass unchecked research to a trader: only schema-valid forecasts become briefs'],
    enforced: [{ chain: 'Hedera', how: 'Commands topic only the desk may write; traders obey nothing else.' }],
  },
  intel: {
    role: 'intel', title: 'Intel', pattern: 'intel.hbar-desk.you.hatchery.eth',
    holds: 'Nothing. It spends model calls, not money.',
    can: ['Merge its researchers’ forecasts weighted by reputation', 'Let news and social compare notes on the peers topic'],
    cannot: ['Command a trader', 'Hold or move money'],
    enforced: [{ chain: 'Hedera', how: 'Reports and peers topics with submit keys held by its researchers.' }],
  },
  researcher: {
    role: 'researcher', title: 'Researcher', pattern: 'news.intel.hbar-desk.you.hatchery.eth',
    holds: 'Nothing. A budget of model calls, split by reputation.',
    can: ['Read one source (news or social)', 'Split a topic into sub-researchers, within the depth and fan-out limits', 'Open a debate between a bull and a bear'],
    cannot: ['Hold money', 'Send raw text anywhere: only a numeric forecast and hashes leave'],
    enforced: [{ chain: 'ENS', how: 'Reputation published in hatchery.rep.' }],
  },
  debater: {
    role: 'debater', title: 'Debater', pattern: 'bull-….news.intel.hbar-desk.you.hatchery.eth',
    holds: 'Nothing. It lives inside its researcher for one question.',
    can: ['Argue one side of one question'],
    cannot: ['Speak outside its host', 'Decide: the host judges'],
    enforced: [{ chain: 'Hedera', how: 'Signed for by its durable host; its words are only in the journal.' }],
  },
};

export interface RuleRow {
  rule: string;
  detail: string;
  hedera: string;
  ens: string;
  uniswap: string;
}

export const RULES: RuleRow[] = [
  {
    rule: 'Parents control children',
    detail: 'Limits, pauses, commands, record edits, sweeps and pruning flow downward.',
    hedera: 'Child key is a threshold-1 list of [child, parent]; parent sets the child’s allowance.',
    ens: 'Parent owns the child subname and its records.',
    uniswap: 'Root key owns the fleet registry.',
  },
  {
    rule: 'Children never control parents',
    detail: 'A child holds no key to its parent’s name, account, topics or registry.',
    hedera: 'Commands topic accepts only the parent’s key.',
    ens: 'Child owns nothing above itself.',
    uniswap: 'A child cannot call setAgent.',
  },
  {
    rule: 'Siblings watch, never steer',
    detail: 'Siblings may read each other’s public logs. They report to the parent and the parent decides.',
    hedera: 'Each log topic accepts only its own agent. Reports flow up, never sideways.',
    ens: 'Records for an agent are writable only by it and its parent.',
    uniswap: 'Registry entries are per agent; no agent can edit another’s.',
  },
  {
    rule: 'The elder watches, holds nothing',
    detail: 'One child with no money reads every team and reports to the root. Siblings can still report to the root directly.',
    hedera: 'Submit key on the reports topic. No allowance.',
    ens: 'A normal subname with role=elder.',
    uniswap: 'Not registered, so it cannot trade even by mistake.',
  },
  {
    rule: 'Cousins may talk, talk is never an order',
    detail: 'Cross-branch chatter is allowed on a public commons channel. It is information only.',
    hedera: 'Open commons topic. Traders accept input only from their parent’s commands topic.',
    ens: 'Names and records are public; reading them grants no authority.',
    uniswap: 'Hook identifies the agent by registry entry, not by who it talked to.',
  },
];

export interface TopicRow {
  topic: string;
  who: string;
  readers: string;
  why: string;
}

export const TOPICS: TopicRow[] = [
  { topic: '<parent>/commands', who: 'The parent only', readers: 'Its children', why: 'Direct control: pause, new limit, exit, briefs.' },
  { topic: '<parent>/reports', who: 'Any of that parent’s children', readers: 'The parent', why: 'Reporting up: reports, findings, concerns.' },
  { topic: '<agent>/log', who: 'That agent only', readers: 'Everyone', why: 'Public decision and action trail.' },
  { topic: 'commons', who: 'Anyone', readers: 'Everyone', why: 'Cousin chat. Information only.' },
];

export const STACK_YAML = `team: newsdesk
utility:
  block: news-api
  every: 5m
trader:
  block: saucerswap-swap
  params: { pairs: [HBAR/USDC] }
  maxTrade: 50
  prompt: "Buy on strongly positive news, cut losses at -5%"
limit: 150
venue: hedera
score: pnl
genome: { lookback: 12, risk: 0.4 }`;

export const BLOCKS = {
  utility: [
    { id: 'price-feed', label: 'Price feed', hint: 'Spot prices for HBAR and ETH from a free public API.' },
    { id: 'news-api', label: 'News API', hint: 'Headlines reduced to one sentiment number. Text never leaves the agent.' },
    { id: 'lend-health', label: 'Lending health', hint: 'Reads a lending position’s health factor.' },
    { id: 'http', label: 'Any HTTP source', hint: 'Safe to point anywhere: utility agents hold no money.' },
  ],
  trader: [
    { id: 'collateral-topup', label: 'Collateral top-up', hint: 'Deposits into a lending position (Hedera).' },
    { id: 'saucerswap-swap', label: 'SaucerSwap swap', hint: 'Swaps on SaucerSwap (Hedera).' },
    { id: 'uniswap-swap', label: 'Uniswap v4 swap', hint: 'Swaps through the guarded pool (Sepolia).' },
  ],
} as const;
