# EnterpriseX API + worker image (same image, different command). NOT BUILT in the authoring environment (no Docker available).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace apps/api --include-workspace-root

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY apps/api apps/api
COPY database database
# non-root; the process only needs to write the attachment store
RUN mkdir -p /data/storage && chown -R node:node /data/storage /app
USER node
ENV STORAGE_DIR=/data/storage API_PORT=4100 API_HOST=0.0.0.0
WORKDIR /app/apps/api
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:4100/health || exit 1
# tsx runs TypeScript directly (documented trade-off in DECISIONS.md: fewer moving parts than a separate build stage)
CMD ["node", "--import", "tsx", "src/server.ts"]
