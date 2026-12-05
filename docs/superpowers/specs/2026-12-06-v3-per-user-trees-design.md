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
3. **The user's root agent**: a new Hedera account created by the operator (`createChildAccount(operatorKey, 30)`,
   control [rootKey, operatorKey]). Its key is stored with the user's keys. It owns the tree's topics and holds the
   tree's tUSD; root writes go through the Hedera SDK signed by that key (long-zero address on the EVM).
4. **Capital** *(builder call)*: testnet only. At signup the platform mints the desk's capital in test tUSD
   (`MockERC20.mint`, public) to the new root, plus 30 HBAR for fees. No real funds anywhere.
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
           | 'ready' | 'failed', error?, rootAccountId?, desks: string[], createdAt }
  signups?: number[]   // unix seconds of new signups in the last 24 h (daily cap)
  ownerKey = `${kind}:${address lowercase}`
  ```
- `data/users/<username>/`: `tree.json`, `keys.json`, `journal/`, `ens-queue.json`, `engine.lock` (same files as today).

## API contract (the site and the engine both follow this)

All JSON. `Authorization: Bearer <token>` where marked (auth).

| Method | Path | In | Out |
|---|---|---|---|
| GET | `/api/auth/nonce?address=0x…&kind=evm\|hedera` | `Origin` header in `PLATFORM_ORIGINS` | `{ nonce, message }` (message is what the wallet signs; single use, 10 min); 403 when the Origin is missing or not allowed; 400 bad address or kind |
| POST | `/api/auth/verify` | `{ message, signature }` (the message exactly as issued) | `{ token, address, kind, accountId?, username: string \| null }`; 400 not a sign-in message; 401 bad signature, unknown/used/expired nonce, a message that is not the one issued, or an `Origin` other than the message's URI; for `hedera` 400 when the address has no Hedera account |
| GET | `/api/me` (auth) | | `{ address, kind, accountId?, username: string \| null, status?: User['status'], error? }` |
| POST | `/api/signup` (auth) | `{ username }` | 202 `{ username, status: 'claiming' }`; 400 `{ error }` invalid name; 403 `{ error }` the wallet holds too little testnet funds (says how much and which faucet); 409 `{ error }` taken or this wallet already has a username; 429 `{ error }` platform full, daily cap reached, another signup is being set up, or the per-IP limit; 502 `{ error }` a balance or ENS check could not be made |
| GET | `/api/users/:username` | | `{ username, rootName, status, owner, createdAt, error? }` or 404 |
| GET | `/api/u/:username/snapshot` | | same shape as today's `/api/snapshot`, for that user's tree (404 until ready) |
| GET | `/api/u/:username/epochs/:n/leaves` | | same as today's `/api/epochs/:n/leaves` |
| GET | `/api/u/:username/proofs/:leafId` | | same as today's `/api/proofs/:leafId` |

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
- **Rate limits** (per client IP, fixed window, in memory): nonce 20/min, verify 10/min, signup 3/hour; 429
  `{ error }` past them. The IP is the socket's, or `X-Forwarded-For` when `TRUST_PROXY=1` (only behind a proxy).
- **CORS**: public reads allow any origin; `/api/auth/*`, `/api/me` and `/api/signup` grant only `PLATFORM_ORIGINS`.
- **Signup errors** (`error` in `/api/users/:username` and `/api/me`) are generic and name the failed step only:
  `setting up the ENS name failed`, `creating the root account failed`, `minting the test capital failed`,
  `building the root agent failed` or `spawning the first desk failed` (chain errors can carry the RPC URL and its API
  key). The full error goes to the platform's console only; any URL in an older stored error is served as `[url]`.
- **Token**: `base64url(JSON payload) + '.' + base64url(HMAC-SHA256(payload, PLATFORM_SECRET))`, payload
  `{ a: address, k: kind, h?: accountId, exp }`, valid 7 days.
- **Hedera sign-in**: the signature is checked like EVM; the account id comes from the Hedera mirror node
  (`/api/v1/accounts/<evm address>`).
- **Username rules**: `^[a-z][a-z0-9-]{1,18}[a-z0-9]$` (3-20 chars); reserved names refused (`hatchery`, `www`, `api`,
  `app`, `admin`, `root`, `platform`, `elder`, `warden`, `notary`, `embassy`, `gate`, `scout`, `purse`).
- **Reads are public** (anyone can view any user's tree by username); only signup needs a token. Engine actions (run
  epoch, prune) are not exposed in v3: each user's tree runs on the platform's schedule.

## Signup flow (server, as a background job)

0. Admission, before anything is reserved or spent (every signup costs the operator ~30 HBAR, Sepolia gas, minted
   tUSD and an engine for good; all limits from the env):
   - at most `PLATFORM_MAX_USERS` users (default 25) and `SIGNUP_DAILY_MAX` new signups per rolling 24 h (default 20,
     counted in `platform.json` `signups: number[]` so a restart does not reset it); 429 past either. The owner's retry
     of a failed signup is not a new user.
   - one signup in flight at a time: another request while one is admitted or its job runs gets 429 "another signup is
     being set up, try again in a few minutes" (never queued).
   - the wallet's own testnet funds: `evm` at least `SIGNUP_MIN_SEPOLIA_ETH` (default 0.005) on Sepolia, `hedera` at
     least `SIGNUP_MIN_HBAR` (default 5) per the mirror node; 403 with the faucet otherwise.
1. Validate name; check registry and ENS (`isRegistered`). Record `claiming` (reserves the name).
2. ENS: `createSubname('hatchery.eth', username, platformOwner)`, then the records in decision 2.
3. Hedera: root account (30 HBAR), mint tUSD = desk capital to it. Record `spawning`.
4. `initUserRoot`: root topics, elder, root ENS records on `<username>.hatchery.eth` (no new subname: step 2 made it).
5. `spawnDesk(hbar-desk)` under the user's root with the user's Hedera venue (root = the user's root account).
6. Record `ready`. The platform loop starts the user's engine. Any failure → `failed` with a generic error naming the
   step; the name stays reserved for that owner, who can retry by calling signup again with the same name.
7. Stop: the platform halts the runners, waits (up to 2 min) for running epochs, seals and the signup job, then
   releases every user's lock and exits. Its engine locks install no signal handlers (`handleSignals: false`).

## Engine changes

- `buildLiveCtx(env, dataDir, root?)`: `root = { name, accountId, key }` overrides the operator root.
- `hederaIO(env, root?)`: root writes and the root address from the user's root account (Hedera SDK, long-zero address).
- `initUserRoot(ctx, budget)`: like `initRoot`, without creating the root's ENS subname.
- `scripts/platform.ts`: API + keeper + per-user runner/epoch/seal loops (epoch minutes, report minutes from flags).
- Docker: the image's default command stays the read-only API; `platform.ts` runs with the data dir mounted
  read-write and the secrets passed at run time (never baked).

## Constraints

- Testnets only; never bake `.env`/keys into the image; one writer per data directory.
- Existing tests keep passing; every new rule gets a failing test first.

## Not in v3 (follow-ups)

- Users adding more desks or Sepolia desks from the dashboard; withdrawing; HashPack; actions per user.
