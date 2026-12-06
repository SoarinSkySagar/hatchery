# HTTP API

The platform API (`engine/scripts/platform.ts`, routes in `engine/src/api/platform.ts` and `server.ts`). Live:
<https://hatchery-platform-v3.onrender.com>. JSON in and out. Reads allow any origin (CORS); writes need a session
token and come from an allowed site.

**Auth.** Signed-in routes take `Authorization: Bearer <token>` from `POST /api/auth/verify` (valid 7 days).
**Owner only** means the token's address owns the tree named in the request.
**Private trees** answer `404` to everyone but their owner, exactly like an unknown user.

## Health

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | `{ ok: true }` (also answered by the placeholder server while a redeploy waits for the database lock) |
| GET | `/health/storage` | `{ mode: 'database', pending, failed }` (writes still queued and writes that failed), or `{ mode: 'files' }` |

## Sign-in and account

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/auth/nonce` | – | `?address=0x…&kind=evm\|hedera` | `{ nonce, message }`: the exact EIP-4361 message to sign (expires in 10 min) |
| POST | `/api/auth/verify` | – | `{ message, signature }` | `{ token, address, kind, accountId?, username }` (`username: null` means sign up next); 403 for a site not in `PLATFORM_ORIGINS` |
| GET | `/api/me` | signed in | – | `{ address, kind, accountId?, username, status, visibility, error? }`; `username: null` until you sign up; `status`: `claiming` → `spawning` → `ready`, or `failed` with the failed step |
| POST | `/api/signup` | signed in | `{ username }` | `202 { username, status: 'claiming' }`; then poll `/api/me` |
| POST | `/api/me/visibility` | signed in | `{ visibility: 'public' \| 'private' }` | the updated user |

Signup errors: `400` invalid or reserved name, `409` name taken, `403` the wallet lacks its own testnet funds (0.005
Sepolia ETH or 5 HBAR; the message names the faucet), `429` another signup in progress, the daily cap or the user
cap, `502` a chain could not be read (try again).

## Users and trees (public unless private)

| Method | Path | Returns |
|---|---|---|
| GET | `/api/users/:username` | public user record (name, status, root, created) |
| GET | `/api/u/:username/snapshot` | everything the dashboard shows: `desks` (traders, prices, capital, rep), `agents` (the live tree), `activity` (recent log lines with `t`, `at` ms, `kind`, `agent`, `text`), `findings`, `epochs`, `risk` (ρ, clean epochs), `budget`, `rootName`, `generatedAt`. Cached a few seconds |
| GET | `/api/u/:username/desks` | both desks: `template`, `title`, `venue`, `network`, `chainId`, `status` (`not started`, `starting`, `active`, `paused`, `failed`), `funding.address`, `funding.tokens`, `funding.balances` (`tusdFree`, `tusdAllocated`, `gas`) |
| GET | `/api/u/:username/funds` | the Hedera root's balances |
| GET | `/api/u/:username/epochs/:n/leaves` | an epoch's journal leaves (id, time, agent, kind) |
| GET | `/api/u/:username/proofs/:leafId` | `{ leafId, epoch, entry, leaf, proof, root, sealed, sealedRoot, hcsTx }` for in-browser verification (leaf ids look like `e12-34`) |

Example:

```bash
curl -s https://hatchery-platform-v3.onrender.com/api/u/deskpilot/desks | jq '.desks[] | {template, status, b: .funding.balances}'
```

## Desks and money (signed in, owner only)

| Method | Path | Body | Effect |
|---|---|---|---|
| POST | `/api/desks/start` | `{ template: 'hbar-desk' \| 'eth-desk' }` | queues the start job (`202`); the desk goes `starting` → `active` |
| POST | `/api/desks/pause` | `{ template }` | stops the desk's agents; left out of the split and evolution |
| POST | `/api/desks/resume` | `{ template }` | runs it again from the next tick |
| POST | `/api/withdraw` | `{ asset: 'tusd' \| 'hbar' \| 'eth', network?: 'hedera' \| 'sepolia', amount }` | sends the root's free tUSD (tUSD names its network), or HBAR/ETH above the reserve, to your signed-in address; returns the transaction id |

Deposits are not API calls: the site sends them from your wallet with MetaMask to `funding.address`.

## ENS search (signed in or not)

| Method | Path | Returns |
|---|---|---|
| GET | `/api/ens/search?q=<text>` | names in public trees matching `q` (2–100 chars of `a-z 0-9 . -`, substring, best first, at most 50, `truncated`), grouped by tree, with role and status |
| GET | `/api/ens/name/:name` | the agent, its subtree, its on-chain ENS records (via the Universal Resolver) and an ENS app link |

Trees cached 30 s, ENS records 60 s.

## Legacy single-tree routes

Served on the platform's own data (and by `scripts/serve.ts` for a data directory): `GET /api/snapshot`,
`GET /api/epochs/:n/root`, `GET /api/epochs/:n/leaves`, `GET /api/proofs/:leafId`, `GET /tree`, `GET /agents/:name/log`,
`GET /api/jobs`, `GET /api/jobs/:id`. The engine action routes (`/api/actions/*`) exist only on `serve.ts` with
`ACTIONS` on, for the dashboard origin or `ADMIN_TOKEN`; the platform does not register them (epochs run on schedule).

## Other agents (embassy)

| Method | Path | Returns |
|---|---|---|
| GET | `/.well-known/agent-card.json` | A2A agent card |
| POST | `/a2a` | A2A `message/send`; skills `quote`, `list-orders` (free), `get-signal` (paid) |
| GET | `/signals/:desk` | `402` with payment requirements (`payTo`, `priceTinybars`, a one-time `nonce` for the memo); with header `X-PAYMENT: base64({ txId, nonce })` of the paid transfer, the desk's latest forecast and its Merkle leaf id |

## Rate limits (per IP)

| Route | Limit |
|---|---|
| nonce | 20 / min |
| verify | 10 / min |
| signup | 3 / hour |
| withdraw | 10 / hour |
| desk start / pause / resume | 20 / hour |
| ENS search + name | 60 / min |

`429` when exceeded. Set `TRUST_PROXY=1` behind a proxy (Render) so the client's IP is used.
