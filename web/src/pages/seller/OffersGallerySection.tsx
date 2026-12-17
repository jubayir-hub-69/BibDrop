import {
  AlertCircle,
  Camera,
  Cloud,
  CloudOff,
  LayoutGrid,
  List,
  Search,
  Wrench,
  X,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { SELLER_GALLERY_BASE, isApiClientError } from '../../api/http';
import { getGalleryOfferPreviewUrl, repairGalleryOffer } from '../../api/seller-api';
import type {
  GalleryOfferItem,
  GallerySummaryResponse,
  LiveInvoiceStatus,
  PaginationMeta,
} from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { Modal } from '../../components/Modal';
import { Pagination } from '../../components/Pagination';
import { Skeleton, SkeletonCard } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import {
  formatBytes,
  formatCountdown,
  formatDateTime,
  formatShannonsToCkb,
  maskHex,
} from '../../lib/format';
import { isGalleryOfflineError } from './gallery-errors';

type ViewMode = 'grid' | 'table';
export type StatusFilterValue = 'All' | LiveInvoiceStatus;

const BASE_STATUS_FILTERS: readonly { value: StatusFilterValue; label: string }[] = [
  { value: 'All', label: 'All' },
  { value: 'Open', label: 'Open' },
  { value: 'Paid', label: 'Paid' },
  { value: 'Received', label: 'Received' },
  { value: 'Expired', label: 'Expired' },
  { value: 'Cancelled', label: 'Cancelled' },
];

function getStatusFilterCount(
  status: StatusFilterValue,
  summary: GallerySummaryResponse | null,
): number | null {
  if (!summary) {
    return null;
  }
  switch (status) {
    case 'All':
      return summary.totalOffers;
    case 'Open':
      return summary.openCount;
    case 'Paid':
      return summary.paidCount;
    case 'Received':
      return summary.receivedCount;
    case 'Expired':
      return summary.expiredCount;
    case 'Cancelled':
      return summary.cancelledCount;
    case 'Unknown':
      return summary.unknownCount;
  }
}

function buildOfferPreviewSrc(offer: GalleryOfferItem): string {
  const base = getGalleryOfferPreviewUrl(offer.offerId);
  return `${base}?v=${offer.updatedAtMs}`;
}

function OfferPreviewImage({
  src,
  alt,
  className,
  crossOrigin,
}: {
  src: string;
  alt: string;
  className?: string;
  crossOrigin?: 'use-credentials';
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) {
    return (
      <div
        className={className}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg-surface-2)',
          color: 'var(--text-muted)',
          minHeight: 44,
        }}
        role="img"
        aria-label={alt}
      >
        <Camera size={20} aria-hidden="true" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      crossOrigin={crossOrigin}
      onError={() => setFailedSrc(src)}
    />
  );
}

export interface OffersGallerySectionProps {
  offers: GalleryOfferItem[];
  pagination: PaginationMeta;
  summary: GallerySummaryResponse | null;
  loading: boolean;
  refreshing: boolean;
  searchInput: string;
  onSearchInputChange: (next: string) => void;
  statusFilter: StatusFilterValue;
  onStatusFilterChange: (next: StatusFilterValue) => void;
  onPageChange: (nextPage: number) => void;
  onRepaired: () => void;
  onUnauthorized: () => void;
  onServerOffline: () => void;
}

export function OffersGallerySection({
  offers,
  pagination,
  summary,
  loading,
  refreshing,
  searchInput,
  onSearchInputChange,
  statusFilter,
  onStatusFilterChange,
  onPageChange,
  onRepaired,
  onUnauthorized,
  onServerOffline,
}: OffersGallerySectionProps) {
  const toast = useToast();
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [zoomOffer, setZoomOffer] = useState<GalleryOfferItem | null>(null);
  const [repairTarget, setRepairTarget] = useState<GalleryOfferItem | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const sectionHeadingId = useId();
  const searchInputId = useId();
  const tableCaptionId = useId();

  const imgCrossOrigin = SELLER_GALLERY_BASE ? ('use-credentials' as const) : undefined;

  // Tick expiry countdowns smoothly without burning CPU when tab is hidden.
  useEffect(() => {
    const hasSoonExpiry = offers.some((o) => {
      const rem = o.invoiceExpiresAtMs - Date.now();
      return rem > 0 && rem < 120_000;
    });
    const intervalMs = hasSoonExpiry ? 1_000 : 10_000;
    const id = window.setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        setNowMs(Date.now());
      }
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [offers]);

  const statusFilters =
    (summary && summary.unknownCount > 0) || statusFilter === 'Unknown'
      ? [...BASE_STATUS_FILTERS, { value: 'Unknown' as const, label: 'Unknown' }]
      : BASE_STATUS_FILTERS;

  const openRepairModal = (offer: GalleryOfferItem) => {
    setRepairError(null);
    setRepairTarget(offer);
  };

  const handleConfirmRepair = async () => {
    if (!repairTarget) {
      return;
    }
    setRepairing(true);
    setRepairError(null);
    try {
      const res = await repairGalleryOffer(repairTarget.offerId);
      toast.success(
        'Ciphertext repaired without second charge',
        `Bib #${res.offer.bibNumber} (${res.offer.photoCode}) re-encrypted with identical payment_hash ${res.offer.paymentHashMasked}.`,
      );
      setRepairTarget(null);
      if (zoomOffer && zoomOffer.offerId === res.offer.offerId) {
        setZoomOffer({ ...res.offer, invoiceStatus: zoomOffer.invoiceStatus });
      }
      onRepaired();
    } catch (err) {
      if (isGalleryOfflineError(err)) {
        setRepairTarget(null);
        onServerOffline();
        return;
      }
      if (isApiClientError(err)) {
        if (err.status === 401) {
          setRepairTarget(null);
          onUnauthorized();
          return;
        }
        setRepairError(err.message);
        toast.error('Ciphertext repair failed', err.message);
      } else {
        const message = err instanceof Error ? err.message : 'Unable to repair ciphertext';
        setRepairError(message);
        toast.error('Ciphertext repair failed', message);
      }
    } finally {
      setRepairing(false);
    }
  };

  const hasActiveFilters = searchInput.trim().length > 0 || statusFilter !== 'All';

  return (
    <section className="seller-gallery-panel" aria-labelledby={sectionHeadingId}>
      {/* Semantic <search> toolbar */}
      <search className="seller-search-bar" aria-label="Filter staged photos and Fiber invoices">
        <div className="seller-search-top">
          <div>
            <h2 id={sectionHeadingId} style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}>
              Staged Photos &amp; Live Fiber Invoices
            </h2>
            <p className="text-xs text-secondary tnum" style={{ marginTop: 2 }}>
              Polled directly from Seller <code className="mono">fnn.exe</code>{' '}
              <code className="mono">get_invoice</code> · {pagination.total}{' '}
              {pagination.total === 1 ? 'offer' : 'offers'}
              {refreshing ? ' · Updating…' : ''}
            </p>
          </div>

          <div className="seller-view-toggle" role="group" aria-label="Offers display mode">
            <button
              type="button"
              className="seller-view-btn"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span>Cards</span>
            </button>
            <button
              type="button"
              className="seller-view-btn"
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
            >
              <List size={14} aria-hidden="true" />
              <span>Table</span>
            </button>
          </div>
        </div>

        <div className="seller-search-top">
          <div className="seller-search-input-wrap">
            <label htmlFor={searchInputId} className="sr-only">
              Search by bib number, photo code, or title
            </label>
            <Search size={15} className="seller-search-icon" aria-hidden="true" />
            <input
              id={searchInputId}
              type="search"
              name="offerSearch"
              className="input seller-search-input"
              value={searchInput}
              onChange={(e) => onSearchInputChange(e.target.value)}
              placeholder="Search bib #, photo code, or title…"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
            />
            {searchInput.length > 0 ? (
              <button
                type="button"
                className="btn btn-ghost seller-search-clear"
                aria-label="Clear search query"
                onClick={() => onSearchInputChange('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="seller-filter-pills" role="group" aria-label="Filter by live invoice status">
          {statusFilters.map((f) => {
            const count = getStatusFilterCount(f.value, summary);
            return (
              <button
                key={f.value}
                type="button"
                className="seller-filter-pill"
                aria-pressed={statusFilter === f.value}
                onClick={() => onStatusFilterChange(f.value)}
              >
                <span>{f.label}</span>
                {count !== null ? <span className="seller-filter-count">{count}</span> : null}
              </button>
            );
          })}
        </div>
      </search>

      {/* Offers Content */}
      {loading && offers.length === 0 ? (
        <div className="seller-offer-grid" aria-busy="true" aria-label="Loading staged offers">
          {Array.from({ length: 4 }, (_, idx) => (
            <div key={idx} className="card" style={{ overflow: 'hidden' }}>
              <Skeleton height={160} radius={0} />
              <div className="card-body-compact stack-sm">
                <Skeleton width="60%" height={16} />
                <Skeleton width="90%" height={13} />
                <Skeleton width="45%" height={13} />
              </div>
            </div>
          ))}
        </div>
      ) : offers.length === 0 ? (
        <EmptyState
          icon={<Camera size={22} aria-hidden="true" />}
          title={hasActiveFilters ? 'No matching offers found' : 'No photos packed yet'}
          description={
            hasActiveFilters
              ? 'Try clearing your search query or switching to the "All" invoice status filter.'
              : 'Drop a race photo into Pack & Stage Photo to strip EXIF locally, mint a live Fiber invoice, and stage the encrypted ciphertext.'
          }
          action={
            hasActiveFilters ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onSearchInputChange('');
                  onStatusFilterChange('All');
                }}
              >
                Reset Filters
              </button>
            ) : undefined
          }
        />
      ) : viewMode === 'grid' ? (
        <div className="seller-offer-grid">
          {offers.map((offer) => {
            const countdown = formatCountdown(offer.invoiceExpiresAtMs, nowMs);
            const priceLabel = formatShannonsToCkb(offer.priceShannons, { unit: 'tCKB' });

            return (
              <article key={offer.offerId} className="seller-offer-card">
                <button
                  type="button"
                  className="seller-offer-media-btn"
                  onClick={() => setZoomOffer(offer)}
                  aria-label={`Inspect watermarked preview for Bib ${offer.bibNumber}, ${offer.photoCode}`}
                >
                  <OfferPreviewImage
                    src={buildOfferPreviewSrc(offer)}
                    alt={`Watermarked preview for Bib #${offer.bibNumber} (${offer.photoCode})`}
                    className="seller-offer-media-img"
                    crossOrigin={imgCrossOrigin}
                  />
                  <div className="seller-offer-media-overlay">
                    <span className="seller-offer-bib-tag">Bib #{offer.bibNumber}</span>
                    <StatusBadge status={offer.invoiceStatus} />
                  </div>
                  <span className="seller-offer-zoom-pill" aria-hidden="true">
                    <ZoomIn size={12} />
                    <span>Inspect</span>
                  </span>
                </button>

                <div className="seller-offer-body">
                  <div className="seller-offer-title-row">
                    <div style={{ minWidth: 0 }}>
                      <div className="seller-offer-code">{offer.photoCode}</div>
                      {offer.title ? <div className="seller-offer-title">{offer.title}</div> : null}
                    </div>
                    <span className="seller-offer-price">{priceLabel}</span>
                  </div>

                  <div className="seller-offer-meta-grid">
                    <div className="seller-meta-cell">
                      <span className="seller-meta-key">Dimensions</span>
                      <span className="seller-meta-val mono">
                        {offer.width} × {offer.height}
                      </span>
                    </div>
                    <div className="seller-meta-cell">
                      <span className="seller-meta-key">Invoice Expiry</span>
                      <span
                        className="seller-meta-val"
                        title={formatDateTime(offer.invoiceExpiresAtMs)}
                      >
                        {offer.invoiceStatus === 'Paid' ? 'Settled' : countdown}
                      </span>
                    </div>
                  </div>

                  <div className="seller-offer-hash-row">
                    <div style={{ minWidth: 0 }}>
                      <span className="text-muted" style={{ marginInlineEnd: 6 }}>
                        Hash
                      </span>
                      <code className="mono" title={offer.paymentHash}>
                        {offer.paymentHashMasked}
                      </code>
                    </div>
                    <CopyButton
                      text={offer.paymentHash}
                      label="Copy payment hash"
                      copiedLabel="Copied"
                      variant="ghost"
                      iconOnly
                    />
                  </div>
                </div>

                <div className="seller-offer-footer">
                  {offer.stagedRemote ? (
                    <span className="badge badge-info">
                      <Cloud size={12} aria-hidden="true" />
                      <span>Staged Remote</span>
                    </span>
                  ) : (
                    <span className="badge badge-warning">
                      <CloudOff size={12} aria-hidden="true" />
                      <span>Local Only</span>
                    </span>
                  )}

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => openRepairModal(offer)}
                    title="Re-encrypt from local master with the exact same payment preimage & hash (zero second charge)"
                  >
                    <Wrench size={13} aria-hidden="true" />
                    <span>Repair Ciphertext</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div
          className="seller-table-region"
          tabIndex={0}
          role="region"
          aria-labelledby={tableCaptionId}
        >
          <table className="seller-offers-table">
            <caption id={tableCaptionId} className="sr-only">
              Staged photographer offers and live Fiber invoice statuses
            </caption>
            <thead>
              <tr>
                <th scope="col">Photo / Bib</th>
                <th scope="col">Invoice Status</th>
                <th scope="col" data-numeric="true">
                  Price
                </th>
                <th scope="col">Payment Hash</th>
                <th scope="col">Expiry &amp; Stage</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {offers.map((offer) => {
                const countdown = formatCountdown(offer.invoiceExpiresAtMs, nowMs);
                return (
                  <tr key={offer.offerId}>
                    <th scope="row">
                      <div className="seller-table-photo-cell">
                        <button
                          type="button"
                          className="seller-table-thumb-btn"
                          onClick={() => setZoomOffer(offer)}
                          aria-label={`Zoom preview for Bib ${offer.bibNumber}, ${offer.photoCode}`}
                        >
                          <OfferPreviewImage
                            src={buildOfferPreviewSrc(offer)}
                            alt={`Preview for Bib #${offer.bibNumber}`}
                            crossOrigin={imgCrossOrigin}
                          />
                        </button>
                        <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                          <span className="mono tnum" style={{ fontWeight: 700, fontSize: 'var(--text-xs)' }}>
                            Bib #{offer.bibNumber} · {offer.photoCode}
                          </span>
                          <span className="text-xs text-muted tnum">
                            {offer.width} × {offer.height}
                            {offer.title ? ` · ${offer.title}` : ''}
                          </span>
                        </div>
                      </div>
                    </th>

                    <td>
                      <StatusBadge status={offer.invoiceStatus} />
                    </td>

                    <td data-numeric="true" className="tnum" style={{ fontWeight: 600 }}>
                      {formatShannonsToCkb(offer.priceShannons, { unit: 'tCKB' })}
                    </td>

                    <td>
                      <div className="cluster-sm">
                        <code className="mono text-xs" title={offer.paymentHash}>
                          {offer.paymentHashMasked}
                        </code>
                        <CopyButton
                          text={offer.paymentHash}
                          label="Copy payment hash"
                          copiedLabel="Copied"
                          variant="ghost"
                          iconOnly
                        />
                      </div>
                    </td>

                    <td>
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <span
                          className="text-xs tnum"
                          title={formatDateTime(offer.invoiceExpiresAtMs)}
                        >
                          {offer.invoiceStatus === 'Paid' ? 'Settled' : countdown}
                        </span>
                        <div>
                          {offer.stagedRemote ? (
                            <span className="badge badge-info">
                              <Cloud size={11} aria-hidden="true" />
                              <span>Staged</span>
                            </span>
                          ) : (
                            <span className="badge badge-warning">
                              <CloudOff size={11} aria-hidden="true" />
                              <span>Local</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <div className="cluster-sm">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openRepairModal(offer)}
                        >
                          <Wrench size={13} aria-hidden="true" />
                          <span>Repair</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {pagination.total > 0 ? (
        <Pagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          total={pagination.total}
          pageSize={pagination.pageSize}
          onPageChange={onPageChange}
          disabled={loading || refreshing}
          itemLabel="offers"
        />
      ) : null}

      {/* Watermarked Preview Zoom Modal */}
      <Modal
        open={zoomOffer !== null}
        onClose={() => setZoomOffer(null)}
        title={zoomOffer ? `Bib #${zoomOffer.bibNumber} · ${zoomOffer.photoCode}` : 'Offer Preview'}
        description={
          zoomOffer?.title
            ? zoomOffer.title
            : 'Watermarked preview served from local Seller Gallery storage'
        }
        size="lg"
        footer={
          zoomOffer ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const target = zoomOffer;
                  setZoomOffer(null);
                  openRepairModal(target);
                }}
              >
                <Wrench size={15} aria-hidden="true" />
                <span>Repair Ciphertext</span>
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setZoomOffer(null)}
              >
                Close
              </button>
            </>
          ) : undefined
        }
      >
        {zoomOffer ? (
          <div className="stack">
            <div className="seller-zoom-frame">
              <OfferPreviewImage
                src={buildOfferPreviewSrc(zoomOffer)}
                alt={`Watermarked preview of Bib #${zoomOffer.bibNumber} (${zoomOffer.photoCode})`}
                crossOrigin={imgCrossOrigin}
              />
            </div>

            <div className="split-header">
              <div className="cluster-sm">
                <StatusBadge status={zoomOffer.invoiceStatus} />
                {zoomOffer.stagedRemote ? (
                  <span className="badge badge-info">
                    <Cloud size={12} aria-hidden="true" />
                    <span>Staged Remote</span>
                  </span>
                ) : (
                  <span className="badge badge-warning">
                    <CloudOff size={12} aria-hidden="true" />
                    <span>Local Only</span>
                  </span>
                )}
              </div>
              <span className="seller-offer-price">
                {formatShannonsToCkb(zoomOffer.priceShannons, { unit: 'tCKB' })}
              </span>
            </div>

            <dl className="seller-detail-list">
              <div className="seller-detail-item">
                <dt>Offer ID</dt>
                <dd className="mono">{zoomOffer.offerId}</dd>
              </div>
              <div className="seller-detail-item">
                <dt>Dimensions &amp; Format</dt>
                <dd className="mono">
                  {zoomOffer.width} × {zoomOffer.height} · {zoomOffer.mimeType}
                </dd>
              </div>
              <div className="seller-detail-item">
                <dt>Master / Ciphertext</dt>
                <dd>
                  {formatBytes(zoomOffer.plaintextBytes)} / {formatBytes(zoomOffer.ciphertextBytes)}
                </dd>
              </div>
              <div className="seller-detail-item">
                <dt>Invoice Expiry</dt>
                <dd>
                  {zoomOffer.invoiceStatus === 'Paid'
                    ? 'Settled'
                    : `${formatCountdown(zoomOffer.invoiceExpiresAtMs, nowMs)} (${formatDateTime(zoomOffer.invoiceExpiresAtMs)})`}
                </dd>
              </div>
              <div className="seller-detail-item">
                <dt>Payment Hash</dt>
                <dd className="cluster-sm">
                  <span className="mono" title={zoomOffer.paymentHash}>
                    {zoomOffer.paymentHashMasked}
                  </span>
                  <CopyButton
                    text={zoomOffer.paymentHash}
                    label="Copy payment hash"
                    copiedLabel="Copied"
                    variant="ghost"
                    iconOnly
                  />
                </dd>
              </div>
              <div className="seller-detail-item">
                <dt>Ciphertext SHA-256</dt>
                <dd className="cluster-sm">
                  <span className="mono" title={zoomOffer.ciphertextSha256}>
                    {maskHex(zoomOffer.ciphertextSha256, 8)}
                  </span>
                  <CopyButton
                    text={zoomOffer.ciphertextSha256}
                    label="Copy ciphertext SHA-256"
                    copiedLabel="Copied"
                    variant="ghost"
                    iconOnly
                  />
                </dd>
              </div>
            </dl>
          </div>
        ) : (
          <SkeletonCard lines={3} />
        )}
      </Modal>

      {/* Repair Ciphertext Confirmation Modal */}
      <Modal
        open={repairTarget !== null}
        onClose={() => {
          if (!repairing) {
            setRepairTarget(null);
            setRepairError(null);
          }
        }}
        dismissOnBackdrop={!repairing}
        title="Repair Staged Ciphertext"
        description={
          repairTarget
            ? `Bib #${repairTarget.bibNumber} · ${repairTarget.photoCode}`
            : undefined
        }
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={repairing}
              onClick={() => {
                setRepairTarget(null);
                setRepairError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={repairing}
              onClick={() => void handleConfirmRepair()}
            >
              <Wrench size={15} aria-hidden="true" />
              <span>{repairing ? 'Repairing…' : 'Confirm Repair'}</span>
            </button>
          </>
        }
      >
        {repairTarget ? (
          <div className="stack">
            <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
              Re-encrypts this offer from your local stripped master using the{' '}
              <strong>
                exact same <code className="mono">payment_preimage</code> &amp;{' '}
                <code className="mono">payment_hash</code>
              </strong>{' '}
              with a fresh IV and derivation secret, then uploads the repaired ciphertext to the
              Sponsor API.
            </p>

            <div className="callout callout-success">
              <span>
                <strong>Zero second charge:</strong> No new Fiber invoice is minted. Once repaired,
                the runner&rsquo;s existing settled payment immediately decrypts the fresh upload.
              </span>
            </div>

            <div className="seller-detail-item">
              <span className="seller-meta-key">Preserved Payment Hash</span>
              <span className="mono text-xs" style={{ wordBreak: 'break-all' }}>
                {repairTarget.paymentHash}
              </span>
            </div>

            {repairError ? (
              <div className="callout callout-danger" role="alert">
                <AlertCircle
                  size={16}
                  style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span>{repairError}</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
