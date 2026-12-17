#!/usr/bin/env tsx
/**
 * BibDrop Phase 4 — Live Real-Testnet Full-Stack End-to-End Proof.
 *
 * Executes the complete MVP flow ("one race, three passes, two payouts, gallery stopped,
 * repeat download, 3rd pass blocked, repair check") against REAL Fiber v0.10.1 CKB
 * testnet nodes (`sponsor :8227` <-> `seller :8229`, existing `ChannelReady` channel)
 * and REAL compiled `api/dist/index.js` + `seller/dist/index.js` over real HTTP.
 *
 * Zero mocks, zero fake payments, zero secret prints. Uses an isolated temp directory
 * under `.fiber-data/` (cleaned up in `finally` unless `--keep-temp` is passed).
 *
 * Prerequisites:
 *   - `npm run build`
 *   - Both Fiber testnet nodes running (`npx tsx scripts/fiber/start-nodes.ts`)
 *     with a `ChannelReady` CKB channel having >= 2.01 tCKB local balance on Sponsor.
 *
 * Usage:
 *   npx tsx scripts/live-e2e-testnet.ts [--keep-temp] [--skip-repair]
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import sharp from 'sharp';

import {
  BibDropRepository,
  BlobStore,
  createApp,
  loadConfig,
  openDatabase,
} from '../api/dist/index.js';
import { FiberRpcClient, isChannelReady } from '../api/dist/fiber/index.js';
import {
  SellerStore,
  SponsorStageClient,
  createGalleryServer,
  loadSellerConfig,
  packAndStagePhoto,
} from '../seller/dist/index.js';
import { createLogger, formatCkb, hexQuantityToBigInt, maskHex } from '@bibdrop/shared';
import { REPO_ROOT, FIBER_DATA_DIR, getNodeSpec, parseDotEnv } from './fiber/_common.js';
import { generateSamplePhotos, type SamplePhotoManifestEntry } from './generate-sample-photos.js';

const ORIGIN = 'http://127.0.0.1:5173';
const SAMPLE_SOURCE_DIR = path.join(REPO_ROOT, 'data', 'sample-source');
const SAMPLE_MANIFEST_PATH = path.join(SAMPLE_SOURCE_DIR, 'manifest.json');

interface ClaimRunnerDto {
  id: string;
  eventId: string;
  offerId: string;
  payoutStatus: string;
  deliveryStatus: string;
  paymentHashMasked: string;
  preimageMasked: string | null;
  failureReason: string | null;
  repairReason: string | null;
  downloadCount: number;
  downloadUrl: string | null;
}

function sha256HexBuf(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function extractCookie(res: Response, cookieName: string): string {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  for (const header of setCookies) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(`${cookieName}=`)) {
      return first;
    }
  }
  throw new Error(`Missing Set-Cookie header for ${cookieName}`);
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; res: Response; data: T }> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, res, data: data as T };
}

async function ensureSixSamplePhotos(): Promise<SamplePhotoManifestEntry[]> {
  const expectedCodes = ['1001-a', '1001-b', '1002-a', '1002-b', '1003-a', '1003-b'];
  if (existsSync(SAMPLE_MANIFEST_PATH)) {
    try {
      const existing = JSON.parse(
        readFileSync(SAMPLE_MANIFEST_PATH, 'utf8'),
      ) as SamplePhotoManifestEntry[];
      const hasAll = expectedCodes.every((code) => {
        const entry = existing.find((e) => e.photoCode === code);
        return entry !== undefined && existsSync(path.join(SAMPLE_SOURCE_DIR, entry.file));
      });
      if (hasAll) {
        return expectedCodes.map((code) => existing.find((e) => e.photoCode === code)!);
      }
    } catch {
      // Regenerate cleanly below.
    }
  }
  console.log('[setup] Generating 6 EXIF-tagged sample photos in data/sample-source/...');
  return generateSamplePhotos({
    bibs: 3,
    angles: 2,
    count: 6,
    startBib: 1001,
    outDir: SAMPLE_SOURCE_DIR,
    width: 1200,
    height: 800,
  });
}

async function waitForClaimSettled(
  apiBase: string,
  passCookie: string,
  timeoutMs = 60_000,
): Promise<ClaimRunnerDto> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetchJson<{ claim: ClaimRunnerDto | null }>(`${apiBase}/api/claim/status`, {
      headers: { cookie: passCookie },
    });
    assert.equal(res.status, 200, `GET /api/claim/status failed: ${res.status}`);
    const claim = res.data.claim;
    if (claim?.payoutStatus === 'succeeded' && claim.deliveryStatus === 'unlocked') {
      return claim;
    }
    if (claim?.payoutStatus === 'failed') {
      throw new Error(
        `Claim ${claim.id} failed unexpectedly: ${claim.failureReason ?? 'unknown reason'}`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for claim settlement`);
}

async function main(): Promise<void> {
  const argv = new Set(process.argv.slice(2));
  const keepTemp = argv.has('--keep-temp');
  const skipRepair = argv.has('--skip-repair');
  const startedAt = Date.now();

  const dotEnv = parseDotEnv();
  const sponsorSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec = getNodeSpec('seller', dotEnv);
  const sponsorFiber = new FiberRpcClient({ url: sponsorSpec.rpcUrl, timeoutMs: 15_000 });
  const sellerFiber = new FiberRpcClient({ url: sellerSpec.rpcUrl, timeoutMs: 15_000 });

  // 1. Verify both real Fiber v0.10.1 testnet nodes are online, peered, and ChannelReady.
  const [sponsorInfo, sellerInfo, sponsorPeers, preSponsorChannels, preSellerChannels] =
    await Promise.all([
      sponsorFiber.nodeInfo(),
      sellerFiber.nodeInfo(),
      sponsorFiber.listPeers(),
      sponsorFiber.listChannels(),
      sellerFiber.listChannels(),
    ]);

  assert.ok(
    sponsorPeers.peers.some((p) => p.pubkey === sellerInfo.pubkey),
    'Sponsor Fiber node must be connected to Seller peer (run scripts/fiber/start-nodes.ts)',
  );
  const preSponsorCh = preSponsorChannels.channels.find(
    (c) => c.pubkey === sellerInfo.pubkey && isChannelReady(c),
  );
  const preSellerCh = preSellerChannels.channels.find(
    (c) => c.pubkey === sponsorInfo.pubkey && isChannelReady(c),
  );
  assert.ok(preSponsorCh && preSellerCh, 'Expected ChannelReady channel between Sponsor and Seller');

  const preSponsorLocal = hexQuantityToBigInt(preSponsorCh.local_balance);
  const preSponsorRemote = hexQuantityToBigInt(preSponsorCh.remote_balance);
  const preSellerLocal = hexQuantityToBigInt(preSellerCh.local_balance);
  const preSellerRemote = hexQuantityToBigInt(preSellerCh.remote_balance);
  assert.ok(
    preSponsorLocal >= 200_200_000n,
    `Sponsor channel local_balance (${formatCkb(preSponsorLocal)} tCKB) must be >= 2.002 tCKB`,
  );

  console.log(
    `[1/10] Fiber testnet ready: sponsor=${maskHex(sponsorInfo.pubkey)} seller=${maskHex(sellerInfo.pubkey)} ` +
      `channel=${maskHex(preSponsorCh.channel_id)} pre_balances=sponsor(${formatCkb(preSponsorLocal)}/${formatCkb(preSponsorRemote)} tCKB) seller(${formatCkb(preSellerLocal)}/${formatCkb(preSellerRemote)} tCKB)`,
  );

  // 2. Ensure 6 EXIF-bearing sample photos exist.
  const sampleEntries = await ensureSixSamplePhotos();
  const sampleExifSizes: Record<string, number> = {};
  for (const entry of sampleEntries) {
    const buf = readFileSync(path.join(SAMPLE_SOURCE_DIR, entry.file));
    const meta = await sharp(buf).metadata();
    assert.ok(
      meta.exif && meta.exif.byteLength > 0,
      `Sample source ${entry.file} must embed EXIF metadata`,
    );
    sampleExifSizes[entry.photoCode] = meta.exif.byteLength;
  }
  console.log(
    `[2/10] Sample photos verified (${sampleEntries.length} JPEGs, all with EXIF > 0 bytes; e.g. 1001-a=${sampleExifSizes['1001-a']}B)`,
  );

  // 3. Create isolated temp dir & ephemeral random secrets (NEVER printed).
  const tempRoot = path.join(FIBER_DATA_DIR, `.live-e2e-${process.pid}-${Date.now()}`);
  mkdirSync(tempRoot, { recursive: true });
  const apiDbPath = path.join(tempRoot, 'sponsor.db');
  const apiStorageDir = path.join(tempRoot, 'sponsor-storage');
  const sellerDataDir = path.join(tempRoot, 'seller-data');

  const adminPassword = randomBytes(18).toString('base64url');
  const sessionSecret = randomBytes(32).toString('hex');
  const sponsorSealKey = randomBytes(32).toString('hex');
  const sellerSealKey = randomBytes(32).toString('hex');
  const sellerAdminToken = randomBytes(32).toString('hex');

  let apiServer: Awaited<ReturnType<typeof createApp>> | null = null;
  let apiDb: ReturnType<typeof openDatabase> | null = null;
  let gallery1: Awaited<ReturnType<typeof createGalleryServer>> | null = null;
  let gallery2: Awaited<ReturnType<typeof createGalleryServer>> | null = null;

  try {
    // Boot real Sponsor API on ephemeral port.
    const apiConfig = loadConfig({
      loadEnv: false,
      env: {
        NODE_ENV: 'development',
        LOG_LEVEL: 'error',
        HOST: '127.0.0.1',
        PORT: '4000',
        DATABASE_PATH: apiDbPath,
        STORAGE_DIR: apiStorageDir,
        PUBLIC_APP_URL: ORIGIN,
        CORS_ORIGINS: ORIGIN,
        SPONSOR_ADMIN_PASSWORD: adminPassword,
        SPONSOR_SESSION_SECRET: sessionSecret,
        SPONSOR_SEAL_KEY: sponsorSealKey,
        SPONSOR_FIBER_RPC_URL: sponsorSpec.rpcUrl,
        FIBER_RPC_TIMEOUT_MS: '15000',
        FIBER_NETWORK: 'testnet',
        FIBER_CURRENCY: 'Fibt',
        FIBER_MAX_FEE_SHANNONS: '100000',
        FIBER_MAX_FEE_RATE: '5',
        MAX_CONCURRENT_PAYMENTS: '6',
        MIN_INVOICE_REMAINING_SECONDS: '60',
        RECONCILE_INTERVAL_MS: '2000',
      },
    });
    apiDb = openDatabase(apiConfig.databasePath);
    const repo = new BibDropRepository(apiDb);
    const blobStore = new BlobStore(apiConfig.storageDir);

    apiServer = await createApp({
      config: apiConfig,
      db: apiDb,
      repo,
      blobStore,
      fiberClient: sponsorFiber,
      logger: createLogger({ service: 'live-e2e-api', level: 'error' }),
      startBackground: true,
    });
    await apiServer.app.listen({ host: '127.0.0.1', port: 0 });
    const apiPort = (apiServer.app.server.address() as AddressInfo).port;
    const apiBase = `http://127.0.0.1:${apiPort}`;

    // 4. Admin login -> create race event (cap 2.002 tCKB, price 1 tCKB, maxFee 0.001 tCKB) -> register seller -> mint 3 passes.
    const loginRes = await fetchJson<{ authenticated: boolean }>(`${apiBase}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ password: adminPassword }),
    });
    assert.equal(loginRes.status, 200, 'Admin login must return 200');
    const adminCookie = extractCookie(loginRes.res, 'bibdrop_admin_session');

    const evRes = await fetchJson<{ event: { id: string; slug: string } }>(
      `${apiBase}/api/admin/events`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          name: 'BibDrop Phase 4 Live Testnet 5K',
          sponsorName: 'BibDrop Testnet Sponsor',
          capShannons: '200200000', // 2.002 tCKB
          priceShannons: '100000000', // 1 tCKB
          maxFeeShannons: '100000', // 0.001 tCKB
          maxFeeRate: 5,
          currency: 'Fibt',
        }),
      },
    );
    assert.equal(evRes.status, 201, `Create event failed: ${JSON.stringify(evRes.data)}`);
    const eventId = evRes.data.event.id;

    const phRes = await fetchJson<{ photographer: { id: string }; apiKey: string }>(
      `${apiBase}/api/admin/events/${eventId}/photographers`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          displayName: 'Finish Line Studio',
          fiberPubkey: sellerInfo.pubkey,
        }),
      },
    );
    assert.equal(phRes.status, 201, `Create photographer failed: ${JSON.stringify(phRes.data)}`);
    const photographerId = phRes.data.photographer.id;
    const stagingApiKey = phRes.data.apiKey;

    const batchRes = await fetchJson<{
      passes: Array<{ id: string; bibNumber: string; token: string }>;
    }>(`${apiBase}/api/admin/events/${eventId}/passes/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        passes: [
          { bibNumber: '1001', runnerLabel: 'Runner 1001' },
          { bibNumber: '1002', runnerLabel: 'Runner 1002' },
          { bibNumber: '1003', runnerLabel: 'Runner 1003' },
        ],
        autoLinkOffers: true,
      }),
    });
    assert.equal(batchRes.status, 201, `Batch passes failed: ${JSON.stringify(batchRes.data)}`);
    const passByBib = new Map(batchRes.data.passes.map((p) => [p.bibNumber, p]));
    const pass1001 = passByBib.get('1001')!;
    const pass1002 = passByBib.get('1002')!;
    const pass1003 = passByBib.get('1003')!;
    assert.ok(pass1001 && pass1002 && pass1003);
    console.log(
      `[3/10] Sponsor API (${apiBase}) seeded: event=${eventId} cap=2.002 tCKB price=1 tCKB passes=3 (1001, 1002, 1003)`,
    );

    // 5. Start real Seller Gallery #1 and pack & stage all 6 EXIF-bearing photos (real 1 tCKB Fibt invoices).
    const makeSellerConfig = () =>
      loadSellerConfig({
        loadEnv: false,
        env: {
          SELLER_HOST: '127.0.0.1',
          SELLER_GALLERY_PORT: '4020',
          SELLER_DATA_DIR: sellerDataDir,
          SELLER_FIBER_RPC_URL: sellerSpec.rpcUrl,
          FIBER_RPC_TIMEOUT_MS: '15000',
          SPONSOR_API_URL: apiBase,
          SELLER_STAGING_API_KEY: stagingApiKey,
          SELLER_SEAL_KEY: sellerSealKey,
          SELLER_ADMIN_TOKEN: sellerAdminToken,
          SELLER_CORS_ORIGINS: `${ORIGIN},${apiBase}`,
          FIBER_CURRENCY: 'Fibt',
          DEFAULT_PRICE_SHANNONS: '100000000',
          DEFAULT_INVOICE_EXPIRY_SECONDS: '3600',
          INVOICE_CACHE_TTL_MS: '2000',
        },
      });

    const sellerConfig1 = makeSellerConfig();
    const sellerStore1 = new SellerStore({
      dataDir: sellerConfig1.dataDir,
      dbPath: sellerConfig1.dbPath,
    });
    const stageClient1 = new SponsorStageClient({
      baseUrl: sellerConfig1.sponsorApiUrl,
      apiKey: sellerConfig1.stagingApiKey,
    });
    gallery1 = await createGalleryServer({
      config: sellerConfig1,
      store: sellerStore1,
      fiberClient: sellerFiber,
      stageClient: stageClient1,
      logger: createLogger({ service: 'live-e2e-seller-1', level: 'error' }),
      closeStoreOnClose: true,
    });
    await gallery1.listen({ host: '127.0.0.1', port: 0 });
    const gallery1Port = (gallery1.server.address() as AddressInfo).port;
    const gallery1Base = `http://127.0.0.1:${gallery1Port}`;

    const healthBeforeStop = await fetchJson<{ ok: boolean; nodeConnected: boolean }>(
      `${gallery1Base}/api/gallery/health`,
    );
    assert.equal(healthBeforeStop.status, 200);
    assert.equal(healthBeforeStop.data.ok, true);
    assert.equal(healthBeforeStop.data.nodeConnected, true);

    const tPackStart = Date.now();
    const offersByCode = new Map<
      string,
      { offerId: string; paymentHash: string; paymentHashMasked: string }
    >();
    for (const entry of sampleEntries) {
      const sourceBytes = readFileSync(path.join(SAMPLE_SOURCE_DIR, entry.file));
      const packed = await packAndStagePhoto({
        inputBuffer: sourceBytes,
        eventId,
        photographerId,
        bibNumber: entry.bibNumber,
        photoCode: entry.photoCode,
        title: entry.title,
        priceShannons: 100_000_000n,
        currency: 'Fibt',
        expirySeconds: 3600,
        sellerSealKey,
        fiberClient: sellerFiber,
        stageClient: stageClient1,
        store: sellerStore1,
        stage: true,
      });
      assert.equal(packed.created, true);
      assert.equal(packed.offer.stagedRemote, true);
      offersByCode.set(entry.photoCode, {
        offerId: packed.offer.offerId,
        paymentHash: packed.offer.paymentHash,
        paymentHashMasked: packed.offer.paymentHashMasked,
      });
    }
    const packElapsedMs = Date.now() - tPackStart;
    console.log(
      `[4/10] Packed & staged 6 real Fibt invoices via Seller Gallery #1 (${gallery1Base}) in ${packElapsedMs}ms`,
    );

    // 6. STOP Seller Gallery HTTP server completely and prove connection refused.
    await gallery1.close();
    gallery1 = null;
    let galleryOfflineConfirmed = false;
    try {
      await fetch(`${gallery1Base}/api/gallery/health`, { signal: AbortSignal.timeout(2_000) });
    } catch {
      galleryOfflineConfirmed = true;
    }
    assert.equal(galleryOfflineConfirmed, true, 'Seller Gallery MUST be offline (connection refused)');
    console.log('[5/10] Seller Gallery STOPPED and verified connection refused');

    // Helper: exchange runner pass token for HttpOnly session cookie.
    const openPassSession = async (token: string): Promise<string> => {
      const sess = await fetchJson<{ pass: { bibNumber: string } }>(`${apiBase}/api/passes/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ token }),
      });
      assert.equal(sess.status, 200, `Pass session exchange failed: ${sess.status}`);
      return extractCookie(sess.res, 'bibdrop_pass_session');
    };

    // 7. Pass #1 (bib 1001) claims 1001-a while Seller Gallery is offline -> repeat download -> 1001-b blocked (409).
    const offer1001a = offersByCode.get('1001-a')!;
    const offer1001b = offersByCode.get('1001-b')!;
    const pass1Cookie = await openPassSession(pass1001.token);

    const me1 = await fetchJson<{ offers: Array<{ id: string }>; claim: null }>(
      `${apiBase}/api/claim/me`,
      { headers: { cookie: pass1Cookie } },
    );
    assert.equal(me1.status, 200);
    assert.equal(me1.data.offers.length, 2, 'Bib 1001 should have 2 linked angles');

    const tClaim1 = Date.now();
    const c1Post = await fetchJson<{ claim: ClaimRunnerDto }>(`${apiBase}/api/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: pass1Cookie },
      body: JSON.stringify({ offerId: offer1001a.offerId }),
    });
    assert.equal(c1Post.status, 202, `Pass #1 POST /api/claim failed: ${JSON.stringify(c1Post.data)}`);
    const claim1 = await waitForClaimSettled(apiBase, pass1Cookie);
    const claim1Ms = Date.now() - tClaim1;

    // First download
    const dl1a = await fetch(`${apiBase}/api/claim/download`, { headers: { cookie: pass1Cookie } });
    assert.equal(dl1a.status, 200, 'Pass #1 download #1 failed');
    const dl1aBuf = Buffer.from(await dl1a.arrayBuffer());
    const dl1aMeta = await sharp(dl1aBuf).metadata();
    assert.equal(dl1aMeta.format, 'jpeg');
    assert.equal(dl1aMeta.exif, undefined, 'Pass #1 decrypted JPEG MUST have exif === undefined');
    const dl1aSha = sha256HexBuf(dl1aBuf);

    // Repeat download -> identical SHA-256, downloadCount === 2, 0 extra spend.
    const dl1b = await fetch(`${apiBase}/api/claim/download`, { headers: { cookie: pass1Cookie } });
    assert.equal(dl1b.status, 200, 'Pass #1 download #2 failed');
    const dl1bBuf = Buffer.from(await dl1b.arrayBuffer());
    assert.equal(sha256HexBuf(dl1bBuf), dl1aSha, 'Repeat download SHA-256 must match verbatim');

    const st1After = await fetchJson<{ claim: ClaimRunnerDto }>(`${apiBase}/api/claim/status`, {
      headers: { cookie: pass1Cookie },
    });
    assert.equal(st1After.data.claim.downloadCount, 2);
    assert.equal(st1After.data.claim.deliveryStatus, 'delivered');

    // Attempt second angle (1001-b) on Pass #1 -> rejected 409, 0 extra spend.
    const c1Other = await fetchJson<{ code: string }>(`${apiBase}/api/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: pass1Cookie },
      body: JSON.stringify({ offerId: offer1001b.offerId }),
    });
    assert.equal(c1Other.status, 409, `Expected 409 for 1001-b, got ${c1Other.status}`);
    assert.equal(c1Other.data.code, 'PASS_ALREADY_CLAIMED_OTHER');

    const sumAfter1 = await fetchJson<{
      summary: {
        event: { spentShannons: string; reservedShannons: string };
        reconciliationInvariantOk: boolean;
      };
    }>(`${apiBase}/api/admin/events/${eventId}/summary`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(sumAfter1.data.summary.event.spentShannons, '100000000');
    assert.equal(sumAfter1.data.summary.event.reservedShannons, '0');
    assert.equal(sumAfter1.data.summary.reconciliationInvariantOk, true);
    console.log(
      `[6/10] Pass #1 (1001-a) settled in ${claim1Ms}ms: paymentHash=${claim1.paymentHashMasked} preimage=${claim1.preimageMasked} ` +
        `exif=undefined repeatDownload=2(sha256=${maskHex(dl1aSha, 8)}) 1001-b=409(${c1Other.data.code}) spent=1 tCKB`,
    );

    // 8. Pass #2 (bib 1002) claims 1002-a -> settles -> downloads -> cap reached!
    const offer1002a = offersByCode.get('1002-a')!;
    const pass2Cookie = await openPassSession(pass1002.token);
    const tClaim2 = Date.now();
    const c2Post = await fetchJson<{ claim: ClaimRunnerDto }>(`${apiBase}/api/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: pass2Cookie },
      body: JSON.stringify({ offerId: offer1002a.offerId }),
    });
    assert.equal(c2Post.status, 202);
    const claim2 = await waitForClaimSettled(apiBase, pass2Cookie);
    const claim2Ms = Date.now() - tClaim2;

    const dl2 = await fetch(`${apiBase}/api/claim/download`, { headers: { cookie: pass2Cookie } });
    assert.equal(dl2.status, 200);
    const dl2Buf = Buffer.from(await dl2.arrayBuffer());
    const dl2Meta = await sharp(dl2Buf).metadata();
    assert.equal(dl2Meta.format, 'jpeg');
    assert.equal(dl2Meta.exif, undefined, 'Pass #2 decrypted JPEG MUST have exif === undefined');
    const dl2Sha = sha256HexBuf(dl2Buf);

    // Verify capReached === true on Pass #3 /api/claim/me and Pass #3 POST /api/claim blocked 409 CAP_REACHED.
    const offer1003a = offersByCode.get('1003-a')!;
    const pass3Cookie = await openPassSession(pass1003.token);
    const me3 = await fetchJson<{ event: { capReached: boolean } }>(`${apiBase}/api/claim/me`, {
      headers: { cookie: pass3Cookie },
    });
    assert.equal(me3.status, 200);
    assert.equal(me3.data.event.capReached, true, 'Event must report capReached=true after 2 payouts');

    const c3Post = await fetchJson<{ code: string }>(`${apiBase}/api/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: pass3Cookie },
      body: JSON.stringify({ offerId: offer1003a.offerId }),
    });
    assert.equal(c3Post.status, 409, `Expected 409 CAP_REACHED for Pass #3, got ${c3Post.status}`);
    assert.equal(c3Post.data.code, 'CAP_REACHED');

    // Confirm ZERO payment session exists on Sponsor Fiber node for Pass #3's invoice hash.
    let pass3UnpaidConfirmed = false;
    try {
      await sponsorFiber.getPayment(offer1003a.paymentHash);
    } catch {
      pass3UnpaidConfirmed = true;
    }
    assert.equal(pass3UnpaidConfirmed, true, 'Pass #3 invoice must have ZERO Fiber payment session');
    console.log(
      `[7/10] Pass #2 (1002-a) settled in ${claim2Ms}ms: paymentHash=${claim2.paymentHashMasked} preimage=${claim2.preimageMasked} exif=undefined; ` +
        `Pass #3 (1003-a) blocked 409 CAP_REACHED (0 payment)`,
    );

    // 9. Restart Seller Gallery #2 -> verify live paidCount=2, totalEarnedShannons=200000000, openCount=4 + optional repair check.
    const sellerConfig2 = makeSellerConfig();
    const sellerStore2 = new SellerStore({
      dataDir: sellerConfig2.dataDir,
      dbPath: sellerConfig2.dbPath,
    });
    const stageClient2 = new SponsorStageClient({
      baseUrl: sellerConfig2.sponsorApiUrl,
      apiKey: sellerConfig2.stagingApiKey,
    });
    gallery2 = await createGalleryServer({
      config: sellerConfig2,
      store: sellerStore2,
      fiberClient: sellerFiber,
      stageClient: stageClient2,
      logger: createLogger({ service: 'live-e2e-seller-2', level: 'error' }),
      closeStoreOnClose: true,
    });
    await gallery2.listen({ host: '127.0.0.1', port: 0 });
    const gallery2Port = (gallery2.server.address() as AddressInfo).port;
    const gallery2Base = `http://127.0.0.1:${gallery2Port}`;

    const gSum = await fetchJson<{
      totalOffers: number;
      stagedRemote: number;
      paidCount: number;
      openCount: number;
      totalEarnedShannons: string;
      fiberReachable: boolean;
    }>(`${gallery2Base}/api/gallery/summary?refresh=1`, {
      headers: { authorization: `Bearer ${sellerAdminToken}` },
    });
    assert.equal(gSum.status, 200);
    assert.equal(gSum.data.totalOffers, 6);
    assert.equal(gSum.data.stagedRemote, 6);
    assert.equal(gSum.data.paidCount, 2);
    assert.equal(gSum.data.openCount, 4);
    assert.equal(gSum.data.totalEarnedShannons, '200000000');
    assert.equal(gSum.data.fiberReachable, true);
    console.log(
      `[8/10] Seller Gallery #2 restarted OK: paidCount=${gSum.data.paidCount} openCount=${gSum.data.openCount} totalEarnedShannons=${gSum.data.totalEarnedShannons}`,
    );

    // Repair verification (zero second charge): corrupt 1002-a ciphertext on Sponsor disk -> 503 DELIVERY_NEEDS_REPAIR -> Seller Gallery repair -> 200 download with identical SHA-256!
    let repairVerified = false;
    if (!skipRepair) {
      const storedOffer2 = repo.getOfferById(offer1002a.offerId);
      assert.ok(storedOffer2, 'Expected stored offer 1002-a in Sponsor DB');
      const absBlobPath = blobStore.resolveSafe(storedOffer2.encryptedRelPath);
      const corrupted = Buffer.from(readFileSync(absBlobPath));
      corrupted[0] = (corrupted[0]! ^ 0xff) & 0xff;
      writeFileSync(absBlobPath, corrupted);

      const dlCorrupt = await fetchJson<{ code: string }>(`${apiBase}/api/claim/download`, {
        headers: { cookie: pass2Cookie },
      });
      assert.equal(dlCorrupt.status, 503, `Expected 503 on corrupted blob, got ${dlCorrupt.status}`);
      assert.equal(dlCorrupt.data.code, 'DELIVERY_NEEDS_REPAIR');

      const stNeedsRepair = await fetchJson<{ claim: ClaimRunnerDto }>(
        `${apiBase}/api/claim/status`,
        { headers: { cookie: pass2Cookie } },
      );
      assert.equal(stNeedsRepair.data.claim.payoutStatus, 'succeeded');
      assert.equal(stNeedsRepair.data.claim.deliveryStatus, 'needs_repair');

      const repairRes = await fetchJson<{ offer: { offerId: string } }>(
        `${gallery2Base}/api/gallery/offers/${offer1002a.offerId}/repair`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${sellerAdminToken}` },
        },
      );
      assert.equal(repairRes.status, 200, `Gallery repair failed: ${JSON.stringify(repairRes.data)}`);

      const dlRepaired = await fetch(`${apiBase}/api/claim/download`, {
        headers: { cookie: pass2Cookie },
      });
      assert.equal(dlRepaired.status, 200, 'Download after repair must succeed with 200');
      const dlRepairedBuf = Buffer.from(await dlRepaired.arrayBuffer());
      assert.equal(
        sha256HexBuf(dlRepairedBuf),
        dl2Sha,
        'Repaired download bytes must match pre-corruption SHA-256 verbatim',
      );
      repairVerified = true;
      console.log(
        `[9/10] Zero-second-charge repair verified on 1002-a: corrupt -> 503(DELIVERY_NEEDS_REPAIR) -> POST /api/gallery/offers/:id/repair(200) -> 200 download SHA-256 match`,
      );
    } else {
      console.log('[9/10] Repair check skipped (--skip-repair)');
    }

    // 10. Final summary, ledger.csv verification, and post-payment live channel balances.
    const finalSummary = await fetchJson<{
      summary: {
        event: { spentShannons: string; reservedShannons: string; capShannons: string };
        claims: { succeeded: number; failed: number };
        reconciliationInvariantOk: boolean;
      };
    }>(`${apiBase}/api/admin/events/${eventId}/summary`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(finalSummary.status, 200);
    assert.equal(finalSummary.data.summary.event.spentShannons, '200000000');
    assert.equal(finalSummary.data.summary.event.reservedShannons, '0');
    assert.equal(finalSummary.data.summary.claims.succeeded, 2);
    assert.equal(finalSummary.data.summary.reconciliationInvariantOk, true);

    const csvRes = await fetch(`${apiBase}/api/admin/events/${eventId}/ledger.csv`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    const csvLines = csvText.trim().split(/\r?\n/);
    assert.equal(
      csvLines[0],
      'id,event_id,claim_id,entry_type,delta_cap_shannons,delta_reserved_shannons,delta_spent_shannons,payment_hash,note,created_at_ms',
    );
    assert.ok(csvLines.length >= 6, `Expected >= 6 CSV rows (header + entries), got ${csvLines.length}`);

    const [postSponsorChannels, postSellerChannels] = await Promise.all([
      sponsorFiber.listChannels(),
      sellerFiber.listChannels(),
    ]);
    const postSponsorCh = postSponsorChannels.channels.find(
      (c) => c.channel_id === preSponsorCh.channel_id,
    )!;
    const postSellerCh = postSellerChannels.channels.find(
      (c) => c.channel_id === preSellerCh.channel_id,
    )!;
    const postSponsorLocal = hexQuantityToBigInt(postSponsorCh.local_balance);
    const postSponsorRemote = hexQuantityToBigInt(postSponsorCh.remote_balance);
    const postSellerLocal = hexQuantityToBigInt(postSellerCh.local_balance);
    const postSellerRemote = hexQuantityToBigInt(postSellerCh.remote_balance);
    assert.equal(preSponsorLocal - postSponsorLocal, 200_000_000n, 'Sponsor channel must decrease by exactly 2 tCKB');
    assert.equal(postSellerLocal - preSellerLocal, 200_000_000n, 'Seller channel must increase by exactly 2 tCKB');

    const totalElapsedMs = Date.now() - startedAt;
    console.log(
      `[10/10] Ledger CSV (${csvLines.length - 1} entries) & channel accounting verified OK!`,
    );
    console.log(
      '\n=== BibDrop Live Real-Testnet E2E PASSED (masked summary) ===\n' +
        JSON.stringify(
          {
            ok: true,
            totalElapsedMs,
            packSixOffersMs: packElapsedMs,
            claim1Ms,
            claim2Ms,
            pass1PaymentHashMasked: claim1.paymentHashMasked,
            pass1PreimageMasked: claim1.preimageMasked,
            pass2PaymentHashMasked: claim2.paymentHashMasked,
            pass2PreimageMasked: claim2.preimageMasked,
            pass3BlockedCode: c3Post.data.code,
            galleryStoppedVerified: galleryOfflineConfirmed,
            exifStrippedAllDownloads: true,
            repeatDownloadVerified: true,
            repairZeroSecondChargeVerified: repairVerified,
            galleryPaidCount: gSum.data.paidCount,
            galleryOpenCount: gSum.data.openCount,
            galleryTotalEarnedShannons: gSum.data.totalEarnedShannons,
            sponsorSpentShannons: finalSummary.data.summary.event.spentShannons,
            sponsorReservedShannons: finalSummary.data.summary.event.reservedShannons,
            reconciliationInvariantOk: finalSummary.data.summary.reconciliationInvariantOk,
            ledgerCsvRows: csvLines.length - 1,
            channelBalancesBefore: {
              sponsorLocalTckb: formatCkb(preSponsorLocal),
              sponsorRemoteTckb: formatCkb(preSponsorRemote),
              sellerLocalTckb: formatCkb(preSellerLocal),
              sellerRemoteTckb: formatCkb(preSellerRemote),
            },
            channelBalancesAfter: {
              sponsorLocalTckb: formatCkb(postSponsorLocal),
              sponsorRemoteTckb: formatCkb(postSponsorRemote),
              sellerLocalTckb: formatCkb(postSellerLocal),
              sellerRemoteTckb: formatCkb(postSellerRemote),
            },
          },
          null,
          2,
        ),
    );
  } finally {
    if (gallery1) await gallery1.close().catch(() => {});
    if (gallery2) await gallery2.close().catch(() => {});
    if (apiServer) await apiServer.close().catch(() => {});
    if (apiDb) {
      try {
        apiDb.close();
      } catch {
        // ignore
      }
    }
    if (!keepTemp) {
      rmSync(tempRoot, { recursive: true, force: true });
      console.log(`[cleanup] Removed isolated temp dir ${path.relative(REPO_ROOT, tempRoot)}`);
    } else {
      console.log(`[cleanup] Preserved temp dir (--keep-temp): ${tempRoot}`);
    }
  }
}

main().catch((err) => {
  console.error(`[live-e2e-testnet] ERROR: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(1);
});
