import type { Llm } from '../llm/client';

export interface DebateResult {
  direction: -1 | 1;
  confidence: number;
  bull: string;
  bear: string;
}

/** Two sides argue one question and a judge decides (three model calls). Arguments are returned for the journal only. */
export async function runDebate(llm: Llm, question: string, context: string): Promise<DebateResult | null> {
  try {
    const ask = (side: 'bull' | 'bear', other?: string) =>
      llm.chat([
        { role: 'system', content: `You argue the ${side.toUpperCase()} side of a short-term crypto price question in under 80 words. Use only the context given.` },
        { role: 'user', content: JSON.stringify({ question, context, opponent: other ?? null }) },
      ]);
    const bull = await ask('bull');
    const bear = await ask('bear', bull);
    const text = await llm.chat([
      { role: 'system', content: 'You judge a debate. Reply with JSON only: {"direction": 1 or -1 (1 = price up this epoch), "confidence": number 0..1}.' },
      { role: 'user', content: JSON.stringify({ question, bull, bear }) },
    ]);
    const j = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { direction?: number; confidence?: number };
    if ((j.direction !== 1 && j.direction !== -1) || typeof j.confidence !== 'number' || !Number.isFinite(j.confidence)) return null;
    return { direction: j.direction, confidence: Math.min(1, Math.max(0, j.confidence)), bull, bear };
  } catch {
    return null;
  }
}
