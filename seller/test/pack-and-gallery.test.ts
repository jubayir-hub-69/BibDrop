import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FiberRpcClient,
  TESTNET_CHAIN_HASH,
  type FiberInvoiceStatus,
} from '@bibdrop/api/fiber';
import {
  ConflictError,
  bigintToHexQuantity,
  decryptOfferAssetWithTag,
  randomBytes32Hex,
  sha256Hex,
} from '@bibdrop/shared';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCliPath } from '../src/cli.js';
import { loadSellerConfig, type SellerConfig } from '../src/config.js';
import { SELLER_SESSION_COOKIE, createGalleryServer } from '../src/gallery-server.js';
import {
  packAndStagePhoto,
  packBatchFromDirectory,
  processImageForOffer,
  repairStagedOffer,
} from '../src/pack.js';
import { SponsorStageClient, type StageOfferMetadataPayload } from '../src/stage-client.js';
import { SellerStore } from '../src/store.js';

const SELLER_PUBKEY = '03a972d8db780c24e297eaa2a4fb9aafd850af2294d05f6661e3882de9088fa8ca';
const SPONSOR_PUBKEY = '03da69047570bc02aa01a16a160588496bff6168ce6776648e47593d3e133cfa41';
const FAKE_SIGNATURE = 'a'.repeat(208);

const SECRET_ARTIST = 'Secret_Photographer_Alice_EXIF';
const SECRET_COPYRIGHT = 'Secret_Copyright_BibDrop_2026';
const SECRET_DESCRIPTION = 'Secret_GPS_Location_FinishLine_42_195km';

interface StoredStubInvoice {
  paymentHash: `0x${string}`;
  preimageHex: string; // 64 lowercase hex (no 0x)
  amountHex: `0x${string}`;
  currency: 'Fibt';
  invoiceAddress: string;
  timestampHex: `0x${string}`;
  expiryHex: `0x${string}`;
  status: FiberInvoiceStatus;
}

interface CapturedStageRequest {
  kind: 'stage' | 'repair';
  offerIdParam?: string;
  authorization: string | undefined;
  contentType: string;
  rawBody: Buffer;
  metadataRaw: string;
  metadata: StageOfferMetadataPayload;
  ciphertext: Buffer;
  preview: Buffer;
}

async function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function createExifJpegFixture(
  width = 1280,
  height = 800,
  color: { r: number; g: number; b: number } = { r: 34, g: 112, b: 196 },
  orientation?: number,
): Promise<Buffer> {
  const exifData = {
    IFD0: {
      Artist: SECRET_ARTIST,
      Copyright: SECRET_COPYRIGHT,
      ImageDescription: SECRET_DESCRIPTION,
      Make: 'SecretCameraCorp',
      Model: 'SecretModelX1',
    },
    IFD3: {
      GPSLatitudeRef: 'N',
      GPSLatitude: '37/1 46/1 2999/100',
      GPSLongitudeRef: 'W',
      GPSLongitude: '122/1 25/1 999/100',
      GPSAltitude: '15/1',
    },
  };
  let pipeline = sharp({
    create: { width, height, channels: 3, background: color },
  }).jpeg({ quality: 95 });
  if (orientation !== undefined) {
    pipeline = pipeline.withMetadata({ orientation }).withExifMerge(exifData);
  } else {
    pipeline = pipeline.withExif(exifData);
  }
  return pipeline.toBuffer();
}

async function startFiberRpcStub() {
  const invoices = new Map<string, StoredStubInvoice>();
  let newInvoiceCalls = 0;
  let getInvoiceCalls = 0;
  let inFlightNewInvoice = 0;
  let maxInFlightNewInvoice = 0;
  let newInvoiceDelayMs = 0;
  let nodeDown = false;
  let seq = 0;

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    if (nodeDown) {
      res.destroy();
      return;
    }
    const raw = await readRequestBody(req);
    const body = JSON.parse(raw.toString('utf8')) as {
      id: number;
      method: string;
      params: unknown[];
    };

    const reply = (result: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    };
    const replyErr = (code: number, message: string) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code, message } }));
    };

    if (body.method === 'node_info') {
      reply({
        version: '0.10.1',
        commit_hash: 'd9b6bbd',
        pubkey: SELLER_PUBKEY,
        features: ['channel_v2_optional', 'basic_mpp_required'],
        node_name: 'bibdrop-seller-test',
        addresses: ['/ip4/127.0.0.1/tcp/8226/p2p/QmTestSellerPeer'],
        chain_hash: TESTNET_CHAIN_HASH,
        open_channel_auto_accept_min_ckb_funding_amount: '0x2540be400',
        auto_accept_channel_ckb_funding_amount: '0x2540be400',
        default_funding_lock_script: {
          code_hash: '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8',
          hash_type: 'type',
          args: '0x2d983e955fdb308bd95c8a22c1c124b99b078fa5',
        },
        tlc_expiry_delta: '0xdbba00',
        tlc_min_value: '0x0',
        tlc_fee_proportional_millionths: '0x3e8',
        channel_count: '0x1',
        pending_channel_count: '0x0',
        peers_count: '0x1',
        udt_cfg_infos: [],
      });
      return;
    }

    if (body.method === 'list_channels') {
      reply({
        channels: [
          {
            channel_id: `0x${'11'.repeat(32)}`,
            is_public: false,
            is_acceptor: true,
            is_one_way: false,
            channel_outpoint: `0x${'22'.repeat(36)}`,
            pubkey: SPONSOR_PUBKEY,
            funding_udt_type_script: null,
            state: { state_name: 'ChannelReady' },
            local_balance: '0x5f5e100',
            offered_tlc_balance: '0x0',
            remote_balance: '0x94a39af00',
            received_tlc_balance: '0x0',
            pending_tlcs: [],
            latest_commitment_transaction_hash: null,
            created_at: bigintToHexQuantity(BigInt(Date.now() - 60_000)),
            enabled: true,
            tlc_expiry_delta: '0xdbba00',
            tlc_fee_proportional_millionths: '0x3e8',
            shutdown_transaction_hash: null,
            failure_detail: null,
          },
        ],
      });
      return;
    }

    if (body.method === 'list_peers') {
      reply({
        peers: [{ pubkey: SPONSOR_PUBKEY, address: '/ip4/127.0.0.1/tcp/8228' }],
      });
      return;
    }

    if (body.method === 'new_invoice') {
      newInvoiceCalls += 1;
      inFlightNewInvoice += 1;
      maxInFlightNewInvoice = Math.max(maxInFlightNewInvoice, inFlightNewInvoice);
      try {
        if (newInvoiceDelayMs > 0) {
          await new Promise((r) => setTimeout(r, newInvoiceDelayMs));
        }
        const params = (body.params[0] ?? {}) as {
          amount: `0x${string}`;
          currency: 'Fibt';
          hash_algorithm?: string;
          payment_preimage?: string;
          expiry?: `0x${string}`;
          allow_mpp?: boolean;
          description?: string;
        };
        expect(params.hash_algorithm).toBe('sha256');
        expect(params.allow_mpp).toBe(false);
        expect(params.payment_preimage).toMatch(/^0x[0-9a-f]{64}$/);

        const preimageHex = params.payment_preimage!.slice(2);
        const paymentHash = `0x${sha256Hex(Buffer.from(preimageHex, 'hex'))}` as `0x${string}`;
        if (invoices.has(paymentHash)) {
          replyErr(-32000, 'invoice already exists');
          return;
        }
        seq += 1;
        const timestampHex = bigintToHexQuantity(BigInt(Date.now()));
        const expiryHex = params.expiry ?? '0xe10';
        const invoiceAddress = `fibt1testinvoice${String(seq).padStart(6, '0')}${paymentHash.slice(2, 26)}`;

        const stored: StoredStubInvoice = {
          paymentHash,
          preimageHex,
          amountHex: params.amount,
          currency: params.currency,
          invoiceAddress,
          timestampHex,
          expiryHex,
          status: 'Open',
        };
        invoices.set(paymentHash, stored);

        reply({
          invoice_address: invoiceAddress,
          invoice: {
            currency: params.currency,
            amount: params.amount,
            signature: FAKE_SIGNATURE,
            data: {
              timestamp: timestampHex,
              payment_hash: paymentHash,
              attrs: [
                ...(params.description ? [{ description: params.description }] : []),
                { expiry_time: expiryHex },
                { final_htlc_minimum_expiry_delta: '0x927c00' },
                { hash_algorithm: 'sha256' },
                { payee_public_key: SELLER_PUBKEY },
              ],
            },
          },
        });
      } finally {
        inFlightNewInvoice -= 1;
      }
      return;
    }

    if (body.method === 'get_invoice') {
      getInvoiceCalls += 1;
      const params = (body.params[0] ?? {}) as { payment_hash: string };
      const stored = invoices.get(params.payment_hash);
      if (!stored) {
        replyErr(-32000, 'invoice not found');
        return;
      }
      reply({
        invoice_address: stored.invoiceAddress,
        invoice: {
          currency: stored.currency,
          amount: stored.amountHex,
          signature: FAKE_SIGNATURE,
          data: {
            timestamp: stored.timestampHex,
            payment_hash: stored.paymentHash,
            attrs: [
              { expiry_time: stored.expiryHex },
              { hash_algorithm: 'sha256' },
              { payee_public_key: SELLER_PUBKEY },
            ],
          },
        },
        status: stored.status,
      });
      return;
    }

    replyErr(-32601, `Method not found: ${body.method}`);
  };

  const server: Server = createServer((req, res) => {
    void handler(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    invoices,
    getNewInvoiceCalls: () => newInvoiceCalls,
    getGetInvoiceCalls: () => getInvoiceCalls,
    getMaxInFlightNewInvoice: () => maxInFlightNewInvoice,
    setNewInvoiceDelayMs: (ms: number) => {
      newInvoiceDelayMs = ms;
    },
    setNodeDown: (down: boolean) => {
      nodeDown = down;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function startSponsorStub(expectedApiKey: string, eventId: string, photographerId: string) {
  const captured: CapturedStageRequest[] = [];
  let failNextStageStatus: number | null = null;
  const stagedByOfferId = new Map<string, CapturedStageRequest>();

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${expectedApiKey}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } }));
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/seller/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          photographerId,
          eventId,
          displayName: 'Alice Finish Line',
          fiberPubkey: SELLER_PUBKEY,
        }),
      );
      return;
    }

    const repairMatch = /^\/api\/seller\/offers\/([^/]+)\/repair$/.exec(url.pathname);
    const isStage = req.method === 'POST' && url.pathname === '/api/seller/offers/stage';
    const isRepair = req.method === 'POST' && repairMatch !== null;

    if (isStage || isRepair) {
      const rawBody = await readRequestBody(req);
      if (isStage && failNextStageStatus !== null) {
        const status = failNextStageStatus;
        failNextStageStatus = null;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'UPSTREAM_ERROR', message: 'Injected stage failure' } }));
        return;
      }

      const contentType = req.headers['content-type'] ?? '';
      const form = await new Response(new Uint8Array(rawBody), {
        headers: { 'content-type': contentType },
      }).formData();

      const metadataRaw = form.get('metadata');
      const ciphertextPart = form.get('ciphertext');
      const previewPart = form.get('preview');
      if (
        typeof metadataRaw !== 'string' ||
        !(ciphertextPart instanceof Blob) ||
        !(previewPart instanceof Blob)
      ) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'BAD_MULTIPART', message: 'Missing parts' } }));
        return;
      }

      const metadata = JSON.parse(metadataRaw) as StageOfferMetadataPayload;
      const ciphertext = Buffer.from(await ciphertextPart.arrayBuffer());
      const preview = Buffer.from(await previewPart.arrayBuffer());

      const record: CapturedStageRequest = {
        kind: isRepair ? 'repair' : 'stage',
        authorization: auth,
        contentType,
        rawBody,
        metadataRaw,
        metadata,
        ciphertext,
        preview,
      };
      if (isRepair && repairMatch[1]) {
        record.offerIdParam = decodeURIComponent(repairMatch[1]);
      }

      captured.push(record);
      const existed = stagedByOfferId.has(metadata.offerId);
      stagedByOfferId.set(metadata.offerId, record);

      if (isRepair) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ repaired: true, offer: { offerId: metadata.offerId } }));
      } else {
        res.writeHead(existed ? 200 : 201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ created: !existed, offer: { offerId: metadata.offerId } }));
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    captured,
    stagedByOfferId,
    setFailNextStageStatus: (status: number | null) => {
      failNextStageStatus = status;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

function assertNoPreimageInRequest(req: CapturedStageRequest, preimageHex: string): void {
  const preimageBytes = Buffer.from(preimageHex, 'hex');
  const rawLower = req.rawBody.toString('latin1').toLowerCase();
  expect(rawLower).not.toContain(preimageHex.toLowerCase());
  expect(rawLower).not.toContain(`0x${preimageHex.toLowerCase()}`);
  expect(req.rawBody.includes(preimageBytes)).toBe(false);
  expect(req.rawBody.toString('utf8')).not.toContain(preimageBytes.toString('base64'));
  expect(req.rawBody.toString('utf8')).not.toContain(preimageBytes.toString('base64url'));

  const keys = Object.keys(req.metadata);
  expect(keys.some((k) => k.toLowerCase().includes('preimage'))).toBe(false);
  expect(keys.some((k) => k.toLowerCase() === 'plaintext')).toBe(false);
}

describe('BibDrop seller pipeline & gallery server', () => {
  let tmpDir: string;
  let dataDir: string;
  let sealKey: string;
  let stagingApiKey: string;
  let adminToken: string;
  let fiberStub: Awaited<ReturnType<typeof startFiberRpcStub>>;
  let sponsorStub: Awaited<ReturnType<typeof startSponsorStub>>;
  let store: SellerStore;
  let fiberClient: FiberRpcClient;
  let stageClient: SponsorStageClient;
  let config: SellerConfig;

  const eventId = 'evt_city_marathon_2026';
  const photographerId = 'ph_alice_01';

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'bibdrop-seller-test-'));
    dataDir = path.join(tmpDir, 'seller-data');
    sealKey = randomBytes32Hex();
    stagingApiKey = `stg_${randomBytes32Hex()}`;
    adminToken = `adm_${randomBytes32Hex()}`;

    fiberStub = await startFiberRpcStub();
    sponsorStub = await startSponsorStub(stagingApiKey, eventId, photographerId);
    config = loadSellerConfig({
      env: {
        NODE_ENV: 'test',
        SELLER_HOST: '127.0.0.1',
        SELLER_GALLERY_PORT: '0',
        SELLER_DATA_DIR: dataDir,
        SELLER_FIBER_RPC_URL: fiberStub.url,
        SPONSOR_API_URL: sponsorStub.url,
        SELLER_STAGING_API_KEY: stagingApiKey,
        SELLER_SEAL_KEY: sealKey,
        SELLER_ADMIN_TOKEN: adminToken,
        SELLER_CORS_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
        INVOICE_CACHE_TTL_MS: '5000',
      },
    });
    store = new SellerStore({ dataDir: config.dataDir, dbPath: config.dbPath });
    fiberClient = new FiberRpcClient({ url: config.fiberRpcUrl, timeoutMs: 5_000 });
    stageClient = new SponsorStageClient({
      baseUrl: config.sponsorApiUrl,
      apiKey: config.stagingApiKey,
      timeoutMs: 10_000,
    });
  });

  afterEach(async () => {
    store.close();
    await Promise.all([fiberStub.close(), sponsorStub.close()]);
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('loads BOM-prefixed .env without overwriting process env and rejects placeholders/secrets safely', async () => {
    const envFile = path.join(tmpDir, '.env.bom');
    const fileSeal = randomBytes32Hex();
    const fileAdmin = `adm_file_${randomBytes32Hex()}`;
    const fileStage = `stg_file_${randomBytes32Hex()}`;
    await writeFile(
      envFile,
      `\uFEFFSELLER_GALLERY_PORT=4099\r\nSELLER_STAGING_API_KEY="${fileStage}"\r\nSELLER_SEAL_KEY=${fileSeal}\r\nSELLER_ADMIN_TOKEN=${fileAdmin}\r\n`,
      'utf8',
    );

    const loaded = loadSellerConfig({
      env: { SELLER_GALLERY_PORT: '4055' },
      loadEnv: true,
      envPath: envFile,
    });
    expect(loaded.port).toBe(4055); // explicit env wins over .env
    expect(loaded.sealKey).toBe(fileSeal);
    expect(loaded.stagingApiKey).toBe(fileStage);
    expect(loaded.adminToken).toBe(fileAdmin);
    expect(loaded.defaultPriceShannons).toBe(100_000_000n);
    expect(loaded.currency).toBe('Fibt');

    const badAdmin = 'CHANGE_ME_SUPER_SECRET_DO_NOT_ECHO';
    let thrownMsg = '';
    try {
      loadSellerConfig({
        env: {
          SELLER_STAGING_API_KEY: 'CHANGE_ME_STAGE',
          SELLER_SEAL_KEY: 'ABCDEF'.repeat(10) + 'ABCD', // uppercase rejected
          SELLER_ADMIN_TOKEN: badAdmin,
        },
      });
    } catch (err) {
      thrownMsg = err instanceof Error ? err.message : String(err);
    }
    expect(thrownMsg).toContain('SELLER_STAGING_API_KEY');
    expect(thrownMsg).toContain('SELLER_SEAL_KEY');
    expect(thrownMsg).toContain('SELLER_ADMIN_TOKEN');
    expect(thrownMsg).not.toContain(badAdmin);
    expect(thrownMsg).not.toContain('ABCDEF');
  });

  it('rejects path traversal in SellerStore relative paths', () => {
    const validRel = store.buildBlobRelPath('masters', 'off:with:colons.1', 'jpg');
    expect(validRel).toMatch(/^masters\/[0-9a-f]{2}\/[0-9a-f]{64}\.jpg$/);
    expect(() => store.resolveSafeRelPath(validRel)).not.toThrow();

    for (const bad of [
      '../seller.db',
      'masters/../../etc/passwd.jpg',
      'masters\\aa\\' + '0'.repeat(64) + '.jpg',
      'C:\\Windows\\win.ini',
      '/etc/passwd',
      'other/aa/' + '0'.repeat(64) + '.jpg',
      'masters/aa/' + '0'.repeat(64) + '.exe',
    ]) {
      expect(() => store.resolveSafeRelPath(bad)).toThrow();
    }
  });

  it('strips 100% of EXIF/GPS/IPTC/XMP/ICC metadata, bakes EXIF orientation, and watermarks WebP preview', async () => {
    // 1200x800 with EXIF Orientation=6 (90 deg CW) -> oriented master must be 800x1200.
    const original = await createExifJpegFixture(1200, 800, { r: 20, g: 90, b: 180 }, 6);
    const origMeta = await sharp(original).metadata();
    expect(origMeta.exif).toBeDefined();
    expect(origMeta.orientation).toBe(6);
    expect(original.toString('latin1')).toContain(SECRET_ARTIST);
    expect(original.toString('latin1')).toContain(SECRET_DESCRIPTION);

    const processed = await processImageForOffer(original);
    expect(processed.mimeType).toBe('image/jpeg');
    expect(processed.width).toBe(800);
    expect(processed.height).toBe(1200);
    expect(processed.previewMimeType).toBe('image/webp');

    const masterMeta = await sharp(processed.strippedMaster).metadata();
    expect(masterMeta.exif).toBeUndefined();
    expect(masterMeta.icc).toBeUndefined();
    expect(masterMeta.iptc).toBeUndefined();
    expect(masterMeta.xmp).toBeUndefined();
    expect(masterMeta.tifftagPhotoshop).toBeUndefined();
    expect(masterMeta.orientation).toBeUndefined();
    const masterLatin1 = processed.strippedMaster.toString('latin1');
    expect(masterLatin1).not.toContain(SECRET_ARTIST);
    expect(masterLatin1).not.toContain(SECRET_COPYRIGHT);
    expect(masterLatin1).not.toContain(SECRET_DESCRIPTION);
    expect(masterLatin1).not.toContain('SecretCameraCorp');

    const previewMeta = await sharp(processed.preview).metadata();
    expect(previewMeta.format).toBe('webp');
    expect(previewMeta.width).toBeLessThanOrEqual(960);
    expect(previewMeta.exif).toBeUndefined();
    expect(previewMeta.icc).toBeUndefined();
    expect(previewMeta.iptc).toBeUndefined();
    expect(previewMeta.xmp).toBeUndefined();
    expect(previewMeta.orientation).toBeUndefined();
    const previewLatin1 = processed.preview.toString('latin1');
    expect(previewLatin1).not.toContain(SECRET_ARTIST);
    expect(previewLatin1).not.toContain(SECRET_DESCRIPTION);

    // Confirm watermark actually altered pixels vs an unwatermarked WebP of the exact same size.
    const plainWebp = await sharp(processed.strippedMaster).webp({ quality: 78 }).raw().toBuffer();
    const wmWebp = await sharp(processed.preview).raw().toBuffer();
    expect(wmWebp.equals(plainWebp)).toBe(false);
  });

  it('packs & stages without ever transmitting preimage or plaintext, decrypts cleanly on Sponsor side, and repairs preserving payment_hash', async () => {
    const inputBuffer = await createExifJpegFixture(1400, 900, { r: 210, g: 60, b: 40 });
    const priceShannons = 150_000_000n; // 1.5 tCKB
    const offerId = 'off_bib1001_finish';

    const res = await packAndStagePhoto({
      inputBuffer,
      eventId,
      photographerId,
      bibNumber: '1001',
      photoCode: '1001-a',
      title: 'Finish Line Sprint',
      offerId,
      priceShannons,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });

    expect(res.created).toBe(true);
    expect(res.offer.offerId).toBe(offerId);
    expect(res.offer.stagedRemote).toBe(true);
    expect(res.offer.priceShannons).toBe('150000000');
    expect(res.offer.width).toBe(1400);
    expect(res.offer.height).toBe(900);

    // Public return object never contains secrets.
    const serializedRes = JSON.stringify(res);
    expect(serializedRes).not.toContain('sealedPreimage');
    expect(serializedRes).not.toContain('derivationSecret');
    expect(serializedRes).not.toContain('preimage');

    expect(sponsorStub.captured).toHaveLength(1);
    const stageReq = sponsorStub.captured[0]!;
    expect(stageReq.kind).toBe('stage');

    // Exact allowlisted metadata key set.
    expect(Object.keys(stageReq.metadata).sort()).toEqual(
      [
        'authTagHex',
        'bibNumber',
        'ciphertextBytes',
        'ciphertextSha256',
        'derivationSecretHex',
        'eventId',
        'height',
        'invoiceExpiresAtMs',
        'invoiceRaw',
        'ivHex',
        'mimeType',
        'offerId',
        'paymentHash',
        'photoCode',
        'plaintextBytes',
        'previewMimeType',
        'priceShannons',
        'title',
        'width',
      ].sort(),
    );

    const stubInvoice = fiberStub.invoices.get(stageReq.metadata.paymentHash);
    expect(stubInvoice).toBeDefined();

    // Preimage & original EXIF/plaintext never appear anywhere in the Sponsor HTTP request!
    assertNoPreimageInRequest(stageReq, stubInvoice!.preimageHex);
    expect(stageReq.rawBody.includes(inputBuffer)).toBe(false);
    expect(stageReq.rawBody.toString('latin1')).not.toContain(SECRET_ARTIST);
    expect(stageReq.rawBody.toString('latin1')).not.toContain(SECRET_DESCRIPTION);
    expect(stageReq.ciphertext.subarray(0, 3).toString('hex')).not.toBe('ffd8ff'); // not raw JPEG

    // Ciphertext digest matches metadata.
    expect(sha256Hex(stageReq.ciphertext)).toBe(stageReq.metadata.ciphertextSha256);

    // Preview is resized <= 960px wide WebP with zero EXIF.
    const prevMeta = await sharp(stageReq.preview).metadata();
    expect(prevMeta.format).toBe('webp');
    expect(prevMeta.width).toBe(960);
    expect(prevMeta.exif).toBeUndefined();

    // Sponsor-side decryption succeeds using ONLY preimage recovered from Fiber + derivationSecret + AAD.
    const decrypted = decryptOfferAssetWithTag({
      ciphertextWithTag: stageReq.ciphertext,
      ivHex: stageReq.metadata.ivHex,
      paymentPreimageHex: stubInvoice!.preimageHex,
      derivationSecretHex: stageReq.metadata.derivationSecretHex,
      aad: { eventId, offerId, photographerId, priceShannons },
    });
    expect(decrypted.byteLength).toBe(stageReq.metadata.plaintextBytes);
    expect(stageReq.rawBody.includes(decrypted)).toBe(false);

    const decryptedMeta = await sharp(decrypted).metadata();
    expect(decryptedMeta.format).toBe('jpeg');
    expect(decryptedMeta.width).toBe(1400);
    expect(decryptedMeta.height).toBe(900);
    expect(decryptedMeta.exif).toBeUndefined();
    expect(decryptedMeta.icc).toBeUndefined();
    expect(decryptedMeta.iptc).toBeUndefined();
    expect(decryptedMeta.xmp).toBeUndefined();
    expect(decrypted.toString('latin1')).not.toContain(SECRET_ARTIST);

    // Also verify local master matches decrypted output byte-for-byte.
    const storedRow = store.getByOfferId(offerId);
    expect(storedRow).not.toBeNull();
    const localMaster = await store.readMaster(storedRow!);
    expect(localMaster.equals(decrypted)).toBe(true);

    // Re-packing same active offerId without overwrite throws ConflictError (protects sealed_preimage).
    await expect(
      packAndStagePhoto({
        inputBuffer,
        eventId,
        photographerId,
        bibNumber: '1001',
        photoCode: '1001-a',
        offerId,
        priceShannons,
        expirySeconds: 3600,
        sellerSealKey: sealKey,
        fiberClient,
        stageClient,
        store,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Repair keeps exact same payment_hash & invoice, uses fresh IV & derivation_secret, decrypts with ORIGINAL preimage.
    const repairRes = await repairStagedOffer({
      offerId,
      sellerSealKey: sealKey,
      stageClient,
      store,
    });
    expect(repairRes.offer.paymentHash).toBe(res.offer.paymentHash);
    expect(repairRes.previousCiphertextSha256).toBe(res.offer.ciphertextSha256);
    expect(repairRes.offer.ciphertextSha256).not.toBe(res.offer.ciphertextSha256);

    expect(sponsorStub.captured).toHaveLength(2);
    const repairReq = sponsorStub.captured[1]!;
    expect(repairReq.kind).toBe('repair');
    expect(repairReq.offerIdParam).toBe(offerId);
    expect(repairReq.metadata.paymentHash).toBe(stageReq.metadata.paymentHash);
    expect(repairReq.metadata.invoiceRaw).toBe(stageReq.metadata.invoiceRaw);
    expect(repairReq.metadata.ivHex).not.toBe(stageReq.metadata.ivHex);
    expect(repairReq.metadata.derivationSecretHex).not.toBe(stageReq.metadata.derivationSecretHex);
    expect(repairReq.metadata.ciphertextSha256).not.toBe(stageReq.metadata.ciphertextSha256);
    assertNoPreimageInRequest(repairReq, stubInvoice!.preimageHex);

    const decryptedAfterRepair = decryptOfferAssetWithTag({
      ciphertextWithTag: repairReq.ciphertext,
      ivHex: repairReq.metadata.ivHex,
      paymentPreimageHex: stubInvoice!.preimageHex,
      derivationSecretHex: repairReq.metadata.derivationSecretHex,
      aad: { eventId, offerId, photographerId, priceShannons },
    });
    expect(decryptedAfterRepair.equals(decrypted)).toBe(true);
  });

  it('persists local offer row and sealed preimage before Sponsor upload fails', async () => {
    const inputBuffer = await createExifJpegFixture(200, 200);
    sponsorStub.setFailNextStageStatus(503);

    await expect(
      packAndStagePhoto({
        inputBuffer,
        eventId,
        photographerId,
        bibNumber: '2002',
        photoCode: '2002-a',
        offerId: 'off_fail_stage',
        priceShannons: 100_000_000n,
        expirySeconds: 3600,
        sellerSealKey: sealKey,
        fiberClient,
        stageClient,
        store,
      }),
    ).rejects.toThrow();

    const row = store.getByOfferId('off_fail_stage');
    expect(row).not.toBeNull();
    expect(row!.stagedRemote).toBe(false);
    expect(row!.sealedPreimage.startsWith('v1:')).toBe(true);
    const master = await store.readMaster(row!);
    expect(master.byteLength).toBe(row!.plaintextBytes);
  });

  it('packs batch from manifest.json with bounded concurrency, skips existing, and isolates corrupt files', async () => {
    const batchDir = path.join(tmpDir, 'batch');
    const img = await createExifJpegFixture(300, 200, { r: 80, g: 160, b: 90 });
    await import('node:fs/promises').then((fs) => fs.mkdir(batchDir, { recursive: true }));

    const manifest = [];
    for (let i = 1; i <= 5; i++) {
      const file = `100${i}-a.jpg`;
      await writeFile(path.join(batchDir, file), img);
      manifest.push({
        file,
        bibNumber: `100${i}`,
        photoCode: `100${i}-a`,
        title: `Runner 100${i}`,
      });
    }
    // Add one corrupt image to confirm batch isolation.
    await writeFile(path.join(batchDir, '9999-bad.jpg'), Buffer.from('not-a-valid-jpeg'));
    manifest.push({ file: '9999-bad.jpg', bibNumber: '9999', photoCode: '9999-bad' });
    await writeFile(path.join(batchDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

    fiberStub.setNewInvoiceDelayMs(25);
    const progressEvents: number[] = [];

    const first = await packBatchFromDirectory({
      dir: batchDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
      concurrency: 2,
      onProgress: (p) => progressEvents.push(p.completed),
    });

    expect(first.total).toBe(6);
    expect(first.packed).toBe(5);
    expect(first.skipped).toBe(0);
    expect(first.failed).toBe(1);
    expect(progressEvents).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fiberStub.getMaxInFlightNewInvoice()).toBeLessThanOrEqual(2);
    expect(fiberStub.getNewInvoiceCalls()).toBe(5);

    // Replace corrupt file with a valid JPEG and rerun with skipExisting=true.
    await writeFile(path.join(batchDir, '9999-bad.jpg'), img);
    fiberStub.setNewInvoiceDelayMs(0);
    const second = await packBatchFromDirectory({
      dir: batchDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
      concurrency: 3,
      skipExisting: true,
    });

    expect(second.total).toBe(6);
    expect(second.packed).toBe(1);
    expect(second.skipped).toBe(5);
    expect(second.failed).toBe(0);
    expect(fiberStub.getNewInvoiceCalls()).toBe(6);

    // Also test manifest.csv parsing with quoted comma title and auto-scan fallback.
    const csvDir = path.join(tmpDir, 'csv-batch');
    await import('node:fs/promises').then((fs) => fs.mkdir(csvDir, { recursive: true }));
    await writeFile(path.join(csvDir, '2001-b.png'), await sharp(img).png().toBuffer());
    await writeFile(
      path.join(csvDir, 'manifest.csv'),
      '\uFEFFfile,bibNumber,photoCode,title\r\n2001-b.png,2001,2001-b,"Finish, Mile 26.2"\r\n',
    );
    const csvRes = await packBatchFromDirectory({
      dir: csvDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });
    expect(csvRes.packed).toBe(1);
    expect(csvRes.results[0]!.offer?.title).toBe('Finish, Mile 26.2');
    expect(csvRes.results[0]!.offer?.mimeType).toBe('image/png');

    // Auto-scan without manifest + path traversal rejection in manifest.
    const scanDir = path.join(tmpDir, 'scan-batch');
    await import('node:fs/promises').then((fs) => fs.mkdir(scanDir, { recursive: true }));
    await writeFile(path.join(scanDir, '4001-finish.webp'), await sharp(img).webp().toBuffer());
    const scanRes = await packBatchFromDirectory({
      dir: scanDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });
    expect(scanRes.packed).toBe(1);
    expect(scanRes.results[0]!.offer?.bibNumber).toBe('4001');
    expect(scanRes.results[0]!.offer?.mimeType).toBe('image/webp');

    const travDir = path.join(tmpDir, 'trav-batch');
    await import('node:fs/promises').then((fs) => fs.mkdir(travDir, { recursive: true }));
    await writeFile(
      path.join(travDir, 'manifest.json'),
      JSON.stringify([{ file: '../batch/1001-a.jpg', bibNumber: '5001', photoCode: '5001-a' }]),
    );
    const travRes = await packBatchFromDirectory({
      dir: travDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });
    expect(travRes.failed).toBe(1);
    expect(travRes.results[0]!.error).toContain('escapes source directory');
  });

  it('refuses to transmit forbidden metadata keys or leaked preimage in SponsorStageClient', async () => {
    const preimage = randomBytes32Hex();
    const ct = Buffer.alloc(64, 7);
    const baseMeta: StageOfferMetadataPayload = {
      eventId,
      offerId: 'off_guard_1',
      photoCode: 'g-1',
      title: null,
      mimeType: 'image/jpeg',
      width: 100,
      height: 100,
      plaintextBytes: 48,
      ciphertextBytes: 64,
      ciphertextSha256: sha256Hex(ct),
      ivHex: 'a'.repeat(24),
      authTagHex: 'b'.repeat(32),
      derivationSecretHex: randomBytes32Hex(),
      previewMimeType: 'image/webp',
      priceShannons: '100000000',
      paymentHash: `0x${sha256Hex(Buffer.from(preimage, 'hex'))}`,
      invoiceRaw: `fibt1guardinvoice${'x'.repeat(32)}`,
      invoiceExpiresAtMs: Date.now() + 3600_000,
      bibNumber: '1',
    };

    await expect(
      stageClient.stageOffer({
        metadata: { ...baseMeta, paymentPreimage: preimage } as StageOfferMetadataPayload,
        ciphertext: ct,
        preview: Buffer.from([1, 2, 3]),
        assertNoPreimageHex: preimage,
      }),
    ).rejects.toThrow(/forbidden metadata key/i);

    await expect(
      stageClient.stageOffer({
        metadata: { ...baseMeta, title: `oops ${preimage}` },
        ciphertext: ct,
        preview: Buffer.from([1, 2, 3]),
        assertNoPreimageHex: preimage,
      }),
    ).rejects.toThrow(/payment_preimage/i);

    expect(sponsorStub.captured).toHaveLength(0);
  });

  it('resolves relative CLI paths against INIT_CWD, reuses offerId on overwrite, blocks overwriting Paid invoices, and rejects non-contract IDs before new_invoice', async () => {
    const repoRoot = path.join(tmpDir, 'repo');
    const sellerCwd = path.join(repoRoot, 'seller');
    expect(resolveCliPath('data/sample-source', { INIT_CWD: repoRoot }, sellerCwd)).toBe(
      path.join(repoRoot, 'data', 'sample-source'),
    );
    expect(resolveCliPath('data/sample-source', {}, sellerCwd)).toBe(
      path.join(sellerCwd, 'data', 'sample-source'),
    );
    const absPath = path.join(tmpDir, 'abs-photos');
    expect(resolveCliPath(absPath, { INIT_CWD: repoRoot }, sellerCwd)).toBe(absPath);

    const img = await createExifJpegFixture(160, 120);

    // Non-contract IDs (dots, colons, Windows reserved names) fail BEFORE calling new_invoice.
    for (const badId of ['off.dot', 'off:colon', 'CON', 'nul']) {
      await expect(
        packAndStagePhoto({
          inputBuffer: img,
          eventId,
          photographerId,
          bibNumber: '777',
          photoCode: '777-a',
          offerId: badId,
          priceShannons: 100_000_000n,
          expirySeconds: 3600,
          sellerSealKey: sealKey,
          fiberClient,
          stageClient,
          store,
        }),
      ).rejects.toThrow();
    }
    expect(fiberStub.getNewInvoiceCalls()).toBe(0);

    // Batch overwrite without explicit offerId reuses the existing offerId instead of minting a new one.
    const owDir = path.join(tmpDir, 'overwrite-batch');
    await import('node:fs/promises').then((fs) => fs.mkdir(owDir, { recursive: true }));
    await writeFile(path.join(owDir, '8001-a.jpg'), img);

    const r1 = await packBatchFromDirectory({
      dir: owDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });
    expect(r1.packed).toBe(1);
    const firstOffer = r1.results[0]!.offer!;
    expect(firstOffer.offerId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

    // Re-running without overwrite or skipExisting rejects before minting an orphan invoice.
    const callsBeforeConflict = fiberStub.getNewInvoiceCalls();
    const rConflict = await packBatchFromDirectory({
      dir: owDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
    });
    expect(rConflict.failed).toBe(1);
    expect(fiberStub.getNewInvoiceCalls()).toBe(callsBeforeConflict);

    // With overwrite=true (while invoice is still Open), reuses exact same offerId and replaces cleanly.
    const r2 = await packBatchFromDirectory({
      dir: owDir,
      eventId,
      photographerId,
      priceShannons: 100_000_000n,
      expirySeconds: 3600,
      sellerSealKey: sealKey,
      fiberClient,
      stageClient,
      store,
      overwrite: true,
    });
    expect(r2.packed).toBe(1);
    expect(r2.results[0]!.offer!.offerId).toBe(firstOffer.offerId);
    expect(r2.results[0]!.offer!.paymentHash).not.toBe(firstOffer.paymentHash);
    expect(store.listOffers({ eventId }).total).toBe(1);

    // Once Paid, overwrite=true MUST refuse to clobber sealedPreimage!
    const secondHash = r2.results[0]!.offer!.paymentHash;
    fiberStub.invoices.get(secondHash)!.status = 'Paid';
    const sealedBefore = store.getByOfferId(firstOffer.offerId)!.sealedPreimage;
    const callsBeforePaidOw = fiberStub.getNewInvoiceCalls();

    await expect(
      packAndStagePhoto({
        inputBuffer: img,
        eventId,
        photographerId,
        bibNumber: '8001',
        photoCode: '8001-a',
        offerId: firstOffer.offerId,
        priceShannons: 100_000_000n,
        expirySeconds: 3600,
        sellerSealKey: sealKey,
        fiberClient,
        stageClient,
        store,
        overwrite: true,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(fiberStub.getNewInvoiceCalls()).toBe(callsBeforePaidOw);
    expect(store.getByOfferId(firstOffer.offerId)!.sealedPreimage).toBe(sealedBefore);
  });

  it('serves gallery health, enforces auth + CSRF, reports live paid summary, and supports pack/repair/preview', async () => {
    const app = await createGalleryServer({
      config,
      store,
      fiberClient,
      stageClient,
    });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const allowedOrigin = 'http://127.0.0.1:5173';

    try {
      // 1. Public health endpoint (no auth, no secrets).
      const healthRes = await fetch(`${baseUrl}/api/gallery/health`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('referrer-policy')).toBe('no-referrer');
      const health = (await healthRes.json()) as {
        ok: boolean;
        service: string;
        live: boolean;
        nodeConnected: boolean;
        pubkeyMasked: string;
        uptimeMs: number;
      };
      expect(health.ok).toBe(true);
      expect(health.service).toBe('bibdrop-seller-gallery');
      expect(health.live).toBe(true);
      expect(health.nodeConnected).toBe(true);
      expect(health.pubkeyMasked).toContain('...');
      expect(JSON.stringify(health)).not.toContain(adminToken);
      expect(JSON.stringify(health)).not.toContain(sealKey);

      // 2. Unauthenticated protected endpoints return 401.
      for (const route of ['/api/gallery/summary', '/api/gallery/offers', '/api/gallery/node']) {
        const r = await fetch(`${baseUrl}${route}`);
        expect(r.status).toBe(401);
      }
      const meBefore = (await (await fetch(`${baseUrl}/api/gallery/auth/me`)).json()) as {
        authenticated: boolean;
      };
      expect(meBefore.authenticated).toBe(false);

      // 3. Invalid login returns 401; valid login sets HttpOnly cookie.
      const badLogin = await fetch(`${baseUrl}/api/gallery/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: allowedOrigin },
        body: JSON.stringify({ token: 'wrong-token-value-1234567890' }),
      });
      expect(badLogin.status).toBe(401);

      const loginRes = await fetch(`${baseUrl}/api/gallery/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: allowedOrigin },
        body: JSON.stringify({ token: adminToken }),
      });
      expect(loginRes.status).toBe(200);
      const setCookie = loginRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(`${SELLER_SESSION_COOKIE}=`);
      expect(setCookie.toLowerCase()).toContain('httponly');
      expect(setCookie.toLowerCase()).toContain('samesite=lax');
      const cookiePair = setCookie.split(';')[0]!;

      const meAfter = (await (
        await fetch(`${baseUrl}/api/gallery/auth/me`, { headers: { cookie: cookiePair } })
      ).json()) as { authenticated: boolean; authMethod: string };
      expect(meAfter).toMatchObject({ authenticated: true, authMethod: 'cookie' });

      // 4. CSRF guard blocks cookie-authenticated POST without Origin, empty Origin, or evil Origin.
      const csrfMissing = await fetch(`${baseUrl}/api/gallery/offers/off_x/repair`, {
        method: 'POST',
        headers: { cookie: cookiePair },
      });
      expect(csrfMissing.status).toBe(403);

      const csrfEmpty = await fetch(`${baseUrl}/api/gallery/offers/off_x/repair`, {
        method: 'POST',
        headers: { cookie: cookiePair, origin: '' },
      });
      expect(csrfEmpty.status).toBe(403);

      const csrfEvil = await fetch(`${baseUrl}/api/gallery/offers/off_x/repair`, {
        method: 'POST',
        headers: { cookie: cookiePair, origin: 'https://evil.example' },
      });
      expect(csrfEvil.status).toBe(403);

      const loginEmptyOrigin = await fetch(`${baseUrl}/api/gallery/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: '' },
        body: JSON.stringify({ token: adminToken }),
      });
      expect(loginEmptyOrigin.status).toBe(403);

      const logoutMissingOrigin = await fetch(`${baseUrl}/api/gallery/auth/logout`, {
        method: 'POST',
        headers: { cookie: cookiePair },
      });
      expect(logoutMissingOrigin.status).toBe(403);

      // 5. Pack two photos via POST /api/gallery/pack (auto-resolving eventId/photographerId from Sponsor health).
      const img1 = await createExifJpegFixture(800, 600, { r: 10, g: 150, b: 120 });
      const img2 = await createExifJpegFixture(800, 600, { r: 180, g: 120, b: 20 });

      const form1 = new FormData();
      form1.set('file', new Blob([new Uint8Array(img1)], { type: 'image/jpeg' }), '3001-a.jpg');
      form1.set('bibNumber', '3001');
      form1.set('photoCode', '3001-a');
      form1.set('title', 'Winner 100% Effort');
      form1.set('priceCkb', '2');
      const pack1Res = await fetch(`${baseUrl}/api/gallery/pack`, {
        method: 'POST',
        headers: { cookie: cookiePair, origin: allowedOrigin },
        body: form1,
      });
      expect(pack1Res.status).toBe(201);
      const pack1Body = (await pack1Res.json()) as {
        created: boolean;
        offer: { offerId: string; paymentHash: string; priceShannons: string; previewUrl: string };
      };
      expect(pack1Body.created).toBe(true);
      expect(pack1Body.offer.priceShannons).toBe('200000000');
      expect(JSON.stringify(pack1Body)).not.toContain('sealedPreimage');
      expect(JSON.stringify(pack1Body)).not.toContain('preimage');

      const form2 = new FormData();
      form2.set('file', new Blob([new Uint8Array(img2)], { type: 'image/jpeg' }), '3002-a.jpg');
      form2.set('bibNumber', '3002');
      form2.set('photoCode', '3002-a');
      form2.set('priceCkb', '1.5');
      const pack2Res = await fetch(`${baseUrl}/api/gallery/pack`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
        body: form2,
      });
      expect(pack2Res.status).toBe(201);
      const pack2Body = (await pack2Res.json()) as {
        offer: { offerId: string; paymentHash: string; priceShannons: string };
      };

      // Overwriting an Open offer via POST /api/gallery/pack without offerId reuses existing offerId.
      const form2Overwrite = new FormData();
      form2Overwrite.set('file', new Blob([new Uint8Array(img2)], { type: 'image/jpeg' }), '3002-a.jpg');
      form2Overwrite.set('bibNumber', '3002');
      form2Overwrite.set('photoCode', '3002-a');
      form2Overwrite.set('priceCkb', '1.5');
      form2Overwrite.set('overwrite', 'true');
      const pack2OwRes = await fetch(`${baseUrl}/api/gallery/pack`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
        body: form2Overwrite,
      });
      expect(pack2OwRes.status).toBe(200);
      const pack2OwBody = (await pack2OwRes.json()) as {
        created: boolean;
        offer: { offerId: string; paymentHash: string };
      };
      expect(pack2OwBody.created).toBe(false);
      expect(pack2OwBody.offer.offerId).toBe(pack2Body.offer.offerId);
      pack2Body.offer.paymentHash = pack2OwBody.offer.paymentHash;

      // 6. Preview route returns watermarked WebP bytes with cookie auth and 401 without auth.
      expect((await fetch(`${baseUrl}${pack1Body.offer.previewUrl}`)).status).toBe(401);
      const previewRes = await fetch(`${baseUrl}${pack1Body.offer.previewUrl}`, {
        headers: { cookie: cookiePair },
      });
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers.get('content-type')).toContain('image/webp');
      const previewBuf = Buffer.from(await previewRes.arrayBuffer());
      expect((await sharp(previewBuf).metadata()).format).toBe('webp');

      // 7. Mark first invoice Paid and verify live summary + cache + refresh.
      fiberStub.invoices.get(pack1Body.offer.paymentHash)!.status = 'Paid';
      const summary1 = (await (
        await fetch(`${baseUrl}/api/gallery/summary`, { headers: { cookie: cookiePair } })
      ).json()) as {
        totalOffers: number;
        stagedRemote: number;
        openCount: number;
        paidCount: number;
        totalEarnedShannons: string;
        fiberReachable: boolean;
      };
      expect(summary1).toMatchObject({
        totalOffers: 2,
        stagedRemote: 2,
        openCount: 1,
        paidCount: 1,
        totalEarnedShannons: '200000000',
        fiberReachable: true,
      });

      // Mark second invoice Paid too: cached call stays 1, `?refresh=1` updates to 2 and 3.5 tCKB.
      fiberStub.invoices.get(pack2Body.offer.paymentHash)!.status = 'Paid';
      const callsBeforeCached = fiberStub.getGetInvoiceCalls();
      const summaryCached = (await (
        await fetch(`${baseUrl}/api/gallery/summary`, { headers: { cookie: cookiePair } })
      ).json()) as { paidCount: number; totalEarnedShannons: string };
      expect(fiberStub.getGetInvoiceCalls()).toBe(callsBeforeCached);
      expect(summaryCached.paidCount).toBe(1);

      const summaryFresh = (await (
        await fetch(`${baseUrl}/api/gallery/summary?refresh=1`, { headers: { cookie: cookiePair } })
      ).json()) as { paidCount: number; totalEarnedShannons: string };
      expect(summaryFresh.paidCount).toBe(2);
      expect(summaryFresh.totalEarnedShannons).toBe('350000000');

      // 8. Search with literal `%` matches only 'Winner 100% Effort' (LIKE wildcard escaped).
      const offersRes = (await (
        await fetch(`${baseUrl}/api/gallery/offers?search=${encodeURIComponent('100%')}`, {
          headers: { cookie: cookiePair },
        })
      ).json()) as {
        items: Array<{ offerId: string; invoiceStatus: string }>;
        pagination: { total: number };
      };
      expect(offersRes.pagination.total).toBe(1);
      expect(offersRes.items[0]!.offerId).toBe(pack1Body.offer.offerId);
      expect(offersRes.items[0]!.invoiceStatus).toBe('Paid');

      // 9. Node endpoint returns connected status & channel balances as decimal strings.
      const nodeInfo = (await (
        await fetch(`${baseUrl}/api/gallery/node`, { headers: { cookie: cookiePair } })
      ).json()) as { connected: boolean; pubkey: string; readyChannelCount: number; channels: unknown[] };
      expect(nodeInfo.connected).toBe(true);
      expect(nodeInfo.pubkey).toBe(SELLER_PUBKEY);
      expect(nodeInfo.readyChannelCount).toBe(1);
      expect(nodeInfo.channels).toHaveLength(1);

      // 10. Repair via POST /api/gallery/offers/:id/repair preserves paymentHash and still decrypts.
      const repairRes = await fetch(
        `${baseUrl}/api/gallery/offers/${encodeURIComponent(pack1Body.offer.offerId)}/repair`,
        {
          method: 'POST',
          headers: { cookie: cookiePair, origin: allowedOrigin },
        },
      );
      expect(repairRes.status).toBe(200);
      const repairBody = (await repairRes.json()) as {
        offer: { paymentHash: string; ciphertextSha256: string };
        previousCiphertextSha256: string;
      };
      expect(repairBody.offer.paymentHash).toBe(pack1Body.offer.paymentHash);
      expect(repairBody.offer.ciphertextSha256).not.toBe(repairBody.previousCiphertextSha256);

      const latestStage = sponsorStub.stagedByOfferId.get(pack1Body.offer.offerId)!;
      expect(latestStage.kind).toBe('repair');
      const preimageHex = fiberStub.invoices.get(pack1Body.offer.paymentHash)!.preimageHex;
      assertNoPreimageInRequest(latestStage, preimageHex);
      const decryptedRepaired = decryptOfferAssetWithTag({
        ciphertextWithTag: latestStage.ciphertext,
        ivHex: latestStage.metadata.ivHex,
        paymentPreimageHex: preimageHex,
        derivationSecretHex: latestStage.metadata.derivationSecretHex,
        aad: {
          eventId,
          offerId: pack1Body.offer.offerId,
          photographerId,
          priceShannons: 200_000_000n,
        },
      });
      expect((await sharp(decryptedRepaired).metadata()).exif).toBeUndefined();

      // 11. Status filter, missing-offer 404, and graceful degraded response when Fiber node is offline.
      const paidFiltered = (await (
        await fetch(`${baseUrl}/api/gallery/offers?status=Paid`, {
          headers: { authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { pagination: { total: number } };
      expect(paidFiltered.pagination.total).toBe(2);

      const missingRepair = await fetch(`${baseUrl}/api/gallery/offers/off_does_not_exist/repair`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(missingRepair.status).toBe(404);

      fiberStub.setNodeDown(true);
      const degradedHealth = (await (await fetch(`${baseUrl}/api/gallery/health`)).json()) as {
        ok: boolean;
        nodeConnected: boolean;
        pubkeyMasked: string | null;
      };
      expect(degradedHealth.ok).toBe(true);
      expect(degradedHealth.nodeConnected).toBe(false);
      expect(degradedHealth.pubkeyMasked).toBeNull();

      const degradedSummary = (await (
        await fetch(`${baseUrl}/api/gallery/summary?refresh=1`, {
          headers: { authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { fiberReachable: boolean; unknownCount: number };
      expect(degradedSummary.fiberReachable).toBe(false);
      expect(degradedSummary.unknownCount).toBe(2);
      fiberStub.setNodeDown(false);

      // 12. Logout invalidates cookie session.
      const logoutRes = await fetch(`${baseUrl}/api/gallery/auth/logout`, {
        method: 'POST',
        headers: { cookie: cookiePair, origin: allowedOrigin },
      });
      expect(logoutRes.status).toBe(200);
      const afterLogout = await fetch(`${baseUrl}/api/gallery/summary`, {
        headers: { cookie: cookiePair },
      });
      expect(afterLogout.status).toBe(401);
    } finally {
      await app.close();
    }
  });
});
