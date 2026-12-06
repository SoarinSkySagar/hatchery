# Run and deploy

- [Local development](#local-development)
- [Environment variables](#environment-variables)
- [The Docker image](#the-docker-image)
- [Render (the API, 512 MB)](#render-the-api-512-mb)
- [Neon (Postgres)](#neon-postgres)
- [Vercel (the site)](#vercel-the-site)
- [Operating it](#operating-it)
- [Live experiments and proofs](#live-experiments-and-proofs)

The live deployment: site <https://hatchery-iota.vercel.app> (Vercel), API <https://hatchery-platform-v3.onrender.com>
(Render, Docker image `soarinskysagar/hatchery-platform:latest`), state in Neon Postgres. Testnets only.

## Local development

```bash
pnpm install
cp .env.example .env                    # your own testnet keys; never commit .env
pnpm -C engine exec vitest run          # 584 unit tests, no network
cd contracts && forge test              # 33 contract tests (needs contracts/lib, see below)

# the platform: API + keeper + every user's engine (files in data/, or Postgres with DATABASE_URL)
pnpm -C engine tsx scripts/platform.ts --epoch-min 30 --keeper-min 3

# the site against it (VITE_API_URL defaults to http://localhost:8787)
npm --prefix web install && npm --prefix web run dev     # http://localhost:5173
```

Only **one** engine or platform process may write a data directory or database at a time (a lock file, or Postgres
advisory locks, enforce it). Never run a local platform with the same keys while the Render one runs: both would
send transactions from the same wallets.

`contracts/lib` (Uniswap v4 template dependencies) is not committed. Recreate it from
<https://github.com/uniswapfoundation/v4-template>: clone with `--recurse-submodules`, run
`git submodule update --init --recursive` inside `lib/uniswap-hooks/lib/v4-periphery` and
`lib/uniswap-hooks/lib/v4-core`, then copy `lib/` into `contracts/lib`.

## Environment variables

Read from `.env` (if present) merged with the process environment (`engine/src/env.ts`).

**Required**

| Variable | What |
|---|---|
| `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` | The operator account on Hedera testnet: pays for user roots, agent accounts, topics |
| `SEPOLIA_RPC_URL` | A Sepolia RPC (Infura, Alchemy…). Keep the key private; rotate it if it leaks |
| `SEPOLIA_ROOT_KEY` | The platform's Sepolia wallet: owns `hatchery.eth` names, runs the keeper, FleetGuard registry and ERC-8004 writes. **Keep it funded** (0.2–0.5 Sepolia ETH). Never use it as a MetaMask user account |
| `ENS_PARENT_NAME` | `hatchery.eth` |
| `PLATFORM_SECRET` | Signs session tokens. 32+ random characters (`openssl rand -hex 32`) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible model endpoint (Gemini free tier was used) |
| `LLM_FALLBACK_BASE_URL`, `LLM_FALLBACK_API_KEY`, `LLM_FALLBACK_MODEL` | Fallback endpoint (Groq) |
| `API_URL` | This API's public URL (used in agent cards and ENS endpoint records) |

**Database mode**

| Variable | What |
|---|---|
| `DATABASE_URL` | Postgres URL. With it, all state lives in Postgres and the container needs no disk |
| `KEY_ENCRYPTION_SECRET` | 64 hex characters (`openssl rand -hex 32`); encrypts every agent key. Required with `DATABASE_URL`. **Keep a copy**: without it the keys cannot be read |

**Platform limits and behaviour** (defaults in brackets)

| Variable | What |
|---|---|
| `PLATFORM_ORIGINS` | Sites allowed to sign in [`http://localhost:5173,http://127.0.0.1:5173,https://hatchery-iota.vercel.app`] |
| `PLATFORM_MAX_USERS` | Total users [25] |
| `SIGNUP_DAILY_MAX` | New signups per rolling 24 h [20] |
| `SIGNUP_MIN_SEPOLIA_ETH`, `SIGNUP_MIN_HBAR` | Testnet funds a wallet must hold to sign up [0.005, 5] |
| `TRUST_PROXY` | `1` behind a reverse proxy (Render), so rate limits see the client IP |
| `SEPOLIA_MIN_PRIORITY_GWEI` | Minimum priority fee on every Sepolia send [1.5]; **0.1 is enough** and about 10x cheaper (the rater alone sends one rating per trader per epoch) |
| `ENS_WRITER_KEY` | Optional separate EOA for ENS writes (see below) |
| `HOST`, `PORT`, `DATA_DIR` | [`0.0.0.0` in Docker, `8787`, `data/` or `/data`] |

**512 MB profile** (set in the Dockerfile)

| Variable | What |
|---|---|
| `NODE_OPTIONS=--max-old-space-size=300` | Heap cap |
| `SMART_CANDIDATES=/app/config/smart-candidates.json` | Shipped smart-money snapshot instead of the ~38 MB leaderboard download (refresh with `scripts/snapshot-smart-candidates.ts`) |
| `COMPUTE_POOL=60` | Model calls per tree per epoch |

**Run-script only:** `HATCHERY_MAX_LEV`, `HATCHERY_DEPTH_SHARE`, `HATCHERY_NO_LOCK`, `HATCHERY_DNS_ANY`, `ACTIONS`,
`ADMIN_TOKEN` (the legacy `serve.ts` action routes).

## The Docker image

`Dockerfile` (multi-stage): builds the platform to one ES module (`pnpm -C engine run build` →
`engine/dist/bundle/platform.mjs`, no `tsx` at run time), installs production dependencies only, copies `config/` and
`templates/`, and runs:

```
node dist/bundle/platform.mjs --epoch-min 30
```

Build from a clean export so nothing local (`.env`, `data/`) can reach the image (`.dockerignore` is an allowlist as
well):

```bash
git archive v3 | tar -x -C /tmp/hatchery-build
docker build -t soarinskysagar/hatchery-platform:latest -t soarinskysagar/hatchery-platform:$(git rev-parse --short v3) /tmp/hatchery-build
docker push soarinskysagar/hatchery-platform --all-tags
```

Try it locally with your env file (keys are passed at run time, never baked in):

```bash
docker run --rm -p 8787:8787 --env-file .env -m 512m soarinskysagar/hatchery-platform:latest
curl -s localhost:8787/health
```

If a push stalls on a slow upload, `docker builder prune -af` and retry.

## Render (the API, 512 MB)

`render.yaml` describes the service:

- A Docker web service on the **Starter plan** (the free plan sleeps after 15 minutes, which stops the agents). The
  blueprint builds from the repo's `Dockerfile`; the live service is instead an **image-backed** service pulling
  `docker.io/soarinskysagar/hatchery-platform:latest`, so it deploys exactly the image you pushed.
- `maxShutdownDelaySeconds: 180`: a stop waits for running epochs, then flushes queued writes.
- **Health check path:** `/health`.
- Every secret is `sync: false`: fill them in on Render's dashboard (the table above). Set `TRUST_PROXY=1`, and
  `API_URL` to the service URL.
- **No disk** in database mode: Render wipes the container's filesystem on every restart and redeploy. Without
  `DATABASE_URL` you would need a persistent disk at `/data` (the commented block in `render.yaml`).

**Deploying a new image:** push the image, then on Render choose **Manual Deploy → Deploy latest reference**. The new
instance starts, waits for the old instance's database locks (up to 20 minutes) while a placeholder answers
`/health`, then takes over when the old one stops. If a deploy ever hangs on the lock, **Suspend** the service and
**Resume** it once.

Measured memory: 149 MB with no users; at most 250 MB with two trees running epochs; 137 MiB in Docker with a 512 MB
limit.

## Neon (Postgres)

1. Create a project on <https://neon.tech> (free tier is enough).
2. Copy the connection string (**Connect**), pooled or direct, with `?sslmode=require`. Reads and writes use it as
   given; the advisory locks need a session, so for a `-pooler` host the platform opens their connection on the
   matching direct host by itself.
3. Set it as `DATABASE_URL` on Render, with `KEY_ENCRYPTION_SECRET`.

Tables are created on start (`documents`, `agent_keys`, `journal_entries`, `seals`, `schema_migrations`). To move an
existing `data/` directory in, stop the platform and run:

```bash
pnpm -C engine tsx scripts/migrate-to-db.ts --data data     # idempotent; prints counts only; --overwrite replaces
```

## Vercel (the site)

The site is a static Vite build (`web/`), project `hatchery` on the Hobby (free) plan.

```bash
cd web
npx vercel@latest env add VITE_API_URL production    # https://hatchery-platform-v3.onrender.com
npx vercel@latest deploy --prod --yes
```

`VITE_API_URL` is baked in at build time; sign-in and the session always go to that API. The site's origin must be in
the API's `PLATFORM_ORIGINS`.

## Operating it

| Task | How |
|---|---|
| Is it up? | `GET /health`; `GET /health/storage` (pending and failed database writes) |
| Platform wallet running low | Send Sepolia ETH to the `SEPOLIA_ROOT_KEY` address. With it empty, desk starts and ETH-desk allocations fail with "gas required exceeds allowance" |
| Infura 429 (rate limit) | Use a paid or second RPC. Don't raise `--keeper-min` past 7: traders refuse prices older than 15 minutes, so the platform caps it at 7 (and logs that it did) |
| Faster, cheaper ENS | Run `pnpm -C engine tsx scripts/ens-writer-setup.ts --dry-run`, then without `--dry-run`, with **no platform running**: makes or takes `ENS_WRITER_KEY`, funds it (`--fund`, default 0.05 ETH), grants it the platform wallet's roles on every registry (`grantRootRoles`, idempotent), and checks by simulation. Then set `ENS_WRITER_KEY` and redeploy |
| A user's ETH desk keeps free tUSD | Their Sepolia root has no ETH: they deposit some (the site says so on the desk) |
| Traders `refused: stale-oracle` | The keeper isn't posting that chain's price often enough. Check the start command's `--keeper-min` (3 to 5 is right; above 7 is capped). Each chain is its own lane, so a Sepolia problem (empty platform wallet, stuck send, RPC 429) only stalls the ETH side; a hung send is retried after 5 minutes. Look for `[keeper]` lines in the logs (`no prices this round`, `skipped`, `sending again`) |
| Graceful stop | SIGTERM: stops timers, waits for epochs, releases locks, flushes writes (logs "every write is stored") |

## Live experiments and proofs

Experiments run one tree from a data directory (not the platform):

```bash
cd engine
npx tsx scripts/spawn-desks.ts hbar-desk eth-desk         # build desks on the data/ tree
npx tsx scripts/run-live.ts --hours 5 --epoch-min 10 --label perf2 [--probation-min 60] [--idle-min 120]
# REPORT and EPOCH lines go to data/experiments/perf2.jsonl; use the last REPORT taken between epochs
npx tsx scripts/proof-snapshot.ts <start ISO> <end ISO> --desks hbar-desk,eth-desk
ROOT_LOG_TOPIC=<topic> npx tsx scripts/proof-epochs.ts <first> <last> <journal dir> --from-ts <s> --to-ts <s>
```

Other live scripts: `scripts/keeper.ts`, `scripts/demo-v2.ts <desk> [--names]`, `scripts/add-researcher.ts smart <desk>`,
`scripts/hcs10-gate.ts` with `scripts/hcs10-client.ts`, `scripts/peer-server.ts` with `scripts/embassy-setup.ts`,
`scripts/verify-proof.ts <leafId>`.
