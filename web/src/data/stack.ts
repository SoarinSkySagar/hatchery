import { ROOT_NAME, TEAMS } from './demo';
import type { Team, Venue } from './demo';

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

export function draftFromTeam(t: Team): StackDraft {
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

/** A team that was "just spawned" from the builder (the redirect target). */
export function freshTeam(label: string): Team {
  return {
    label,
    name: `${label}.${ROOT_NAME}`,
    job: 'Just spawned from the builder. Waiting for its first epoch.',
    venue: 'hedera',
    score: 'pnl',
    status: 'active',
    limit: 100,
    drawn: 0,
    unit: 'HBAR',
    fitness: 0,
    generation: 1,
    parent: null,
    maxTrade: 40,
    utilityBlock: 'news-api',
    traderBlock: 'saucerswap-swap',
    prompt: 'Describe how this trader should decide.',
    strikes: 0,
  };
}

export function findTeam(label: string): Team {
  return TEAMS.find((t) => t.label === label) ?? freshTeam(label);
}
