#!/usr/bin/env tsx
/**
 * Single-container 24/7 production entrypoint for Railway (or any Linux Docker host
 * with a persistent volume mounted at `/data`).
 *
 * Lifecycle:
 *   1. Binds `.fiber-data/sponsor` and `.fiber-data/seller` to persistent storage under
 *      `RAILWAY_VOLUME_MOUNT_PATH` (default `/data`) so CKB keys, RocksDB channel state,
 *      SQLite WAL database, and sealed ciphertext blobs survive every redeploy.
 *   2. Persists auto-generated internal keys (Fiber keystore passwords, session secret,
 *      seal keys, staging API key) in `/data/.railway-runtime.json` (mode `0600`, NEVER
 *      logged) unless explicitly supplied via environment variables.
 *   3. Bootstraps and launches both native Linux Fiber v0.10.1 testnet nodes
 *      (`sponsor` :8227 and `seller` :8229), verifies CKB Pudge testnet `chain_hash`,
 *      connects peers locally, and prints ONLY the two public `ckt1...` funding addresses.
 *   4. Starts the real Sponsor API immediately on `0.0.0.0:$PORT` so `/api/health` passes.
 *   5. In the background, once both nodes are funded from https://faucet.nervos.org/,
 *      automatically opens a private CKB Fiber channel (default 500 tCKB), waits for
 *      `ChannelReady` on both nodes, and stages 40 30-day real testnet photo offers
 *      (Bibs #1001..#1020, 2 angles each) for event `bibdrop-live-testnet-5k` — then closes
 *      the local Seller store so Seller Gallery stays offline during live runner claims.
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  BibDropRepository,
  BlobStore,
  createApp,
  loadConfig,
  openDatabase,
} from '../api/dist/index.js';
import {
  FiberRpcClient,
  isChannelReady,
  normalizeFiberPubkey,
  type FiberChannel,
} from '../api/dist/fiber/index.js';
import {
  SellerStore,
  SponsorStageClient,
  packAndStagePhoto,
} from '../seller/dist/index.js';
import {
  FiberCurrency,
  MAX_FIBER_CKB_SHANNONS,
  bigintToHexQuantity,
  createLogger,
  decodeCkbAddress,
  encodeCkbAddress,
  formatCkb,
  hexQuantityToBigInt,
  maskHex,
  parseCkbToShannons,
  sha256Hex,
} from '@bibdrop/shared';
import {
  FIBER_DATA_DIR,
  NODE_ROLES,
  REPO_ROOT,
  ensureSponsorSellerConnected,
  getCkbRpcUrl,
  getNodeSpec,
  parseDotEnv,
  queryCkbCellsCapacity,
  type NodeSpec,
} from './fiber/_common.js';
import { setupNodes } from './fiber/setup-nodes.js';
import { startNodes } from './fiber/start-nodes.js';
import { stopNodes } from './fiber/stop-nodes.js';
import { generateSamplePhotos, type SamplePhotoManifestEntry } from './generate-sample-photos.js';

const SEED_EVENT_SLUG = 'bibdrop-live-testnet-5k';
const SEED_EVENT_NAME = 'BibDrop Live Testnet 5K';
const SEED_EVENT_CAP_SHANNONS = 5_005_000_000n; // 50.05 tCKB (50 claims @ 1 tCKB + 0.001 max fee)
const SEED_OFFER_PRICE_SHANNONS = 100_000_000n; // 1 tCKB
const SEED_OFFER_MAX_FEE_SHANNONS = 100_000n; // 0.001 tCKB
const SEED_OFFER_MAX_FEE_RATE = 5;
const SEED_INVOICE_EXPIRY_SECONDS = 30 * 24 * 3600; // 30 days (2,592,000 s)
const MIN_FRESH_INVOICE_MS = 24 * 3600 * 1000; // Re-stage if < 24h remaining
const MIN_SELLER_RESERVE_SHANNONS = 100_0000_0000n; // 100 tCKB V2 reserve
const MAX_FNN_LOG_BYTES = 5 * 1024 * 1024; // 5 MiB cap per fnn log file on volume
const BOOTSTRAP_POLL_MS = 30_000;
const WATCHDOG_POLL_MS = 60_000;
const SAMPLE_SOURCE_DIR = path.join(REPO_ROOT, 'data', 'sample-source');
const SAMPLE_MANIFEST_PATH = path.join(SAMPLE_SOURCE_DIR, 'manifest.json');
const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;

interface PersistedRuntimeState {
  sponsorSessionSecret: string;
  sponsorSealKey: string;
  sellerSealKey: string;
  sellerStagingApiKey: string;
  sponsorFiberKeyPassword: string;
  sellerFiberKeyPassword: string;
}

function readEnvTrimmed(key: string): string | undefined {
  const raw = process.env[key];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.startsWith('CHANGE_ME')) {
    return undefined;
  }
  return trimmed;
}

function isFalseFlag(key: string): boolean {
  const val = readEnvTrimmed(key)?.toLowerCase();
  return val === 'false' || val === '0' || val === 'no' || val === 'off';
}

function ensureSymlinkDir(linkPath: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  mkdirSync(path.dirname(linkPath), { recursive: true });
  let existing = false;
  try {
    const st = lstatSync(linkPath);
    existing = true;
    if (st.isSymbolicLink()) {
      const currentTarget = readlinkSync(linkPath);
      if (path.resolve(path.dirname(linkPath), currentTarget) === path.resolve(targetDir)) {
        return;
      }
    }
  } catch {
    // Path does not exist yet.
  }
  if (existing) {
    rmSync(linkPath, { recursive: true, force: true });
  }
  symlinkSync(targetDir, linkPath, 'dir');
}

function trimOversizedLog(filePath: string): void {
  try {
    if (existsSync(filePath) && statSync(filePath).size > MAX_FNN_LOG_BYTES) {
      truncateSync(filePath, 0);
    }
  } catch {
    // Best-effort log rotation.
  }
}

function loadOrCreateRuntimeSecrets(dataRoot: string): PersistedRuntimeState {
  const runtimePath = path.join(dataRoot, '.railway-runtime.json');
  let persisted: Partial<PersistedRuntimeState> = {};

  if (existsSync(runtimePath)) {
    try {
      const parsed = JSON.parse(readFileSync(runtimePath, 'utf8')) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        persisted = parsed as Partial<PersistedRuntimeState>;
      }
    } catch (err) {
      throw new Error(
        `Failed to parse ${runtimePath} (${err instanceof Error ? err.message : String(err)}). Refusing to overwrite persisted runtime keys.`,
      );
    }
  }

  let dirty = false;
  const pickHex64 = (
    envKey: string,
    field: keyof PersistedRuntimeState,
  ): string => {
    const fromEnv = readEnvTrimmed(envKey);
    if (fromEnv !== undefined && LOWER_HEX_64_RE.test(fromEnv)) {
      return fromEnv;
    }
    const existing = persisted[field];
    if (typeof existing === 'string' && LOWER_HEX_64_RE.test(existing)) {
      return existing;
    }
    const generated = randomBytes(32).toString('hex');
    persisted[field] = generated;
    dirty = true;
    return generated;
  };

  const pickSecretString = (
    envKey: string,
    field: keyof PersistedRuntimeState,
    minLen: number,
  ): string => {
    const fromEnv = readEnvTrimmed(envKey);
    if (fromEnv !== undefined && fromEnv.length >= minLen) {
      return fromEnv;
    }
    const existing = persisted[field];
    if (typeof existing === 'string' && existing.length >= minLen) {
      return existing;
    }
    const generated = randomBytes(32).toString('base64url');
    persisted[field] = generated;
    dirty = true;
    return generated;
  };

  const resolved: PersistedRuntimeState = {
    sponsorSessionSecret: pickSecretString('SPONSOR_SESSION_SECRET', 'sponsorSessionSecret', 32),
    sponsorSealKey: pickHex64('SPONSOR_SEAL_KEY', 'sponsorSealKey'),
    sellerSealKey: pickHex64('SELLER_SEAL_KEY', 'sellerSealKey'),
    sellerStagingApiKey: pickHex64('SELLER_STAGING_API_KEY', 'sellerStagingApiKey'),
    sponsorFiberKeyPassword: pickSecretString(
      'SPONSOR_FIBER_KEY_PASSWORD',
      'sponsorFiberKeyPassword',
      16,
    ),
    sellerFiberKeyPassword: pickSecretString(
      'SELLER_FIBER_KEY_PASSWORD',
      'sellerFiberKeyPassword',
      16,
    ),
  };

  if (dirty) {
    const tmpPath = `${runtimePath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, `${JSON.stringify(persisted, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmpPath, runtimePath);
    console.log(`[bibdrop-railway] Persisted generated runtime keys to ${runtimePath} (mode 0600, values redacted).`);
  }

  return resolved;
}

function isLiveCkbChannel(ch: FiberChannel): boolean {
  return (
    ch.funding_udt_type_script === null &&
    ch.state.state_name !== 'Closed' &&
    ch.state.state_name !== 'ShuttingDown'
  );
}

function describeChannel(ch: FiberChannel): string {
  const flags = 'state_flags' in ch.state && ch.state.state_flags ? `|${ch.state.state_flags}` : '';
  return `${ch.state.state_name}${flags} (enabled=${ch.enabled})`;
}

async function ensureSampleManifest(): Promise<SamplePhotoManifestEntry[]> {
  if (existsSync(SAMPLE_MANIFEST_PATH)) {
    try {
      const parsed = JSON.parse(
        readFileSync(SAMPLE_MANIFEST_PATH, 'utf8'),
      ) as SamplePhotoManifestEntry[];
      if (
        Array.isArray(parsed) &&
        parsed.length >= 10 &&
        parsed.every((e) => existsSync(path.join(SAMPLE_SOURCE_DIR, e.file)))
      ) {
        return parsed;
      }
    } catch {
      // Regenerate below.
    }
  }
  console.log('[bibdrop-railway] Generating 40 sample race photos (Bibs #1001..#1020)...');
  return generateSamplePhotos({
    bibs: 20,
    angles: 2,
    startBib: 1001,
    outDir: SAMPLE_SOURCE_DIR,
    width: 1200,
    height: 800,
  });
}

function verifyNodeFundingAddress(
  role: string,
  lockScript: { code_hash: string; hash_type: 'data' | 'type' | 'data1' | 'data2'; args: string },
): string {
  const address = encodeCkbAddress(lockScript, 'testnet');
  const decoded = decodeCkbAddress(address);
  const ok =
    decoded.network === 'testnet' &&
    decoded.formatType === 0x00 &&
    decoded.script.code_hash === lockScript.code_hash.toLowerCase() &&
    decoded.script.hash_type === lockScript.hash_type &&
    decoded.script.args === lockScript.args.toLowerCase();
  if (!ok) {
    throw new Error(`CKB address round-trip verification failed for ${role}`);
  }
  return address;
}

async function main(): Promise<void> {
  // 1. Require explicit operator credentials before booting.
  const adminPassword = readEnvTrimmed('SPONSOR_ADMIN_PASSWORD');
  const adminPasswordHash = readEnvTrimmed('SPONSOR_ADMIN_PASSWORD_HASH');
  if (adminPassword === undefined && adminPasswordHash === undefined) {
    console.error(
      '[bibdrop-railway] ERROR: Missing SPONSOR_ADMIN_PASSWORD (or SPONSOR_ADMIN_PASSWORD_HASH).\n' +
        '  Add these Railway Variables and redeploy:\n' +
        '    SPONSOR_ADMIN_PASSWORD = <your strong operator password>\n' +
        '    PUBLIC_APP_URL         = https://bibdrop.vercel.app\n' +
        '    CORS_ORIGINS           = https://bibdrop.vercel.app',
    );
    process.exit(1);
  }

  // 2. Bind persistent /data volume directories and clear stale container PIDs.
  const volumeMount = readEnvTrimmed('RAILWAY_VOLUME_MOUNT_PATH');
  const dataRoot = path.resolve(volumeMount ?? '/data');
  const fiberSponsorDir = path.join(dataRoot, 'fiber', 'sponsor');
  const fiberSellerDir = path.join(dataRoot, 'fiber', 'seller');
  const sponsorStorageDir = path.join(dataRoot, 'sponsor-storage');
  const sellerDataDir = path.join(dataRoot, 'seller');

  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(sponsorStorageDir, { recursive: true });
  mkdirSync(sellerDataDir, { recursive: true });

  if (volumeMount) {
    console.log(`[bibdrop-railway] Persistent Railway Volume mounted at ${dataRoot}`);
  } else {
    console.warn(
      `[bibdrop-railway] WARNING: RAILWAY_VOLUME_MOUNT_PATH is not set (using ${dataRoot}). ` +
        'Attach a persistent Railway Volume mounted at /data BEFORE funding nodes with testnet CKB, ' +
        'otherwise node keys and channels will reset on redeploy!',
    );
  }

  ensureSymlinkDir(path.join(FIBER_DATA_DIR, 'sponsor'), fiberSponsorDir);
  ensureSymlinkDir(path.join(FIBER_DATA_DIR, 'seller'), fiberSellerDir);

  // Clear stale PID files from prior container lifetimes (Linux containers reuse low PIDs!).
  for (const dir of [fiberSponsorDir, fiberSellerDir]) {
    rmSync(path.join(dir, 'fnn.pid'), { force: true });
    trimOversizedLog(path.join(dir, 'fnn.stdout.log'));
    trimOversizedLog(path.join(dir, 'fnn.stderr.log'));
  }

  // 3. Load or generate persistent runtime secrets & inject Fiber keystore passwords into env.
  const runtimeSecrets = loadOrCreateRuntimeSecrets(dataRoot);
  process.env['SPONSOR_FIBER_KEY_PASSWORD'] = runtimeSecrets.sponsorFiberKeyPassword;
  process.env['SELLER_FIBER_KEY_PASSWORD'] = runtimeSecrets.sellerFiberKeyPassword;
  if (!readEnvTrimmed('CKB_RPC_URL')) {
    process.env['CKB_RPC_URL'] = 'https://testnet.ckbapp.dev/';
  }

  // 4. Initialize and launch both native Fiber v0.10.1 CKB Pudge testnet nodes.
  console.log('[bibdrop-railway] Initializing Fiber v0.10.1 testnet nodes...');
  setupNodes();

  console.log('[bibdrop-railway] Starting Sponsor (:8227) and Seller (:8229) Fiber nodes...');
  await startNodes(NODE_ROLES, 90_000, { connect: true });

  const dotEnv = parseDotEnv();
  const ckbRpcUrl = getCkbRpcUrl(dotEnv);
  const sponsorSpec: NodeSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec: NodeSpec = getNodeSpec('seller', dotEnv);
  const sponsorFiber = new FiberRpcClient({ url: sponsorSpec.rpcUrl, timeoutMs: 20_000 });
  const sellerFiber = new FiberRpcClient({ url: sellerSpec.rpcUrl, timeoutMs: 20_000 });

  const [sponsorInfo, sellerInfo] = await Promise.all([
    sponsorFiber.nodeInfo(),
    sellerFiber.nodeInfo(),
  ]);
  const sponsorAddress = verifyNodeFundingAddress('sponsor', sponsorInfo.default_funding_lock_script);
  const sellerAddress = verifyNodeFundingAddress('seller', sellerInfo.default_funding_lock_script);

  const printFundingBanner = (): void => {
    console.log('====================================================================');
    console.log('[bibdrop-railway] Fiber v0.10.1 Testnet Funding Addresses (Public)');
    console.log('  Faucet:  https://faucet.nervos.org/ (CKB Pudge Testnet)');
    console.log(`  Sponsor: ${sponsorAddress}  (fund > 500 tCKB)`);
    console.log(`  Seller:  ${sellerAddress}  (fund > 100 tCKB)`);
    console.log(`  Sponsor Pubkey: ${sponsorInfo.pubkey}`);
    console.log(`  Seller  Pubkey: ${sellerInfo.pubkey}`);
    console.log('====================================================================');
  };
  printFundingBanner();

  // 5. Start Sponsor API immediately so Railway /api/health passes while channel bootstraps.
  const portRaw = readEnvTrimmed('PORT') ?? readEnvTrimmed('SPONSOR_API_PORT') ?? '4000';
  const railwayDomain = readEnvTrimmed('RAILWAY_PUBLIC_DOMAIN');
  const publicAppUrl =
    readEnvTrimmed('PUBLIC_APP_URL') ??
    (railwayDomain ? `https://${railwayDomain}` : `http://127.0.0.1:${portRaw}`);
  const corsOrigins = readEnvTrimmed('CORS_ORIGINS') ?? publicAppUrl;

  const apiConfig = loadConfig({
    loadEnv: false,
    env: {
      ...process.env,
      NODE_ENV: readEnvTrimmed('NODE_ENV') ?? 'production',
      HOST: readEnvTrimmed('HOST') ?? '0.0.0.0',
      PORT: portRaw,
      TRUST_PROXY: readEnvTrimmed('TRUST_PROXY') ?? 'true',
      DATABASE_PATH: readEnvTrimmed('DATABASE_PATH') ?? path.join(dataRoot, 'sponsor.db'),
      STORAGE_DIR: readEnvTrimmed('STORAGE_DIR') ?? sponsorStorageDir,
      PUBLIC_APP_URL: publicAppUrl,
      CORS_ORIGINS: corsOrigins,
      SPONSOR_FIBER_RPC_URL: sponsorSpec.rpcUrl,
      SPONSOR_SESSION_SECRET: runtimeSecrets.sponsorSessionSecret,
      SPONSOR_SEAL_KEY: runtimeSecrets.sponsorSealKey,
      FIBER_NETWORK: 'testnet',
      FIBER_CURRENCY: 'Fibt',
    },
  });

  const apiDb = openDatabase(apiConfig.databasePath);
  const repo = new BibDropRepository(apiDb);
  const blobStore = new BlobStore(apiConfig.storageDir);
  const logLevel =
    apiConfig.logLevel === 'debug' ||
    apiConfig.logLevel === 'info' ||
    apiConfig.logLevel === 'warn' ||
    apiConfig.logLevel === 'error'
      ? apiConfig.logLevel
      : 'info';

  const apiServer = await createApp({
    config: apiConfig,
    db: apiDb,
    repo,
    blobStore,
    fiberClient: sponsorFiber,
    logger: createLogger({ service: 'bibdrop-api', level: logLevel }),
    startBackground: true,
  });

  await apiServer.app.listen({ host: apiConfig.host, port: apiConfig.port });
  console.log(
    `[bibdrop-railway] Sponsor API listening on http://${apiConfig.host}:${apiConfig.port} ` +
      `(PUBLIC_APP_URL=${apiConfig.publicAppUrl}, CORS_ORIGINS=${apiConfig.corsOrigins.join(',')})`,
  );

  // 6. Graceful SIGTERM / SIGINT shutdown (flushes SQLite WAL and both fnn RocksDB stores).
  let shuttingDown = false;
  let bootstrapTimer: NodeJS.Timeout | null = null;
  let watchdogTimer: NodeJS.Timeout | null = null;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[bibdrop-railway] Received ${signal}; shutting down cleanly...`);
    if (bootstrapTimer) {
      clearTimeout(bootstrapTimer);
      bootstrapTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    await apiServer.close().catch((err) => {
      console.error(`[bibdrop-railway] API close error: ${err instanceof Error ? err.message : String(err)}`);
    });
    try {
      apiDb.close();
    } catch {
      // Ignore close error on teardown.
    }
    try {
      await stopNodes(NODE_ROLES);
    } catch (err) {
      console.error(`[bibdrop-railway] fnn stop error: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.log('[bibdrop-railway] Clean shutdown complete.');
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM').then(() => process.exit(0));
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT').then(() => process.exit(0));
  });

  // 7. Background bootstrap: auto-open 500 tCKB channel once funded + stage 40 30-day offers.
  const fundingCkbStr = readEnvTrimmed('FIBER_CHANNEL_FUNDING_CKB') ?? '500';
  const fundingShannons = parseCkbToShannons(fundingCkbStr, {
    allowZero: false,
    max: MAX_FIBER_CKB_SHANNONS,
    label: 'FIBER_CHANNEL_FUNDING_CKB',
  });
  const autoOpenChannel = !isFalseFlag('AUTO_OPEN_CHANNEL');
  const autoSeedEvent = !isFalseFlag('AUTO_SEED_EVENT');

  let channelBootstrapDone = false;
  let offersSeedDone = false;
  let lastFundingLogAt = 0;

  const findReadyPairChannel = async (): Promise<FiberChannel | null> => {
    const [sponsorActive, sellerActive] = await Promise.all([
      sponsorFiber.listChannels({ pubkey: sellerInfo.pubkey }),
      sellerFiber.listChannels({ pubkey: sponsorInfo.pubkey }),
    ]);
    const sponsorReady = sponsorActive.channels.find(
      (ch) => ch.funding_udt_type_script === null && isChannelReady(ch),
    );
    if (!sponsorReady) {
      return null;
    }
    const sellerReady = sellerActive.channels.find(
      (ch) => ch.channel_id === sponsorReady.channel_id && isChannelReady(ch),
    );
    return sellerReady ? sponsorReady : null;
  };

  const ensureChannelReadyStep = async (): Promise<FiberChannel | null> => {
    const ready = await findReadyPairChannel();
    if (ready) {
      const local = formatCkb(hexQuantityToBigInt(ready.local_balance));
      const remote = formatCkb(hexQuantityToBigInt(ready.remote_balance));
      console.log(
        `[bibdrop-railway] ChannelReady verified: channel=${maskHex(ready.channel_id)} ` +
          `outpoint=${String(ready.channel_outpoint)} local=${local} tCKB remote=${remote} tCKB`,
      );
      return ready;
    }

    if (!autoOpenChannel) {
      return null;
    }

    await ensureSponsorSellerConnected(dotEnv, { quiet: true });

    const [activeRes, pendingRes] = await Promise.all([
      sponsorFiber.listChannels({ pubkey: sellerInfo.pubkey }),
      sponsorFiber.listChannels({ pubkey: sellerInfo.pubkey, only_pending: true }),
    ]);
    const liveChannels = [...activeRes.channels, ...pendingRes.channels].filter(isLiveCkbChannel);
    if (liveChannels.length > 0) {
      console.log(
        `[bibdrop-railway] Waiting for channel confirmation: ${liveChannels
          .map((c) => `${maskHex(c.channel_id)}=${describeChannel(c)}`)
          .join(', ')}`,
      );
      return null;
    }

    const [sponsorCap, sellerCap] = await Promise.all([
      queryCkbCellsCapacity(ckbRpcUrl, sponsorInfo.default_funding_lock_script),
      queryCkbCellsCapacity(ckbRpcUrl, sellerInfo.default_funding_lock_script),
    ]);

    if (
      sponsorCap.capacityShannons > fundingShannons &&
      sellerCap.capacityShannons > MIN_SELLER_RESERVE_SHANNONS
    ) {
      console.log(
        `[bibdrop-railway] Balances sufficient (sponsor=${formatCkb(sponsorCap.capacityShannons)} tCKB, ` +
          `seller=${formatCkb(sellerCap.capacityShannons)} tCKB). Opening ${formatCkb(fundingShannons)} tCKB private Fiber channel...`,
      );
      const openRes = await sponsorFiber.openChannel({
        pubkey: sellerInfo.pubkey,
        funding_amount: bigintToHexQuantity(fundingShannons),
        public: false,
      });
      console.log(
        `[bibdrop-railway] open_channel accepted (temporary_channel_id=${maskHex(openRes.temporary_channel_id)}). Waiting for CKB testnet confirmations...`,
      );
      return null;
    }

    const now = Date.now();
    if (now - lastFundingLogAt >= 120_000) {
      lastFundingLogAt = now;
      console.log(
        `[bibdrop-railway] Awaiting testnet faucet funding (sponsor=${formatCkb(sponsorCap.capacityShannons)}/${formatCkb(fundingShannons)} tCKB, ` +
          `seller=${formatCkb(sellerCap.capacityShannons)}/100+ tCKB). Send free CKB at https://faucet.nervos.org/:`,
      );
      console.log(`  Sponsor: ${sponsorAddress}`);
      console.log(`  Seller:  ${sellerAddress}`);
    }
    return null;
  };

  const ensureSeedOffersStep = async (): Promise<void> => {
    if (!autoSeedEvent) {
      offersSeedDone = true;
      return;
    }

    const nowMs = Date.now();
    let event = repo.getEventBySlug(SEED_EVENT_SLUG);
    if (!event) {
      event = repo.createEvent({
        slug: SEED_EVENT_SLUG,
        name: SEED_EVENT_NAME,
        description:
          '24/7 live Nervos Fiber Network Pudge Testnet showcase — scan or redeem a race pass to trigger real HTLC payment and photo decryption.',
        sponsorName: 'BibDrop Live Sponsor',
        sponsorNote: 'Complimentary finish-line photo settled live over Nervos Fiber Network (CKB Pudge Testnet).',
        capShannons: SEED_EVENT_CAP_SHANNONS,
        priceShannons: SEED_OFFER_PRICE_SHANNONS,
        maxFeeShannons: SEED_OFFER_MAX_FEE_SHANNONS,
        maxFeeRate: SEED_OFFER_MAX_FEE_RATE,
        currency: FiberCurrency.Fibt,
        status: 'active',
        nowMs,
      });
      console.log(`[bibdrop-railway] Created live event "${event.name}" (id=${event.id}, cap=50.05 tCKB).`);
    }

    const normalizedSellerPubkey = normalizeFiberPubkey(sellerInfo.pubkey, 'sellerPubkey');
    const expectedKeyHash = sha256Hex(runtimeSecrets.sellerStagingApiKey);
    const existingPhotographers = repo.listPhotographers(event.id);
    let photographer = existingPhotographers.find(
      (p) =>
        p.status === 'active' &&
        p.fiberPubkey === normalizedSellerPubkey &&
        p.apiKeyHash === expectedKeyHash,
    );
    if (!photographer) {
      photographer = repo.createPhotographer({
        eventId: event.id,
        displayName: 'Finish Line Studio',
        fiberPubkey: normalizedSellerPubkey,
        apiKeyHash: expectedKeyHash,
        apiKeyPrefix: runtimeSecrets.sellerStagingApiKey.slice(0, 8),
        nowMs,
      });
      console.log(`[bibdrop-railway] Registered photographer "${photographer.displayName}" (id=${photographer.id}).`);
    }

    const sampleEntries = await ensureSampleManifest();
    const localApiBase = `http://127.0.0.1:${apiConfig.port}`;
    const stageClient = new SponsorStageClient({
      baseUrl: localApiBase,
      apiKey: runtimeSecrets.sellerStagingApiKey,
      timeoutMs: 30_000,
    });
    const sellerStore = new SellerStore({
      dataDir: sellerDataDir,
      dbPath: path.join(sellerDataDir, 'seller.db'),
    });

    let stagedNow = 0;
    let skippedFresh = 0;
    try {
      for (const entry of sampleEntries) {
        if (shuttingDown) {
          return;
        }
        const existingLocal = sellerStore.getByEventAndPhotoCode(event.id, entry.photoCode);
        const existingRemote = existingLocal ? repo.getOfferById(existingLocal.offerId) : null;
        if (
          existingLocal &&
          existingLocal.stagedRemote &&
          existingRemote !== null &&
          (existingRemote.status === 'claimed' ||
            (existingRemote.status === 'staged' &&
              existingLocal.invoiceExpiresAtMs > Date.now() + MIN_FRESH_INVOICE_MS))
        ) {
          skippedFresh += 1;
          continue;
        }

        const sourceBytes = readFileSync(path.join(SAMPLE_SOURCE_DIR, entry.file));
        await packAndStagePhoto({
          inputBuffer: sourceBytes,
          eventId: event.id,
          photographerId: photographer.id,
          offerId: existingLocal?.offerId,
          bibNumber: entry.bibNumber,
          photoCode: entry.photoCode,
          title: entry.title,
          priceShannons: SEED_OFFER_PRICE_SHANNONS,
          currency: FiberCurrency.Fibt,
          expirySeconds: SEED_INVOICE_EXPIRY_SECONDS,
          sellerSealKey: runtimeSecrets.sellerSealKey,
          fiberClient: sellerFiber,
          stageClient,
          store: sellerStore,
          stage: true,
          overwrite: existingLocal !== null,
        });
        stagedNow += 1;
      }
    } finally {
      sellerStore.close();
    }

    offersSeedDone = true;
    console.log(
      `[bibdrop-railway] Sample offers synced (stagedNow=${stagedNow}, skippedExisting=${skippedFresh}, total=${sampleEntries.length}, expiry=30d).`,
    );
  };

  const runBootstrapTick = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    try {
      if (!channelBootstrapDone) {
        const ready = await ensureChannelReadyStep();
        if (ready) {
          channelBootstrapDone = true;
        }
      }
      if (channelBootstrapDone && !offersSeedDone) {
        await ensureSeedOffersStep();
      }
      if (channelBootstrapDone && offersSeedDone) {
        console.log('====================================================================');
        console.log('[bibdrop-railway] LIVE 24/7 CKB PUDGE TESTNET READY');
        console.log(`  Event:   ${SEED_EVENT_NAME} (${SEED_EVENT_SLUG}, cap 50.05 tCKB)`);
        console.log('  Offers:  Bibs #1001..#1020 (2 angles each, 30-day Fiber invoices)');
        console.log(`  Console: ${apiConfig.publicAppUrl}/sponsor -> Passes & QR -> Mint Passes`);
        console.log('====================================================================');
        return;
      }
    } catch (err) {
      console.error(
        `[bibdrop-railway] Bootstrap check error (will retry in ${BOOTSTRAP_POLL_MS / 1000}s): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!shuttingDown) {
      bootstrapTimer = setTimeout(() => {
        void runBootstrapTick();
      }, BOOTSTRAP_POLL_MS);
    }
  };

  void runBootstrapTick();

  // 8. Lightweight watchdog: if either local fnn node exits unexpectedly, restart & reconnect it.
  watchdogTimer = setInterval(() => {
    if (shuttingDown) {
      return;
    }
    void (async () => {
      try {
        await Promise.all([
          sponsorFiber.nodeInfo({ timeoutMs: 5_000 }),
          sellerFiber.nodeInfo({ timeoutMs: 5_000 }),
        ]);
      } catch (err) {
        console.warn(
          `[bibdrop-railway] Fiber node health probe failed (${err instanceof Error ? err.message : String(err)}); attempting restart & reconnect...`,
        );
        try {
          await startNodes(NODE_ROLES, 60_000, { connect: true });
        } catch (restartErr) {
          console.error(
            `[bibdrop-railway] Fiber node restart failed: ${restartErr instanceof Error ? restartErr.message : String(restartErr)}`,
          );
        }
      }
    })();
  }, WATCHDOG_POLL_MS);
}

main().catch((err) => {
  console.error(
    `[bibdrop-railway] FATAL: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
  );
  process.exit(1);
});
