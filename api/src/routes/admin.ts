import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  type Logger,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  adminLoginSchema,
  fiberCurrencySchema,
  hashPassToken,
  hexQuantityToBigInt,
  maskHex,
  randomBytes32Hex,
  randomPassToken,
  sha256Hex,
  verifyPassword,
} from '@bibdrop/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ClaimDispatcher } from '../claims/dispatcher.js';
import type { ApiConfig } from '../config.js';
import type { BibDropRepository, DatabaseHandle } from '../db/index.js';
import { type FiberRpcClient, isChannelReady, normalizeFiberPubkey } from '../fiber/index.js';
import type { ClaimReconciler } from '../reconcile/reconciler.js';
import {
  ADMIN_SESSION_COOKIE,
  type MemoryRateLimiter,
  buildClearCookieOptions,
  buildCookieOptions,
  escapeCsvCell,
  formatCsvLine,
} from '../security/index.js';
import type { BlobStore } from '../storage/blob-store.js';
import {
  assertOptionalOriginAllowed,
  createCsrfPreHandler,
  createRequireAdminSession,
  decimalShannonsSchema,
  enforceRateLimit,
  safeIdSchema,
  sanitizeFilenameSegment,
  sendPreviewBlob,
  serializeClaimAdmin,
  serializeEventAdmin,
  serializeEventSummary,
  serializeLedgerEntry,
  serializeOfferAdmin,
  serializePassAdmin,
  serializePhotographer,
  slugSchema,
} from './helpers.js';

export interface AdminRouteDeps {
  config: ApiConfig;
  db: DatabaseHandle;
  repo: BibDropRepository;
  blobStore: BlobStore;
  fiberClient: FiberRpcClient;
  dispatcher: ClaimDispatcher;
  reconciler: ClaimReconciler;
  logger: Logger;
  clock: () => number;
  adminPasswordHash: string;
  adminLoginLimiter: MemoryRateLimiter;
}

const DEFAULT_PASS_EXPIRY_SECONDS = 7 * 24 * 3600;
const MAX_PASS_EXPIRY_SECONDS = 365 * 24 * 3600;
const NO_WS_CONTROL_RE = /^[^\u0000-\u0020\u007F]+$/;

const eventIdParamsSchema = z.object({ eventId: safeIdSchema });
const photographerIdParamsSchema = z.object({ photographerId: safeIdSchema });
const passIdParamsSchema = z.object({ passId: safeIdSchema });
const offerIdParamsSchema = z.object({ offerId: safeIdSchema });

const listEventsQuerySchema = z.object({
  status: z.enum(['active', 'paused', 'closed']).optional(),
});

const createEventBodySchema = z.object({
  id: safeIdSchema.optional(),
  slug: slugSchema.optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  sponsorName: z.string().trim().min(1).max(200),
  sponsorNote: z.string().trim().max(2000).nullable().optional(),
  capShannons: decimalShannonsSchema('capShannons', { allowZero: true }),
  priceShannons: decimalShannonsSchema('priceShannons', { allowZero: false }),
  maxFeeShannons: decimalShannonsSchema('maxFeeShannons', { allowZero: true }).optional(),
  maxFeeRate: z.number().int().min(0).max(1000).optional(),
  currency: fiberCurrencySchema.optional(),
  status: z.enum(['active', 'paused', 'closed']).optional(),
  note: z.string().max(1000).nullable().optional(),
});

const updateEventBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  sponsorName: z.string().trim().min(1).max(200).optional(),
  sponsorNote: z.string().trim().max(2000).nullable().optional(),
  capShannons: decimalShannonsSchema('capShannons', { allowZero: true }).optional(),
  priceShannons: decimalShannonsSchema('priceShannons', { allowZero: false }).optional(),
  maxFeeShannons: decimalShannonsSchema('maxFeeShannons', { allowZero: true }).optional(),
  maxFeeRate: z.number().int().min(0).max(1000).optional(),
  status: z.enum(['active', 'paused', 'closed']).optional(),
  note: z.string().max(1000).nullable().optional(),
});

const createPhotographerBodySchema = z.object({
  id: safeIdSchema.optional(),
  displayName: z.string().trim().min(1).max(200),
  fiberPubkey: z.string().trim().min(66).max(68),
  apiKey: z
    .string()
    .min(32, 'apiKey must be at least 32 characters')
    .max(256)
    .regex(NO_WS_CONTROL_RE, 'apiKey must not contain whitespace or control characters')
    .optional(),
});

const expiresInSecondsSchema = z.number().int().min(1).max(MAX_PASS_EXPIRY_SECONDS);

const explicitBatchPassItemSchema = z.object({
  bibNumber: z.string().trim().min(1).max(64),
  runnerLabel: z.string().trim().max(160).nullable().optional(),
  offerIds: z.array(safeIdSchema).max(200).optional(),
  expiresInSeconds: expiresInSecondsSchema.optional(),
});

const explicitBatchPassesSchema = z.object({
  passes: z.array(explicitBatchPassItemSchema).min(1).max(2000),
  defaultExpiresInSeconds: expiresInSecondsSchema.optional(),
  autoLinkOffers: z.boolean().optional(),
});

const rangeBatchPassesSchema = z.object({
  startBib: z.number().int().min(0).max(1_000_000_000),
  count: z.number().int().min(1).max(2000),
  prefix: z
    .string()
    .max(16)
    .regex(/^[A-Za-z0-9-]*$/, 'prefix must be alphanumeric or hyphens')
    .optional(),
  padWidth: z.number().int().min(1).max(16).optional(),
  runnerLabelPrefix: z.string().trim().max(100).optional(),
  expiresInSeconds: expiresInSecondsSchema.optional(),
  autoLinkOffers: z.boolean().optional(),
});

const batchPassesBodySchema = z.union([explicitBatchPassesSchema, rangeBatchPassesSchema]);

const reissuePassBodySchema = z
  .object({
    expiresInSeconds: expiresInSecondsSchema.optional(),
  })
  .optional();

const setPassOffersBodySchema = z.object({
  offerIds: z.array(safeIdSchema).max(200),
});

const listPassesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  search: z.string().max(128).optional(),
  status: z.enum(['active', 'claimed', 'pending', 'revoked', 'expired']).optional(),
});

const listClaimsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  search: z.string().max(128).optional(),
  payoutStatus: z
    .enum(['pending', 'dispatching', 'inflight', 'unknown_outcome', 'succeeded', 'failed'])
    .optional(),
  deliveryStatus: z.enum(['locked', 'unlocked', 'delivered', 'needs_repair']).optional(),
});

const listOffersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  search: z.string().max(128).optional(),
  status: z.enum(['staged', 'claimed', 'expired', 'revoked', 'repair_pending']).optional(),
  photographerId: safeIdSchema.optional(),
});

const ledgerEntryTypeEnum = z.enum([
  'cap_set',
  'cap_updated',
  'reserve',
  'settle',
  'fee_refund',
  'release',
  'repair_flagged',
  'repair_resolved',
]);

const listLedgerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  type: ledgerEntryTypeEnum.optional(),
  entryType: ledgerEntryTypeEnum.optional(),
  claimId: safeIdSchema.optional(),
});

function deriveSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  const suffix = randomBytes(3).toString('hex');
  return base.length > 0 ? `${base}-${suffix}` : `event-${suffix}`;
}

function assertEventExists(repo: BibDropRepository, eventId: string): void {
  if (repo.getEventById(eventId) === null) {
    throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
  }
}

function buildClaimUrl(publicAppUrl: string, token: string): string {
  return `${publicAppUrl.replace(/\/+$/, '')}/claim#${token}`;
}

const LEDGER_CSV_HEADERS = [
  'id',
  'event_id',
  'claim_id',
  'entry_type',
  'delta_cap_shannons',
  'delta_reserved_shannons',
  'delta_spent_shannons',
  'payment_hash',
  'note',
  'created_at_ms',
] as const;

export async function registerAdminRoutes(
  app: FastifyInstance,
  deps: AdminRouteDeps,
): Promise<void> {
  const requireAdminSession = createRequireAdminSession(deps.repo, deps.clock);
  const csrfGuard = createCsrfPreHandler(deps.config);
  const adminMutation = [csrfGuard, requireAdminSession];

  // POST /api/admin/auth/login
  app.post('/api/admin/auth/login', async (req, reply) => {
    assertOptionalOriginAllowed(req, deps.config);
    enforceRateLimit(
      deps.adminLoginLimiter,
      req.ip,
      reply,
      'Too many login attempts; please wait before retrying',
    );

    const parsed = adminLoginSchema.safeParse(req.body);
    if (!parsed.success || !verifyPassword(parsed.data.password, deps.adminPasswordHash)) {
      throw new UnauthorizedError('Invalid admin password');
    }

    const nowMs = deps.clock();
    const sessionToken = randomPassToken();
    const expiresAtMs = nowMs + deps.config.adminSessionTtlMs;
    const session = deps.repo.createAdminSession({
      sessionHash: sha256Hex(sessionToken),
      label: 'sponsor-admin',
      expiresAtMs,
      nowMs,
    });

    reply.setCookie(
      ADMIN_SESSION_COOKIE,
      sessionToken,
      buildCookieOptions(deps.config, deps.config.adminSessionTtlMs),
    );
    reply.header('Cache-Control', 'no-store');

    return reply.code(200).send({
      authenticated: true,
      label: session.label,
      expiresAtMs: session.expiresAtMs,
    });
  });

  // POST /api/admin/auth/logout
  app.post('/api/admin/auth/logout', { preHandler: [csrfGuard] }, async (req, reply) => {
    const raw = req.cookies?.[ADMIN_SESSION_COOKIE];
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 512) {
      deps.repo.deleteAdminSessionByHash(sha256Hex(raw));
    }
    reply.clearCookie(ADMIN_SESSION_COOKIE, buildClearCookieOptions(deps.config));
    return reply.code(204).send();
  });

  // GET /api/admin/auth/me
  app.get('/api/admin/auth/me', { preHandler: [requireAdminSession] }, async (req, reply) => {
    const session = req.adminSession!;
    reply.header('Cache-Control', 'private, no-store');
    return {
      authenticated: true,
      label: session.label,
      expiresAtMs: session.expiresAtMs,
    };
  });

  // GET /api/admin/node
  app.get('/api/admin/node', { preHandler: [requireAdminSession] }, async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const reconcilerStats = deps.reconciler.getStats();
    const [infoRes, peersRes, channelsRes] = await Promise.allSettled([
      deps.fiberClient.nodeInfo(),
      deps.fiberClient.listPeers(),
      deps.fiberClient.listChannels(),
    ]);

    if (
      infoRes.status === 'rejected' ||
      peersRes.status === 'rejected' ||
      channelsRes.status === 'rejected'
    ) {
      const firstErr =
        infoRes.status === 'rejected'
          ? infoRes.reason
          : peersRes.status === 'rejected'
            ? peersRes.reason
            : channelsRes.status === 'rejected'
              ? channelsRes.reason
              : undefined;
      return {
        reachable: false,
        network: deps.config.fiberNetwork,
        currency: deps.config.fiberCurrency,
        error: firstErr instanceof Error ? firstErr.message.slice(0, 300) : 'Fiber node unreachable',
        reconciler: reconcilerStats,
      };
    }

    const info = infoRes.value;
    const peers = peersRes.value.peers;
    const channels = channelsRes.value.channels;

    let readyChannelCount = 0;
    let totalLocalBalanceShannons = 0n;
    let totalRemoteBalanceShannons = 0n;
    let totalOfferedTlcBalanceShannons = 0n;
    let pendingChannelCount = 0;

    try {
      for (const ch of channels) {
        totalOfferedTlcBalanceShannons += hexQuantityToBigInt(ch.offered_tlc_balance, {
          label: 'channel.offered_tlc_balance',
          strict: false,
        });
        if (isChannelReady(ch)) {
          readyChannelCount += 1;
          totalLocalBalanceShannons += hexQuantityToBigInt(ch.local_balance, {
            label: 'channel.local_balance',
            strict: false,
          });
          totalRemoteBalanceShannons += hexQuantityToBigInt(ch.remote_balance, {
            label: 'channel.remote_balance',
            strict: false,
          });
        }
      }

      pendingChannelCount = Number(
        hexQuantityToBigInt(info.pending_channel_count, {
          label: 'node_info.pending_channel_count',
          strict: false,
        }),
      );
    } catch (err) {
      deps.logger.warn('Malformed hex quantity received from Fiber node RPC', { err });
      return {
        reachable: false,
        network: deps.config.fiberNetwork,
        currency: deps.config.fiberCurrency,
        error: 'Fiber node returned malformed balance quantities',
        reconciler: reconcilerStats,
      };
    }

    return {
      reachable: true,
      network: deps.config.fiberNetwork,
      currency: deps.config.fiberCurrency,
      version: info.version,
      pubkeyMasked: maskHex(info.pubkey),
      peerCount: peers.length,
      channelCount: channels.length,
      readyChannelCount,
      pendingChannelCount,
      localBalanceShannons: totalLocalBalanceShannons.toString(10),
      remoteBalanceShannons: totalRemoteBalanceShannons.toString(10),
      offeredTlcBalanceShannons: totalOfferedTlcBalanceShannons.toString(10),
      reconciler: reconcilerStats,
    };
  });

  // POST /api/admin/reconcile
  app.post('/api/admin/reconcile', { preHandler: adminMutation }, async () => {
    const stats = await deps.reconciler.runOnce();
    deps.dispatcher.wake();
    return { stats };
  });

  // GET /api/admin/events
  app.get('/api/admin/events', { preHandler: [requireAdminSession] }, async (req) => {
    const query = listEventsQuerySchema.parse(req.query);
    const events = deps.repo.listEvents({ status: query.status });
    return { events: events.map(serializeEventAdmin) };
  });

  // POST /api/admin/events
  app.post('/api/admin/events', { preHandler: adminMutation }, async (req, reply) => {
    const body = createEventBodySchema.parse(req.body);
    const currency = body.currency ?? deps.config.fiberCurrency;
    if (currency !== deps.config.fiberCurrency) {
      throw new ValidationError(
        `Event currency must match configured Fiber currency (${deps.config.fiberCurrency})`,
      );
    }
    const event = deps.repo.createEvent({
      id: body.id,
      slug: body.slug ?? deriveSlug(body.name),
      name: body.name,
      description: body.description ?? null,
      sponsorName: body.sponsorName,
      sponsorNote: body.sponsorNote ?? null,
      capShannons: body.capShannons,
      priceShannons: body.priceShannons,
      maxFeeShannons: body.maxFeeShannons ?? deps.config.fiberMaxFeeShannons,
      maxFeeRate: body.maxFeeRate ?? deps.config.fiberMaxFeeRate,
      currency,
      status: body.status ?? 'active',
      note: body.note ?? null,
      nowMs: deps.clock(),
    });
    return reply.code(201).send({ event: serializeEventAdmin(event) });
  });

  // GET /api/admin/events/:eventId
  app.get('/api/admin/events/:eventId', { preHandler: [requireAdminSession] }, async (req) => {
    const { eventId } = eventIdParamsSchema.parse(req.params);
    const summary = deps.repo.getEventSummary(eventId);
    return {
      event: serializeEventAdmin(summary.event),
      summary: serializeEventSummary(summary),
    };
  });

  // PATCH /api/admin/events/:eventId
  app.patch('/api/admin/events/:eventId', { preHandler: adminMutation }, async (req) => {
    const { eventId } = eventIdParamsSchema.parse(req.params);
    const body = updateEventBodySchema.parse(req.body);
    const updated = deps.repo.updateEvent(eventId, {
      ...body,
      nowMs: deps.clock(),
    });
    return { event: serializeEventAdmin(updated) };
  });

  // GET /api/admin/events/:eventId/summary
  app.get(
    '/api/admin/events/:eventId/summary',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      const summary = deps.repo.getEventSummary(eventId);
      return { summary: serializeEventSummary(summary) };
    },
  );

  // GET /api/admin/events/:eventId/photographers
  app.get(
    '/api/admin/events/:eventId/photographers',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      assertEventExists(deps.repo, eventId);
      const photographers = deps.repo.listPhotographers(eventId);
      return { photographers: photographers.map(serializePhotographer) };
    },
  );

  // POST /api/admin/events/:eventId/photographers
  app.post(
    '/api/admin/events/:eventId/photographers',
    { preHandler: adminMutation },
    async (req, reply) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      const body = createPhotographerBodySchema.parse(req.body);
      const fiberPubkey = normalizeFiberPubkey(body.fiberPubkey, 'fiberPubkey');
      const apiKey = body.apiKey ?? randomBytes32Hex();
      const apiKeyHash = sha256Hex(apiKey);
      const apiKeyPrefix = apiKey.slice(0, 8);

      const photographer = deps.repo.createPhotographer({
        id: body.id,
        eventId,
        displayName: body.displayName,
        fiberPubkey,
        apiKeyHash,
        apiKeyPrefix,
        nowMs: deps.clock(),
      });

      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send({
        photographer: serializePhotographer(photographer),
        apiKey,
      });
    },
  );

  // POST /api/admin/photographers/:photographerId/revoke
  app.post(
    '/api/admin/photographers/:photographerId/revoke',
    { preHandler: adminMutation },
    async (req) => {
      const { photographerId } = photographerIdParamsSchema.parse(req.params);
      const photographer = deps.repo.revokePhotographer(photographerId, deps.clock());
      return { photographer: serializePhotographer(photographer) };
    },
  );

  // POST /api/admin/events/:eventId/passes/batch
  app.post(
    '/api/admin/events/:eventId/passes/batch',
    { preHandler: adminMutation },
    async (req, reply) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      const body = batchPassesBodySchema.parse(req.body);
      const nowMs = deps.clock();
      const autoLinkOffers = body.autoLinkOffers === true;

      interface PreparedSpec {
        bibNumber: string;
        runnerLabel: string | null;
        expiresAtMs: number;
        token: string;
        passHash: string;
        offerIds?: readonly string[];
      }

      const specs: PreparedSpec[] = [];
      if ('passes' in body) {
        const defaultTtlSec = body.defaultExpiresInSeconds ?? DEFAULT_PASS_EXPIRY_SECONDS;
        for (const item of body.passes) {
          const ttlSec = item.expiresInSeconds ?? defaultTtlSec;
          const token = randomPassToken();
          specs.push({
            bibNumber: item.bibNumber,
            runnerLabel: item.runnerLabel ?? null,
            expiresAtMs: nowMs + ttlSec * 1000,
            token,
            passHash: hashPassToken(token),
            offerIds: item.offerIds,
          });
        }
      } else {
        const ttlSec = body.expiresInSeconds ?? DEFAULT_PASS_EXPIRY_SECONDS;
        const prefix = body.prefix ?? '';
        const expiresAtMs = nowMs + ttlSec * 1000;
        for (let i = 0; i < body.count; i += 1) {
          const numStr = String(body.startBib + i);
          const padded = body.padWidth !== undefined ? numStr.padStart(body.padWidth, '0') : numStr;
          const bibNumber = `${prefix}${padded}`;
          const runnerLabel =
            body.runnerLabelPrefix !== undefined && body.runnerLabelPrefix.length > 0
              ? `${body.runnerLabelPrefix} ${bibNumber}`
              : null;
          const token = randomPassToken();
          specs.push({
            bibNumber,
            runnerLabel,
            expiresAtMs,
            token,
            passHash: hashPassToken(token),
          });
        }
      }

      const result = deps.db.transactionImmediate(() => {
        const batchRes = deps.repo.batchCreatePasses(
          eventId,
          specs.map((s) => ({
            passHash: s.passHash,
            bibNumber: s.bibNumber,
            runnerLabel: s.runnerLabel,
            expiresAtMs: s.expiresAtMs,
          })),
          { autoLinkOffers, nowMs },
        );

        let linkedOfferCount = batchRes.linkedOfferCount;
        for (let i = 0; i < batchRes.passes.length; i += 1) {
          const createdPass = batchRes.passes[i]!;
          const spec = specs[i]!;
          if (spec.offerIds !== undefined) {
            const previouslyLinked = deps.repo.getPassOffers(createdPass.id).length;
            const assigned = deps.repo.setPassOffers(createdPass.id, spec.offerIds);
            linkedOfferCount += assigned.length - previouslyLinked;
          }
        }

        return { passes: batchRes.passes, linkedOfferCount };
      });

      const minted = result.passes.map((pass, idx) => {
        const token = specs[idx]!.token;
        return {
          id: pass.id,
          bibNumber: pass.bibNumber,
          runnerLabel: pass.runnerLabel,
          expiresAtMs: pass.expiresAtMs,
          token,
          claimUrl: buildClaimUrl(deps.config.publicAppUrl, token),
        };
      });

      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send({
        passes: minted,
        linkedOfferCount: result.linkedOfferCount,
      });
    },
  );

  // GET /api/admin/events/:eventId/passes
  app.get(
    '/api/admin/events/:eventId/passes',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      assertEventExists(deps.repo, eventId);
      const query = listPassesQuerySchema.parse(req.query);
      const nowMs = deps.clock();
      const result = deps.repo.listPasses(eventId, {
        page: query.page,
        limit: query.limit ?? query.pageSize,
        search: query.search,
        status: query.status,
        nowMs,
      });
      return {
        ...result,
        items: result.items.map((p) => serializePassAdmin(p, nowMs)),
      };
    },
  );

  // POST /api/admin/passes/:passId/revoke
  app.post(
    '/api/admin/passes/:passId/revoke',
    { preHandler: adminMutation },
    async (req) => {
      const { passId } = passIdParamsSchema.parse(req.params);
      const nowMs = deps.clock();
      const pass = deps.repo.revokePass(passId, nowMs);
      return { pass: serializePassAdmin(pass, nowMs) };
    },
  );

  // POST /api/admin/passes/:passId/reissue
  app.post(
    '/api/admin/passes/:passId/reissue',
    { preHandler: adminMutation },
    async (req, reply) => {
      const { passId } = passIdParamsSchema.parse(req.params);
      const body = reissuePassBodySchema.parse(req.body);
      const nowMs = deps.clock();

      const existing = deps.repo.getPassById(passId);
      if (existing === null) {
        throw new NotFoundError('Pass not found', { code: 'PASS_NOT_FOUND' });
      }

      const newExpiresAtMs =
        body?.expiresInSeconds !== undefined
          ? nowMs + body.expiresInSeconds * 1000
          : existing.expiresAtMs > nowMs
            ? existing.expiresAtMs
            : nowMs + DEFAULT_PASS_EXPIRY_SECONDS * 1000;

      const token = randomPassToken();
      const reissued = deps.repo.reissuePass(passId, hashPassToken(token), newExpiresAtMs, {
        nowMs,
      });

      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send({
        pass: serializePassAdmin(reissued.newPass, nowMs),
        revokedPassId: reissued.revokedPass.id,
        copiedOfferCount: reissued.copiedOfferCount,
        token,
        claimUrl: buildClaimUrl(deps.config.publicAppUrl, token),
      });
    },
  );

  // GET /api/admin/passes/:passId/offers
  app.get(
    '/api/admin/passes/:passId/offers',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { passId } = passIdParamsSchema.parse(req.params);
      const pass = deps.repo.getPassById(passId);
      if (pass === null) {
        throw new NotFoundError('Pass not found', { code: 'PASS_NOT_FOUND' });
      }
      const offers = deps.repo.getPassOffers(passId);
      return { offers: offers.map(serializeOfferAdmin) };
    },
  );

  // PUT /api/admin/passes/:passId/offers
  app.put(
    '/api/admin/passes/:passId/offers',
    { preHandler: adminMutation },
    async (req) => {
      const { passId } = passIdParamsSchema.parse(req.params);
      const { offerIds } = setPassOffersBodySchema.parse(req.body);
      const offers = deps.repo.setPassOffers(passId, offerIds);
      return { offers: offers.map(serializeOfferAdmin) };
    },
  );

  // GET /api/admin/events/:eventId/claims
  app.get(
    '/api/admin/events/:eventId/claims',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      assertEventExists(deps.repo, eventId);
      const query = listClaimsQuerySchema.parse(req.query);
      const result = deps.repo.listClaims(eventId, {
        page: query.page,
        limit: query.limit ?? query.pageSize,
        search: query.search,
        payoutStatus: query.payoutStatus,
        deliveryStatus: query.deliveryStatus,
      });
      return {
        ...result,
        items: result.items.map(serializeClaimAdmin),
      };
    },
  );

  // GET /api/admin/events/:eventId/offers
  app.get(
    '/api/admin/events/:eventId/offers',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      assertEventExists(deps.repo, eventId);
      const query = listOffersQuerySchema.parse(req.query);
      const result = deps.repo.listOffers(eventId, {
        page: query.page,
        limit: query.limit ?? query.pageSize,
        search: query.search,
        status: query.status,
        photographerId: query.photographerId,
      });
      return {
        ...result,
        items: result.items.map(serializeOfferAdmin),
      };
    },
  );

  // GET /api/admin/offers/:offerId/preview
  app.get(
    '/api/admin/offers/:offerId/preview',
    { preHandler: [requireAdminSession] },
    async (req, reply) => {
      const { offerId } = offerIdParamsSchema.parse(req.params);
      const offer = deps.repo.getOfferById(offerId);
      if (offer === null) {
        throw new NotFoundError('Offer not found', { code: 'OFFER_NOT_FOUND' });
      }
      return sendPreviewBlob(req, reply, deps.blobStore, offer);
    },
  );

  // GET /api/admin/events/:eventId/ledger
  app.get(
    '/api/admin/events/:eventId/ledger',
    { preHandler: [requireAdminSession] },
    async (req) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      assertEventExists(deps.repo, eventId);
      const query = listLedgerQuerySchema.parse(req.query);
      const result = deps.repo.listLedger(eventId, {
        page: query.page,
        limit: query.limit ?? query.pageSize,
        entryType: query.entryType ?? query.type,
        claimId: query.claimId,
      });
      return {
        ...result,
        items: result.items.map(serializeLedgerEntry),
      };
    },
  );

  // GET /api/admin/events/:eventId/ledger.csv
  app.get(
    '/api/admin/events/:eventId/ledger.csv',
    { preHandler: [requireAdminSession] },
    async (req, reply) => {
      const { eventId } = eventIdParamsSchema.parse(req.params);
      const event = deps.repo.getEventById(eventId);
      if (event === null) {
        throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
      }

      const filenameSeg = sanitizeFilenameSegment(event.slug, event.id, 64);
      const repo = deps.repo;

      function* generateCsv(): Generator<string, void, void> {
        yield formatCsvLine(LEDGER_CSV_HEADERS);
        for (const entry of repo.iterateLedgerForCsv(eventId)) {
          const line = [
            escapeCsvCell(entry.id),
            escapeCsvCell(entry.eventId),
            escapeCsvCell(entry.claimId),
            escapeCsvCell(entry.entryType),
            escapeCsvCell(entry.deltaCapShannons, { allowSignedIntegers: true }),
            escapeCsvCell(entry.deltaReservedShannons, { allowSignedIntegers: true }),
            escapeCsvCell(entry.deltaSpentShannons, { allowSignedIntegers: true }),
            escapeCsvCell(entry.paymentHash),
            escapeCsvCell(entry.note),
            escapeCsvCell(entry.createdAtMs),
          ].join(',');
          yield `${line}\r\n`;
        }
      }

      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="ledger-${filenameSeg}.csv"`)
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff');

      return reply.send(Readable.from(generateCsv()));
    },
  );
}
