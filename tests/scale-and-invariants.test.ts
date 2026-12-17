import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  FiberCurrency,
  bigintToHexQuantity,
  createLogger,
  encryptOfferAsset,
  hashPassword,
  randomBytes32Hex,
  sealSecret,
  sha256Hex,
} from '@bibdrop/shared';
import { type BibDropApp, createApp } from '../api/src/app.js';
import { type ApiConfig, loadConfig } from '../api/src/config.js';
import { BibDropRepository, type DatabaseHandle, openDatabase } from '../api/src/db/index.js';
import {
  type CkbInvoice,
  FiberRpcClient,
  type GetInvoiceResult,
  type GetPaymentResult,
  type InvoiceAttribute,
  type InvoiceResult,
} from '../api/src/fiber/index.js';
import { BlobStore } from '../api/src/storage/blob-store.js';
import { loadSellerConfig } from '../seller/src/config.js';
import { createGalleryServer } from '../seller/src/gallery-server.js';
import { packAndStagePhoto, repairStagedOffer } from '../seller/src/pack.js';
import { SponsorStageClient } from '../seller/src/stage-client.js';
import { SellerStore } from '../seller/src/store.js';

const ORIGIN = 'http://localhost:5173';
const ADMIN_PASSWORD = 'sponsor-scale-test-password-2026';
const SPONSOR_SEAL_KEY = '33'.repeat(32);
const SELLER_SEAL_KEY = '44'.repeat(32);
const SPONSOR_SESSION_SECRET = 'sponsor-session-secret-scale-test-at-least-32-chars';
const SELLER_ADMIN_TOKEN = '55'.repeat(32);
const SELLER_PUBKEY = `02${'ab'.repeat(32)}`;
const OTHER_PUBKEY = `03${'cd'.repeat(32)}`;
const SPONSOR_PUBKEY = `02${'ef'.repeat(32)}`;
const VALID_SIG = 'a'.repeat(208);

const ONE_CKB = 100_000_000n;
const MAX_FEE = 100_000n; // 0.001 tCKB

// ---------------------------------------------------------------------------
// Deterministic Loopback Two-Node Fiber JSON-RPC Test Harness (tests/ ONLY)
// ---------------------------------------------------------------------------

interface HarnessInvoiceRecord {
  raw: string;
  invoice: CkbInvoice;
  preimageHex: `0x${string}`;
  paymentHash: `0x${string}`;
  status: 'Open' | 'Paid' | 'Cancelled' | 'Expired';
}

interface HarnessPaymentBehavior {
  mode: 'immediate_success' | 'async_success' | 'drop_after_record' | 'fail';
  feeShannons?: bigint;
  delayMs?: number;
  failedError?: string;
}

class TwoNodeFiberTestHarness {
  private server!: http.Server;
  sponsorUrl = '';
  sellerUrl = '';

  private invoicesByRaw = new Map<string, HarnessInvoiceRecord>();
  private invoicesByHash = new Map<string, HarnessInvoiceRecord>();
  private paymentsByHash = new Map<string, GetPaymentResult>();
  private behaviors = new Map<string, HarnessPaymentBehavior>();

  defaultBehavior: HarnessPaymentBehavior = {
    mode: 'async_success',
    feeShannons: 0n,
    delayMs: 5,
  };

  sendPaymentCount = 0;
  sendPaymentCountByHash = new Map<string, number>();
  getPaymentCountByHash = new Map<string, number>();
  inFlightSendPayments = 0;
  maxConcurrentSendPayments = 0;

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        void this.handleRpc(req.url ?? '/', Buffer.concat(chunks).toString('utf8'), req, res);
      });
    });

    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = this.server.address() as AddressInfo;
    this.sponsorUrl = `http://127.0.0.1:${addr.port}/sponsor`;
    this.sellerUrl = `http://127.0.0.1:${addr.port}/seller`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  reset(): void {
    this.invoicesByRaw.clear();
    this.invoicesByHash.clear();
    this.paymentsByHash.clear();
    this.behaviors.clear();
    this.defaultBehavior = { mode: 'async_success', feeShannons: 0n, delayMs: 5 };
    this.sendPaymentCount = 0;
    this.sendPaymentCountByHash.clear();
    this.getPaymentCountByHash.clear();
    this.inFlightSendPayments = 0;
    this.maxConcurrentSendPayments = 0;
  }

  getPreimageForHash(paymentHash: string): `0x${string}` | undefined {
    return this.invoicesByHash.get(paymentHash.toLowerCase())?.preimageHex;
  }

  setBehavior(paymentHash: string, behavior: HarnessPaymentBehavior): void {
    this.behaviors.set(paymentHash.toLowerCase(), behavior);
  }

  registerCustomInvoice(opts?: {
    currency?: FiberCurrency;
    amountShannons?: bigint;
    payeePubkey?: string;
    hashAlgorithm?: 'sha256' | 'ckb_hash' | null;
    signed?: boolean;
    timestampMs?: number;
    expirySeconds?: number;
    preimageHex?: string;
    rawPrefix?: string;
  }): HarnessInvoiceRecord {
    const preimageRaw = opts?.preimageHex ?? randomBytes32Hex();
    const preimageHex: `0x${string}` = preimageRaw.startsWith('0x')
      ? (preimageRaw.toLowerCase() as `0x${string}`)
      : (`0x${preimageRaw.toLowerCase()}` as `0x${string}`);
    const paymentHash: `0x${string}` = `0x${sha256Hex(Buffer.from(preimageHex.slice(2), 'hex'))}`;
    const currency = opts?.currency ?? FiberCurrency.Fibt;
    const amountShannons = opts?.amountShannons ?? ONE_CKB;
    const payeePubkey = opts?.payeePubkey ?? SELLER_PUBKEY;
    const timestampMs = opts?.timestampMs ?? Date.now();
    const expirySeconds = opts?.expirySeconds ?? 3600;
    const hashAlgorithm = opts?.hashAlgorithm === undefined ? 'sha256' : opts.hashAlgorithm;

    const attrs: InvoiceAttribute[] = [
      { description: 'BibDrop finish photo' },
      { expiry_time: bigintToHexQuantity(BigInt(expirySeconds)) },
      { final_htlc_minimum_expiry_delta: '0x927c00' },
      { payee_public_key: payeePubkey },
    ];
    if (hashAlgorithm !== null) {
      attrs.push({ hash_algorithm: hashAlgorithm });
    }

    const invoice: CkbInvoice = {
      currency,
      amount: bigintToHexQuantity(amountShannons),
      signature: opts?.signed === false ? null : VALID_SIG,
      data: {
        timestamp: bigintToHexQuantity(BigInt(timestampMs)),
        payment_hash: paymentHash,
        attrs,
      },
    };
    const prefix = opts?.rawPrefix ?? currency.toLowerCase();
    const raw = `${prefix}1${paymentHash.slice(2, 26)}${randomBytes(8).toString('hex')}`;
    const rec: HarnessInvoiceRecord = {
      raw,
      invoice,
      preimageHex,
      paymentHash,
      status: 'Open',
    };
    this.invoicesByRaw.set(raw, rec);
    this.invoicesByHash.set(paymentHash, rec);
    return rec;
  }

  private respondJson(res: http.ServerResponse, id: unknown, result: unknown): void {
    const body = JSON.stringify({ jsonrpc: '2.0', id, result });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  private respondError(res: http.ServerResponse, id: unknown, code: number, message: string): void {
    const body = JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  private async handleRpc(
    urlPath: string,
    rawBody: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const role: 'sponsor' | 'seller' = urlPath.startsWith('/seller') ? 'seller' : 'sponsor';
    const parsed = JSON.parse(rawBody) as {
      id: number;
      method: string;
      params?: unknown[];
    };
    const { id, method, params = [] } = parsed;
    const first = (params[0] ?? {}) as Record<string, unknown>;

    if (method === 'node_info') {
      const pubkey = role === 'seller' ? SELLER_PUBKEY : SPONSOR_PUBKEY;
      this.respondJson(res, id, {
        version: '0.10.1',
        commit_hash: 'd9b6bbd',
        pubkey,
        features: ['channel_v2_optional'],
        node_name: `bibdrop-${role}-test`,
        addresses: [role === 'seller' ? '/ip4/127.0.0.1/tcp/8226' : '/ip4/127.0.0.1/tcp/8228'],
        chain_hash: '0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606',
        open_channel_auto_accept_min_ckb_funding_amount: '0x2540be400',
        auto_accept_channel_ckb_funding_amount: '0x2540be400',
        default_funding_lock_script: {
          code_hash: '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8',
          hash_type: 'type',
          args: `0x${'11'.repeat(20)}`,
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

    if (method === 'list_peers') {
      this.respondJson(res, id, {
        peers: [
          {
            pubkey: role === 'seller' ? SPONSOR_PUBKEY : SELLER_PUBKEY,
            address: role === 'seller' ? '/ip4/127.0.0.1/tcp/8228' : '/ip4/127.0.0.1/tcp/8226',
          },
        ],
      });
      return;
    }

    if (method === 'list_channels') {
      this.respondJson(res, id, {
        channels: [
          {
            channel_id: `0x${'33'.repeat(32)}`,
            is_public: false,
            is_acceptor: role === 'seller',
            is_one_way: false,
            channel_outpoint: `0x${'44'.repeat(36)}`,
            pubkey: role === 'seller' ? SPONSOR_PUBKEY : SELLER_PUBKEY,
            funding_udt_type_script: null,
            state: { state_name: 'ChannelReady' },
            local_balance: bigintToHexQuantity(role === 'seller' ? 100_000_000n : 40_000_000_000n),
            offered_tlc_balance: '0x0',
            remote_balance: bigintToHexQuantity(role === 'seller' ? 40_000_000_000n : 100_000_000n),
            received_tlc_balance: '0x0',
            pending_tlcs: [],
            latest_commitment_transaction_hash: null,
            created_at: bigintToHexQuantity(BigInt(Date.now())),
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

    if (method === 'new_invoice') {
      const currency = String(first['currency'] ?? FiberCurrency.Fibt) as FiberCurrency;
      const amountHex = String(first['amount'] ?? bigintToHexQuantity(ONE_CKB)) as `0x${string}`;
      const preimageInput = String(first['payment_preimage'] ?? `0x${randomBytes32Hex()}`);
      const preimageHex = (
        preimageInput.startsWith('0x') ? preimageInput.toLowerCase() : `0x${preimageInput.toLowerCase()}`
      ) as `0x${string}`;
      const paymentHash: `0x${string}` = `0x${sha256Hex(Buffer.from(preimageHex.slice(2), 'hex'))}`;
      if (this.invoicesByHash.has(paymentHash)) {
        this.respondError(res, id, -32000, 'invoice already exists');
        return;
      }

      const timestampMs = Date.now();
      const expiryHex = (typeof first['expiry'] === 'string' ? first['expiry'] : '0xe10') as `0x${string}`;
      const hashAlg = (first['hash_algorithm'] === 'ckb_hash' ? 'ckb_hash' : 'sha256') as
        | 'sha256'
        | 'ckb_hash';
      const attrs: InvoiceAttribute[] = [
        { expiry_time: expiryHex },
        { final_htlc_minimum_expiry_delta: '0x927c00' },
        { hash_algorithm: hashAlg },
        { payee_public_key: SELLER_PUBKEY },
      ];
      if (typeof first['description'] === 'string') {
        attrs.push({ description: first['description'] });
      }
      const invoice: CkbInvoice = {
        currency,
        amount: amountHex,
        signature: VALID_SIG,
        data: {
          timestamp: bigintToHexQuantity(BigInt(timestampMs)),
          payment_hash: paymentHash,
          attrs,
        },
      };
      const raw = `${currency.toLowerCase()}1${paymentHash.slice(2, 26)}${randomBytes(8).toString('hex')}`;
      const rec: HarnessInvoiceRecord = {
        raw,
        invoice,
        preimageHex,
        paymentHash,
        status: 'Open',
      };
      this.invoicesByRaw.set(raw, rec);
      this.invoicesByHash.set(paymentHash, rec);
      const result: InvoiceResult = { invoice_address: raw, invoice };
      this.respondJson(res, id, result);
      return;
    }

    if (method === 'parse_invoice') {
      const invRaw = String(first['invoice'] ?? '');
      const found = this.invoicesByRaw.get(invRaw);
      if (found === undefined) {
        this.respondError(res, id, -32000, 'InvalidParameter: failed to parse invoice');
        return;
      }
      this.respondJson(res, id, { invoice: found.invoice });
      return;
    }

    if (method === 'get_invoice') {
      const hash = String(first['payment_hash'] ?? '').toLowerCase();
      const found = this.invoicesByHash.get(hash);
      if (found === undefined) {
        this.respondError(res, id, -32000, 'invoice not found');
        return;
      }
      const result: GetInvoiceResult = {
        invoice_address: found.raw,
        invoice: found.invoice,
        status: found.status,
      };
      this.respondJson(res, id, result);
      return;
    }

    if (method === 'send_payment') {
      const invRaw = String(first['invoice'] ?? '');
      const rec = this.invoicesByRaw.get(invRaw);
      if (rec === undefined) {
        this.respondError(res, id, -32000, 'InvalidParameter: unknown invoice');
        return;
      }
      const hash = rec.paymentHash.toLowerCase();
      this.sendPaymentCount += 1;
      this.sendPaymentCountByHash.set(hash, (this.sendPaymentCountByHash.get(hash) ?? 0) + 1);
      this.inFlightSendPayments += 1;
      if (this.inFlightSendPayments > this.maxConcurrentSendPayments) {
        this.maxConcurrentSendPayments = this.inFlightSendPayments;
      }

      const behavior = this.behaviors.get(hash) ?? this.defaultBehavior;
      try {
        if (behavior.delayMs !== undefined && behavior.delayMs > 0) {
          await new Promise<void>((r) => setTimeout(r, behavior.delayMs));
        }

        const existing = this.paymentsByHash.get(hash);
        if (existing !== undefined && existing.status !== 'Failed') {
          this.respondError(
            res,
            id,
            -32000,
            `InvalidParameter: Payment session already exists: ${rec.paymentHash} with payment session status: ${existing.status}`,
          );
          return;
        }

        const nowHex = bigintToHexQuantity(BigInt(Date.now()));
        const feeHex = bigintToHexQuantity(behavior.feeShannons ?? 0n);

        if (behavior.mode === 'drop_after_record') {
          rec.status = 'Paid';
          this.paymentsByHash.set(hash, {
            payment_hash: rec.paymentHash,
            payment_preimage: rec.preimageHex,
            status: 'Success',
            created_at: nowHex,
            last_updated_at: nowHex,
            failed_error: null,
            fee: feeHex,
            custom_records: null,
          });
          req.socket.destroy();
          return;
        }

        if (behavior.mode === 'fail') {
          const failed: GetPaymentResult = {
            payment_hash: rec.paymentHash,
            payment_preimage: null,
            status: 'Failed',
            created_at: nowHex,
            last_updated_at: nowHex,
            failed_error: behavior.failedError ?? 'No route found',
            fee: '0x0',
            custom_records: null,
          };
          this.paymentsByHash.set(hash, failed);
          this.respondJson(res, id, failed);
          return;
        }

        rec.status = 'Paid';
        const settled: GetPaymentResult = {
          payment_hash: rec.paymentHash,
          payment_preimage: rec.preimageHex,
          status: 'Success',
          created_at: nowHex,
          last_updated_at: nowHex,
          failed_error: null,
          fee: feeHex,
          custom_records: null,
        };
        this.paymentsByHash.set(hash, settled);

        if (behavior.mode === 'immediate_success') {
          this.respondJson(res, id, settled);
          return;
        }

        // async_success: return Created on admission; get_payment returns Success.
        this.respondJson(res, id, {
          ...settled,
          status: 'Created',
          payment_preimage: null,
          fee: '0x0',
        } satisfies GetPaymentResult);
      } finally {
        this.inFlightSendPayments -= 1;
      }
      return;
    }

    if (method === 'get_payment') {
      const hash = String(first['payment_hash'] ?? '').toLowerCase();
      this.getPaymentCountByHash.set(hash, (this.getPaymentCountByHash.get(hash) ?? 0) + 1);
      const found = this.paymentsByHash.get(hash);
      if (found === undefined) {
        this.respondError(res, id, -32000, `Payment session not found: ${hash}`);
        return;
      }
      this.respondJson(res, id, found);
      return;
    }

    this.respondError(res, id, -32601, `Method not found: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Real EXIF-Tagged Sharp Photo Fixture & Helpers
// ---------------------------------------------------------------------------

async function createExifJpegFixture(label: string, color: { r: number; g: number; b: number }): Promise<Buffer> {
  const buf = await sharp({
    create: {
      width: 320,
      height: 240,
      channels: 3,
      background: color,
    },
  })
    .jpeg({ quality: 88 })
    .withExif({
      IFD0: {
        Artist: `Photographer ${label}`,
        Copyright: 'Rights Cleared Test Fixture',
        Make: 'BibDropCam',
        Model: 'Test-1',
      },
      IFD2: {
        UserComment: `EXIF_SECRET_LOCATION_${label}`,
      },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '37/1 46/1 30/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '122/1 25/1 10/1',
      },
    })
    .toBuffer();

  const meta = await sharp(buf).metadata();
  expect(meta.exif).toBeDefined();
  expect(meta.exif!.byteLength).toBeGreaterThan(0);
  return buf;
}

function buildMultipartBody(parts: {
  metadata: Record<string, unknown>;
  ciphertext: Buffer;
  preview: Buffer;
}): { contentType: string; payload: Buffer } {
  const boundary = `----BibDropScaleBoundary${randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  const push = (s: string) => chunks.push(Buffer.from(s, 'utf8'));
  push(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${JSON.stringify(parts.metadata)}\r\n`);
  push(
    `--${boundary}\r\nContent-Disposition: form-data; name="ciphertext"; filename="offer.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  chunks.push(parts.ciphertext);
  push('\r\n');
  push(
    `--${boundary}\r\nContent-Disposition: form-data; name="preview"; filename="preview.webp"\r\nContent-Type: image/webp\r\n\r\n`,
  );
  chunks.push(parts.preview);
  push(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks),
  };
}

function extractCookie(cookies: Array<{ name: string; value: string }>, name: string): string {
  const found = cookies.find((c) => c.name === name);
  if (found === undefined) {
    throw new Error(`Missing expected cookie: ${name}`);
  }
  return `${found.name}=${found.value}`;
}

function makeSponsorConfig(params: {
  dbPath: string;
  storageDir: string;
  fiberRpcUrl: string;
  adminPasswordHash: string;
  maxConcurrentPayments?: number;
}): ApiConfig {
  return loadConfig({
    env: {
      PORT: '4000',
      HOST: '127.0.0.1',
      DATABASE_PATH: params.dbPath,
      STORAGE_DIR: params.storageDir,
      PUBLIC_APP_URL: ORIGIN,
      CORS_ORIGINS: ORIGIN,
      SPONSOR_ADMIN_PASSWORD_HASH: params.adminPasswordHash,
      SPONSOR_SESSION_SECRET: SPONSOR_SESSION_SECRET,
      SPONSOR_SEAL_KEY: SPONSOR_SEAL_KEY,
      SPONSOR_FIBER_RPC_URL: params.fiberRpcUrl,
      FIBER_RPC_TIMEOUT_MS: '5000',
      FIBER_NETWORK: 'testnet',
      FIBER_CURRENCY: 'Fibt',
      FIBER_MAX_FEE_SHANNONS: MAX_FEE.toString(10),
      FIBER_MAX_FEE_RATE: '5',
      MAX_CONCURRENT_PAYMENTS: String(params.maxConcurrentPayments ?? 6),
      MIN_INVOICE_REMAINING_SECONDS: '60',
      RECONCILE_INTERVAL_MS: '5000',
      DISPATCH_LEASE_MS: '30000',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    },
    loadEnv: false,
  });
}

// ---------------------------------------------------------------------------
// Suite Setup
// ---------------------------------------------------------------------------

const fiberHarness = new TwoNodeFiberTestHarness();
const adminPasswordHash = hashPassword(ADMIN_PASSWORD);

const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  await fiberHarness.start();
});

afterAll(async () => {
  await fiberHarness.stop();
});

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => undefined);
  }
  fiberHarness.reset();
});

async function startSponsorStack(opts: {
  dir: string;
  maxConcurrentPayments?: number;
  clock?: () => number;
  listenHttp?: boolean;
  captureStageBodies?: boolean;
}) {
  const dbPath = path.join(opts.dir, 'sponsor.db');
  const storageDir = path.join(opts.dir, 'sponsor-storage');
  const config = makeSponsorConfig({
    dbPath,
    storageDir,
    fiberRpcUrl: fiberHarness.sponsorUrl,
    adminPasswordHash,
    maxConcurrentPayments: opts.maxConcurrentPayments ?? 6,
  });
  const db: DatabaseHandle = openDatabase(dbPath);
  const repo = new BibDropRepository(db);
  const blobStore = new BlobStore(storageDir);
  const fiberClient = new FiberRpcClient({ url: fiberHarness.sponsorUrl, timeoutMs: 4000 });
  const logs: string[] = [];
  const logger = createLogger({
    service: 'bibdrop-scale-test',
    level: 'info',
    sink: (line) => {
      logs.push(line);
    },
  });

  const server: BibDropApp = await createApp({
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    logger,
    clock: opts.clock,
    startBackground: false,
    rateLimitOverrides: {
      adminLogin: { maxRequests: 100, windowMs: 60_000 },
      passSessionOverall: { maxRequests: 5000, windowMs: 60_000 },
      passSessionFailed: { maxRequests: 200, windowMs: 60_000 },
      claimPerPass: { maxRequests: 200, windowMs: 60_000 },
    },
    dispatcherOptions: {
      pollBackoffMs: [10, 20, 40],
      pollMaxDurationMs: 4000,
    },
    sseHeartbeatMs: 60_000,
  });

  const capturedStageRequests: Buffer[] = [];
  let baseUrl = '';
  let proxyServer: http.Server | null = null;
  if (opts.listenHttp) {
    const sponsorDirectUrl = await server.app.listen({ host: '127.0.0.1', port: 0 });
    if (opts.captureStageBodies) {
      const target = new URL(sponsorDirectUrl);
      proxyServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          if (req.url === '/api/seller/offers/stage') {
            capturedStageRequests.push(body);
          }
          const forward = http.request(
            {
              hostname: target.hostname,
              port: Number(target.port),
              path: req.url,
              method: req.method,
              headers: req.headers,
            },
            (upstream) => {
              res.writeHead(upstream.statusCode ?? 500, upstream.headers);
              upstream.pipe(res);
            },
          );
          forward.on('error', (err) => {
            if (!res.headersSent) {
              res.writeHead(502);
            }
            res.end(err.message);
          });
          forward.end(body);
        });
      });
      await new Promise<void>((resolve) => {
        proxyServer!.listen(0, '127.0.0.1', resolve);
      });
      const pAddr = proxyServer.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${pAddr.port}`;
    } else {
      baseUrl = sponsorDirectUrl;
    }
  }

  let closed = false;
  const closeAll = async () => {
    if (closed) return;
    closed = true;
    if (proxyServer !== null) {
      await new Promise<void>((resolve) => proxyServer!.close(() => resolve()));
    }
    await server.close();
    db.close();
  };
  cleanups.push(closeAll);

  return {
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    server,
    baseUrl,
    logs,
    capturedStageRequests,
    closeAll,
  };
}

async function loginAdmin(app: BibDropApp['app']): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/auth/login',
    headers: { origin: ORIGIN },
    payload: { password: ADMIN_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return extractCookie(res.cookies, 'bibdrop_admin_session');
}

async function redeemPass(app: BibDropApp['app'], token: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/passes/session',
    headers: { origin: ORIGIN },
    payload: { token },
  });
  expect(res.statusCode).toBe(200);
  return extractCookie(res.cookies, 'bibdrop_pass_session');
}

// ---------------------------------------------------------------------------
// Production Scale, Invariant, Concurrency & Recovery Proofs
// ---------------------------------------------------------------------------

describe('BibDrop Phase 4 Production Scale, Invariants & Recovery Suite', () => {
  it('1. End-to-End 3-Pass / 2-Payout / Gallery-Stopped / Repeat-Download / 3rd-Pass-Blocked Proof', async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'bibdrop-p4-e2e-'));
    cleanups.push(async () => rmSync(tempDir, { recursive: true, force: true }));

    const sponsor = await startSponsorStack({
      dir: tempDir,
      listenHttp: true,
      captureStageBodies: true,
    });
    const adminCookie = await loginAdmin(sponsor.server.app);

    // Create event: cap = 2.002 tCKB, price = 1 tCKB, maxFee = 0.001 tCKB
    const createEvt = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/admin/events',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        id: 'evt_race',
        slug: 'harbor-5k-2026',
        name: 'Harbor 5K 2026',
        sponsorName: 'Harbor Athletics',
        capShannons: '200200000',
        priceShannons: ONE_CKB.toString(10),
        maxFeeShannons: MAX_FEE.toString(10),
        maxFeeRate: 5,
      },
    });
    expect(createEvt.statusCode).toBe(201);

    const createPh = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_race/photographers',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        id: 'ph_seller',
        displayName: 'Harbor Finish Cam',
        fiberPubkey: SELLER_PUBKEY,
      },
    });
    expect(createPh.statusCode).toBe(201);
    const sellerApiKey = createPh.json().apiKey as string;

    // Mint 3 passes (bibs 1001, 1002, 1003)
    const batchRes = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_race/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        passes: [
          { bibNumber: '1001', runnerLabel: 'Runner 1' },
          { bibNumber: '1002', runnerLabel: 'Runner 2' },
          { bibNumber: '1003', runnerLabel: 'Runner 3' },
        ],
      },
    });
    expect(batchRes.statusCode).toBe(201);
    const mintedPasses = batchRes.json().passes as Array<{
      id: string;
      bibNumber: string;
      token: string;
    }>;
    expect(mintedPasses).toHaveLength(3);

    // Setup real SellerStore + FiberRpcClient + SponsorStageClient + stoppable GalleryServer
    const sellerDir = path.join(tempDir, 'seller-data');
    const sellerConfig = loadSellerConfig({
      env: {
        NODE_ENV: 'test',
        SELLER_HOST: '127.0.0.1',
        SELLER_GALLERY_PORT: '4020',
        SELLER_DATA_DIR: sellerDir,
        SELLER_FIBER_RPC_URL: fiberHarness.sellerUrl,
        SPONSOR_API_URL: sponsor.baseUrl,
        SELLER_STAGING_API_KEY: sellerApiKey,
        SELLER_SEAL_KEY: SELLER_SEAL_KEY,
        SELLER_ADMIN_TOKEN: SELLER_ADMIN_TOKEN,
        SELLER_CORS_ORIGINS: ORIGIN,
        FIBER_CURRENCY: 'Fibt',
      },
      loadEnv: false,
    });
    const sellerStore = new SellerStore({ dataDir: sellerConfig.dataDir, dbPath: sellerConfig.dbPath });
    cleanups.push(async () => sellerStore.close());
    const sellerFiberClient = new FiberRpcClient({ url: fiberHarness.sellerUrl, timeoutMs: 4000 });
    const stageClient = new SponsorStageClient({
      baseUrl: sponsor.baseUrl,
      apiKey: sellerApiKey,
      timeoutMs: 10_000,
    });

    // Spy on Sponsor /api/seller/offers/stage wire payload via Sponsor DB + verify zero preimage/plaintext sent
    const gallery1 = await createGalleryServer({
      config: sellerConfig,
      store: sellerStore,
      fiberClient: sellerFiberClient,
      stageClient,
      logger: createLogger({ service: 'seller-test', level: 'error', sink: () => undefined }),
    });
    const gallery1Url = await gallery1.listen({ host: '127.0.0.1', port: 0 });
    let gallery1Closed = false;
    cleanups.push(async () => {
      if (!gallery1Closed) {
        gallery1Closed = true;
        await gallery1.close();
      }
    });

    // Verify gallery is up before stopping it
    const gHealth = await fetch(`${gallery1Url}/api/gallery/health`);
    expect(gHealth.status).toBe(200);

    // Pack & stage 6 real EXIF-tagged sharp photos (3 bibs x 2 angles)
    const stagedOffers: Array<{ bib: string; angle: string; offerId: string; paymentHash: string }> = [];
    const colors = [
      { r: 220, g: 40, b: 40 },
      { r: 40, g: 180, b: 60 },
      { r: 40, g: 80, b: 220 },
    ];
    for (let bIdx = 0; bIdx < 3; bIdx += 1) {
      const bib = String(1001 + bIdx);
      for (const angle of ['a', 'b'] as const) {
        const photoCode = `${bib}-${angle}`;
        const offerId = `off_${bib}_${angle}`;
        const fixtureBuf = await createExifJpegFixture(photoCode, colors[bIdx]!);

        const packed = await packAndStagePhoto({
          inputBuffer: fixtureBuf,
          eventId: 'evt_race',
          photographerId: 'ph_seller',
          bibNumber: bib,
          photoCode,
          title: `Finish ${photoCode}`,
          offerId,
          priceShannons: ONE_CKB,
          expirySeconds: 3600,
          currency: FiberCurrency.Fibt,
          sellerSealKey: SELLER_SEAL_KEY,
          fiberClient: sellerFiberClient,
          stageClient,
          store: sellerStore,
          stage: true,
        });
        expect(packed.created).toBe(true);
        expect(packed.offer.stagedRemote).toBe(true);
        stagedOffers.push({ bib, angle, offerId, paymentHash: packed.offer.paymentHash });

        // Verify wire-level HTTP staging body contained ZERO payment_preimage (hex/base64/raw)
        // and ZERO plaintext EXIF/JPEG master payload!
        const rawWire = sponsor.capturedStageRequests[sponsor.capturedStageRequests.length - 1]!;
        expect(rawWire).toBeDefined();
        const preimageHex = fiberHarness.getPreimageForHash(packed.offer.paymentHash)!;
        expect(preimageHex).toBeDefined();
        const preimageNo0x = preimageHex.slice(2);
        const preimageBytes = Buffer.from(preimageNo0x, 'hex');
        const wireTextLower = rawWire.toString('latin1').toLowerCase();
        expect(wireTextLower).not.toContain(preimageNo0x);
        expect(rawWire.toString('latin1')).not.toContain(preimageBytes.toString('base64'));
        expect(rawWire.toString('latin1')).not.toContain(preimageBytes.toString('base64url'));
        expect(rawWire.includes(preimageBytes)).toBe(false);
        expect(rawWire.includes(Buffer.from('EXIF_SECRET_LOCATION'))).toBe(false);
        expect(rawWire.includes(fixtureBuf)).toBe(false);

        // Verify Sponsor's encrypted ciphertext blob on disk does NOT contain raw EXIF marker
        // and Sponsor claim/offer rows never received payment_preimage before settlement.
        const sponsorOffer = sponsor.repo.getOfferById(offerId)!;
        expect(sponsorOffer).not.toBeNull();
        const encBlob = await sponsor.blobStore.readBufferWithSha256(sponsorOffer.encryptedRelPath);
        expect(encBlob.buffer.includes(Buffer.from('EXIF_SECRET_LOCATION'))).toBe(false);
        expect(sponsor.repo.getClaimByPaymentHash(sponsorOffer.paymentHash)).toBeNull();
      }
    }

    // STOP Seller Gallery completely and prove connection is refused!
    gallery1Closed = true;
    await gallery1.close();
    await expect(fetch(`${gallery1Url}/api/gallery/health`)).rejects.toThrow();

    // Redeem all 3 passes
    const cookie1 = await redeemPass(sponsor.server.app, mintedPasses[0]!.token);
    const cookie2 = await redeemPass(sponsor.server.app, mintedPasses[1]!.token);
    const cookie3 = await redeemPass(sponsor.server.app, mintedPasses[2]!.token);

    // Runner #1 claims angle A (while Seller Gallery is STOPPED!)
    const claim1 = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookie1, origin: ORIGIN },
      payload: { offerId: 'off_1001_a' },
    });
    expect(claim1.statusCode).toBe(202);
    await sponsor.server.dispatcher.drain();
    expect(fiberHarness.sendPaymentCount).toBe(1);

    // Runner #1 downloads twice: identical SHA-256, zero EXIF, downloadCount === 2, sendPayment stays 1
    const dl1a = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: cookie1 },
    });
    expect(dl1a.statusCode).toBe(200);
    const meta1a = await sharp(dl1a.rawPayload).metadata();
    expect(meta1a.exif).toBeUndefined();
    expect(dl1a.rawPayload.includes(Buffer.from('EXIF_SECRET_LOCATION'))).toBe(false);

    const dl1b = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: cookie1 },
    });
    expect(dl1b.statusCode).toBe(200);
    expect(sha256Hex(dl1b.rawPayload)).toBe(sha256Hex(dl1a.rawPayload));

    const status1 = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/claim/status',
      headers: { cookie: cookie1 },
    });
    expect(status1.json().claim.downloadCount).toBe(2);
    expect(fiberHarness.sendPaymentCount).toBe(1);

    // Runner #1 trying angle B -> 409 PASS_ALREADY_CLAIMED_OTHER
    const try1b = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookie1, origin: ORIGIN },
      payload: { offerId: 'off_1001_b' },
    });
    expect(try1b.statusCode).toBe(409);
    expect(try1b.json().code).toBe('PASS_ALREADY_CLAIMED_OTHER');
    expect(fiberHarness.sendPaymentCount).toBe(1);

    // Runner #2 & Runner #3 race simultaneously for the LAST spot!
    const [race2, race3] = await Promise.all([
      sponsor.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: cookie2, origin: ORIGIN },
        payload: { offerId: 'off_1002_a' },
      }),
      sponsor.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: cookie3, origin: ORIGIN },
        payload: { offerId: 'off_1003_a' },
      }),
    ]);

    const statusCodes = [race2.statusCode, race3.statusCode].sort((a, b) => a - b);
    expect(statusCodes).toEqual([202, 409]);
    const blockedRes = race2.statusCode === 409 ? race2 : race3;
    expect(blockedRes.json().code).toBe('CAP_REACHED');

    await sponsor.server.dispatcher.drain();

    // Verify winner's decrypted photo also has zero EXIF
    const winnerCookie = race2.statusCode === 202 ? cookie2 : cookie3;
    const dlWinner = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: winnerCookie },
    });
    expect(dlWinner.statusCode).toBe(200);
    expect((await sharp(dlWinner.rawPayload).metadata()).exif).toBeUndefined();

    // Strict ledger & payout invariants
    expect(fiberHarness.sendPaymentCount).toBe(2);
    const summary = sponsor.repo.getEventSummary('evt_race');
    expect(summary.claims.succeeded).toBe(2);
    expect(summary.event.reservedShannons).toBe(0n);
    expect(summary.event.spentShannons).toBeLessThanOrEqual(summary.event.capShannons);
    expect(summary.event.spentShannons).toBe(200_000_000n);
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Restart Seller Gallery -> /api/gallery/summary?refresh=1 reports paidCount=2 & totalEarnedShannons="200000000"
    const gallery2 = await createGalleryServer({
      config: sellerConfig,
      store: sellerStore,
      fiberClient: sellerFiberClient,
      stageClient,
      logger: createLogger({ service: 'seller-test-2', level: 'error', sink: () => undefined }),
    });
    const gallery2Url = await gallery2.listen({ host: '127.0.0.1', port: 0 });
    cleanups.push(async () => gallery2.close());

    const gSummaryRes = await fetch(`${gallery2Url}/api/gallery/summary?refresh=1`, {
      headers: { authorization: `Bearer ${SELLER_ADMIN_TOKEN}` },
    });
    expect(gSummaryRes.status).toBe(200);
    const gSummary = (await gSummaryRes.json()) as {
      paidCount: number;
      openCount: number;
      totalEarnedShannons: string;
    };
    expect(gSummary.paidCount).toBe(2);
    expect(gSummary.openCount).toBe(4);
    expect(gSummary.totalEarnedShannons).toBe('200000000');

    // No secret leaks in Sponsor logs
    const joinedLogs = sponsor.logs.join('\n');
    expect(joinedLogs).not.toContain(ADMIN_PASSWORD);
    expect(joinedLogs).not.toContain(sellerApiKey);
    expect(joinedLogs).not.toContain(SPONSOR_SEAL_KEY);
    expect(joinedLogs).not.toContain(SPONSOR_SESSION_SECRET);
  });

  it('2. 2,000-Runner Production Scale, 120-Way Concurrency Burst (100 distinct + 20 dupes) & Pagination/CSV Proof', async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'bibdrop-p4-scale-'));
    cleanups.push(async () => rmSync(tempDir, { recursive: true, force: true }));

    const MAX_CONCURRENT = 8;
    const CAP_CLAIMS = 50;
    const ACTUAL_FEE = 10_000n;
    const PASS_COUNT = 2000;
    const OFFER_COUNT = 100;

    const sponsor = await startSponsorStack({
      dir: tempDir,
      maxConcurrentPayments: MAX_CONCURRENT,
    });
    const adminCookie = await loginAdmin(sponsor.server.app);

    // Cap = 50.05 tCKB = 50 * (1 tCKB + 0.001 tCKB) = 5_005_000_000 shannons
    const capShannons = BigInt(CAP_CLAIMS) * (ONE_CKB + MAX_FEE);
    expect(capShannons).toBe(5_005_000_000n);

    expect(
      (
        await sponsor.server.app.inject({
          method: 'POST',
          url: '/api/admin/events',
          headers: { cookie: adminCookie, origin: ORIGIN },
          payload: {
            id: 'evt_scale',
            slug: 'marathon-2000',
            name: 'City Marathon 2000',
            sponsorName: 'Scale Sponsor',
            capShannons: capShannons.toString(10),
            priceShannons: ONE_CKB.toString(10),
            maxFeeShannons: MAX_FEE.toString(10),
            maxFeeRate: 5,
          },
        })
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await sponsor.server.app.inject({
          method: 'POST',
          url: '/api/admin/events/evt_scale/photographers',
          headers: { cookie: adminCookie, origin: ORIGIN },
          payload: {
            id: 'ph_scale',
            displayName: 'Marathon Pro Team',
            fiberPubkey: SELLER_PUBKEY,
          },
        })
      ).statusCode,
    ).toBe(201);

    // Stage 100 distinct offers linked to bibs 1001..1100
    fiberHarness.defaultBehavior = {
      mode: 'immediate_success',
      feeShannons: ACTUAL_FEE,
      delayMs: 8,
    };

    const nowMs = Date.now();
    const expectedPlaintextByOffer = new Map<string, Buffer>();
    const offerIds: string[] = [];

    for (let i = 0; i < OFFER_COUNT; i += 1) {
      const bib = String(1001 + i);
      const offerId = `off_scale_${bib}`;
      offerIds.push(offerId);

      const inv = fiberHarness.registerCustomInvoice({
        timestampMs: nowMs,
        expirySeconds: 7200,
        amountShannons: ONE_CKB,
        payeePubkey: SELLER_PUBKEY,
      });
      const plaintext = Buffer.from(`MARATHON-PHOTO-PLAINTEXT-${bib}-${randomBytes(16).toString('hex')}`);
      expectedPlaintextByOffer.set(offerId, plaintext);
      const preview = Buffer.from(`PREVIEW-${bib}`);
      const derivationSecretHex = randomBytes32Hex();
      const encrypted = encryptOfferAsset({
        plaintext,
        paymentPreimageHex: inv.preimageHex,
        derivationSecretHex,
        aad: {
          eventId: 'evt_scale',
          offerId,
          photographerId: 'ph_scale',
          priceShannons: ONE_CKB,
        },
      });

      const encRelPath = sponsor.blobStore.buildUniqueRelPath({
        eventId: 'evt_scale',
        kind: 'enc',
        offerId,
        ext: 'bin',
      });
      const preRelPath = sponsor.blobStore.buildUniqueRelPath({
        eventId: 'evt_scale',
        kind: 'pre',
        offerId,
        ext: 'webp',
      });
      await sponsor.blobStore.writeAtomic(encRelPath, encrypted.ciphertextWithTag);
      await sponsor.blobStore.writeAtomic(preRelPath, preview);

      sponsor.repo.stageOffer({
        offerId,
        eventId: 'evt_scale',
        photographerId: 'ph_scale',
        photoCode: `${bib}-a`,
        title: `Finish ${bib}`,
        mimeType: 'image/jpeg',
        width: 1200,
        height: 800,
        plaintextBytes: encrypted.plaintextBytes,
        ciphertextBytes: encrypted.ciphertextBytes,
        ciphertextSha256: encrypted.ciphertextSha256Hex,
        ivHex: encrypted.ivHex,
        authTagHex: encrypted.authTagHex,
        sealedDerivationSecret: sealSecret(derivationSecretHex, SPONSOR_SEAL_KEY, `offer:${offerId}`),
        encryptedRelPath: encRelPath,
        previewRelPath: preRelPath,
        previewMimeType: 'image/webp',
        priceShannons: ONE_CKB,
        paymentHash: inv.paymentHash,
        invoiceRaw: inv.raw,
        invoiceExpiresAtMs: nowMs + 7_200_000,
        bibNumber: bib,
        nowMs,
      });
    }

    // Batch-create 2,000 passes via HTTP range mode (bibs 1001..3000) with autoLinkOffers=true
    const batchStart = performance.now();
    const batchRes = await sponsor.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_scale/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        startBib: 1001,
        count: PASS_COUNT,
        autoLinkOffers: true,
      },
    });
    const batchMs = performance.now() - batchStart;
    expect(batchRes.statusCode).toBe(201);
    const batchBody = batchRes.json() as {
      passes: Array<{ id: string; bibNumber: string; token: string }>;
      linkedOfferCount: number;
    };
    expect(batchBody.passes).toHaveLength(PASS_COUNT);
    expect(batchBody.linkedOfferCount).toBe(OFFER_COUNT);
    expect(new Set(batchBody.passes.map((p) => p.token)).size).toBe(PASS_COUNT);
    expect(batchMs).toBeLessThan(10_000);

    // Redeem sessions for bibs 1001..1100 (the 100 runners with linked offers)
    const runnerCookies: string[] = [];
    for (let i = 0; i < OFFER_COUNT; i += 1) {
      runnerCookies.push(await redeemPass(sponsor.server.app, batchBody.passes[i]!.token));
    }

    // Fire 100 distinct runner claims + 20 simultaneous duplicates on bib 1001 = 120 concurrent POST /api/claim!
    const burstStart = performance.now();
    const distinctPromises = Array.from({ length: OFFER_COUNT }, (_, idx) =>
      sponsor.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: runnerCookies[idx]!, origin: ORIGIN },
        payload: { offerId: offerIds[idx]! },
      }),
    );
    const dupPromises = Array.from({ length: 20 }, () =>
      sponsor.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: runnerCookies[0]!, origin: ORIGIN },
        payload: { offerId: offerIds[0]! },
      }),
    );

    const allResults = await Promise.all([...distinctPromises, ...dupPromises]);
    await sponsor.server.dispatcher.drain();
    const burstMs = performance.now() - burstStart;

    const distinctResults = allResults.slice(0, OFFER_COUNT);
    const dupResults = allResults.slice(OFFER_COUNT);

    const distinctAccepted = distinctResults.filter((r) => r.statusCode === 200 || r.statusCode === 202);
    const distinctCapRejected = distinctResults.filter((r) => r.statusCode === 409);

    expect(distinctAccepted).toHaveLength(CAP_CLAIMS);
    expect(distinctCapRejected).toHaveLength(OFFER_COUNT - CAP_CLAIMS);
    for (const r of distinctCapRejected) {
      expect(r.json().code).toBe('CAP_REACHED');
    }

    // Bib 1001 duplicate requests: either all succeeded/accepted (if 1001 won a slot) or cap-rejected,
    // and bib 1001 was paid AT MOST ONCE!
    const bib1001Offer = sponsor.repo.getOfferById(offerIds[0]!)!;
    const bib1001SendCount = fiberHarness.sendPaymentCountByHash.get(bib1001Offer.paymentHash) ?? 0;
    expect(bib1001SendCount).toBeLessThanOrEqual(1);
    for (const r of dupResults) {
      expect([200, 202, 409]).toContain(r.statusCode);
    }

    // Strict concurrency & settlement invariants
    expect(fiberHarness.sendPaymentCount).toBe(CAP_CLAIMS);
    expect(fiberHarness.maxConcurrentSendPayments).toBeLessThanOrEqual(MAX_CONCURRENT);
    expect(sponsor.server.dispatcher.getStats().maxConcurrentObserved).toBeLessThanOrEqual(
      MAX_CONCURRENT,
    );

    const summary = sponsor.repo.getEventSummary('evt_scale');
    expect(summary.passes.total).toBe(PASS_COUNT);
    expect(summary.claims.succeeded).toBe(CAP_CLAIMS);
    expect(summary.claims.unlocked).toBe(CAP_CLAIMS);
    expect(summary.event.reservedShannons).toBe(0n);
    expect(summary.event.spentShannons).toBe(BigInt(CAP_CLAIMS) * (ONE_CKB + ACTUAL_FEE));
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Repeat-download ALL 50 unlocked claims -> every single one decrypts verbatim, send_payment stays 50!
    let downloadedCount = 0;
    for (let i = 0; i < OFFER_COUNT; i += 1) {
      if (distinctResults[i]!.statusCode !== 200 && distinctResults[i]!.statusCode !== 202) {
        continue;
      }
      const expected = expectedPlaintextByOffer.get(offerIds[i]!)!;
      const dl1 = await sponsor.server.app.inject({
        method: 'GET',
        url: '/api/claim/download',
        headers: { cookie: runnerCookies[i]! },
      });
      expect(dl1.statusCode).toBe(200);
      expect(dl1.rawPayload.equals(expected)).toBe(true);

      const dl2 = await sponsor.server.app.inject({
        method: 'GET',
        url: '/api/claim/download',
        headers: { cookie: runnerCookies[i]! },
      });
      expect(dl2.statusCode).toBe(200);
      expect(dl2.rawPayload.equals(expected)).toBe(true);
      downloadedCount += 1;
    }
    expect(downloadedCount).toBe(CAP_CLAIMS);
    expect(fiberHarness.sendPaymentCount).toBe(CAP_CLAIMS);

    // Paginated admin queries & streaming ledger CSV across the 2,000-pass event
    const pageStart = performance.now();
    const passesPage40 = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_scale/passes?page=40&limit=50',
      headers: { cookie: adminCookie },
    });
    expect(passesPage40.statusCode).toBe(200);
    expect(passesPage40.json().total).toBe(PASS_COUNT);
    expect(passesPage40.json().totalPages).toBe(40);
    expect(passesPage40.json().items).toHaveLength(50);

    const claimsPage1 = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_scale/claims?page=1&limit=50',
      headers: { cookie: adminCookie },
    });
    expect(claimsPage1.statusCode).toBe(200);
    expect(claimsPage1.json().total).toBe(CAP_CLAIMS);
    expect(claimsPage1.json().items).toHaveLength(CAP_CLAIMS);

    const ledgerPage1 = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_scale/ledger?page=1&limit=50',
      headers: { cookie: adminCookie },
    });
    expect(ledgerPage1.statusCode).toBe(200);
    // 1 cap_set + 50 * (reserve + settle + fee_refund) = 151 ledger entries
    expect(ledgerPage1.json().total).toBe(1 + CAP_CLAIMS * 3);
    expect(ledgerPage1.json().items).toHaveLength(50);

    const csvRes = await sponsor.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_scale/ledger.csv',
      headers: { cookie: adminCookie },
    });
    const pageAndCsvMs = performance.now() - pageStart;
    expect(csvRes.statusCode).toBe(200);
    const csvLines = csvRes.body.trimEnd().split('\r\n');
    expect(csvLines).toHaveLength(1 + 1 + CAP_CLAIMS * 3); // header + 151 rows
    expect(pageAndCsvMs).toBeLessThan(3000);

    // eslint-disable-next-line no-console
    console.log(
      `[2,000-pass scale] batch2000Ms=${batchMs.toFixed(1)} burst120Ms=${burstMs.toFixed(1)} observedMaxInFlight=${fiberHarness.maxConcurrentSendPayments}/${MAX_CONCURRENT} pageAndCsvMs=${pageAndCsvMs.toFixed(1)}`,
    );
  });

  it('3. Crash/Restart Recovery, Corrupted-Blob Seller Repair & Security/Invoice Forgery Defenses', async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'bibdrop-p4-recovery-'));
    cleanups.push(async () => rmSync(tempDir, { recursive: true, force: true }));

    let nowMs = Date.now();
    const sponsor1 = await startSponsorStack({
      dir: tempDir,
      listenHttp: true,
      clock: () => nowMs,
    });
    const adminCookie1 = await loginAdmin(sponsor1.server.app);

    expect(
      (
        await sponsor1.server.app.inject({
          method: 'POST',
          url: '/api/admin/events',
          headers: { cookie: adminCookie1, origin: ORIGIN },
          payload: {
            id: 'evt_rec',
            slug: 'recovery-10k',
            name: 'Recovery 10K',
            sponsorName: 'Resilient Sponsor',
            capShannons: '1000000000',
            priceShannons: ONE_CKB.toString(10),
            maxFeeShannons: MAX_FEE.toString(10),
            maxFeeRate: 5,
          },
        })
      ).statusCode,
    ).toBe(201);

    const phRes = await sponsor1.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_rec/photographers',
      headers: { cookie: adminCookie1, origin: ORIGIN },
      payload: {
        id: 'ph_rec',
        displayName: 'Recovery Photographer',
        fiberPubkey: SELLER_PUBKEY,
      },
    });
    const sellerApiKey = phRes.json().apiKey as string;

    const sellerDir = path.join(tempDir, 'seller-rec');
    const sellerStore = new SellerStore({
      dataDir: sellerDir,
      dbPath: path.join(sellerDir, 'seller.db'),
    });
    cleanups.push(async () => sellerStore.close());
    const sellerFiberClient = new FiberRpcClient({ url: fiberHarness.sellerUrl, timeoutMs: 4000 });
    const stageClient1 = new SponsorStageClient({
      baseUrl: sponsor1.baseUrl,
      apiKey: sellerApiKey,
      timeoutMs: 10_000,
    });

    // --- 3A. Lost HTTP response + full Sponsor API crash/restart recovery ---
    const photoCrash = await createExifJpegFixture('crash-4001', { r: 20, g: 120, b: 200 });
    const packedCrash = await packAndStagePhoto({
      inputBuffer: photoCrash,
      eventId: 'evt_rec',
      photographerId: 'ph_rec',
      bibNumber: '4001',
      photoCode: '4001-a',
      offerId: 'off_crash_4001',
      priceShannons: ONE_CKB,
      expirySeconds: 3600,
      currency: FiberCurrency.Fibt,
      sellerSealKey: SELLER_SEAL_KEY,
      fiberClient: sellerFiberClient,
      stageClient: stageClient1,
      store: sellerStore,
      stage: true,
    });

    const photoCorrupt = await createExifJpegFixture('corrupt-4002', { r: 200, g: 120, b: 20 });
    const packedCorrupt = await packAndStagePhoto({
      inputBuffer: photoCorrupt,
      eventId: 'evt_rec',
      photographerId: 'ph_rec',
      bibNumber: '4002',
      photoCode: '4002-a',
      offerId: 'off_corrupt_4002',
      priceShannons: ONE_CKB,
      expirySeconds: 3600,
      currency: FiberCurrency.Fibt,
      sellerSealKey: SELLER_SEAL_KEY,
      fiberClient: sellerFiberClient,
      stageClient: stageClient1,
      store: sellerStore,
      stage: true,
    });

    // Mint 3 passes: 4001 (crash recovery), 4002 (corrupted blob repair), 4003 (short expiry)
    const batchRes = await sponsor1.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_rec/passes/batch',
      headers: { cookie: adminCookie1, origin: ORIGIN },
      payload: {
        passes: [
          { bibNumber: '4001' },
          { bibNumber: '4002' },
          { bibNumber: '4003', expiresInSeconds: 5 },
        ],
        autoLinkOffers: true,
      },
    });
    expect(batchRes.statusCode).toBe(201);
    const passes = batchRes.json().passes as Array<{ id: string; bibNumber: string; token: string }>;

    const cookie4001 = await redeemPass(sponsor1.server.app, passes[0]!.token);

    // Drop HTTP connection right after Fiber records payment for 4001
    fiberHarness.setBehavior(packedCrash.offer.paymentHash, {
      mode: 'drop_after_record',
      feeShannons: 15_000n,
    });

    const claimCrash = await sponsor1.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookie4001, origin: ORIGIN },
      payload: { offerId: 'off_crash_4001' },
    });
    expect(claimCrash.statusCode).toBe(202);
    await sponsor1.server.dispatcher.drain();

    const preRestartClaim = sponsor1.repo.getClaimByPaymentHash(packedCrash.offer.paymentHash)!;
    expect(preRestartClaim.payoutStatus).toBe('unknown_outcome');
    expect(preRestartClaim.reservedActiveShannons).toBe(ONE_CKB + MAX_FEE);
    expect(fiberHarness.sendPaymentCount).toBe(1);

    // CLOSE Sponsor API #1 completely (simulate process crash/restart) and boot fresh Sponsor API #2 on SAME DB + storage!
    await sponsor1.closeAll();

    const sponsor2 = await startSponsorStack({
      dir: tempDir,
      listenHttp: true,
      clock: () => nowMs,
    });
    const adminCookie2 = await loginAdmin(sponsor2.server.app);

    // Runner refresh/retry after restart while claim is `unknown_outcome` must NOT send a second payment
    const retryAfterRestart = await sponsor2.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookie4001, origin: ORIGIN },
      payload: { offerId: 'off_crash_4001' },
    });
    expect(retryAfterRestart.statusCode).toBe(202);
    expect(retryAfterRestart.json().claim.payoutStatus).toBe('unknown_outcome');
    await sponsor2.server.dispatcher.drain();
    expect(fiberHarness.sendPaymentCount).toBe(1);

    // Run reconciler on fresh instance -> recovers via get_payment(originalHash) with ZERO second send_payment!
    const recRes = await sponsor2.server.app.inject({
      method: 'POST',
      url: '/api/admin/reconcile',
      headers: { cookie: adminCookie2, origin: ORIGIN },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().stats.totalRecovered).toBe(1);
    expect(fiberHarness.sendPaymentCount).toBe(1);
    expect(fiberHarness.getPaymentCountByHash.get(packedCrash.offer.paymentHash)).toBe(1);

    // Re-authenticated session (existing cookie STILL valid in persisted SQLite!) downloads cleanly
    const dlRecovered = await sponsor2.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: cookie4001 },
    });
    expect(dlRecovered.statusCode).toBe(200);
    expect((await sharp(dlRecovered.rawPayload).metadata()).exif).toBeUndefined();

    // --- 3B. Corrupted ciphertext on disk -> 503 DELIVERY_NEEDS_REPAIR -> real Seller repairStagedOffer -> 200 ---
    const cookie4002 = await redeemPass(sponsor2.server.app, passes[1]!.token);
    fiberHarness.setBehavior(packedCorrupt.offer.paymentHash, {
      mode: 'immediate_success',
      feeShannons: 0n,
    });

    const claimCorrupt = await sponsor2.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookie4002, origin: ORIGIN },
      payload: { offerId: 'off_corrupt_4002' },
    });
    expect(claimCorrupt.statusCode).toBe(202);
    await sponsor2.server.dispatcher.drain();
    expect(fiberHarness.sendPaymentCount).toBe(2);

    // Corrupt ciphertext on disk AFTER settlement (simulating storage bit-rot / partial disk corruption)
    const storedCorruptOffer = sponsor2.repo.getOfferById('off_corrupt_4002')!;
    const absCorruptBlob = sponsor2.blobStore.resolveSafe(storedCorruptOffer.encryptedRelPath);
    const rawEnc = (await sponsor2.blobStore.readBufferWithSha256(storedCorruptOffer.encryptedRelPath)).buffer;
    const mutated = Buffer.from(rawEnc);
    mutated[5] = (mutated[5]! ^ 0xff) & 0xff;
    writeFileSync(absCorruptBlob, mutated);

    // Runner download detects corruption -> marks needs_repair & returns 503 (keeping payoutStatus = succeeded!)
    const dlCorrupt = await sponsor2.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: cookie4002 },
    });
    expect(dlCorrupt.statusCode).toBe(503);
    expect(dlCorrupt.json().code).toBe('DELIVERY_NEEDS_REPAIR');
    const needsRepairClaim = sponsor2.repo.getClaimByPaymentHash(packedCorrupt.offer.paymentHash)!;
    expect(needsRepairClaim.payoutStatus).toBe('succeeded');
    expect(needsRepairClaim.deliveryStatus).toBe('needs_repair');

    // Run REAL Seller repairStagedOffer() using sealed original preimage -> re-encrypts & uploads to Sponsor #2
    const stageClient2 = new SponsorStageClient({
      baseUrl: sponsor2.baseUrl,
      apiKey: sellerApiKey,
      timeoutMs: 10_000,
    });
    const repaired = await repairStagedOffer({
      offerId: 'off_corrupt_4002',
      sellerSealKey: SELLER_SEAL_KEY,
      stageClient: stageClient2,
      store: sellerStore,
    });
    expect(repaired.offer.paymentHash).toBe(packedCorrupt.offer.paymentHash);
    expect(fiberHarness.sendPaymentCount).toBe(2); // ZERO second payment!

    const dlRepaired = await sponsor2.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: cookie4002 },
    });
    expect(dlRepaired.statusCode).toBe(200);
    expect((await sharp(dlRepaired.rawPayload).metadata()).exif).toBeUndefined();
    expect(fiberHarness.sendPaymentCount).toBe(2);
    expect(sponsor2.repo.getEventSummary('evt_rec').reconciliationInvariantOk).toBe(true);

    // --- 3C. Security, Authorization, CSRF & Forged-Invoice Defenses ---
    // Cross-pass preview blocked (403)
    const crossPreview = await sponsor2.server.app.inject({
      method: 'GET',
      url: '/api/claim/offers/off_corrupt_4002/preview',
      headers: { cookie: cookie4001 },
    });
    expect(crossPreview.statusCode).toBe(403);

    // Missing & wrong Origin CSRF rejected (403)
    expect(
      (
        await sponsor2.server.app.inject({
          method: 'POST',
          url: '/api/claim',
          headers: { cookie: cookie4001 },
          payload: { offerId: 'off_crash_4001' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await sponsor2.server.app.inject({
          method: 'POST',
          url: '/api/claim',
          headers: { cookie: cookie4001, origin: 'https://attacker.invalid' },
          payload: { offerId: 'off_crash_4001' },
        })
      ).statusCode,
    ).toBe(403);

    // Expired pass rejected (401)
    nowMs += 10_000;
    const expiredPassRes = await sponsor2.server.app.inject({
      method: 'POST',
      url: '/api/passes/session',
      headers: { origin: ORIGIN },
      payload: { token: passes[2]!.token },
    });
    expect(expiredPassRes.statusCode).toBe(401);

    // Forged invoices rejected at /api/seller/offers/stage:
    // unsigned, wrong seller pubkey, wrong price, expired invoice
    const forgedCases = [
      {
        name: 'unsigned',
        inv: fiberHarness.registerCustomInvoice({ signed: false, timestampMs: nowMs }),
        expectedCode: 'INVOICE_UNSIGNED_INVOICE',
      },
      {
        name: 'wrong-pubkey',
        inv: fiberHarness.registerCustomInvoice({ payeePubkey: OTHER_PUBKEY, timestampMs: nowMs }),
        expectedCode: 'INVOICE_PAYEE_PUBKEY_MISMATCH',
      },
      {
        name: 'wrong-price',
        inv: fiberHarness.registerCustomInvoice({ amountShannons: 200_000_000n, timestampMs: nowMs }),
        expectedCode: 'INVOICE_AMOUNT_MISMATCH',
      },
      {
        name: 'expired-invoice',
        inv: fiberHarness.registerCustomInvoice({
          timestampMs: nowMs - 7_200_000,
          expirySeconds: 3600,
        }),
        expectedCode: 'INVOICE_INVOICE_EXPIRED',
      },
    ];

    for (const fc of forgedCases) {
      const offerId = `off_forged_${fc.name.replace(/-/g, '_')}`;
      const deriv = randomBytes32Hex();
      const pt = Buffer.from(`FORGED-${fc.name}`);
      const enc = encryptOfferAsset({
        plaintext: pt,
        paymentPreimageHex: fc.inv.preimageHex,
        derivationSecretHex: deriv,
        aad: {
          eventId: 'evt_rec',
          offerId,
          photographerId: 'ph_rec',
          priceShannons: ONE_CKB,
        },
      });
      const ts = Number(BigInt(fc.inv.invoice.data.timestamp));
      const expAttr = fc.inv.invoice.data.attrs.find((a) => 'expiry_time' in a) as {
        expiry_time: `0x${string}`;
      };
      const mp = buildMultipartBody({
        metadata: {
          eventId: 'evt_rec',
          offerId,
          photoCode: `forged-${fc.name}`,
          title: null,
          mimeType: 'image/jpeg',
          width: 320,
          height: 240,
          plaintextBytes: enc.plaintextBytes,
          ciphertextBytes: enc.ciphertextBytes,
          ciphertextSha256: enc.ciphertextSha256Hex,
          ivHex: enc.ivHex,
          authTagHex: enc.authTagHex,
          derivationSecretHex: deriv,
          previewMimeType: 'image/webp',
          priceShannons: ONE_CKB.toString(10),
          paymentHash: fc.inv.paymentHash,
          invoiceRaw: fc.inv.raw,
          invoiceExpiresAtMs: ts + Number(BigInt(expAttr.expiry_time)) * 1000,
          bibNumber: '4999',
        },
        ciphertext: enc.ciphertextWithTag,
        preview: Buffer.from('FAKE-PREVIEW'),
      });
      const res = await sponsor2.server.app.inject({
        method: 'POST',
        url: '/api/seller/offers/stage',
        headers: {
          authorization: `Bearer ${sellerApiKey}`,
          'content-type': mp.contentType,
        },
        payload: mp.payload,
      });
      expect(res.statusCode, `forged case ${fc.name}`).toBe(400);
      expect(res.json().code, `forged case ${fc.name}`).toBe(fc.expectedCode);
    }

    expect(sponsor2.repo.getEventSummary('evt_rec').reconciliationInvariantOk).toBe(true);
  });
});
