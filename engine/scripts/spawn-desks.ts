import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { readEnv } from '../src/env';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';
import { loadDesk } from '../src/stack/desk';
import { buildLiveCtx } from '../src/tree/ctx';
import { ensurePermanent, spawnDesk } from '../src/tree/spawnV2';
import { initRoot } from '../src/tree/spawn';
import { readFileSync } from 'node:fs';

// usage: tsx scripts/spawn-desks.ts [eth-desk] [hbar-desk]
const env = readEnv();
const ctx = await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
const venues = { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) };
await initRoot(ctx, 300);
const t0 = Date.now();
await ensurePermanent(ctx);
console.log('permanent children ready', Math.round((Date.now() - t0) / 1000), 's');
for (const name of process.argv.slice(2)) {
  const spec = loadDesk(readFileSync(new URL(`../../templates/${name}.yaml`, import.meta.url), 'utf8'));
  const t = ctx.store.load()!;
  if (t.nodes[`${spec.desk}.${ctx.rootName}`]?.status === 'active') { console.log(name, 'already live'); continue; }
  const s = Date.now();
  await spawnDesk(spec, ctx, venues[spec.venue]);
  console.log(`spawned ${name} in ${Math.round((Date.now() - s) / 1000)} s`);
}
const tree = ctx.store.load()!;
for (const n of Object.values(tree.nodes).filter((x) => x.depth !== undefined)) console.log(n.role.padEnd(10), n.name, n.hederaAccountId, n.limit || '');
ctx.close();
