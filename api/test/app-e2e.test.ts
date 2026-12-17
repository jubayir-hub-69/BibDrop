import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  FiberCurrency,
  bigintToHexQuantity,
  createLogger,
  encryptOfferAsset,
  hashPassword,
  randomBytes32Hex,
  sha256Hex,
  verifyPreimageMatchesHash,
} from '@bibdrop/shared';
import { type BibDropApp, createApp } from '../src/app.js';
import { type ApiConfig, loadConfig } from '../src/config.js';
import { BibDropRepository, type DatabaseHandle, openDatabase } from '../src/db/index.js';
import {
  type CkbInvoice,
  FiberRpcClient,
  type GetPaymentResult,
  type InvoiceAttribute,
} from '../src/fiber/index.js';
import { BlobStore } from '../src/storage/blob-store.js';

const ORIGIN = 'http://localhost:5173';
const ADMIN_PASSWORD = 'sponsor-strong-test-password-2026';
const SEAL_KEY = '22'.repeat(32);
const SESSION_SECRET = 'session-secret-for-tests-must-be-at-least-32-chars';
const SELLER_PUBKEY = `02${'ab'.repeat(32)}`;
const OTHER_PUBKEY = `03${'cd'.repeat(32)}`;
const SPONSOR_PUBKEY = `02${'ef'.repeat(32)}`;
const VALID_SIG = 'a'.repeat(208);
const ONE_CKB = 100_000_000n;
const MAX_FEE = 100_000n; // 0.001 tCKB

// ---------------------------------------------------------------------------
// Deterministic Loopback Fiber JSON-RPC Stub (STRICTLY IN api/test/)
// ---------------------------------------------------------------------------

interface StubInvoiceRecord {
  raw: string;
  invoice: CkbInvoice;
  preimageHex: `0x${string}`;
  paymentHash: `0x${string}`;
}

interface StubPaymentBehavior {
  mode:
    | 'immediate_success'
    | 'async_success'
    | 'fail'
    | 'drop_after_record'
    | 'duplicate_error';
  feeShannons?: bigint;
  delayMs?: number;
  failedError?: string;
}

class LoopbackFiberStub {
  private server!: http.Server;
  url = '';
  private invoices = new Map<string, StubInvoiceRecord>();
  private invoicesByHash = new Map<string, StubInvoiceRecord>();
  private payments = new Map<string, GetPaymentResult>();
  private behaviors = new Map<string, StubPaymentBehavior>();
  defaultBehavior: StubPaymentBehavior = { mode: 'async_success', feeShannons: 0n, delayMs: 5 };

  sendPaymentCount = 0;
  sendPaymentCountByHash = new Map<string, number>();
  getPaymentCountByHash = new Map<string, number>();
  inFlightSendPayments = 0;
  maxConcurrentSendPayments = 0;
  reachable = true;

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      if (!this.reachable) {
        req.socket.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        void this.handleRequest(Buffer.concat(chunks).toString('utf8'), req, res);
      });
    });

    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${addr.port}/`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  reset(): void {
    this.invoices.clear();
    this.invoicesByHash.clear();
    this.payments.clear();
    this.behaviors.clear();
    this.defaultBehavior = { mode: 'async_success', feeShannons: 0n, delayMs: 5 };
    this.sendPaymentCount = 0;
    this.sendPaymentCountByHash.clear();
    this.getPaymentCountByHash.clear();
    this.inFlightSendPayments = 0;
    this.maxConcurrentSendPayments = 0;
    this.reachable = true;
  }

  registerInvoice(opts?: {
    currency?: FiberCurrency;
    amountShannons?: bigint;
    payeePubkey?: string;
    hashAlgorithm?: 'sha256' | 'ckb_hash' | null;
    signed?: boolean;
    timestampMs?: number;
    expirySeconds?: number;
    preimageHex?: string;
    paymentHashOverride?: `0x${string}`;
    rawPrefix?: string;
  }): StubInvoiceRecord {
    const preimageRaw = opts?.preimageHex ?? randomBytes32Hex();
    const preimageHex: `0x${string}` = preimageRaw.startsWith('0x')
      ? (preimageRaw.toLowerCase() as `0x${string}`)
      : (`0x${preimageRaw.toLowerCase()}` as `0x${string}`);
    const derivedHash: `0x${string}` = `0x${sha256Hex(Buffer.from(preimageHex.slice(2), 'hex'))}`;
    const paymentHash = opts?.paymentHashOverride ?? derivedHash;
    const currency = opts?.currency ?? FiberCurrency.Fibt;
    const amountShannons = opts?.amountShannons ?? ONE_CKB;
    const payeePubkey = opts?.payeePubkey ?? SELLER_PUBKEY;
    const timestampMs = opts?.timestampMs ?? Date.now();
    const expirySeconds = opts?.expirySeconds ?? 3600;
    const hashAlgorithm = opts?.hashAlgorithm === undefined ? 'sha256' : opts.hashAlgorithm;

    const attrs: InvoiceAttribute[] = [
      { description: 'BibDrop race photo' },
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
    const record: StubInvoiceRecord = { raw, invoice, preimageHex, paymentHash };
    this.invoices.set(raw, record);
    this.invoicesByHash.set(paymentHash, record);
    return record;
  }

  setBehavior(paymentHash: string, behavior: StubPaymentBehavior): void {
    this.behaviors.set(paymentHash.toLowerCase(), behavior);
  }

  seedPayment(payment: GetPaymentResult): void {
    this.payments.set(payment.payment_hash.toLowerCase(), payment);
  }

  private respondJson(res: http.ServerResponse, id: unknown, result: unknown): void {
    const body = JSON.stringify({ jsonrpc: '2.0', id, result });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  private respondRpcError(res: http.ServerResponse, id: unknown, code: number, message: string): void {
    const body = JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  private async handleRequest(
    rawBody: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const parsed = JSON.parse(rawBody) as {
      id: number;
      method: string;
      params?: unknown[];
    };
    const { id, method, params = [] } = parsed;
    const firstParam = (params[0] ?? {}) as Record<string, unknown>;

    if (method === 'node_info') {
      this.respondJson(res, id, {
        version: '0.10.1',
        commit_hash: 'd9b6bbd',
        pubkey: SPONSOR_PUBKEY,
        features: ['channel_v2_optional'],
        node_name: 'bibdrop-sponsor-test',
        addresses: ['/ip4/127.0.0.1/tcp/8228'],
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
        peers: [{ pubkey: SELLER_PUBKEY, address: '/ip4/127.0.0.1/tcp/8226' }],
      });
      return;
    }

    if (method === 'list_channels') {
      this.respondJson(res, id, {
        channels: [
          {
            channel_id: `0x${'33'.repeat(32)}`,
            is_public: false,
            is_acceptor: false,
            is_one_way: false,
            channel_outpoint: `0x${'44'.repeat(36)}`,
            pubkey: SELLER_PUBKEY,
            funding_udt_type_script: null,
            state: { state_name: 'ChannelReady' },
            local_balance: bigintToHexQuantity(40_000_000_000n),
            offered_tlc_balance: '0x0',
            remote_balance: bigintToHexQuantity(100_000_000n),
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

    if (method === 'parse_invoice') {
      const invStr = String(firstParam['invoice'] ?? '');
      const rec = this.invoices.get(invStr);
      if (rec === undefined) {
        this.respondRpcError(res, id, -32000, 'InvalidParameter: failed to parse invoice');
        return;
      }
      this.respondJson(res, id, { invoice: rec.invoice });
      return;
    }

    if (method === 'send_payment') {
      const invStr = String(firstParam['invoice'] ?? '');
      const rec = this.invoices.get(invStr);
      if (rec === undefined) {
        this.respondRpcError(res, id, -32000, 'InvalidParameter: unknown invoice');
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

        const nowHex = bigintToHexQuantity(BigInt(Date.now()));
        const feeHex = bigintToHexQuantity(behavior.feeShannons ?? 0n);

        if (behavior.mode === 'duplicate_error') {
          if (!this.payments.has(hash)) {
            this.payments.set(hash, {
              payment_hash: rec.paymentHash,
              payment_preimage: rec.preimageHex,
              status: 'Success',
              created_at: nowHex,
              last_updated_at: nowHex,
              failed_error: null,
              fee: feeHex,
              custom_records: null,
            });
          }
          this.respondRpcError(
            res,
            id,
            -32000,
            `InvalidParameter: Payment session already exists: ${rec.paymentHash} with payment session status: Success`,
          );
          return;
        }

        if (behavior.mode === 'drop_after_record') {
          this.payments.set(hash, {
            payment_hash: rec.paymentHash,
            payment_preimage: rec.preimageHex,
            status: 'Success',
            created_at: nowHex,
            last_updated_at: nowHex,
            failed_error: null,
            fee: feeHex,
            custom_records: null,
          });
          // Drop connection abruptly before sending response!
          req.socket.destroy();
          return;
        }

        const existing = this.payments.get(hash);
        if (existing !== undefined && existing.status !== 'Failed') {
          this.respondRpcError(
            res,
            id,
            -32000,
            `InvalidParameter: Payment session already exists: ${rec.paymentHash} with payment session status: ${existing.status}`,
          );
          return;
        }

        if (behavior.mode === 'fail') {
          const failedRes: GetPaymentResult = {
            payment_hash: rec.paymentHash,
            payment_preimage: null,
            status: 'Failed',
            created_at: nowHex,
            last_updated_at: nowHex,
            failed_error: behavior.failedError ?? 'No route found to seller',
            fee: '0x0',
            custom_records: null,
          };
          this.payments.set(hash, failedRes);
          this.respondJson(res, id, failedRes);
          return;
        }

        if (behavior.mode === 'immediate_success') {
          const okRes: GetPaymentResult = {
            payment_hash: rec.paymentHash,
            payment_preimage: rec.preimageHex,
            status: 'Success',
            created_at: nowHex,
            last_updated_at: nowHex,
            failed_error: null,
            fee: feeHex,
            custom_records: null,
          };
          this.payments.set(hash, okRes);
          this.respondJson(res, id, okRes);
          return;
        }

        // async_success: return Created on send_payment, then flip to Success in store.
        const createdRes: GetPaymentResult = {
          payment_hash: rec.paymentHash,
          payment_preimage: null,
          status: 'Created',
          created_at: nowHex,
          last_updated_at: nowHex,
          failed_error: null,
          fee: '0x0',
          custom_records: null,
        };
        this.payments.set(hash, {
          ...createdRes,
          status: 'Success',
          payment_preimage: rec.preimageHex,
          fee: feeHex,
        });
        this.respondJson(res, id, createdRes);
      } finally {
        this.inFlightSendPayments -= 1;
      }
      return;
    }

    if (method === 'get_payment') {
      const hash = String(firstParam['payment_hash'] ?? '').toLowerCase();
      this.getPaymentCountByHash.set(hash, (this.getPaymentCountByHash.get(hash) ?? 0) + 1);
      const found = this.payments.get(hash);
      if (found === undefined) {
        this.respondRpcError(res, id, -32000, `Payment session not found: ${hash}`);
        return;
      }
      this.respondJson(res, id, found);
      return;
    }

    this.respondRpcError(res, id, -32601, `Method not found: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Multipart & Cookie Helpers
// ---------------------------------------------------------------------------

function buildMultipartBody(parts: {
  metadata: Record<string, unknown>;
  ciphertext?: Buffer;
  preview?: Buffer;
  extraFields?: Record<string, string>;
}): { contentType: string; payload: Buffer } {
  const boundary = `----BibDropTestBoundary${randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  const pushStr = (s: string) => chunks.push(Buffer.from(s, 'utf8'));

  pushStr(`--${boundary}\r\n`);
  pushStr('Content-Disposition: form-data; name="metadata"\r\n\r\n');
  pushStr(`${JSON.stringify(parts.metadata)}\r\n`);

  if (parts.extraFields !== undefined) {
    for (const [k, v] of Object.entries(parts.extraFields)) {
      pushStr(`--${boundary}\r\n`);
      pushStr(`Content-Disposition: form-data; name="${k}"\r\n\r\n`);
      pushStr(`${v}\r\n`);
    }
  }

  if (parts.ciphertext !== undefined) {
    pushStr(`--${boundary}\r\n`);
    pushStr('Content-Disposition: form-data; name="ciphertext"; filename="offer.bin"\r\n');
    pushStr('Content-Type: application/octet-stream\r\n\r\n');
    chunks.push(parts.ciphertext);
    pushStr('\r\n');
  }

  if (parts.preview !== undefined) {
    pushStr(`--${boundary}\r\n`);
    pushStr('Content-Disposition: form-data; name="preview"; filename="preview.webp"\r\n');
    pushStr('Content-Type: image/webp\r\n\r\n');
    chunks.push(parts.preview);
    pushStr('\r\n');
  }

  pushStr(`--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks),
  };
}

function extractCookieHeader(
  cookies: Array<{ name: string; value: string }>,
  name: string,
): string {
  const found = cookies.find((c) => c.name === name);
  if (found === undefined) {
    throw new Error(`Expected cookie "${name}" to be set`);
  }
  return `${found.name}=${found.value}`;
}

function makeOfferPayload(params: {
  eventId: string;
  offerId: string;
  photographerId: string;
  photoCode: string;
  bibNumber: string;
  invoiceRec: StubInvoiceRecord;
  plaintext?: Buffer;
  preview?: Buffer;
  priceShannons?: bigint;
  metadataOverrides?: Record<string, unknown>;
}) {
  const plaintext = params.plaintext ?? Buffer.from(`JPEG-PHOTO-BYTES-${params.offerId}-${randomBytes(16).toString('hex')}`);
  const preview = params.preview ?? Buffer.from(`WEBP-PREVIEW-${params.offerId}`);
  const priceShannons = params.priceShannons ?? ONE_CKB;
  const derivationSecretHex = randomBytes32Hex();
  const encrypted = encryptOfferAsset({
    plaintext,
    paymentPreimageHex: params.invoiceRec.preimageHex,
    derivationSecretHex,
    aad: {
      eventId: params.eventId,
      offerId: params.offerId,
      photographerId: params.photographerId,
      priceShannons,
    },
  });

  const tsMs = Number(BigInt(params.invoiceRec.invoice.data.timestamp));
  const expAttr = params.invoiceRec.invoice.data.attrs.find((a) => 'expiry_time' in a) as
    | { expiry_time: `0x${string}` }
    | undefined;
  const expSec = expAttr ? Number(BigInt(expAttr.expiry_time)) : 3600;

  const metadata: Record<string, unknown> = {
    eventId: params.eventId,
    offerId: params.offerId,
    photoCode: params.photoCode,
    title: `Finish line ${params.photoCode}`,
    mimeType: 'image/jpeg',
    width: 1200,
    height: 800,
    plaintextBytes: encrypted.plaintextBytes,
    ciphertextBytes: encrypted.ciphertextBytes,
    ciphertextSha256: encrypted.ciphertextSha256Hex,
    ivHex: encrypted.ivHex,
    authTagHex: encrypted.authTagHex,
    derivationSecretHex,
    previewMimeType: 'image/webp',
    priceShannons: priceShannons.toString(10),
    paymentHash: params.invoiceRec.paymentHash,
    invoiceRaw: params.invoiceRec.raw,
    invoiceExpiresAtMs: tsMs + expSec * 1000,
    bibNumber: params.bibNumber,
    ...params.metadataOverrides,
  };

  return { plaintext, preview, encrypted, derivationSecretHex, metadata };
}

// ---------------------------------------------------------------------------
// Test Harness
// ---------------------------------------------------------------------------

interface TestHarness {
  dir: string;
  config: ApiConfig;
  db: DatabaseHandle;
  repo: BibDropRepository;
  blobStore: BlobStore;
  fiberClient: FiberRpcClient;
  server: BibDropApp;
  logs: string[];
  cleanup(): Promise<void>;
}

const fiberStub = new LoopbackFiberStub();
const adminPasswordHash = hashPassword(ADMIN_PASSWORD);

beforeAll(async () => {
  await fiberStub.start();
});

afterAll(async () => {
  await fiberStub.stop();
});

const activeHarnesses: TestHarness[] = [];

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    await h.cleanup();
  }
  fiberStub.reset();
});

async function createTestHarness(opts?: {
  maxConcurrentPayments?: number;
  adminLoginLimit?: number;
  pollBackoffMs?: number[];
  pollMaxDurationMs?: number;
  clock?: () => number;
}): Promise<TestHarness> {
  const dir = mkdtempSync(path.join(tmpdir(), 'bibdrop-e2e-'));
  const dbPath = path.join(dir, 'sponsor.db');
  const storageDir = path.join(dir, 'storage');

  const config = loadConfig({
    env: {
      PORT: '4000',
      HOST: '127.0.0.1',
      DATABASE_PATH: dbPath,
      STORAGE_DIR: storageDir,
      PUBLIC_APP_URL: ORIGIN,
      CORS_ORIGINS: ORIGIN,
      SPONSOR_ADMIN_PASSWORD_HASH: adminPasswordHash,
      SPONSOR_SESSION_SECRET: SESSION_SECRET,
      SPONSOR_SEAL_KEY: SEAL_KEY,
      SPONSOR_FIBER_RPC_URL: fiberStub.url,
      FIBER_RPC_TIMEOUT_MS: '5000',
      FIBER_NETWORK: 'testnet',
      FIBER_CURRENCY: 'Fibt',
      FIBER_MAX_FEE_SHANNONS: MAX_FEE.toString(10),
      FIBER_MAX_FEE_RATE: '5',
      MAX_CONCURRENT_PAYMENTS: String(opts?.maxConcurrentPayments ?? 6),
      MIN_INVOICE_REMAINING_SECONDS: '60',
      RECONCILE_INTERVAL_MS: '5000',
      DISPATCH_LEASE_MS: '30000',
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
    },
    loadEnv: false,
  });

  const db = openDatabase(dbPath);
  const repo = new BibDropRepository(db);
  const blobStore = new BlobStore(storageDir);
  const fiberClient = new FiberRpcClient({
    url: fiberStub.url,
    timeoutMs: 3000,
  });

  const logs: string[] = [];
  const logger = createLogger({
    service: 'bibdrop-api-test',
    level: 'debug',
    sink: (line) => {
      logs.push(line);
    },
  });

  const server = await createApp({
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    logger,
    clock: opts?.clock,
    startBackground: false,
    rateLimitOverrides: {
      adminLogin: { maxRequests: opts?.adminLoginLimit ?? 15, windowMs: 60_000 },
      passSessionOverall: { maxRequests: 1000, windowMs: 60_000 },
      passSessionFailed: { maxRequests: 30, windowMs: 60_000 },
      claimPerPass: { maxRequests: 50, windowMs: 60_000 },
    },
    dispatcherOptions: {
      pollBackoffMs: opts?.pollBackoffMs ?? [10, 20, 40],
      pollMaxDurationMs: opts?.pollMaxDurationMs ?? 3000,
    },
    sseHeartbeatMs: 60_000,
  });

  const harness: TestHarness = {
    dir,
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    server,
    logs,
    async cleanup(): Promise<void> {
      await server.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

async function loginAdmin(h: TestHarness): Promise<string> {
  const res = await h.server.app.inject({
    method: 'POST',
    url: '/api/admin/auth/login',
    headers: { origin: ORIGIN },
    payload: { password: ADMIN_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return extractCookieHeader(res.cookies, 'bibdrop_admin_session');
}

async function setupEventAndPhotographer(
  h: TestHarness,
  adminCookie: string,
  capShannons: bigint,
  note?: string,
): Promise<{ eventId: string; photographerId: string; apiKey: string }> {
  const eventRes = await h.server.app.inject({
    method: 'POST',
    url: '/api/admin/events',
    headers: { cookie: adminCookie, origin: ORIGIN },
    payload: {
      id: 'evt_demo',
      slug: 'city-10k-2026',
      name: 'City 10K 2026',
      sponsorName: 'Acme Running',
      sponsorNote: 'Complimentary finish-line photo',
      capShannons: capShannons.toString(10),
      priceShannons: ONE_CKB.toString(10),
      maxFeeShannons: MAX_FEE.toString(10),
      maxFeeRate: 5,
      note,
    },
  });
  expect(eventRes.statusCode).toBe(201);

  const photoRes = await h.server.app.inject({
    method: 'POST',
    url: '/api/admin/events/evt_demo/photographers',
    headers: { cookie: adminCookie, origin: ORIGIN },
    payload: {
      id: 'ph_1',
      displayName: 'Finish Line Studio',
      fiberPubkey: SELLER_PUBKEY,
    },
  });
  expect(photoRes.statusCode).toBe(201);
  const photoBody = photoRes.json() as { photographer: { id: string }; apiKey: string };
  expect(photoBody.apiKey).toMatch(/^[0-9a-f]{64}$/);
  return { eventId: 'evt_demo', photographerId: photoBody.photographer.id, apiKey: photoBody.apiKey };
}

async function stageOfferHttp(
  h: TestHarness,
  apiKey: string,
  offerData: ReturnType<typeof makeOfferPayload>,
  extraFields?: Record<string, string>,
) {
  const mp = buildMultipartBody({
    metadata: offerData.metadata,
    ciphertext: offerData.encrypted.ciphertextWithTag,
    preview: offerData.preview,
    extraFields,
  });
  return h.server.app.inject({
    method: 'POST',
    url: '/api/seller/offers/stage',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': mp.contentType,
    },
    payload: mp.payload,
  });
}

async function redeemPassHttp(h: TestHarness, token: string) {
  return h.server.app.inject({
    method: 'POST',
    url: '/api/passes/session',
    headers: { origin: ORIGIN },
    payload: { token },
  });
}

// ---------------------------------------------------------------------------
// Integration Tests
// ---------------------------------------------------------------------------

describe('BibDrop Sponsor API E2E', () => {
  it('1. handles admin scrypt auth, 401 bad password, rate limit, event/photographer creation, and live node status', async () => {
    const h = await createTestHarness({ adminLoginLimit: 3 });

    const health = await h.server.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, service: 'bibdrop-api', schemaVersion: '1' });

    // Bad password -> 401
    const bad1 = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { origin: ORIGIN },
      payload: { password: 'wrong-password-1' },
    });
    expect(bad1.statusCode).toBe(401);

    const bad2 = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { origin: ORIGIN },
      payload: { password: 'wrong-password-2' },
    });
    expect(bad2.statusCode).toBe(401);

    // 3rd request succeeds with valid password
    const adminCookie = await loginAdmin(h);

    // 4th request hits login rate limit (429 + Retry-After)
    const limited = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { origin: ORIGIN },
      payload: { password: ADMIN_PASSWORD },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();

    // /api/admin/auth/me works with cookie
    const me = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/auth/me',
      headers: { cookie: adminCookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ authenticated: true, label: 'sponsor-admin' });

    // Create event (cap = 2.002 tCKB = 200_200_000 shannons) and photographer (API key returned once)
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 200_200_000n);

    // List photographers NEVER returns apiKey or apiKeyHash
    const listPh = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_demo/photographers',
      headers: { cookie: adminCookie },
    });
    expect(listPh.statusCode).toBe(200);
    expect(listPh.body).not.toContain(apiKey);
    expect(listPh.body).not.toContain('apiKeyHash');

    // /api/admin/node returns masked pubkey + balances + reconciler stats (no raw RPC keys)
    const nodeRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/node',
      headers: { cookie: adminCookie },
    });
    expect(nodeRes.statusCode).toBe(200);
    const nodeJson = nodeRes.json() as Record<string, unknown>;
    expect(nodeJson['reachable']).toBe(true);
    expect(nodeJson['readyChannelCount']).toBe(1);
    expect(nodeJson['localBalanceShannons']).toBe('40000000000');
    expect(nodeRes.body).not.toContain(SPONSOR_PUBKEY);

    // Seller health works with Bearer key
    const sellerHealth = await h.server.app.inject({
      method: 'GET',
      url: '/api/seller/health',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(sellerHealth.statusCode).toBe(200);
    expect(sellerHealth.json()).toMatchObject({
      ok: true,
      photographerId: 'ph_1',
      eventId: 'evt_demo',
      fiberPubkey: SELLER_PUBKEY,
    });

    // No secrets in logs
    const joinedLogs = h.logs.join('\n');
    expect(joinedLogs).not.toContain(ADMIN_PASSWORD);
    expect(joinedLogs).not.toContain(apiKey);
    expect(joinedLogs).not.toContain(SEAL_KEY);
    expect(joinedLogs).not.toContain(SESSION_SECRET);
  });

  it('2. validates seller offer staging strictly (rejects preimage, unsigned, wrong pubkey/price/currency/hash-alg/expired/hash/sha256; accepts valid 3-part multipart)', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    // 2a. Rejects forbidden paymentPreimage field in metadata (400)
    {
      const inv = fiberStub.registerInvoice();
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_bad_preimage',
        photographerId: 'ph_1',
        photoCode: '1001-a',
        bibNumber: '1001',
        invoiceRec: inv,
        metadataOverrides: { paymentPreimage: inv.preimageHex },
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
    }

    // 2b. Rejects unsigned invoice
    {
      const inv = fiberStub.registerInvoice({ signed: false });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_unsigned',
        photographerId: 'ph_1',
        photoCode: '1001-b',
        bibNumber: '1001',
        invoiceRec: inv,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_UNSIGNED_INVOICE');
    }

    // 2c. Rejects wrong seller pubkey
    {
      const inv = fiberStub.registerInvoice({ payeePubkey: OTHER_PUBKEY });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_wrong_pk',
        photographerId: 'ph_1',
        photoCode: '1001-c',
        bibNumber: '1001',
        invoiceRec: inv,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_PAYEE_PUBKEY_MISMATCH');
    }

    // 2d. Rejects wrong price
    {
      const inv = fiberStub.registerInvoice({ amountShannons: 200_000_000n });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_wrong_price',
        photographerId: 'ph_1',
        photoCode: '1001-d',
        bibNumber: '1001',
        invoiceRec: inv,
        priceShannons: ONE_CKB,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_AMOUNT_MISMATCH');
    }

    // 2e. Rejects wrong currency
    {
      const inv = fiberStub.registerInvoice({ currency: FiberCurrency.Fibb, rawPrefix: 'fibt' });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_wrong_curr',
        photographerId: 'ph_1',
        photoCode: '1001-e',
        bibNumber: '1001',
        invoiceRec: inv,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_CURRENCY_MISMATCH');
    }

    // 2f. Rejects non-sha256 hash algorithm
    {
      const inv = fiberStub.registerInvoice({ hashAlgorithm: 'ckb_hash' });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_wrong_alg',
        photographerId: 'ph_1',
        photoCode: '1001-f',
        bibNumber: '1001',
        invoiceRec: inv,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_UNSUPPORTED_HASH_ALGORITHM');
    }

    // 2g. Rejects expired invoice
    {
      const inv = fiberStub.registerInvoice({
        timestampMs: Date.now() - 7200_000,
        expirySeconds: 3600,
      });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_expired',
        photographerId: 'ph_1',
        photoCode: '1001-g',
        bibNumber: '1001',
        invoiceRec: inv,
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_INVOICE_EXPIRED');
    }

    // 2h. Rejects paymentHash mismatch between metadata and parsed invoice
    {
      const inv = fiberStub.registerInvoice();
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_hash_mismatch',
        photographerId: 'ph_1',
        photoCode: '1001-h',
        bibNumber: '1001',
        invoiceRec: inv,
        metadataOverrides: { paymentHash: `0x${'99'.repeat(32)}` },
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVOICE_PAYMENT_HASH_MISMATCH');
    }

    // 2i. Rejects ciphertext SHA-256 mismatch
    {
      const inv = fiberStub.registerInvoice();
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_sha_mismatch',
        photographerId: 'ph_1',
        photoCode: '1001-i',
        bibNumber: '1001',
        invoiceRec: inv,
        metadataOverrides: { ciphertextSha256: '00'.repeat(32) },
      });
      const res = await stageOfferHttp(h, apiKey, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('CIPHERTEXT_HASH_MISMATCH');
    }

    // 2j. Accepts valid 3-part multipart (201) and omits sealedDerivationSecret/derivationSecretHex
    const validInv = fiberStub.registerInvoice();
    const validPayload = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_1001_a',
      photographerId: 'ph_1',
      photoCode: '1001-a',
      bibNumber: '1001',
      invoiceRec: validInv,
    });
    const okRes = await stageOfferHttp(h, apiKey, validPayload);
    expect(okRes.statusCode).toBe(201);
    const okJson = okRes.json() as { ok: boolean; created: boolean; offer: Record<string, unknown> };
    expect(okJson.ok).toBe(true);
    expect(okJson.created).toBe(true);
    expect(okJson.offer['id']).toBe('off_1001_a');
    expect(okRes.body).not.toContain(validPayload.derivationSecretHex);
    expect(okRes.body).not.toContain('sealedDerivationSecret');
  });

  it('3. enforces pass batch creation, cookie exchange without token leaks, CSRF Origin checks, preview authorization, and expired-pass rejection', async () => {
    let nowMs = 1_797_500_000_000;
    const h = await createTestHarness({ clock: () => nowMs });
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    // Stage 2 offers for bib 1001 and bib 1002
    const inv1 = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
    const offer1 = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_1001_a',
      photographerId: 'ph_1',
      photoCode: '1001-a',
      bibNumber: '1001',
      invoiceRec: inv1,
    });
    expect((await stageOfferHttp(h, apiKey, offer1)).statusCode).toBe(201);

    const inv2 = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
    const offer2 = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_1002_a',
      photographerId: 'ph_1',
      photoCode: '1002-a',
      bibNumber: '1002',
      invoiceRec: inv2,
    });
    expect((await stageOfferHttp(h, apiKey, offer2)).statusCode).toBe(201);

    // Batch create 3 passes with autoLinkOffers=true (3rd pass expires in 10s)
    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        passes: [
          { bibNumber: '1001', runnerLabel: 'Alice' },
          { bibNumber: '1002', runnerLabel: 'Bob' },
          { bibNumber: '1003', runnerLabel: 'Charlie', expiresInSeconds: 10 },
        ],
        autoLinkOffers: true,
      },
    });
    expect(batchRes.statusCode).toBe(201);
    const batchJson = batchRes.json() as {
      passes: Array<{ id: string; bibNumber: string; token: string; claimUrl: string }>;
      linkedOfferCount: number;
    };
    expect(batchJson.passes).toHaveLength(3);
    expect(batchJson.linkedOfferCount).toBe(2);
    expect(batchJson.passes[0]!.claimUrl).toBe(`${ORIGIN}/claim#${batchJson.passes[0]!.token}`);

    // Admin list passes NEVER returns raw tokens
    const listPassesRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_demo/passes',
      headers: { cookie: adminCookie },
    });
    expect(listPassesRes.statusCode).toBe(200);
    for (const p of batchJson.passes) {
      expect(listPassesRes.body).not.toContain(p.token);
    }

    // Exchange pass 1 token -> HttpOnly cookie; token not echoed in response or logs
    const token1 = batchJson.passes[0]!.token;
    const redeem1 = await redeemPassHttp(h, token1);
    expect(redeem1.statusCode).toBe(200);
    expect(redeem1.body).not.toContain(token1);
    const passCookieObj = redeem1.cookies.find((c) => c.name === 'bibdrop_pass_session');
    expect(passCookieObj?.httpOnly).toBe(true);
    expect(passCookieObj?.sameSite).toBe('Lax');
    const pass1Cookie = extractCookieHeader(redeem1.cookies, 'bibdrop_pass_session');
    expect(h.logs.join('\n')).not.toContain(token1);

    // /api/claim/me lists pass 1's offer and omits invoiceRaw / derivationSecret
    const meRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/me',
      headers: { cookie: pass1Cookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.body).not.toContain('invoiceRaw');
    expect(meRes.body).not.toContain('derivationSecret');
    expect(meRes.json().offers).toHaveLength(1);
    expect(meRes.json().offers[0].id).toBe('off_1001_a');

    // Preview allowed for own offer (200 + ETag + 304)
    const ownPrev = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/offers/off_1001_a/preview',
      headers: { cookie: pass1Cookie },
    });
    expect(ownPrev.statusCode).toBe(200);
    expect(ownPrev.rawPayload.equals(offer1.preview)).toBe(true);
    expect(ownPrev.headers['etag']).toBeDefined();

    const cachedPrev = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/offers/off_1001_a/preview',
      headers: { cookie: pass1Cookie, 'if-none-match': String(ownPrev.headers['etag']) },
    });
    expect(cachedPrev.statusCode).toBe(304);

    // Preview forbidden for other pass's offer (403)
    const otherPrev = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/offers/off_1002_a/preview',
      headers: { cookie: pass1Cookie },
    });
    expect(otherPrev.statusCode).toBe(403);

    // CSRF missing / wrong Origin rejected on POST /api/claim (403)
    const noOrigin = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: pass1Cookie },
      payload: { offerId: 'off_1001_a' },
    });
    expect(noOrigin.statusCode).toBe(403);
    expect(noOrigin.json().code).toBe('FORBIDDEN_ORIGIN');

    const evilOrigin = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: pass1Cookie, origin: 'https://evil.example' },
      payload: { offerId: 'off_1001_a' },
    });
    expect(evilOrigin.statusCode).toBe(403);

    // Expired pass rejected with 401
    nowMs += 15_000;
    const expiredRedeem = await redeemPassHttp(h, batchJson.passes[2]!.token);
    expect(expiredRedeem.statusCode).toBe(401);
  });

  it('4 & 5. deduplicates 10 simultaneous claim requests (exactly 1 send_payment), delivers exact plaintext with repeat download, and blocks claiming a 2nd offer with 409', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    const actualFee = 40_000n;
    const invA = fiberStub.registerInvoice();
    const invB = fiberStub.registerInvoice();
    fiberStub.setBehavior(invA.paymentHash, { mode: 'async_success', feeShannons: actualFee, delayMs: 20 });

    const offerA = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_1001_a',
      photographerId: 'ph_1',
      photoCode: '1001-a',
      bibNumber: '1001',
      invoiceRec: invA,
      plaintext: Buffer.from('EXACT-FINISH-LINE-JPEG-PAYLOAD-1001-A-BYTES'),
    });
    const offerB = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_1001_b',
      photographerId: 'ph_1',
      photoCode: '1001-b',
      bibNumber: '1001',
      invoiceRec: invB,
    });
    expect((await stageOfferHttp(h, apiKey, offerA)).statusCode).toBe(201);
    expect((await stageOfferHttp(h, apiKey, offerB)).statusCode).toBe(201);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1001' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    // Fire 10 simultaneous identical POST /api/claim requests
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        h.server.app.inject({
          method: 'POST',
          url: '/api/claim',
          headers: { cookie: passCookie, origin: ORIGIN },
          payload: { offerId: 'off_1001_a' },
        }),
      ),
    );
    for (const r of responses) {
      expect([200, 202]).toContain(r.statusCode);
    }

    await h.server.dispatcher.drain();

    // Exactly ONE send_payment call
    expect(fiberStub.sendPaymentCount).toBe(1);
    expect(fiberStub.sendPaymentCountByHash.get(invA.paymentHash)).toBe(1);

    // Event spent = 1 tCKB + actualFee; reserved = 0; invariant OK
    const summaryRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_demo/summary',
      headers: { cookie: adminCookie },
    });
    const summary = summaryRes.json().summary;
    expect(summary.event.spentShannons).toBe((ONE_CKB + actualFee).toString(10));
    expect(summary.event.reservedShannons).toBe('0');
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Download #1 & #2 return verbatim plaintext; downloadCount = 2; send_payment stays 1
    const dl1 = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: passCookie },
    });
    expect(dl1.statusCode).toBe(200);
    expect(dl1.rawPayload.equals(offerA.plaintext)).toBe(true);
    expect(dl1.headers['content-disposition']).toContain('bib-1001-1001-a.jpg');
    expect(dl1.headers['cache-control']).toBe('private, no-store');

    const dl2 = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: passCookie },
    });
    expect(dl2.statusCode).toBe(200);
    expect(dl2.rawPayload.equals(offerA.plaintext)).toBe(true);

    const statusRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/status',
      headers: { cookie: passCookie },
    });
    expect(statusRes.json().claim.downloadCount).toBe(2);
    expect(statusRes.json().claim.deliveryStatus).toBe('delivered');
    expect(fiberStub.sendPaymentCount).toBe(1);

    // 5. Trying to claim a second different photo with the same pass -> 409, ZERO payment
    const secondClaim = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_1001_b' },
    });
    expect(secondClaim.statusCode).toBe(409);
    expect(secondClaim.json().code).toBe('PASS_ALREADY_CLAIMED_OTHER');
    expect(fiberStub.sendPaymentCount).toBe(1);
  });

  it('6. enforces strict event cap when 2 passes race for the last slot (cap = 2.002 tCKB after 1 already settled)', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    // cap = 2.002 tCKB = 2 * (1 tCKB + 0.001 tCKB)
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 200_200_000n);
    fiberStub.defaultBehavior = { mode: 'immediate_success', feeShannons: 50_000n, delayMs: 10 };

    const offers = ['1001', '1002', '1003'].map((bib) => {
      const inv = fiberStub.registerInvoice();
      return makeOfferPayload({
        eventId: 'evt_demo',
        offerId: `off_${bib}_a`,
        photographerId: 'ph_1',
        photoCode: `${bib}-a`,
        bibNumber: bib,
        invoiceRec: inv,
      });
    });
    for (const o of offers) {
      expect((await stageOfferHttp(h, apiKey, o)).statusCode).toBe(201);
    }

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { startBib: 1001, count: 3, autoLinkOffers: true },
    });
    const tokens = (batchRes.json().passes as Array<{ token: string }>).map((p) => p.token);
    const cookies = await Promise.all(
      tokens.map(async (t) => extractCookieHeader((await redeemPassHttp(h, t)).cookies, 'bibdrop_pass_session')),
    );

    // Settle claim #1 first
    const c1 = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: cookies[0]!, origin: ORIGIN },
      payload: { offerId: 'off_1001_a' },
    });
    expect(c1.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    // Race pass #2 and pass #3 for the last remaining slot
    const [r2, r3] = await Promise.all([
      h.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: cookies[1]!, origin: ORIGIN },
        payload: { offerId: 'off_1002_a' },
      }),
      h.server.app.inject({
        method: 'POST',
        url: '/api/claim',
        headers: { cookie: cookies[2]!, origin: ORIGIN },
        payload: { offerId: 'off_1003_a' },
      }),
    ]);

    const codes = [r2.statusCode, r3.statusCode].sort((a, b) => a - b);
    expect(codes).toEqual([202, 409]);
    const loser = r2.statusCode === 409 ? r2 : r3;
    expect(loser.json().code).toBe('CAP_REACHED');

    await h.server.dispatcher.drain();
    expect(fiberStub.sendPaymentCount).toBe(2);

    const summary = h.repo.getEventSummary('evt_demo');
    expect(summary.claims.succeeded).toBe(2);
    expect(summary.event.reservedShannons + summary.event.spentShannons).toBeLessThanOrEqual(
      summary.event.capShannons,
    );
    expect(summary.reconciliationInvariantOk).toBe(true);
  });

  it('7. recovers lost-response/dropped-connection payment via reconciler get_payment without sending a second payment', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    const actualFee = 25_000n;
    const inv = fiberStub.registerInvoice();
    fiberStub.setBehavior(inv.paymentHash, { mode: 'drop_after_record', feeShannons: actualFee });

    const offer = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_drop_1',
      photographerId: 'ph_1',
      photoCode: '1010-a',
      bibNumber: '1010',
      invoiceRec: inv,
    });
    expect((await stageOfferHttp(h, apiKey, offer)).statusCode).toBe(201);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1010' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    const claimRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_drop_1' },
    });
    expect(claimRes.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    // Claim MUST be unknown_outcome with full reservation HELD (never released!)
    const midClaim = h.repo.getClaimByPaymentHash(inv.paymentHash)!;
    expect(midClaim.payoutStatus).toBe('unknown_outcome');
    expect(midClaim.reservedActiveShannons).toBe(ONE_CKB + MAX_FEE);
    expect(fiberStub.sendPaymentCount).toBe(1);

    // Trigger reconciler via admin endpoint -> recovers preimage via get_payment (NO second send_payment!)
    const recRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/reconcile',
      headers: { cookie: adminCookie, origin: ORIGIN },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().stats.totalRecovered).toBe(1);
    expect(fiberStub.sendPaymentCount).toBe(1);
    expect(fiberStub.getPaymentCountByHash.get(inv.paymentHash)).toBe(1);

    const settledClaim = h.repo.getClaimById(midClaim.id)!;
    expect(settledClaim.payoutStatus).toBe('succeeded');
    expect(settledClaim.deliveryStatus).toBe('unlocked');
    expect(settledClaim.actualFeeShannons).toBe(actualFee);
    expect(settledClaim.reservedActiveShannons).toBe(0n);

    const summary = h.repo.getEventSummary('evt_demo');
    expect(summary.event.spentShannons).toBe(ONE_CKB + actualFee);
    expect(summary.event.reservedShannons).toBe(0n);
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Download succeeds with verbatim bytes
    const dl = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: passCookie },
    });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(offer.plaintext)).toBe(true);
  });

  it('8. handles duplicate send_payment RPC error by falling back to get_payment instead of failing/releasing', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    const inv = fiberStub.registerInvoice();
    fiberStub.setBehavior(inv.paymentHash, { mode: 'duplicate_error', feeShannons: 10_000n });

    const offer = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_dup_1',
      photographerId: 'ph_1',
      photoCode: '1020-a',
      bibNumber: '1020',
      invoiceRec: inv,
    });
    expect((await stageOfferHttp(h, apiKey, offer)).statusCode).toBe(201);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1020' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    const res = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_dup_1' },
    });
    expect(res.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    expect(fiberStub.sendPaymentCount).toBe(1);
    expect(fiberStub.getPaymentCountByHash.get(inv.paymentHash)).toBe(1);

    const claim = h.repo.getClaimByPaymentHash(inv.paymentHash)!;
    expect(claim.payoutStatus).toBe('succeeded');
    expect(claim.deliveryStatus).toBe('unlocked');
    expect(claim.actualFeeShannons).toBe(10_000n);
    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);
  });

  it('9. releases reservation cleanly on terminal Failed payment and allows retry', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    const inv = fiberStub.registerInvoice();
    fiberStub.setBehavior(inv.paymentHash, { mode: 'fail', failedError: 'Temporary route failure' });

    const offer = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_retry_1',
      photographerId: 'ph_1',
      photoCode: '1030-a',
      bibNumber: '1030',
      invoiceRec: inv,
    });
    expect((await stageOfferHttp(h, apiKey, offer)).statusCode).toBe(201);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1030' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    // First attempt -> Failed & reservation released
    const attempt1 = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_retry_1' },
    });
    expect(attempt1.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    const failedSummary = h.repo.getEventSummary('evt_demo');
    expect(failedSummary.event.reservedShannons).toBe(0n);
    expect(failedSummary.event.spentShannons).toBe(0n);
    expect(failedSummary.claims.failed).toBe(1);
    expect(failedSummary.reconciliationInvariantOk).toBe(true);

    // Retry after route recovers -> succeeds cleanly
    fiberStub.setBehavior(inv.paymentHash, { mode: 'immediate_success', feeShannons: 0n });
    const attempt2 = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_retry_1' },
    });
    expect(attempt2.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    const okSummary = h.repo.getEventSummary('evt_demo');
    expect(okSummary.claims.succeeded).toBe(1);
    expect(okSummary.event.spentShannons).toBe(ONE_CKB);
    expect(okSummary.event.reservedShannons).toBe(0n);
    expect(okSummary.reconciliationInvariantOk).toBe(true);
  });

  it('10. flags corrupted ciphertext on disk as needs_repair without double charge, rejects invalid repair (400), and unlocks after valid re-encrypted repair (200)', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    const inv = fiberStub.registerInvoice();
    fiberStub.setBehavior(inv.paymentHash, { mode: 'immediate_success', feeShannons: 0n });

    const originalPlaintext = Buffer.from('AUTHENTIC-FINISH-PHOTO-1040-ORIGINAL-BYTES');
    const offer = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_corrupt_1',
      photographerId: 'ph_1',
      photoCode: '1040-a',
      bibNumber: '1040',
      invoiceRec: inv,
      plaintext: originalPlaintext,
    });
    expect((await stageOfferHttp(h, apiKey, offer)).statusCode).toBe(201);

    // Corrupt the encrypted blob on disk before claim settles
    const storedOffer = h.repo.getOfferById('off_corrupt_1')!;
    const absEncPath = h.blobStore.resolveSafe(storedOffer.encryptedRelPath);
    const corrupted = Buffer.from(offer.encrypted.ciphertextWithTag);
    corrupted[0] = (corrupted[0]! ^ 0xff) & 0xff;
    writeFileSync(absEncPath, corrupted);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1040' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    const claimRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_corrupt_1' },
    });
    expect(claimRes.statusCode).toBe(202);
    await h.server.dispatcher.drain();

    // Claim settled ONCE (payoutStatus=succeeded) and flagged needs_repair
    const flaggedClaim = h.repo.getClaimByPaymentHash(inv.paymentHash)!;
    expect(flaggedClaim.payoutStatus).toBe('succeeded');
    expect(flaggedClaim.deliveryStatus).toBe('needs_repair');
    expect(fiberStub.sendPaymentCount).toBe(1);

    // Runner download returns 503 DELIVERY_NEEDS_REPAIR
    const dlBlocked = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: passCookie },
    });
    expect(dlBlocked.statusCode).toBe(503);
    expect(dlBlocked.json().code).toBe('DELIVERY_NEEDS_REPAIR');

    // Seller repair with wrong preimage-encrypted ciphertext -> rejected with 400 (keeps needs_repair)
    const wrongInv = fiberStub.registerInvoice({ paymentHashOverride: inv.paymentHash });
    expect(verifyPreimageMatchesHash(wrongInv.preimageHex, inv.paymentHash)).toBe(false);
    const badRepair = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_corrupt_1',
      photographerId: 'ph_1',
      photoCode: '1040-a',
      bibNumber: '1040',
      invoiceRec: wrongInv,
      plaintext: originalPlaintext,
    });
    const badMp = buildMultipartBody({
      metadata: badRepair.metadata,
      ciphertext: badRepair.encrypted.ciphertextWithTag,
      preview: badRepair.preview,
    });
    const badRepairRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/seller/offers/off_corrupt_1/repair',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': badMp.contentType,
      },
      payload: badMp.payload,
    });
    expect(badRepairRes.statusCode).toBe(400);
    expect(badRepairRes.json().code).toBe('REPAIR_DECRYPTION_FAILED');

    // Seller repair with valid re-encrypted ciphertext using the SAME preimage -> 200
    const goodRepair = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_corrupt_1',
      photographerId: 'ph_1',
      photoCode: '1040-a',
      bibNumber: '1040',
      invoiceRec: inv,
      plaintext: originalPlaintext,
    });
    const goodMp = buildMultipartBody({
      metadata: goodRepair.metadata,
      ciphertext: goodRepair.encrypted.ciphertextWithTag,
      preview: goodRepair.preview,
    });
    const goodRepairRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/seller/offers/off_corrupt_1/repair',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': goodMp.contentType,
      },
      payload: goodMp.payload,
    });
    expect(goodRepairRes.statusCode).toBe(200);
    expect(goodRepairRes.json().repaired).toBe(true);
    expect(fiberStub.sendPaymentCount).toBe(1);

    // Download now succeeds with verbatim plaintext and ZERO second payment
    const dlOk = await h.server.app.inject({
      method: 'GET',
      url: '/api/claim/download',
      headers: { cookie: passCookie },
    });
    expect(dlOk.statusCode).toBe(200);
    expect(dlOk.rawPayload.equals(originalPlaintext)).toBe(true);
    expect(fiberStub.sendPaymentCount).toBe(1);
    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);
  });

  it('11. streams RFC-4180 ledger CSV with formula-injection neutralization and verified invariants', async () => {
    const h = await createTestHarness();
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(
      h,
      adminCookie,
      500_000_000n,
      '=HYPERLINK("http://evil.example","click")',
    );

    const inv = fiberStub.registerInvoice();
    fiberStub.setBehavior(inv.paymentHash, { mode: 'immediate_success', feeShannons: 10_000n });
    const offer = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_csv_1',
      photographerId: 'ph_1',
      photoCode: '1050-a',
      bibNumber: '1050',
      invoiceRec: inv,
    });
    expect((await stageOfferHttp(h, apiKey, offer)).statusCode).toBe(201);

    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '1050' }], autoLinkOffers: true },
    });
    const token = batchRes.json().passes[0].token as string;
    const passCookie = extractCookieHeader((await redeemPassHttp(h, token)).cookies, 'bibdrop_pass_session');

    expect(
      (
        await h.server.app.inject({
          method: 'POST',
          url: '/api/claim',
          headers: { cookie: passCookie, origin: ORIGIN },
          payload: { offerId: 'off_csv_1' },
        })
      ).statusCode,
    ).toBe(202);
    await h.server.dispatcher.drain();

    const csvRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_demo/ledger.csv',
      headers: { cookie: adminCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['content-disposition']).toContain('ledger-city-10k-2026.csv');

    const lines = csvRes.body.trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'id,event_id,claim_id,entry_type,delta_cap_shannons,delta_reserved_shannons,delta_spent_shannons,payment_hash,note,created_at_ms',
    );
    // cap_set, reserve, settle, fee_refund = 4 rows + 1 header = 5 lines
    expect(lines).toHaveLength(5);
    // Formula injection neutralized with leading apostrophe inside CSV quotes
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
    // Negative delta_reserved_shannons preserved cleanly as signed integer
    expect(lines[3]).toContain(',-100010000,100010000,');

    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);
  });

  it('12. handles a 200-runner concurrent burst under a 25-claim cap with bounded concurrency and intact ledger invariants', async () => {
    const MAX_CONCURRENT = 6;
    const CAP_CLAIMS = 25;
    const RUNNER_COUNT = 200;

    const h = await createTestHarness({ maxConcurrentPayments: MAX_CONCURRENT });
    const adminCookie = await loginAdmin(h);
    const capShannons = BigInt(CAP_CLAIMS) * (ONE_CKB + MAX_FEE);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, capShannons);

    fiberStub.defaultBehavior = { mode: 'immediate_success', feeShannons: 10_000n, delayMs: 8 };

    // Stage 200 offers directly via repo + blobStore for fast setup (HTTP staging already verified in #2/#4/#10)
    const nowMs = Date.now();
    const offerIds: string[] = [];
    for (let i = 0; i < RUNNER_COUNT; i += 1) {
      const bib = String(2000 + i);
      const offerId = `off_burst_${bib}`;
      offerIds.push(offerId);
      const inv = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
      const payload = makeOfferPayload({
        eventId: 'evt_demo',
        offerId,
        photographerId: 'ph_1',
        photoCode: `${bib}-a`,
        bibNumber: bib,
        invoiceRec: inv,
        plaintext: Buffer.from(`BURST-PHOTO-${bib}`),
        preview: Buffer.from(`BURST-PREV-${bib}`),
      });
      const encPath = h.blobStore.buildUniqueRelPath({
        eventId: 'evt_demo',
        kind: 'enc',
        offerId,
        ext: 'bin',
      });
      const prePath = h.blobStore.buildUniqueRelPath({
        eventId: 'evt_demo',
        kind: 'pre',
        offerId,
        ext: 'webp',
      });
      await h.blobStore.writeAtomic(encPath, payload.encrypted.ciphertextWithTag);
      await h.blobStore.writeAtomic(prePath, payload.preview);

      const { sealSecret } = await import('@bibdrop/shared');
      h.repo.stageOffer({
        offerId,
        eventId: 'evt_demo',
        photographerId: 'ph_1',
        photoCode: `${bib}-a`,
        title: `Burst ${bib}`,
        mimeType: 'image/jpeg',
        width: 1200,
        height: 800,
        plaintextBytes: payload.encrypted.plaintextBytes,
        ciphertextBytes: payload.encrypted.ciphertextBytes,
        ciphertextSha256: payload.encrypted.ciphertextSha256Hex,
        ivHex: payload.encrypted.ivHex,
        authTagHex: payload.encrypted.authTagHex,
        sealedDerivationSecret: sealSecret(payload.derivationSecretHex, SEAL_KEY, `offer:${offerId}`),
        encryptedRelPath: encPath,
        previewRelPath: prePath,
        previewMimeType: 'image/webp',
        priceShannons: ONE_CKB,
        paymentHash: inv.paymentHash,
        invoiceRaw: inv.raw,
        invoiceExpiresAtMs: nowMs + 7_200_000,
        bibNumber: bib,
        nowMs,
      });
    }

    // Batch create 200 passes via HTTP endpoint with autoLinkOffers=true
    const batchRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { startBib: 2000, count: RUNNER_COUNT, autoLinkOffers: true },
    });
    expect(batchRes.statusCode).toBe(201);
    const passes = batchRes.json().passes as Array<{ id: string; bibNumber: string; token: string }>;
    expect(passes).toHaveLength(RUNNER_COUNT);
    expect(batchRes.json().linkedOfferCount).toBe(RUNNER_COUNT);

    // Exchange all 200 tokens for session cookies
    const passCookies = await Promise.all(
      passes.map(async (p) => {
        const res = await redeemPassHttp(h, p.token);
        expect(res.statusCode).toBe(200);
        return extractCookieHeader(res.cookies, 'bibdrop_pass_session');
      }),
    );

    // Fire 200 simultaneous POST /api/claim requests!
    const burstStartMs = performance.now();
    const claimResponses = await Promise.all(
      passes.map((_p, idx) =>
        h.server.app.inject({
          method: 'POST',
          url: '/api/claim',
          headers: { cookie: passCookies[idx]!, origin: ORIGIN },
          payload: { offerId: offerIds[idx]! },
        }),
      ),
    );
    await h.server.dispatcher.drain();
    const burstDurationMs = performance.now() - burstStartMs;

    const accepted = claimResponses.filter((r) => r.statusCode === 202);
    const rejected = claimResponses.filter((r) => r.statusCode === 409);

    expect(accepted).toHaveLength(CAP_CLAIMS);
    expect(rejected).toHaveLength(RUNNER_COUNT - CAP_CLAIMS);
    for (const r of rejected) {
      expect(r.json().code).toBe('CAP_REACHED');
    }

    expect(fiberStub.sendPaymentCount).toBe(CAP_CLAIMS);
    expect(fiberStub.maxConcurrentSendPayments).toBeLessThanOrEqual(MAX_CONCURRENT);
    expect(h.server.dispatcher.getStats().maxConcurrentObserved).toBeLessThanOrEqual(MAX_CONCURRENT);

    const summary = h.repo.getEventSummary('evt_demo');
    expect(summary.claims.succeeded).toBe(CAP_CLAIMS);
    expect(summary.claims.unlocked).toBe(CAP_CLAIMS);
    expect(summary.event.reservedShannons).toBe(0n);
    expect(summary.event.spentShannons).toBe(BigInt(CAP_CLAIMS) * (ONE_CKB + 10_000n));
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Log timing for report visibility
    expect(burstDurationMs).toBeGreaterThan(0);
    // eslint-disable-next-line no-console
    console.log(
      `[200-runner burst] cap=${CAP_CLAIMS} maxConcurrent=${MAX_CONCURRENT} observedMaxInFlight=${fiberStub.maxConcurrentSendPayments} durationMs=${burstDurationMs.toFixed(1)}`,
    );

    // Sanity check seller API key still unused/unleaked in logs
    expect(h.logs.join('\n')).not.toContain(apiKey);
  }, 30_000);

  it('13. covers SSE live claim updates, admin lifecycle (patch/revoke/reissue/setPassOffers/offers/claims/ledger/preview), and reconciler safety (expired lease/inflight not-found holds unknown_outcome & cap, late Success settles once, definitive Failed releases)', async () => {
    let nowMs = 1_797_600_000_000;
    const h = await createTestHarness({ clock: () => nowMs });
    const adminCookie = await loginAdmin(h);
    const { apiKey } = await setupEventAndPhotographer(h, adminCookie, 500_000_000n);

    // Stage 2 offers
    const inv1 = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
    const inv2 = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
    const o1 = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_sse_1',
      photographerId: 'ph_1',
      photoCode: '3001-a',
      bibNumber: '3001',
      invoiceRec: inv1,
    });
    const o2 = makeOfferPayload({
      eventId: 'evt_demo',
      offerId: 'off_sse_2',
      photographerId: 'ph_1',
      photoCode: '3002-a',
      bibNumber: '3002',
      invoiceRec: inv2,
    });
    expect((await stageOfferHttp(h, apiKey, o1)).statusCode).toBe(201);
    expect((await stageOfferHttp(h, apiKey, o2)).statusCode).toBe(201);

    // Seller paginated offers list works and rejects wrong eventId
    const sellerOffers = await h.server.app.inject({
      method: 'GET',
      url: '/api/seller/events/evt_demo/offers?page=1&limit=10',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(sellerOffers.statusCode).toBe(200);
    expect(sellerOffers.json().total).toBe(2);

    const wrongEventOffers = await h.server.app.inject({
      method: 'GET',
      url: '/api/seller/events/evt_other/offers',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(wrongEventOffers.statusCode).toBe(403);

    // Admin PATCH event, list events, get event, offers, preview, claims, ledger
    const patchRes = await h.server.app.inject({
      method: 'PATCH',
      url: '/api/admin/events/evt_demo',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { capShannons: '600000000', sponsorNote: 'Updated sponsor note' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().event.capShannons).toBe('600000000');

    const adminPreview = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/offers/off_sse_1/preview',
      headers: { cookie: adminCookie },
    });
    expect(adminPreview.statusCode).toBe(200);
    expect(adminPreview.rawPayload.equals(o1.preview)).toBe(true);

    // Create pass, test PUT /offers, reissue, and revoke
    const batch = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { passes: [{ bibNumber: '3001' }] },
    });
    const pass1Id = batch.json().passes[0].id as string;
    const pass1Token = batch.json().passes[0].token as string;

    const assignRes = await h.server.app.inject({
      method: 'PUT',
      url: `/api/admin/passes/${pass1Id}/offers`,
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { offerIds: ['off_sse_1', 'off_sse_2'] },
    });
    expect(assignRes.statusCode).toBe(200);
    expect(assignRes.json().offers).toHaveLength(2);

    // GET /api/admin/passes/:passId/offers returns existing linked offers (prevents modal wipe)
    const getAssignedRes = await h.server.app.inject({
      method: 'GET',
      url: `/api/admin/passes/${pass1Id}/offers`,
      headers: { cookie: adminCookie },
    });
    expect(getAssignedRes.statusCode).toBe(200);
    expect(getAssignedRes.json().offers.map((o: { id: string }) => o.id)).toEqual([
      'off_sse_1',
      'off_sse_2',
    ]);

    // Offers search matches payment_hash
    const hashSearchRes = await h.server.app.inject({
      method: 'GET',
      url: `/api/admin/events/evt_demo/offers?search=${encodeURIComponent(inv1.paymentHash.slice(0, 18))}`,
      headers: { cookie: adminCookie },
    });
    expect(hashSearchRes.statusCode).toBe(200);
    expect(hashSearchRes.json().items.some((o: { id: string }) => o.id === 'off_sse_1')).toBe(true);

    // Reissue pass1 -> old token revoked, new token gets copied offers
    const reissueRes = await h.server.app.inject({
      method: 'POST',
      url: `/api/admin/passes/${pass1Id}/reissue`,
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: { expiresInSeconds: 3600 },
    });
    expect(reissueRes.statusCode).toBe(201);
    const newPassToken = reissueRes.json().token as string;
    expect(reissueRes.json().copiedOfferCount).toBe(2);

    // Shared race-venue NAT IP resilience: even after failed scans exhaust failed-attempt limit (429),
    // a legitimate runner on the same IP still redeems cleanly (200).
    for (let i = 0; i < 31; i += 1) {
      await redeemPassHttp(h, pass1Token);
    }
    expect((await redeemPassHttp(h, pass1Token)).statusCode).toBe(429);
    const redeemed = await redeemPassHttp(h, newPassToken);
    expect(redeemed.statusCode).toBe(200);
    const passCookie = extractCookieHeader(redeemed.cookies, 'bibdrop_pass_session');

    // Start real HTTP listener briefly to verify live SSE stream delivery & clean unsubscribe
    await h.server.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = h.server.app.server.address() as AddressInfo;
    const sseController = new AbortController();
    const ssePromise = fetch(`http://127.0.0.1:${addr.port}/api/claim/events`, {
      headers: { cookie: passCookie },
      signal: sseController.signal,
    });
    const sseRes = await ssePromise;
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    const readUntil = async (predicate: (text: string) => boolean): Promise<string> => {
      const deadline = Date.now() + 5000;
      while (!predicate(sseBuffer)) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for SSE chunk. Got: ${sseBuffer}`);
        }
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        sseBuffer += decoder.decode(chunk.value, { stream: true });
      }
      return sseBuffer;
    };

    // Initial snapshot has claim: null
    await readUntil((t) => t.includes('"claim":null'));
    expect(h.server.eventBus.subscriberCount()).toBe(1);

    // Trigger claim -> SSE stream receives live settled update with downloadUrl
    fiberStub.setBehavior(inv1.paymentHash, { mode: 'async_success', feeShannons: 0n, delayMs: 20 });
    const claimRes = await h.server.app.inject({
      method: 'POST',
      url: '/api/claim',
      headers: { cookie: passCookie, origin: ORIGIN },
      payload: { offerId: 'off_sse_1' },
    });
    expect(claimRes.statusCode).toBe(202);

    await readUntil((t) => t.includes('"payoutStatus":"succeeded"') && t.includes('"/api/claim/download"'));
    sseController.abort();
    await reader.cancel().catch(() => undefined);

    // Wait briefly for socket close cleanup
    await new Promise((r) => setTimeout(r, 50));
    expect(h.server.eventBus.subscriberCount()).toBe(0);

    // Claims list joins bibNumber and photoCode directly (no 200-row UI lookup truncation at 5,000+ scale)
    const claimsListRes = await h.server.app.inject({
      method: 'GET',
      url: '/api/admin/events/evt_demo/claims?search=3001-a',
      headers: { cookie: adminCookie },
    });
    expect(claimsListRes.statusCode).toBe(200);
    expect(claimsListRes.json().items).toHaveLength(1);
    expect(claimsListRes.json().items[0].bibNumber).toBe('3001');
    expect(claimsListRes.json().items[0].photoCode).toBe('3001-a');

    // Verify reconciler NEVER releases reserved budget on an expired dispatch lease +
    // single "payment not found" response (lease expiry is an application timer, not proof
    // Fiber will never settle). Reservation stays held in `unknown_outcome` for operator review,
    // blocks another pass from overspending the cap, and settles once if Fiber later reports
    // Success on the original payment hash without sending a second payment.
    const inv3 = fiberStub.registerInvoice({ timestampMs: nowMs, expirySeconds: 7200 });
    const stage3 = await stageOfferHttp(
      h,
      apiKey,
      makeOfferPayload({
        eventId: 'evt_demo',
        offerId: 'off_sse_3',
        photographerId: 'ph_1',
        bibNumber: '3003',
        photoCode: '3003-a',
        invoiceRec: inv3,
      }),
    );
    expect(stage3.statusCode).toBe(201);

    const batch2 = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/events/evt_demo/passes/batch',
      headers: { cookie: adminCookie, origin: ORIGIN },
      payload: {
        passes: [
          { bibNumber: '3002', offerIds: ['off_sse_2'] },
          { bibNumber: '3003', offerIds: ['off_sse_3'] },
        ],
      },
    });
    const pass2Id = batch2.json().passes[0].id as string;
    const pass3Id = batch2.json().passes[1].id as string;

    // Tighten event cap to exactly 2 claims total (inv1 already spent 1 tCKB; 1 slot left)
    // so we prove holding the reservation blocks pass3 (with its own distinct offer) on CAP_REACHED.
    const preCapSummary = h.repo.getEventSummary('evt_demo');
    const twoClaimCap = preCapSummary.event.spentShannons + ONE_CKB + MAX_FEE;
    h.repo.updateEvent('evt_demo', { capShannons: twoClaimCap, nowMs });

    const reserved = h.repo.reserveClaim({
      eventId: 'evt_demo',
      passId: pass2Id,
      offerId: 'off_sse_2',
      minInvoiceRemainingSeconds: 60,
      nowMs,
    });
    const leased = h.repo.claimNextForDispatch({
      workerId: 'crashed-worker',
      limit: 1,
      leaseMs: 1000,
      nowMs,
    });
    expect(leased).toHaveLength(1);
    expect(leased[0]!.id).toBe(reserved.claim.id);

    const sendCallsBeforeExpiredSweep = fiberStub.sendPaymentCount;

    // Advance clock past lease expiry; Fiber has NO session yet -> MUST hold in `unknown_outcome`, NOT release!
    nowMs += 5000;
    await h.server.reconciler.runOnce();
    const afterExpired = h.repo.getClaimById(reserved.claim.id)!;
    expect(afterExpired.payoutStatus).toBe('unknown_outcome');
    expect(afterExpired.reservedActiveShannons).toBe(ONE_CKB + MAX_FEE);
    expect(afterExpired.fiberFailedError).toContain('holding reservation for operator review');
    expect(fiberStub.sendPaymentCount).toBe(sendCallsBeforeExpiredSweep);
    expect(h.server.reconciler.getStats().lastError).toContain('holding reservation for operator review');
    const unknownCountAfterFirstSweep = h.server.reconciler.getStats().totalUnknown;
    // Re-running sweep on the same stuck claim MUST NOT inflate totalUnknown counter
    await h.server.reconciler.runOnce();
    expect(h.server.reconciler.getStats().totalUnknown).toBe(unknownCountAfterFirstSweep);
    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);

    // Another pass with a distinct offer racing for the last slot MUST be blocked specifically by the sponsor cap!
    expect(() =>
      h.repo.reserveClaim({
        eventId: 'evt_demo',
        passId: pass3Id,
        offerId: 'off_sse_3',
        minInvoiceRemainingSeconds: 60,
        nowMs,
      }),
    ).toThrow(/Sponsor event budget cap reached/i);

    // Simulate late settlement arriving on Fiber for the ORIGINAL payment hash (no second send_payment!)
    fiberStub.seedPayment({
      payment_hash: inv2.paymentHash,
      payment_preimage: inv2.preimageHex,
      status: 'Success',
      fee: '0x0',
      failed_error: null,
      created_at: bigintToHexQuantity(BigInt(nowMs)),
      last_updated_at: bigintToHexQuantity(BigInt(nowMs)),
      custom_records: null,
    });

    await h.server.reconciler.runOnce();
    const afterLateSettlement = h.repo.getClaimById(reserved.claim.id)!;
    expect(afterLateSettlement.payoutStatus).toBe('succeeded');
    expect(afterLateSettlement.deliveryStatus).toBe('unlocked');
    expect(afterLateSettlement.reservedActiveShannons).toBe(0n);
    expect(afterLateSettlement.feeReconciled).toBe(true);
    expect(fiberStub.sendPaymentCount).toBe(sendCallsBeforeExpiredSweep);
    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);

    // Now test inflight not-found -> holds `unknown_outcome`, then definitive `Failed` -> releases budget cleanly.
    h.repo.updateEvent('evt_demo', {
      capShannons: h.repo.getEventSummary('evt_demo').event.spentShannons + ONE_CKB + MAX_FEE,
      nowMs,
    });
    const reserved3 = h.repo.reserveClaim({
      eventId: 'evt_demo',
      passId: pass3Id,
      offerId: 'off_sse_3',
      minInvoiceRemainingSeconds: 60,
      nowMs,
    });
    h.repo.claimNextForDispatch({ workerId: 'w2', limit: 1, leaseMs: 1000, nowMs });
    h.repo.markClaimInflight(reserved3.claim.id, nowMs);
    await h.server.reconciler.runOnce();
    const afterInflightMissing = h.repo.getClaimById(reserved3.claim.id)!;
    expect(afterInflightMissing.payoutStatus).toBe('unknown_outcome');
    expect(afterInflightMissing.reservedActiveShannons).toBe(ONE_CKB + MAX_FEE);
    expect(h.server.reconciler.getStats().lastError).toContain('Payment session not found');

    // Definitive Fiber `Failed` releases reservation cleanly
    fiberStub.seedPayment({
      payment_hash: inv3.paymentHash,
      payment_preimage: null,
      status: 'Failed',
      fee: '0x0',
      failed_error: 'No route to destination',
      created_at: bigintToHexQuantity(BigInt(nowMs)),
      last_updated_at: bigintToHexQuantity(BigInt(nowMs)),
      custom_records: null,
    });
    await h.server.reconciler.runOnce();
    const afterConfirmedFail = h.repo.getClaimById(reserved3.claim.id)!;
    expect(afterConfirmedFail.payoutStatus).toBe('failed');
    expect(afterConfirmedFail.reservedActiveShannons).toBe(0n);
    expect(afterConfirmedFail.feeReconciled).toBe(true);
    expect(h.repo.getEventSummary('evt_demo').reconciliationInvariantOk).toBe(true);

    // Delete pass session & admin logout
    const passLogout = await h.server.app.inject({
      method: 'DELETE',
      url: '/api/passes/session',
      headers: { cookie: passCookie, origin: ORIGIN },
    });
    expect(passLogout.statusCode).toBe(204);
    expect(
      (await h.server.app.inject({ method: 'GET', url: '/api/claim/me', headers: { cookie: passCookie } }))
        .statusCode,
    ).toBe(401);

    const adminLogout = await h.server.app.inject({
      method: 'POST',
      url: '/api/admin/auth/logout',
      headers: { cookie: adminCookie, origin: ORIGIN },
    });
    expect(adminLogout.statusCode).toBe(204);
    expect(
      (await h.server.app.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie: adminCookie } }))
        .statusCode,
    ).toBe(401);
  });
});
