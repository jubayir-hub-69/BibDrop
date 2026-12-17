import { randomUUID } from 'node:crypto';
import { type Logger, MAX_U128_SHANNONS, MAX_U64_SHANNONS, bigintToHexQuantity } from '@bibdrop/shared';
import type { ApiConfig } from '../config.js';
import type { BibDropRepository, ClaimRecord } from '../db/index.js';
import {
  type FiberRpcClient,
  type GetPaymentResult,
  isDuplicatePaymentError,
  isFiberRpcError,
  isFiberTransportError,
} from '../fiber/index.js';
import { type ClaimReconciler, isPaymentNotFoundError } from '../reconcile/reconciler.js';

export interface ClaimDispatcherOptions {
  config: Pick<ApiConfig, 'maxConcurrentPayments' | 'dispatchLeaseMs'>;
  repo: BibDropRepository;
  fiberClient: FiberRpcClient;
  reconciler: ClaimReconciler;
  logger: Logger;
  clock?: () => number;
  workerId?: string;
  /** Adaptive backoff intervals (ms) used while polling `get_payment` after `Created`/`Inflight`. */
  pollBackoffMs?: readonly number[];
  /** Total polling budget (ms) before handing an in-flight claim off to the periodic reconciler. */
  pollMaxDurationMs?: number;
}

export interface ClaimDispatcherStats {
  workerId: string;
  activeCount: number;
  maxConcurrent: number;
  maxConcurrentObserved: number;
  stopped: boolean;
}

const DEFAULT_POLL_BACKOFF_MS: readonly number[] = [150, 300, 500, 1000];
const DEFAULT_POLL_MAX_DURATION_MS = 15_000;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim().slice(0, 1500);
  }
  return fallback;
}

/**
 * Bounded-concurrency durable claim dispatcher backed by `repo.claimNextForDispatch`.
 *
 * Enforces strict at-most-once payment submission per `payment_hash` with safe
 * handling of duplicate-session RPC errors, ambiguous transport timeouts, and
 * non-duplicate RPC rejections (always confirming via `get_payment` before release).
 */
export class ClaimDispatcher {
  private readonly maxConcurrent: number;
  private readonly leaseMs: number;
  private readonly repo: BibDropRepository;
  private readonly fiberClient: FiberRpcClient;
  private readonly reconciler: ClaimReconciler;
  private readonly logger: Logger;
  private readonly clock: () => number;
  private readonly workerId: string;
  private readonly pollBackoffMs: readonly number[];
  private readonly pollMaxDurationMs: number;

  private readonly activeTasks = new Set<Promise<void>>();
  private readonly drainWaiters: Array<() => void> = [];
  private abortController = new AbortController();
  private stopped = false;
  private maxConcurrentObserved = 0;

  constructor(options: ClaimDispatcherOptions) {
    this.maxConcurrent = Math.max(1, Math.min(64, Math.trunc(options.config.maxConcurrentPayments)));
    this.leaseMs = options.config.dispatchLeaseMs;
    this.repo = options.repo;
    this.fiberClient = options.fiberClient;
    this.reconciler = options.reconciler;
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    this.workerId = options.workerId ?? `dispatcher-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.pollBackoffMs =
      options.pollBackoffMs !== undefined && options.pollBackoffMs.length > 0
        ? options.pollBackoffMs
        : DEFAULT_POLL_BACKOFF_MS;
    this.pollMaxDurationMs = options.pollMaxDurationMs ?? DEFAULT_POLL_MAX_DURATION_MS;
  }

  getStats(): ClaimDispatcherStats {
    return {
      workerId: this.workerId,
      activeCount: this.activeTasks.size,
      maxConcurrent: this.maxConcurrent,
      maxConcurrentObserved: this.maxConcurrentObserved,
      stopped: this.stopped,
    };
  }

  /**
   * Nudges the dispatcher to lease and start up to `maxConcurrent - activeCount`
   * pending claims. Safe to call synchronously hundreds of times in a burst.
   */
  wake(): void {
    if (this.stopped) {
      return;
    }
    this.pump();
  }

  /**
   * Waits until all queued pending claims and currently active dispatch tasks complete
   * (or `stop()` is invoked).
   */
  async drain(): Promise<void> {
    if (!this.stopped) {
      this.pump();
    }
    while (this.activeTasks.size > 0) {
      await new Promise<void>((resolve) => {
        this.drainWaiters.push(resolve);
      });
      if (!this.stopped) {
        this.pump();
      }
    }
  }

  /**
   * Stops leasing new claims, cancels in-flight poll backoff sleeps (leaving active
   * payments safely in `inflight` for the reconciler), and waits for currently
   * executing RPC calls/transitions to finish cleanly.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.abortController.abort();
    if (this.activeTasks.size > 0) {
      await Promise.allSettled([...this.activeTasks]);
    }
    this.notifyDrainWaiters();
  }

  private pump(): void {
    if (this.stopped) {
      return;
    }
    const available = this.maxConcurrent - this.activeTasks.size;
    if (available <= 0) {
      return;
    }

    let leased: ClaimRecord[];
    try {
      leased = this.repo.claimNextForDispatch({
        workerId: this.workerId,
        limit: available,
        leaseMs: this.leaseMs,
        nowMs: this.clock(),
      });
    } catch (err) {
      this.logger.error('Failed leasing pending claims for dispatch', { err });
      return;
    }

    for (const claim of leased) {
      const task = this.processClaim(claim).finally(() => {
        this.activeTasks.delete(task);
        if (!this.stopped) {
          queueMicrotask(() => {
            this.pump();
            if (this.activeTasks.size === 0) {
              this.notifyDrainWaiters();
            }
          });
        } else if (this.activeTasks.size === 0) {
          this.notifyDrainWaiters();
        }
      });
      this.activeTasks.add(task);
      if (this.activeTasks.size > this.maxConcurrentObserved) {
        this.maxConcurrentObserved = this.activeTasks.size;
      }
    }
  }

  private notifyDrainWaiters(): void {
    while (this.drainWaiters.length > 0) {
      const resolve = this.drainWaiters.shift();
      resolve?.();
    }
  }

  private async processClaim(claim: ClaimRecord): Promise<void> {
    const offer = this.repo.getOfferById(claim.offerId);
    const event = this.repo.getEventById(claim.eventId);
    if (offer === null || event === null) {
      this.logger.error('Missing offer or event for leased claim', {
        claimId: claim.id,
        offerId: claim.offerId,
        eventId: claim.eventId,
      });
      this.reconciler.safeFailAndRelease(claim.id, 'Associated offer or event not found');
      return;
    }

    let sendResult: GetPaymentResult;
    try {
      sendResult = await this.fiberClient.sendPayment({
        invoice: offer.invoiceRaw,
        max_fee_amount: bigintToHexQuantity(claim.reservedFeeShannons, MAX_U128_SHANNONS),
        max_fee_rate: bigintToHexQuantity(BigInt(event.maxFeeRate), MAX_U64_SHANNONS),
        max_parts: '0x1',
        allow_self_payment: false,
      });
    } catch (err) {
      await this.handleSendPaymentError(claim, err);
      return;
    }

    if (sendResult.status === 'Success' || sendResult.status === 'Failed') {
      await this.reconciler.applyPaymentResult(claim, sendResult);
      return;
    }

    // Created or Inflight: mark inflight and poll briefly before leaving to periodic reconciler.
    const inflightClaim = this.reconciler.safeMarkInflight(claim.id) ?? claim;
    await this.pollUntilTerminal(inflightClaim);
  }

  private async handleSendPaymentError(claim: ClaimRecord, err: unknown): Promise<void> {
    if (isDuplicatePaymentError(err)) {
      this.logger.warn('send_payment reported duplicate payment session; reconciling via get_payment', {
        claimId: claim.id,
        paymentHash: claim.paymentHash,
      });
      const res = await this.reconciler.reconcileClaim(claim);
      if (res.outcome === 'inflight') {
        await this.pollUntilTerminal(res.claim);
      } else if (res.outcome === 'unchanged' && res.claim.payoutStatus === 'dispatching') {
        this.reconciler.safeMarkUnknownOutcome(
          claim.id,
          'Duplicate send_payment reported by Fiber, but payment session was not found on get_payment; holding reservation',
        );
      }
      return;
    }

    if (isFiberTransportError(err)) {
      const reason = `send_payment transport error (${err.kind}): ${sanitizeErrorMessage(err, 'network failure')}`;
      this.logger.warn('send_payment transport error; marking unknown_outcome and holding reservation', {
        claimId: claim.id,
        paymentHash: claim.paymentHash,
        kind: err.kind,
      });
      this.reconciler.safeMarkUnknownOutcome(claim.id, reason);
      return;
    }

    if (isFiberRpcError(err)) {
      // Confirm via get_payment once before failing/releasing a non-duplicate RPC error.
      try {
        const current = await this.fiberClient.getPayment(claim.paymentHash);
        if (current.status === 'Success' || current.status === 'Failed') {
          await this.reconciler.applyPaymentResult(claim, current);
          return;
        }
        const inflightClaim = this.reconciler.safeMarkInflight(claim.id) ?? claim;
        await this.pollUntilTerminal(inflightClaim);
        return;
      } catch (checkErr) {
        if (isPaymentNotFoundError(checkErr)) {
          this.logger.info('send_payment rejected and get_payment confirmed not found; releasing reservation', {
            claimId: claim.id,
            paymentHash: claim.paymentHash,
            rpcCode: err.code,
          });
          this.reconciler.safeFailAndRelease(
            claim.id,
            sanitizeErrorMessage(err, 'Fiber send_payment rejected'),
          );
          return;
        }
        const reason = `send_payment RPC error (${err.code}) followed by inconclusive get_payment: ${sanitizeErrorMessage(checkErr, 'unknown')}`;
        this.logger.warn('Inconclusive get_payment after send_payment RPC error; holding reservation', {
          claimId: claim.id,
          paymentHash: claim.paymentHash,
          rpcCode: err.code,
        });
        this.reconciler.safeMarkUnknownOutcome(claim.id, reason);
        return;
      }
    }

    const reason = `Unexpected error during send_payment: ${sanitizeErrorMessage(err, 'unknown error')}`;
    this.logger.error('Unexpected send_payment error; holding reservation', {
      claimId: claim.id,
      paymentHash: claim.paymentHash,
      err,
    });
    this.reconciler.safeMarkUnknownOutcome(claim.id, reason);
  }

  private async pollUntilTerminal(claim: ClaimRecord): Promise<void> {
    if (this.pollMaxDurationMs <= 0 || this.stopped) {
      return;
    }
    const deadlineMs = this.clock() + this.pollMaxDurationMs;
    let attempt = 0;

    while (!this.stopped) {
      const remainingMs = deadlineMs - this.clock();
      if (remainingMs <= 0) {
        return;
      }
      const stepMs =
        this.pollBackoffMs[Math.min(attempt, this.pollBackoffMs.length - 1)] ?? 1000;
      attempt += 1;

      const wokeNormally = await sleepAbortable(Math.min(stepMs, remainingMs), this.abortController.signal);
      if (!wokeNormally || this.stopped) {
        return;
      }

      let statusRes: GetPaymentResult;
      try {
        statusRes = await this.fiberClient.getPayment(claim.paymentHash);
      } catch (err) {
        if (isFiberTransportError(err)) {
          this.logger.warn('Transport error polling inflight payment; marking unknown_outcome', {
            claimId: claim.id,
            paymentHash: claim.paymentHash,
            kind: err.kind,
          });
          this.reconciler.safeMarkUnknownOutcome(
            claim.id,
            `get_payment poll transport error (${err.kind}): ${sanitizeErrorMessage(err, 'unreachable')}`,
          );
          return;
        }
        this.logger.warn('RPC error polling inflight payment; marking unknown_outcome', {
          claimId: claim.id,
          paymentHash: claim.paymentHash,
          err,
        });
        this.reconciler.safeMarkUnknownOutcome(
          claim.id,
          `get_payment poll RPC error: ${sanitizeErrorMessage(err, 'unknown RPC error')}`,
        );
        return;
      }

      if (statusRes.status === 'Success' || statusRes.status === 'Failed') {
        await this.reconciler.applyPaymentResult(claim, statusRes);
        return;
      }
    }
  }
}
