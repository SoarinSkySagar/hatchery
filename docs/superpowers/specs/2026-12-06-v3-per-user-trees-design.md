# v3: one tree per user, `hatchery.eth` becomes the platform name

Date: 2026-12-06. Branch: `v3`. Status: requested by the user ("build the per user tree, what the product is supposed
to be"); decisions below marked *(builder call)* were made to keep moving and are listed for the user.

## What the user asked for

- `hatchery.eth` is the platform's name only. It is **not an agent**, holds nothing, does nothing.
- At signup a user picks a **username**; it is **stored against their address on chain**.
- Each account gets its own root agent **`<username>.hatchery.eth`**; everything below it is the same tree as today
  (elder, desks, intel, researchers, traders, task nodes, evolution, smart money).
- Sign-in with **MetaMask and Hedera only**, nothing else.

## Decisions

1. **Sign-in** *(builder call)*: MetaMask, two networks.
   - "MetaMask (Ethereum Sepolia)" and "Hedera (MetaMask on Hedera Testnet, chain 296)".
   - Both sign a one-time sign-in message (`personal_sign`). No WalletConnect, no other wallets: the site picks the
     MetaMask provider through EIP-6963 (`rdns: io.metamask`), falling back to `window.ethereum.isMetaMask`.
   - HashPack needs WalletConnect (a project id), so it is not offered.
2. **Username on chain**: ENS subname `<username>.hatchery.eth` on Sepolia.
   - Created by the platform wallet (it must keep control to create the agents' names under it).
   - Records: `addr(60)` = the user's EVM address; text `hatchery.owner` = `eip155:11155111:<0x…>` (Sepolia) or
     `hedera:testnet:<0.0.x>` (Hedera); `hatchery.kind` = `root`; `description`.
   - Uniqueness: the name must not be registered on ENS and must not be in the platform registry.
3. **The user's root agent**: a new Hedera account created by the operator (`createChildAccount(operatorKey, 5)`,
   control [rootKey, operatorKey]). Its key is stored with the user's keys. It owns the tree's topics and holds the
   tree's tUSD; root writes go through the Hedera SDK signed by that key (long-zero address on the EVM).
4. **Capital: the user deposits it** (the user's decision, 2026-12-06; replaces the minted capital). Testnet only.
   - Signup mints nothing. The operator gives the root a 5 HBAR fee float (`ROOT_HBAR`) and each new trader 2 HBAR
     (`USER_TRADER_HBAR`; the legacy tree keeps 15). The desk is spawned with capital 0: no allowances, registry caps
     at 25 USD (`DEFAULT_START_CAP_USD`); a trader never funded (stop-loss baseline 0) is never stopped.
   - The user funds the tree from the dashboard with MetaMask on Hedera Testnet: tUSD (`transfer` to the root's
     long-zero address; the mock tUSD has a public `mint` for test money) and HBAR (native value to the same address).
   - The root's **free** tUSD (its balance minus the allowances it has outstanding to its traders, never below 0) joins
     the money split at the next epoch: the pool is `sum of desk values + free`, and the existing allowance step hands
     it to the traders. Money moved in this way is a flow, not P&L. User trees hold Hedera desks only, so the root's
     Hedera tUSD is never split onto a Sepolia desk.
   - Trader fee HBAR comes from the user's root (root key signs, `topUpFrom`): a trader under 1 HBAR is topped up to 2.
     The operator no longer tops up the root. A root that would fall under its 1 HBAR reserve skips the top-up and
     logs a `finding` (`fee-top-up-skipped`); the tree waits for an HBAR deposit.
   - The owner can withdraw the root's free tUSD and HBAR (above a 1 HBAR reserve) to their own wallet.
5. **Desks at signup** *(builder call)*: one Hedera desk (`hbar-desk` template).
   - Sepolia desks need Sepolia ETH per user and share one platform wallet that allows one transaction in flight, so
     they are not offered at signup yet.
6. **Existing v2 tree** *(builder call)*: stays untouched in `data/` as the legacy tree (its proof stays valid).
   v3 trees live in `data/users/<username>/`. The old root agent `hatchery.eth` is not used by v3.
7. **One platform process** runs the API, the keeper and every user's engine (runner, epochs, seals), so each
   user's data directory has exactly one writer.

## Layout

- `data/platform.json`:
  ```
  { users: { [username]: User }, byOwner: { [ownerKey]: username } }
  User = { username, rootName, owner: { kind: 'evm' | 'hedera', address, accountId? }, status: 'claiming' | 'spawning'
           | 'ready' | 'failed', error?, rootAccountId?, desks: string[], createdAt, visibility?: 'public' | 'private' }
  // visibility: default (and records without the field) public
  signups?: number[]   // unix seconds of new signups in the last 24 h (daily cap)
  ownerKey = `${kind}:${address lowercase}`
  ```
- `data/users/<username>/`: `tree.json`, `keys.json`, `journal/`, `ens-queue.json`, `engine.lock` (same files as today).
- Database mode (`DATABASE_URL`, 2026-12-06): the same state in Postgres instead of files, by scope (`platform` for
  `data/`, `user:<username>` for `data/users/<username>/`): `documents (scope, key) → jsonb` (`registry`, `tree`,
  `ens-queue`, `dismissed`), `agent_keys (scope, name)` (AES-256-GCM, `KEY_ENCRYPTION_SECRET`; the rater key is
  `file:rater.key`), `journal_entries (scope, epoch, idx) → jsonb` and `seals (scope, epoch) → jsonb`. Memory holds the
  documents, keys and the journal of the current and recent unsealed epochs; writes are queued in order per scope and
  flushed on stop; a Postgres advisory lock per scope replaces `engine.lock`. `scripts/migrate-to-db.ts` copies a data
  directory in.

## API contract (the site and the engine both follow this)

All JSON. `Authorization: Bearer <token>` where marked (auth).

| Method | Path | In | Out |
|---|---|---|---|
| GET | `/api/auth/nonce?address=0x…&kind=evm\|hedera` | `Origin` header in `PLATFORM_ORIGINS` | `{ nonce, message }` (message is what the wallet signs; single use, 10 min); 403 when the Origin is missing or not allowed; 400 bad address or kind |
| POST | `/api/auth/verify` | `{ message, signature }` (the message exactly as issued) | `{ token, address, kind, accountId?, username: string \| null }`; 400 not a sign-in message; 401 bad signature, unknown/used/expired nonce, a message that is not the one issued, or an `Origin` other than the message's URI; for `hedera` 400 when the address has no Hedera account |
| GET | `/api/me` (auth) | | `{ address, kind, accountId?, username: string \| null, status?: User['status'], visibility?: 'public' \| 'private', error? }` |
| POST | `/api/me/visibility` (auth, owner) | `{ visibility: 'public' \| 'private' }` | `{ username, visibility }`; 400 bad value; 401 no token; 403 the wallet has no tree |
| GET | `/api/ens/search?q=<text>` (auth optional) | `q`: 2-100 chars of `[a-z0-9.-]` (case-insensitive) | `{ results: [{ name, username, role, label, status, depth }], truncated }`; 400 bad `q`; 429 per-IP limit |
| GET | `/api/ens/name/:name` (auth optional) | a name ending in `.<platform name>` | `{ name, username, rootName, node, subtree, truncated, ens: { records, addr60? } \| null, ensError?, ensAppUrl }`; 400 not under the platform name; 404 unknown or private user, or no such agent; 429 per-IP limit |
| POST | `/api/signup` (auth) | `{ username }` | 202 `{ username, status: 'claiming' }`; 400 `{ error }` invalid name; 403 `{ error }` the wallet holds too little testnet funds (says how much and which faucet); 409 `{ error }` taken or this wallet already has a username; 429 `{ error }` platform full, daily cap reached, another signup is being set up, or the per-IP limit; 502 `{ error }` a balance or ENS check could not be made |
| GET | `/api/users/:username` | | `{ username, rootName, status, owner, createdAt, error? }` or 404 |
| GET | `/api/u/:username/snapshot` | | same shape as today's `/api/snapshot`, for that user's tree (404 until ready) |
| GET | `/api/u/:username/epochs/:n/leaves` | | same as today's `/api/epochs/:n/leaves` |
| GET | `/api/u/:username/proofs/:leafId` | | same as today's `/api/proofs/:leafId` |
| GET | `/api/u/:username/funds` | | `{ rootAccountId, rootEvmAddress, tusd: { free, allocated, inTraders }, hbar: { root }, tokenAddress, chainId: 296 }`; 404 unknown user or no root account yet; 502 `{ error }` balances could not be read |
| POST | `/api/withdraw` (auth, owner only) | `{ asset: 'tusd' \| 'hbar', amount, username? }` | 200 `{ asset, amount, to, txId }`; 400 `{ error }` bad asset/amount or above the free amount (the message says the maximum); 401 no token; 403 `username` is not the caller's tree, or the wallet has no tree; 409 no root account yet; 429 per-IP limit; 502 balance read or transfer failed (nothing sent) |

- **Sign-in message** (EIP-4361, Sign-In with Ethereum; exact):
  `${domain} wants you to sign in with your Ethereum account:\n${checksumAddress}\n\nSign in to Hatchery\n\nURI: ${uri}\nVersion: 1\nChain ID: ${chainId}\nNonce: ${nonce}\nIssued At: ${iso}\nExpiration Time: ${iso + 10 min}`.
  `uri` is the request's `Origin`, `domain` its host; chain id 11155111 (`evm`, Sepolia) or 296 (`hedera`). The origin
  must be in `PLATFORM_ORIGINS` (comma-separated; default `http://localhost:5173,http://127.0.0.1:5173,https://hatchery-iota.vercel.app`).
  Verify re-checks domain, URI (allowed, and equal to the request's Origin when one is sent), chain id, address, nonce
  and expiry.
- **Pending sign-ins** are keyed by nonce (several may be pending per address; one attempt never touches another's),
  expire after 10 min, and are capped at 10 000 (the oldest is dropped).
- **The site** signs only a message whose domain is its own host, whose address is the connected one and whose chain id
  is the selected network's. It sends the token and runs sign-in/signup only against its build-time API
  (`VITE_API_URL`); `?api=` changes where public tree reads go, never where the token goes.
- **Funds** (deposit model): `rootEvmAddress` is the root account's long-zero address, what MetaMask on Hedera sends
  tUSD (`transfer` on `tokenAddress`, the tUSD contract of `config/hedera.json`) and HBAR (native value, 18 decimals on
  the JSON-RPC relay) to. `tusd.free` = the root's tUSD balance minus the allowances it has outstanding to its Hedera
  traders (never below 0): handed to the traders at the next epoch, or withdrawable. `tusd.allocated` = those
  allowances; `tusd.inTraders` = tUSD the traders hold. `hbar.root` from the mirror node. tUSD reads go through the
  Hedera JSON-RPC relay. Cached 10 s per user.
- **Withdraw**: from the caller's own root (signed by the root key) to the owner's own wallet only: tUSD (an ERC-20
  on Hedera EVM) to the owner's EVM address for both kinds (for a `hedera` owner that is the address MetaMask signs
  with, the account's alias); HBAR to the `hedera` owner's account id, or to the `evm` owner's address (Hedera takes
  an EVM address as an alias). Limits: tUSD up to `tusd.free` (read fresh, never cached), HBAR up to the root's HBAR
  minus a 1 HBAR reserve for its fees. Each withdrawal is logged to the user's tree (`intervention`,
  `{ action: 'withdraw', asset, amount, to, txId }`, with the tx id) through the user's engine, or to its journal
  while the engine is not running.
- **Rate limits** (per client IP, fixed window, in memory): nonce 20/min, verify 10/min, signup 3/hour, withdraw
  10/hour, ENS search and name lookups 60/min (shared); 429
  `{ error }` past them. The IP is the socket's, or `X-Forwarded-For` when `TRUST_PROXY=1` (only behind a proxy).
- **CORS**: public reads (including `/api/ens/*`) allow any origin; `/api/auth/*`, `/api/me`, `/api/me/visibility`,
  `/api/signup` and `/api/withdraw` grant only
  `PLATFORM_ORIGINS`.
- **Signup errors** (`error` in `/api/users/:username` and `/api/me`) are generic and name the failed step only:
  `setting up the ENS name failed`, `creating the root account failed`, `building the root agent failed` or
  `spawning the first desk failed` (chain errors can carry the RPC URL and its API key; records from before the
  deposit model may say `minting the test capital failed`). The full error goes to the platform's console only; any URL in an older stored error is served as `[url]`.
- **Token**: `base64url(JSON payload) + '.' + base64url(HMAC-SHA256(payload, PLATFORM_SECRET))`, payload
  `{ a: address, k: kind, h?: accountId, exp }`, valid 7 days.
- **Hedera sign-in**: the signature is checked like EVM; the account id comes from the Hedera mirror node
  (`/api/v1/accounts/<evm address>`).
- **Username rules**: `^[a-z][a-z0-9-]{1,18}[a-z0-9]$` (3-20 chars); reserved names refused (`hatchery`, `www`, `api`,
  `app`, `admin`, `root`, `platform`, `elder`, `warden`, `notary`, `embassy`, `gate`, `scout`, `purse`).
- **Visibility**: a tree is public by default. A private tree answers every `/api/u/:username/*` read,
  `/api/users/:username`, the ENS search and `/api/ens/name/:name` exactly as an unknown user does (404, same body), to
  everyone but its owner; the owner's own reads send `Authorization: Bearer` (the site does so only to its built-in
  API). Private only hides the tree on Hatchery: its ENS names and records stay public on chain.
- **ENS search**: the index is every agent name of every ready, visible tree plus each root name
  `<username>.hatchery.eth`, any status (retired agents too). Order: exact name, then names starting with `q`, then
  labels (the first DNS label) starting with `q`, then substrings; ties by depth (labels below the user's root, root = 0)
  then name; at most 50 (`truncated` when more matched). Tree files are cached 30 s per user; visibility is read from
  the registry on every request, so a tree made private disappears at once.
- **ENS name**: the username is the label right before the platform name (`ENS_PARENT_NAME`). `node` and each `subtree`
  entry are `{ name, label, role, status, rep, depth, parent, instrument?, venue?, topic?, generation? }`; `subtree` is
  the node then every node whose name ends with `.` + name, by depth then name, active and retired, capped at 300
  (`truncated`). `ens.records` holds whichever of `hatchery.kind`, `role`, `parent`, `hatchery.rep`, `hatchery.desk`,
  `status`, `limit`, `description` are set on chain, `addr60` the name's ETH address when set; read read-only through
  the Universal Resolver (`createEnsReader`), cached 60 s per name. A failed or slow (8 s) read gives `ens: null` and
  `ensError: 'could not read ENS right now'` (never the raw error). `ensAppUrl` is
  `https://sepolia.app.ens.domains/<name>`.
- **Reads are public** for public trees (anyone can view them by username); only signup needs a token. Engine actions (run
  epoch, prune) are not exposed in v3: each user's tree runs on the platform's schedule.

## Signup flow (server, as a background job)

0. Admission, before anything is reserved or spent (every signup costs the operator ~11 HBAR (5 for the root, 2 per
   trader, account fees), Sepolia gas and an engine for good; all limits from the env):
   - at most `PLATFORM_MAX_USERS` users (default 25) and `SIGNUP_DAILY_MAX` new signups per rolling 24 h (default 20,
     counted in `platform.json` `signups: number[]` so a restart does not reset it); 429 past either. The owner's retry
     of a failed signup is not a new user.
   - one signup in flight at a time: another request while one is admitted or its job runs gets 429 "another signup is
     being set up, try again in a few minutes" (never queued).
   - the wallet's own testnet funds: `evm` at least `SIGNUP_MIN_SEPOLIA_ETH` (default 0.005) on Sepolia, `hedera` at
     least `SIGNUP_MIN_HBAR` (default 5) per the mirror node; 403 with the faucet otherwise.
1. Validate name; check registry and ENS (`isRegistered`). Record `claiming` (reserves the name).
2. ENS: `createSubname('hatchery.eth', username, platformOwner)`, then the records in decision 2.
3. Hedera: root account (5 HBAR fee float). No tUSD is minted: the user funds the tree from the dashboard.
   Record `spawning`.
4. `initUserRoot(ctx, 0)`: root topics, elder, root ENS records on `<username>.hatchery.eth` (no new subname: step 2
   made it).
5. `spawnDesk(hbar-desk, { capital: 0, traderHbar: 2 })` under the user's root with the user's Hedera venue (root =
   the user's root account): no allowances yet, caps at 25 USD. The site says "your own root agent is created; fund it
   from your dashboard".
6. Record `ready`. The platform loop starts the user's engine. Any failure → `failed` with a generic error naming the
   step; the name stays reserved for that owner, who can retry by calling signup again with the same name.
7. Stop: the platform halts the runners, waits (up to 2 min) for running epochs, seals and the signup job, then
   releases every user's lock and exits. Its engine locks install no signal handlers (`handleSignals: false`).

## Engine changes

- `buildLiveCtx(env, dataDir, root?)`: `root = { name, accountId, key }` overrides the operator root.
- `hederaIO(env, root?)`: root writes and the root address from the user's root account (Hedera SDK, long-zero address).
- `initUserRoot(ctx, budget)`: like `initRoot`, without creating the root's ENS subname.
- `scripts/platform.ts`: API + keeper + per-user runner/epoch/seal loops (epoch minutes, report minutes from flags).
  Each user epoch passes `rootFreeUsd` (deposits join the split), `fuel: userFuel(...)` (trader fee HBAR from the
  user's root) and `feeHbar: 2`; the operator no longer tops up any user root.
- `spawnDesk(spec, ctx, venue, { capital?, traderHbar? })`: capital 0 means no allowances and caps at 25 USD.
- `runEpochV2(..., { rootFreeUsd? })`: the money pool is `sum of desk values + rootFreeUsd()` (0 and a `finding`
  `root-free-balance` when it cannot be read).
- `platform/funds.ts`: `topUpFrom(port, from, fromKey, to, min, target, reserve)`, `userFuel`, `readFunds`,
  `rootFreeUsd`, `fundsService` (the API's funds and withdraw logic); the live adapters are in `platform/live.ts`.
- Docker: the image's default command stays the read-only API; `platform.ts` runs with the data dir mounted
  read-write and the secrets passed at run time (never baked).

## Constraints

- Testnets only; never bake `.env`/keys into the image; one writer per data directory.
- Existing tests keep passing; every new rule gets a failing test first.

## Not in v3 (follow-ups)

- Users adding more desks or Sepolia desks from the dashboard; HashPack; actions per user.
- Withdrawing money a trader holds (only the root's free balance can be withdrawn; a trader's share comes back to the
  root as reputation moves it).
