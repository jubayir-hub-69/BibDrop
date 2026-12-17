import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileSearch,
  RefreshCw,
  Search,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { listClaims } from '../../api/admin-api';
import type {
  AdminPageResult,
  ClaimAdminDto,
  ClaimDeliveryStatus,
  ClaimPayoutStatus,
  FiberCurrency,
  OfferAdminDto,
  PassAdminDto,
  PhotographerDto,
} from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { Modal } from '../../components/Modal';
import { Pagination } from '../../components/Pagination';
import { SkeletonTableRows } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import {
  formatDateTime,
  formatRelativeTime,
  formatShannonsWithCurrency,
} from '../../lib/format';
import { formatApiError, isAuthExpiredError, useDebouncedValue } from './utils';

const CLAIMS_PAGE_SIZE = 25;

export interface LookupMaps {
  passesById: ReadonlyMap<string, PassAdminDto>;
  offersById: ReadonlyMap<string, OfferAdminDto>;
  photographersById: ReadonlyMap<string, PhotographerDto>;
}

// ---------------------------------------------------------------------------
// Claim Detail Modal (Shared by Claims Tab & Repair Queue Tab)
// ---------------------------------------------------------------------------

export interface ClaimDetailModalProps {
  claim: ClaimAdminDto | null;
  currency: FiberCurrency;
  lookups: LookupMaps;
  onClose: () => void;
}

export function ClaimDetailModal({
  claim,
  currency,
  lookups,
  onClose,
}: ClaimDetailModalProps) {
  const pass = claim ? lookups.passesById.get(claim.passId) : undefined;
  const offer = claim ? lookups.offersById.get(claim.offerId) : undefined;
  const photographer = claim ? lookups.photographersById.get(claim.photographerId) : undefined;

  return (
    <Modal
      open={claim !== null}
      onClose={onClose}
      size="lg"
      title={claim ? `Claim Receipt · ${claim.id}` : 'Claim Receipt'}
      description="Separate Fiber payout settlement state and cryptographic photo delivery audit."
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {claim ? (
        <div className="stack">
          <div className="sponsor-detail-grid">
            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Payout Result (Fiber)</span>
              <div className="cluster-sm" style={{ marginTop: 4 }}>
                <StatusBadge status={claim.payoutStatus} />
                {claim.feeReconciled ? (
                  <span className="badge badge-neutral">Fee Reconciled</span>
                ) : null}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">File Delivery (Decryption)</span>
              <div className="cluster-sm" style={{ marginTop: 4 }}>
                <StatusBadge status={claim.deliveryStatus} />
                <span className="text-xs text-muted tnum">
                  {claim.downloadCount} {claim.downloadCount === 1 ? 'download' : 'downloads'}
                </span>
              </div>
            </div>
          </div>

          {claim.payoutStatus === 'unknown_outcome' ? (
            <div className="callout callout-warning" role="alert">
              <AlertTriangle
                size={17}
                style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
                aria-hidden="true"
              />
              <div className="stack-sm" style={{ gap: 2 }}>
                <strong style={{ fontSize: 'var(--text-sm)' }}>
                  Operator Review Required (Reservation Held)
                </strong>
                <span className="text-xs">
                  {claim.fiberFailedError ??
                    'Payment outcome is currently ambiguous. Sponsor budget stays reserved while reconciling strictly by the original payment hash — no second payment will be sent.'}
                </span>
              </div>
            </div>
          ) : claim.fiberFailedError ? (
            <div className="callout callout-danger" role="alert">
              <AlertCircle
                size={17}
                style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                aria-hidden="true"
              />
              <div className="stack-sm" style={{ gap: 2 }}>
                <strong style={{ fontSize: 'var(--text-sm)' }}>Fiber Payment Failure Reason</strong>
                <span className="text-xs">{claim.fiberFailedError}</span>
              </div>
            </div>
          ) : null}

          {claim.repairReason ? (
            <div className="callout callout-warning" role="alert">
              <AlertTriangle
                size={17}
                style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
                aria-hidden="true"
              />
              <div className="stack-sm" style={{ gap: 6, flex: 1 }}>
                <strong style={{ fontSize: 'var(--text-sm)' }}>
                  Delivery Repair Required (No Second Charge)
                </strong>
                <span className="text-xs">{claim.repairReason}</span>
                <div className="cluster-sm">
                  <span className="text-xs text-muted">Hand off Offer ID to photographer:</span>
                  <code className="text-xs">{claim.offerId}</code>
                  <CopyButton text={claim.offerId} label="Copy Offer ID" size="sm" />
                </div>
              </div>
            </div>
          ) : null}

          <div className="sponsor-detail-grid">
            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Runner Bib / Pass</span>
              <div className="sponsor-detail-val">
                {claim.bibNumber ?? pass?.bibNumber ? (
                  <>
                    <strong className="tnum">Bib #{claim.bibNumber ?? pass?.bibNumber}</strong>
                    {pass?.runnerLabel ? ` · ${pass.runnerLabel}` : ''}
                    <div className="mono text-xs text-muted">{claim.passId}</div>
                  </>
                ) : (
                  <span className="mono">{claim.passId}</span>
                )}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Photo Code / Offer</span>
              <div className="sponsor-detail-val">
                <div className="split-header">
                  <div>
                    {claim.photoCode ?? offer?.photoCode ? (
                      <>
                        <strong className="mono">{claim.photoCode ?? offer?.photoCode}</strong>
                        {offer?.title ? ` · ${offer.title}` : ''}
                        <div className="mono text-xs text-muted">{claim.offerId}</div>
                      </>
                    ) : (
                      <span className="mono">{claim.offerId}</span>
                    )}
                  </div>
                  <CopyButton text={claim.offerId} label="Copy Offer ID" size="sm" variant="ghost" />
                </div>
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Photographer</span>
              <div className="sponsor-detail-val">
                {photographer ? (
                  <>
                    <strong>{photographer.displayName}</strong>
                    <div className="mono text-xs text-muted">{claim.photographerId}</div>
                  </>
                ) : (
                  <span className="mono">{claim.photographerId}</span>
                )}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Dispatch Attempts</span>
              <div className="sponsor-detail-val tnum">
                {claim.dispatchAttempts}
                {claim.dispatchLeaseOwner ? (
                  <span className="text-xs text-muted"> · lease: {claim.dispatchLeaseOwner}</span>
                ) : null}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Photo Price</span>
              <div className="sponsor-detail-val mono tnum">
                {formatShannonsWithCurrency(claim.priceShannons, currency)}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Actual Fee / Fee Ceiling</span>
              <div className="sponsor-detail-val mono tnum">
                {claim.actualFeeShannons !== null
                  ? formatShannonsWithCurrency(claim.actualFeeShannons, currency)
                  : 'Pending'}
                <span className="text-xs text-muted">
                  {' '}
                  / cap {formatShannonsWithCurrency(claim.reservedFeeShannons, currency)}
                </span>
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Active Reserved Balance</span>
              <div className="sponsor-detail-val mono tnum">
                {formatShannonsWithCurrency(claim.reservedActiveShannons, currency)}
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Payment Preimage (Masked)</span>
              <div className="sponsor-detail-val mono">
                {claim.preimageMasked ?? 'Not yet revealed'}
              </div>
            </div>

            <div className="sponsor-detail-item sponsor-detail-item-full">
              <span className="sponsor-detail-key">Payment Hash (Masked Receipt)</span>
              <div className="split-header">
                <span className="sponsor-detail-val mono">{claim.paymentHashMasked}</span>
                <CopyButton
                  text={claim.paymentHash}
                  label="Copy Payment Hash"
                  size="sm"
                  variant="ghost"
                />
              </div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Created</span>
              <div className="sponsor-detail-val tnum">{formatDateTime(claim.createdAtMs)}</div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Last Updated</span>
              <div className="sponsor-detail-val tnum">{formatDateTime(claim.updatedAtMs)}</div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">Settled Over Fiber</span>
              <div className="sponsor-detail-val tnum">{formatDateTime(claim.settledAtMs)}</div>
            </div>

            <div className="sponsor-detail-item">
              <span className="sponsor-detail-key">First Downloaded</span>
              <div className="sponsor-detail-val tnum">
                {formatDateTime(claim.firstDeliveredAtMs)}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tab 1: Claims Table
// ---------------------------------------------------------------------------

export interface ClaimsTabProps {
  eventId: string;
  currency: FiberCurrency;
  lookups: LookupMaps;
  refreshNonce: number;
  onAuthExpired: () => void;
}

export function ClaimsTab({
  eventId,
  currency,
  lookups,
  refreshNonce,
  onAuthExpired,
}: ClaimsTabProps) {
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [payoutStatus, setPayoutStatus] = useState<ClaimPayoutStatus | ''>('');
  const [deliveryStatus, setDeliveryStatus] = useState<ClaimDeliveryStatus | ''>('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminPageResult<ClaimAdminDto> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [selectedClaim, setSelectedClaim] = useState<ClaimAdminDto | null>(null);

  // Reset pagination whenever event or filter criteria change
  useEffect(() => {
    setPage(1);
  }, [eventId, debouncedSearch, payoutStatus, deliveryStatus]);

  const fetchClaims = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listClaims(
          eventId,
          {
            page,
            limit: CLAIMS_PAGE_SIZE,
            search: debouncedSearch.trim() || undefined,
            payoutStatus: payoutStatus || undefined,
            deliveryStatus: deliveryStatus || undefined,
          },
          signal,
        );
        if (!signal.aborted) {
          setData(res);
        }
      } catch (err) {
        if (signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onAuthExpired();
          return;
        }
        setError(formatApiError(err, 'Unable to load claims.'));
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [eventId, page, debouncedSearch, payoutStatus, deliveryStatus, onAuthExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchClaims(controller.signal);
    return () => controller.abort();
  }, [fetchClaims, refreshNonce, localRefresh]);

  const items = data?.items ?? [];

  return (
    <div className="stack">
      <div className="sponsor-toolbar">
        <div className="sponsor-filters">
          <div className="sponsor-search-wrap">
            <Search size={15} className="sponsor-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search claim, pass, offer, or hash…"
              aria-label="Search claims"
            />
          </div>

          <select
            className="select sponsor-filter-select"
            value={payoutStatus}
            onChange={(e) => setPayoutStatus(e.target.value as ClaimPayoutStatus | '')}
            aria-label="Filter by payout result"
          >
            <option value="">All payout results</option>
            <option value="succeeded">Paid (Succeeded)</option>
            <option value="pending">Pending</option>
            <option value="dispatching">Dispatching</option>
            <option value="inflight">In Flight</option>
            <option value="unknown_outcome">Needs Review (Held)</option>
            <option value="failed">Failed</option>
          </select>

          <select
            className="select sponsor-filter-select"
            value={deliveryStatus}
            onChange={(e) => setDeliveryStatus(e.target.value as ClaimDeliveryStatus | '')}
            aria-label="Filter by file delivery status"
          >
            <option value="">All file delivery</option>
            <option value="locked">Locked</option>
            <option value="unlocked">Unlocked</option>
            <option value="delivered">Delivered</option>
            <option value="needs_repair">Needs Repair</option>
          </select>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setLocalRefresh((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw size={14} className={loading ? 'spin-icon' : undefined} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {error ? (
        <div className="callout callout-danger" role="alert">
          <AlertCircle
            size={16}
            style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {!loading && items.length === 0 ? (
        <EmptyState
          icon={<FileSearch size={22} aria-hidden="true" />}
          title={
            debouncedSearch || payoutStatus || deliveryStatus
              ? 'No matching claims'
              : 'No runner claims yet'
          }
          description={
            debouncedSearch || payoutStatus || deliveryStatus
              ? 'Try clearing your search or status filters to inspect all event claims.'
              : 'Claims appear here as soon as runners redeem their passes and unlock sponsored finish-line photos.'
          }
        />
      ) : (
        <>
          <div
            className="sponsor-table-region"
            tabIndex={0}
            role="region"
            aria-label="Event claims table"
          >
            <table className="sponsor-table">
              <thead>
                <tr>
                  <th scope="col">Bib / Pass</th>
                  <th scope="col">Photo / Offer</th>
                  <th scope="col">Payout Result</th>
                  <th scope="col">File Delivery</th>
                  <th scope="col" data-numeric="true">
                    Price + Fee
                  </th>
                  <th scope="col">Hash &amp; Preimage</th>
                  <th scope="col" data-numeric="true">
                    Downloads
                  </th>
                  <th scope="col">Settled / Updated</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {loading && data === null ? (
                  <SkeletonTableRows rows={6} columns={9} />
                ) : (
                  items.map((claim) => {
                    const pass = lookups.passesById.get(claim.passId);
                    const offer = lookups.offersById.get(claim.offerId);
                    const bibNumber = claim.bibNumber ?? pass?.bibNumber ?? null;
                    const photoCode = claim.photoCode ?? offer?.photoCode ?? null;
                    const timeMs = claim.settledAtMs ?? claim.updatedAtMs;
                    return (
                      <tr
                        key={claim.id}
                        className="sponsor-row-clickable"
                        onClick={() => setSelectedClaim(claim)}
                      >
                        <th scope="row">
                          <div className="sponsor-cell-stack">
                            <span className="sponsor-cell-primary tnum">
                              {bibNumber ? `Bib #${bibNumber}` : claim.passId}
                            </span>
                            {bibNumber ? (
                              <span className="sponsor-cell-sub mono">{claim.passId}</span>
                            ) : null}
                          </div>
                        </th>

                        <td data-label="Photo / Offer">
                          <div className="sponsor-cell-stack">
                            <span className="sponsor-cell-primary mono">
                              {photoCode ?? claim.offerId}
                            </span>
                            {photoCode ? (
                              <span className="sponsor-cell-sub mono">{claim.offerId}</span>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Payout Result">
                          <StatusBadge status={claim.payoutStatus} />
                        </td>

                        <td data-label="File Delivery">
                          <StatusBadge status={claim.deliveryStatus} />
                        </td>

                        <td data-label="Price + Fee" data-numeric="true">
                          <div className="sponsor-cell-stack">
                            <span className="tnum" style={{ fontWeight: 600 }}>
                              {formatShannonsWithCurrency(claim.priceShannons, currency)}
                            </span>
                            <span className="sponsor-cell-sub tnum">
                              {claim.actualFeeShannons !== null
                                ? `Fee: ${formatShannonsWithCurrency(claim.actualFeeShannons, currency)}`
                                : `Max fee: ${formatShannonsWithCurrency(claim.reservedFeeShannons, currency)}`}
                            </span>
                          </div>
                        </td>

                        <td data-label="Hash & Preimage">
                          <div className="sponsor-cell-stack">
                            <span className="sponsor-mono-chip" title={claim.paymentHash}>
                              {claim.paymentHashMasked}
                            </span>
                            <span className="sponsor-cell-sub mono">
                              {claim.preimageMasked ? `Pre: ${claim.preimageMasked}` : 'Pre: —'}
                            </span>
                          </div>
                        </td>

                        <td data-label="Downloads" data-numeric="true">
                          <span className="tnum" style={{ fontWeight: 600 }}>
                            {claim.downloadCount}
                          </span>
                        </td>

                        <td data-label="Settled / Updated">
                          <time className="text-xs text-secondary" title={formatDateTime(timeMs)}>
                            {formatRelativeTime(timeMs)}
                          </time>
                        </td>

                        <td data-label="Receipt" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setSelectedClaim(claim)}
                            aria-label={`Inspect claim ${claim.id}`}
                          >
                            <Eye size={14} aria-hidden="true" />
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {data ? (
            <Pagination
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              pageSize={data.limit}
              onPageChange={setPage}
              disabled={loading}
              itemLabel="claims"
            />
          ) : null}
        </>
      )}

      <ClaimDetailModal
        claim={selectedClaim}
        currency={currency}
        lookups={lookups}
        onClose={() => setSelectedClaim(null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 4: Repair Queue
// ---------------------------------------------------------------------------

export interface RepairQueueTabProps {
  eventId: string;
  currency: FiberCurrency;
  lookups: LookupMaps;
  refreshNonce: number;
  onAuthExpired: () => void;
}

export function RepairQueueTab({
  eventId,
  currency,
  lookups,
  refreshNonce,
  onAuthExpired,
}: RepairQueueTabProps) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AdminPageResult<ClaimAdminDto> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [selectedClaim, setSelectedClaim] = useState<ClaimAdminDto | null>(null);

  useEffect(() => {
    setPage(1);
  }, [eventId]);

  const fetchRepairs = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listClaims(
          eventId,
          {
            page,
            limit: CLAIMS_PAGE_SIZE,
            deliveryStatus: 'needs_repair',
          },
          signal,
        );
        if (!signal.aborted) {
          setData(res);
        }
      } catch (err) {
        if (signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onAuthExpired();
          return;
        }
        setError(formatApiError(err, 'Unable to load repair queue.'));
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [eventId, page, onAuthExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchRepairs(controller.signal);
    return () => controller.abort();
  }, [fetchRepairs, refreshNonce, localRefresh]);

  const items = data?.items ?? [];

  return (
    <div className="stack">
      <div className="callout callout-info">
        <Wrench
          size={17}
          style={{ color: 'var(--info)', flexShrink: 0, marginTop: 2 }}
          aria-hidden="true"
        />
        <div className="stack-sm" style={{ gap: 2, flex: 1 }}>
          <strong style={{ fontSize: 'var(--text-sm)' }}>
            Paid-But-Unreadable Asset Repair Queue
          </strong>
          <p className="text-xs text-secondary" style={{ lineHeight: 1.55 }}>
            Claims listed here already settled over Fiber (<code className="mono">payoutStatus: succeeded</code>)
            with their preimage verified, but blob verification or decryption failed. Copy the{' '}
            <strong style={{ color: 'var(--text-primary)' }}>Offer ID</strong> for the photographer
            to run <code className="mono">repair</code> from their Seller Gallery — the sponsor is
            never charged a second time.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setLocalRefresh((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw size={14} className={loading ? 'spin-icon' : undefined} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {error ? (
        <div className="callout callout-danger" role="alert">
          <AlertCircle
            size={16}
            style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {!loading && items.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 size={22} style={{ color: 'var(--success)' }} aria-hidden="true" />}
          title="Repair queue is empty"
          description="Every settled claim's encrypted asset is healthy and readable. If any download ever fails ciphertext or GCM verification, it will appear here automatically."
        />
      ) : (
        <>
          <div
            className="sponsor-table-region"
            tabIndex={0}
            role="region"
            aria-label="Repair queue table"
          >
            <table className="sponsor-table">
              <thead>
                <tr>
                  <th scope="col">Offer ID &amp; Photo</th>
                  <th scope="col">Bib / Pass</th>
                  <th scope="col">Payout Result</th>
                  <th scope="col">File Delivery</th>
                  <th scope="col">Repair Reason</th>
                  <th scope="col">Payment Hash</th>
                  <th scope="col">Settled</th>
                  <th scope="col">Handoff</th>
                </tr>
              </thead>
              <tbody>
                {loading && data === null ? (
                  <SkeletonTableRows rows={4} columns={8} />
                ) : (
                  items.map((claim) => {
                    const pass = lookups.passesById.get(claim.passId);
                    const offer = lookups.offersById.get(claim.offerId);
                    return (
                      <tr key={claim.id}>
                        <th scope="row">
                          <div className="sponsor-cell-stack">
                            <span className="sponsor-cell-primary mono">
                              {offer ? offer.photoCode : claim.offerId}
                            </span>
                            <span className="sponsor-cell-sub mono">{claim.offerId}</span>
                          </div>
                        </th>

                        <td data-label="Bib / Pass">
                          <div className="sponsor-cell-stack">
                            <span className="tnum" style={{ fontWeight: 600 }}>
                              {pass ? `Bib #${pass.bibNumber}` : claim.passId}
                            </span>
                            {pass ? (
                              <span className="sponsor-cell-sub mono">{claim.passId}</span>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Payout Result">
                          <StatusBadge status={claim.payoutStatus} />
                        </td>

                        <td data-label="File Delivery">
                          <StatusBadge status={claim.deliveryStatus} />
                        </td>

                        <td data-label="Repair Reason">
                          <span className="text-xs" style={{ color: 'var(--warning)' }}>
                            {claim.repairReason ?? 'Ciphertext integrity or decryption mismatch'}
                          </span>
                        </td>

                        <td data-label="Payment Hash">
                          <span className="sponsor-mono-chip">{claim.paymentHashMasked}</span>
                        </td>

                        <td data-label="Settled">
                          <time
                            className="text-xs text-secondary"
                            title={formatDateTime(claim.settledAtMs)}
                          >
                            {formatRelativeTime(claim.settledAtMs)}
                          </time>
                        </td>

                        <td data-label="Handoff">
                          <div className="sponsor-actions-cell">
                            <CopyButton text={claim.offerId} label="Copy Offer ID" size="sm" />
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setSelectedClaim(claim)}
                            >
                              <Eye size={14} aria-hidden="true" />
                              <span>Details</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {data ? (
            <Pagination
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              pageSize={data.limit}
              onPageChange={setPage}
              disabled={loading}
              itemLabel="repair items"
            />
          ) : null}
        </>
      )}

      <ClaimDetailModal
        claim={selectedClaim}
        currency={currency}
        lookups={lookups}
        onClose={() => setSelectedClaim(null)}
      />
    </div>
  );
}
