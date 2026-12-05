import { Embassy, mirrorTxLookup } from '../src/embassy/embassy';
import { Hcs10Gate, mirrorAccountKey } from '../src/embassy/hcs10';
import { readEnv } from '../src/env';
import { sleep } from '../src/hedera/client';
import { readRecent } from '../src/hedera/mirror';
import { buildLiveCtx } from '../src/tree/ctx';
import { hederaIO, makeVenue } from '../src/evm/venues';

// usage: tsx scripts/hcs10-gate.ts [--once]   Runs the embassy gate's HCS-10 side: creates its topics once, then answers.
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const venue = makeVenue('hedera', hederaIO(env));
const embassy = new Embassy({
  store: ctx.store, journal: ctx.journal, apiUrl: env.API_URL ?? 'http://localhost:8787', rootAccountId: ctx.rootAccountId, ensName: `embassy.${ctx.rootName}`,
  priceTinybars: 10_000_000, readRecent, mirrorTx: mirrorTxLookup, quote: async (a) => ({ asset: a, ...(await venue.price(a)) }), now: () => Math.floor(Date.now() / 1000),
});
const gate = new Hcs10Gate({ ctx, embassy, cursors: new Map(), accountKey: (id) => mirrorAccountKey(id) });
const { inbound } = await gate.setup();
const acct = ctx.store.load()!.nodes[`gate.embassy.${ctx.rootName}`]!.hederaAccountId;
console.log(`HCS-10 gate ready: inbound topic ${inbound}, operator id ${inbound}@${acct}`);
const once = process.argv.includes('--once');
do {
  await gate.tick();
  if (!once) await sleep(8000);
} while (!once);
ctx.close();
