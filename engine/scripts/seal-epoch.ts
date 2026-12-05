import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { Notary } from '../src/agents/notary';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';

/** usage: tsx scripts/seal-epoch.ts <epoch>: seal one finished epoch (idempotent), timing each step. */
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const epoch = Number(process.argv[2]);
const t0 = Date.now();
const realPost = ctx.hedera.postMessage.bind(ctx.hedera);
ctx.hedera.postMessage = async (...a: Parameters<typeof realPost>) => { const t = Date.now(); const r = await realPost(...a); console.log(`hcs post ${((Date.now() - t) / 1000).toFixed(1)}s`); return r; };
const realSet = ctx.ens.setRecords.bind(ctx.ens);
ctx.ens.setRecords = async (...a: Parameters<typeof realSet>) => { const t = Date.now(); try { return await realSet(...a); } finally { console.log(`ens write ${((Date.now() - t) / 1000).toFixed(1)}s`); } };
const seal = await new Notary(ctx, ctx.journal).seal(epoch);
console.log('sealed', JSON.stringify(seal), `total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
ctx.close();
process.exit(0);
