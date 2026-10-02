# --- Build stage: full devDependencies, compiles TypeScript ---
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
ARG GIT_COMMIT_HASH
ENV GIT_COMMIT_HASH=${GIT_COMMIT_HASH}
RUN npm run build

# --- Runtime stage: production deps only, compiled output only, non-root ---
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# Applied by dist/migrate.js on boot: schema.sql to an empty database,
# migrations/ to an existing one.
COPY schema.sql ./
COPY migrations ./migrations
ARG GIT_COMMIT_HASH
ENV GIT_COMMIT_HASH=${GIT_COMMIT_HASH}

# node:*-alpine ships an unprivileged `node` user (uid 1000) out of the box.
USER node

EXPOSE 3000
# node directly, not `npm start`: as PID 1, npm does not reliably pass SIGTERM
# on to the server, which then gets killed mid-request on `docker stop`.
CMD ["node", "dist/index.js"]
