#!/usr/bin/env tsx
/**
 * BibDrop Production Full-Stack Launcher for live browser verification & filming.
 *
 * Boots all 5 real components against real CKB Pudge testnet Fiber v0.10.1 nodes:
 *   1. Sponsor Fiber `fnn.exe` (`:8227` RPC / `:8228` P2P)
 *   2. Seller Fiber `fnn.exe` (`:8229` RPC / `:8226` P2P, peer-connected)
 *   3. Real Sponsor API (`api/dist/index.js`, default `http://127.0.0.1:4000`)
 *   4. Real Seller Gallery (`seller/dist/index.js`, default `http://127.0.0.1:4020`)
 *   5. Real Vite Web UI (`web/`, default `http://127.0.0.1:5173`, or `--preview` on `:4173`)
 *
 * Optional flags:
 *   --seed        Idempotently creates the "BibDrop 5K Finish Line" event (`cap = 2.002 tCKB`,
 *                 `price = 1 tCKB`), registers Seller `fnn` pubkey, mints 3 passes (`1001..1003`),
 *                 packs & stages 6 fresh 1-hour real testnet invoices from `data/sample-source/`,
 *                 and writes pass claim URLs + login instructions to gitignored
 *                 `data/live-session-info.json` (NEVER prints raw secrets or tokens to stdout).
 *   --temp-dir    Uses a fresh isolated temp directory under `.fiber-data/` for Sponsor & Seller
 *                 SQLite DBs and blobs (deleted on exit unless `--keep-temp` is passed).
 *   --keep-temp   Preserves the `--temp-dir` directory on exit.
 *   --preview     Runs `vite preview` (`:4173`) instead of `vite` dev server (`:5173`).
 *   --no-web      Skips launching Vite (boots Fiber nodes + Sponsor API + Seller Gallery only).
 *
 * Clean `SIGINT`/`SIGTERM` teardown stops Vite, Seller Gallery, Sponsor API, and both `fnn.exe` nodes.
 *
 * Usage:
 *   npx tsx scripts/live-demo-stack.ts [--seed] [--temp-dir] [--preview] [--no-web]
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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
import {
  FIBER_DATA_DIR,
  NODE_ROLES,
  REPO_ROOT,
  getNodeSpec,
  parseDotEnv,
  sleep,
} from './fiber/_common.js';
import { startNodes } from './fiber/start-nodes.js';
import { stopNodes } from './fiber/stop-nodes.js';
import { generateSamplePhotos, type SamplePhotoManifestEntry } from './generate-sample-photos.js';

const SEED_EVENT_SLUG = 'bibdrop-5k-finish-line';
const SEED_EVENT_NAME = 'BibDrop 5K Finish Line';
const SAMPLE_SOURCE_DIR = path.join(REPO_ROOT, 'data', 'sample-source');
const SAMPLE_MANIFEST_PATH = path.join(SAMPLE_SOURCE_DIR, 'manifest.json');
const LIVE_SESSION_INFO_PATH = path.join(REPO_ROOT, 'data', 'live-session-info.json');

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
  throw new Error(`Missing Set-Cookie for ${cookieName}`);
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

async function ensureSamplePhotos(): Promise<SamplePhotoManifestEntry[]> {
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
      // Regenerate below.
    }
  }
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

async function waitForHttpReady(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.status < 500) {
        return;
      }
    } catch {
      // keep waiting
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms`);
}

function resolveViteCliPath(): string {
  const candidates = [
    path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
    path.join(REPO_ROOT, 'web', 'node_modules', 'vite', 'bin', 'vite.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not find vite CLI (run npm install first)');
}

async function main(): Promise<void> {
  const argv = new Set(process.argv.slice(2));
  const shouldSeed = argv.has('--seed');
  const useTempDir = argv.has('--temp-dir');
  const keepTemp = argv.has('--keep-temp');
  const usePreview = argv.has('--preview');
  const noWeb = argv.has('--no-web');

  const dotEnv = parseDotEnv();
  const sponsorSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec = getNodeSpec('seller', dotEnv);

  const webPort = usePreview ? 4173 : 5173;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const webLocalhostUrl = `http://localhost:${webPort}`;

  const tempRoot = useTempDir
    ? path.join(FIBER_DATA_DIR, `.live-stack-${process.pid}-${Date.now()}`)
    : null;
  if (tempRoot) {
    mkdirSync(tempRoot, { recursive: true });
  }

  let viteProc: ChildProcess | null = null;
  let galleryServer: Awaited<ReturnType<typeof createGalleryServer>> | null = null;
  let apiServer: Awaited<ReturnType<typeof createApp>> | null = null;
  let apiDb: ReturnType<typeof openDatabase> | null = null;
  let sellerStore: SellerStore | null = null;
  let shuttingDown = false;

  const cleanup = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`\n[live-demo-stack] Shutting down (${reason})...`);

    if (viteProc && !viteProc.killed) {
      try {
        viteProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      await sleep(400);
      if (viteProc.exitCode === null) {
        try {
          viteProc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
    if (galleryServer) {
      await galleryServer.close().catch(() => {});
    }
    if (sellerStore) {
      try {
        sellerStore.close();
      } catch {
        // ignore
      }
    }
    if (apiServer) {
      await apiServer.close().catch(() => {});
    }
    if (apiDb) {
      try {
        apiDb.close();
      } catch {
        // ignore
      }
    }
    try {
      await stopNodes(NODE_ROLES);
    } catch (err) {
      console.error(
        `[live-demo-stack] Error stopping Fiber nodes: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (tempRoot && !keepTemp) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
    console.log('[live-demo-stack] Shutdown complete.');
  };

  process.once('SIGINT', () => {
    void cleanup('SIGINT').then(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void cleanup('SIGTERM').then(() => process.exit(0));
  });

  try {
    // 1. Start both real Fiber v0.10.1 testnet nodes & ensure peer connection.
    console.log('[live-demo-stack] Starting Sponsor & Seller Fiber v0.10.1 testnet nodes...');
    await startNodes(NODE_ROLES, 60_000, { connect: true });

    const sponsorFiber = new FiberRpcClient({ url: sponsorSpec.rpcUrl, timeoutMs: 15_000 });
    const sellerFiber = new FiberRpcClient({ url: sellerSpec.rpcUrl, timeoutMs: 15_000 });
    const [sponsorInfo, sellerInfo, channelsRes] = await Promise.all([
      sponsorFiber.nodeInfo(),
      sellerFiber.nodeInfo(),
      sponsorFiber.listChannels({ pubkey: undefined }),
    ]);
    const readyCh = channelsRes.channels.find(
      (c) => c.pubkey === sellerInfo.pubkey && isChannelReady(c),
    );
    if (readyCh) {
      console.log(
        `[live-demo-stack] ChannelReady channel ${maskHex(readyCh.channel_id)}: ` +
          `sponsor=${formatCkb(hexQuantityToBigInt(readyCh.local_balance))} tCKB, ` +
          `seller=${formatCkb(hexQuantityToBigInt(readyCh.remote_balance))} tCKB`,
      );
    } else {
      console.warn(
        '[live-demo-stack] WARNING: No ChannelReady channel between Sponsor and Seller yet. Run: npm run fiber:open-channel',
      );
    }

    // 2. Load Sponsor API config (from .env, with optional --temp-dir overrides).
    const corsOrigins = Array.from(
      new Set([
        webUrl,
        webLocalhostUrl,
        'http://127.0.0.1:5173',
        'http://localhost:5173',
        'http://127.0.0.1:4020',
      ]),
    ).join(',');

    const tempSecrets = useTempDir
      ? {
          adminPassword: randomBytes(18).toString('base64url'),
          sessionSecret: randomBytes(32).toString('hex'),
          sponsorSealKey: randomBytes(32).toString('hex'),
          sellerSealKey: randomBytes(32).toString('hex'),
          sellerAdminToken: randomBytes(32).toString('hex'),
          stagingApiKey: randomBytes(32).toString('hex'),
        }
      : null;

    const apiEnvOverrides: Record<string, string | undefined> = {
      ...dotEnv,
      ...process.env,
      PUBLIC_APP_URL: webUrl,
      CORS_ORIGINS: corsOrigins,
      SPONSOR_FIBER_RPC_URL: sponsorSpec.rpcUrl,
    };
    if (tempRoot && tempSecrets) {
      apiEnvOverrides['DATABASE_PATH'] = path.join(tempRoot, 'sponsor.db');
      apiEnvOverrides['STORAGE_DIR'] = path.join(tempRoot, 'sponsor-storage');
      apiEnvOverrides['SPONSOR_ADMIN_PASSWORD'] = tempSecrets.adminPassword;
      apiEnvOverrides['SPONSOR_ADMIN_PASSWORD_HASH'] = '';
      apiEnvOverrides['SPONSOR_SESSION_SECRET'] = tempSecrets.sessionSecret;
      apiEnvOverrides['SPONSOR_SEAL_KEY'] = tempSecrets.sponsorSealKey;
    }

    const apiConfig = loadConfig({
      loadEnv: !useTempDir,
      env: apiEnvOverrides,
    });
    apiDb = openDatabase(apiConfig.databasePath);
    const repo = new BibDropRepository(apiDb);
    const blobStore = new BlobStore(apiConfig.storageDir);
    const apiLogLevel =
      apiConfig.logLevel === 'debug' ||
      apiConfig.logLevel === 'info' ||
      apiConfig.logLevel === 'warn' ||
      apiConfig.logLevel === 'error'
        ? apiConfig.logLevel
        : 'info';
    apiServer = await createApp({
      config: apiConfig,
      db: apiDb,
      repo,
      blobStore,
      fiberClient: sponsorFiber,
      logger: createLogger({ service: 'bibdrop-api', level: apiLogLevel }),
      startBackground: true,
    });
    await apiServer.app.listen({ host: apiConfig.host, port: apiConfig.port });
    const apiBase = `http://${apiConfig.host}:${apiConfig.port}`;
    console.log(`[live-demo-stack] Sponsor API listening on ${apiBase}`);

    // 3. Optionally seed live race event + photographer (aligning stagingApiKey before starting Seller Gallery!).
    let resolvedStagingApiKey =
      tempSecrets?.stagingApiKey ??
      process.env['SELLER_STAGING_API_KEY'] ??
      dotEnv['SELLER_STAGING_API_KEY'] ??
      '';
    let seededEventId: string | null = null;
    let seededPhotographerId: string | null = null;
    let seededPasses: Array<{ id: string; bibNumber: string; claimUrl: string }> = [];
    let seededReusedExisting = false;

    if (shouldSeed) {
      const adminPasswordForSeed =
        tempSecrets?.adminPassword ??
        process.env['SPONSOR_ADMIN_PASSWORD'] ??
        dotEnv['SPONSOR_ADMIN_PASSWORD'];
      if (!adminPasswordForSeed || adminPasswordForSeed.startsWith('CHANGE_ME')) {
        throw new Error(
          '--seed requires SPONSOR_ADMIN_PASSWORD in .env (run `npm run env:init` first) or pass --temp-dir',
        );
      }

      const loginRes = await fetchJson<{ authenticated: boolean }>(
        `${apiBase}/api/admin/auth/login`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: webUrl },
          body: JSON.stringify({ password: adminPasswordForSeed }),
        },
      );
      if (loginRes.status !== 200) {
        throw new Error(`--seed admin login failed (${loginRes.status})`);
      }
      const adminCookie = extractCookie(loginRes.res, 'bibdrop_admin_session');

      const existingEvent = repo.getEventBySlug(SEED_EVENT_SLUG);
      if (existingEvent) {
        seededEventId = existingEvent.id;
        seededReusedExisting = true;
        const photographers = repo.listPhotographers(existingEvent.id);
        const activePh = photographers.find(
          (p) => p.status === 'active' && p.fiberPubkey === sellerInfo.pubkey,
        );
        if (activePh) {
          seededPhotographerId = activePh.id;
        }
      }

      if (!seededEventId) {
        const evRes = await fetchJson<{ event: { id: string } }>(`${apiBase}/api/admin/events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: webUrl, cookie: adminCookie },
          body: JSON.stringify({
            slug: SEED_EVENT_SLUG,
            name: SEED_EVENT_NAME,
            sponsorName: 'BibDrop Live Sponsor',
            sponsorNote: 'Complimentary race finish photo powered by Nervos Fiber Network',
            capShannons: '200200000', // 2.002 tCKB (2 claims @ 1 tCKB + 0.001 max fee each)
            priceShannons: '100000000', // 1 tCKB
            maxFeeShannons: '100000', // 0.001 tCKB
            maxFeeRate: 5,
            currency: 'Fibt',
          }),
        });
        if (evRes.status !== 201) {
          throw new Error(`--seed create event failed (${evRes.status})`);
        }
        seededEventId = evRes.data.event.id;
      }

      if (!seededPhotographerId) {
        const createPhBody: Record<string, string> = {
          displayName: 'Finish Line Studio',
          fiberPubkey: sellerInfo.pubkey,
        };
        if (resolvedStagingApiKey.length >= 32 && !resolvedStagingApiKey.startsWith('CHANGE_ME')) {
          createPhBody['apiKey'] = resolvedStagingApiKey;
        }
        const phRes = await fetchJson<{ photographer: { id: string }; apiKey: string }>(
          `${apiBase}/api/admin/events/${seededEventId}/photographers`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: webUrl, cookie: adminCookie },
            body: JSON.stringify(createPhBody),
          },
        );
        if (phRes.status !== 201) {
          throw new Error(`--seed create photographer failed (${phRes.status})`);
        }
        seededPhotographerId = phRes.data.photographer.id;
        resolvedStagingApiKey = phRes.data.apiKey;
      }

      const existingPasses = repo.listPasses(seededEventId, { page: 1, limit: 10 });
      if (existingPasses.total === 0) {
        const batchRes = await fetchJson<{
          passes: Array<{ id: string; bibNumber: string; claimUrl: string }>;
        }>(`${apiBase}/api/admin/events/${seededEventId}/passes/batch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: webUrl, cookie: adminCookie },
          body: JSON.stringify({
            passes: [
              { bibNumber: '1001', runnerLabel: 'Runner 1001' },
              { bibNumber: '1002', runnerLabel: 'Runner 1002' },
              { bibNumber: '1003', runnerLabel: 'Runner 1003' },
            ],
            autoLinkOffers: true,
          }),
        });
        if (batchRes.status !== 201) {
          throw new Error(`--seed batch passes failed (${batchRes.status})`);
        }
        seededPasses = batchRes.data.passes.map((p) => ({
          id: p.id,
          bibNumber: p.bibNumber,
          claimUrl: p.claimUrl,
        }));
      }
    }

    // 4. Start real Seller Gallery server (:4020).
    const sellerEnvOverrides: Record<string, string | undefined> = {
      ...dotEnv,
      ...process.env,
      SPONSOR_API_URL: apiBase,
      SELLER_FIBER_RPC_URL: sellerSpec.rpcUrl,
      SELLER_CORS_ORIGINS: `${webUrl},${webLocalhostUrl},${apiBase}`,
    };
    if (resolvedStagingApiKey.length > 0) {
      sellerEnvOverrides['SELLER_STAGING_API_KEY'] = resolvedStagingApiKey;
    }
    if (tempRoot && tempSecrets) {
      sellerEnvOverrides['SELLER_DATA_DIR'] = path.join(tempRoot, 'seller-data');
      sellerEnvOverrides['SELLER_SEAL_KEY'] = tempSecrets.sellerSealKey;
      sellerEnvOverrides['SELLER_ADMIN_TOKEN'] = tempSecrets.sellerAdminToken;
    }

    const sellerConfig = loadSellerConfig({
      loadEnv: !useTempDir,
      env: sellerEnvOverrides,
    });
    sellerStore = new SellerStore({
      dataDir: sellerConfig.dataDir,
      dbPath: sellerConfig.dbPath,
    });
    const stageClient = new SponsorStageClient({
      baseUrl: sellerConfig.sponsorApiUrl,
      apiKey: sellerConfig.stagingApiKey,
    });
    galleryServer = await createGalleryServer({
      config: sellerConfig,
      store: sellerStore,
      fiberClient: sellerFiber,
      stageClient,
      logger: createLogger({ service: 'bibdrop-seller-gallery', level: 'info' }),
      closeStoreOnClose: false,
    });
    await galleryServer.listen({ host: sellerConfig.host, port: sellerConfig.port });
    const galleryBase = `http://${sellerConfig.host}:${sellerConfig.port}`;
    console.log(`[live-demo-stack] Seller Gallery listening on ${galleryBase}`);

    // 5. If --seed, pack & stage 6 fresh 1-hour real testnet invoices and write gitignored data/live-session-info.json.
    if (shouldSeed && seededEventId && seededPhotographerId) {
      const sampleEntries = await ensureSamplePhotos();
      let stagedNow = 0;
      let skippedExisting = 0;
      const nowMs = Date.now();
      for (const entry of sampleEntries) {
        const existingLocal = sellerStore.getByEventAndPhotoCode(seededEventId, entry.photoCode);
        if (
          existingLocal &&
          existingLocal.stagedRemote &&
          existingLocal.invoiceExpiresAtMs > nowMs + 600_000
        ) {
          skippedExisting++;
          continue;
        }
        const sourceBytes = readFileSync(path.join(SAMPLE_SOURCE_DIR, entry.file));
        await packAndStagePhoto({
          inputBuffer: sourceBytes,
          eventId: seededEventId,
          photographerId: seededPhotographerId,
          offerId: existingLocal?.offerId,
          bibNumber: entry.bibNumber,
          photoCode: entry.photoCode,
          title: entry.title,
          priceShannons: 100_000_000n,
          currency: 'Fibt',
          expirySeconds: 3600,
          sellerSealKey: sellerConfig.sealKey,
          fiberClient: sellerFiber,
          stageClient,
          store: sellerStore,
          stage: true,
          overwrite: existingLocal !== null,
        });
        stagedNow++;
      }

      mkdirSync(path.dirname(LIVE_SESSION_INFO_PATH), { recursive: true });
      const sessionInfo = {
        createdAt: new Date().toISOString(),
        mode: useTempDir ? 'temp-dir' : 'env',
        reusedExistingEvent: seededReusedExisting,
        event: {
          id: seededEventId,
          slug: SEED_EVENT_SLUG,
          name: SEED_EVENT_NAME,
          capTckb: '2.002',
          priceTckb: '1',
        },
        urls: {
          web: webUrl,
          sponsorConsole: `${webUrl}/sponsor`,
          sellerConsole: `${webUrl}/seller`,
          sponsorApi: apiBase,
          sellerGallery: galleryBase,
        },
        fiber: {
          sponsorPubkeyMasked: maskHex(sponsorInfo.pubkey),
          sellerPubkeyMasked: maskHex(sellerInfo.pubkey),
          channelIdMasked: readyCh ? maskHex(readyCh.channel_id) : null,
        },
        offersStagedNow: stagedNow,
        offersSkippedFresh: skippedExisting,
        runnerPasses:
          seededPasses.length > 0
            ? seededPasses
            : 'Passes already existed for this event; reissue via /sponsor or run with --temp-dir for fresh tokens.',
        operatorAuthHint: useTempDir
          ? {
              note: 'Ephemeral --temp-dir credentials (stored only in this gitignored file).',
              sponsorAdminPassword: tempSecrets!.adminPassword,
              sellerAdminToken: tempSecrets!.sellerAdminToken,
            }
          : {
              note: 'Use SPONSOR_ADMIN_PASSWORD (for /sponsor) and SELLER_ADMIN_TOKEN (for /seller) from your local gitignored .env file.',
            },
      };
      writeFileSync(LIVE_SESSION_INFO_PATH, `${JSON.stringify(sessionInfo, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      console.log(
        `[live-demo-stack] Seed complete (staged=${stagedNow}, skippedFresh=${skippedExisting}). ` +
          `Runner URLs & login hints saved to gitignored ${path.relative(REPO_ROOT, LIVE_SESSION_INFO_PATH)} (secrets not printed to stdout).`,
      );
    }

    // 6. Launch Vite web server unless --no-web.
    if (!noWeb) {
      const viteCli = resolveViteCliPath();
      const viteArgs = usePreview
        ? [viteCli, 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort']
        : [viteCli, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'];
      viteProc = spawn(process.execPath, viteArgs, {
        cwd: path.join(REPO_ROOT, 'web'),
        env: {
          ...process.env,
          VITE_SPONSOR_PROXY_TARGET: apiBase,
          VITE_SELLER_PROXY_TARGET: galleryBase,
        },
        stdio: 'inherit',
      });
      viteProc.on('exit', (code) => {
        if (!shuttingDown) {
          console.error(`[live-demo-stack] Vite exited unexpectedly with code ${String(code)}`);
          void cleanup('vite-exit').then(() => process.exit(code ?? 1));
        }
      });
      await waitForHttpReady(webUrl, 30_000);
      console.log(`[live-demo-stack] Web UI ready on ${webUrl}`);
    }

    console.log('\n=== BibDrop Live Testnet Stack Ready ===');
    console.log(`  Web UI:          ${noWeb ? '(disabled via --no-web)' : webUrl}`);
    console.log(`  Sponsor Console: ${noWeb ? '(disabled)' : `${webUrl}/sponsor`}`);
    console.log(`  Seller Console:  ${noWeb ? '(disabled)' : `${webUrl}/seller`}`);
    console.log(`  Sponsor API:     ${apiBase}`);
    console.log(`  Seller Gallery:  ${galleryBase}`);
    console.log(`  Sponsor fnn RPC: ${sponsorSpec.rpcUrl}`);
    console.log(`  Seller fnn RPC:  ${sellerSpec.rpcUrl}`);
    if (shouldSeed) {
      console.log(`  Session info:    ${path.relative(REPO_ROOT, LIVE_SESSION_INFO_PATH)}`);
    }
    console.log('\nPress Ctrl+C to stop all services cleanly.');

    // Keep process alive until SIGINT/SIGTERM.
    await new Promise<never>(() => {});
  } catch (err) {
    console.error(
      `[live-demo-stack] ERROR: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
    );
    await cleanup('startup-error');
    process.exit(1);
  }
}

void main();
