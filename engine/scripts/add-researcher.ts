import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';
import { addResearcher } from '../src/tree/spawnV2';

/**
 * usage: tsx scripts/add-researcher.ts <news|social|smart> <desk>...
 * Give live desks one more durable researcher (Hedera account under intel, log topic, intel topic submit keys, ENS
 * name). Idempotent. Run it only while no engine is running: it writes data/.
 */
const [source, ...desks] = process.argv.slice(2);
if (!['news', 'social', 'smart'].includes(source ?? '') || desks.length === 0) throw new Error('usage: add-researcher.ts <news|social|smart> <desk>...');
const ctx = await buildLiveCtx(readEnv(), new URL('../../data', import.meta.url).pathname);
for (const d of desks) {
  const t0 = Date.now();
  const n = await addResearcher(ctx, d, source as 'smart');
  console.log(`${n.name} ${n.hederaAccountId} log ${n.topics.log} (${Math.round((Date.now() - t0) / 1000)} s)`);
}
ctx.close();
process.exit(0);
