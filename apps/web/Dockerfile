# EnterpriseX web (Next.js standalone). NOT BUILT in the authoring environment (no Docker available).
# API_INTERNAL_URL is read at BUILD time by next.config.ts rewrites, so pass it as a build arg.
FROM node:22-alpine AS build
WORKDIR /app
ARG API_INTERNAL_URL=http://api:4100
ARG NEXT_PUBLIC_SHOW_DEMO_ACCOUNTS=false
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_PUBLIC_SHOW_DEMO_ACCOUNTS=$NEXT_PUBLIC_SHOW_DEMO_ACCOUNTS NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
RUN npm ci --workspace apps/web --include-workspace-root
COPY apps/web apps/web
RUN npm -w apps/web run build

FROM node:22-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3310 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
USER node
EXPOSE 3310
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3310/login >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
