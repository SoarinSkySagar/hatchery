import { writeFileSync } from 'node:fs';
import { pickCandidates } from '../src/research/smartMoney';

/**
 * usage: tsx scripts/snapshot-smart-candidates.ts
 * Writes config/smart-candidates.json: today's winning Hyperliquid accounts (the same filter the smart-money
 * researcher uses), so a small host can skip the ~38 MB leaderboard download (SMART_CANDIDATES=config/smart-candidates.json).
 * Positions and fills are still read live. Re-run it now and then to refresh the list.
 */
const r = await fetch('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard', { signal: AbortSignal.timeout(120_000) });
if (!r.ok) throw new Error(`leaderboard HTTP ${r.status}`);
const rows = ((await r.json()) as { leaderboardRows?: unknown[] }).leaderboardRows ?? [];
const candidates = pickCandidates(rows);
const out = new URL('../../config/smart-candidates.json', import.meta.url);
writeFileSync(out, JSON.stringify(candidates, null, 1) + '\n');
console.log(`${candidates.length} candidates from ${rows.length} leaderboard rows -> ${out.pathname}`);
