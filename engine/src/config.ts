import { z } from 'zod';

const hex = z.string().regex(/^0x[0-9a-fA-F]+$/);

export const envSchema = z.object({
  HEDERA_OPERATOR_ID: z.string().regex(/^\d+\.\d+\.\d+$/),
  HEDERA_OPERATOR_KEY: hex,
  SEPOLIA_RPC_URL: z.string().url(),
  SEPOLIA_ROOT_KEY: hex,
  ENS_PARENT_NAME: z.string().min(3),
  LLM_BASE_URL: z.string().url(),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  LLM_FALLBACK_BASE_URL: z.string().url().optional(),
  LLM_FALLBACK_API_KEY: z.string().optional(),
  LLM_FALLBACK_MODEL: z.string().optional(),
  API_URL: z.string().url().default('http://localhost:8787'),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return envSchema.parse(env);
}
