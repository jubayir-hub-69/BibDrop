import {
  AppError,
  ConflictError,
  type Logger,
  NotFoundError,
  OfferDecryptionError,
  ValidationError,
  decryptOfferAssetWithTag,
  fiberHash256Schema,
  sealSecret,
  sha256Hex,
  unsealSecret,
  verifyPreimageMatchesHash,
} from '@bibdrop/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ClaimEventBus } from '../claims/events.js';
import type { ApiConfig } from '../config.js';
import type { BibDropRepository } from '../db/index.js';
import {
  type FiberRpcClient,
  isFiberRpcError,
  isFiberTransportError,
  validateStagedInvoice,
} from '../fiber/index.js';
import type { BlobStore } from '../storage/blob-store.js';
import {
  createRequireSellerAuth,
  decimalShannonsSchema,
  extensionForMime,
  safeIdSchema,
  serializeOfferBase,
} from './helpers.js';

export interface SellerRouteDeps {
  config: ApiConfig;
  repo: BibDropRepository;
  blobStore: BlobStore;
  fiberClient: FiberRpcClient;
  eventBus: ClaimEventBus;
  logger: Logger;
  clock: () => number;
}

const SUPPORTED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const FORBIDDEN_KEYS = new Set([
  'paymentpreimage',
  'paymentpreimagehex',
  'preimage',
  'preimagehex',
  'sealedpreimage',
  'plaintext',
  'plaintexthex',
  'plaintextbase64',
  'plaintextb64',
  'plaintextdata',
  'plaintextbuffer',
  'rawimage',
  'master',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/g, '');
}

function assertNoForbiddenMetadataKeys(value: unknown, seen = new WeakSet<object>()): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoForbiddenMetadataKeys(item, seen);
    }
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(normalizeKey(key))) {
      throw new ValidationError(`Forbidden metadata field rejected: ${key}`, {
        code: 'FORBIDDEN_FIELD',
      });
    }
    assertNoForbiddenMetadataKeys(val, seen);
  }
}

const stageMetadataSchema = z
  .object({
    eventId: safeIdSchema,
    offerId: safeIdSchema,
    photoCode: z.string().trim().min(1).max(128),
    title: z.string().max(240).nullable().optional(),
    mimeType: z.enum(SUPPORTED_IMAGE_MIMES),
    width: z.number().int().min(1).max(20_000),
    height: z.number().int().min(1).max(20_000),
    plaintextBytes: z.number().int().min(1),
    ciphertextBytes: z.number().int().min(17),
    ciphertextSha256: z.string().regex(/^[0-9a-f]{64}$/, 'ciphertextSha256 must be 64 lowercase hex chars'),
    ivHex: z.string().regex(/^[0-9a-f]{24}$/, 'ivHex must be 24 lowercase hex chars'),
    authTagHex: z.string().regex(/^[0-9a-f]{32}$/, 'authTagHex must be 32 lowercase hex chars'),
    derivationSecretHex: z
      .string()
      .regex(/^[0-9a-f]{64}$/, 'derivationSecretHex must be 64 lowercase hex chars'),
    previewMimeType: z.enum(SUPPORTED_IMAGE_MIMES),
    priceShannons: decimalShannonsSchema('priceShannons', { allowZero: false }),
    paymentHash: fiberHash256Schema,
    invoiceRaw: z.string().trim().min(16).max(32_768),
    invoiceExpiresAtMs: z.number().int().positive(),
    bibNumber: z.string().trim().max(64).nullable().optional(),
  })
  .strict();

const repairMetadataSchema = z
  .object({
    eventId: safeIdSchema,
    offerId: safeIdSchema,
    photoCode: z.string().trim().min(1).max(128).optional(),
    title: z.string().max(240).nullable().optional(),
    mimeType: z.enum(SUPPORTED_IMAGE_MIMES),
    width: z.number().int().min(1).max(20_000),
    height: z.number().int().min(1).max(20_000),
    plaintextBytes: z.number().int().min(1),
    ciphertextBytes: z.number().int().min(17),
    ciphertextSha256: z.string().regex(/^[0-9a-f]{64}$/, 'ciphertextSha256 must be 64 lowercase hex chars'),
    ivHex: z.string().regex(/^[0-9a-f]{24}$/, 'ivHex must be 24 lowercase hex chars'),
    authTagHex: z.string().regex(/^[0-9a-f]{32}$/, 'authTagHex must be 32 lowercase hex chars'),
    derivationSecretHex: z
      .string()
      .regex(/^[0-9a-f]{64}$/, 'derivationSecretHex must be 64 lowercase hex chars'),
    previewMimeType: z.enum(SUPPORTED_IMAGE_MIMES),
    priceShannons: decimalShannonsSchema('priceShannons', { allowZero: false }).optional(),
    paymentHash: fiberHash256Schema,
    invoiceRaw: z.string().trim().min(16).max(32_768).optional(),
    invoiceExpiresAtMs: z.number().int().positive().optional(),
    bibNumber: z.string().trim().max(64).nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
  })
  .strict();

const offerIdParamsSchema = z.object({
  offerId: safeIdSchema,
});

const eventIdParamsSchema = z.object({
  eventId: safeIdSchema,
});

const listSellerOffersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  search: z.string().max(128).optional(),
  status: z.enum(['staged', 'claimed', 'expired', 'revoked', 'repair_pending']).optional(),
});

interface ParsedMultipartOffer {
  metadataRaw: string;
  ciphertext: Buffer;
  preview: Buffer | null;
}

async function parseMultipartOffer(
  req: FastifyRequest,
  requirePreview: boolean,
): Promise<ParsedMultipartOffer> {
  if (!req.isMultipart()) {
    throw new ValidationError('Content-Type must be multipart/form-data');
  }

  let metadataRaw: string | undefined;
  let ciphertext: Buffer | undefined;
  let preview: Buffer | undefined;
  let validationErr: AppError | undefined;

  for await (const part of req.parts()) {
    const fieldName = part.fieldname;

    if (FORBIDDEN_KEYS.has(normalizeKey(fieldName))) {
      if (part.type === 'file') {
        part.file.resume();
      }
      validationErr ??= new ValidationError(`Forbidden multipart part rejected: ${fieldName}`, {
        code: 'FORBIDDEN_FIELD',
      });
      continue;
    }

    if (part.type === 'field') {
      if (fieldName !== 'metadata') {
        validationErr ??= new ValidationError(`Unexpected multipart field: ${fieldName}`);
        continue;
      }
      if (metadataRaw !== undefined) {
        validationErr ??= new ValidationError('Duplicate multipart field: metadata');
        continue;
      }
      if (typeof part.value !== 'string') {
        validationErr ??= new ValidationError('metadata field must be a JSON string');
        continue;
      }
      metadataRaw = part.value;
    } else {
      if (fieldName !== 'ciphertext' && fieldName !== 'preview') {
        part.file.resume();
        validationErr ??= new ValidationError(`Unexpected multipart file part: ${fieldName}`);
        continue;
      }
      if (fieldName === 'ciphertext' && ciphertext !== undefined) {
        part.file.resume();
        validationErr ??= new ValidationError('Duplicate multipart file part: ciphertext');
        continue;
      }
      if (fieldName === 'preview' && preview !== undefined) {
        part.file.resume();
        validationErr ??= new ValidationError('Duplicate multipart file part: preview');
        continue;
      }

      const buf = await part.toBuffer();
      if (part.file.truncated) {
        throw new AppError('Uploaded file exceeds maximum allowed size', 'PAYLOAD_TOO_LARGE', 413);
      }
      if (fieldName === 'ciphertext') {
        ciphertext = buf;
      } else {
        preview = buf;
      }
    }
  }

  if (validationErr !== undefined) {
    throw validationErr;
  }
  if (metadataRaw === undefined) {
    throw new ValidationError('Missing required multipart field: metadata');
  }
  if (ciphertext === undefined) {
    throw new ValidationError('Missing required multipart file: ciphertext');
  }
  if (requirePreview && preview === undefined) {
    throw new ValidationError('Missing required multipart file: preview');
  }

  return { metadataRaw, ciphertext, preview: preview ?? null };
}

function parseRawMetadataJson(metadataRaw: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(metadataRaw);
  } catch {
    throw new ValidationError('metadata field must be valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('metadata field must be a JSON object');
  }
  assertNoForbiddenMetadataKeys(parsed);
  return parsed;
}

function verifyCiphertextIntegrity(
  ciphertext: Buffer,
  expected: {
    plaintextBytes: number;
    ciphertextBytes: number;
    ciphertextSha256: string;
    authTagHex: string;
  },
): void {
  if (expected.ciphertextBytes !== expected.plaintextBytes + 16) {
    throw new ValidationError('ciphertextBytes must equal plaintextBytes + 16');
  }
  if (ciphertext.byteLength !== expected.ciphertextBytes) {
    throw new ValidationError(
      `Uploaded ciphertext byte length (${ciphertext.byteLength}) does not match metadata.ciphertextBytes (${expected.ciphertextBytes})`,
    );
  }
  const trailingTagHex = ciphertext.subarray(ciphertext.byteLength - 16).toString('hex');
  if (trailingTagHex !== expected.authTagHex) {
    throw new ValidationError('Trailing 16 bytes of ciphertext do not match metadata.authTagHex');
  }
  const actualSha256 = sha256Hex(ciphertext);
  if (actualSha256 !== expected.ciphertextSha256) {
    throw new ValidationError('Uploaded ciphertext SHA-256 does not match metadata.ciphertextSha256', {
      code: 'CIPHERTEXT_HASH_MISMATCH',
    });
  }
}

function allocateBlobRelPath(
  blobStore: BlobStore,
  eventId: string,
  kind: 'enc' | 'pre',
  offerId: string,
  ext: string,
): string {
  return blobStore.buildUniqueRelPath({ eventId, kind, offerId, ext });
}

async function cleanupOrphanedBlobs(
  blobStore: BlobStore,
  repo: BibDropRepository,
  offerId: string,
  writtenPaths: readonly string[],
  logger: Logger,
): Promise<void> {
  const current = repo.getOfferById(offerId);
  const protectedPaths = new Set<string>();
  if (current !== null) {
    protectedPaths.add(current.encryptedRelPath);
    protectedPaths.add(current.previewRelPath);
  }
  for (const relPath of writtenPaths) {
    if (protectedPaths.has(relPath)) {
      continue;
    }
    await blobStore.removeIfExists(relPath).catch((err) => {
      logger.warn('Failed removing orphaned staged blob', { relPath, err });
    });
  }
}

export async function registerSellerRoutes(
  app: FastifyInstance,
  deps: SellerRouteDeps,
): Promise<void> {
  const requireSellerAuth = createRequireSellerAuth(deps.repo);

  // GET /api/seller/health
  app.get('/api/seller/health', { preHandler: [requireSellerAuth] }, async (req) => {
    const photographer = req.photographer!;
    return {
      ok: true,
      photographerId: photographer.id,
      eventId: photographer.eventId,
      displayName: photographer.displayName,
      fiberPubkey: photographer.fiberPubkey,
    };
  });

  // GET /api/seller/events/:eventId/offers
  app.get(
    '/api/seller/events/:eventId/offers',
    { preHandler: [requireSellerAuth] },
    async (req) => {
      const photographer = req.photographer!;
      const { eventId } = eventIdParamsSchema.parse(req.params);
      if (eventId !== photographer.eventId) {
        throw new AppError('Photographer is not authorized for this event', 'FORBIDDEN', 403);
      }
      const query = listSellerOffersQuerySchema.parse(req.query);
      const result = deps.repo.listOffers(eventId, {
        page: query.page,
        limit: query.limit ?? query.pageSize,
        search: query.search,
        status: query.status,
        photographerId: photographer.id,
      });
      return {
        ...result,
        items: result.items.map(serializeOfferBase),
      };
    },
  );

  // POST /api/seller/offers/stage
  app.post(
    '/api/seller/offers/stage',
    { preHandler: [requireSellerAuth] },
    async (req, reply) => {
      const photographer = req.photographer!;
      const { metadataRaw, ciphertext, preview } = await parseMultipartOffer(req, true);
      const rawJson = parseRawMetadataJson(metadataRaw);
      const metadata = stageMetadataSchema.parse(rawJson);

      if (metadata.eventId !== photographer.eventId) {
        throw new AppError('Offer eventId does not match authenticated photographer event', 'FORBIDDEN', 403);
      }
      if (preview === null || preview.byteLength === 0) {
        throw new ValidationError('Uploaded preview must not be empty');
      }

      verifyCiphertextIntegrity(ciphertext, metadata);

      const event = deps.repo.getEventById(photographer.eventId);
      if (event === null) {
        throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
      }
      if (metadata.priceShannons !== event.priceShannons) {
        throw new ValidationError(
          `Offer priceShannons (${metadata.priceShannons.toString(10)}) does not match event priceShannons (${event.priceShannons.toString(10)})`,
          { code: 'PRICE_MISMATCH' },
        );
      }

      const nowMs = deps.clock();
      let parsedInvoice;
      try {
        parsedInvoice = await deps.fiberClient.parseInvoice(metadata.invoiceRaw);
      } catch (err) {
        if (isFiberTransportError(err)) {
          throw new AppError('Fiber node is currently unavailable to verify invoice', 'FIBER_UNAVAILABLE', 503);
        }
        if (isFiberRpcError(err)) {
          throw new ValidationError(`Invoice could not be parsed: ${err.message}`, {
            code: 'INVOICE_PARSE_FAILED',
          });
        }
        throw err;
      }

      const validated = validateStagedInvoice({
        parsed: parsedInvoice.invoice,
        rawInvoice: metadata.invoiceRaw,
        expectedCurrency: event.currency,
        expectedPayeePubkey: photographer.fiberPubkey,
        expectedAmountShannons: event.priceShannons,
        expectedPaymentHash: metadata.paymentHash,
        minRemainingSeconds: deps.config.minInvoiceRemainingSeconds,
        nowMs,
        rejectMpp: true,
      });

      if (
        validated.expiresAtMs > BigInt(Number.MAX_SAFE_INTEGER) ||
        BigInt(metadata.invoiceExpiresAtMs) !== validated.expiresAtMs
      ) {
        throw new ValidationError(
          'metadata.invoiceExpiresAtMs does not match parsed invoice timestamp + expiry * 1000',
          {
            code: 'INVOICE_EXPIRY_MISMATCH',
          },
        );
      }

      const existing = deps.repo.getOfferById(metadata.offerId);
      if (existing !== null) {
        if (existing.eventId !== photographer.eventId || existing.photographerId !== photographer.id) {
          throw new ConflictError('Offer belongs to a different event or photographer', {
            code: 'OFFER_OWNERSHIP_MISMATCH',
          });
        }
        if (existing.status !== 'staged' && existing.status !== 'expired') {
          throw new ConflictError(`Cannot replace offer in status "${existing.status}"`, {
            code: 'OFFER_NOT_REPLACEABLE',
          });
        }
      }

      const sealedDerivationSecret = sealSecret(
        metadata.derivationSecretHex,
        deps.config.sponsorSealKey,
        `offer:${metadata.offerId}`,
      );

      const previewExt = extensionForMime(metadata.previewMimeType);
      const encryptedRelPath = allocateBlobRelPath(
        deps.blobStore,
        photographer.eventId,
        'enc',
        metadata.offerId,
        'bin',
      );
      const previewRelPath = allocateBlobRelPath(
        deps.blobStore,
        photographer.eventId,
        'pre',
        metadata.offerId,
        previewExt,
      );

      const writtenPaths: string[] = [];
      try {
        await deps.blobStore.writeAtomic(encryptedRelPath, ciphertext);
        writtenPaths.push(encryptedRelPath);
        await deps.blobStore.writeAtomic(previewRelPath, preview);
        writtenPaths.push(previewRelPath);

        const staged = deps.repo.stageOffer({
          offerId: metadata.offerId,
          eventId: photographer.eventId,
          photographerId: photographer.id,
          photoCode: metadata.photoCode,
          title: metadata.title ?? null,
          mimeType: metadata.mimeType,
          width: metadata.width,
          height: metadata.height,
          plaintextBytes: metadata.plaintextBytes,
          ciphertextBytes: metadata.ciphertextBytes,
          ciphertextSha256: metadata.ciphertextSha256,
          ivHex: metadata.ivHex,
          authTagHex: metadata.authTagHex,
          sealedDerivationSecret,
          encryptedRelPath,
          previewRelPath,
          previewMimeType: metadata.previewMimeType,
          priceShannons: metadata.priceShannons,
          paymentHash: metadata.paymentHash,
          invoiceRaw: metadata.invoiceRaw,
          invoiceExpiresAtMs: Number(validated.expiresAtMs),
          bibNumber: metadata.bibNumber ?? null,
          nowMs,
        });

        for (const oldPath of staged.replacedPaths) {
          await deps.blobStore.removeIfExists(oldPath).catch((err) => {
            deps.logger.warn('Failed removing replaced blob after stage commit', { oldPath, err });
          });
        }

        return reply.code(staged.created ? 201 : 200).send({
          ok: true,
          created: staged.created,
          autoLinkedPassCount: staged.autoLinkedPassCount,
          offer: serializeOfferBase(staged.offer),
        });
      } catch (err) {
        await cleanupOrphanedBlobs(deps.blobStore, deps.repo, metadata.offerId, writtenPaths, deps.logger);
        throw err;
      }
    },
  );

  // POST /api/seller/offers/:offerId/repair
  app.post(
    '/api/seller/offers/:offerId/repair',
    { preHandler: [requireSellerAuth] },
    async (req, reply) => {
      const photographer = req.photographer!;
      const { offerId } = offerIdParamsSchema.parse(req.params);
      const { metadataRaw, ciphertext, preview } = await parseMultipartOffer(req, false);
      const rawJson = parseRawMetadataJson(metadataRaw);
      const metadata = repairMetadataSchema.parse(rawJson);

      if (metadata.offerId !== offerId) {
        throw new ValidationError('metadata.offerId must match URL :offerId parameter');
      }
      if (metadata.eventId !== photographer.eventId) {
        throw new AppError('Offer eventId does not match authenticated photographer event', 'FORBIDDEN', 403);
      }

      const existingOffer = deps.repo.getOfferById(offerId);
      if (existingOffer === null) {
        throw new NotFoundError('Offer not found', { code: 'OFFER_NOT_FOUND' });
      }
      if (
        existingOffer.eventId !== photographer.eventId ||
        existingOffer.photographerId !== photographer.id
      ) {
        throw new AppError('Offer belongs to a different photographer or event', 'FORBIDDEN', 403);
      }

      const claim = deps.repo.getClaimByPaymentHash(existingOffer.paymentHash);
      if (
        claim === null ||
        claim.offerId !== existingOffer.id ||
        claim.payoutStatus !== 'succeeded' ||
        claim.deliveryStatus !== 'needs_repair'
      ) {
        throw new ConflictError('Offer does not have a succeeded claim awaiting repair', {
          code: 'OFFER_NOT_NEEDS_REPAIR',
        });
      }

      if (metadata.paymentHash.toLowerCase() !== claim.paymentHash.toLowerCase()) {
        throw new ConflictError('Repair paymentHash must match the original settled claim paymentHash', {
          code: 'REPAIR_PAYMENT_HASH_MISMATCH',
        });
      }

      if (metadata.priceShannons !== undefined && metadata.priceShannons !== existingOffer.priceShannons) {
        throw new ValidationError('Repair priceShannons must match original offer priceShannons', {
          code: 'PRICE_MISMATCH',
        });
      }

      verifyCiphertextIntegrity(ciphertext, metadata);

      if (claim.sealedPreimage === null) {
        throw new AppError('Claim is missing its sealed preimage', 'INTERNAL_SERVER_ERROR', 500);
      }

      let preimageHex: string;
      try {
        preimageHex = unsealSecret(claim.sealedPreimage, deps.config.sponsorSealKey, `claim:${claim.id}`);
      } catch {
        throw new AppError('Failed to unseal claim preimage', 'INTERNAL_SERVER_ERROR', 500);
      }

      if (!verifyPreimageMatchesHash(preimageHex, claim.paymentHash)) {
        throw new AppError('Stored claim preimage does not match payment_hash', 'INTERNAL_SERVER_ERROR', 500);
      }

      // Immediately test-decrypt the replacement ciphertext with the already-recovered preimage.
      let testPlaintext: Buffer | undefined;
      try {
        testPlaintext = decryptOfferAssetWithTag({
          ciphertextWithTag: ciphertext,
          ivHex: metadata.ivHex,
          paymentPreimageHex: preimageHex,
          derivationSecretHex: metadata.derivationSecretHex,
          aad: {
            eventId: existingOffer.eventId,
            offerId: existingOffer.id,
            photographerId: existingOffer.photographerId,
            priceShannons: existingOffer.priceShannons,
          },
        });
      } catch (err) {
        if (err instanceof OfferDecryptionError || err instanceof ValidationError) {
          throw new ValidationError(
            'Replacement ciphertext failed authentication/decryption against original payment preimage',
            { code: 'REPAIR_DECRYPTION_FAILED' },
          );
        }
        throw err;
      } finally {
        testPlaintext?.fill(0);
      }

      if (preview !== null && preview.byteLength === 0) {
        throw new ValidationError('Uploaded preview must not be empty when provided');
      }
      const hasNewPreview = preview !== null;
      const encryptedRelPath = allocateBlobRelPath(
        deps.blobStore,
        photographer.eventId,
        'enc',
        offerId,
        'bin',
      );
      const previewRelPath = hasNewPreview
        ? allocateBlobRelPath(
            deps.blobStore,
            photographer.eventId,
            'pre',
            offerId,
            extensionForMime(metadata.previewMimeType),
          )
        : existingOffer.previewRelPath;

      const sealedDerivationSecret = sealSecret(
        metadata.derivationSecretHex,
        deps.config.sponsorSealKey,
        `offer:${offerId}`,
      );

      const writtenPaths: string[] = [];
      try {
        await deps.blobStore.writeAtomic(encryptedRelPath, ciphertext);
        writtenPaths.push(encryptedRelPath);
        if (hasNewPreview) {
          await deps.blobStore.writeAtomic(previewRelPath, preview);
          writtenPaths.push(previewRelPath);
        }

        const repaired = deps.repo.applyOfferRepair(offerId, {
          photographerId: photographer.id,
          paymentHash: metadata.paymentHash,
          mimeType: metadata.mimeType,
          width: metadata.width,
          height: metadata.height,
          plaintextBytes: metadata.plaintextBytes,
          ciphertextBytes: metadata.ciphertextBytes,
          ciphertextSha256: metadata.ciphertextSha256,
          ivHex: metadata.ivHex,
          authTagHex: metadata.authTagHex,
          sealedDerivationSecret,
          encryptedRelPath,
          previewRelPath,
          previewMimeType: hasNewPreview ? metadata.previewMimeType : existingOffer.previewMimeType,
          note: metadata.note ?? null,
          nowMs: deps.clock(),
        });

        for (const oldPath of repaired.replacedPaths) {
          await deps.blobStore.removeIfExists(oldPath).catch((err) => {
            deps.logger.warn('Failed removing old blob after repair commit', { oldPath, err });
          });
        }

        deps.eventBus.publish(repaired.claim);

        return reply.code(200).send({
          ok: true,
          repaired: true,
          offer: serializeOfferBase(repaired.offer),
          claim: {
            id: repaired.claim.id,
            payoutStatus: repaired.claim.payoutStatus,
            deliveryStatus: repaired.claim.deliveryStatus,
          },
        });
      } catch (err) {
        await cleanupOrphanedBlobs(deps.blobStore, deps.repo, offerId, writtenPaths, deps.logger);
        throw err;
      }
    },
  );
}
