# ERD editor: Next.js pages, REST API and collaboration WebSocket in one Node process (server/index.ts).
# The server imports TypeScript from src/ directly (Node type stripping), so the image keeps the source tree
# instead of using Next's standalone output.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY next.config.ts tsconfig.json ./
COPY server ./server
COPY src ./src
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "server/index.ts", "--production"]
