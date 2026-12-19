# =============================================================================
# Reson Production Multi-Stage Dockerfile (Node.js 22 LTS, zero secrets)
# =============================================================================

FROM node:22-slim AS builder
WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/brain-contract/package.json packages/brain-contract/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/tools/package.json packages/tools/package.json
COPY packages/mcp-server/package.json packages/mcp-server/package.json
COPY packages/brain-runtime/package.json packages/brain-runtime/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/bell-agent/package.json apps/bell-agent/package.json

RUN npm ci --no-audit --no-fund

# Copy source and build all workspaces
COPY packages ./packages
COPY apps ./apps
COPY governance ./governance
COPY scripts ./scripts

RUN npm run build --workspace=@reson/core \
 && npm run build --workspace=@reson/brain-contract \
 && npm run build --workspace=@reson/db \
 && npm run build --workspace=@reson/tools \
 && npm run build --workspace=@reson/mcp-server \
 && npm run build --workspace=@reson/brain-runtime \
 && npm run build --workspace=@reson/server \
 && npm run build --workspace=@reson/web

FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3480 \
    BRAIN_ENGINE=mastra \
    DATA_DIR=/app/data \
    APP_DB_PATH=/app/data/app.db \
    INTEL_DB_PATH=/app/data/intel.db \
    GOVERNANCE_DIR=/app/governance

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/brain-contract/package.json packages/brain-contract/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/tools/package.json packages/tools/package.json
COPY packages/mcp-server/package.json packages/mcp-server/package.json
COPY packages/brain-runtime/package.json packages/brain-runtime/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/bell-agent/package.json apps/bell-agent/package.json

RUN npm ci --omit=dev --no-audit --no-fund

COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/brain-contract/dist ./packages/brain-contract/dist
COPY --from=builder /app/packages/db/dist ./packages/db/dist
COPY --from=builder /app/packages/tools/dist ./packages/tools/dist
COPY --from=builder /app/packages/mcp-server/dist ./packages/mcp-server/dist
COPY --from=builder /app/packages/brain-runtime/dist ./packages/brain-runtime/dist
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/governance ./governance
COPY --from=builder /app/scripts/health-check.mjs ./scripts/health-check.mjs

RUN mkdir -p /app/data && chown -R node:node /app/data /app/governance

USER node
EXPOSE 3480
VOLUME ["/app/data", "/app/governance"]

HEALTHCHECK --interval=30s --timeout=6s --start-period=15s --retries=3 \
  CMD ["node", "/app/scripts/health-check.mjs", "--url=http://127.0.0.1:3480", "--json"]

CMD ["node", "--no-warnings", "apps/server/dist/index.js"]
