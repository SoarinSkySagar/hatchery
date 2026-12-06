import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { createApi } from '../src/api/server';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';
import { EnsQueue } from '../src/tree/ensQueue';
import { createRater, ensureRaterKey, fundRater, keepFunded } from '../src/identity/reputation';
import { hederaIO, makeVenue, sepoliaIO } from '../src/evm/venues';

const env = readEnv();
const port = Number(env.PORT ?? (new URL(env.API_URL ?? 'http://localhost:8787').port || 8787));
// HOST=0.0.0.0 inside a container (the port is then published by Docker); the default only listens locally
const host = env.HOST ?? '127.0.0.1';
// DATA_DIR lets a container mount the data directory anywhere (read-only is enough with ACTIONS=off)
const dataDir = env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname;
// ACTIONS=off starts a read-only API (no signing key is loaded)
const liveCtx = process.env.ACTIONS === 'off' ? undefined : await buildLiveCtx(env, dataDir);
// ERC-8004 ratings come from a separate key (the registry refuses the agent's own owner); fund it once
// (read-only: no key is loaded or written, so the data directory can be mounted read-only)
let actions;
if (liveCtx) {
  const rater = ensureRaterKey(`${dataDir}/rater.key`);
  if (await fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address })) console.log('funded rater', rater.address);
  // topped up before ratings while running (at most once a minute), not only at start
  const feedback = keepFunded(
    createRater({ rpcUrl: env.SEPOLIA_RPC_URL!, raterKey: rater.key, apiUrl: env.API_URL ?? 'http://localhost:8787' }),
    () => fundRater({ rpcUrl: env.SEPOLIA_RPC_URL!, rootKey: env.SEPOLIA_ROOT_KEY as `0x${string}`, rater: rater.address }),
  );
  const ensQueue = new EnsQueue(`${dataDir}/ens-queue.json`);
  actions = { ctx: liveCtx, journal: liveCtx.journal, ensQueue, feedback, token: env.ADMIN_TOKEN, venues: { hedera: makeVenue('hedera', hederaIO(env)), sepolia: makeVenue('sepolia', sepoliaIO(env)) } };
}
const app = createApi({
  actions,
  dataDir,
  rootAccountId: env.HEDERA_OPERATOR_ID!,
  apiUrl: env.API_URL ?? `http://localhost:${port}`,
  sepoliaRpc: env.SEPOLIA_RPC_URL,
});
await app.listen({ port, host });
console.log(`Hatchery API on http://${host}:${port} ${actions ? '(actions on: epoch, prune, pause, limit, dismiss)' : '(read-only)'}`);
