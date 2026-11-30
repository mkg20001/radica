# Build from the repository root: docker compose -f bridge-matrix/docker-compose.yml up -d --build
# The bridge has no dependencies of its own: its relative imports into attester/ resolve to attester/node_modules.
FROM node:22-slim
WORKDIR /app
COPY donate-app/src/lib.js donate-app/src/config.js donate-app/src/
COPY shared/ shared/
COPY ui/src/wasm/log.wasm ui/src/wasm/contract.wasm ui/src/wasm/
COPY attester/package.json attester/package-lock.json attester/
RUN cd attester && npm ci --omit=dev
COPY attester/src attester/src
COPY bridge-matrix/package.json bridge-matrix/
COPY bridge-matrix/src bridge-matrix/src
# /data holds bridge.key (mode 600) and bridge.json; created here so a fresh named volume is owned by the node user.
RUN mkdir -p /data && chown node:node /data
ENV DATA_DIR=/data
VOLUME /data
USER node
WORKDIR /app/bridge-matrix
CMD ["node", "src/main.js"]
