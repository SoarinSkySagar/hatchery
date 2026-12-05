import { parse } from 'yaml';
import { z } from 'zod';

const label = z.string().regex(/^[a-z0-9-]{1,32}$/, 'desk label must be 1-32 chars of a-z, 0-9 or -');
const query = z.string().regex(/^[A-Za-z0-9 .-]{2,48}$/);

/** A selectable job: the desk the user switches on (spec 5, 11). */
export const DeskSpec = z
  .object({
    desk: label,
    venue: z.enum(['hedera', 'sepolia']),
    asset: z.enum(['ETH', 'HBAR']),
    /** Capital in USD (tUSD) split equally over the desk's traders. */
    capital: z.number().positive().finite(),
    risk: z
      .object({
        s: z.number().gt(0).lt(1),
        t: z.number().positive().optional(),
        mBase: z.number().positive(),
        mLoss: z.number().positive(),
        mRisk: z.number().positive(),
        k: z.number().min(0).max(1),
      })
      .strict(),
    intel: z
      .object({
        sources: z.array(z.enum(['news', 'social', 'smart'])).min(1),
        /** Ignored since tree evolution (no depth limit; compute bounds growth). Kept so old desk files load. */
        maxDepth: z.number().int().min(1).optional(),
        fanout: z.number().int().min(1).max(3),
        debate: z.boolean(),
        /** Experiment switch: show researchers the price and 24 h move (market data, not a forecast). */
        priceContext: z.boolean().default(false),
        queries: z.array(query).min(1).max(5),
      })
      .strict(),
    trading: z.object({ minConfidence: z.number().min(0.4).max(0.9).default(0.55) }).strict().default({}),
    instruments: z.array(z.enum(['spot', 'perps', 'buyer'])).min(1),
  })
  .strict()
  .refine((d) => !(d.venue === 'sepolia' && d.instruments.includes('perps')), { message: 'perps are only available on hedera', path: ['instruments'] })
  .refine((d) => d.venue === 'hedera' || d.asset === 'ETH', { message: 'a sepolia desk trades ETH', path: ['asset'] })
  .refine((d) => new Set(d.instruments).size === d.instruments.length, { message: 'instruments must be unique', path: ['instruments'] });
export type DeskSpec = z.infer<typeof DeskSpec>;

export function loadDesk(text: string): DeskSpec {
  return DeskSpec.parse(parse(text));
}
