# Hatchery platform (v3): the API, the price keeper, signups and every user's agent tree, in one small process.
# The image holds code only: no .env, no keys, no data. Settings and secrets come from the environment at run time.
# State: with DATABASE_URL (and KEY_ENCRYPTION_SECRET) everything lives in Postgres and the container is stateless (no
# disk needed); without it, the data directory (users' trees and agent keys) must be a persistent disk mounted at /data.
#   docker build -t hatchery .
#   docker run -p 8787:8787 --env-file <your env file with DATABASE_URL and KEY_ENCRYPTION_SECRET> hatchery
#   docker run -p 8787:8787 -v "$PWD/data:/data" --env-file <your env file> hatchery   # files instead of a database
# Read-only API only (no keys): docker run -p 8787:8787 -v "$PWD/data:/data:ro" -e ACTIONS=off -e HEDERA_OPERATOR_ID=0.0.x hatchery node dist/bundle/serve.mjs

# ---- build: compile the TypeScript entry points to two JS files (no tsx at run time) ----
FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY engine/package.json engine/
RUN pnpm install --frozen-lockfile --filter @hatchery/engine
COPY engine/tsconfig.json engine/
COPY engine/src engine/src
COPY engine/scripts engine/scripts
RUN pnpm -C engine run build

# ---- run: production dependencies only ----
FROM node:24-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY engine/package.json engine/
RUN pnpm install --frozen-lockfile --prod --filter @hatchery/engine && pnpm store prune
COPY --from=build /app/engine/dist engine/dist
COPY engine/abi engine/abi
COPY config config
COPY templates templates
# Demo profile for a 512 MB host: capped heap, smart money from the shipped snapshot (no 38 MB leaderboard download),
# a smaller model-call budget per tree. All can be overridden by the host's environment.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data \
    NODE_OPTIONS=--max-old-space-size=300 SMART_CANDIDATES=/app/config/smart-candidates.json COMPUTE_POOL=60
WORKDIR /app/engine
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Runs as root so it can write the host's mounted disk when one is used (Render mounts it root-owned).
CMD ["node", "dist/bundle/platform.mjs", "--epoch-min", "30"]
