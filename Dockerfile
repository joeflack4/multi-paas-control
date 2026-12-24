# Control as one container. It runs the built server as a user that isn't root. See docs/going-online.md.
# The base image is pinned, so that a build can't get another one. Newer: docker buildx imagetools inspect node:22-slim
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY src ./src
# vite.config.ts names the made-up answers of the page tests, so vite has to find them. They stay in this stage
COPY e2e ./e2e
RUN npm run build

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS modules
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
# NODE_ENV=production also means that the server refuses CONTROL_DEV=1
ENV NODE_ENV=production CONTROL_HOST=0.0.0.0 PORT=8080
WORKDIR /app
COPY package.json ./
COPY --from=modules /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# For `node dist/server/cli.js migrate`, run on its own with the database owner's user
COPY migrations ./migrations
USER node
EXPOSE 8080
CMD ["node", "dist/server/main.js"]
