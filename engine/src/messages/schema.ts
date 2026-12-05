import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9-]{1,32}$/);
const finite = z.number().finite();

/**
 * Utility agents emit only this. No free-text fields: raw web text must never reach an agent with money.
 * `data` is limited to a flat map of short ids to numbers.
 */
export const Report = z
  .object({
    kind: id,
    subject: z.string().regex(/^[A-Za-z0-9._:/-]{1,64}$/),
    value: finite,
    sentiment: z.number().min(-1).max(1).optional(),
    confidence: z.number().min(0).max(1),
    sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
    ts: z.number().int().nonnegative(),
    data: z.record(id, finite).optional(),
  })
  .strict();
export type Report = z.infer<typeof Report>;

export const Command = z
  .object({
    type: z.enum(['brief', 'pause', 'resume', 'set-limit', 'exit']),
    payload: z.unknown(),
    epoch: z.number().int().nonnegative(),
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type Command = z.infer<typeof Command>;

/** A trader decision. `action` ids are defined by trader blocks; 'none' is always valid. */
export const Decision = z
  .object({
    action: id,
    amount: finite.nonnegative(),
    direction: z.enum(['buy', 'sell']).optional(),
    reason: z.string().max(200),
  })
  .strict();
export type Decision = z.infer<typeof Decision>;

export const LOG_KINDS = [
  'decision', 'action', 'refused', 'report', 'report-rejected', 'brief',
  'spawn', 'prune', 'realloc', 'finding', 'intervention',
  // tree evolution
  'cut', 'reborn', 'survived',
] as const;

export const LogEntry = z
  .object({
    agent: z.string().min(1),
    kind: z.enum(LOG_KINDS),
    data: z.unknown(),
    txId: z.string().optional(),
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type LogEntry = z.infer<typeof LogEntry>;

export const FINDING_CHECKS = ['action-without-brief', 'draw-over-80', 'silent', 'onchain-reject'] as const;

/** What the elder posts to the root's `reports` topic. Strict, like every other message. */
export const FindingMsg = z
  .object({
    kind: z.literal('finding'),
    agent: z.string().min(1).max(128),
    check: z.enum(FINDING_CHECKS),
    severity: z.enum(['low', 'high']),
    evidence: z.record(z.union([z.string().max(160), z.number().finite(), z.boolean()])),
    epoch: z.number().int().nonnegative(),
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type FindingMsg = z.infer<typeof FindingMsg>;

/**
 * A researcher's or debate's call on one asset for the next epoch. Numbers and short ids only: the raw text it was
 * derived from stays inside the research branch and is represented by hashes.
 */
export const Forecast = z
  .object({
    kind: z.literal('forecast'),
    asset: z.enum(['ETH', 'HBAR']),
    direction: z.union([z.literal(-1), z.literal(1)]),
    confidence: z.number().min(0).max(1),
    horizon: z.literal('epoch'),
    topic: z.string().regex(/^[a-z0-9 -]{1,48}$/),
    sourceHashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(10),
    by: z.string().min(1).max(512), // branches have no depth limit, so names grow
    epoch: z.number().int().nonnegative(),
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type Forecast = z.infer<typeof Forecast>;

// ---- Embassy purchase flow (scout -> embassy -> purse -> scout). Numbers and ids only: outside text never passes. ----
const peerId = z.string().regex(/^[a-z0-9-]{1,32}$/);
const accountId = z.string().regex(/^0\.0\.\d{1,10}$/);
const nonce = z.string().regex(/^[a-z0-9]{12}$/);
const txId = z.string().regex(/^0\.0\.\d{1,10}@\d{9,10}\.\d{1,9}$/);

/** The embassy tells its children what to do (children never tell each other). */
export const EmbassyCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fetch-offer'), peer: peerId }).strict(),
  z.object({ kind: z.literal('pay'), peer: peerId, payTo: accountId, tinybars: z.number().int().positive().max(1e12), memo: nonce }).strict(),
  z.object({ kind: z.literal('collect'), peer: peerId, txId, memo: nonce }).strict(),
]);
export type EmbassyCommand = z.infer<typeof EmbassyCommand>;

/** What the scout and the purse report back up to the embassy. */
export const EmbassyReport = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('offer'), peer: peerId, payTo: accountId, tinybars: z.number().int().positive().max(1e12), memo: nonce }).strict(),
  z.object({ kind: z.literal('paid'), peer: peerId, txId, memo: nonce }).strict(),
  z.object({ kind: z.literal('outside-forecast'), peer: peerId, forecast: Forecast }).strict(),
  z.object({ kind: z.literal('purchase-failed'), peer: peerId, step: z.enum(['offer', 'pay', 'collect']), reason: z.string().regex(/^[a-z0-9 -]{1,48}$/) }).strict(),
]);
export type EmbassyReport = z.infer<typeof EmbassyReport>;
