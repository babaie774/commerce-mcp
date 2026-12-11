# Build from the repo root: docker build -f web/Dockerfile .
# The chat panel imports the agent loop from ../src/agent, so the context is the whole repo.
FROM node:22-alpine AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci
# The shared agent code has type-only imports of the MCP SDK; let it find web's packages.
RUN ln -s /app/web/node_modules /app/node_modules
COPY src/agent ./src/agent
COPY web ./web
RUN cd web && npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0
COPY --from=build /app/web/.next/standalone ./
COPY --from=build /app/web/.next/static ./web/.next/static
USER node
EXPOSE 3001
CMD ["node", "web/server.js"]
