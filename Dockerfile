# The Trigram server image (ADR-0011): built app + Node API server. Settings come from environment variables (server/config.ts).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run build:server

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
