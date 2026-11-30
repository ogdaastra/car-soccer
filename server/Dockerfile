FROM node:22-alpine

WORKDIR /app

COPY server/package.json ./server/package.json
RUN cd server && npm install --omit=dev

COPY public/rocketsim.js ./public/rocketsim.js
COPY public/rocketsim.wasm ./public/rocketsim.wasm
COPY server/index.mjs ./server/index.mjs

ENV PORT=8787
EXPOSE 8787

CMD ["node", "server/index.mjs"]
