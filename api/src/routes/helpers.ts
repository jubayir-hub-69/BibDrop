import {
  AppError,
  type FiberCurrency,
  type Logger,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  createLogger,
  decimalStringToShannons,
  isAppError,
  sha256Hex,
} from '@bibdrop/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import { type ApiConfig, type LogLevel, MAX_SQLITE_INT64 } from '../config.js';
import type {
  AdminSessionRecord,
  BibDropRepository,
  ClaimRecord,
  EventRecord,
  EventSummaryRecord,
  LedgerEntryRecord,
  OfferRecord,
  PassFilterStatus,
  PassListItem,
  PassRecord,
  PassSessionRecord,
  PhotographerRecord,
} from '../db/index.js';
import {
  ADMIN_SESSION_COOKIE,
  type MemoryRateLimiter,
  PASS_SESSION_COOKIE,
  assertSameOriginOrAllowed,
} from '../security/index.js';
import type { BlobStore } from '../storage/blob-store.js';

declare module 'fastify' {
  interface FastifyRequest {
    passSession?: PassSessionRecord;
    adminSession?: AdminSessionRecord;
    photographer?: PhotographerRecord;
    requestStartedAtMs?: number;
  }
}

export const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CONTROL_OR_WS_RE = /[\u0000-\u0020\u007F]/;

export const safeIdSchema = z
  .string()
  .regex(SAFE_ID_RE, 'Identifier must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$')
  .refine((v) => !WINDOWS_RESERVED_RE.test(v), 'Identifier must not be a reserved device name');

export const slugSchema = z
  .string()
  .regex(SLUG_RE, 'Slug must be lowercase alphanumeric with hyphens (1-128 chars)');

export function decimalShannonsSchema(
  label: string,
  options?: { allowZero?: boolean },
): z.ZodType<bigint> {
  const allowZero = options?.allowZero ?? false;
  return z.string().transform((raw, ctx) => {
    try {
      return decimalStringToShannons(raw, {
        label,
        allowZero,
        max: MAX_SQLITE_INT64,
        strict: true,
      });
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : `${label} must be a valid shannon string`,
      });
      return z.NEVER;
    }
  });
}

export function createDefaultLogger(logLevel: LogLevel): Logger {
  if (logLevel === 'silent') {
    return createLogger({
      service: 'bibdrop-api',
      level: 'error',
      sink: () => undefined,
    });
  }
  const mapped =
    logLevel === 'fatal'
      ? 'error'
      : logLevel === 'trace'
        ? 'debug'
        : logLevel;
  return createLogger({
    service: 'bibdrop-api',
    level: mapped,
  });
}

export function sanitizeFilenameSegment(value: string, fallback: string, maxLen = 48): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (cleaned.length === 0) {
    return fallback;
  }
  return cleaned.slice(0, maxLen);
}

export function extensionForMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    default:
      return 'bin';
  }
}

export function derivePassStatus(
  pass: Pick<PassRecord, 'revokedAtMs' | 'expiresAtMs'> & {
    claimPayoutStatus?: ClaimRecord['payoutStatus'] | null;
  },
  nowMs: number,
): PassFilterStatus {
  if (pass.revokedAtMs !== null) {
    return 'revoked';
  }
  if (pass.claimPayoutStatus === 'succeeded') {
    return 'claimed';
  }
  if (
    pass.claimPayoutStatus === 'pending' ||
    pass.claimPayoutStatus === 'dispatching' ||
    pass.claimPayoutStatus === 'inflight' ||
    pass.claimPayoutStatus === 'unknown_outcome'
  ) {
    return 'pending';
  }
  if (pass.expiresAtMs <= nowMs) {
    return 'expired';
  }
  return 'active';
}

// ---------------------------------------------------------------------------
// Explicit Allowlist DTO Serializers (never leak secrets or raw bigints)
// ---------------------------------------------------------------------------

export interface EventAdminDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sponsorName: string;
  sponsorNote: string | null;
  capShannons: string;
  reservedShannons: string;
  spentShannons: string;
  remainingShannons: string;
  priceShannons: string;
  maxFeeShannons: string;
  maxFeeRate: number;
  currency: FiberCurrency;
  status: EventRecord['status'];
  createdAtMs: number;
  updatedAtMs: number;
}

export function serializeEventAdmin(event: EventRecord): EventAdminDto {
  const remaining = event.capShannons - event.reservedShannons - event.spentShannons;
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    sponsorName: event.sponsorName,
    sponsorNote: event.sponsorNote,
    capShannons: event.capShannons.toString(10),
    reservedShannons: event.reservedShannons.toString(10),
    spentShannons: event.spentShannons.toString(10),
    remainingShannons: (remaining > 0n ? remaining : 0n).toString(10),
    priceShannons: event.priceShannons.toString(10),
    maxFeeShannons: event.maxFeeShannons.toString(10),
    maxFeeRate: event.maxFeeRate,
    currency: event.currency,
    status: event.status,
    createdAtMs: event.createdAtMs,
    updatedAtMs: event.updatedAtMs,
  };
}

export interface EventPublicDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sponsorName: string;
  sponsorNote: string | null;
  status: EventRecord['status'];
  currency: FiberCurrency;
  capReached: boolean;
}

export function serializeEventPublic(event: EventRecord): EventPublicDto {
  const required = event.priceShannons + event.maxFeeShannons;
  const remaining = event.capShannons - event.reservedShannons - event.spentShannons;
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    sponsorName: event.sponsorName,
    sponsorNote: event.sponsorNote,
    status: event.status,
    currency: event.currency,
    capReached: remaining < required,
  };
}

export interface EventSummaryDto {
  event: EventAdminDto;
  remainingShannons: string;
  photographers: EventSummaryRecord['photographers'];
  passes: EventSummaryRecord['passes'];
  offers: EventSummaryRecord['offers'];
  claims: EventSummaryRecord['claims'];
  claimsReservedSumShannons: string;
  claimsSpentSumShannons: string;
  ledgerCapSumShannons: string;
  ledgerReservedSumShannons: string;
  ledgerSpentSumShannons: string;
  reconciliationInvariantOk: boolean;
}

export function serializeEventSummary(summary: EventSummaryRecord): EventSummaryDto {
  return {
    event: serializeEventAdmin(summary.event),
    remainingShannons: summary.remainingShannons.toString(10),
    photographers: { ...summary.photographers },
    passes: { ...summary.passes },
    offers: { ...summary.offers },
    claims: { ...summary.claims },
    claimsReservedSumShannons: summary.claimsReservedSumShannons.toString(10),
    claimsSpentSumShannons: summary.claimsSpentSumShannons.toString(10),
    ledgerCapSumShannons: summary.ledgerCapSumShannons.toString(10),
    ledgerReservedSumShannons: summary.ledgerReservedSumShannons.toString(10),
    ledgerSpentSumShannons: summary.ledgerSpentSumShannons.toString(10),
    reconciliationInvariantOk: summary.reconciliationInvariantOk,
  };
}

export interface PhotographerDto {
  id: string;
  eventId: string;
  displayName: string;
  fiberPubkey: string;
  apiKeyPrefix: string;
  status: PhotographerRecord['status'];
  createdAtMs: number;
  updatedAtMs: number;
}

export function serializePhotographer(photographer: PhotographerRecord): PhotographerDto {
  return {
    id: photographer.id,
    eventId: photographer.eventId,
    displayName: photographer.displayName,
    fiberPubkey: photographer.fiberPubkey,
    apiKeyPrefix: photographer.apiKeyPrefix,
    status: photographer.status,
    createdAtMs: photographer.createdAtMs,
    updatedAtMs: photographer.updatedAtMs,
  };
}

export interface PassPublicDto {
  id: string;
  eventId: string;
  bibNumber: string;
  runnerLabel: string | null;
  expiresAtMs: number;
  createdAtMs: number;
}

export function serializePassPublic(pass: PassRecord): PassPublicDto {
  return {
    id: pass.id,
    eventId: pass.eventId,
    bibNumber: pass.bibNumber,
    runnerLabel: pass.runnerLabel,
    expiresAtMs: pass.expiresAtMs,
    createdAtMs: pass.createdAtMs,
  };
}

export interface PassAdminDto {
  id: string;
  eventId: string;
  bibNumber: string;
  runnerLabel: string | null;
  expiresAtMs: number;
  revokedAtMs: number | null;
  createdAtMs: number;
  status: PassFilterStatus;
  offerCount?: number;
  claimId?: string | null;
  claimPayoutStatus?: ClaimRecord['payoutStatus'] | null;
  claimDeliveryStatus?: ClaimRecord['deliveryStatus'] | null;
  claimOfferId?: string | null;
}

export function serializePassAdmin(pass: PassRecord | PassListItem, nowMs: number): PassAdminDto {
  const base: PassAdminDto = {
    id: pass.id,
    eventId: pass.eventId,
    bibNumber: pass.bibNumber,
    runnerLabel: pass.runnerLabel,
    expiresAtMs: pass.expiresAtMs,
    revokedAtMs: pass.revokedAtMs,
    createdAtMs: pass.createdAtMs,
    status: derivePassStatus(pass, nowMs),
  };
  if ('offerCount' in pass) {
    base.offerCount = pass.offerCount;
    base.claimId = pass.claimId;
    base.claimPayoutStatus = pass.claimPayoutStatus;
    base.claimDeliveryStatus = pass.claimDeliveryStatus;
    base.claimOfferId = pass.claimOfferId;
  }
  return base;
}

export interface OfferPublicDto {
  id: string;
  photoCode: string;
  title: string | null;
  width: number;
  height: number;
  previewUrl: string;
  status: OfferRecord['status'];
  invoiceExpiresAtMs: number;
  isExpired: boolean;
}

export function serializeOfferPublic(offer: OfferRecord, nowMs: number): OfferPublicDto {
  return {
    id: offer.id,
    photoCode: offer.photoCode,
    title: offer.title,
    width: offer.width,
    height: offer.height,
    previewUrl: `/api/claim/offers/${encodeURIComponent(offer.id)}/preview`,
    status: offer.status,
    invoiceExpiresAtMs: offer.invoiceExpiresAtMs,
    isExpired: offer.invoiceExpiresAtMs <= nowMs,
  };
}

export interface OfferBaseDto {
  id: string;
  eventId: string;
  photographerId: string;
  photoCode: string;
  title: string | null;
  mimeType: string;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  previewMimeType: string;
  priceShannons: string;
  paymentHash: string;
  invoiceExpiresAtMs: number;
  status: OfferRecord['status'];
  createdAtMs: number;
  updatedAtMs: number;
}

export function serializeOfferBase(offer: OfferRecord): OfferBaseDto {
  return {
    id: offer.id,
    eventId: offer.eventId,
    photographerId: offer.photographerId,
    photoCode: offer.photoCode,
    title: offer.title,
    mimeType: offer.mimeType,
    width: offer.width,
    height: offer.height,
    plaintextBytes: offer.plaintextBytes,
    ciphertextBytes: offer.ciphertextBytes,
    ciphertextSha256: offer.ciphertextSha256,
    previewMimeType: offer.previewMimeType,
    priceShannons: offer.priceShannons.toString(10),
    paymentHash: offer.paymentHash,
    invoiceExpiresAtMs: offer.invoiceExpiresAtMs,
    status: offer.status,
    createdAtMs: offer.createdAtMs,
    updatedAtMs: offer.updatedAtMs,
  };
}

export interface OfferAdminDto extends OfferBaseDto {
  previewUrl: string;
}

export function serializeOfferAdmin(offer: OfferRecord): OfferAdminDto {
  return {
    ...serializeOfferBase(offer),
    previewUrl: `/api/admin/offers/${encodeURIComponent(offer.id)}/preview`,
  };
}

export interface ClaimRunnerDto {
  id: string;
  eventId: string;
  offerId: string;
  payoutStatus: ClaimRecord['payoutStatus'];
  deliveryStatus: ClaimRecord['deliveryStatus'];
  paymentHashMasked: string;
  preimageMasked: string | null;
  failureReason: string | null;
  repairReason: string | null;
  downloadCount: number;
  downloadUrl: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  settledAtMs: number | null;
  firstDeliveredAtMs: number | null;
}

export function serializeClaimRunner(claim: ClaimRecord): ClaimRunnerDto {
  const downloadable =
    claim.payoutStatus === 'succeeded' &&
    (claim.deliveryStatus === 'unlocked' || claim.deliveryStatus === 'delivered');
  return {
    id: claim.id,
    eventId: claim.eventId,
    offerId: claim.offerId,
    payoutStatus: claim.payoutStatus,
    deliveryStatus: claim.deliveryStatus,
    paymentHashMasked: claim.paymentHashMasked,
    preimageMasked: claim.preimageMasked,
    failureReason: claim.payoutStatus === 'failed' ? claim.fiberFailedError : null,
    repairReason: claim.deliveryStatus === 'needs_repair' ? claim.repairReason : null,
    downloadCount: claim.downloadCount,
    downloadUrl: downloadable ? '/api/claim/download' : null,
    createdAtMs: claim.createdAtMs,
    updatedAtMs: claim.updatedAtMs,
    settledAtMs: claim.settledAtMs,
    firstDeliveredAtMs: claim.firstDeliveredAtMs,
    ...(claim.bibNumber !== undefined ? { bibNumber: claim.bibNumber } : {}),
    ...(claim.photoCode !== undefined ? { photoCode: claim.photoCode } : {}),
  };
}

export interface ClaimAdminDto {
  id: string;
  eventId: string;
  passId: string;
  offerId: string;
  photographerId: string;
  paymentHash: string;
  paymentHashMasked: string;
  preimageMasked: string | null;
  priceShannons: string;
  reservedFeeShannons: string;
  reservedActiveShannons: string;
  actualFeeShannons: string | null;
  feeReconciled: boolean;
  payoutStatus: ClaimRecord['payoutStatus'];
  deliveryStatus: ClaimRecord['deliveryStatus'];
  fiberFailedError: string | null;
  repairReason: string | null;
  dispatchAttempts: number;
  dispatchLeaseOwner: string | null;
  dispatchLeaseExpiresAtMs: number | null;
  downloadCount: number;
  createdAtMs: number;
  updatedAtMs: number;
  settledAtMs: number | null;
  firstDeliveredAtMs: number | null;
  bibNumber?: string | null;
  photoCode?: string | null;
}

export function serializeClaimAdmin(claim: ClaimRecord): ClaimAdminDto {
  return {
    id: claim.id,
    eventId: claim.eventId,
    passId: claim.passId,
    offerId: claim.offerId,
    photographerId: claim.photographerId,
    paymentHash: claim.paymentHash,
    paymentHashMasked: claim.paymentHashMasked,
    preimageMasked: claim.preimageMasked,
    priceShannons: claim.priceShannons.toString(10),
    reservedFeeShannons: claim.reservedFeeShannons.toString(10),
    reservedActiveShannons: claim.reservedActiveShannons.toString(10),
    actualFeeShannons:
      claim.actualFeeShannons !== null ? claim.actualFeeShannons.toString(10) : null,
    feeReconciled: claim.feeReconciled,
    payoutStatus: claim.payoutStatus,
    deliveryStatus: claim.deliveryStatus,
    fiberFailedError: claim.fiberFailedError,
    repairReason: claim.repairReason,
    dispatchAttempts: claim.dispatchAttempts,
    dispatchLeaseOwner: claim.dispatchLeaseOwner,
    dispatchLeaseExpiresAtMs: claim.dispatchLeaseExpiresAtMs,
    downloadCount: claim.downloadCount,
    createdAtMs: claim.createdAtMs,
    updatedAtMs: claim.updatedAtMs,
    settledAtMs: claim.settledAtMs,
    firstDeliveredAtMs: claim.firstDeliveredAtMs,
    ...(claim.bibNumber !== undefined ? { bibNumber: claim.bibNumber } : {}),
    ...(claim.photoCode !== undefined ? { photoCode: claim.photoCode } : {}),
  };
}

export interface LedgerEntryDto {
  id: number;
  eventId: string;
  claimId: string | null;
  entryType: LedgerEntryRecord['entryType'];
  deltaCapShannons: string;
  deltaReservedShannons: string;
  deltaSpentShannons: string;
  paymentHash: string | null;
  note: string | null;
  createdAtMs: number;
}

export function serializeLedgerEntry(entry: LedgerEntryRecord): LedgerEntryDto {
  return {
    id: entry.id,
    eventId: entry.eventId,
    claimId: entry.claimId,
    entryType: entry.entryType,
    deltaCapShannons: entry.deltaCapShannons.toString(10),
    deltaReservedShannons: entry.deltaReservedShannons.toString(10),
    deltaSpentShannons: entry.deltaSpentShannons.toString(10),
    paymentHash: entry.paymentHash,
    note: entry.note,
    createdAtMs: entry.createdAtMs,
  };
}

// ---------------------------------------------------------------------------
// Auth, CSRF & Rate-Limit Guards
// ---------------------------------------------------------------------------

function getAllowedOrigins(config: Pick<ApiConfig, 'corsOrigins'>): readonly string[] {
  return config.corsOrigins;
}

export function assertOptionalOriginAllowed(
  req: FastifyRequest,
  config: Pick<ApiConfig, 'corsOrigins'>,
): void {
  if (req.headers.origin !== undefined || req.headers.referer !== undefined) {
    assertSameOriginOrAllowed(req, getAllowedOrigins(config));
  }
}

export function createCsrfPreHandler(config: Pick<ApiConfig, 'corsOrigins'>) {
  return async function csrfOriginGuard(req: FastifyRequest): Promise<void> {
    assertSameOriginOrAllowed(req, getAllowedOrigins(config));
  };
}

export function createRequirePassSession(repo: BibDropRepository, clock: () => number) {
  return async function requirePassSession(req: FastifyRequest): Promise<void> {
    const raw = req.cookies?.[PASS_SESSION_COOKIE];
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || CONTROL_OR_WS_RE.test(raw)) {
      throw new UnauthorizedError('Valid pass session required');
    }
    const session = repo.getValidPassSessionByHash(sha256Hex(raw), clock());
    if (session === null) {
      throw new UnauthorizedError('Valid pass session required');
    }
    req.passSession = session;
  };
}

export function createRequireAdminSession(repo: BibDropRepository, clock: () => number) {
  return async function requireAdminSession(req: FastifyRequest): Promise<void> {
    const raw = req.cookies?.[ADMIN_SESSION_COOKIE];
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || CONTROL_OR_WS_RE.test(raw)) {
      throw new UnauthorizedError('Admin authentication required');
    }
    const session = repo.getValidAdminSessionByHash(sha256Hex(raw), clock());
    if (session === null) {
      throw new UnauthorizedError('Admin authentication required');
    }
    req.adminSession = session;
  };
}

export function createRequireSellerAuth(repo: BibDropRepository) {
  return async function requireSellerAuth(req: FastifyRequest): Promise<void> {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') {
      throw new UnauthorizedError('Bearer API key required');
    }
    const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
    const apiKey = match?.[1];
    if (apiKey === undefined || apiKey.length < 16 || apiKey.length > 512 || CONTROL_OR_WS_RE.test(apiKey)) {
      throw new UnauthorizedError('Bearer API key required');
    }
    const photographer = repo.getPhotographerByApiKeyHash(sha256Hex(apiKey));
    if (photographer === null || photographer.status !== 'active') {
      throw new UnauthorizedError('Invalid or revoked photographer API key');
    }
    req.photographer = photographer;
  };
}

export function enforceRateLimit(
  limiter: MemoryRateLimiter,
  key: string,
  reply: FastifyReply,
  message = 'Too many requests; please try again shortly',
): void {
  const res = limiter.consume(key);
  if (!res.allowed) {
    reply.header('Retry-After', String(res.retryAfterSeconds));
    throw new AppError(message, 'RATE_LIMITED', 429, {
      details: { retryAfterSeconds: res.retryAfterSeconds },
    });
  }
}

export function ensureNotRateLimitedPeek(
  limiter: MemoryRateLimiter,
  key: string,
  reply: FastifyReply,
  message = 'Too many failed attempts; please try again shortly',
): void {
  const res = limiter.peek(key);
  if (!res.allowed) {
    reply.header('Retry-After', String(res.retryAfterSeconds));
    throw new AppError(message, 'RATE_LIMITED', 429, {
      details: { retryAfterSeconds: res.retryAfterSeconds },
    });
  }
}

// ---------------------------------------------------------------------------
// Preview Streaming (ETag + 304)
// ---------------------------------------------------------------------------

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (typeof header !== 'string' || header.trim().length === 0) {
    return false;
  }
  const trimmed = header.trim();
  if (trimmed === '*') {
    return true;
  }
  const normalizedTarget = etag.replace(/^W\//, '');
  for (const part of trimmed.split(',')) {
    const candidate = part.trim().replace(/^W\//, '');
    if (candidate === normalizedTarget) {
      return true;
    }
  }
  return false;
}

export async function sendPreviewBlob(
  req: FastifyRequest,
  reply: FastifyReply,
  blobStore: BlobStore,
  offer: OfferRecord,
): Promise<FastifyReply> {
  const info = await blobStore.stat(offer.previewRelPath);
  if (info === null) {
    throw new NotFoundError('Offer preview not found', { code: 'PREVIEW_NOT_FOUND' });
  }
  const etag = `"${sha256Hex(`${offer.previewRelPath}:${info.bytes}:${Math.trunc(info.mtimeMs)}`).slice(0, 32)}"`;

  reply
    .header('ETag', etag)
    .header('Cache-Control', 'private, max-age=300')
    .header('X-Content-Type-Options', 'nosniff');

  if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
    return reply.code(304).send();
  }

  reply
    .header('Content-Type', offer.previewMimeType)
    .header('Content-Length', String(info.bytes));
  return reply.send(blobStore.createReadStream(offer.previewRelPath));
}

// ---------------------------------------------------------------------------
// Unified Error & 404 Handlers
// ---------------------------------------------------------------------------

export function formatZodError(err: ZodError): ValidationError {
  const issues = err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  return new ValidationError('Request validation failed', {
    code: 'VALIDATION_ERROR',
    details: { issues },
  });
}

export function registerErrorHandlers(app: FastifyInstance, logger: Logger): void {
  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send({
      code: 'NOT_FOUND',
      message: 'Route not found',
      statusCode: 404,
    });
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (reply.sent) {
      return;
    }

    if (isAppError(err)) {
      if (err.statusCode >= 500) {
        logger.error('Request failed with server AppError', {
          code: err.code,
          statusCode: err.statusCode,
          method: req.method,
          route: req.routeOptions?.url ?? 'unknown',
        });
      }
      void reply.code(err.statusCode).send(err.toJSON());
      return;
    }

    if (err instanceof ZodError) {
      const formatted = formatZodError(err);
      void reply.code(400).send(formatted.toJSON());
      return;
    }

    const fastifyErr = err as { code?: unknown; statusCode?: unknown; message?: unknown };
    const errCode = typeof fastifyErr?.code === 'string' ? fastifyErr.code : undefined;
    const statusCode = typeof fastifyErr?.statusCode === 'number' ? fastifyErr.statusCode : undefined;

    if (errCode === 'FST_REQ_FILE_TOO_LARGE') {
      void reply.code(413).send({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Uploaded file exceeds maximum allowed size',
        statusCode: 413,
      });
      return;
    }

    if (
      errCode === 'FST_FILES_LIMIT' ||
      errCode === 'FST_FIELDS_LIMIT' ||
      errCode === 'FST_PARTS_LIMIT' ||
      errCode === 'FST_PROTO_VIOLATION' ||
      errCode === 'FST_INVALID_MULTIPART_CONTENT_TYPE'
    ) {
      void reply.code(400).send({
        code: 'INVALID_MULTIPART',
        message: 'Malformed or excessive multipart upload',
        statusCode: 400,
      });
      return;
    }

    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      const safeMessage =
        errCode === 'FST_ERR_CTP_INVALID_JSON_BODY'
          ? 'Request body is not valid JSON'
          : errCode === 'FST_ERR_CTP_EMPTY_JSON_BODY'
            ? 'Request body cannot be empty'
            : errCode === 'FST_ERR_CTP_INVALID_MEDIA_TYPE'
              ? 'Unsupported Content-Type'
              : errCode === 'FST_ERR_CTP_BODY_TOO_LARGE'
                ? 'Request body is too large'
                : 'Bad request';
      void reply.code(statusCode).send({
        code: errCode ?? 'BAD_REQUEST',
        message: safeMessage,
        statusCode,
      });
      return;
    }

    logger.error('Unhandled request error', {
      method: req.method,
      route: req.routeOptions?.url ?? 'unknown',
      errName: err instanceof Error ? err.name : typeof err,
      errCode,
      message: err instanceof Error ? err.message : 'Unexpected error',
    });
    void reply.code(500).send({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
      statusCode: 500,
    });
  });
}
