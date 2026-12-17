import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  CkbInvoice,
  GetInvoiceResult,
  InvoiceResult,
  NewInvoiceParams,
  RpcCallOptions,
} from '@bibdrop/api/fiber';
import {
  MAX_INVOICE_DESCRIPTION_BYTES,
  isFiberRpcError,
  normalizeHash256,
} from '@bibdrop/api/fiber';
import {
  AppError,
  ConflictError,
  FiberCurrency,
  NotFoundError,
  ValidationError,
  bibNumberSchema,
  bigintToHexQuantity,
  encryptOfferAsset,
  fiberCurrencySchema,
  hexQuantityToBigInt,
  randomBytes32Hex,
  sealSecret,
  shannonsToDecimalString,
  unsealSecret,
  verifyPreimageMatchesHash,
} from '@bibdrop/shared';
import sharp, { type Metadata } from 'sharp';
import { z } from 'zod';
import { DEFAULT_MAX_UPLOAD_BYTES, MAX_SQLITE_INT } from './config.js';
import { type SponsorStageClient, contractIdSchema } from './stage-client.js';
import {
  type SellerOfferPublic,
  type SellerStore,
  type SupportedImageMimeType,
  toPublicSellerOffer,
} from './store.js';

export const MAX_IMAGE_DIMENSION = 12_000;
export const DEFAULT_PREVIEW_MAX_WIDTH = 960;
export const DEFAULT_WATERMARK_TEXT = 'BIBDROP PREVIEW';

const PHOTO_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SUPPORTED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export interface SellerInvoiceFiberClient {
  newInvoice(params: NewInvoiceParams, options?: RpcCallOptions): Promise<InvoiceResult>;
  getInvoice?(paymentHash: string, options?: RpcCallOptions): Promise<GetInvoiceResult>;
}

export interface ProcessImageOptions {
  maxDimension?: number;
  previewMaxWidth?: number;
  watermarkText?: string;
}

export interface ProcessedOfferImage {
  strippedMaster: Buffer;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  preview: Buffer;
  previewMimeType: 'image/webp';
}

export interface PackAndStagePhotoInput {
  inputBuffer: Uint8Array;
  eventId: string;
  photographerId: string;
  bibNumber: string;
  photoCode: string;
  title?: string | null;
  offerId?: string;
  priceShannons: bigint;
  expirySeconds: number;
  currency?: FiberCurrency;
  sellerSealKey: string;
  fiberClient: SellerInvoiceFiberClient;
  stageClient?: SponsorStageClient | null;
  store: SellerStore;
  /** Whether to upload the encrypted offer & preview to the Sponsor API (default: `true`). */
  stage?: boolean;
  /** Allow replacing an existing active staged offer with the same `offerId` (default: `false`). */
  overwrite?: boolean;
  maxUploadBytes?: number;
  nowMs?: number;
}

export interface PackAndStagePhotoResult {
  offer: SellerOfferPublic;
  created: boolean;
}

export interface RepairStagedOfferInput {
  offerId: string;
  sellerSealKey: string;
  stageClient: SponsorStageClient;
  store: SellerStore;
  nowMs?: number;
}

export interface RepairStagedOfferResult {
  offer: SellerOfferPublic;
  previousCiphertextSha256: string;
}

export interface BatchManifestEntry {
  file: string;
  bibNumber: string;
  photoCode: string;
  title: string | null;
  offerId?: string;
}

export type BatchItemStatus = 'packed' | 'skipped' | 'failed';

export interface BatchPackItemResult {
  index: number;
  file: string;
  bibNumber: string;
  photoCode: string;
  status: BatchItemStatus;
  offer?: SellerOfferPublic;
  error?: string;
}

export interface BatchPackProgress {
  completed: number;
  total: number;
  packed: number;
  skipped: number;
  failed: number;
  item: BatchPackItemResult;
}

export interface PackBatchFromDirectoryInput {
  dir: string;
  manifestPath?: string;
  eventId: string;
  photographerId: string;
  priceShannons: bigint;
  expirySeconds: number;
  currency?: FiberCurrency;
  sellerSealKey: string;
  fiberClient: SellerInvoiceFiberClient;
  stageClient?: SponsorStageClient | null;
  store: SellerStore;
  concurrency?: number;
  skipExisting?: boolean;
  overwrite?: boolean;
  stage?: boolean;
  maxUploadBytes?: number;
  onProgress?: (progress: BatchPackProgress) => void;
  nowMs?: number;
}

export interface PackBatchFromDirectoryResult {
  total: number;
  packed: number;
  skipped: number;
  failed: number;
  results: BatchPackItemResult[];
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildWatermarkSvg(width: number, height: number, text: string): Buffer {
  const safeText = escapeXml(text.trim() || DEFAULT_WATERMARK_TEXT);
  const minSide = Math.max(16, Math.min(width, height));
  const fontSize = Math.max(10, Math.min(44, Math.round(minSide * 0.065)));
  const strokeWidth = Math.max(1, Math.round(fontSize * 0.07));
  const stepX = Math.max(fontSize * Math.max(8, safeText.length * 0.85), Math.round(width * 0.48));
  const stepY = Math.max(fontSize * 3.8, Math.round(height * 0.28));

  const labels: string[] = [];
  for (let y = -Math.round(height * 0.5); y <= height * 1.5; y += stepY) {
    const rowOffset = Math.round((Math.floor(y / stepY) % 2) * (stepX / 2));
    for (let x = -Math.round(width * 0.5) + rowOffset; x <= width * 1.5; x += stepX) {
      const tx = Math.round(x);
      const ty = Math.round(y);
      labels.push(
        `<text x="${tx}" y="${ty}" transform="rotate(-28 ${tx} ${ty})" ` +
          `font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700" ` +
          `letter-spacing="2" text-anchor="middle" dominant-baseline="middle" ` +
          `fill="rgba(255,255,255,0.28)" stroke="rgba(0,0,0,0.34)" stroke-width="${strokeWidth}" ` +
          `paint-order="stroke fill">${safeText}</text>`,
      );
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<g>${labels.join('')}</g></svg>`;
  return Buffer.from(svg, 'utf8');
}

/**
 * Generates a stripped-EXIF, diagonally watermarked `image/webp` preview from a stripped master buffer.
 */
export async function generateWatermarkedPreview(
  strippedMaster: Uint8Array,
  options: Pick<ProcessImageOptions, 'previewMaxWidth' | 'watermarkText'> = {},
): Promise<Buffer> {
  const previewMaxWidth = options.previewMaxWidth ?? DEFAULT_PREVIEW_MAX_WIDTH;
  const watermarkText = options.watermarkText ?? DEFAULT_WATERMARK_TEXT;

  const resized = await sharp(strippedMaster, { failOn: 'error' })
    .resize({
      width: previewMaxWidth,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pw = resized.info.width;
  const ph = resized.info.height;
  const watermarkSvg = buildWatermarkSvg(pw, ph, watermarkText);

  return sharp(resized.data, {
    raw: {
      width: pw,
      height: ph,
      channels: resized.info.channels,
    },
  })
    .composite([{ input: watermarkSvg, top: 0, left: 0 }])
    .webp({ quality: 78 })
    .toBuffer();
}

/**
 * Bakes EXIF orientation, validates format/dimensions, strips ALL metadata (EXIF/GPS/IPTC/XMP/ICC),
 * and produces both the stripped master and a resized watermarked `image/webp` preview.
 */
export async function processImageForOffer(
  inputBuffer: Uint8Array,
  options: ProcessImageOptions = {},
): Promise<ProcessedOfferImage> {
  if (!(inputBuffer instanceof Uint8Array) || inputBuffer.byteLength === 0) {
    throw new ValidationError('Input image buffer must be non-empty');
  }
  const maxDimension = options.maxDimension ?? MAX_IMAGE_DIMENSION;
  const limitInputPixels = maxDimension * maxDimension;

  let metadata: Metadata;
  try {
    metadata = await sharp(inputBuffer, { failOn: 'error', limitInputPixels }).metadata();
  } catch (err) {
    throw new ValidationError('Invalid or corrupted image file', { cause: err });
  }

  let mimeType: SupportedImageMimeType;
  if (metadata.format === 'jpeg') {
    mimeType = 'image/jpeg';
  } else if (metadata.format === 'png') {
    mimeType = 'image/png';
  } else if (metadata.format === 'webp') {
    mimeType = 'image/webp';
  } else {
    throw new ValidationError(
      `Unsupported image format "${String(metadata.format ?? 'unknown')}"; expected jpeg, png, or webp`,
    );
  }

  if (
    typeof metadata.width !== 'number' ||
    typeof metadata.height !== 'number' ||
    metadata.width < 1 ||
    metadata.height < 1
  ) {
    throw new ValidationError('Image dimensions are missing or invalid');
  }
  if (metadata.width > maxDimension || metadata.height > maxDimension) {
    throw new ValidationError(
      `Image dimensions ${metadata.width}x${metadata.height} exceed maximum ${maxDimension}px`,
    );
  }

  // `.rotate()` with no argument bakes EXIF orientation into pixel order.
  // Omitting `.withMetadata()` / `.keepMetadata()` / `.keepIccProfile()` strips EXIF, GPS, IPTC, XMP, and ICC.
  let pipeline = sharp(inputBuffer, { failOn: 'error', limitInputPixels }).rotate().toColorspace('srgb');

  if (mimeType === 'image/jpeg') {
    pipeline = pipeline.jpeg({ quality: 92, mozjpeg: true });
  } else if (mimeType === 'image/png') {
    pipeline = pipeline.png({ compressionLevel: 6 });
  } else {
    pipeline = pipeline.webp({ quality: 92 });
  }

  let strippedMaster: Buffer;
  let width: number;
  let height: number;
  try {
    const encoded = await pipeline.toBuffer({ resolveWithObject: true });
    strippedMaster = encoded.data;
    width = encoded.info.width;
    height = encoded.info.height;
  } catch (err) {
    throw new ValidationError('Failed to decode or re-encode image', { cause: err });
  }

  if (width < 1 || height < 1 || width > maxDimension || height > maxDimension) {
    throw new ValidationError(`Oriented image dimensions ${width}x${height} exceed maximum ${maxDimension}px`);
  }

  const preview = await generateWatermarkedPreview(strippedMaster, {
    previewMaxWidth: options.previewMaxWidth,
    watermarkText: options.watermarkText,
  });

  return {
    strippedMaster,
    mimeType,
    width,
    height,
    preview,
    previewMimeType: 'image/webp',
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return value;
  }
  let end = value.length;
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) {
    end -= 1;
  }
  return value.slice(0, end);
}

function extractInvoiceExpiryMs(
  invoice: CkbInvoice,
  fallbackNowMs: number,
  fallbackExpirySeconds: number,
): number {
  try {
    const timestampMs = hexQuantityToBigInt(invoice.data.timestamp, {
      strict: true,
      label: 'invoice.data.timestamp',
    });
    let expirySeconds = BigInt(fallbackExpirySeconds);
    for (const attr of invoice.data.attrs) {
      if ('expiry_time' in attr && typeof attr.expiry_time === 'string') {
        expirySeconds = hexQuantityToBigInt(attr.expiry_time, {
          strict: true,
          label: 'invoice.data.attrs.expiry_time',
        });
        break;
      }
    }
    const computed = Number(timestampMs + expirySeconds * 1000n);
    if (Number.isSafeInteger(computed) && computed > 0) {
      return computed;
    }
  } catch {
    // Fall back to caller-supplied timestamp + expirySeconds if RPC response omits/varies format.
  }
  return fallbackNowMs + fallbackExpirySeconds * 1000;
}

export function validatePhotoCode(photoCode: string): string {
  const trimmed = photoCode.trim();
  if (!PHOTO_CODE_RE.test(trimmed)) {
    throw new ValidationError(
      'photoCode must be 1-128 alphanumeric characters (allowed separators: . _ : -)',
    );
  }
  return trimmed;
}

function generateOfferId(): string {
  return `off_${randomBytes(12).toString('hex')}`;
}

export function sealContextForOffer(offerId: string): string {
  return `seller-offer:${offerId}`;
}

/**
 * Strips metadata, generates a watermarked preview, registers a SHA-256 Fiber invoice with a fresh
 * 32-byte preimage, encrypts the stripped master with AES-256-GCM (HKDF-SHA256 key + AAD), persists
 * the sealed preimage and local master/preview BEFORE staging, and uploads ciphertext + preview
 * (never preimage or plaintext) to the Sponsor API.
 */
export async function packAndStagePhoto(
  input: PackAndStagePhotoInput,
): Promise<PackAndStagePhotoResult> {
  const eventId = contractIdSchema.parse(input.eventId);
  const photographerId = contractIdSchema.parse(input.photographerId);
  const bibNumber = bibNumberSchema.parse(input.bibNumber);
  const photoCode = validatePhotoCode(input.photoCode);
  const offerId =
    input.offerId !== undefined ? contractIdSchema.parse(input.offerId) : generateOfferId();
  const title = input.title !== undefined && input.title !== null && input.title.trim().length > 0
    ? input.title.trim().slice(0, 240)
    : null;
  const currency = fiberCurrencySchema.parse(input.currency ?? FiberCurrency.Fibt);
  const shouldStage = input.stage ?? true;
  const overwrite = input.overwrite ?? false;
  const maxUploadBytes = input.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const nowMs = input.nowMs ?? Date.now();

  if (input.priceShannons <= 0n || input.priceShannons > MAX_SQLITE_INT) {
    throw new ValidationError('priceShannons must be a positive integer within SQLite int64 range');
  }
  if (!Number.isSafeInteger(input.expirySeconds) || input.expirySeconds < 60) {
    throw new ValidationError('expirySeconds must be an integer >= 60');
  }
  if (shouldStage && !input.stageClient) {
    throw new ValidationError('stageClient is required when stage is enabled');
  }
  if (input.inputBuffer.byteLength === 0 || input.inputBuffer.byteLength > maxUploadBytes) {
    throw new ValidationError(
      `Photo size (${input.inputBuffer.byteLength} bytes) must be between 1 and ${maxUploadBytes} bytes`,
    );
  }

  const existing = input.store.getByOfferId(offerId);
  if (existing && existing.stagedRemote) {
    if (!overwrite && existing.invoiceExpiresAtMs > nowMs) {
      throw new ConflictError(`Offer ${offerId} is already staged and not yet expired`);
    }
    if (typeof input.fiberClient.getInvoice === 'function') {
      try {
        const live = await input.fiberClient.getInvoice(existing.paymentHash);
        if (live.status === 'Paid' || live.status === 'Received') {
          throw new ConflictError(
            `Refusing to overwrite offer ${offerId}: invoice status is ${live.status} (use repair instead)`,
          );
        }
      } catch (err) {
        if (err instanceof ConflictError) {
          throw err;
        }
        if (isFiberRpcError(err) && err.message.toLowerCase().includes('not found')) {
          // Invoice absent on node — safe to replace.
        } else {
          throw new ConflictError(
            `Cannot verify live invoice status before overwriting offer ${offerId}; aborting to protect sealed preimage`,
            { cause: err },
          );
        }
      }
    }
  }

  const processed = await processImageForOffer(input.inputBuffer);

  const paymentPreimageHex = randomBytes32Hex();
  const derivationSecretHex = randomBytes32Hex();

  const description = truncateUtf8(
    `BibDrop ${eventId} ${photoCode}`,
    MAX_INVOICE_DESCRIPTION_BYTES,
  );

  const invoiceResult = await input.fiberClient.newInvoice({
    amount: bigintToHexQuantity(input.priceShannons),
    currency,
    description,
    expiry: bigintToHexQuantity(BigInt(input.expirySeconds)),
    hash_algorithm: 'sha256',
    payment_preimage: `0x${paymentPreimageHex}`,
    allow_mpp: false,
  });

  const invoiceRaw = invoiceResult.invoice_address;
  if (typeof invoiceRaw !== 'string' || invoiceRaw.trim().length < 16) {
    throw new AppError(
      'Fiber node returned an empty or invalid invoice_address',
      'INVALID_INVOICE_RESPONSE',
      502,
    );
  }
  const paymentHash = normalizeHash256(
    invoiceResult.invoice.data.payment_hash,
    'newInvoice.invoice.data.payment_hash',
  );
  if (!verifyPreimageMatchesHash(paymentPreimageHex, paymentHash)) {
    throw new AppError(
      'Fiber node returned a payment_hash that does not match the generated preimage',
      'PREIMAGE_HASH_MISMATCH',
      502,
    );
  }

  const invoiceExpiresAtMs = extractInvoiceExpiryMs(
    invoiceResult.invoice,
    nowMs,
    input.expirySeconds,
  );

  const encrypted = encryptOfferAsset({
    plaintext: processed.strippedMaster,
    paymentPreimageHex,
    derivationSecretHex,
    aad: {
      eventId,
      offerId,
      photographerId,
      priceShannons: input.priceShannons,
    },
  });

  if (
    encrypted.ciphertextWithTag.byteLength !== processed.strippedMaster.byteLength + 16 ||
    encrypted.ciphertextWithTag.equals(processed.strippedMaster)
  ) {
    throw new AppError('Encrypted payload sanity check failed', 'ENCRYPTION_ERROR', 500);
  }

  const sealedPreimage = sealSecret(
    paymentPreimageHex,
    input.sellerSealKey,
    sealContextForOffer(offerId),
  );

  // Persist local files and SQLite row BEFORE uploading to Sponsor API so an interrupted upload
  // never orphans an invoice or drops its sealed preimage.
  const sourceRelPath = await input.store.writeMaster(
    offerId,
    processed.mimeType,
    processed.strippedMaster,
  );
  const previewRelPath = await input.store.writePreview(offerId, processed.preview);

  const saved = input.store.upsertOffer({
    offerId,
    eventId,
    photographerId,
    bibNumber,
    photoCode,
    title,
    mimeType: processed.mimeType,
    width: processed.width,
    height: processed.height,
    plaintextBytes: processed.strippedMaster.byteLength,
    ciphertextBytes: encrypted.ciphertextBytes,
    ciphertextSha256: encrypted.ciphertextSha256Hex,
    priceShannons: input.priceShannons,
    paymentHash,
    invoiceRaw,
    invoiceExpiresAtMs,
    sealedPreimage,
    sourceRelPath,
    previewRelPath,
    stagedRemote: false,
    stagedAtMs: null,
    nowMs,
  });

  if (existing) {
    if (existing.sourceRelPath !== sourceRelPath) {
      await input.store.removeBlobIfExists(existing.sourceRelPath).catch(() => {});
    }
    if (existing.previewRelPath !== previewRelPath) {
      await input.store.removeBlobIfExists(existing.previewRelPath).catch(() => {});
    }
  }

  if (!shouldStage || !input.stageClient) {
    return {
      offer: toPublicSellerOffer(saved),
      created: existing === null,
    };
  }

  const stageRes = await input.stageClient.stageOffer({
    metadata: {
      eventId,
      offerId,
      photoCode,
      title,
      mimeType: processed.mimeType,
      width: processed.width,
      height: processed.height,
      plaintextBytes: processed.strippedMaster.byteLength,
      ciphertextBytes: encrypted.ciphertextBytes,
      ciphertextSha256: encrypted.ciphertextSha256Hex,
      ivHex: encrypted.ivHex,
      authTagHex: encrypted.authTagHex,
      derivationSecretHex,
      previewMimeType: processed.previewMimeType,
      priceShannons: shannonsToDecimalString(input.priceShannons),
      paymentHash,
      invoiceRaw,
      invoiceExpiresAtMs,
      bibNumber,
    },
    ciphertext: encrypted.ciphertextWithTag,
    preview: processed.preview,
    assertNoPreimageHex: paymentPreimageHex,
  });

  const updated = input.store.markStaged(offerId, input.nowMs ?? Date.now());
  return {
    offer: toPublicSellerOffer(updated),
    created: stageRes.created,
  };
}

/**
 * Re-encrypts an existing local stripped master using the EXACT same `payment_preimage` (unsealed
 * from SQLite) with a fresh `derivation_secret` and fresh IV, preserving `payment_hash` and AAD,
 * and uploads the repaired ciphertext to the Sponsor API.
 */
export async function repairStagedOffer(
  input: RepairStagedOfferInput,
): Promise<RepairStagedOfferResult> {
  const offerId = contractIdSchema.parse(input.offerId);
  const existing = input.store.getByOfferId(offerId);
  if (!existing) {
    throw new NotFoundError(`Offer ${offerId} not found in local seller store`);
  }

  const strippedMaster = await input.store.readMaster(existing);
  let preview: Buffer;
  let updatedPreviewRelPath: string | undefined;
  try {
    preview = await input.store.readPreview(existing);
  } catch (err) {
    if (err instanceof NotFoundError) {
      preview = await generateWatermarkedPreview(strippedMaster);
      updatedPreviewRelPath = await input.store.writePreview(existing.offerId, preview);
    } else {
      throw err;
    }
  }

  const paymentPreimageHex = unsealSecret(
    existing.sealedPreimage,
    input.sellerSealKey,
    sealContextForOffer(existing.offerId),
  );
  if (!verifyPreimageMatchesHash(paymentPreimageHex, existing.paymentHash)) {
    throw new AppError(
      'Unsealed preimage does not match stored payment_hash; refusing to repair',
      'PREIMAGE_HASH_MISMATCH',
      500,
    );
  }

  const derivationSecretHex = randomBytes32Hex();
  const encrypted = encryptOfferAsset({
    plaintext: strippedMaster,
    paymentPreimageHex,
    derivationSecretHex,
    aad: {
      eventId: existing.eventId,
      offerId: existing.offerId,
      photographerId: existing.photographerId,
      priceShannons: existing.priceShannons,
    },
  });

  await input.stageClient.repairOffer(existing.offerId, {
    metadata: {
      eventId: existing.eventId,
      offerId: existing.offerId,
      photoCode: existing.photoCode,
      title: existing.title,
      mimeType: existing.mimeType,
      width: existing.width,
      height: existing.height,
      plaintextBytes: strippedMaster.byteLength,
      ciphertextBytes: encrypted.ciphertextBytes,
      ciphertextSha256: encrypted.ciphertextSha256Hex,
      ivHex: encrypted.ivHex,
      authTagHex: encrypted.authTagHex,
      derivationSecretHex,
      previewMimeType: 'image/webp',
      priceShannons: shannonsToDecimalString(existing.priceShannons),
      paymentHash: existing.paymentHash,
      invoiceRaw: existing.invoiceRaw,
      invoiceExpiresAtMs: existing.invoiceExpiresAtMs,
      bibNumber: existing.bibNumber,
    },
    ciphertext: encrypted.ciphertextWithTag,
    preview,
    assertNoPreimageHex: paymentPreimageHex,
  });

  const repairUpdate: {
    offerId: string;
    ciphertextBytes: number;
    ciphertextSha256: string;
    previewRelPath?: string;
    updatedAtMs: number;
  } = {
    offerId: existing.offerId,
    ciphertextBytes: encrypted.ciphertextBytes,
    ciphertextSha256: encrypted.ciphertextSha256Hex,
    updatedAtMs: input.nowMs ?? Date.now(),
  };
  if (updatedPreviewRelPath !== undefined) {
    repairUpdate.previewRelPath = updatedPreviewRelPath;
  }

  const updated = input.store.updateAfterRepair(repairUpdate);
  return {
    offer: toPublicSellerOffer(updated),
    previousCiphertextSha256: existing.ciphertextSha256,
  };
}

function deriveDefaultsFromFilename(file: string): { bibNumber: string; photoCode: string } {
  const base = path.basename(file, path.extname(file)).trim();
  const firstToken = base.split(/[-_\s]+/)[0] ?? base;
  const bibRaw = firstToken.replace(/[^A-Za-z0-9-]/g, '').slice(0, 32);
  const bibNumber = bibRaw.length > 0 && /^[A-Za-z0-9]/.test(bibRaw) ? bibRaw : `B${bibRaw || '0'}`;
  const codeRaw = base.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 128);
  const photoCode = codeRaw.length > 0 && /^[A-Za-z0-9]/.test(codeRaw) ? codeRaw : `p-${codeRaw || '0'}`;
  return {
    bibNumber: bibNumberSchema.parse(bibNumber),
    photoCode: validatePhotoCode(photoCode),
  };
}

const jsonManifestItemSchema = z.object({
  file: z.string().trim().min(1),
  bibNumber: z.string().trim().min(1).optional(),
  photoCode: z.string().trim().min(1).optional(),
  title: z.string().nullable().optional(),
  offerId: contractIdSchema.optional(),
});

const jsonManifestSchema = z.array(jsonManifestItemSchema);

function parseCsvRows(content: string): string[][] {
  const text = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new ValidationError('Malformed CSV manifest: unterminated quoted field');
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function parseCsvManifest(content: string): BatchManifestEntry[] {
  const rows = parseCsvRows(content);
  if (rows.length === 0) {
    return [];
  }
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const fileIdx = header.indexOf('file');
  if (fileIdx === -1) {
    throw new ValidationError('CSV manifest must contain a "file" column header');
  }
  const bibIdx = header.indexOf('bibnumber');
  const codeIdx = header.indexOf('photocode');
  const titleIdx = header.indexOf('title');
  const offerIdIdx = header.indexOf('offerid');

  const entries: BatchManifestEntry[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]!;
    const file = (cells[fileIdx] ?? '').trim();
    if (file.length === 0) {
      throw new ValidationError(`CSV manifest row ${r + 1} is missing "file"`);
    }
    const defaults = deriveDefaultsFromFilename(file);
    const bibRaw = bibIdx >= 0 ? (cells[bibIdx] ?? '').trim() : '';
    const codeRaw = codeIdx >= 0 ? (cells[codeIdx] ?? '').trim() : '';
    const titleRaw = titleIdx >= 0 ? (cells[titleIdx] ?? '').trim() : '';
    const offerIdRaw = offerIdIdx >= 0 ? (cells[offerIdIdx] ?? '').trim() : '';

    const entry: BatchManifestEntry = {
      file,
      bibNumber: bibRaw.length > 0 ? bibNumberSchema.parse(bibRaw) : defaults.bibNumber,
      photoCode: codeRaw.length > 0 ? validatePhotoCode(codeRaw) : defaults.photoCode,
      title: titleRaw.length > 0 ? titleRaw : null,
    };
    if (offerIdRaw.length > 0) {
      entry.offerId = contractIdSchema.parse(offerIdRaw);
    }
    entries.push(entry);
  }
  return entries;
}

async function loadBatchEntries(dir: string, manifestPath?: string): Promise<BatchManifestEntry[]> {
  const resolvedDir = path.resolve(dir);
  let chosenManifest: string | null = null;
  if (manifestPath !== undefined) {
    const resolved = path.resolve(manifestPath);
    if (!existsSync(resolved)) {
      throw new NotFoundError(`Manifest file not found: ${resolved}`);
    }
    chosenManifest = resolved;
  } else {
    const jsonCandidate = path.join(resolvedDir, 'manifest.json');
    const csvCandidate = path.join(resolvedDir, 'manifest.csv');
    if (existsSync(jsonCandidate)) {
      chosenManifest = jsonCandidate;
    } else if (existsSync(csvCandidate)) {
      chosenManifest = csvCandidate;
    }
  }

  let entries: BatchManifestEntry[];
  if (chosenManifest !== null) {
    const raw = (await readFile(chosenManifest, 'utf8')).replace(/^\uFEFF/, '');
    if (chosenManifest.toLowerCase().endsWith('.csv')) {
      entries = parseCsvManifest(raw);
    } else {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (err) {
        throw new ValidationError(`Invalid JSON manifest: ${chosenManifest}`, { cause: err });
      }
      const parsed = jsonManifestSchema.parse(json);
      entries = parsed.map((item) => {
        const defaults = deriveDefaultsFromFilename(item.file);
        const entry: BatchManifestEntry = {
          file: item.file,
          bibNumber: item.bibNumber ? bibNumberSchema.parse(item.bibNumber) : defaults.bibNumber,
          photoCode: item.photoCode ? validatePhotoCode(item.photoCode) : defaults.photoCode,
          title: item.title !== undefined && item.title !== null && item.title.trim().length > 0
            ? item.title.trim()
            : null,
        };
        if (item.offerId !== undefined) {
          entry.offerId = item.offerId;
        }
        return entry;
      });
    }
  } else {
    const dirents = await readdir(resolvedDir, { withFileTypes: true });
    const files = dirents
      .filter((d) => d.isFile() && SUPPORTED_EXTENSIONS.has(path.extname(d.name).toLowerCase()))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b, 'en'));
    entries = files.map((file) => {
      const defaults = deriveDefaultsFromFilename(file);
      return {
        file,
        bibNumber: defaults.bibNumber,
        photoCode: defaults.photoCode,
        title: null,
      };
    });
  }

  // Guard against duplicate photoCode / offerId races within a single batch manifest.
  const seenCodes = new Set<string>();
  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (seenCodes.has(entry.photoCode)) {
      throw new ValidationError(`Duplicate photoCode in manifest: ${entry.photoCode}`);
    }
    seenCodes.add(entry.photoCode);
    if (entry.offerId !== undefined) {
      if (seenIds.has(entry.offerId)) {
        throw new ValidationError(`Duplicate offerId in manifest: ${entry.offerId}`);
      }
      seenIds.add(entry.offerId);
    }
  }

  return entries;
}

function resolveBatchFile(resolvedDir: string, entryFile: string): string {
  if (entryFile.includes('\0')) {
    throw new ValidationError('Manifest file path contains NUL byte');
  }
  const abs = path.resolve(resolvedDir, entryFile);
  const rel = path.relative(resolvedDir, abs);
  if (rel.length === 0 || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new ValidationError(`Manifest file path escapes source directory: ${entryFile}`);
  }
  return abs;
}

/**
 * Packs (and optionally stages) a directory of race photos using `manifest.json`, `manifest.csv`,
 * or deterministic filename auto-scan with bounded concurrency and resumable `skipExisting`.
 */
export async function packBatchFromDirectory(
  input: PackBatchFromDirectoryInput,
): Promise<PackBatchFromDirectoryResult> {
  const resolvedDir = path.resolve(input.dir);
  const eventId = contractIdSchema.parse(input.eventId);
  const photographerId = contractIdSchema.parse(input.photographerId);
  const entries = await loadBatchEntries(resolvedDir, input.manifestPath);
  const total = entries.length;
  const concurrency = Math.max(1, Math.min(16, Math.trunc(input.concurrency ?? 4)));
  const skipExisting = input.skipExisting ?? false;
  const maxUploadBytes = input.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const results = new Array<BatchPackItemResult>(total);

  let nextIndex = 0;
  let completed = 0;
  let packed = 0;
  let skipped = 0;
  let failed = 0;

  async function processOne(index: number): Promise<void> {
    const entry = entries[index]!;
    const nowMs = input.nowMs ?? Date.now();
    let itemResult: BatchPackItemResult;

    try {
      const existing =
        (entry.offerId !== undefined ? input.store.getByOfferId(entry.offerId) : null) ??
        input.store.getByEventAndPhotoCode(eventId, entry.photoCode);

      if (skipExisting && existing && existing.stagedRemote && existing.invoiceExpiresAtMs > nowMs) {
        skipped += 1;
        itemResult = {
          index,
          file: entry.file,
          bibNumber: entry.bibNumber,
          photoCode: entry.photoCode,
          status: 'skipped',
          offer: toPublicSellerOffer(existing),
        };
      } else {
        const absFile = resolveBatchFile(resolvedDir, entry.file);
        const fileStat = await stat(absFile);
        if (!fileStat.isFile()) {
          throw new ValidationError(`Not a regular file: ${entry.file}`);
        }
        if (fileStat.size === 0 || fileStat.size > maxUploadBytes) {
          throw new ValidationError(
            `File size (${fileStat.size} bytes) must be between 1 and ${maxUploadBytes} bytes`,
          );
        }
        const inputBuffer = await readFile(absFile);

        // Reuse existing offerId when matching photoCode so overwrite/re-stage preserves
        // HKDF/AAD binding (and active non-overwrite rejects before minting an orphan invoice).
        const targetOfferId = entry.offerId ?? existing?.offerId;

        const packInput: PackAndStagePhotoInput = {
          inputBuffer,
          eventId,
          photographerId,
          bibNumber: entry.bibNumber,
          photoCode: entry.photoCode,
          title: entry.title,
          priceShannons: input.priceShannons,
          expirySeconds: input.expirySeconds,
          sellerSealKey: input.sellerSealKey,
          fiberClient: input.fiberClient,
          stageClient: input.stageClient,
          store: input.store,
          maxUploadBytes,
          nowMs,
        };
        if (targetOfferId !== undefined) {
          packInput.offerId = targetOfferId;
        }
        if (input.currency !== undefined) {
          packInput.currency = input.currency;
        }
        if (input.stage !== undefined) {
          packInput.stage = input.stage;
        }
        if (input.overwrite !== undefined) {
          packInput.overwrite = input.overwrite;
        }

        const res = await packAndStagePhoto(packInput);
        packed += 1;
        itemResult = {
          index,
          file: entry.file,
          bibNumber: entry.bibNumber,
          photoCode: entry.photoCode,
          status: 'packed',
          offer: res.offer,
        };
      }
    } catch (err) {
      failed += 1;
      itemResult = {
        index,
        file: entry.file,
        bibNumber: entry.bibNumber,
        photoCode: entry.photoCode,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Unknown pack error',
      };
    }

    results[index] = itemResult;
    completed += 1;
    input.onProgress?.({
      completed,
      total,
      packed,
      skipped,
      failed,
      item: itemResult,
    });
  }

  const workerCount = Math.min(concurrency, total);
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w++) {
    workers.push(
      (async () => {
        while (true) {
          const idx = nextIndex++;
          if (idx >= total) {
            return;
          }
          await processOne(idx);
        }
      })(),
    );
  }
  await Promise.all(workers);

  return { total, packed, skipped, failed, results };
}
