import { existsSync, readFileSync } from 'node:fs';

/**
 * Settings from ../.env, overridden by the process environment. Without a .env file (a container, where secrets are
 * passed in at run time and never baked into the image) only the process environment is used. Scripts need a subset.
 */
export function readEnv(file: URL = new URL('../../.env', import.meta.url), procEnv: Record<string, string | undefined> = process.env): Record<string, string> {
  const fromFile = existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
      )
    : {};
  const fromProc = Object.fromEntries(Object.entries(procEnv).filter((e): e is [string, string] => typeof e[1] === 'string'));
  return { ...fromFile, ...fromProc };
}
