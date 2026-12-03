import { createApi } from '../src/api/server';
import { readEnv } from '../src/env';
import { buildLiveCtx } from '../src/tree/ctx';

const env = readEnv();
const port = Number(new URL(env.API_URL ?? 'http://localhost:8787').port || 8787);
// ACTIONS=off starts a read-only API (no signing key is loaded)
const actions = process.env.ACTIONS === 'off' ? undefined : { ctx: await buildLiveCtx(env, new URL('../../data', import.meta.url).pathname), token: env.ADMIN_TOKEN };
const app = createApi({
  actions,
  dataDir: new URL('../../data', import.meta.url).pathname,
  rootAccountId: env.HEDERA_OPERATOR_ID!,
  apiUrl: env.API_URL ?? `http://localhost:${port}`,
  sepoliaRpc: env.SEPOLIA_RPC_URL,
});
await app.listen({ port, host: '127.0.0.1' });
console.log(`Hatchery API on http://127.0.0.1:${port} ${actions ? '(actions on: epoch, prune, pause, limit, dismiss)' : '(read-only)'}`);
