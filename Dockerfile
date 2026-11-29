# syntax=docker/dockerfile:1.7
# ---------- 1. build: install everything, build frontend + backend ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV CI=true
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY backend backend
COPY frontend frontend
RUN npm run build
# Drop dev dependencies for the runtime image (keeps the generated Prisma client).
RUN npm prune --omit=dev --no-audit --no-fund

# ---------- 2. runtime ----------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    TMP_DIR=/tmp \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    NODE_OPTIONS=--max-old-space-size=384
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg openssl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/backend/package.json ./backend/package.json
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
COPY --from=build --chown=node:node /app/backend/prisma ./backend/prisma
COPY --from=build --chown=node:node /app/frontend/dist ./frontend/dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Migrations run at start (uses DIRECT_URL, the non-pooled Neon connection), then the server.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy --schema backend/prisma/schema.prisma && node backend/dist/server.js"]
