# The Trigram server image (ADR-0011): built app + Node API server. Settings come from environment variables (server/config.ts).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run build:server && npm run build:optimizer

# The optimizer pod (TRI-50): untrusted files are parsed here, by sharp and Chromium. Build it with `--target optimizer`.
# It holds no database or bucket credentials; the chart adds the network policy and the resource limits.
FROM node:22-slim AS optimizer
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npx playwright install --with-deps chromium && npm cache clean --force
ENV NODE_ENV=production HOME=/tmp CHROMIUM_NO_SANDBOX=1
COPY --from=build /app/dist-optimizer ./dist-optimizer
COPY optimizer/poster.html ./optimizer/poster.html
USER node
EXPOSE 8081
CMD ["node", "dist-optimizer/main.js"]

# Default target: the server.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# Only the server's own dependencies (pg, aws4fetch); the front end is already bundled into dist/.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY migrations/pg ./migrations/pg
USER node
EXPOSE 8080
CMD ["node", "dist-server/main.js"]
