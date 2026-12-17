import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type {
  FiberChannel,
  GetInvoiceResult,
  ListChannelsResult,
  ListPeersResult,
  NodeInfoResult,
  RpcCallOptions,
} from '@bibdrop/api/fiber';
import {
  isChannelReady,
  isFiberRpcError,
  isFiberTransportError,
} from '@bibdrop/api/fiber';
import {
  type FiberInvoiceStatus,
  type Logger,
  UnauthorizedError,
  ValidationError,
  bibNumberSchema,
  buildPaginationMeta,
  createLogger,
  decimalStringToShannons,
  hexQuantityToBigInt,
  idSchema,
  isAppError,
  maskHex,
  parseCkbToShannons,
  randomBytes32Hex,
  sha256Hex,
} from '@bibdrop/shared';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MAX_SQLITE_INT, type SellerConfig } from './config.js';
import {
  type SellerInvoiceFiberClient,
  packAndStagePhoto,
  repairStagedOffer,
  validatePhotoCode,
} from './pack.js';
import { type SponsorStageClient, SponsorStageError } from './stage-client.js';
import { type SellerOfferPublic, type SellerStore, toPublicSellerOffer } from './store.js';

export const SELLER_SESSION_COOKIE = 'bibdrop_seller_session';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_ACTIVE_SESSIONS = 1_000;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 20;
const MAX_RATE_LIMIT_ENTRIES = 2_000;
const INVOICE_POLL_CONCURRENCY = 8;
const MAX_INVOICE_CACHE_ENTRIES = 10_000;
const TERMINAL_INVOICE_CACHE_TTL_MS = 10 * 60_000; // 10 min for immutable Paid/Cancelled/Expired invoices
const TERMINAL_INVOICE_STATUSES: ReadonlySet<LiveInvoiceStatus> = new Set([
  'Paid',
  'Cancelled',
  'Expired',
]);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type LiveInvoiceStatus = FiberInvoiceStatus | 'Unknown';

export interface GalleryFiberClient extends SellerInvoiceFiberClient {
  nodeInfo(options?: RpcCallOptions): Promise<NodeInfoResult>;
  getInvoice(paymentHash: string, options?: RpcCallOptions): Promise<GetInvoiceResult>;
  listChannels(params?: undefined, options?: RpcCallOptions): Promise<ListChannelsResult>;
  listPeers(options?: RpcCallOptions): Promise<ListPeersResult>;
}

export interface CreateGalleryServerDeps {
  config: SellerConfig;
  store: SellerStore;
  fiberClient: GalleryFiberClient;
  stageClient: SponsorStageClient;
  logger?: Logger;
  now?: () => number;
  /** When true, closes `store` inside Fastify's `onClose` hook (default: `false`). */
  closeStoreOnClose?: boolean;
}

export interface GallerySummaryResponse {
  totalOffers: number;
  stagedRemote: number;
  openCount: number;
  receivedCount: number;
  paidCount: number;
  cancelledCount: number;
  expiredCount: number;
  unknownCount: number;
  totalEarnedShannons: string;
  fiberReachable: boolean;
}

export interface GalleryOfferItem extends SellerOfferPublic {
  invoiceStatus: LiveInvoiceStatus;
}

interface SessionEntry {
  createdAtMs: number;
  expiresAtMs: number;
}

interface RateBucket {
  count: number;
  resetAtMs: number;
}

interface CachedInvoiceStatus {
  status: LiveInvoiceStatus;
  reachable: boolean;
  expiresAtMs: number;
}

type AuthResult =
  | { authenticated: true; method: 'bearer' }
  | { authenticated: true; method: 'cookie'; expiresAtMs: number }
  | { authenticated: false };

function timingSafeTokenEqual(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function parseBearerHeader(header: string | undefined): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    return null;
  }
  return match[1].trim();
}

function extractRequestOrigin(header: string | undefined): string | null {
  if (typeof header !== 'string' || header.trim().length === 0) {
    return null;
  }
  try {
    const parsed = new URL(header.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getSelfOrigin(request: FastifyRequest): string | null {
  const host = request.headers.host;
  if (typeof host !== 'string' || host.trim().length === 0) {
    return null;
  }
  const proto = request.protocol === 'https' ? 'https' : 'http';
  return extractRequestOrigin(`${proto}://${host}`);
}

function isAllowedOrigin(
  origin: string | null,
  allowedOrigins: ReadonlySet<string>,
  selfOrigin: string | null,
): boolean {
  if (origin === null) {
    return false;
  }
  return allowedOrigins.has(origin) || (selfOrigin !== null && origin === selfOrigin);
}

class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
    private readonly maxEntries: number,
  ) {}

  check(key: string, nowMs: number): { allowed: boolean; retryAfterSeconds: number } {
    this.prune(nowMs);
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAtMs <= nowMs) {
      this.buckets.set(key, { count: 1, resetAtMs: nowMs + this.windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (existing.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000)),
      };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(nowMs: number): void {
    if (this.buckets.size < this.maxEntries / 2) {
      return;
    }
    for (const [k, v] of this.buckets.entries()) {
      if (v.resetAtMs <= nowMs) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size >= this.maxEntries) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.buckets.delete(oldest);
    }
  }
}

class SessionStore {
  private readonly sessions = new Map<string, SessionEntry>();

  create(nowMs: number): { token: string; expiresAtMs: number } {
    this.prune(nowMs);
    const token = randomBytes32Hex();
    const hash = sha256Hex(token);
    const expiresAtMs = nowMs + SESSION_TTL_MS;
    this.sessions.set(hash, { createdAtMs: nowMs, expiresAtMs });
    return { token, expiresAtMs };
  }

  get(rawToken: string, nowMs: number): SessionEntry | null {
    if (rawToken.length === 0) {
      return null;
    }
    const hash = sha256Hex(rawToken);
    const entry = this.sessions.get(hash);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= nowMs) {
      this.sessions.delete(hash);
      return null;
    }
    return entry;
  }

  delete(rawToken: string): void {
    if (rawToken.length === 0) {
      return;
    }
    this.sessions.delete(sha256Hex(rawToken));
  }

  clear(): void {
    this.sessions.clear();
  }

  private prune(nowMs: number): void {
    for (const [k, v] of this.sessions.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.sessions.delete(k);
      }
    }
    while (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.sessions.delete(oldest);
    }
  }
}

class InvoiceStatusCache {
  private readonly cache = new Map<string, CachedInvoiceStatus>();
  private readonly inFlight = new Map<string, Promise<CachedInvoiceStatus>>();

  constructor(
    private readonly fiberClient: GalleryFiberClient,
    private readonly ttlMs: number,
    private readonly rpcTimeoutMs: number,
    private readonly now: () => number,
  ) {}

  private evictIfNeeded(nowMs: number): void {
    if (this.cache.size < MAX_INVOICE_CACHE_ENTRIES) {
      return;
    }
    for (const [k, v] of this.cache.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.cache.delete(k);
      }
    }
    while (this.cache.size >= MAX_INVOICE_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.cache.delete(oldest);
    }
  }

  private async fetchOne(paymentHash: string): Promise<CachedInvoiceStatus> {
    const existing = this.inFlight.get(paymentHash);
    if (existing) {
      return existing;
    }
    const promise = (async (): Promise<CachedInvoiceStatus> => {
      const pollTimeout = Math.min(this.rpcTimeoutMs, 5_000);
      try {
        const res = await this.fiberClient.getInvoice(paymentHash, { timeoutMs: pollTimeout });
        const status: LiveInvoiceStatus =
          res.status === 'Open' ||
          res.status === 'Received' ||
          res.status === 'Paid' ||
          res.status === 'Cancelled' ||
          res.status === 'Expired'
            ? res.status
            : 'Unknown';
        const ttlForStatus = TERMINAL_INVOICE_STATUSES.has(status)
          ? Math.max(this.ttlMs, TERMINAL_INVOICE_CACHE_TTL_MS)
          : this.ttlMs;
        const entry: CachedInvoiceStatus = {
          status,
          reachable: true,
          expiresAtMs: this.now() + ttlForStatus,
        };
        if (this.ttlMs > 0) {
          this.evictIfNeeded(this.now());
          this.cache.set(paymentHash, entry);
        }
        return entry;
      } catch (err) {
        if (isFiberRpcError(err)) {
          // Node answered (e.g. "invoice not found"): node is reachable, invoice status is Unknown.
          const entry: CachedInvoiceStatus = {
            status: 'Unknown',
            reachable: true,
            expiresAtMs: this.now() + this.ttlMs,
          };
          if (this.ttlMs > 0) {
            this.evictIfNeeded(this.now());
            this.cache.set(paymentHash, entry);
          }
          return entry;
        }
        if (isFiberTransportError(err) || err instanceof Error) {
          const entry: CachedInvoiceStatus = {
            status: 'Unknown',
            reachable: false,
            expiresAtMs: this.now() + Math.min(this.ttlMs, 1_000),
          };
          return entry;
        }
        return {
          status: 'Unknown',
          reachable: false,
          expiresAtMs: this.now(),
        };
      } finally {
        this.inFlight.delete(paymentHash);
      }
    })();

    this.inFlight.set(paymentHash, promise);
    return promise;
  }

  async getStatuses(
    paymentHashes: readonly string[],
    options: { refresh?: boolean; concurrency?: number } = {},
  ): Promise<{ statuses: Map<string, LiveInvoiceStatus>; fiberReachable: boolean }> {
    const unique = Array.from(new Set(paymentHashes));
    const statuses = new Map<string, LiveInvoiceStatus>();
    const nowMs = this.now();
    const refresh = options.refresh === true;

    if (unique.length === 0) {
      try {
        await this.fiberClient.nodeInfo({ timeoutMs: Math.min(this.rpcTimeoutMs, 3_000) });
        return { statuses, fiberReachable: true };
      } catch {
        return { statuses, fiberReachable: false };
      }
    }

    const toFetch: string[] = [];
    let anyReachable = false;
    let anyUnreachable = false;

    for (const hash of unique) {
      if (!refresh && this.ttlMs > 0) {
        const cached = this.cache.get(hash);
        if (cached && cached.expiresAtMs > nowMs) {
          statuses.set(hash, cached.status);
          if (cached.reachable) {
            anyReachable = true;
          } else {
            anyUnreachable = true;
          }
          continue;
        }
      }
      toFetch.push(hash);
    }

    const concurrency = Math.max(1, options.concurrency ?? INVOICE_POLL_CONCURRENCY);
    let nextIdx = 0;
    let consecutiveTransportFailures = 0;
    let circuitOpen = false;

    const workerCount = Math.min(concurrency, toFetch.length);
    const workers: Promise<void>[] = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (true) {
            const idx = nextIdx++;
            if (idx >= toFetch.length) {
              return;
            }
            const hash = toFetch[idx]!;
            if (circuitOpen) {
              statuses.set(hash, 'Unknown');
              anyUnreachable = true;
              continue;
            }
            const entry = await this.fetchOne(hash);
            statuses.set(hash, entry.status);
            if (entry.reachable) {
              anyReachable = true;
              consecutiveTransportFailures = 0;
            } else {
              anyUnreachable = true;
              consecutiveTransportFailures += 1;
              if (consecutiveTransportFailures >= 2 && !anyReachable) {
                circuitOpen = true;
              }
            }
          }
        })(),
      );
    }
    await Promise.all(workers);

    return {
      statuses,
      fiberReachable: anyReachable || !anyUnreachable,
    };
  }
}

const loginBodySchema = z.object({
  token: z.string().min(1).max(1_024),
});

const summaryQuerySchema = z.object({
  eventId: idSchema.optional(),
  refresh: z.enum(['0', '1', 'true', 'false']).optional(),
});

const liveStatusSchema = z.enum(['Open', 'Received', 'Paid', 'Cancelled', 'Expired', 'Unknown']);

const offersQuerySchema = z.object({
  eventId: idSchema.optional(),
  bibNumber: bibNumberSchema.optional(),
  search: z.string().trim().max(128).optional(),
  staged: z.enum(['true', 'false']).optional(),
  status: liveStatusSchema.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(24),
  refresh: z.enum(['0', '1', 'true', 'false']).optional(),
});

const offerIdParamsSchema = z.object({
  offerId: idSchema,
});

const packFieldsSchema = z.object({
  bibNumber: bibNumberSchema,
  photoCode: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().max(240).optional(),
  offerId: idSchema.optional(),
  eventId: idSchema.optional(),
  photographerId: idSchema.optional(),
  priceShannons: z.string().trim().optional(),
  priceCkb: z.string().trim().optional(),
  expirySeconds: z.string().trim().regex(/^[1-9][0-9]*$/).optional(),
  stage: z.enum(['true', 'false', '1', '0']).optional(),
  overwrite: z.enum(['true', 'false', '1', '0']).optional(),
});

function isRefreshRequested(val: string | undefined): boolean {
  return val === '1' || val === 'true';
}

function safeHexToDecimalString(hex: string): string {
  try {
    return hexQuantityToBigInt(hex, { strict: false }).toString(10);
  } catch {
    return '0';
  }
}

function safeHexToNumber(hex: string): number {
  try {
    const val = Number(hexQuantityToBigInt(hex, { strict: false }));
    return Number.isSafeInteger(val) ? val : 0;
  } catch {
    return 0;
  }
}

function serializeChannel(ch: FiberChannel) {
  return {
    channelId: ch.channel_id,
    peerPubkey: ch.pubkey,
    peerPubkeyMasked: maskHex(ch.pubkey, 6),
    isPublic: ch.is_public,
    isAcceptor: ch.is_acceptor,
    isOneWay: ch.is_one_way,
    enabled: ch.enabled,
    stateName: ch.state.state_name,
    isReady: isChannelReady(ch),
    localBalanceShannons: safeHexToDecimalString(ch.local_balance),
    remoteBalanceShannons: safeHexToDecimalString(ch.remote_balance),
    offeredTlcBalanceShannons: safeHexToDecimalString(ch.offered_tlc_balance),
    receivedTlcBalanceShannons: safeHexToDecimalString(ch.received_tlc_balance),
    pendingTlcsCount: ch.pending_tlcs.length,
    createdAtMs: safeHexToNumber(ch.created_at),
  };
}

/**
 * Builds the standalone, stoppable Fastify server for the photographer's local gallery & pack API.
 */
export async function createGalleryServer(
  deps: CreateGalleryServerDeps,
): Promise<FastifyInstance> {
  const { config, store, fiberClient, stageClient } = deps;
  const logger = deps.logger ?? createLogger({ service: 'bibdrop-seller-gallery' });
  const now = deps.now ?? (() => Date.now());
  const startedAtMs = now();
  const allowedOrigins = new Set<string>(config.corsOrigins);
  const sessions = new SessionStore();
  const loginLimiter = new FixedWindowRateLimiter(
    LOGIN_MAX_ATTEMPTS,
    LOGIN_WINDOW_MS,
    MAX_RATE_LIMIT_ENTRIES,
  );
  const invoiceCache = new InvoiceStatusCache(
    fiberClient,
    config.invoiceCacheTtlMs,
    config.fiberRpcTimeoutMs,
    now,
  );

  const app = Fastify({
    logger: false,
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  });

  await app.register(cors, {
    credentials: true,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, true);
        return;
      }
      cb(null, allowedOrigins.has(origin));
    },
  });

  await app.register(cookie);

  await app.register(multipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 16,
      fieldSize: 16 * 1024,
    },
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('referrer-policy', 'no-referrer');
    if (!reply.hasHeader('cache-control')) {
      reply.header('cache-control', 'no-store');
    }
    return payload;
  });

  app.addHook('onClose', async () => {
    sessions.clear();
    if (deps.closeStoreOnClose) {
      store.close();
    }
  });

  function authenticate(request: FastifyRequest): AuthResult {
    const authHeader = request.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
      const bearer = parseBearerHeader(authHeader);
      if (bearer !== null && timingSafeTokenEqual(bearer, config.adminToken)) {
        return { authenticated: true, method: 'bearer' };
      }
      return { authenticated: false };
    }
    const rawCookie = request.cookies[SELLER_SESSION_COOKIE];
    if (typeof rawCookie === 'string' && rawCookie.length > 0) {
      const session = sessions.get(rawCookie, now());
      if (session) {
        return { authenticated: true, method: 'cookie', expiresAtMs: session.expiresAtMs };
      }
    }
    return { authenticated: false };
  }

  function verifyOptionalOriginHeader(request: FastifyRequest): boolean {
    const originHeader = request.headers.origin;
    if (originHeader === undefined) {
      return true;
    }
    if (Array.isArray(originHeader) || originHeader.trim().length === 0) {
      return false;
    }
    return isAllowedOrigin(extractRequestOrigin(originHeader), allowedOrigins, getSelfOrigin(request));
  }

  function verifyCookieCsrf(request: FastifyRequest): boolean {
    const selfOrigin = getSelfOrigin(request);
    const originHeader = request.headers.origin;
    if (originHeader !== undefined) {
      if (Array.isArray(originHeader) || originHeader.trim().length === 0) {
        return false;
      }
      return isAllowedOrigin(extractRequestOrigin(originHeader), allowedOrigins, selfOrigin);
    }
    const refererHeader = request.headers.referer;
    if (refererHeader !== undefined) {
      if (Array.isArray(refererHeader) || refererHeader.trim().length === 0) {
        return false;
      }
      return isAllowedOrigin(extractRequestOrigin(refererHeader), allowedOrigins, selfOrigin);
    }
    return false;
  }

  async function requireOperatorAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const auth = authenticate(request);
    if (!auth.authenticated) {
      await reply.code(401).send({
        error: { code: 'UNAUTHORIZED', message: 'Operator authentication required' },
      });
      return;
    }
    if (auth.method === 'cookie' && MUTATING_METHODS.has(request.method.toUpperCase())) {
      if (!verifyCookieCsrf(request)) {
        await reply.code(403).send({
          error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-site request blocked' },
        });
        return;
      }
    }
  }

  app.setErrorHandler((err, request, reply) => {
    const fastifyCode =
      typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;

    if (fastifyCode === 'FST_REQ_FILE_TOO_LARGE') {
      void reply.code(413).send({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: `Uploaded file exceeds maximum ${config.maxUploadBytes} bytes`,
        },
      });
      return;
    }
    if (
      fastifyCode === 'FST_FILES_LIMIT' ||
      fastifyCode === 'FST_FIELDS_LIMIT' ||
      fastifyCode === 'FST_INVALID_MULTIPART_CONTENT_TYPE'
    ) {
      void reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid multipart upload' },
      });
      return;
    }
    if (err instanceof z.ZodError) {
      const msg = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      void reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: msg },
      });
      return;
    }
    if (isAppError(err)) {
      void reply.code(err.statusCode).send({
        error: { code: err.code, message: err.message },
      });
      return;
    }
    if (err instanceof SponsorStageError) {
      const upstreamStatus = err.statusCode;
      const status =
        upstreamStatus !== undefined &&
        upstreamStatus >= 400 &&
        upstreamStatus < 500 &&
        upstreamStatus !== 401 &&
        upstreamStatus !== 403
          ? upstreamStatus
          : err.kind === 'timeout'
            ? 504
            : 502;
      logger.warn('Sponsor staging request failed', {
        method: request.method,
        url: request.url,
        kind: err.kind,
        upstreamStatus,
        code: err.code,
      });
      void reply.code(status).send({
        error: {
          code: err.code ?? 'SPONSOR_API_ERROR',
          message:
            upstreamStatus === 401 || upstreamStatus === 403
              ? 'Sponsor API rejected seller staging credentials'
              : err.message,
        },
      });
      return;
    }
    if (isFiberRpcError(err)) {
      logger.warn('Fiber RPC error', {
        rpcMethod: err.method,
        code: err.code,
        message: err.message,
      });
      void reply.code(502).send({
        error: { code: 'FIBER_RPC_ERROR', message: err.message },
      });
      return;
    }
    if (isFiberTransportError(err)) {
      logger.warn('Fiber transport error', {
        rpcMethod: err.method,
        kind: err.kind,
      });
      void reply.code(503).send({
        error: { code: 'FIBER_UNAVAILABLE', message: 'Seller Fiber node is unreachable' },
      });
      return;
    }

    logger.error('Unhandled seller gallery error', {
      method: request.method,
      url: request.url,
      err,
    });
    void reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });

  // --- Public health endpoint (zero secrets) ---
  app.get('/api/gallery/health', async () => {
    let nodeConnected = false;
    let pubkeyMasked: string | null = null;
    try {
      const info = await fiberClient.nodeInfo({
        timeoutMs: Math.min(config.fiberRpcTimeoutMs, 3_000),
      });
      nodeConnected = true;
      pubkeyMasked = maskHex(info.pubkey, 6);
    } catch {
      nodeConnected = false;
    }
    return {
      ok: true,
      service: 'bibdrop-seller-gallery',
      live: true,
      nodeConnected,
      pubkeyMasked,
      uptimeMs: Math.max(0, now() - startedAtMs),
    };
  });

  // --- Operator cookie authentication endpoints ---
  app.get('/api/gallery/auth/me', async (request) => {
    const auth = authenticate(request);
    if (!auth.authenticated) {
      return { authenticated: false };
    }
    return auth.method === 'cookie'
      ? { authenticated: true, authMethod: 'cookie', expiresAtMs: auth.expiresAtMs }
      : { authenticated: true, authMethod: 'bearer' };
  });

  app.post('/api/gallery/auth/login', async (request, reply) => {
    if (!verifyOptionalOriginHeader(request)) {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-site login blocked' },
      });
    }

    const rateKey = request.ip || 'unknown';
    const limit = loginLimiter.check(rateKey, now());
    if (!limit.allowed) {
      reply.header('retry-after', String(limit.retryAfterSeconds));
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: 'Too many login attempts; please retry shortly' },
      });
    }

    const body = loginBodySchema.parse(request.body);
    if (!timingSafeTokenEqual(body.token, config.adminToken)) {
      throw new UnauthorizedError('Invalid operator token');
    }

    const { token: sessionToken, expiresAtMs } = sessions.create(now());
    const secure = request.protocol === 'https';
    reply.setCookie(SELLER_SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure,
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });

    return { authenticated: true, expiresAtMs };
  });

  app.post('/api/gallery/auth/logout', async (request, reply) => {
    const rawCookie = request.cookies[SELLER_SESSION_COOKIE];
    const auth = authenticate(request);
    const hasValidBearer = auth.authenticated && auth.method === 'bearer';
    if (typeof rawCookie === 'string' && rawCookie.length > 0) {
      if (!hasValidBearer && !verifyCookieCsrf(request)) {
        return reply.code(403).send({
          error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-site logout blocked' },
        });
      }
      sessions.delete(rawCookie);
    }
    const secure = request.protocol === 'https';
    reply.clearCookie(SELLER_SESSION_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure,
    });
    return { authenticated: false };
  });

  // --- Protected operator endpoints ---
  app.get('/api/gallery/summary', { preHandler: requireOperatorAuth }, async (request) => {
    const query = summaryQuerySchema.parse(request.query);
    const rows = store.listAllForSummary(query.eventId);
    const { statuses, fiberReachable } = await invoiceCache.getStatuses(
      rows.map((r) => r.paymentHash),
      { refresh: isRefreshRequested(query.refresh), concurrency: INVOICE_POLL_CONCURRENCY },
    );

    let stagedRemote = 0;
    let openCount = 0;
    let receivedCount = 0;
    let paidCount = 0;
    let cancelledCount = 0;
    let expiredCount = 0;
    let unknownCount = 0;
    let totalEarned = 0n;

    for (const row of rows) {
      if (row.stagedRemote) {
        stagedRemote += 1;
      }
      const st = statuses.get(row.paymentHash) ?? 'Unknown';
      switch (st) {
        case 'Open':
          openCount += 1;
          break;
        case 'Received':
          receivedCount += 1;
          break;
        case 'Paid':
          paidCount += 1;
          totalEarned += row.priceShannons;
          break;
        case 'Cancelled':
          cancelledCount += 1;
          break;
        case 'Expired':
          expiredCount += 1;
          break;
        default:
          unknownCount += 1;
          break;
      }
    }

    const summary: GallerySummaryResponse = {
      totalOffers: rows.length,
      stagedRemote,
      openCount,
      receivedCount,
      paidCount,
      cancelledCount,
      expiredCount,
      unknownCount,
      totalEarnedShannons: totalEarned.toString(10),
      fiberReachable,
    };
    return summary;
  });

  app.get('/api/gallery/offers', { preHandler: requireOperatorAuth }, async (request) => {
    const query = offersQuerySchema.parse(request.query);
    const stagedFilter = query.staged === undefined ? undefined : query.staged === 'true';
    const refresh = isRefreshRequested(query.refresh);

    const baseFilter: {
      eventId?: string;
      bibNumber?: string;
      search?: string;
      staged?: boolean;
    } = {};
    if (query.eventId !== undefined) {
      baseFilter.eventId = query.eventId;
    }
    if (query.bibNumber !== undefined) {
      baseFilter.bibNumber = query.bibNumber;
    }
    if (query.search !== undefined && query.search.length > 0) {
      baseFilter.search = query.search;
    }
    if (stagedFilter !== undefined) {
      baseFilter.staged = stagedFilter;
    }

    if (query.status !== undefined) {
      const allMatching = store.listAllMatching(baseFilter);
      const { statuses, fiberReachable } = await invoiceCache.getStatuses(
        allMatching.map((r) => r.paymentHash),
        { refresh, concurrency: INVOICE_POLL_CONCURRENCY },
      );
      const filtered: GalleryOfferItem[] = [];
      for (const rec of allMatching) {
        const st = statuses.get(rec.paymentHash) ?? 'Unknown';
        if (st === query.status) {
          filtered.push({ ...toPublicSellerOffer(rec), invoiceStatus: st });
        }
      }
      const total = filtered.length;
      const start = (query.page - 1) * query.limit;
      const items = filtered.slice(start, start + query.limit);
      return {
        items,
        pagination: buildPaginationMeta({ page: query.page, pageSize: query.limit, total }),
        fiberReachable,
      };
    }

    const { items: pageRows, total } = store.listOffers({
      ...baseFilter,
      page: query.page,
      limit: query.limit,
    });
    const { statuses, fiberReachable } = await invoiceCache.getStatuses(
      pageRows.map((r) => r.paymentHash),
      { refresh, concurrency: INVOICE_POLL_CONCURRENCY },
    );
    const items: GalleryOfferItem[] = pageRows.map((rec) => ({
      ...toPublicSellerOffer(rec),
      invoiceStatus: statuses.get(rec.paymentHash) ?? 'Unknown',
    }));

    return {
      items,
      pagination: buildPaginationMeta({ page: query.page, pageSize: query.limit, total }),
      fiberReachable,
    };
  });

  app.get(
    '/api/gallery/offers/:offerId/preview',
    { preHandler: requireOperatorAuth },
    async (request, reply) => {
      const { offerId } = offerIdParamsSchema.parse(request.params);
      const offer = store.getByOfferId(offerId);
      if (!offer) {
        return reply.code(404).send({
          error: { code: 'NOT_FOUND', message: `Offer ${offerId} not found` },
        });
      }
      const preview = await store.readPreview(offer);
      reply.header('content-type', 'image/webp');
      reply.header('x-content-type-options', 'nosniff');
      reply.header('cache-control', 'private, no-store');
      reply.header('referrer-policy', 'no-referrer');
      return reply.send(preview);
    },
  );

  app.get('/api/gallery/node', { preHandler: requireOperatorAuth }, async () => {
    try {
      const timeoutMs = Math.min(config.fiberRpcTimeoutMs, 5_000);
      const [info, channelsRes, peersRes] = await Promise.all([
        fiberClient.nodeInfo({ timeoutMs }),
        fiberClient.listChannels(undefined, { timeoutMs }),
        fiberClient.listPeers({ timeoutMs }),
      ]);
      const channels = channelsRes.channels.map(serializeChannel);
      let totalLocal = 0n;
      let totalRemote = 0n;
      let readyChannels = 0;
      for (const ch of channelsRes.channels) {
        if (isChannelReady(ch)) {
          readyChannels += 1;
          totalLocal += BigInt(safeHexToDecimalString(ch.local_balance));
          totalRemote += BigInt(safeHexToDecimalString(ch.remote_balance));
        }
      }
      return {
        connected: true,
        version: info.version,
        commitHash: info.commit_hash,
        pubkey: info.pubkey,
        pubkeyMasked: maskHex(info.pubkey, 6),
        nodeName: info.node_name,
        chainHash: info.chain_hash,
        addresses: info.addresses,
        channelCount: safeHexToNumber(info.channel_count),
        pendingChannelCount: safeHexToNumber(info.pending_channel_count),
        readyChannelCount: readyChannels,
        peersCount: safeHexToNumber(info.peers_count),
        totalLocalBalanceShannons: totalLocal.toString(10),
        totalRemoteBalanceShannons: totalRemote.toString(10),
        channels,
        peers: peersRes.peers.map((p) => ({
          pubkey: p.pubkey,
          pubkeyMasked: maskHex(p.pubkey, 6),
          address: p.address,
        })),
      };
    } catch {
      return {
        connected: false,
        error: 'Seller Fiber node is unreachable',
      };
    }
  });

  app.post('/api/gallery/pack', { preHandler: requireOperatorAuth }, async (request, reply) => {
    if (!request.isMultipart()) {
      throw new ValidationError('Expected multipart/form-data request');
    }

    let fileBuffer: Buffer | null = null;
    let fileName = '';
    const rawFields: Record<string, string> = {};

    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'file' && part.fieldname !== 'photo') {
          part.file.resume();
          throw new ValidationError(`Unexpected file field "${part.fieldname}"; expected "file"`);
        }
        if (fileBuffer !== null) {
          part.file.resume();
          throw new ValidationError('Only a single photo file may be uploaded per request');
        }
        fileName = part.filename || '';
        fileBuffer = await part.toBuffer();
      } else if (typeof part.value === 'string') {
        rawFields[part.fieldname] = part.value;
      }
    }

    if (!fileBuffer || fileBuffer.byteLength === 0) {
      throw new ValidationError('Photo file part ("file") is required');
    }

    const fields = packFieldsSchema.parse(rawFields);
    if (fields.priceShannons !== undefined && fields.priceCkb !== undefined) {
      throw new ValidationError('Specify either priceShannons or priceCkb, not both');
    }

    let priceShannons = config.defaultPriceShannons;
    if (fields.priceShannons !== undefined) {
      priceShannons = decimalStringToShannons(fields.priceShannons, {
        label: 'priceShannons',
        allowZero: false,
        max: MAX_SQLITE_INT,
        strict: true,
      });
    } else if (fields.priceCkb !== undefined) {
      priceShannons = parseCkbToShannons(fields.priceCkb, {
        label: 'priceCkb',
        allowZero: false,
        max: MAX_SQLITE_INT,
      });
    }

    const expirySeconds =
      fields.expirySeconds !== undefined
        ? Number(fields.expirySeconds)
        : config.defaultInvoiceExpirySeconds;
    const stage = fields.stage === undefined ? true : fields.stage === 'true' || fields.stage === '1';
    const overwrite = fields.overwrite === 'true' || fields.overwrite === '1';

    let eventId = fields.eventId;
    let photographerId = fields.photographerId;
    if ((!eventId || !photographerId) && stage) {
      const health = await stageClient.checkHealth();
      eventId = eventId ?? health.eventId;
      photographerId = photographerId ?? health.photographerId;
    }
    if (!eventId || !photographerId) {
      throw new ValidationError('eventId and photographerId are required when stage=false');
    }

    const rawDerivedCode =
      fields.photoCode ??
      path
        .basename(
          fileName || `${fields.bibNumber}-${randomBytes32Hex().slice(0, 8)}`,
          path.extname(fileName),
        )
        .replace(/[^A-Za-z0-9._:-]/g, '-')
        .slice(0, 128);
    const derivedCode =
      rawDerivedCode.length > 0 && /^[A-Za-z0-9]/.test(rawDerivedCode)
        ? rawDerivedCode
        : `${fields.bibNumber}-${rawDerivedCode.replace(/^-+/, '') || randomBytes32Hex().slice(0, 6)}`.slice(
            0,
            128,
          );
    const photoCode = validatePhotoCode(derivedCode);

    const packInput: Parameters<typeof packAndStagePhoto>[0] = {
      inputBuffer: fileBuffer,
      eventId,
      photographerId,
      bibNumber: fields.bibNumber,
      photoCode,
      title: fields.title ?? null,
      priceShannons,
      expirySeconds,
      currency: config.currency,
      sellerSealKey: config.sealKey,
      fiberClient,
      stageClient,
      store,
      stage,
      overwrite,
      maxUploadBytes: config.maxUploadBytes,
      nowMs: now(),
    };
    const resolvedOfferId =
      fields.offerId ?? store.getByEventAndPhotoCode(eventId, photoCode)?.offerId;
    if (resolvedOfferId !== undefined) {
      packInput.offerId = resolvedOfferId;
    }

    const result = await packAndStagePhoto(packInput);
    logger.info('Packed photo via gallery server', {
      offerId: result.offer.offerId,
      eventId: result.offer.eventId,
      bibNumber: result.offer.bibNumber,
      photoCode: result.offer.photoCode,
      paymentHashMasked: result.offer.paymentHashMasked,
      stagedRemote: result.offer.stagedRemote,
      created: result.created,
    });

    return reply.code(result.created ? 201 : 200).send(result);
  });

  app.post(
    '/api/gallery/offers/:offerId/repair',
    { preHandler: requireOperatorAuth },
    async (request) => {
      const { offerId } = offerIdParamsSchema.parse(request.params);
      const result = await repairStagedOffer({
        offerId,
        sellerSealKey: config.sealKey,
        stageClient,
        store,
        nowMs: now(),
      });
      logger.info('Repaired staged offer via gallery server', {
        offerId: result.offer.offerId,
        paymentHashMasked: result.offer.paymentHashMasked,
        ciphertextSha256: result.offer.ciphertextSha256,
      });
      return result;
    },
  );

  return app;
}
