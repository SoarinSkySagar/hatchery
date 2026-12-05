import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { readEnv } from '../src/env';
import { Keeper } from '../src/market/keeper';
import { liveKeeperChains } from '../src/market/live';

// usage: tsx scripts/keeper.ts [--once] [--every 180]
const env = readEnv();
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined; // hedera | sepolia
const all = liveKeeperChains(env);
const chains = only ? { ...all, pools: all.pools.filter((p) => (only === 'hedera') === p.name.startsWith('HatchAMM')) } : all;
const keeper = new Keeper(chains, undefined, only ? [only as 'hedera' | 'sepolia'] : ['sepolia', 'hedera']);
const show = async (label: string) => {
  for (const p of chains.pools) {
    const s = await p.read().catch((e) => ({ price: NaN, error: String(e).slice(0, 80) }));
    console.log(`${label} ${p.name}: ${JSON.stringify(s)}`);
  }
};
const once = process.argv.includes('--once');
const every = Number(process.argv[process.argv.indexOf('--every') + 1]) || 180;
do {
  await show('before');
  const r = await keeper.round();
  console.log(new Date().toISOString(), 'real', JSON.stringify(keeper.last), 'round', JSON.stringify(r));
  await show('after');
  if (!once) await new Promise((res) => setTimeout(res, every * 1000));
} while (!once);
