import type pg from 'pg';

/**
 * The platform's tables. Scope is `platform` or `user:<username>`.
 * - documents: small JSON documents (the registry, each tree, ENS queues, dismissed findings).
 * - agent_keys: agent keys and the rater key, AES-256-GCM encrypted (KEY_ENCRYPTION_SECRET), never plaintext.
 * - journal_entries: one row per Merkle leaf, the entry as the file journal's JSON line held (same leaf hash).
 * - seals: each sealed epoch's root and anchor.
 * Migrations only ever add; each runs once (schema_migrations) inside a transaction holding a migration lock.
 */
export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS documents (
        scope text NOT NULL, key text NOT NULL, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (scope, key));
      CREATE TABLE IF NOT EXISTS agent_keys (
        scope text NOT NULL, name text NOT NULL, iv bytea NOT NULL, tag bytea NOT NULL, ciphertext bytea NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (scope, name));
      CREATE TABLE IF NOT EXISTS journal_entries (
        scope text NOT NULL, epoch integer NOT NULL, idx integer NOT NULL, entry jsonb NOT NULL,
        PRIMARY KEY (scope, epoch, idx));
      CREATE TABLE IF NOT EXISTS seals (
        scope text NOT NULL, epoch integer NOT NULL, seal jsonb NOT NULL, PRIMARY KEY (scope, epoch));
    `,
  },
];

/** Advisory lock keys: (namespace, scope). Session locks for scopes, a transaction lock for migrations. */
export const LOCK_NS = 'hatchery';
export const MIGRATION_LOCK = 'hatchery:migrate';

type Queryable = Pick<pg.Pool, 'connect'>;

/** Create what is missing. Safe to run from several processes at once (they wait on one another). */
export async function migrate(pool: Queryable): Promise<number[]> {
  const c = await pool.connect();
  const applied: number[] = [];
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [MIGRATION_LOCK]);
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      await c.query(m.sql);
      await c.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
      applied.push(m.version);
    }
    await c.query('COMMIT');
    return applied;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
