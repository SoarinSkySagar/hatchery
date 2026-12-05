import { Decision } from '../messages/schema';
import type { Report } from '../messages/schema';

export interface Provider {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface DecideInput {
  brief: Report;
  state: unknown;
  genome: Record<string, number>;
  prompt: string;
  maxTrade: number;
  remaining: number;
  actions: string[];
}

export const NO_ACTION: Decision = { action: 'none', amount: 0, reason: 'invalid-llm-output' };

const SYSTEM = `You are a trading agent inside a governed team. You receive one validated brief (numbers only) and must answer with ONE JSON object:
{"action": "<one of the allowed actions or none>", "amount": <number, HBAR>, "direction": "buy"|"sell" (optional), "reason": "<max 200 chars>"}
Rules: amount must not exceed maxTrade or remaining. If unsure, answer {"action":"none","amount":0,"reason":"..."}. Output JSON only.`;

type FetchLike = typeof fetch;

export interface LlmLimits { minGapMs: number; maxConcurrent: number }

export function createLlm(primary: Provider, fallback?: Provider, fetchImpl: FetchLike = fetch, limits: LlmLimits = { minGapMs: 0, maxConcurrent: 64 }) {
  // Shared by every agent in the process: spaces call starts apart and caps calls in flight, so many desks do not trip free-tier limits.
  let nextStart = 0;
  let active = 0;
  const waiting: (() => void)[] = [];
  async function slot<T>(f: () => Promise<T>): Promise<T> {
    while (active >= limits.maxConcurrent) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      const wait = Math.max(0, nextStart - Date.now());
      nextStart = Math.max(Date.now(), nextStart) + limits.minGapMs;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return await f();
    } finally {
      active--;
      waiting.shift()?.();
    }
  }
  async function call(p: Provider, messages: { role: string; content: string }[]): Promise<string> {
    const res = await slot(() => fetchImpl(`${p.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` },
      body: JSON.stringify({ model: p.model, messages, response_format: { type: 'json_object' }, temperature: 0.2 }),
      signal: AbortSignal.timeout(30000),
    }));
    if (!res.ok) throw new Error(`llm ${res.status}`);
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = j.choices?.[0]?.message?.content;
    if (!text) throw new Error('llm empty');
    return text;
  }

  /** Try the primary (twice, for transient errors), then the fallback provider. */
  async function chat(messages: { role: string; content: string }[]): Promise<string> {
    const order = [primary, primary, ...(fallback ? [fallback] : [])];
    let last: unknown;
    for (const p of order) {
      try {
        return await call(p, messages);
      } catch (e) {
        last = e;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    throw last;
  }

  return {
    chat,
    /** Any failure (network, parse, schema) becomes "do nothing": the LLM can never cause an action by erring. */
    async decide(input: DecideInput): Promise<Decision> {
      try {
        const text = await chat([
          { role: 'system', content: SYSTEM },
          { role: 'user', content: JSON.stringify({ instructions: input.prompt, brief: input.brief, state: input.state, genome: input.genome, maxTrade: input.maxTrade, remaining: input.remaining, allowedActions: input.actions }) },
        ]);
        const json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
        const d = Decision.safeParse(json);
        return d.success ? d.data : NO_ACTION;
      } catch {
        return NO_ACTION;
      }
    },
  };
}

export type Llm = ReturnType<typeof createLlm>;
