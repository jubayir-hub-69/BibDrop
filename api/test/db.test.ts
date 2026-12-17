import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AppError,
  ConflictError,
  ExpiredError,
  InsufficientCapError,
  ValidationError,
  hashPassword,
  sealSecret,
} from '@bibdrop/shared';
import { MAX_SQLITE_INT64, loadConfig, parseDotEnvContent } from '../src/config.js';
import {
  BibDropRepository,
  EXPECTED_SCHEMA_VERSION,
  openDatabase,
  type DatabaseHandle,
} from '../src/db/index.js';
import {
  ADMIN_SESSION_COOKIE,
  MemoryRateLimiter,
  PASS_SESSION_COOKIE,
  assertSameOriginOrAllowed,
  buildCookieOptions,
  escapeCsvCell,
  formatCsvDocument,
} from '../src/security/index.js';
import { BlobStore, buildBlobRelPath, buildUniqueBlobRelPath } from '../src/storage/blob-store.js';

const TEST_SEAL_KEY = '11'.repeat(32);
const TEST_PUBKEY = `02${'ab'.repeat(32)}`;
const BASE_NOW = 1_797_500_000_000;

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function hash256(seed: string): string {
  return `0x${sha256(seed)}`;
}

function makeBaseEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    SPONSOR_ADMIN_PASSWORD: 'super-secret-admin-passphrase',
    SPONSOR_SESSION_SECRET: 'a'.repeat(32),
    SPONSOR_SEAL_KEY: TEST_SEAL_KEY,
    ...overrides,
  };
}

describe('db, config, blob-store, and security', () => {
  const tempDirs: string[] = [];
  const openHandles: DatabaseHandle[] = [];

  function makeTempDir(prefix = 'bibdrop-api-test-'): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function makeDb(fileName?: string): { handle: DatabaseHandle; repo: BibDropRepository; dbPath: string } {
    const dbPath = fileName !== undefined ? path.join(makeTempDir(), fileName) : ':memory:';
    const handle = openDatabase(dbPath);
    openHandles.push(handle);
    return { handle, repo: new BibDropRepository(handle), dbPath };
  }

  function seedEventAndPhotographer(
    repo: BibDropRepository,
    overrides?: { capShannons?: bigint; priceShannons?: bigint; maxFeeShannons?: bigint },
  ) {
    const event = repo.createEvent({
      id: 'evt_1',
      slug: 'city-10k-2026',
      name: 'City 10K 2026',
      sponsorName: 'Acme Running',
      capShannons: overrides?.capShannons ?? 1_000_000_000n, // 10 CKB
      priceShannons: overrides?.priceShannons ?? 100_000_000n, // 1 CKB
      maxFeeShannons: overrides?.maxFeeShannons ?? 100_000n, // 0.001 CKB
      nowMs: BASE_NOW,
    });
    const apiKeyHash = sha256('seller-api-key-1');
    const photographer = repo.createPhotographer({
      id: 'ph_1',
      eventId: event.id,
      displayName: 'Finish Line Studio',
      fiberPubkey: TEST_PUBKEY,
      apiKeyHash,
      apiKeyPrefix: 'sell_123',
      nowMs: BASE_NOW,
    });
    return { event, photographer, apiKeyHash };
  }

  function stageSampleOffer(
    repo: BibDropRepository,
    params: {
      offerId: string;
      photoCode: string;
      eventId?: string;
      photographerId?: string;
      priceShannons?: bigint;
      expiresAtMs?: number;
      bibNumber?: string;
      paymentSeed?: string;
      encRelPath?: string;
      preRelPath?: string;
    },
  ) {
    const eventId = params.eventId ?? 'evt_1';
    const offerId = params.offerId;
    return repo.stageOffer({
      offerId,
      eventId,
      photographerId: params.photographerId ?? 'ph_1',
      photoCode: params.photoCode,
      title: `Photo ${params.photoCode}`,
      mimeType: 'image/jpeg',
      width: 1200,
      height: 800,
      plaintextBytes: 1000,
      ciphertextBytes: 1016,
      ciphertextSha256: sha256(`ct-${offerId}-${params.paymentSeed ?? '1'}`),
      ivHex: 'aa'.repeat(12),
      authTagHex: 'bb'.repeat(16),
      sealedDerivationSecret: sealSecret('cc'.repeat(32), TEST_SEAL_KEY, `offer:${offerId}`),
      encryptedRelPath:
        params.encRelPath ?? buildBlobRelPath({ eventId, kind: 'enc', offerId, ext: 'bin' }),
      previewRelPath:
        params.preRelPath ?? buildBlobRelPath({ eventId, kind: 'pre', offerId, ext: 'webp' }),
      previewMimeType: 'image/webp',
      priceShannons: params.priceShannons ?? 100_000_000n,
      paymentHash: hash256(params.paymentSeed ?? `pay-${offerId}`),
      invoiceRaw: `fibt1test${offerId}`,
      invoiceExpiresAtMs: params.expiresAtMs ?? BASE_NOW + 3_600_000,
      bibNumber: params.bibNumber,
      nowMs: BASE_NOW,
    });
  }

  afterEach(() => {
    while (openHandles.length > 0) {
      openHandles.pop()!.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // Schema, PRAGMAs & BigInt safeIntegers
  // -------------------------------------------------------------------------

  it('opens file DB with required PRAGMAs and runs schema idempotently', () => {
    const { handle, dbPath } = makeDb('nested/dir/bibdrop.db');
    expect(handle.schemaVersion).toBe(EXPECTED_SCHEMA_VERSION);

    const pragmas = handle.getPragmas();
    expect(pragmas.journalMode).toBe('wal');
    expect(pragmas.synchronous).toBe(2); // FULL = 2
    expect(pragmas.busyTimeout).toBe(5000);
    expect(pragmas.foreignKeys).toBe(1);
    expect(pragmas.tempStore).toBe(2); // MEMORY = 2

    handle.close();

    // Re-opening the same DB is idempotent.
    const reopened = openDatabase(dbPath);
    openHandles.push(reopened);
    expect(reopened.schemaVersion).toBe('1');
    expect(reopened.getPragmas().foreignKeys).toBe(1);
  });

  it('round-trips shannons above Number.MAX_SAFE_INTEGER as exact bigint', () => {
    const { repo } = makeDb();
    const hugeCap = 9_007_199_254_740_993n; // MAX_SAFE_INTEGER + 2 (cannot be exact JS number)
    const hugePrice = 4_503_599_627_370_497n;
    const hugeFee = 123_456_789_012_345n;

    const event = repo.createEvent({
      id: 'evt_big',
      slug: 'big-event',
      name: 'Big Event',
      sponsorName: 'Whale',
      capShannons: hugeCap,
      priceShannons: hugePrice,
      maxFeeShannons: hugeFee,
      nowMs: BASE_NOW,
    });

    expect(typeof event.capShannons).toBe('bigint');
    expect(event.capShannons).toBe(hugeCap);
    expect(event.priceShannons).toBe(hugePrice);
    expect(event.maxFeeShannons).toBe(hugeFee);

    const fetched = repo.getEventBySlug('big-event')!;
    expect(fetched.capShannons).toBe(9_007_199_254_740_993n);

    // Reject cap below committed and overflow above MAX_SQLITE_INT64.
    expect(() => repo.updateEvent(event.id, { capShannons: MAX_SQLITE_INT64 + 1n })).toThrow(
      ValidationError,
    );

    const summary = repo.getEventSummary(event.id);
    expect(summary.reconciliationInvariantOk).toBe(true);
    expect(summary.remainingShannons).toBe(hugeCap);
  });

  // -------------------------------------------------------------------------
  // reserveClaim & one-payment enforcement
  // -------------------------------------------------------------------------

  it('enforces idempotent repeat, different-offer 409, cap 409, expiry, revocation, and offer assignment', () => {
    const { repo } = makeDb();
    const { event, photographer, apiKeyHash } = seedEventAndPhotographer(repo, {
      capShannons: 150_000_000n, // Enough for 1 claim (100M + 0.1M), NOT 2
      priceShannons: 100_000_000n,
      maxFeeShannons: 100_000n,
    });

    // Photographer timing-safe API key lookup & malformed rejection
    expect(repo.getPhotographerByApiKeyHash(apiKeyHash)?.id).toBe(photographer.id);
    expect(repo.getPhotographerByApiKeyHash('not-hex')).toBeNull();
    expect(repo.getPhotographerByApiKeyHash(sha256('wrong'))).toBeNull();

    stageSampleOffer(repo, { offerId: 'off_a', photoCode: '1001-a', bibNumber: '1001' });
    stageSampleOffer(repo, { offerId: 'off_b', photoCode: '1001-b', bibNumber: '1001' });
    stageSampleOffer(repo, { offerId: 'off_other', photoCode: '2002-a' });
    stageSampleOffer(repo, {
      offerId: 'off_exp',
      photoCode: '3003-a',
      expiresAtMs: BASE_NOW + 30_000, // below 60s min remaining
    });

    const { passes, linkedOfferCount } = repo.batchCreatePasses(
      event.id,
      [
        { id: 'pass_1', passHash: sha256('tok1'), bibNumber: '1001', expiresAtMs: BASE_NOW + 86_400_000 },
        { id: 'pass_2', passHash: sha256('tok2'), bibNumber: '2002', expiresAtMs: BASE_NOW + 86_400_000 },
        { id: 'pass_exp', passHash: sha256('tok3'), bibNumber: '3003', expiresAtMs: BASE_NOW - 1 },
        { id: 'pass_3', passHash: sha256('tok4'), bibNumber: '3003', expiresAtMs: BASE_NOW + 86_400_000 },
      ],
      { autoLinkOffers: true, nowMs: BASE_NOW },
    );
    expect(passes).toHaveLength(4);
    expect(linkedOfferCount).toBe(5); // pass_1: 2, pass_2: 1, pass_exp: 1, pass_3: 1
    expect(repo.getPassOffers('pass_1').map((o) => o.id)).toEqual(['off_a', 'off_b']);

    // Unauthorized offer (pass_1 cannot claim off_other)
    let authErr: unknown;
    try {
      repo.reserveClaim({
        eventId: event.id,
        passId: 'pass_1',
        offerId: 'off_other',
        minInvoiceRemainingSeconds: 60,
        nowMs: BASE_NOW,
      });
    } catch (err) {
      authErr = err;
    }
    expect(authErr).toBeInstanceOf(AppError);
    expect((authErr as AppError).statusCode).toBe(403);

    // Expired pass
    expect(() =>
      repo.reserveClaim({
        eventId: event.id,
        passId: 'pass_exp',
        offerId: 'off_exp',
        minInvoiceRemainingSeconds: 0,
        nowMs: BASE_NOW,
      }),
    ).toThrow(ExpiredError);

    // Expiring-too-soon invoice
    expect(() =>
      repo.reserveClaim({
        eventId: event.id,
        passId: 'pass_3',
        offerId: 'off_exp',
        minInvoiceRemainingSeconds: 60,
        nowMs: BASE_NOW,
      }),
    ).toThrow(ExpiredError);

    // Reserve first claim
    const first = repo.reserveClaim({
      eventId: event.id,
      passId: 'pass_1',
      offerId: 'off_a',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW,
    });
    expect(first.kind).toBe('reserved');
    expect(first.claim.payoutStatus).toBe('pending');
    expect(first.claim.reservedActiveShannons).toBe(100_100_000n);

    // Idempotent repeat on same offer does NOT double-reserve
    const repeat = repo.reserveClaim({
      eventId: event.id,
      passId: 'pass_1',
      offerId: 'off_a',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW + 1000,
    });
    expect(repeat.kind).toBe('existing');
    expect(repeat.claim.id).toBe(first.claim.id);
    expect(repo.getEventById(event.id)!.reservedShannons).toBe(100_100_000n);

    // Different offer on same pass -> 409 PASS_ALREADY_CLAIMED_OTHER
    expect(() =>
      repo.reserveClaim({
        eventId: event.id,
        passId: 'pass_1',
        offerId: 'off_b',
        minInvoiceRemainingSeconds: 60,
        nowMs: BASE_NOW,
      }),
    ).toThrow(ConflictError);

    // Cannot update pass offers once claimed
    expect(() => repo.setPassOffers('pass_1', ['off_b'])).toThrow(ConflictError);

    // Cannot reissue pass with active claim
    expect(() => repo.reissuePass('pass_1', sha256('tok1-new'), BASE_NOW + 86_400_000)).toThrow(
      ConflictError,
    );

    // Second pass exceeds remaining cap -> 409 CAP_REACHED
    let capErr: unknown;
    try {
      repo.reserveClaim({
        eventId: event.id,
        passId: 'pass_2',
        offerId: 'off_other',
        minInvoiceRemainingSeconds: 60,
        nowMs: BASE_NOW,
      });
    } catch (err) {
      capErr = err;
    }
    expect(capErr).toBeInstanceOf(InsufficientCapError);
    expect((capErr as InsufficientCapError).code).toBe('CAP_REACHED');

    // Cannot lower cap below reserved + spent
    expect(() => repo.updateEvent(event.id, { capShannons: 100_000_000n })).toThrow(ConflictError);

    expect(repo.getEventSummary(event.id).reconciliationInvariantOk).toBe(true);
  });

  it('survives 200-way cap race loop with zero overspend and exact ledger invariants', () => {
    const { repo } = makeDb();
    const price = 100_000_000n;
    const fee = 50_000n;
    const unit = price + fee;
    const allowedWinners = 37;
    const { event } = seedEventAndPhotographer(repo, {
      capShannons: unit * BigInt(allowedWinners) + 12_345n,
      priceShannons: price,
      maxFeeShannons: fee,
    });

    const totalRunners = 200;
    for (let i = 0; i < totalRunners; i += 1) {
      stageSampleOffer(repo, {
        offerId: `off_${i}`,
        photoCode: `R${i}-1`,
        priceShannons: price,
        paymentSeed: `race-${i}`,
      });
    }
    const items = Array.from({ length: totalRunners }, (_, i) => ({
      id: `pass_${i}`,
      passHash: sha256(`race-tok-${i}`),
      bibNumber: `R${i}`,
      expiresAtMs: BASE_NOW + 86_400_000,
    }));
    repo.batchCreatePasses(event.id, items, { autoLinkOffers: true, nowMs: BASE_NOW });

    let reserved = 0;
    let capRejected = 0;
    for (let i = 0; i < totalRunners; i += 1) {
      try {
        const res = repo.reserveClaim({
          eventId: event.id,
          passId: `pass_${i}`,
          offerId: `off_${i}`,
          minInvoiceRemainingSeconds: 60,
          nowMs: BASE_NOW + i,
        });
        if (res.kind === 'reserved') {
          reserved += 1;
        }
      } catch (err) {
        if (err instanceof InsufficientCapError) {
          capRejected += 1;
        } else {
          throw err;
        }
      }
    }

    expect(reserved).toBe(allowedWinners);
    expect(capRejected).toBe(totalRunners - allowedWinners);

    const summary = repo.getEventSummary(event.id);
    expect(summary.event.reservedShannons).toBe(unit * BigInt(allowedWinners));
    expect(summary.remainingShannons).toBe(12_345n);
    expect(summary.reconciliationInvariantOk).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Dispatch exclusivity, settlement idempotency, fee refund, failure & retry
  // -------------------------------------------------------------------------

  it('enforces claimNextForDispatch exclusivity, reconcile listing, and idempotent settlement with exact fee refund', () => {
    const { repo } = makeDb();
    const { event } = seedEventAndPhotographer(repo, {
      capShannons: 500_000_000n,
      priceShannons: 100_000_000n,
      maxFeeShannons: 100_000n,
    });

    stageSampleOffer(repo, { offerId: 'off_1', photoCode: '101-a' });
    stageSampleOffer(repo, { offerId: 'off_2', photoCode: '102-a' });
    stageSampleOffer(repo, { offerId: 'off_3', photoCode: '103-a' });

    repo.batchCreatePasses(
      event.id,
      [
        { id: 'p1', passHash: sha256('t1'), bibNumber: '101', expiresAtMs: BASE_NOW + 86_400_000 },
        { id: 'p2', passHash: sha256('t2'), bibNumber: '102', expiresAtMs: BASE_NOW + 86_400_000 },
        { id: 'p3', passHash: sha256('t3'), bibNumber: '103', expiresAtMs: BASE_NOW + 86_400_000 },
      ],
      { autoLinkOffers: true, nowMs: BASE_NOW },
    );

    const c1 = repo.reserveClaim({ eventId: event.id, passId: 'p1', offerId: 'off_1', minInvoiceRemainingSeconds: 60, nowMs: BASE_NOW + 1 }).claim;
    const c2 = repo.reserveClaim({ eventId: event.id, passId: 'p2', offerId: 'off_2', minInvoiceRemainingSeconds: 60, nowMs: BASE_NOW + 2 }).claim;
    const c3 = repo.reserveClaim({ eventId: event.id, passId: 'p3', offerId: 'off_3', minInvoiceRemainingSeconds: 60, nowMs: BASE_NOW + 3 }).claim;

    const batchA = repo.claimNextForDispatch({ workerId: 'w-a', limit: 2, leaseMs: 10_000, nowMs: BASE_NOW + 100 });
    const batchB = repo.claimNextForDispatch({ workerId: 'w-b', limit: 2, leaseMs: 10_000, nowMs: BASE_NOW + 100 });
    const batchC = repo.claimNextForDispatch({ workerId: 'w-c', limit: 2, leaseMs: 10_000, nowMs: BASE_NOW + 100 });

    expect(batchA.map((c) => c.id)).toEqual([c1.id, c2.id]);
    expect(batchB.map((c) => c.id)).toEqual([c3.id]);
    expect(batchC).toEqual([]);
    expect(batchA[0]!.dispatchAttempts).toBe(1);
    expect(batchA[0]!.dispatchLeaseOwner).toBe('w-a');

    // Transition c1 -> inflight (idempotent), c2 -> unknown_outcome (idempotent, keeps reserve!), leave c3 dispatching
    const inflight = repo.markClaimInflight(c1.id, BASE_NOW + 200);
    expect(inflight.payoutStatus).toBe('inflight');
    expect(inflight.dispatchLeaseOwner).toBeNull();
    const inflightAgain = repo.markClaimInflight(c1.id, BASE_NOW + 210);
    expect(inflightAgain.payoutStatus).toBe('inflight');
    expect(inflightAgain.updatedAtMs).toBe(BASE_NOW + 210);

    const unknown = repo.markClaimUnknownOutcome(c2.id, 'RPC timeout', BASE_NOW + 250);
    expect(unknown.payoutStatus).toBe('unknown_outcome');
    expect(unknown.reservedActiveShannons).toBe(100_100_000n);
    const unknownAgain = repo.markClaimUnknownOutcome(c2.id, 'RPC timeout #2', BASE_NOW + 260);
    expect(unknownAgain.payoutStatus).toBe('unknown_outcome');
    expect(unknownAgain.fiberFailedError).toBe('RPC timeout #2');
    expect(unknownAgain.reservedActiveShannons).toBe(100_100_000n);

    // unknown_outcome -> inflight recovery works and clears transient error, then back to unknown_outcome
    const recovered = repo.markClaimInflight(c2.id, BASE_NOW + 270);
    expect(recovered.payoutStatus).toBe('inflight');
    expect(recovered.fiberFailedError).toBeNull();
    repo.markClaimUnknownOutcome(c2.id, 'RPC timeout #3', BASE_NOW + 280);

    // Before c3 lease expires: c1 and c2 need reconcile, not c3
    expect(repo.listClaimsNeedingReconcile(BASE_NOW + 5_000, 10).map((c) => c.id)).toEqual([
      c1.id,
      c2.id,
    ]);
    // After c3 lease expires: all three listed
    expect(repo.listClaimsNeedingReconcile(BASE_NOW + 10_100, 10).map((c) => c.id).sort()).toEqual(
      [c1.id, c2.id, c3.id].sort(),
    );

    // Settle c1 with actualFee = 25_000 (refund 75_000)
    const sealedPre = sealSecret('dd'.repeat(32), TEST_SEAL_KEY, `claim:${c1.id}`);
    const s1 = repo.settleClaimSuccess({
      claimId: c1.id,
      actualFeeShannons: 25_000n,
      sealedPreimage: sealedPre,
      preimageMasked: '0xdddd...dddd',
      nowMs: BASE_NOW + 300,
    });
    expect(s1.alreadySettled).toBe(false);
    expect(s1.refundedFeeShannons).toBe(75_000n);
    expect(s1.claim.payoutStatus).toBe('succeeded');
    expect(s1.claim.deliveryStatus).toBe('unlocked');
    expect(s1.claim.reservedActiveShannons).toBe(0n);
    expect(s1.claim.feeReconciled).toBe(true);
    expect(repo.getOfferById('off_1')!.status).toBe('claimed');

    // Duplicate settle is a strict no-op
    const s1Dup = repo.settleClaimSuccess({
      claimId: c1.id,
      actualFeeShannons: 0n,
      sealedPreimage: sealedPre,
      preimageMasked: '0xdddd...dddd',
      nowMs: BASE_NOW + 301,
    });
    expect(s1Dup.alreadySettled).toBe(true);
    expect(s1Dup.refundedFeeShannons).toBe(0n);
    expect(s1Dup.claim.actualFeeShannons).toBe(25_000n);

    // Cannot fail an already-succeeded claim, nor mark inflight/unknown_outcome
    expect(() => repo.failClaimAndRelease({ claimId: c1.id, failedError: 'late error' })).toThrow(
      ConflictError,
    );
    expect(() => repo.markClaimInflight(c1.id)).toThrow(ConflictError);
    expect(() => repo.markClaimUnknownOutcome(c1.id, 'late timeout')).toThrow(ConflictError);

    // Download tracking
    const d1 = repo.recordClaimDownload(c1.id, BASE_NOW + 400);
    expect(d1.deliveryStatus).toBe('delivered');
    expect(d1.downloadCount).toBe(1);
    expect(d1.firstDeliveredAtMs).toBe(BASE_NOW + 400);
    const d2 = repo.recordClaimDownload(c1.id, BASE_NOW + 500);
    expect(d2.downloadCount).toBe(2);
    expect(d2.firstDeliveredAtMs).toBe(BASE_NOW + 400);

    // Settle c2 from unknown_outcome with 0 fee (direct 1-hop channel)
    const s2 = repo.settleClaimSuccess({
      claimId: c2.id,
      actualFeeShannons: 0n,
      sealedPreimage: sealSecret('ee'.repeat(32), TEST_SEAL_KEY, `claim:${c2.id}`),
      preimageMasked: '0xeeee...eeee',
      nowMs: BASE_NOW + 600,
    });
    expect(s2.refundedFeeShannons).toBe(100_000n);

    // Event totals: spent = 100_025_000 + 100_000_000 = 200_025_000; reserved = 100_100_000 (c3)
    const summary = repo.getEventSummary(event.id);
    expect(summary.event.spentShannons).toBe(200_025_000n);
    expect(summary.event.reservedShannons).toBe(100_100_000n);
    expect(summary.reconciliationInvariantOk).toBe(true);

    // Over-cap actualFee on c3 is rejected cleanly without corrupting balances
    repo.updateEvent(event.id, { capShannons: 300_125_000n }); // exact committed
    let feeErr: unknown;
    try {
      repo.settleClaimSuccess({
        claimId: c3.id,
        actualFeeShannons: 200_000n, // 100_000 above reserve, 0 headroom
        sealedPreimage: sealSecret('ff'.repeat(32), TEST_SEAL_KEY, `claim:${c3.id}`),
        preimageMasked: '0xffff...ffff',
      });
    } catch (err) {
      feeErr = err;
    }
    expect(feeErr).toBeInstanceOf(ConflictError);
    expect((feeErr as ConflictError).code).toBe('ACTUAL_FEE_EXCEEDS_CAP');
    expect(repo.getClaimById(c3.id)!.payoutStatus).toBe('dispatching');
    expect(repo.getEventSummary(event.id).reconciliationInvariantOk).toBe(true);

    // Raising cap allows absorbing actualFee > reservedFee while preserving exact ledger invariant
    repo.updateEvent(event.id, { capShannons: 300_225_000n });
    const s3 = repo.settleClaimSuccess({
      claimId: c3.id,
      actualFeeShannons: 200_000n,
      sealedPreimage: sealSecret('ff'.repeat(32), TEST_SEAL_KEY, `claim:${c3.id}`),
      preimageMasked: '0xffff...ffff',
      nowMs: BASE_NOW + 700,
    });
    expect(s3.refundedFeeShannons).toBe(0n);
    expect(repo.getEventSummary(event.id).reconciliationInvariantOk).toBe(true);
    expect(repo.getEventSummary(event.id).event.spentShannons).toBe(300_225_000n);
  });

  it('handles failClaimAndRelease idempotency, retry reuse on same/other offer, and reissuePass after failure', () => {
    const { repo } = makeDb();
    const { event } = seedEventAndPhotographer(repo);

    stageSampleOffer(repo, { offerId: 'off_1', photoCode: '10-a' });
    stageSampleOffer(repo, { offerId: 'off_2', photoCode: '10-b' });
    repo.batchCreatePasses(
      event.id,
      [{ id: 'p1', passHash: sha256('t1'), bibNumber: '10', expiresAtMs: BASE_NOW + 86_400_000 }],
      { autoLinkOffers: true, nowMs: BASE_NOW },
    );

    const reserved = repo.reserveClaim({
      eventId: event.id,
      passId: 'p1',
      offerId: 'off_1',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW,
    }).claim;

    const failed = repo.failClaimAndRelease({
      claimId: reserved.id,
      failedError: 'No route found',
      nowMs: BASE_NOW + 50,
    });
    expect(failed.alreadyFailed).toBe(false);
    expect(failed.releasedShannons).toBe(100_100_000n);
    expect(repo.getEventById(event.id)!.reservedShannons).toBe(0n);

    // Idempotent duplicate fail; inflight/unknown_outcome rejected from failed
    const failedDup = repo.failClaimAndRelease({
      claimId: reserved.id,
      failedError: 'No route found',
      nowMs: BASE_NOW + 51,
    });
    expect(failedDup.alreadyFailed).toBe(true);
    expect(failedDup.releasedShannons).toBe(0n);
    expect(() => repo.markClaimInflight(reserved.id)).toThrow(ConflictError);
    expect(() => repo.markClaimUnknownOutcome(reserved.id, 'late')).toThrow(ConflictError);

    // Same pass can retry with a DIFFERENT offer (reusing the claim row)
    const retried = repo.reserveClaim({
      eventId: event.id,
      passId: 'p1',
      offerId: 'off_2',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW + 100,
    });
    expect(retried.kind).toBe('reserved');
    expect(retried.claim.id).toBe(reserved.id);
    expect(retried.claim.offerId).toBe('off_2');
    expect(retried.claim.payoutStatus).toBe('pending');
    expect(retried.claim.fiberFailedError).toBeNull();

    // Fail again, then reissue pass & claim the same off_2 with the new pass (verifies partial unique payment_hash!)
    repo.failClaimAndRelease({ claimId: retried.claim.id, failedError: 'Timeout', nowMs: BASE_NOW + 150 });
    const reissued = repo.reissuePass('p1', sha256('t1-reissued'), BASE_NOW + 172_800_000, {
      newPassId: 'p1_new',
      nowMs: BASE_NOW + 200,
    });
    expect(reissued.revokedPass.revokedAtMs).toBe(BASE_NOW + 200);
    expect(reissued.copiedOfferCount).toBe(2);

    // Double reissue of revoked pass is rejected
    expect(() => repo.reissuePass('p1', sha256('t1-third'), BASE_NOW + 172_800_000)).toThrow(
      ConflictError,
    );

    // New pass can claim off_2 without SQLITE_CONSTRAINT_UNIQUE on payment_hash
    const newClaim = repo.reserveClaim({
      eventId: event.id,
      passId: 'p1_new',
      offerId: 'off_2',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW + 250,
    });
    expect(newClaim.kind).toBe('reserved');
    expect(newClaim.claim.id).not.toBe(reserved.id);
    expect(repo.getClaimByPaymentHash(newClaim.claim.paymentHash)?.id).toBe(newClaim.claim.id);
    expect(repo.getEventSummary(event.id).reconciliationInvariantOk).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Repair flow & offer replacement
  // -------------------------------------------------------------------------

  it('marks succeeded claim needs_repair without double charge and resolves via applyOfferRepair', () => {
    const { repo } = makeDb();
    const { event } = seedEventAndPhotographer(repo);

    // Stage then replace while staged (returns replacedPaths when path changes)
    const staged1 = stageSampleOffer(repo, {
      offerId: 'off_r',
      photoCode: '77-a',
      encRelPath: buildBlobRelPath({ eventId: event.id, kind: 'enc', offerId: 'off_r', ext: 'enc' }),
      paymentSeed: 'first-hash',
    });
    expect(staged1.created).toBe(true);

    const staged2 = stageSampleOffer(repo, {
      offerId: 'off_r',
      photoCode: '77-a',
      encRelPath: buildBlobRelPath({ eventId: event.id, kind: 'enc', offerId: 'off_r', ext: 'bin' }),
      paymentSeed: 'second-hash',
    });
    expect(staged2.created).toBe(false);
    expect(staged2.replacedPaths).toEqual(['events/evt_1/enc/of/off_r.enc']);

    repo.batchCreatePasses(
      event.id,
      [{ id: 'p77', passHash: sha256('t77'), bibNumber: '77', expiresAtMs: BASE_NOW + 86_400_000 }],
      { autoLinkOffers: true, nowMs: BASE_NOW },
    );

    const claim = repo.reserveClaim({
      eventId: event.id,
      passId: 'p77',
      offerId: 'off_r',
      minInvoiceRemainingSeconds: 60,
      nowMs: BASE_NOW,
    }).claim;

    // Cannot replace offer while claim is active
    expect(() =>
      stageSampleOffer(repo, { offerId: 'off_r', photoCode: '77-a', paymentSeed: 'third-hash' }),
    ).toThrow(ConflictError);

    repo.claimNextForDispatch({ workerId: 'w1', limit: 1, leaseMs: 10_000, nowMs: BASE_NOW + 1 });
    repo.settleClaimSuccess({
      claimId: claim.id,
      actualFeeShannons: 1_000n,
      sealedPreimage: sealSecret('12'.repeat(32), TEST_SEAL_KEY, `claim:${claim.id}`),
      preimageMasked: '0x1212...1212',
      nowMs: BASE_NOW + 2,
    });

    const spentBefore = repo.getEventById(event.id)!.spentShannons;
    const flagged = repo.markClaimNeedsRepair({
      claimId: claim.id,
      reason: 'GCM auth tag mismatch on stored ciphertext',
      nowMs: BASE_NOW + 10,
    });
    expect(flagged.alreadyNeedsRepair).toBe(false);
    expect(flagged.claim.payoutStatus).toBe('succeeded');
    expect(flagged.claim.deliveryStatus).toBe('needs_repair');
    expect(repo.getOfferById('off_r')!.status).toBe('repair_pending');
    expect(repo.getEventById(event.id)!.spentShannons).toBe(spentBefore);

    // Idempotent duplicate flag
    expect(
      repo.markClaimNeedsRepair({ claimId: claim.id, reason: 'again', nowMs: BASE_NOW + 11 })
        .alreadyNeedsRepair,
    ).toBe(true);

    // Download blocked while needs_repair
    expect(() => repo.recordClaimDownload(claim.id)).toThrow(ConflictError);

    // Repair with wrong paymentHash rejected
    expect(() =>
      repo.applyOfferRepair('off_r', {
        photographerId: 'ph_1',
        paymentHash: hash256('wrong-hash'),
        mimeType: 'image/jpeg',
        width: 1200,
        height: 800,
        plaintextBytes: 1000,
        ciphertextBytes: 1016,
        ciphertextSha256: sha256('repaired-ct'),
        ivHex: '11'.repeat(12),
        authTagHex: '22'.repeat(16),
        sealedDerivationSecret: sealSecret('33'.repeat(32), TEST_SEAL_KEY, 'offer:off_r'),
        encryptedRelPath: buildBlobRelPath({ eventId: event.id, kind: 'enc', offerId: 'off_r', ext: 'v2' }),
        previewRelPath: staged2.offer.previewRelPath,
        previewMimeType: 'image/webp',
      }),
    ).toThrow(ConflictError);

    // Repair with matching paymentHash succeeds without changing spent/reserved
    const repaired = repo.applyOfferRepair('off_r', {
      photographerId: 'ph_1',
      paymentHash: staged2.offer.paymentHash,
      mimeType: 'image/jpeg',
      width: 1200,
      height: 800,
      plaintextBytes: 1000,
      ciphertextBytes: 1016,
      ciphertextSha256: sha256('repaired-ct'),
      ivHex: '11'.repeat(12),
      authTagHex: '22'.repeat(16),
      sealedDerivationSecret: sealSecret('33'.repeat(32), TEST_SEAL_KEY, 'offer:off_r'),
      encryptedRelPath: buildBlobRelPath({ eventId: event.id, kind: 'enc', offerId: 'off_r', ext: 'v2' }),
      previewRelPath: staged2.offer.previewRelPath,
      previewMimeType: 'image/webp',
      nowMs: BASE_NOW + 20,
    });
    expect(repaired.offer.status).toBe('claimed');
    expect(repaired.claim.deliveryStatus).toBe('unlocked');
    expect(repaired.claim.repairReason).toBeNull();
    expect(repaired.replacedPaths).toEqual(['events/evt_1/enc/of/off_r.bin']);
    expect(repo.getEventById(event.id)!.spentShannons).toBe(spentBefore);
    expect(repo.getEventSummary(event.id).reconciliationInvariantOk).toBe(true);

    // Download now works
    expect(repo.recordClaimDownload(claim.id, BASE_NOW + 30).deliveryStatus).toBe('delivered');

    // CSV ledger iterator streams chronologically across all entries
    const entries = [...repo.iterateLedgerForCsv(event.id, { chunkSize: 2 })];
    expect(entries.map((e) => e.entryType)).toEqual([
      'cap_set',
      'reserve',
      'settle',
      'fee_refund',
      'repair_flagged',
      'repair_resolved',
    ]);
  });

  // -------------------------------------------------------------------------
  // 2,000-pass batch insert & pagination performance + sessions
  // -------------------------------------------------------------------------

  it('batch-creates 2,000 passes cleanly in one transaction and preserves reconciliation invariants', () => {
    const { repo } = makeDb('scale-2000.db');
    const { event } = seedEventAndPhotographer(repo, {
      capShannons: 200_200_000_000n,
    });

    // Stage 20 offers for bibs 1000..1009 (2 each)
    for (let b = 1000; b < 1010; b += 1) {
      stageSampleOffer(repo, { offerId: `off_${b}_a`, photoCode: `${b}-a`, paymentSeed: `s-${b}-a` });
      stageSampleOffer(repo, { offerId: `off_${b}_b`, photoCode: `${b}-b`, paymentSeed: `s-${b}-b` });
    }

    const items = Array.from({ length: 2000 }, (_, i) => ({
      passHash: sha256(`batch-pass-${i}`),
      bibNumber: String(1000 + i),
      runnerLabel: `Runner ${1000 + i}`,
      expiresAtMs: BASE_NOW + 7 * 86_400_000,
    }));

    const start = performance.now();
    const result = repo.batchCreatePasses(event.id, items, { autoLinkOffers: true, nowMs: BASE_NOW });
    const elapsedMs = performance.now() - start;

    expect(result.passes).toHaveLength(2000);
    expect(result.linkedOfferCount).toBe(20);
    expect(elapsedMs).toBeLessThan(5000);
    console.info(`[perf] batchCreatePasses(2000) completed in ${elapsedMs.toFixed(1)}ms`);

    const page = repo.listPasses(event.id, { page: 2, limit: 25, status: 'active', nowMs: BASE_NOW });
    expect(page.total).toBe(2000);
    expect(page.items).toHaveLength(25);
    expect(page.totalPages).toBe(80);

    const search = repo.listPasses(event.id, { search: 'Runner 1999', nowMs: BASE_NOW });
    expect(search.total).toBe(1);
    expect(search.items[0]!.bibNumber).toBe('1999');

    const bibSearch = repo.listPasses(event.id, { search: '1999', nowMs: BASE_NOW });
    expect(bibSearch.items.some((p) => p.bibNumber === '1999')).toBe(true);

    // Stage a new offer with bibNumber -> auto-links to existing active unclaimed pass 1999
    const late = stageSampleOffer(repo, {
      offerId: 'off_1999_finish',
      photoCode: '1999-finish',
      bibNumber: '1999',
      paymentSeed: 'late-1999',
    });
    expect(late.autoLinkedPassCount).toBe(1);

    // Rejects > 2000 or 0 items
    expect(() => repo.batchCreatePasses(event.id, [])).toThrow(ValidationError);

    // Pass session lifecycle (revoking pass invalidates session)
    const targetPass = search.items[0]!;
    const sessHash = sha256('sess-tok');
    repo.createPassSession({
      passId: targetPass.id,
      eventId: event.id,
      sessionHash: sessHash,
      expiresAtMs: BASE_NOW + 86_400_000,
      nowMs: BASE_NOW,
    });
    expect(repo.getValidPassSessionByHash(sessHash, BASE_NOW + 1000)?.passId).toBe(targetPass.id);
    repo.revokePass(targetPass.id, BASE_NOW + 2000);
    expect(repo.getValidPassSessionByHash(sessHash, BASE_NOW + 2000)).toBeNull();

    // Admin session expiry cleanup
    const adminHash = sha256('admin-sess');
    repo.createAdminSession({
      sessionHash: adminHash,
      expiresAtMs: BASE_NOW + 10_000,
      nowMs: BASE_NOW,
    });
    expect(repo.getValidAdminSessionByHash(adminHash, BASE_NOW + 5_000)?.label).toBe('sponsor-admin');
    expect(repo.deleteExpiredSessions(BASE_NOW + 10_001).adminSessionsDeleted).toBe(1);
    expect(repo.getValidAdminSessionByHash(adminHash, BASE_NOW + 10_001)).toBeNull();

    const summary = repo.getEventSummary(event.id);
    expect(summary.passes.total).toBe(2000);
    expect(summary.passes.revoked).toBe(1);
    expect(summary.reconciliationInvariantOk).toBe(true);
  });

  // -------------------------------------------------------------------------
  // BlobStore, Config, Security (cookies, rate limit, origin, CSV)
  // -------------------------------------------------------------------------

  it('writes blobs atomically with SHA-256 and rejects path traversal', async () => {
    const store = new BlobStore(makeTempDir('bibdrop-blob-'));
    const rel = store.buildRelPath({ eventId: 'evt_1', kind: 'enc', offerId: 'a-1', ext: 'bin' });
    expect(rel).toBe('events/evt_1/enc/a-/a-1.bin');

    const payload = randomBytes(4096);
    const written = await store.writeAtomic(rel, payload);
    expect(written.bytes).toBe(4096);

    const read = await store.readBufferWithSha256(rel);
    expect(read.buffer.equals(payload)).toBe(true);
    expect(read.sha256Hex).toBe(written.sha256Hex);

    const info = await store.stat(rel);
    expect(info?.bytes).toBe(4096);

    // Overwrite atomically
    const nextPayload = Buffer.from('updated-ciphertext');
    await store.writeAtomic(rel, nextPayload);
    expect((await store.readBufferWithSha256(rel)).buffer.toString('utf8')).toBe('updated-ciphertext');

    expect(await store.removeIfExists(rel)).toBe(true);
    expect(await store.removeIfExists(rel)).toBe(false);
    expect(await store.stat(rel)).toBeNull();

    // Unique revision paths protect live blobs on failed re-stage/repair (including 128-char offerIds)
    const longId = `o${'x'.repeat(127)}`;
    const liveRel = buildUniqueBlobRelPath({ eventId: 'evt_1', kind: 'enc', offerId: longId, ext: 'bin' });
    const nextRel = store.buildUniqueRelPath({ eventId: 'evt_1', kind: 'enc', offerId: longId, ext: 'bin' });
    expect(liveRel).not.toBe(nextRel);
    expect(liveRel).toMatch(/^events\/evt_1\/enc\/ox\/o[x]{127}\.[a-f0-9]{24}\.bin$/);
    await store.writeAtomic(liveRel, Buffer.from('live-bytes'));
    await store.writeAtomic(nextRel, Buffer.from('candidate-bytes'));
    // Simulate failed DB tx cleanup: removing candidate leaves live untouched
    await store.removeIfExists(nextRel);
    expect((await store.readBufferWithSha256(liveRel)).buffer.toString('utf8')).toBe('live-bytes');

    // Explicit revision validation & traversal rejection
    expect(() =>
      store.buildRelPath({ eventId: 'evt_1', kind: 'enc', offerId: 'ab', ext: 'bin', revision: 'BAD' }),
    ).toThrow(ValidationError);
    expect(() => store.resolveSafe('events/evt_1/enc/ab/ab.rev1.rev2.bin')).toThrow(ValidationError);
    expect(() => store.resolveSafe('events/evt_1/enc/ab/ab..bin')).toThrow(ValidationError);

    // Traversal & malformed inputs rejected
    expect(() => store.buildRelPath({ eventId: '../evil', kind: 'enc', offerId: 'x', ext: 'bin' })).toThrow(ValidationError);
    expect(() => store.buildRelPath({ eventId: 'evt_1', kind: 'enc', offerId: 'CON', ext: 'bin' })).toThrow(ValidationError);
    expect(() => store.buildRelPath({ eventId: 'evt_1', kind: 'enc', offerId: 'a:b', ext: 'bin' })).toThrow(ValidationError);
    expect(() => store.resolveSafe('events/evt_1/enc/../../secret.txt')).toThrow(ValidationError);
    expect(() => store.resolveSafe('events\\evt_1\\enc\\ab\\ab.bin')).toThrow(ValidationError);
    expect(() => store.resolveSafe('events/evt_1/enc/ab/ab.bin\0.jpg')).toThrow(ValidationError);
    expect(() => store.resolveSafe('C:/Windows/win.ini')).toThrow(ValidationError);
    expect(() => store.resolveSafe('events/evt_1/enc/zz/ab.bin')).toThrow(ValidationError);
  });

  it('validates config, strips UTF-8 BOM from .env, supports aliases, and rejects CHANGE_ME secrets', () => {
    const dir = makeTempDir('bibdrop-env-');
    const envPath = path.join(dir, '.env');
    writeFileSync(
      envPath,
      `\uFEFF# comment\r\nSPONSOR_API_PORT=4111\r\nSPONSOR_DB_PATH=./data/sponsor.db\r\nSPONSOR_ADMIN_PASSWORD_HASH="${hashPassword('from-file')}"\r\nSPONSOR_SESSION_SECRET=${'b'.repeat(64)}\r\nSPONSOR_SEAL_KEY=${TEST_SEAL_KEY}\r\n`,
      'utf8',
    );

    const parsedDotEnv = parseDotEnvContent(`\uFEFFFOO="bar" # trailing\nexport BAZ='qux' # inline\nNUM=42 # comment\n`);
    expect(parsedDotEnv['FOO']).toBe('bar');
    expect(parsedDotEnv['BAZ']).toBe('qux');
    expect(parsedDotEnv['NUM']).toBe('42');

    const cfg = loadConfig({ env: { PORT: '4222' }, loadEnv: true, envPath, cwd: dir });
    expect(cfg.port).toBe(4222); // explicit env overrides .env
    expect(cfg.databasePath).toBe(path.resolve(dir, './data/sponsor.db')); // resolved against cwd when provided
    expect(cfg.storageDir).toBe(path.resolve(dir, 'data/storage'));

    // Without cwd, relative paths resolve against repo root (not process.cwd()), while :memory: and absolute stay unchanged
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const cfgRepo = loadConfig({ env: makeBaseEnv({ SPONSOR_DB_PATH: './data/sponsor.db' }) });
    expect(cfgRepo.databasePath).toBe(path.resolve(repoRoot, 'data/sponsor.db'));
    expect(cfgRepo.storageDir).toBe(path.resolve(repoRoot, 'data/storage'));
    expect(loadConfig({ env: makeBaseEnv({ DATABASE_PATH: ':memory:' }) }).databasePath).toBe(':memory:');
    const absDb = path.resolve(dir, 'abs.db');
    expect(loadConfig({ env: makeBaseEnv({ DATABASE_PATH: absDb }) }).databasePath).toBe(absDb);
    expect(cfg.fiberMaxFeeShannons).toBe(100_000n);
    expect(cfg.maxConcurrentPayments).toBe(6);
    expect(cfg.trustProxy).toBe(false);
    expect(cfg.corsOrigins).toContain('http://127.0.0.1:5173');
    expect(cfg.corsOrigins).toContain('http://localhost:5173');
    expect(cfg.corsOrigins).toContain('http://127.0.0.1:4020');

    expect(() => loadConfig({ env: makeBaseEnv({ SPONSOR_SEAL_KEY: 'CHANGE_ME_64_HEX' }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ SPONSOR_SEAL_KEY: 'AA'.repeat(32) }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ SPONSOR_SESSION_SECRET: 'short' }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ SPONSOR_ADMIN_PASSWORD: 'CHANGE_ME_PW' }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ MAX_CONCURRENT_PAYMENTS: '125' }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ CORS_ORIGINS: '*' }) })).toThrow(ValidationError);
    expect(() => loadConfig({ env: makeBaseEnv({ FIBER_NETWORK: 'mainnet', FIBER_CURRENCY: 'Fibt' }) })).toThrow(ValidationError);
    expect(loadConfig({ env: makeBaseEnv({ TRUST_PROXY: 'false' }) }).trustProxy).toBe(false);
    expect(loadConfig({ env: makeBaseEnv({ TRUST_PROXY: 'true' }) }).trustProxy).toBe(true);
  });

  it('enforces cookie flags, CSRF origin checks, bounded rate limiting, and CSV formula-injection neutralization', () => {
    expect(PASS_SESSION_COOKIE).toBe('bibdrop_pass_session');
    expect(ADMIN_SESSION_COOKIE).toBe('bibdrop_admin_session');
    expect(buildCookieOptions({ publicAppUrl: 'http://127.0.0.1:5173' }, 60_000)).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: false,
      maxAge: 60,
    });
    expect(buildCookieOptions({ publicAppUrl: 'https://bibdrop.example' }, 60_000).secure).toBe(true);

    const allowed = ['http://127.0.0.1:5173', 'https://bibdrop.example'];
    expect(assertSameOriginOrAllowed({ headers: { origin: 'http://127.0.0.1:5173' } }, allowed)).toBe(
      'http://127.0.0.1:5173',
    );
    expect(
      assertSameOriginOrAllowed({ headers: { referer: 'https://bibdrop.example/admin/events' } }, allowed),
    ).toBe('https://bibdrop.example');
    expect(() => assertSameOriginOrAllowed({ headers: {} }, allowed)).toThrow(AppError);
    expect(() => assertSameOriginOrAllowed({ headers: { origin: 'null' } }, allowed)).toThrow(AppError);
    expect(() => assertSameOriginOrAllowed({ headers: { origin: 'https://evil.example' } }, allowed)).toThrow(AppError);
    expect(() =>
      assertSameOriginOrAllowed({ headers: { origin: ['http://127.0.0.1:5173'] } }, allowed),
    ).toThrow(AppError);

    let clock = 1000;
    const limiter = new MemoryRateLimiter({ windowMs: 1000, maxRequests: 2, maxKeys: 3, now: () => clock });
    expect(limiter.consume('ip1').allowed).toBe(true);
    expect(limiter.consume('ip1').allowed).toBe(true);
    const blocked = limiter.consume('ip1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(1);
    limiter.consume('ip2');
    limiter.consume('ip3');
    limiter.consume('ip4'); // evicts oldest
    expect(limiter.size).toBe(3);
    clock += 1001;
    expect(limiter.consume('ip1').allowed).toBe(true);

    // CSV formula injection & RFC-4180 escaping
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell('+2+3')).toBe("'+2+3");
    expect(escapeCsvCell('-1+1')).toBe("'-1+1");
    expect(escapeCsvCell('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(escapeCsvCell('\tcmd')).toBe("'\tcmd");
    expect(escapeCsvCell('\rcmd')).toBe('"\'\rcmd"');
    expect(escapeCsvCell(' =1+1')).toBe("' =1+1");
    expect(escapeCsvCell('hello, "world"')).toBe('"hello, ""world"""');
    expect(escapeCsvCell(-100n, { allowSignedIntegers: true })).toBe('-100');
    expect(escapeCsvCell('-100')).toBe("'-100");
    expect(formatCsvDocument(['a', 'b'], [['=1', 'ok']])).toBe("a,b\r\n'=1,ok\r\n");
  });
});
