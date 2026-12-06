import { migrateDataDir } from '../src/db/migrate';
import { readEnv } from '../src/env';

/**
 * Copy a platform data directory (data/platform.json, data/rater.key, data/users/<name>/...) into the database named
 * by DATABASE_URL, encrypting agent keys with KEY_ENCRYPTION_SECRET. Idempotent: rows already in the database are kept
 * (run it again and nothing changes); --overwrite replaces documents and keys with the files' content (journal entries
 * and seals are never replaced). Stop the platform first: it refuses to run while a platform holds the database.
 * Prints counts only, never key material.
 * usage: tsx scripts/migrate-to-db.ts [--data <dir>] [--overwrite]
 */
const env = readEnv();
const argv = process.argv.slice(2);
const dataDir = argv.includes('--data') ? argv[argv.indexOf('--data') + 1]! : env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname;
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const report = await migrateDataDir(dataDir, { url: env.DATABASE_URL, secret: env.KEY_ENCRYPTION_SECRET, overwrite: argv.includes('--overwrite') });
console.log(`migrated ${dataDir} (scopes: ${report.scopes.join(', ') || 'none'})`);
for (const k of ['documents', 'keys', 'journalEntries', 'seals'] as const) console.log(`  ${k}: ${report[k].inserted} copied, ${report[k].kept} already in the database`);
