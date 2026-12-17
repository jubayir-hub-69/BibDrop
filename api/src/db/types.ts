import type { FiberCurrency } from '@bibdrop/shared';

export type EventRowStatus = 'active' | 'paused' | 'closed';
export type PhotographerStatus = 'active' | 'revoked';
export type OfferRowStatus = 'staged' | 'claimed' | 'expired' | 'revoked' | 'repair_pending';
export type ClaimPayoutStatus =
  | 'pending'
  | 'dispatching'
  | 'inflight'
  | 'unknown_outcome'
  | 'succeeded'
  | 'failed';
export type ClaimDeliveryStatus = 'locked' | 'unlocked' | 'delivered' | 'needs_repair';
export type LedgerEntryType =
  | 'cap_set'
  | 'cap_updated'
  | 'reserve'
  | 'settle'
  | 'fee_refund'
  | 'release'
  | 'repair_flagged'
  | 'repair_resolved';
export type PassFilterStatus = 'active' | 'claimed' | 'pending' | 'revoked' | 'expired';

export interface EventRecord {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sponsorName: string;
  sponsorNote: string | null;
  capShannons: bigint;
  reservedShannons: bigint;
  spentShannons: bigint;
  priceShannons: bigint;
  maxFeeShannons: bigint;
  maxFeeRate: number;
  currency: FiberCurrency;
  status: EventRowStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PhotographerRecord {
  id: string;
  eventId: string;
  displayName: string;
  fiberPubkey: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
  status: PhotographerStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PassRecord {
  id: string;
  eventId: string;
  passHash: string;
  bibNumber: string;
  runnerLabel: string | null;
  expiresAtMs: number;
  revokedAtMs: number | null;
  createdAtMs: number;
}

export interface PassListItem extends PassRecord {
  offerCount: number;
  claimId: string | null;
  claimPayoutStatus: ClaimPayoutStatus | null;
  claimDeliveryStatus: ClaimDeliveryStatus | null;
  claimOfferId: string | null;
}

export interface PassSessionRecord {
  id: string;
  passId: string;
  eventId: string;
  sessionHash: string;
  expiresAtMs: number;
  createdAtMs: number;
  lastSeenAtMs: number;
}

export interface AdminSessionRecord {
  id: string;
  sessionHash: string;
  label: string;
  expiresAtMs: number;
  createdAtMs: number;
  lastSeenAtMs: number;
}

export interface OfferRecord {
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
  ivHex: string;
  authTagHex: string;
  sealedDerivationSecret: string;
  encryptedRelPath: string;
  previewRelPath: string;
  previewMimeType: string;
  priceShannons: bigint;
  paymentHash: string;
  invoiceRaw: string;
  invoiceExpiresAtMs: number;
  status: OfferRowStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PassOfferRecord extends OfferRecord {
  displayOrder: number;
}

export interface ClaimRecord {
  id: string;
  eventId: string;
  passId: string;
  passHash: string;
  offerId: string;
  photographerId: string;
  paymentHash: string;
  priceShannons: bigint;
  reservedFeeShannons: bigint;
  reservedActiveShannons: bigint;
  actualFeeShannons: bigint | null;
  feeReconciled: boolean;
  payoutStatus: ClaimPayoutStatus;
  deliveryStatus: ClaimDeliveryStatus;
  sealedPreimage: string | null;
  preimageMasked: string | null;
  paymentHashMasked: string;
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

export interface LedgerEntryRecord {
  id: number;
  eventId: string;
  claimId: string | null;
  entryType: LedgerEntryType;
  deltaCapShannons: bigint;
  deltaReservedShannons: bigint;
  deltaSpentShannons: bigint;
  paymentHash: string | null;
  note: string | null;
  createdAtMs: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface EventSummaryRecord {
  event: EventRecord;
  remainingShannons: bigint;
  photographers: {
    total: number;
    active: number;
    revoked: number;
  };
  passes: {
    total: number;
    revoked: number;
  };
  offers: {
    total: number;
    staged: number;
    claimed: number;
    expired: number;
    revoked: number;
    repairPending: number;
  };
  claims: {
    total: number;
    pending: number;
    dispatching: number;
    inflight: number;
    unknownOutcome: number;
    succeeded: number;
    failed: number;
    locked: number;
    unlocked: number;
    delivered: number;
    needsRepair: number;
  };
  claimsReservedSumShannons: bigint;
  claimsSpentSumShannons: bigint;
  ledgerCapSumShannons: bigint;
  ledgerReservedSumShannons: bigint;
  ledgerSpentSumShannons: bigint;
  reconciliationInvariantOk: boolean;
}

// ---------------------------------------------------------------------------
// Method Parameter & Result Types
// ---------------------------------------------------------------------------

export interface CreateEventParams {
  id?: string;
  slug: string;
  name: string;
  description?: string | null;
  sponsorName: string;
  sponsorNote?: string | null;
  capShannons: bigint;
  priceShannons: bigint;
  maxFeeShannons: bigint;
  maxFeeRate?: number;
  currency?: FiberCurrency;
  status?: EventRowStatus;
  note?: string | null;
  nowMs?: number;
}

export interface UpdateEventParams {
  name?: string;
  description?: string | null;
  sponsorName?: string;
  sponsorNote?: string | null;
  capShannons?: bigint;
  priceShannons?: bigint;
  maxFeeShannons?: bigint;
  maxFeeRate?: number;
  status?: EventRowStatus;
  note?: string | null;
  nowMs?: number;
}

export interface CreatePhotographerParams {
  id?: string;
  eventId: string;
  displayName: string;
  fiberPubkey: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
  nowMs?: number;
}

export interface BatchCreatePassItem {
  id?: string;
  passHash: string;
  bibNumber: string;
  runnerLabel?: string | null;
  expiresAtMs: number;
}

export interface BatchCreatePassesOptions {
  /** Auto-link staged offers whose `photo_code` equals `bibNumber` or starts with `<bibNumber>-`. */
  autoLinkOffers?: boolean;
  nowMs?: number;
}

export interface BatchCreatePassesResult {
  passes: PassRecord[];
  linkedOfferCount: number;
}

export interface ListPassesQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: PassFilterStatus;
  nowMs?: number;
}

export interface ReissuePassOptions {
  newPassId?: string;
  nowMs?: number;
}

export interface ReissuePassResult {
  revokedPass: PassRecord;
  newPass: PassRecord;
  copiedOfferCount: number;
}

export interface CreatePassSessionParams {
  id?: string;
  passId: string;
  eventId: string;
  sessionHash: string;
  expiresAtMs: number;
  nowMs?: number;
}

export interface CreateAdminSessionParams {
  id?: string;
  sessionHash: string;
  label?: string;
  expiresAtMs: number;
  nowMs?: number;
}

export interface SessionLookupOptions {
  /** Update `last_seen_at_ms` (throttled to 30s intervals). Defaults to `true`. */
  touch?: boolean;
}

export interface StageOfferParams {
  offerId?: string;
  eventId: string;
  photographerId: string;
  photoCode: string;
  title?: string | null;
  mimeType: string;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  ivHex: string;
  authTagHex: string;
  sealedDerivationSecret: string;
  encryptedRelPath: string;
  previewRelPath: string;
  previewMimeType: string;
  priceShannons: bigint;
  paymentHash: string;
  invoiceRaw: string;
  invoiceExpiresAtMs: number;
  /** Optional bib number; when supplied, auto-links to existing active unclaimed passes with this bib. */
  bibNumber?: string | null;
  nowMs?: number;
}

export interface StageOfferResult {
  offer: OfferRecord;
  created: boolean;
  replacedPaths: string[];
  autoLinkedPassCount: number;
}

export interface ListOffersQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: OfferRowStatus;
  photographerId?: string;
}

export interface ApplyOfferRepairParams {
  photographerId?: string;
  paymentHash: string;
  mimeType: string;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  ivHex: string;
  authTagHex: string;
  sealedDerivationSecret: string;
  encryptedRelPath: string;
  previewRelPath: string;
  previewMimeType: string;
  note?: string | null;
  nowMs?: number;
}

export interface ApplyOfferRepairResult {
  offer: OfferRecord;
  claim: ClaimRecord;
  replacedPaths: string[];
}

export interface ReserveClaimParams {
  claimId?: string;
  eventId: string;
  passId: string;
  offerId: string;
  minInvoiceRemainingSeconds: number;
  nowMs?: number;
}

export interface ReserveClaimResult {
  kind: 'reserved' | 'existing';
  claim: ClaimRecord;
}

export interface ClaimNextForDispatchParams {
  workerId: string;
  limit: number;
  leaseMs: number;
  nowMs?: number;
}

export interface SettleClaimSuccessParams {
  claimId: string;
  actualFeeShannons: bigint;
  sealedPreimage: string;
  preimageMasked: string;
  nowMs?: number;
}

export interface SettleClaimSuccessResult {
  claim: ClaimRecord;
  alreadySettled: boolean;
  refundedFeeShannons: bigint;
}

export interface FailClaimAndReleaseParams {
  claimId: string;
  failedError: string;
  nowMs?: number;
}

export interface FailClaimAndReleaseResult {
  claim: ClaimRecord;
  alreadyFailed: boolean;
  releasedShannons: bigint;
}

export interface MarkClaimNeedsRepairParams {
  claimId: string;
  reason: string;
  nowMs?: number;
}

export interface MarkClaimNeedsRepairResult {
  claim: ClaimRecord;
  alreadyNeedsRepair: boolean;
}

export interface ListClaimsQuery {
  page?: number;
  limit?: number;
  payoutStatus?: ClaimPayoutStatus;
  deliveryStatus?: ClaimDeliveryStatus;
  search?: string;
}

export interface ListLedgerQuery {
  page?: number;
  limit?: number;
  entryType?: LedgerEntryType;
  claimId?: string;
}
