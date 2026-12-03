import { z } from 'zod';

const blockId = z.string().regex(/^[a-z0-9-]{1,32}$/);

/** A team, described as data. Block ids are checked against a BlockRegistry in loadStack. */
export const Stack = z
  .object({
    team: z.string().regex(/^[a-z0-9-]{1,32}$/, 'team label must be 1-32 chars of a-z, 0-9 or -'),
    utility: z.object({ block: blockId, every: z.string().regex(/^\d+(s|m|h)$/), params: z.record(z.unknown()).default({}) }).strict(),
    trader: z
      .object({
        block: blockId,
        params: z.record(z.unknown()).default({}),
        prompt: z.string().max(2000),
        maxTrade: z.number().positive().finite(),
      })
      .strict(),
    limit: z.number().positive().finite(),
    venue: z.enum(['hedera', 'sepolia']),
    score: blockId,
    genome: z.record(z.number().finite()).default({}),
    /** Optional [min, max] per genome parameter, used when breeding mutated children. */
    genomeBounds: z.record(z.tuple([z.number().finite(), z.number().finite()])).default({}),
  })
  .strict()
  .refine((s) => s.trader.maxTrade <= s.limit, { message: 'trader.maxTrade must not exceed limit', path: ['trader', 'maxTrade'] });
export type Stack = z.infer<typeof Stack>;
