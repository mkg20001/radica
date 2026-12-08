# Build from the repository root: docker compose -f attester/docker-compose.yml up -d
FROM node:22-slim
# the image scanner's native core opens the system libcurl (model download, licence)
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY donate-app/src/lib.js donate-app/src/config.js donate-app/src/
COPY shared/ shared/
COPY ui/src/wasm/log.wasm ui/src/wasm/contract.wasm ui/src/wasm/media.wasm ui/src/wasm/
COPY ui/src/legacy.ts ui/src/
COPY attester/package.json attester/package-lock.json attester/
RUN cd attester && npm ci --omit=dev
COPY attester/src attester/src
WORKDIR /app/attester
CMD ["node", "src/main.js"]
