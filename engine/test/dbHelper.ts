import pg from 'pg';
import { describe } from 'vitest';
import { pgConfig } from '../src/db/pg';

/** Database tests run against a real Postgres (TEST_DATABASE_URL) and are skipped without one. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

export const SECRET = '0f'.repeat(32);

/** A new, empty database on the test server (isolated per test: advisory locks are per database too). */
export async function freshDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `hatchery_t_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  const admin = async (sql: string) => {
    const c = new pg.Client(pgConfig(TEST_DATABASE_URL!));
    await c.connect();
    try { await c.query(sql); } finally { await c.end(); }
  };
  await admin(`CREATE DATABASE ${name}`);
  const u = new URL(TEST_DATABASE_URL!);
  u.pathname = `/${name}`;
  return { url: u.toString(), drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

/** One query on its own connection. */
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(url: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client(pgConfig(url));
  await c.connect();
  try { return (await c.query<T>(sql, params)).rows; } finally { await c.end(); }
}
