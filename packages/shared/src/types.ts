import { z } from 'zod';
import { isValidHex } from './hex.js';
import { MAX_U128_SHANNONS } from './shannons.js';

// ---------------------------------------------------------------------------
// Domain Status Enums (values match Fiber v0.10.1 RPC casing where applicable)
// ---------------------------------------------------------------------------

export const OfferStatus = {
  STAGED: 'STAGED',
  READY: 'READY',
  RESERVED: 'RESERVED',
  CLAIMED: 'CLAIMED',
  EXPIRED: 'EXPIRED',
  DISABLED: 'DISABLED',
} as const;
export type OfferStatus = (typeof OfferStatus)[keyof typeof OfferStatus];
export const offerStatusSchema = z.enum([
  OfferStatus.STAGED,
  OfferStatus.READY,
  OfferStatus.RESERVED,
  OfferStatus.CLAIMED,
  OfferStatus.EXPIRED,
  OfferStatus.DISABLED,
]);

export const ClaimStatus = {
  PENDING: 'PENDING',
  PAYING: 'PAYING',
  PAID: 'PAID',
  UNLOCKED: 'UNLOCKED',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED',
} as const;
export type ClaimStatus = (typeof ClaimStatus)[keyof typeof ClaimStatus];
export const claimStatusSchema = z.enum([
  ClaimStatus.PENDING,
  ClaimStatus.PAYING,
  ClaimStatus.PAID,
  ClaimStatus.UNLOCKED,
  ClaimStatus.FAILED,
  ClaimStatus.EXPIRED,
]);

export const DeliveryStatus = {
  PENDING: 'PENDING',
  READY: 'READY',
  DELIVERED: 'DELIVERED',
  FAILED: 'FAILED',
} as const;
export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];
export const deliveryStatusSchema = z.enum([
  DeliveryStatus.PENDING,
  DeliveryStatus.READY,
  DeliveryStatus.DELIVERED,
  DeliveryStatus.FAILED,
]);

export const PassStatus = {
  ACTIVE: 'ACTIVE',
  CLAIMED: 'CLAIMED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
} as const;
export type PassStatus = (typeof PassStatus)[keyof typeof PassStatus];
export const passStatusSchema = z.enum([
  PassStatus.ACTIVE,
  PassStatus.CLAIMED,
  PassStatus.REVOKED,
  PassStatus.EXPIRED,
]);

export const FiberPaymentStatus = {
  Created: 'Created',
  Inflight: 'Inflight',
  Success: 'Success',
  Failed: 'Failed',
} as const;
export type FiberPaymentStatus = (typeof FiberPaymentStatus)[keyof typeof FiberPaymentStatus];
export const fiberPaymentStatusSchema = z.enum([
  FiberPaymentStatus.Created,
  FiberPaymentStatus.Inflight,
  FiberPaymentStatus.Success,
  FiberPaymentStatus.Failed,
]);

export const FiberInvoiceStatus = {
  Open: 'Open',
  Received: 'Received',
  Paid: 'Paid',
  Cancelled: 'Cancelled',
  Expired: 'Expired',
} as const;
export type FiberInvoiceStatus = (typeof FiberInvoiceStatus)[keyof typeof FiberInvoiceStatus];
export const fiberInvoiceStatusSchema = z.enum([
  FiberInvoiceStatus.Open,
  FiberInvoiceStatus.Received,
  FiberInvoiceStatus.Paid,
  FiberInvoiceStatus.Cancelled,
  FiberInvoiceStatus.Expired,
]);

export const FiberCurrency = {
  Fibb: 'Fibb',
  Fibt: 'Fibt',
  Fibd: 'Fibd',
} as const;
export type FiberCurrency = (typeof FiberCurrency)[keyof typeof FiberCurrency];
export const fiberCurrencySchema = z.enum([
  FiberCurrency.Fibb,
  FiberCurrency.Fibt,
  FiberCurrency.Fibd,
]);

/**
 * Exact `ChannelState.state_name` variants from Fiber v0.10.1 (`PascalCase`, NOT `CHANNEL_READY`).
 * Note on Fiber RPC units: `InvoiceData.timestamp`, `created_at`, `last_updated_at`, and TLC expiry
 * deltas are milliseconds; `expiry`, `expiry_time`, and `timeout` are seconds.
 */
export const FiberChannelStateName = {
  NegotiatingFunding: 'NegotiatingFunding',
  CollaboratingFundingTx: 'CollaboratingFundingTx',
  SigningCommitment: 'SigningCommitment',
  AwaitingTxSignatures: 'AwaitingTxSignatures',
  AwaitingChannelReady: 'AwaitingChannelReady',
  ChannelReady: 'ChannelReady',
  ShuttingDown: 'ShuttingDown',
  Closed: 'Closed',
  Stale: 'Stale',
} as const;
export type FiberChannelStateName =
  (typeof FiberChannelStateName)[keyof typeof FiberChannelStateName];
export const fiberChannelStateNameSchema = z.enum([
  FiberChannelStateName.NegotiatingFunding,
  FiberChannelStateName.CollaboratingFundingTx,
  FiberChannelStateName.SigningCommitment,
  FiberChannelStateName.AwaitingTxSignatures,
  FiberChannelStateName.AwaitingChannelReady,
  FiberChannelStateName.ChannelReady,
  FiberChannelStateName.ShuttingDown,
  FiberChannelStateName.Closed,
  FiberChannelStateName.Stale,
]);

export const fiberChannelStateSchema = z.object({
  state_name: fiberChannelStateNameSchema,
  state_flags: z.string().optional(),
});
export type FiberChannelState = z.infer<typeof fiberChannelStateSchema>;

/** Fiber v0.10.1 `HashAlgorithm` (`new_invoice` defaults to `ckb_hash`; BibDrop requires `sha256`). */
export const FiberHashAlgorithm = {
  ckb_hash: 'ckb_hash',
  sha256: 'sha256',
} as const;
export type FiberHashAlgorithm = (typeof FiberHashAlgorithm)[keyof typeof FiberHashAlgorithm];
export const fiberHashAlgorithmSchema = z.enum([
  FiberHashAlgorithm.ckb_hash,
  FiberHashAlgorithm.sha256,
]);

export const EventStatus = {
  DRAFT: 'DRAFT',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  CLOSED: 'CLOSED',
} as const;
export type EventStatus = (typeof EventStatus)[keyof typeof EventStatus];
export const eventStatusSchema = z.enum([
  EventStatus.DRAFT,
  EventStatus.ACTIVE,
  EventStatus.PAUSED,
  EventStatus.CLOSED,
]);

// ---------------------------------------------------------------------------
// Primitive Value Schemas
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CANONICAL_UINT_RE = /^(?:0|[1-9][0-9]*)$/;
const HEX_QUANTITY_RE = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const BIB_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const FIBER_PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
const FIBER_HASH256_RE = /^0x[0-9a-f]{64}$/;
const EVEN_0X_HEX_OR_EMPTY_RE = /^0x(?:[0-9a-fA-F]{2})*$/;

export const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(ID_RE, 'Must be an alphanumeric identifier (allowed separators: . _ : -)');

export const bibNumberSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(BIB_NUMBER_RE, 'Bib number must be alphanumeric (hyphens allowed)');

export const hex32Schema = z
  .string()
  .refine((v) => isValidHex(v, 32), 'Must be a 32-byte (64-char) hex string (optional 0x prefix)');

/** Fiber v0.10.1 compressed secp256k1 `Pubkey` (33 bytes = `02`/`03` + 64 lowercase hex chars, NO `0x`). */
export const fiberPubkeySchema = z
  .string()
  .regex(
    FIBER_PUBKEY_RE,
    'Must be a 66-char lowercase compressed secp256k1 pubkey (02/03 prefix, no 0x)',
  );

/** Fiber v0.10.1 `Hash256` (32 bytes = `0x` + 64 lowercase hex chars). */
export const fiberHash256Schema = z
  .string()
  .regex(FIBER_HASH256_RE, 'Must be a 32-byte Hash256 (0x + 64 lowercase hex chars)');

export const ckbHashTypeSchema = z.enum(['data', 'type', 'data1', 'data2']);
export const ckbNetworkSchema = z.enum(['testnet', 'mainnet']);
export const ckbScriptSchema = z.object({
  code_hash: fiberHash256Schema,
  hash_type: ckbHashTypeSchema,
  args: z.string().regex(EVEN_0X_HEX_OR_EMPTY_RE, 'Must be a 0x-prefixed even-length hex string'),
});

export const hex12Schema = z
  .string()
  .refine((v) => isValidHex(v, 12), 'Must be a 12-byte (24-char) hex string (optional 0x prefix)');

export const hex16Schema = z
  .string()
  .refine((v) => isValidHex(v, 16), 'Must be a 16-byte (32-char) hex string (optional 0x prefix)');

export const shannonsStringSchema = z
  .string()
  .regex(CANONICAL_UINT_RE, 'Must be a canonical non-negative integer shannon string')
  .refine((v) => BigInt(v) <= MAX_U128_SHANNONS, 'Exceeds maximum uint128 shannons');

export const positiveShannonsStringSchema = shannonsStringSchema.refine(
  (v) => BigInt(v) > 0n,
  'Must be greater than zero shannons',
);

export const hexQuantitySchema = z
  .string()
  .regex(
    HEX_QUANTITY_RE,
    'Must be a canonical lowercase 0x-prefixed hex quantity without leading zeros',
  )
  .refine((v) => BigInt(v) <= MAX_U128_SHANNONS, 'Exceeds maximum uint128 quantity');

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const passTokenSchema = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, 'Pass token must be base64url-encoded');

// ---------------------------------------------------------------------------
// API & Staging Payload Schemas
// ---------------------------------------------------------------------------

export const createEventSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(160),
  sponsorName: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  currency: fiberCurrencySchema.default(FiberCurrency.Fibt),
  budgetCapShannons: positiveShannonsStringSchema,
  maxPricePerClaimShannons: positiveShannonsStringSchema,
  maxClaimsPerPass: z.number().int().min(1).max(20).default(1),
  allowedPhotographerIds: z.array(idSchema).min(1).max(100).optional(),
  startsAt: isoDateTimeSchema.optional(),
  endsAt: isoDateTimeSchema.optional(),
});
export type CreateEventInput = z.infer<typeof createEventSchema>;

export const eventSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  sponsorName: z.string(),
  description: z.string().nullable(),
  status: eventStatusSchema,
  currency: fiberCurrencySchema,
  budgetCapShannons: shannonsStringSchema,
  reservedShannons: shannonsStringSchema,
  spentShannons: shannonsStringSchema,
  remainingShannons: shannonsStringSchema,
  maxPricePerClaimShannons: positiveShannonsStringSchema,
  maxClaimsPerPass: z.number().int().min(1),
  startsAt: isoDateTimeSchema.nullable(),
  endsAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type EventSummary = z.infer<typeof eventSummarySchema>;

export const issuePassesSchema = z.object({
  count: z.number().int().min(1).max(2000),
  expiresAt: isoDateTimeSchema.optional(),
  bibNumbers: z.array(bibNumberSchema).max(2000).optional(),
  labelPrefix: z.string().trim().max(64).optional(),
});
export type IssuePassesInput = z.infer<typeof issuePassesSchema>;

export const passSummarySchema = z.object({
  id: idSchema,
  eventId: idSchema,
  status: passStatusSchema,
  bibNumber: bibNumberSchema.nullable(),
  claimsUsed: z.number().int().min(0),
  maxClaims: z.number().int().min(1),
  expiresAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type PassSummary = z.infer<typeof passSummarySchema>;

export const stageOfferMetadataSchema = z.object({
  offerId: idSchema,
  eventId: idSchema,
  photographerId: idSchema,
  photographerName: z.string().trim().min(1).max(160).optional(),
  payeePubkey: fiberPubkeySchema,
  bibNumbers: z.array(bibNumberSchema).max(50).default([]),
  capturedAt: isoDateTimeSchema.optional(),
  checkpoint: z.string().trim().max(120).optional(),
  priceShannons: positiveShannonsStringSchema,
  currency: fiberCurrencySchema.default(FiberCurrency.Fibt),
  invoiceAddress: z.string().trim().min(16).max(4096),
  paymentHash: fiberHash256Schema,
  /** 32-byte hex derivation secret; Sponsor API must seal this immediately at rest and never return it publicly. */
  derivationSecretHex: hex32Schema,
  ivHex: hex12Schema,
  authTagHex: hex16Schema,
  ciphertextSha256Hex: hex32Schema,
  ciphertextBytes: z.number().int().min(16),
  plaintextMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).default('image/jpeg'),
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  expiresAt: isoDateTimeSchema,
});
export type StageOfferMetadata = z.infer<typeof stageOfferMetadataSchema>;

/** Public/runner-facing offer view — strictly omits derivation secrets and preimages. */
export const offerPublicSchema = z.object({
  offerId: idSchema,
  eventId: idSchema,
  photographerId: idSchema,
  photographerName: z.string().nullable(),
  status: offerStatusSchema,
  bibNumbers: z.array(bibNumberSchema),
  capturedAt: isoDateTimeSchema.nullable(),
  checkpoint: z.string().nullable(),
  priceShannons: positiveShannonsStringSchema,
  currency: fiberCurrencySchema,
  paymentHash: fiberHash256Schema,
  thumbnailUrl: z.string().min(1),
  plaintextMimeType: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export type OfferPublic = z.infer<typeof offerPublicSchema>;

export const createClaimSchema = z.object({
  offerId: idSchema,
});
export type CreateClaimInput = z.infer<typeof createClaimSchema>;

/** Public/runner-facing claim receipt — only exposes masked preimage/hash values. */
export const claimReceiptSchema = z.object({
  claimId: idSchema,
  eventId: idSchema,
  offerId: idSchema,
  status: claimStatusSchema,
  deliveryStatus: deliveryStatusSchema,
  priceShannons: positiveShannonsStringSchema,
  feeShannons: shannonsStringSchema.nullable(),
  currency: fiberCurrencySchema,
  paymentHash: fiberHash256Schema,
  maskedPaymentHash: z.string(),
  maskedPreimage: z.string().nullable(),
  fiberPaymentStatus: fiberPaymentStatusSchema.nullable(),
  failureReason: z.string().nullable(),
  downloadUrl: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  paidAt: isoDateTimeSchema.nullable(),
  unlockedAt: isoDateTimeSchema.nullable(),
  updatedAt: isoDateTimeSchema,
});
export type ClaimReceipt = z.infer<typeof claimReceiptSchema>;

export const adminLoginSchema = z.object({
  password: z.string().min(1).max(1024),
});
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

// ---------------------------------------------------------------------------
// Pagination DTOs
// ---------------------------------------------------------------------------

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().min(1).max(256).optional(),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  nextCursor: string | null;
}

export const paginationMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  hasNextPage: z.boolean(),
  hasPrevPage: z.boolean(),
  nextCursor: z.string().nullable(),
});

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}

export function paginatedResponseSchema<T extends z.ZodType>(
  itemSchema: T,
): z.ZodObject<{
  items: z.ZodArray<T>;
  pagination: typeof paginationMetaSchema;
}> {
  return z.object({
    items: z.array(itemSchema),
    pagination: paginationMetaSchema,
  });
}

export function buildPaginationMeta(params: {
  page: number;
  pageSize: number;
  total: number;
  nextCursor?: string | null;
}): PaginationMeta {
  const totalPages = params.total === 0 ? 0 : Math.ceil(params.total / params.pageSize);
  return {
    page: params.page,
    pageSize: params.pageSize,
    total: params.total,
    totalPages,
    hasNextPage: params.page < totalPages,
    hasPrevPage: params.page > 1 && totalPages > 0,
    nextCursor: params.nextCursor ?? null,
  };
}
