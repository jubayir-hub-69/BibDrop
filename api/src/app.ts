import { type Logger, hashPassword } from '@bibdrop/shared';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { ClaimDispatcher, type ClaimDispatcherOptions } from './claims/dispatcher.js';
import { ClaimEventBus } from './claims/events.js';
import type { ApiConfig } from './config.js';
import { BibDropRepository, type DatabaseHandle } from './db/index.js';
import type { FiberRpcClient } from './fiber/index.js';
import { ClaimReconciler } from './reconcile/reconciler.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerClaimRoutes } from './routes/claim.js';
import { registerHealthRoutes } from './routes/health.js';
import { createDefaultLogger, registerErrorHandlers } from './routes/helpers.js';
import { registerSellerRoutes } from './routes/seller.js';
import { MemoryRateLimiter } from './security/index.js';
import type { BlobStore } from './storage/blob-store.js';

export interface RateLimitOverride {
  windowMs?: number;
  maxRequests?: number;
}

export interface CreateAppRateLimitOverrides {
  passSessionOverall?: RateLimitOverride;
  passSessionFailed?: RateLimitOverride;
  claimPerPass?: RateLimitOverride;
  adminLogin?: RateLimitOverride;
}

export interface CreateAppOptions {
  config: ApiConfig;
  db: DatabaseHandle;
  repo?: BibDropRepository;
  blobStore: BlobStore;
  fiberClient: FiberRpcClient;
  logger?: Logger;
  clock?: () => number;
  rateLimitOverrides?: CreateAppRateLimitOverrides;
  startBackground?: boolean;
  dispatcherOptions?: Partial<
    Pick<ClaimDispatcherOptions, 'pollBackoffMs' | 'pollMaxDurationMs' | 'workerId'>
  >;
  sseHeartbeatMs?: number;
}

export interface BibDropApp {
  app: FastifyInstance;
  dispatcher: ClaimDispatcher;
  reconciler: ClaimReconciler;
  eventBus: ClaimEventBus;
  close(): Promise<void>;
}

const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_SSE_HEARTBEAT_MS = 15_000;

function stripQueryString(url: string): string {
  const idx = url.indexOf('?');
  return idx === -1 ? url : url.slice(0, idx);
}

/**
 * Constructs and wires the Sponsor API Fastify v5 server, durable claim
 * dispatcher, settlement/recovery reconciler, and SSE event bus.
 *
 * Caller retains ownership of `db.close()` (call after `await close()`).
 */
export async function createApp(options: CreateAppOptions): Promise<BibDropApp> {
  const { config, db, blobStore, fiberClient } = options;
  const repo = options.repo ?? new BibDropRepository(db);
  const clock = options.clock ?? Date.now;
  const logger = options.logger ?? createDefaultLogger(config.logLevel);
  const startedAtMs = clock();

  const adminPasswordHash =
    config.sponsorAdminPasswordHash ??
    hashPassword(config.sponsorAdminPassword ?? '');

  const eventBus = new ClaimEventBus();
  let wakeDispatcher: () => void = () => undefined;

  const reconciler = new ClaimReconciler({
    config,
    repo,
    blobStore,
    fiberClient,
    eventBus,
    logger: logger.child({ component: 'reconciler' }),
    clock,
    onWakeDispatcher: () => wakeDispatcher(),
  });

  const dispatcher = new ClaimDispatcher({
    config,
    repo,
    fiberClient,
    reconciler,
    logger: logger.child({ component: 'dispatcher' }),
    clock,
    ...options.dispatcherOptions,
  });
  wakeDispatcher = () => dispatcher.wake();

  const overrides = options.rateLimitOverrides;
  const passSessionOverallLimiter = new MemoryRateLimiter({
    windowMs: overrides?.passSessionOverall?.windowMs ?? DEFAULT_RATE_WINDOW_MS,
    maxRequests: overrides?.passSessionOverall?.maxRequests ?? 6000,
    now: clock,
  });
  const passSessionFailedLimiter = new MemoryRateLimiter({
    windowMs: overrides?.passSessionFailed?.windowMs ?? DEFAULT_RATE_WINDOW_MS,
    maxRequests: overrides?.passSessionFailed?.maxRequests ?? 120,
    now: clock,
  });
  const claimPerPassLimiter = new MemoryRateLimiter({
    windowMs: overrides?.claimPerPass?.windowMs ?? DEFAULT_RATE_WINDOW_MS,
    maxRequests: overrides?.claimPerPass?.maxRequests ?? 30,
    now: clock,
  });
  const adminLoginLimiter = new MemoryRateLimiter({
    windowMs: overrides?.adminLogin?.windowMs ?? DEFAULT_RATE_WINDOW_MS,
    maxRequests: overrides?.adminLogin?.maxRequests ?? 15,
    now: clock,
  });

  const app = Fastify({
    logger: false,
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
  });

  // Allow empty JSON body on POST/PATCH/PUT/DELETE (e.g. logout/reconcile/revoke)
  // while delegating non-empty bodies to Fastify's safe JSON parser.
  const defaultJsonParser = app.getDefaultJsonParser('error', 'ignore');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    if (raw.trim().length === 0) {
      done(null, undefined);
      return;
    }
    defaultJsonParser(req, raw, done);
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
  });

  await app.register(cookie, {
    secret: config.sponsorSessionSecret,
  });

  const allowedOrigins = new Set(config.corsOrigins.map((origin) => origin.toLowerCase()));
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, false);
        return;
      }
      cb(null, allowedOrigins.has(origin.toLowerCase()));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Content-Disposition', 'ETag', 'Retry-After'],
  });

  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      fieldSize: 256 * 1024,
      files: 2,
      fields: 4,
      parts: 6,
    },
  });

  // Structured request logging via @bibdrop/shared redacting logger.
  // Never logs headers (cookie/authorization), query strings, or request bodies.
  app.addHook('onRequest', async (req) => {
    req.requestStartedAtMs = Date.now();
  });

  app.addHook('onResponse', async (req, reply) => {
    const durationMs =
      req.requestStartedAtMs !== undefined ? Math.max(0, Date.now() - req.requestStartedAtMs) : 0;
    const route = req.routeOptions?.url ?? stripQueryString(req.url);
    logger.info('http_request', {
      method: req.method,
      route,
      statusCode: reply.statusCode,
      durationMs,
    });
  });

  registerErrorHandlers(app, logger.child({ component: 'http' }));

  const activeSseStreams = new Set<() => void>();
  const sseHeartbeatMs = options.sseHeartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;

  await registerHealthRoutes(app, { db, clock, startedAtMs });
  await registerClaimRoutes(app, {
    config,
    repo,
    blobStore,
    dispatcher,
    eventBus,
    logger: logger.child({ component: 'routes:claim' }),
    clock,
    passSessionOverallLimiter,
    passSessionFailedLimiter,
    claimPerPassLimiter,
    activeSseStreams,
    sseHeartbeatMs,
  });
  await registerSellerRoutes(app, {
    config,
    repo,
    blobStore,
    fiberClient,
    eventBus,
    logger: logger.child({ component: 'routes:seller' }),
    clock,
  });
  await registerAdminRoutes(app, {
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    dispatcher,
    reconciler,
    logger: logger.child({ component: 'routes:admin' }),
    clock,
    adminPasswordHash,
    adminLoginLimiter,
  });

  if (options.startBackground === true) {
    reconciler.start();
  }

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    closePromise = (async () => {
      await reconciler.stop();
      await dispatcher.stop();
      for (const endStream of [...activeSseStreams]) {
        try {
          endStream();
        } catch {
          // Ignore close errors during shutdown.
        }
      }
      activeSseStreams.clear();
      eventBus.clear();
      await app.close();
    })();
    return closePromise;
  };

  return { app, dispatcher, reconciler, eventBus, close };
}
