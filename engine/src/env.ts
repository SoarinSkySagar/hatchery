import { readFileSync } from 'node:fs';

/** Read ../.env without requiring every variable (scripts need only a subset). */
export function readEnv(): Record<string, string> {
  const text = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
  return Object.fromEntries(
    text.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
}
