import { basename, dirname, relative, resolve } from 'node:path';
import { PLATFORM_SCOPE, userScope, type DbState } from './state';

/**
 * Database mode (DATABASE_URL): the platform installs its DbState for its data directory, and every file-based store
 * of that directory (tree.json, keys.json, journal/, ens-queue.json, platform.json, rater.key, dismissed.json) reads
 * and writes the database instead. The data directory maps to scope `platform`, `<dir>/users/<name>` to `user:<name>`.
 * Nothing is installed in file mode (local dev, run-live, tests, the legacy read-only API): the files work as before.
 */
let installed: { root: string; state: DbState } | null = null;

export function installDb(dataDir: string, state: DbState): void {
  installed = { root: resolve(dataDir), state };
}

export function uninstallDb(): void {
  installed = null;
}

/** The database scope of a tree's directory, or null (file mode, or a directory the platform does not own). */
export function dbScopeOf(dir: string): { state: DbState; scope: string } | null {
  if (!installed) return null;
  const rel = relative(installed.root, resolve(dir));
  if (rel === '') return { state: installed.state, scope: PLATFORM_SCOPE };
  const m = /^users[\\/]([^\\/]+)$/.exec(rel);
  return m ? { state: installed.state, scope: userScope(m[1]!) } : null;
}

/** The documents that live in the database in DB mode, by file name. */
const DOCS: Record<string, string> = { 'tree.json': 'tree', 'ens-queue.json': 'ens-queue', 'dismissed.json': 'dismissed', 'platform.json': 'registry' };

/** The database document behind a JSON file of a scope's directory, or null. */
export function dbDocOf(path: string): { state: DbState; scope: string; key: string } | null {
  const key = DOCS[basename(path)];
  const s = key ? dbScopeOf(dirname(path)) : null;
  return s && key ? { ...s, key } : null;
}
