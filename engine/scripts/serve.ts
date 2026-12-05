import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { createApi } from '../src/api/server';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';
import { EnsQueue } from '../src/tree/ensQueue';
import { createRater, ensureRaterKey, fundRater } from '../src/identity/reputation';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';

const env = readEnv();
const port = Number(new URL(env.API_URL ?? 'http://localhost:8787').port || 8787);
// ACTIONS=off starts a read-only API (no signing key is loaded)
const liveCtx = process.env.ACTIONS === 'off' ? undefined : await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname);
// ERC-8004 ratings come from a separate key (the registry refuses the agent's own owner); fund it once
const rater = ensureRaterKey(new URL('../../data/rater.key', import.meta.url).pathname);
if (process.env.ACTIONS !== 'off' && (await fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address }))) console.log('funded rater', rater.address);
const feedback = createRater({ rpcUrl: env.SEPOLIA_RPC_URL!, raterKey: rater.key, apiUrl: env.API_URL ?? 'http://localhost:8787' });
const ensQueue = new EnsQueue(new URL('../../data/ens-queue.json', import.meta.url).pathname);
const actions = !liveCtx ? undefined : { ctx: liveCtx, journal: liveCtx.journal, ensQueue, feedback, token: env.ADMIN_TOKEN, venues: { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) } };
const app = createApi({
  actions,
  dataDir: new URL('../../data', import.meta.url).pathname,
  rootAccountId: env.HEDERA_OPERATOR_ID!,
  apiUrl: env.API_URL ?? `http://localhost:${port}`,
  sepoliaRpc: env.SEPOLIA_RPC_URL,
});
await app.listen({ port, host: '127.0.0.1' });
console.log(`Hatchery API on http://127.0.0.1:${port} ${actions ? '(actions on: epoch, prune, pause, limit, dismiss)' : '(read-only)'}`);
