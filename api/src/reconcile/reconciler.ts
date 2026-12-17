import {
  type Logger,
  MAX_U128_SHANNONS,
  isAppError,
  maskHex,
  sealSecret,
  verifyPreimageMatchesHash,
} from '@bibdrop/shared';
import { type ApiConfig, MAX_SQLITE_INT64 } from '../config.js';
import type { BibDropRepository, ClaimRecord } from '../db/index.js';
import {
  type FiberRpcClient,
  type GetPaymentResult,
  isFiberRpcError,
  isFiberTransportError,
  normalizeHash256,
  parseStrictHexQuantity,
} from '../fiber/index.js';
import type { BlobStore } from '../storage/blob-store.js';
import { verifySettledClaimBlob } from '../claims/decrypt.js';
import type { ClaimEventBus } from '../claims/events.js';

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

export interface ReconcileClaimResult {
  claim: ClaimRecord;
  outcome: 'settled' | 'failed' | 'inflight' | 'unknown' | 'unchanged';
}

export interface ClaimReconcilerOptions {
  config: Pick<
    ApiConfig,
    'sponsorSealKey' | 'reconcileIntervalMs' | 'maxConcurrentPayments'
  >;
  repo: BibDropRepository;
  blobStore: BlobStore;
  fiberClient: FiberRpcClient;
  eventBus: ClaimEventBus;
  logger: Logger;
  clock?: () => number;
  onWakeDispatcher?: () => void;
}

const RECONCILE_BATCH_SIZE = 100;
const SESSION_PRUNE_INTERVAL_MS = 60_000;

/**
 * Fiber v0.10.1 returns JSON-RPC code `-32000` with `"Payment session not found: <hash>"`
 * when `get_payment` has no persisted or in-flight session for `payment_hash`.
 */
export function isPaymentNotFoundError(err: unknown): boolean {
  if (!isFiberRpcError(err) || err.code !== -32000) {
    return false;
  }
  const msg = err.message.toLowerCase();
  return msg.includes('not found') || msg.includes('not exist') || msg.includes('does not exist');
}

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim().slice(0, 1000);
  }
  return fallback;
}

/**
 * Shared settlement and crash-recovery engine used by both the claim dispatcher
 * and the periodic reconciliation timer.
 */
export class ClaimReconciler {
  private readonly config: ClaimReconcilerOptions['config'];
  private readonly repo: BibDropRepository;
  private readonly blobStore: BlobStore;
  private readonly fiberClient: FiberRpcClient;
  private readonly eventBus: ClaimEventBus;
  private readonly logger: Logger;
  private readonly clock: () => number;
  private readonly onWakeDispatcher?: () => void;

  private readonly inFlightByClaim = new Map<string, Promise<ReconcileClaimResult>>();
  private activeRun: Promise<ReconcilerStats> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private lastSessionPruneAtMs = 0;

  private running = false;
  private lastRunAtMs: number | null = null;
  private lastError: string | null = null;
  private totalRuns = 0;
  private totalRecovered = 0;
  private totalSettled = 0;
  private totalFailed = 0;
  private totalUnknown = 0;

  constructor(options: ClaimReconcilerOptions) {
    this.config = options.config;
    this.repo = options.repo;
    this.blobStore = options.blobStore;
    this.fiberClient = options.fiberClient;
    this.eventBus = options.eventBus;
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    this.onWakeDispatcher = options.onWakeDispatcher;
  }

  getStats(): ReconcilerStats {
    return {
      running: this.running,
      lastRunAtMs: this.lastRunAtMs,
      lastError: this.lastError,
      totalRuns: this.totalRuns,
      totalRecovered: this.totalRecovered,
      totalSettled: this.totalSettled,
      totalFailed: this.totalFailed,
      totalUnknown: this.totalUnknown,
    };
  }

  start(): void {
    this.stopped = false;
    if (this.timer !== null) {
      return;
    }

    // Resume any persisted pending claims on boot and run an immediate recovery pass.
    this.onWakeDispatcher?.();
    void this.runOnce().catch((err) => {
      this.logger.warn('Initial reconcile run failed', { err });
    });

    this.timer = setInterval(() => {
      if (this.stopped) {
        return;
      }
      this.onWakeDispatcher?.();
      void this.runOnce().catch((err) => {
        this.logger.warn('Periodic reconcile run failed', { err });
      });
    }, this.config.reconcileIntervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeRun !== null) {
      await this.activeRun.catch(() => undefined);
    }
    if (this.inFlightByClaim.size > 0) {
      await Promise.allSettled([...this.inFlightByClaim.values()]);
    }
  }

  /**
   * Transitions a claim (`dispatching` | `inflight` | `unknown_outcome`) to `unknown_outcome`
   * while preserving its active reservation and refreshing `fiber_failed_error`.
   * No-ops if already terminal or `pending`.
   */
  safeMarkUnknownOutcome(claimId: string, reason: string): ClaimRecord | null {
    const cleanReason = reason.trim().length > 0 ? reason.trim().slice(0, 1500) : 'Unknown Fiber payment outcome';
    const existing = this.repo.getClaimById(claimId);
    if (existing === null) {
      return null;
    }
    if (
      existing.payoutStatus === 'pending' ||
      existing.payoutStatus === 'succeeded' ||
      existing.payoutStatus === 'failed'
    ) {
      return existing;
    }
    const wasAlreadyUnknown = existing.payoutStatus === 'unknown_outcome';
    try {
      const updated = this.repo.markClaimUnknownOutcome(claimId, cleanReason, this.clock());
      if (!wasAlreadyUnknown) {
        this.totalUnknown += 1;
        this.eventBus.publish(updated);
      }
      return updated;
    } catch (err) {
      if (isAppError(err) && err.code === 'INVALID_CLAIM_TRANSITION') {
        return this.repo.getClaimById(claimId);
      }
      throw err;
    }
  }

  /**
   * Transitions a `dispatching` or `unknown_outcome` claim to `inflight` (idempotent on `inflight`).
   * No-ops if `pending` or terminal.
   */
  safeMarkInflight(claimId: string): ClaimRecord | null {
    const existing = this.repo.getClaimById(claimId);
    if (existing === null) {
      return null;
    }
    if (
      existing.payoutStatus === 'pending' ||
      existing.payoutStatus === 'succeeded' ||
      existing.payoutStatus === 'failed'
    ) {
      return existing;
    }
    const wasAlreadyInflight = existing.payoutStatus === 'inflight';
    try {
      const updated = this.repo.markClaimInflight(claimId, this.clock());
      if (!wasAlreadyInflight) {
        this.eventBus.publish(updated);
      }
      return updated;
    } catch (err) {
      if (isAppError(err) && err.code === 'INVALID_CLAIM_TRANSITION') {
        return this.repo.getClaimById(claimId);
      }
      throw err;
    }
  }

  /**
   * Single-shot idempotent transition to `failed` releasing the active reservation.
   */
  safeFailAndRelease(claimId: string, failedError: string): { claim: ClaimRecord | null; transitioned: boolean } {
    const cleanError = failedError.trim().length > 0 ? failedError.trim().slice(0, 2000) : 'Fiber payment failed';
    try {
      const res = this.repo.failClaimAndRelease({
        claimId,
        failedError: cleanError,
        nowMs: this.clock(),
      });
      if (!res.alreadyFailed) {
        this.totalFailed += 1;
        this.eventBus.publish(res.claim);
      }
      return { claim: res.claim, transitioned: !res.alreadyFailed };
    } catch (err) {
      if (isAppError(err) && (err.code === 'CLAIM_ALREADY_SUCCEEDED' || err.code === 'CLAIM_ALREADY_RECONCILED')) {
        return { claim: this.repo.getClaimById(claimId), transitioned: false };
      }
      throw err;
    }
  }

  /**
   * Queries `fiberClient.getPayment(claim.paymentHash)` and reconciles the claim state.
   * Concurrent calls for the same `claim.id` are coalesced to avoid duplicate RPCs.
   */
  reconcileClaim(claim: ClaimRecord): Promise<ReconcileClaimResult> {
    const existing = this.inFlightByClaim.get(claim.id);
    if (existing !== undefined) {
      return existing;
    }
    const promise = this.reconcileClaimInternal(claim).finally(() => {
      if (this.inFlightByClaim.get(claim.id) === promise) {
        this.inFlightByClaim.delete(claim.id);
      }
    });
    this.inFlightByClaim.set(claim.id, promise);
    return promise;
  }

  private async reconcileClaimInternal(initialClaim: ClaimRecord): Promise<ReconcileClaimResult> {
    const claim = this.repo.getClaimById(initialClaim.id) ?? initialClaim;
    if (claim.payoutStatus === 'succeeded' || claim.payoutStatus === 'failed' || claim.payoutStatus === 'pending') {
      return { claim, outcome: 'unchanged' };
    }

    const nowMs = this.clock();
    const isExpiredDispatching =
      claim.payoutStatus === 'dispatching' &&
      claim.dispatchLeaseExpiresAtMs !== null &&
      claim.dispatchLeaseExpiresAtMs <= nowMs;
    const wasRecoveryState = claim.payoutStatus === 'unknown_outcome' || isExpiredDispatching;

    let payment: GetPaymentResult;
    try {
      payment = await this.fiberClient.getPayment(claim.paymentHash);
    } catch (err) {
      if (isFiberTransportError(err)) {
        const reason = `get_payment transport error (${err.kind}): ${sanitizeErrorMessage(err, 'unreachable')}`;
        this.logger.warn('Reconcile get_payment transport failure; holding reservation', {
          claimId: claim.id,
          paymentHash: claim.paymentHash,
          kind: err.kind,
        });
        const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
        return { claim: updated, outcome: 'unknown' };
      }

      if (isPaymentNotFoundError(err)) {
        if (claim.payoutStatus === 'dispatching' && !isExpiredDispatching) {
          // Active lease held by a live worker; do not disturb it.
          return { claim, outcome: 'unchanged' };
        }

        // Lease expiry is an application timer, not proof that an already-dispatched payment
        // will never settle on Fiber. Hold the reservation in `unknown_outcome` for operator
        // review and keep reconciling strictly by the original payment hash (never resend).
        const reason = isExpiredDispatching
          ? 'Dispatch lease expired and payment session was not found on Fiber node; holding reservation for operator review (reconciling by original payment hash only)'
          : 'Payment session not found on Fiber node during reconciliation; holding reservation for operator review';
        this.logger.warn(reason, {
          claimId: claim.id,
          paymentHash: claim.paymentHash,
          payoutStatus: claim.payoutStatus,
          expiredDispatchLease: isExpiredDispatching,
        });
        const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
        return { claim: updated, outcome: 'unknown' };
      }

      const reason = `get_payment RPC error: ${sanitizeErrorMessage(err, 'unknown RPC error')}`;
      this.logger.warn('Unexpected get_payment error during reconcile; holding reservation', {
        claimId: claim.id,
        paymentHash: claim.paymentHash,
        err,
      });
      const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
      return { claim: updated, outcome: 'unknown' };
    }

    return this.applyPaymentResult(claim, payment, wasRecoveryState);
  }

  /**
   * Applies an authoritative `GetPaymentResult` (from `send_payment` or `get_payment`)
   * to a claim, verifying preimage/hash on `Success`, settling fees idempotently,
   * test-decrypting the encrypted blob on disk, and emitting SSE notifications.
   */
  async applyPaymentResult(
    initialClaim: ClaimRecord,
    payment: GetPaymentResult,
    isRecovery = false,
  ): Promise<ReconcileClaimResult> {
    const claim = this.repo.getClaimById(initialClaim.id) ?? initialClaim;
    if (claim.payoutStatus === 'succeeded' || claim.payoutStatus === 'failed') {
      return { claim, outcome: 'unchanged' };
    }

    let returnedHash: string;
    try {
      returnedHash = normalizeHash256(payment.payment_hash, 'payment.payment_hash');
    } catch {
      const reason = 'Fiber returned malformed payment_hash; holding reservation';
      this.logger.error(reason, { claimId: claim.id, expectedHash: claim.paymentHash });
      const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
      return { claim: updated, outcome: 'unknown' };
    }

    if (returnedHash !== claim.paymentHash.toLowerCase()) {
      const reason = 'Fiber returned payment_hash mismatch; holding reservation';
      this.logger.error(reason, {
        claimId: claim.id,
        expectedHash: claim.paymentHash,
        actualHash: returnedHash,
      });
      const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
      return { claim: updated, outcome: 'unknown' };
    }

    if (payment.status === 'Success') {
      if (
        typeof payment.payment_preimage !== 'string' ||
        !verifyPreimageMatchesHash(payment.payment_preimage, claim.paymentHash)
      ) {
        const reason =
          payment.payment_preimage === null || payment.payment_preimage === undefined
            ? 'CRITICAL: Fiber reported Success without payment_preimage; holding reservation'
            : 'CRITICAL: Fiber payment_preimage does not match payment_hash; holding reservation';
        this.logger.error(reason, {
          claimId: claim.id,
          paymentHash: claim.paymentHash,
          hasPreimage: payment.payment_preimage !== null && payment.payment_preimage !== undefined,
        });
        this.lastError = reason;
        const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
        return { claim: updated, outcome: 'unknown' };
      }

      let actualFeeShannons: bigint;
      try {
        actualFeeShannons = parseStrictHexQuantity(
          payment.fee,
          MAX_U128_SHANNONS,
          'payment.fee',
        ).value;
        if (actualFeeShannons > MAX_SQLITE_INT64) {
          throw new Error('payment.fee exceeds SQLite 64-bit integer range');
        }
      } catch (err) {
        const reason = `Invalid Fiber payment fee quantity: ${sanitizeErrorMessage(err, 'parse error')}`;
        this.logger.error(reason, { claimId: claim.id, paymentHash: claim.paymentHash });
        const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
        return { claim: updated, outcome: 'unknown' };
      }

      const preimageHex = normalizeHash256(payment.payment_preimage, 'payment.payment_preimage');
      const sealedPreimage = sealSecret(
        preimageHex,
        this.config.sponsorSealKey,
        `claim:${claim.id}`,
      );
      const preimageMasked = maskHex(preimageHex);

      let settleRes;
      try {
        settleRes = this.repo.settleClaimSuccess({
          claimId: claim.id,
          actualFeeShannons,
          sealedPreimage,
          preimageMasked,
          nowMs: this.clock(),
        });
      } catch (err) {
        if (isAppError(err) && err.code === 'ACTUAL_FEE_EXCEEDS_CAP') {
          const reason = `ACTUAL_FEE_EXCEEDS_CAP: ${err.message}`;
          this.logger.error('CRITICAL: Actual Fiber fee exceeds remaining event cap', {
            claimId: claim.id,
            paymentHash: claim.paymentHash,
            details: err.details,
          });
          this.lastError = reason;
          const updated = this.safeMarkUnknownOutcome(claim.id, reason) ?? claim;
          return { claim: updated, outcome: 'unknown' };
        }
        throw err;
      }

      if (settleRes.alreadySettled) {
        return { claim: settleRes.claim, outcome: 'unchanged' };
      }

      this.totalSettled += 1;
      if (isRecovery) {
        this.totalRecovered += 1;
      }

      this.logger.info('Claim payment settled', {
        claimId: claim.id,
        eventId: claim.eventId,
        offerId: claim.offerId,
        paymentHash: claim.paymentHash,
        maskedPreimage: preimageMasked,
        actualFeeShannons: actualFeeShannons.toString(10),
        refundedFeeShannons: settleRes.refundedFeeShannons.toString(10),
        recovered: isRecovery,
      });

      // Immediately verify & test-decrypt the stored encrypted blob (discarding plaintext).
      const verifiedClaim = await verifySettledClaimBlob(settleRes.claim, preimageHex, {
        config: this.config,
        repo: this.repo,
        blobStore: this.blobStore,
        logger: this.logger,
        clock: this.clock,
      });

      this.eventBus.publish(verifiedClaim);
      return { claim: verifiedClaim, outcome: 'settled' };
    }

    if (payment.status === 'Failed') {
      const reason =
        typeof payment.failed_error === 'string' && payment.failed_error.trim().length > 0
          ? payment.failed_error.trim().slice(0, 2000)
          : 'Fiber payment failed';
      const res = this.safeFailAndRelease(claim.id, reason);
      if (res.transitioned && isRecovery) {
        this.totalRecovered += 1;
      }
      this.logger.info('Claim payment failed and reservation released', {
        claimId: claim.id,
        eventId: claim.eventId,
        paymentHash: claim.paymentHash,
        recovered: isRecovery,
      });
      return { claim: res.claim ?? claim, outcome: 'failed' };
    }

    // Created or Inflight: transition dispatching/unknown_outcome -> inflight, keeping reservation intact.
    const updated = this.safeMarkInflight(claim.id) ?? claim;
    return { claim: updated, outcome: 'inflight' };
  }

  /**
   * Scans all claims needing reconciliation (`inflight`, `unknown_outcome`, or
   * expired-lease `dispatching`) and reconciles them with bounded concurrency.
   * Also periodically prunes expired pass and admin sessions.
   */
  runOnce(): Promise<ReconcilerStats> {
    if (this.activeRun !== null) {
      return this.activeRun;
    }
    this.activeRun = this.runOnceInternal().finally(() => {
      this.activeRun = null;
    });
    return this.activeRun;
  }

  private async runOnceInternal(): Promise<ReconcilerStats> {
    this.running = true;
    const runStartedAt = this.clock();
    let runError: string | null = null;
    let hadUnknownOrCritical = false;

    try {
      const seen = new Set<string>();
      const concurrency = Math.max(1, Math.min(this.config.maxConcurrentPayments, 8));
      let keysetCursor: { afterUpdatedAtMs: number; afterId: string } | undefined;

      while (!this.stopped) {
        const candidates = this.repo.listClaimsNeedingReconcile(
          this.clock(),
          RECONCILE_BATCH_SIZE,
          keysetCursor,
        );
        if (candidates.length === 0) {
          break;
        }
        const lastCandidate = candidates[candidates.length - 1]!;
        keysetCursor = {
          afterUpdatedAtMs: lastCandidate.updatedAtMs,
          afterId: lastCandidate.id,
        };
        const batch = candidates.filter((c) => !seen.has(c.id));
        if (batch.length === 0) {
          if (candidates.length < RECONCILE_BATCH_SIZE) {
            break;
          }
          continue;
        }
        for (const c of batch) {
          seen.add(c.id);
        }

        let cursor = 0;
        const worker = async (): Promise<void> => {
          while (!this.stopped) {
            const idx = cursor;
            cursor += 1;
            const item = batch[idx];
            if (item === undefined) {
              return;
            }
            try {
              const result = await this.reconcileClaim(item);
              if (result.outcome === 'unknown') {
                hadUnknownOrCritical = true;
                if (result.claim.fiberFailedError !== null) {
                  runError = result.claim.fiberFailedError;
                }
              }
            } catch (err) {
              runError = sanitizeErrorMessage(err, 'Failed reconciling claim');
              this.logger.error('Error reconciling claim during sweep', {
                claimId: item.id,
                err,
              });
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, batch.length) }, () => worker()),
        );

        if (candidates.length < RECONCILE_BATCH_SIZE) {
          break;
        }
      }

      if (!this.stopped && runStartedAt - this.lastSessionPruneAtMs >= SESSION_PRUNE_INTERVAL_MS) {
        this.lastSessionPruneAtMs = runStartedAt;
        try {
          this.repo.deleteExpiredSessions(this.clock());
        } catch (err) {
          this.logger.warn('Failed pruning expired sessions', { err });
        }
      }
    } catch (err) {
      runError = sanitizeErrorMessage(err, 'Reconcile sweep failed');
      this.logger.error('Reconcile sweep error', { err });
    } finally {
      this.running = false;
      this.lastRunAtMs = this.clock();
      this.totalRuns += 1;
      if (runError !== null) {
        this.lastError = runError;
      } else if (!hadUnknownOrCritical) {
        this.lastError = null;
      }
    }

    return this.getStats();
  }
}
