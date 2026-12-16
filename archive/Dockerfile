# Build from the repository root: docker build -f archive/Dockerfile -t radica-archive .
# The archive has no dependencies of its own: its imports into attester/ and ui/ resolve to attester/node_modules.
FROM node:22-slim
WORKDIR /app
COPY donate-app/src/lib.js donate-app/src/config.js donate-app/src/
COPY shared/ shared/
COPY ui/src/wasm/log.wasm ui/src/wasm/contract.wasm ui/src/wasm/
COPY ui/package.json ui/
COPY ui/src/*.ts ui/src/
COPY attester/package.json attester/package-lock.json attester/
RUN cd attester && npm ci --omit=dev && ln -s /app/attester/node_modules /app/node_modules
COPY attester/src attester/src
COPY archive/package.json archive/
COPY archive/src archive/src
RUN mkdir -p /data/archive && chown -R node:node /data
ENV DATA_DIR=/data/archive
VOLUME /data
USER node
WORKDIR /app/archive
CMD ["node", "--experimental-strip-types", "src/main.js"]
