# Single-origin Azure Container Apps / Azure App Service image:
# Serves BOTH the 3D frontend (dist/) AND the 120Hz RocketSim WebSocket server on one port!
# Build from repository root: docker build -f server/Dockerfile -t car-soccer-azure .

FROM node:22-alpine AS web-builder
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app

COPY server/package.json ./server/package.json
RUN cd server && npm install --omit=dev

COPY --from=web-builder /build/dist ./dist
COPY public/rocketsim.js ./public/rocketsim.js
COPY public/rocketsim.wasm ./public/rocketsim.wasm
COPY server/index.mjs ./server/index.mjs

ENV PORT=8787
EXPOSE 8787

CMD ["node", "server/index.mjs"]
