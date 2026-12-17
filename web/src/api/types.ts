import type {
  FiberCurrency,
  FiberInvoiceStatus,
  PaginationMeta,
} from '@bibdrop/shared/browser';

export type { FiberCurrency, FiberInvoiceStatus, PaginationMeta };

// ---------------------------------------------------------------------------
// Domain Status Enums (exact wire values from api/src/db/types.ts & seller/)
// ---------------------------------------------------------------------------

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
export type LiveInvoiceStatus = FiberInvoiceStatus | 'Unknown';
export type SupportedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

// ---------------------------------------------------------------------------
// Health Endpoints
// ---------------------------------------------------------------------------

export interface SponsorHealthResponse {
  ok: boolean;
  service: string;
  uptimeMs: number;
  schemaVersion: string;
}

export interface GalleryHealthResponse {
  ok: boolean;
  service: string;
  live: boolean;
  nodeConnected: boolean;
  pubkeyMasked: string | null;
  uptimeMs: number;
}

export type GalleryHealthProbeResult =
  | { online: true; data: GalleryHealthResponse }
  | { online: false; reason: string };

// ---------------------------------------------------------------------------
// Runner Pass & Claim DTOs (:4000 /api/passes/* & /api/claim/*)
// ---------------------------------------------------------------------------

export interface PassPublicDto {
  id: string;
  eventId: string;
  bibNumber: string;
  runnerLabel: string | null;
  expiresAtMs: number;
  createdAtMs: number;
}

export interface EventPublicDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sponsorName: string;
  sponsorNote: string | null;
  status: EventRowStatus;
  currency: FiberCurrency;
  capReached: boolean;
}

export interface OfferPublicDto {
  id: string;
  photoCode: string;
  title: string | null;
  width: number;
  height: number;
  previewUrl: string;
  status: OfferRowStatus;
  invoiceExpiresAtMs: number;
  isExpired: boolean;
}

export interface ClaimRunnerDto {
  id: string;
  eventId: string;
  offerId: string;
  payoutStatus: ClaimPayoutStatus;
  deliveryStatus: ClaimDeliveryStatus;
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

export interface PassSessionResponse {
  pass: PassPublicDto;
  event: EventPublicDto;
}

export interface ClaimMeResponse {
  pass: PassPublicDto;
  event: EventPublicDto;
  offers: OfferPublicDto[];
  claim: ClaimRunnerDto | null;
}

export interface SubmitClaimResponse {
  claim: ClaimRunnerDto;
}

export interface ClaimStatusResponse {
  claim: ClaimRunnerDto | null;
}

// ---------------------------------------------------------------------------
// Sponsor Admin DTOs (:4000 /api/admin/*)
// ---------------------------------------------------------------------------

export interface AdminAuthSessionDto {
  authenticated: true;
  label: string;
  expiresAtMs: number;
}

export interface ReconcilerStats {
  running: boolean;
  lastRunAtMs: number | null;
  lastError: string | null;
  totalRuns: number;
  totalRecovered: number;
  totalSettled: number;
  totalFailed: number;
  totalUnknown: number;
}

export interface AdminNodeReachableResponse {
  reachable: true;
  network: string;
  currency: FiberCurrency;
  version: string;
  pubkeyMasked: string;
  peerCount: number;
  channelCount: number;
  readyChannelCount: number;
  pendingChannelCount: number;
  localBalanceShannons: string;
  remoteBalanceShannons: string;
  offeredTlcBalanceShannons: string;
  reconciler: ReconcilerStats;
}

export interface AdminNodeUnreachableResponse {
  reachable: false;
  network: string;
  currency: FiberCurrency;
  error: string;
  reconciler: ReconcilerStats;
}

export type AdminNodeResponse = AdminNodeReachableResponse | AdminNodeUnreachableResponse;

export interface ReconcileResponse {
  stats: ReconcilerStats;
}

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
  status: EventRowStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface EventSummaryDto {
  event: EventAdminDto;
  remainingShannons: string;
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
  claimsReservedSumShannons: string;
  claimsSpentSumShannons: string;
  ledgerCapSumShannons: string;
  ledgerReservedSumShannons: string;
  ledgerSpentSumShannons: string;
  reconciliationInvariantOk: boolean;
}

export interface PhotographerDto {
  id: string;
  eventId: string;
  displayName: string;
  fiberPubkey: string;
  apiKeyPrefix: string;
  status: PhotographerStatus;
  createdAtMs: number;
  updatedAtMs: number;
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
  claimPayoutStatus?: ClaimPayoutStatus | null;
  claimDeliveryStatus?: ClaimDeliveryStatus | null;
  claimOfferId?: string | null;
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
  status: OfferRowStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface OfferAdminDto extends OfferBaseDto {
  previewUrl: string;
}

export interface ClaimAdminDto {
  id: string;
  eventId: string;
  passId: string;
  offerId: string;
  photographerId: string;
  bibNumber?: string | null;
  photoCode?: string | null;
  paymentHash: string;
  paymentHashMasked: string;
  preimageMasked: string | null;
  priceShannons: string;
  reservedFeeShannons: string;
  reservedActiveShannons: string;
  actualFeeShannons: string | null;
  feeReconciled: boolean;
  payoutStatus: ClaimPayoutStatus;
  deliveryStatus: ClaimDeliveryStatus;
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
}

export interface LedgerEntryDto {
  id: number;
  eventId: string;
  claimId: string | null;
  entryType: LedgerEntryType;
  deltaCapShannons: string;
  deltaReservedShannons: string;
  deltaSpentShannons: string;
  paymentHash: string | null;
  note: string | null;
  createdAtMs: number;
}

export interface AdminPageResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface MintedPassDto {
  id: string;
  bibNumber: string;
  runnerLabel: string | null;
  expiresAtMs: number;
  token: string;
  claimUrl: string;
}

export interface BatchCreatePassesResponse {
  passes: MintedPassDto[];
  linkedOfferCount: number;
}

export interface ReissuePassResponse {
  pass: PassAdminDto;
  revokedPassId: string;
  copiedOfferCount: number;
  token: string;
  claimUrl: string;
}

export interface CreatePhotographerResponse {
  photographer: PhotographerDto;
  apiKey: string;
}

// Admin Request Payloads & Query Params
export interface CreateEventRequest {
  id?: string;
  slug?: string;
  name: string;
  description?: string | null;
  sponsorName: string;
  sponsorNote?: string | null;
  capShannons: string;
  priceShannons: string;
  maxFeeShannons?: string;
  maxFeeRate?: number;
  currency?: FiberCurrency;
  status?: EventRowStatus;
  note?: string | null;
}

export interface UpdateEventRequest {
  name?: string;
  description?: string | null;
  sponsorName?: string;
  sponsorNote?: string | null;
  capShannons?: string;
  priceShannons?: string;
  maxFeeShannons?: string;
  maxFeeRate?: number;
  status?: EventRowStatus;
  note?: string | null;
}

export interface CreatePhotographerRequest {
  id?: string;
  displayName: string;
  fiberPubkey: string;
  apiKey?: string;
}

export interface ExplicitBatchPassItem {
  bibNumber: string;
  runnerLabel?: string | null;
  offerIds?: string[];
  expiresInSeconds?: number;
}

export interface BatchCreatePassesExplicitRequest {
  passes: ExplicitBatchPassItem[];
  defaultExpiresInSeconds?: number;
  autoLinkOffers?: boolean;
}

export interface BatchCreatePassesRangeRequest {
  startBib: number;
  count: number;
  prefix?: string;
  padWidth?: number;
  runnerLabelPrefix?: string;
  expiresInSeconds?: number;
  autoLinkOffers?: boolean;
}

export type BatchCreatePassesRequest =
  | BatchCreatePassesExplicitRequest
  | BatchCreatePassesRangeRequest;

export interface ListPassesParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: PassFilterStatus;
}

export interface ListClaimsParams {
  page?: number;
  limit?: number;
  search?: string;
  payoutStatus?: ClaimPayoutStatus;
  deliveryStatus?: ClaimDeliveryStatus;
}

export interface ListOffersParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: OfferRowStatus;
  photographerId?: string;
}

export interface ListLedgerParams {
  page?: number;
  limit?: number;
  entryType?: LedgerEntryType;
  claimId?: string;
}

// ---------------------------------------------------------------------------
// Seller Gallery DTOs (:4020 /api/gallery/*)
// ---------------------------------------------------------------------------

export type SellerAuthMeResponse =
  | { authenticated: false }
  | { authenticated: true; authMethod: 'cookie'; expiresAtMs: number }
  | { authenticated: true; authMethod: 'bearer' };

export interface SellerLoginResponse {
  authenticated: true;
  expiresAtMs: number;
}

export interface SellerLogoutResponse {
  authenticated: false;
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

export interface SellerOfferPublic {
  offerId: string;
  eventId: string;
  photographerId: string;
  bibNumber: string;
  photoCode: string;
  title: string | null;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  priceShannons: string;
  paymentHash: string;
  paymentHashMasked: string;
  invoiceExpiresAtMs: number;
  previewUrl: string;
  stagedRemote: boolean;
  stagedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface GalleryOfferItem extends SellerOfferPublic {
  invoiceStatus: LiveInvoiceStatus;
}

export interface GalleryOffersResponse {
  items: GalleryOfferItem[];
  pagination: PaginationMeta;
  fiberReachable: boolean;
}

export interface GalleryChannelDto {
  channelId: string;
  peerPubkey: string;
  peerPubkeyMasked: string;
  isPublic: boolean;
  isAcceptor: boolean;
  isOneWay: boolean;
  enabled: boolean;
  stateName: string;
  isReady: boolean;
  localBalanceShannons: string;
  remoteBalanceShannons: string;
  offeredTlcBalanceShannons: string;
  receivedTlcBalanceShannons: string;
  pendingTlcsCount: number;
  createdAtMs: number;
}

export interface GalleryPeerDto {
  pubkey: string;
  pubkeyMasked: string;
  address: string;
}

export interface GalleryNodeConnectedResponse {
  connected: true;
  version: string;
  commitHash: string;
  pubkey: string;
  pubkeyMasked: string;
  nodeName: string | null;
  chainHash: string;
  addresses: string[];
  channelCount: number;
  pendingChannelCount: number;
  readyChannelCount: number;
  peersCount: number;
  totalLocalBalanceShannons: string;
  totalRemoteBalanceShannons: string;
  channels: GalleryChannelDto[];
  peers: GalleryPeerDto[];
}

export interface GalleryNodeDisconnectedResponse {
  connected: false;
  error: string;
}

export type GalleryNodeResponse =
  | GalleryNodeConnectedResponse
  | GalleryNodeDisconnectedResponse;

export interface ListGalleryOffersParams {
  eventId?: string;
  bibNumber?: string;
  search?: string;
  staged?: boolean;
  status?: LiveInvoiceStatus;
  page?: number;
  limit?: number;
  refresh?: boolean;
}

export interface PackGalleryPhotoInput {
  file: File;
  bibNumber: string;
  photoCode?: string;
  title?: string;
  offerId?: string;
  eventId?: string;
  photographerId?: string;
  priceShannons?: string;
  priceCkb?: string;
  expirySeconds?: number;
  stage?: boolean;
  overwrite?: boolean;
}

export interface PackGalleryPhotoResponse {
  offer: SellerOfferPublic;
  created: boolean;
}

export interface RepairGalleryOfferResponse {
  offer: SellerOfferPublic;
  previousCiphertextSha256: string;
}
