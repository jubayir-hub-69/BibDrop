FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    TRUST_PROXY=true \
    FIBER_NETWORK=testnet \
    FIBER_CURRENCY=Fibt \
    CKB_RPC_URL=https://testnet.ckbapp.dev/ \
    SPONSOR_FIBER_RPC_URL=http://127.0.0.1:8227 \
    SELLER_FIBER_RPC_URL=http://127.0.0.1:8229 \
    RUST_LOG=warn \
    NODE_OPTIONS="--max-old-space-size=384"

# Native build deps for better-sqlite3, TLS roots for CKB RPC, tar for fnn archive,
# and DejaVu Sans so sharp renders crisp race bib typography on Linux.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      fonts-dejavu-core \
      g++ \
      make \
      python3 \
      tar \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy workspace manifests first for clean Docker layer caching.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY api/package.json ./api/package.json
COPY seller/package.json ./seller/package.json
COPY web/package.json ./web/package.json

# Install all workspace dependencies (keep optional deps so sharp's Linux prebuilt binary installs).
RUN npm ci --include=dev

# Copy backend packages, SQLite schema, and Fiber operational scripts.
COPY packages/shared ./packages/shared
COPY api ./api
COPY seller ./seller
COPY db ./db
COPY scripts ./scripts

# Build shared, Sponsor API, and Seller packer libraries.
RUN npm run build -w @bibdrop/shared \
 && npm run build -w @bibdrop/api \
 && npm run build -w @bibdrop/seller

# Download and SHA-256 verify native Linux fnn v0.10.1 into /app/.fiber-data/bin/.
RUN node scripts/fiber/install-fnn.mjs

# Pre-generate 40 rights-cleared EXIF-tagged sample race photos (Bibs 1001..1020, 2 angles each).
RUN node --import tsx scripts/generate-sample-photos.ts --bibs 20 --angles 2 --start-bib 1001 --out data/sample-source

EXPOSE 4000

# Run Node directly as PID 1 so SIGTERM flushes SQLite and both fnn RocksDB stores cleanly.
CMD ["node", "--import", "tsx", "scripts/railway-entrypoint.ts"]
