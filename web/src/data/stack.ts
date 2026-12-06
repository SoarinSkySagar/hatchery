import type { Team, Venue } from './types';
import type { Template } from './templates';

export interface StackDraft {
  team: string;
  utilityBlock: string;
  every: string;
  traderBlock: string;
  maxTrade: number;
  prompt: string;
  limit: number;
  venue: Venue;
  score: 'pnl' | 'health';
}

export function slug(input: string) {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'my-team'
  );
}

/** The stack of a team in a tree, or of a builder template. */
export function draftFromTeam(t: Team | Template): StackDraft {
  return {
    team: t.label,
    utilityBlock: t.utilityBlock,
    every: '5m',
    traderBlock: t.traderBlock,
    maxTrade: t.maxTrade,
    prompt: t.prompt,
    limit: t.limit,
    venue: t.venue,
    score: t.score,
  };
}

export const BLANK_DRAFT: StackDraft = {
  team: 'my-team',
  utilityBlock: 'news-api',
  every: '5m',
  traderBlock: 'saucerswap-swap',
  maxTrade: 40,
  prompt: 'Describe how this trader should decide.',
  limit: 100,
  venue: 'hedera',
  score: 'pnl',
};

export function draftToYaml(d: StackDraft) {
  return `team: ${d.team}
utility:
  block: ${d.utilityBlock}
  every: ${d.every}
trader:
  block: ${d.traderBlock}
  maxTrade: ${d.maxTrade}
  prompt: ${JSON.stringify(d.prompt)}
limit: ${d.limit}
venue: ${d.venue}
score: ${d.score}`;
}
