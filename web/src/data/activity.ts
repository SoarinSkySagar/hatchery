import type { LogLine, Role } from './types';

/**
 * Whether a log line is worth showing by default. Kept: trades and actions, briefs, the intel's plan, desk start,
 * pause and resume (and other owner interventions), epochs (realloc), evolution (cut, reborn, survived), spawns and
 * prunes, refusals and high-severity findings. Hidden behind "Show all": "decision: none" (a trader not confident
 * enough, the usual case), researchers' routine forecasts, dropped reports and low findings.
 */
export function isMeaningful(l: LogLine, roleOf: (agent: string) => Role | undefined): boolean {
  switch (l.kind) {
    case 'action':
    case 'brief':
    case 'intervention':
    case 'realloc':
    case 'spawn':
    case 'prune':
    case 'refused':
      return true;
    case 'decision':
      return !/^none\b/.test(l.text.trim());
    case 'report':
      return roleOf(l.agent) === 'intel';
    case 'finding':
      return /"severity":"high"|\bhigh\b/.test(l.text);
    default: {
      const k = l.kind as string;
      return k === 'cut' || k === 'reborn' || k === 'survived';
    }
  }
}

/** Plain names for the event chips. */
export const KIND_LABEL: Record<string, string> = {
  action: 'trade',
  brief: 'brief',
  intervention: 'owner action',
  realloc: 'epoch',
  spawn: 'spawn',
  prune: 'prune',
  refused: 'refused',
  decision: 'decision',
  report: 'forecast',
  'report-rejected': 'dropped report',
  finding: 'finding',
  cut: 'cut',
  reborn: 'reborn',
  survived: 'survived',
};

const DESK_ACTION: Record<string, string> = { 'desk-start': 'started', 'desk-pause': 'paused', 'desk-resume': 'resumed' };

/** The event chip's text: the intel's report is its plan; the rest by kind. */
export function kindLabel(l: LogLine, roleOf: (agent: string) => Role | undefined): string {
  if (l.kind === 'report') return roleOf(l.agent) === 'intel' ? 'intel plan' : 'forecast';
  return KIND_LABEL[l.kind] ?? l.kind;
}

/** Plain words for an owner's desk start, pause or resume (the API sends the journal entry as JSON). */
export function detailText(l: LogLine): string {
  if (l.kind !== 'intervention') return l.text;
  const m = /"action":"(desk-start|desk-pause|desk-resume)"(?:,"desk":"([a-z-]+)")?/.exec(l.text);
  if (!m) return l.text;
  const desk = m[2] === 'eth-desk' ? 'ETH desk' : m[2] === 'hbar-desk' ? 'HBAR desk' : 'desk';
  return `You ${DESK_ACTION[m[1]]} the ${desk}.`;
}
