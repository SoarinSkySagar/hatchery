import type { Llm } from '../llm/client';
import type { Forecast } from '../messages/schema';
import { mergeForecasts } from './merge';

/**
 * The desk's planning step (docs/superpowers/specs/2026-12-06-smart-money-design.md): one model call relates what the
 * winning traders do (smart money) to what the news group found, and gives the desk's direction and confidence. The
 * engine decides agreement itself and clamps the model: on conflict at most 0.5, never above the most confident group.
 * The model sees topics and numbers only, never headlines. Any failure falls back to the reputation-weighted merge.
 */
export interface PlanGroups {
  smart: Forecast | null;
  news: { topic: string; direction: number; confidence: number; rep: number }[];
  newsMerged: Forecast | null;
  outside: Forecast | null;
  /** Weight of each group in the fallback merge (the sum of its members' weights); default 1, 1, 0.5. */
  weights?: { smart: number; news: number; outside: number };
}
export interface Plan {
  direction: 1 | -1;
  confidence: number;
  relation: 'agree' | 'conflict' | 'one-sided';
  reasoning: string;
  fallback: boolean;
}

const SYSTEM = `You are the planning step of a crypto trading desk. You get two groups of findings for one asset over the next few minutes:
"smartMoney" is what the currently most profitable traders hold and trade in it; "news" are your own researchers' calls with their topics.
Relate them: which news topics could explain what the winning traders are doing, and do they agree? Then decide.
Reply with JSON only: {"direction": 1 or -1, "confidence": 0..1, "relation": "agree" | "conflict" | "one-sided", "reasoning": "<= 400 chars"}.`;

const dc = (f: Forecast | null) => (f ? { direction: f.direction, confidence: Math.round(f.confidence * 1000) / 1000 } : null);

export async function planDecision(llm: Llm, asset: 'ETH' | 'HBAR', g: PlanGroups): Promise<Plan | null> {
  const present = [g.smart, g.newsMerged, g.outside].filter((f): f is Forecast => !!f);
  if (present.length === 0) return null;
  const relation: Plan['relation'] = g.smart && g.newsMerged ? (g.smart.direction === g.newsMerged.direction ? 'agree' : 'conflict') : 'one-sided';
  const maxConf = Math.max(...present.map((f) => f.confidence));
  try {
    const text = await llm.chat([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify({ asset, smartMoney: dc(g.smart), news: g.news.map((n) => ({ topic: n.topic, direction: n.direction, confidence: Math.round(n.confidence * 1000) / 1000, reputation: Math.round(n.rep * 100) / 100 })), newsOverall: dc(g.newsMerged), outsidePeers: dc(g.outside) }) },
    ]);
    const p = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { direction?: unknown; confidence?: unknown; reasoning?: unknown };
    if ((p.direction !== 1 && p.direction !== -1) || typeof p.confidence !== 'number' || !(p.confidence >= 0 && p.confidence <= 1)) throw new Error('bad plan');
    // when every group points the same way the model may weigh them, not reverse them
    const dirs = new Set(present.map((f) => f.direction));
    if (relation !== 'conflict' && dirs.size === 1 && !dirs.has(p.direction)) throw new Error('plan reverses the groups');
    let confidence = Math.min(p.confidence, maxConf);
    if (relation === 'conflict') confidence = Math.min(confidence, 0.5);
    return { direction: p.direction, confidence, relation, reasoning: typeof p.reasoning === 'string' ? p.reasoning.slice(0, 400) : '', fallback: false };
  } catch {
    const w = g.weights ?? { smart: 1, news: 1, outside: 0.5 };
    const m = mergeForecasts([
      ...(g.smart ? [{ f: g.smart, rep: w.smart }] : []),
      ...(g.newsMerged ? [{ f: g.newsMerged, rep: w.news }] : []),
      ...(g.outside ? [{ f: g.outside, rep: w.outside }] : []),
    ]);
    return m ? { direction: m.direction, confidence: m.confidence, relation, reasoning: '', fallback: true } : null;
  }
}
