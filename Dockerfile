# Build stage: compile the TypeScript with the dev dependencies.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY api ./api
RUN npm run build

# Runtime stage: only the compiled app and its runtime dependencies.
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY swagger.yaml ./

# Still runs as root: the .env file is mounted from the host and may only be
# readable by root. Add `USER node` once that file is readable by uid 1000.
EXPOSE 3000
# Node itself as PID 1, so `docker stop` (SIGTERM) reaches the app.
CMD ["node", "dist/api/index.js"]
