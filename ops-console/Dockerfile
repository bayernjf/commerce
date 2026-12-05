# ops-console — Astro SSR (@astrojs/node standalone) production image.
# Build context is the commerce monorepo root, not this directory:
#   docker build -f ops-console/Dockerfile .
# The root package-lock owns the workspace dependency graph; keeping one lock
# avoids a second standalone graph that would drift from commerce.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY ops-console/package.json ./ops-console/package.json
RUN npm ci --workspace ops-console --include-workspace-root=false
COPY ops-console ./ops-console
RUN npm run build --workspace ops-console

FROM node:22-slim AS run
WORKDIR /app
ENV NODE_ENV=production
# Production deps only: the standalone server still needs `react`/`react-dom`/
# `astro`/`@astrojs/*` at render time, all of which are runtime dependencies.
COPY package.json package-lock.json ./
COPY ops-console/package.json ./ops-console/package.json
RUN npm ci --omit=dev --workspace ops-console --include-workspace-root=false && npm cache clean --force
COPY --from=build /app/ops-console/dist ./ops-console/dist
WORKDIR /app/ops-console

# OPS_HOST is overridden to 0.0.0.0 at run time (config.ts defaults to 127.0.0.1,
# which would never receive a mapped port inside the container).
EXPOSE 3022
CMD ["node", "--experimental-sqlite", "dist/server/entry.mjs"]
