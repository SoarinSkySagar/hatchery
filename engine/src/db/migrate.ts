import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import pg from 'pg';
import { parseKeySecret, sealSecret } from './crypto';
import { lockUrl, pgConfig } from './pg';
import { LOCK_NS, migrate } from './schema';
import { aadOf, PLATFORM_SCOPE, userScope } from './state';

export interface Counts {
  inserted: number;
  kept: number;
}
export interface MigrationReport {
  scopes: string[];
  documents: Counts;
  keys: Counts;
  journalEntries: Counts;
  seals: Counts;
}

/** Files of a tree's directory that become documents. */
const DOC_FILES: Array<[file: string, key: string]> = [['tree.json', 'tree'], ['ens-queue.json', 'ens-queue'], ['dismissed.json', 'dismissed']];

/**
 * Copy a platform data directory into the database: data/platform.json and data/rater.key (scope platform), the legacy
 * tree at the top of the directory if any (scope platform), and every data/users/<name>/ (scope user:<name>): tree.json,
 * keys.json (encrypted), journal/epoch-N.jsonl, journal/epoch-N.seal.json, ens-queue.json, dismissed.json.
 *
 * Idempotent: rows that already exist are kept (counted as `kept`), so running it again changes nothing. With
 * `overwrite`, documents and keys are replaced by the files' content; journal entries and seals are never replaced.
 * Refuses to run while a platform holds the database (its in-memory copy would overwrite what is copied here).
 */
export async function migrateDataDir(dataDir: string, opts: { url: string; secret: string | undefined; overwrite?: boolean }): Promise<MigrationReport> {
  const secret = parseKeySecret(opts.secret);
  const report: MigrationReport = { scopes: [], documents: { inserted: 0, kept: 0 }, keys: { inserted: 0, kept: 0 }, journalEntries: { inserted: 0, kept: 0 }, seals: { inserted: 0, kept: 0 } };
  const scopes: Array<[scope: string, dir: string]> = [[PLATFORM_SCOPE, dataDir]];
  const usersDir = `${dataDir}/users`;
  if (existsSync(usersDir)) {
    for (const name of readdirSync(usersDir).sort()) if (statSync(`${usersDir}/${name}`).isDirectory()) scopes.push([userScope(name), `${usersDir}/${name}`]);
  }

  const pool = new pg.Pool({ ...pgConfig(opts.url), max: 2 });
  const locks = new pg.Client(pgConfig(lockUrl(opts.url)));
  try {
    await migrate(pool);
    await locks.connect();
    for (const [scope] of scopes) {
      const ok = (await locks.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS ok', [LOCK_NS, scope])).rows[0]!.ok;
      if (!ok) throw new Error(`scope ${scope} is locked: a Hatchery platform is running on this database; stop it before migrating`);
    }
    const count = (c: Counts, inserted: number, total: number) => { c.inserted += inserted; c.kept += total - inserted; };
    const docSql = `INSERT INTO documents (scope, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (scope, key) DO ${opts.overwrite ? 'UPDATE SET value = excluded.value, updated_at = now()' : 'NOTHING'}`;
    const keySql = `INSERT INTO agent_keys (scope, name, iv, tag, ciphertext) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (scope, name) DO ${opts.overwrite ? 'UPDATE SET iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext, updated_at = now()' : 'NOTHING'}`;

    for (const [scope, dir] of scopes) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN'); // one scope at a time, all or nothing
        const docs: Array<[string, string]> = DOC_FILES.filter(([f]) => existsSync(`${dir}/${f}`)).map(([f, key]) => [key, readFileSync(`${dir}/${f}`, 'utf8')]);
        if (scope === PLATFORM_SCOPE && existsSync(`${dir}/platform.json`)) docs.push(['registry', readFileSync(`${dir}/platform.json`, 'utf8')]);
        for (const [key, text] of docs) {
          JSON.parse(text); // a broken file stops the migration instead of storing garbage
          count(report.documents, (await c.query(docSql, [scope, key, text])).rowCount ?? 0, 1);
        }

        const secrets: Array<[string, string]> = existsSync(`${dir}/keys.json`) ? Object.entries(JSON.parse(readFileSync(`${dir}/keys.json`, 'utf8')) as Record<string, string>) : [];
        if (scope === PLATFORM_SCOPE && existsSync(`${dir}/rater.key`)) secrets.push(['file:rater.key', readFileSync(`${dir}/rater.key`, 'utf8').trim()]);
        for (const [name, value] of secrets) {
          const box = sealSecret(secret, aadOf(scope, name), value);
          count(report.keys, (await c.query(keySql, [scope, name, box.iv, box.tag, box.ciphertext])).rowCount ?? 0, 1);
        }

        const jdir = `${dir}/journal`;
        const files = existsSync(jdir) ? readdirSync(jdir) : [];
        for (const f of files) {
          const m = /^epoch-(\d+)\.jsonl$/.exec(f);
          if (!m) continue;
          const lines = readFileSync(`${jdir}/${f}`, 'utf8').split('\n').filter(Boolean);
          lines.forEach((l) => JSON.parse(l));
          const r = await c.query(
            'INSERT INTO journal_entries (scope, epoch, idx, entry) SELECT $1, $2, t.i, t.e::jsonb FROM unnest($3::int[], $4::text[]) AS t(i, e) ON CONFLICT (scope, epoch, idx) DO NOTHING',
            [scope, Number(m[1]), lines.map((_, i) => i), lines],
          );
          count(report.journalEntries, r.rowCount ?? 0, lines.length);
        }
        for (const f of files) {
          const m = /^epoch-(\d+)\.seal\.json$/.exec(f);
          if (!m) continue;
          const text = readFileSync(`${jdir}/${f}`, 'utf8');
          JSON.parse(text);
          count(report.seals, (await c.query('INSERT INTO seals (scope, epoch, seal) VALUES ($1, $2, $3::jsonb) ON CONFLICT (scope, epoch) DO NOTHING', [scope, Number(m[1]), text])).rowCount ?? 0, 1);
        }
        await c.query('COMMIT');
        if (docs.length || secrets.length || files.length) report.scopes.push(scope);
      } catch (e) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    }
    return report;
  } finally {
    await locks.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
