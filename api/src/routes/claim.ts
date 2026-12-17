import type { OutgoingHttpHeaders } from 'node:http';
import {
  AppError,
  type Logger,
  NotFoundError,
  UnauthorizedError,
  hashPassToken,
  randomPassToken,
  sha256Hex,
} from '@bibdrop/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { decryptClaimPhoto } from '../claims/decrypt.js';
import type { ClaimDispatcher } from '../claims/dispatcher.js';
import type { ClaimEventBus } from '../claims/events.js';
import type { ApiConfig } from '../config.js';
import type { BibDropRepository } from '../db/index.js';
import {
  type MemoryRateLimiter,
  PASS_SESSION_COOKIE,
  buildClearCookieOptions,
  buildCookieOptions,
} from '../security/index.js';
import type { BlobStore } from '../storage/blob-store.js';
import {
  assertOptionalOriginAllowed,
  createCsrfPreHandler,
  createRequirePassSession,
  enforceRateLimit,
  ensureNotRateLimitedPeek,
  extensionForMime,
  safeIdSchema,
  sanitizeFilenameSegment,
  sendPreviewBlob,
  serializeClaimRunner,
  serializeEventPublic,
  serializeOfferPublic,
  serializePassPublic,
} from './helpers.js';

export interface ClaimRouteDeps {
  config: ApiConfig;
  repo: BibDropRepository;
  blobStore: BlobStore;
  dispatcher: ClaimDispatcher;
  eventBus: ClaimEventBus;
  logger: Logger;
  clock: () => number;
  passSessionOverallLimiter: MemoryRateLimiter;
  passSessionFailedLimiter: MemoryRateLimiter;
  claimPerPassLimiter: MemoryRateLimiter;
  activeSseStreams: Set<() => void>;
  sseHeartbeatMs: number;
}

const exchangeTokenBodySchema = z.object({
  token: z.string().min(1).max(256),
});

const createClaimBodySchema = z.object({
  offerId: safeIdSchema,
});

const offerIdParamsSchema = z.object({
  offerId: safeIdSchema,
});

export async function registerClaimRoutes(
  app: FastifyInstance,
  deps: ClaimRouteDeps,
): Promise<void> {
  const requirePassSession = createRequirePassSession(deps.repo, deps.clock);
  const csrfGuard = createCsrfPreHandler(deps.config);

  // POST /api/passes/session — exchange raw pass token for HttpOnly session cookie.
  app.post('/api/passes/session', async (req, reply) => {
    assertOptionalOriginAllowed(req, deps.config);
    const ip = req.ip;
    enforceRateLimit(
      deps.passSessionOverallLimiter,
      ip,
      reply,
      'Too many pass redemption requests from this network; please retry shortly',
    );
    ensureNotRateLimitedPeek(
      deps.passSessionFailedLimiter,
      ip,
      reply,
      'Too many invalid pass attempts from this network; please wait before retrying',
    );

    const parsedBody = exchangeTokenBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      deps.passSessionFailedLimiter.consume(ip);
      throw new UnauthorizedError('Invalid or missing pass token');
    }

    let passHash: string;
    try {
      passHash = hashPassToken(parsedBody.data.token);
    } catch {
      deps.passSessionFailedLimiter.consume(ip);
      throw new UnauthorizedError('Invalid or missing pass token');
    }

    const nowMs = deps.clock();
    const pass = deps.repo.getPassByHash(passHash);
    if (pass === null || pass.revokedAtMs !== null || pass.expiresAtMs <= nowMs) {
      deps.passSessionFailedLimiter.consume(ip);
      throw new UnauthorizedError('Pass is invalid, revoked, or expired');
    }

    const event = deps.repo.getEventById(pass.eventId);
    if (event === null) {
      deps.passSessionFailedLimiter.consume(ip);
      throw new UnauthorizedError('Pass event not found');
    }

    const sessionToken = randomPassToken();
    const sessionExpiresAtMs = Math.min(nowMs + deps.config.passSessionTtlMs, pass.expiresAtMs);
    deps.repo.createPassSession({
      passId: pass.id,
      eventId: pass.eventId,
      sessionHash: sha256Hex(sessionToken),
      expiresAtMs: sessionExpiresAtMs,
      nowMs,
    });

    reply.setCookie(
      PASS_SESSION_COOKIE,
      sessionToken,
      buildCookieOptions(deps.config, sessionExpiresAtMs - nowMs),
    );
    reply.header('Cache-Control', 'no-store');

    return reply.code(200).send({
      pass: serializePassPublic(pass),
      event: serializeEventPublic(event),
    });
  });

  // DELETE /api/passes/session — revoke current pass session & clear cookie.
  app.delete('/api/passes/session', { preHandler: [csrfGuard] }, async (req, reply) => {
    const raw = req.cookies?.[PASS_SESSION_COOKIE];
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 512) {
      deps.repo.deletePassSessionByHash(sha256Hex(raw));
    }
    reply.clearCookie(PASS_SESSION_COOKIE, buildClearCookieOptions(deps.config));
    return reply.code(204).send();
  });

  // GET /api/claim/me — runner pass, public event status, assigned offers, and current claim.
  app.get('/api/claim/me', { preHandler: [requirePassSession] }, async (req, reply) => {
    const session = req.passSession!;
    const nowMs = deps.clock();
    const pass = deps.repo.getPassById(session.passId);
    const event = deps.repo.getEventById(session.eventId);
    if (pass === null || event === null) {
      throw new UnauthorizedError('Pass session is no longer valid');
    }
    const offers = deps.repo.getPassOffers(pass.id);
    const claim = deps.repo.getClaimByPassId(pass.id);

    reply.header('Cache-Control', 'private, no-store');
    return {
      pass: serializePassPublic(pass),
      event: serializeEventPublic(event),
      offers: offers.map((o) => serializeOfferPublic(o, nowMs)),
      claim: claim !== null ? serializeClaimRunner(claim) : null,
    };
  });

  // GET /api/claim/offers/:offerId/preview — watermarked preview restricted to pass's offers.
  app.get(
    '/api/claim/offers/:offerId/preview',
    { preHandler: [requirePassSession] },
    async (req, reply) => {
      const session = req.passSession!;
      const { offerId } = offerIdParamsSchema.parse(req.params);
      if (!deps.repo.isOfferAllowedForPass(session.passId, offerId)) {
        throw new AppError('Offer is not assigned to this pass', 'OFFER_NOT_ASSIGNED', 403);
      }
      const offer = deps.repo.getOfferById(offerId);
      if (offer === null || offer.eventId !== session.eventId) {
        throw new NotFoundError('Offer not found', { code: 'OFFER_NOT_FOUND' });
      }
      return sendPreviewBlob(req, reply, deps.blobStore, offer);
    },
  );

  // POST /api/claim — atomically reserve and enqueue sponsor-funded claim.
  app.post(
    '/api/claim',
    { preHandler: [csrfGuard, requirePassSession] },
    async (req, reply) => {
      const session = req.passSession!;
      enforceRateLimit(
        deps.claimPerPassLimiter,
        session.passId,
        reply,
        'Too many claim requests for this pass; please wait briefly',
      );
      const { offerId } = createClaimBodySchema.parse(req.body);
      const nowMs = deps.clock();

      const result = deps.repo.reserveClaim({
        eventId: session.eventId,
        passId: session.passId,
        offerId,
        minInvoiceRemainingSeconds: deps.config.minInvoiceRemainingSeconds,
        nowMs,
      });

      if (result.kind === 'reserved') {
        deps.eventBus.publish(result.claim);
        deps.dispatcher.wake();
        return reply.code(202).send({ claim: serializeClaimRunner(result.claim) });
      }

      if (result.claim.payoutStatus === 'succeeded') {
        return reply.code(200).send({ claim: serializeClaimRunner(result.claim) });
      }

      if (result.claim.payoutStatus === 'pending') {
        deps.dispatcher.wake();
      }
      return reply.code(202).send({ claim: serializeClaimRunner(result.claim) });
    },
  );

  // GET /api/claim/status — poll current claim state.
  app.get('/api/claim/status', { preHandler: [requirePassSession] }, async (req, reply) => {
    const session = req.passSession!;
    const claim = deps.repo.getClaimByPassId(session.passId);
    reply.header('Cache-Control', 'private, no-store');
    return {
      claim: claim !== null ? serializeClaimRunner(claim) : null,
    };
  });

  // GET /api/claim/events — live SSE claim status stream.
  app.get('/api/claim/events', { preHandler: [requirePassSession] }, async (req, reply) => {
    const session = req.passSession!;
    const existingHeaders = reply.getHeaders();
    const headers: OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(existingHeaders)) {
      if (value !== undefined) {
        headers[key] = Array.isArray(value) ? [...value] : value;
      }
    }
    headers['content-type'] = 'text/event-stream; charset=utf-8';
    headers['cache-control'] = 'no-cache, no-transform';
    headers['connection'] = 'keep-alive';
    headers['x-accel-buffering'] = 'no';

    reply.hijack();

    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe: (() => void) | undefined;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (heartbeat !== undefined) {
        clearInterval(heartbeat);
        heartbeat = undefined;
      }
      if (unsubscribe !== undefined) {
        const fn = unsubscribe;
        unsubscribe = undefined;
        fn();
      }
      deps.activeSseStreams.delete(closeStream);
    };

    const closeStream = (): void => {
      cleanup();
      try {
        if (!reply.raw.writableEnded && !reply.raw.destroyed) {
          reply.raw.end();
        }
      } catch {
        // Ignore socket teardown races.
      }
    };

    const safeWrite = (chunk: string): boolean => {
      if (closed || reply.raw.writableEnded || reply.raw.destroyed) {
        cleanup();
        return false;
      }
      try {
        reply.raw.write(chunk);
        return true;
      } catch {
        closeStream();
        return false;
      }
    };

    const isSessionStillValid = (): boolean => {
      const nowMs = deps.clock();
      if (session.expiresAtMs <= nowMs) {
        return false;
      }
      return deps.repo.getValidPassSessionByHash(session.sessionHash, nowMs, { touch: false }) !== null;
    };

    const writeClaimEvent = (claim: ReturnType<typeof serializeClaimRunner> | null): void => {
      safeWrite(`event: claim\ndata: ${JSON.stringify({ claim })}\n\n`);
    };

    req.raw.on('close', cleanup);
    req.raw.on('aborted', cleanup);
    reply.raw.on('close', cleanup);
    reply.raw.on('finish', cleanup);
    reply.raw.on('error', cleanup);
    deps.activeSseStreams.add(closeStream);

    try {
      reply.raw.writeHead(200, headers);
      reply.raw.flushHeaders?.();
    } catch {
      closeStream();
      return;
    }

    unsubscribe = deps.eventBus.subscribe(session.eventId, session.passId, (updated) => {
      if (!isSessionStillValid()) {
        closeStream();
        return;
      }
      writeClaimEvent(serializeClaimRunner(updated));
    });

    heartbeat = setInterval(() => {
      if (!isSessionStillValid()) {
        closeStream();
        return;
      }
      safeWrite(': ping\n\n');
    }, deps.sseHeartbeatMs);
    heartbeat.unref?.();

    const current = deps.repo.getClaimByPassId(session.passId);
    writeClaimEvent(current !== null ? serializeClaimRunner(current) : null);
  });

  // GET /api/claim/download — decrypt and deliver unlocked full-resolution photo.
  app.get('/api/claim/download', { preHandler: [requirePassSession] }, async (req, reply) => {
    const session = req.passSession!;
    const claim = deps.repo.getClaimByPassId(session.passId);
    if (claim === null) {
      throw new NotFoundError('No claim found for this pass', { code: 'CLAIM_NOT_FOUND' });
    }

    const { plaintext, mimeType, offer } = await decryptClaimPhoto(claim, {
      config: deps.config,
      repo: deps.repo,
      blobStore: deps.blobStore,
      eventBus: deps.eventBus,
      logger: deps.logger,
      clock: deps.clock,
    });

    const updated = deps.repo.recordClaimDownload(claim.id, deps.clock());
    if (claim.deliveryStatus !== updated.deliveryStatus) {
      deps.eventBus.publish(updated);
    }

    const pass = deps.repo.getPassById(session.passId);
    const bibSeg = sanitizeFilenameSegment(pass?.bibNumber ?? 'runner', 'runner', 32);
    const codeSeg = sanitizeFilenameSegment(offer.photoCode, offer.id, 64);
    const ext = extensionForMime(mimeType);
    const filename = `bib-${bibSeg}-${codeSeg}.${ext}`;

    reply
      .header('Content-Type', mimeType)
      .header('Content-Length', String(plaintext.byteLength))
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff');

    return reply.send(plaintext);
  });
}
