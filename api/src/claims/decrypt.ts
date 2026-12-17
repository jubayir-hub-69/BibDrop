import {
  AppError,
  ConflictError,
  OfferDecryptionError,
  type Logger,
  decryptOfferAssetWithTag,
  splitCiphertextWithTag,
  unsealSecret,
  verifyPreimageMatchesHash,
} from '@bibdrop/shared';
import type { ApiConfig } from '../config.js';
import type { BibDropRepository, ClaimRecord, OfferRecord } from '../db/index.js';
import type { BlobStore } from '../storage/blob-store.js';
import type { ClaimEventBus } from './events.js';

export interface DecryptOfferBlobParams {
  blobStore: BlobStore;
  sponsorSealKey: string;
  offer: OfferRecord;
  paymentPreimageHex: string;
}

export interface DecryptedClaimPhoto {
  plaintext: Buffer;
  mimeType: string;
  offer: OfferRecord;
}

export interface DecryptClaimPhotoDeps {
  config: Pick<ApiConfig, 'sponsorSealKey'>;
  repo: BibDropRepository;
  blobStore: BlobStore;
  eventBus?: ClaimEventBus;
  logger?: Logger;
  clock?: () => number;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

function describeBlobFailure(err: unknown): string {
  if (isErrnoException(err) && err.code === 'ENOENT') {
    return 'Encrypted photo blob is missing from storage';
  }
  if (err instanceof OfferDecryptionError) {
    return err.message;
  }
  if (err instanceof Error && err.message.length > 0) {
    return err.message.slice(0, 500);
  }
  return 'Encrypted photo blob failed integrity or decryption verification';
}

/**
 * Reads an offer's encrypted blob from disk, verifies byte length, SHA-256,
 * and trailing GCM auth tag, unseals `offer.sealedDerivationSecret`, and
 * decrypts with the canonical length-prefixed AAD.
 *
 * Caller is responsible for discarding/zeroing the returned buffer once used
 * when only performing a verification check.
 */
export async function decryptOfferBlobWithPreimage(
  params: DecryptOfferBlobParams,
): Promise<Buffer> {
  const { blobStore, sponsorSealKey, offer, paymentPreimageHex } = params;

  const { buffer, bytes, sha256Hex } = await blobStore.readBufferWithSha256(offer.encryptedRelPath);

  if (bytes !== offer.ciphertextBytes) {
    throw new OfferDecryptionError(
      `Encrypted blob length mismatch: expected ${offer.ciphertextBytes} bytes, found ${bytes}`,
    );
  }
  if (sha256Hex !== offer.ciphertextSha256) {
    throw new OfferDecryptionError('Encrypted blob SHA-256 digest mismatch');
  }

  const { authTagHex } = splitCiphertextWithTag(buffer);
  if (authTagHex !== offer.authTagHex.toLowerCase()) {
    throw new OfferDecryptionError('Encrypted blob trailing GCM auth tag mismatch');
  }

  const derivationSecretHex = unsealSecret(
    offer.sealedDerivationSecret,
    sponsorSealKey,
    `offer:${offer.id}`,
  );

  return decryptOfferAssetWithTag({
    ciphertextWithTag: buffer,
    ivHex: offer.ivHex,
    paymentPreimageHex,
    derivationSecretHex,
    aad: {
      eventId: offer.eventId,
      offerId: offer.id,
      photographerId: offer.photographerId,
      priceShannons: offer.priceShannons,
    },
  });
}

function flagClaimNeedsRepair(
  deps: DecryptClaimPhotoDeps,
  claim: ClaimRecord,
  reason: string,
): ClaimRecord {
  const nowMs = (deps.clock ?? Date.now)();
  const cleanReason = reason.trim().length > 0 ? reason.trim().slice(0, 1000) : 'Asset decryption failed';
  try {
    const result = deps.repo.markClaimNeedsRepair({
      claimId: claim.id,
      reason: cleanReason,
      nowMs,
    });
    if (!result.alreadyNeedsRepair) {
      deps.eventBus?.publish(result.claim);
    }
    return result.claim;
  } catch (err) {
    deps.logger?.error('Failed to mark claim needs_repair', {
      claimId: claim.id,
      offerId: claim.offerId,
      err,
    });
    return claim;
  }
}

/**
 * Loads, SHA-256-verifies, unseals, and decrypts an unlocked claim's staged photo.
 * On missing/corrupted blob or AES-GCM authentication failure, marks the claim
 * `needs_repair` (preserving `payout_status = 'succeeded'` with zero second charge)
 * and throws `AppError(503, 'DELIVERY_NEEDS_REPAIR')`.
 */
export async function decryptClaimPhoto(
  claim: ClaimRecord,
  deps: DecryptClaimPhotoDeps,
): Promise<DecryptedClaimPhoto> {
  if (claim.payoutStatus !== 'succeeded') {
    throw new ConflictError('Claim payment has not succeeded yet', {
      code: 'CLAIM_NOT_UNLOCKED',
    });
  }
  if (claim.deliveryStatus === 'needs_repair') {
    throw new AppError(
      'Photo delivery is awaiting seller repair; no additional payment will be charged',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }
  if (claim.deliveryStatus !== 'unlocked' && claim.deliveryStatus !== 'delivered') {
    throw new ConflictError('Claim asset is locked', {
      code: 'CLAIM_NOT_UNLOCKED',
    });
  }

  if (claim.sealedPreimage === null) {
    deps.logger?.error('Succeeded claim is missing sealed preimage', {
      claimId: claim.id,
      offerId: claim.offerId,
    });
    throw new AppError(
      'Claim settlement key is unavailable; operator intervention required',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }

  let preimageHex: string;
  try {
    preimageHex = unsealSecret(claim.sealedPreimage, deps.config.sponsorSealKey, `claim:${claim.id}`);
  } catch (err) {
    deps.logger?.error('Failed to unseal claim preimage', {
      claimId: claim.id,
      offerId: claim.offerId,
      err,
    });
    throw new AppError(
      'Claim settlement key could not be verified; operator intervention required',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }

  if (!verifyPreimageMatchesHash(preimageHex, claim.paymentHash)) {
    deps.logger?.error('Unsealed claim preimage does not match payment_hash', {
      claimId: claim.id,
      offerId: claim.offerId,
      paymentHash: claim.paymentHash,
    });
    throw new AppError(
      'Claim settlement key mismatch; operator intervention required',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }

  const offer = deps.repo.getOfferById(claim.offerId);
  if (offer === null) {
    const reason = 'Associated offer record not found';
    deps.logger?.error(reason, { claimId: claim.id, offerId: claim.offerId });
    flagClaimNeedsRepair(deps, claim, reason);
    throw new AppError(
      'Photo asset is unavailable and has been flagged for repair',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }

  try {
    const plaintext = await decryptOfferBlobWithPreimage({
      blobStore: deps.blobStore,
      sponsorSealKey: deps.config.sponsorSealKey,
      offer,
      paymentPreimageHex: preimageHex,
    });
    return { plaintext, mimeType: offer.mimeType, offer };
  } catch (err) {
    const reason = describeBlobFailure(err);
    deps.logger?.warn('Claim photo failed integrity/decryption check; flagging needs_repair', {
      claimId: claim.id,
      offerId: offer.id,
      reason,
      errName: err instanceof Error ? err.name : 'UnknownError',
    });
    flagClaimNeedsRepair(deps, claim, reason);
    throw new AppError(
      'Photo file failed integrity check and has been flagged for seller repair',
      'DELIVERY_NEEDS_REPAIR',
      503,
    );
  }
}

/**
 * Post-settlement verification helper: test-decrypts the encrypted blob using the
 * just-recovered preimage and immediately zeroes/discards the plaintext buffer.
 * Marks the claim `needs_repair` on any blob/auth failure (keeping `payout_status = 'succeeded'`).
 */
export async function verifySettledClaimBlob(
  claim: ClaimRecord,
  preimageHex: string,
  deps: DecryptClaimPhotoDeps,
): Promise<ClaimRecord> {
  const offer = deps.repo.getOfferById(claim.offerId);
  if (offer === null) {
    return flagClaimNeedsRepair(deps, claim, 'Associated offer record not found');
  }

  let plaintext: Buffer | undefined;
  try {
    plaintext = await decryptOfferBlobWithPreimage({
      blobStore: deps.blobStore,
      sponsorSealKey: deps.config.sponsorSealKey,
      offer,
      paymentPreimageHex: preimageHex,
    });
    return claim;
  } catch (err) {
    const reason = describeBlobFailure(err);
    deps.logger?.warn('Post-settlement blob verification failed; flagging needs_repair', {
      claimId: claim.id,
      offerId: offer.id,
      reason,
      errName: err instanceof Error ? err.name : 'UnknownError',
    });
    return flagClaimNeedsRepair(deps, claim, reason);
  } finally {
    plaintext?.fill(0);
  }
}
