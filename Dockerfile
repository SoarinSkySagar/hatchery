# Hatchery read-only API (the dashboard's backend).
# The image holds code only: no .env, no keys, no data. Mount the data directory and pass settings at run time:
#   docker run -p 8787:8787 -v "$PWD/data:/data:ro" -e HEDERA_OPERATOR_ID=0.0.x -e SEPOLIA_RPC_URL=... hatchery-api
FROM node:24-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY engine/package.json engine/
RUN pnpm install --frozen-lockfile --filter @hatchery/engine
COPY engine/tsconfig.json engine/
COPY engine/abi engine/abi
COPY engine/src engine/src
COPY engine/scripts engine/scripts
COPY config config
# Read-only (no signing key is loaded), listening on all interfaces inside the container
ENV ACTIONS=off HOST=0.0.0.0 PORT=8787 DATA_DIR=/data NODE_ENV=production
WORKDIR /app/engine
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "scripts/serve.ts"]
