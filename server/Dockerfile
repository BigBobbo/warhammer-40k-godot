# syntax=docker/dockerfile:1
#
# Relay server image (Fly app warhammer-40k-godot). Build context = the repo root, so the web/
# build can be part of the image (.llm/phase0-workspace-design.md §3.3):
#
#   docker build -f server/Dockerfile -t w40k:t .
#   flyctl deploy . --config server/fly.toml --dockerfile server/Dockerfile --remote-only
#
# What the context holds is decided by the allow-list in the repo-root .dockerignore.
# Note: Dockerfile comments must be on their own line; a "# ..." after an instruction is
# read as arguments.

# --- web: build web/ into web/dist --------------------------------------------------------------
FROM node:22-alpine AS web
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /repo
COPY web/ web/
COPY 40k/data/version_history.json 40k/data/version_history.json
# Facade targets only (web/ packages re-export server/public files until each app moves).
# Delete at S8.
COPY server/public/ server/public/
# --if-present + mkdir -p dist (A7): until Phase 0 S5 web/ has no "build" script, and
# COPY --from=web of a missing dist fails the image build. Source maps stay out of the image (A5).
RUN cd web && npm ci && npm run build --if-present && mkdir -p dist && find dist -name '*.map' -delete

# --- deps: the relay's production node_modules (better-sqlite3 builds natively here) -----------
# node:20-alpine -> node:22-alpine in S4b (own commit).
FROM node:20-alpine AS deps
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

# --- runtime ----------------------------------------------------------------------------------
# node:20-alpine -> node:22-alpine in S4b.
FROM node:20-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY server/relay-server.js server/calc-advise.js server/package.json ./
# Delete at S8.
COPY server/public/ ./public/
COPY --from=web /repo/web/dist ./dist
# Ordered static roots, first match wins (relay STATIC_DIRS, Phase 0 S3). -> /app/dist at S8.
ENV STATIC_DIRS=/app/dist:/app/public
RUN mkdir -p /data
EXPOSE 9080
CMD ["node", "relay-server.js"]
