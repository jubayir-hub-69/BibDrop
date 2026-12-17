import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Camera,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  createPhotographer,
  getAdminOfferPreviewUrl,
  listOffers,
  revokePhotographer,
} from '../../api/admin-api';
import type {
  AdminPageResult,
  CreatePhotographerResponse,
  FiberCurrency,
  OfferAdminDto,
  OfferRowStatus,
  PhotographerDto,
} from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { Modal } from '../../components/Modal';
import { Pagination } from '../../components/Pagination';
import { SkeletonTableRows } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import {
  formatBytes,
  formatCountdown,
  formatDateTime,
  formatShannonsWithCurrency,
  maskHex,
} from '../../lib/format';
import { formatApiError, isAuthExpiredError, useDebouncedValue, useNowTick } from './utils';

const OFFERS_PAGE_SIZE = 24;
const PUBKEY_RE = /^(?:0x)?(02|03)[0-9a-fA-F]{64}$/;
const NO_WS_CONTROL_RE = /^[^\u0000-\u0020\u007F]+$/;

// ---------------------------------------------------------------------------
// Watermarked Offer Preview Image (graceful fallback on missing blob)
// ---------------------------------------------------------------------------

function OfferPreviewThumb({
  offerId,
  alt,
  variant = 'thumb',
}: {
  offerId: string;
  alt: string;
  variant?: 'thumb' | 'card';
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [offerId]);

  if (failed) {
    return (
      <ImageIcon
        size={variant === 'card' ? 28 : 16}
        style={{ color: 'var(--text-muted)' }}
        aria-hidden="true"
      />
    );
  }

  return (
    <img
      src={getAdminOfferPreviewUrl(offerId)}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

// ---------------------------------------------------------------------------
// Register Photographer Modal (with One-Time API Key & .env Snippet Reveal)
// ---------------------------------------------------------------------------

interface RegisterPhotographerModalProps {
  open: boolean;
  eventId: string;
  onClose: () => void;
  onCreated: () => void;
  onAuthExpired: () => void;
}

function RegisterPhotographerModal({
  open,
  eventId,
  onClose,
  onCreated,
  onAuthExpired,
}: RegisterPhotographerModalProps) {
  const toast = useToast();
  const formId = useId();

  const [displayName, setDisplayName] = useState('');
  const [fiberPubkey, setFiberPubkey] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<CreatePhotographerResponse | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setDisplayName('');
    setFiberPubkey('');
    setCustomApiKey('');
    setTouched({});
    setSubmitted(false);
    setServerError(null);
    setCreatedResult(null);
  }, [open]);

  const errors = useMemo(() => {
    const out: Record<string, string> = {};
    if (displayName.trim().length === 0) {
      out.displayName = 'Enter the photographer or studio name.';
    }
    const pk = fiberPubkey.trim();
    if (pk.length === 0) {
      out.fiberPubkey = 'Enter the photographer Fiber node compressed pubkey.';
    } else if (!PUBKEY_RE.test(pk)) {
      out.fiberPubkey =
        'Must be a 66-character compressed secp256k1 pubkey starting with 02 or 03 (optional 0x prefix).';
    }
    if (customApiKey.length > 0) {
      if (customApiKey.length < 32 || customApiKey.length > 256) {
        out.customApiKey = 'Custom API key must be between 32 and 256 characters.';
      } else if (!NO_WS_CONTROL_RE.test(customApiKey)) {
        out.customApiKey = 'API key must not contain whitespace or control characters.';
      }
    }
    return out;
  }, [displayName, fiberPubkey, customApiKey]);

  const showErr = (field: string) => ((submitted || touched[field]) && errors[field]) || null;

  const handleClose = () => {
    // Wipe one-time API key from memory before closing
    setCreatedResult(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
    setServerError(null);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSaving(true);
    try {
      const res = await createPhotographer(eventId, {
        displayName: displayName.trim(),
        fiberPubkey: fiberPubkey.trim(),
        apiKey: customApiKey.length > 0 ? customApiKey : undefined,
      });
      setCreatedResult(res);
      toast.success('Photographer registered', `Copy the one-time API key for ${res.photographer.displayName}.`);
      onCreated();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        handleClose();
        onAuthExpired();
        return;
      }
      setServerError(formatApiError(err, 'Unable to register photographer.'));
    } finally {
      setSaving(false);
    }
  };

  const envLine = createdResult ? `SELLER_STAGING_API_KEY=${createdResult.apiKey}` : '';

  return (
    <Modal
      open={open}
      onClose={handleClose}
      size="md"
      dismissOnBackdrop={createdResult === null}
      title={createdResult ? 'Photographer API Key Issued' : 'Register Event Photographer'}
      description={
        createdResult
          ? `Credentials for ${createdResult.photographer.displayName} (${createdResult.photographer.id}).`
          : 'Bind a photographer Fiber pubkey to this event and generate a scoped staging Bearer API key.'
      }
      footer={
        createdResult ? (
          <button type="button" className="btn btn-primary" onClick={handleClose}>
            Done — I Have Saved the Key
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-secondary" onClick={handleClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form={formId} className="btn btn-primary" disabled={saving}>
              <UserPlus size={15} aria-hidden="true" />
              <span>{saving ? 'Registering…' : 'Register & Generate API Key'}</span>
            </button>
          </>
        )
      }
    >
      {createdResult ? (
        <div className="stack">
          <div className="callout callout-warning" role="alert">
            <AlertTriangle
              size={18}
              style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <div className="stack-sm" style={{ gap: 2 }}>
              <strong style={{ fontSize: 'var(--text-sm)' }}>
                API key is shown ONCE and never stored in plaintext.
              </strong>
              <span className="text-xs text-secondary">
                The Sponsor API stores only the SHA-256 hash and 8-char prefix (
                <code className="mono">{createdResult.photographer.apiKeyPrefix}</code>). Save it
                now in the photographer&rsquo;s seller environment.
              </span>
            </div>
          </div>

          <div className="sponsor-secret-box">
            <div className="split-header">
              <span className="sponsor-detail-key">Bearer API Key</span>
              <CopyButton text={createdResult.apiKey} label="Copy API Key" size="sm" />
            </div>
            <div className="sponsor-code-block">{createdResult.apiKey}</div>
          </div>

          <div className="sponsor-secret-box">
            <div className="split-header">
              <span className="sponsor-detail-key">Seller Service .env Configuration</span>
              <CopyButton text={envLine} label="Copy .env Line" size="sm" />
            </div>
            <div className="sponsor-code-block">{envLine}</div>
            <span className="text-xs text-muted">
              Set this in the photographer&rsquo;s <code className="mono">.env</code> so the Seller
              Gallery and CLI can stage encrypted offers and upload repairs.
            </span>
          </div>
        </div>
      ) : (
        <form id={formId} className="sponsor-form stack" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {serverError ? (
            <div className="callout callout-danger" role="alert">
              <AlertCircle
                size={16}
                style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                aria-hidden="true"
              />
              <span>{serverError}</span>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={`${formId}-displayName`} className="field-label">
              Photographer / Studio Name
            </label>
            <input
              id={`${formId}-displayName`}
              type="text"
              className="input"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, displayName: true }))}
              aria-invalid={showErr('displayName') ? 'true' : 'false'}
              aria-describedby={showErr('displayName') ? `${formId}-displayName-err` : undefined}
              placeholder="Finish Line Photo Co."
            />
            {showErr('displayName') ? (
              <div id={`${formId}-displayName-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('displayName')}</span>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${formId}-pubkey`} className="field-label">
              Photographer Fiber Node Pubkey
            </label>
            <span id={`${formId}-pubkey-hint`} className="field-hint">
              66-char compressed hex (<code className="mono">02…</code> or{' '}
              <code className="mono">03…</code>). Every staged Fiber invoice payee must match this
              pubkey.
            </span>
            <input
              id={`${formId}-pubkey`}
              type="text"
              className="input mono"
              required
              value={fiberPubkey}
              onChange={(e) => setFiberPubkey(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, fiberPubkey: true }))}
              aria-invalid={showErr('fiberPubkey') ? 'true' : 'false'}
              aria-describedby={
                showErr('fiberPubkey')
                  ? `${formId}-pubkey-hint ${formId}-pubkey-err`
                  : `${formId}-pubkey-hint`
              }
              placeholder="02abcdef..."
            />
            {showErr('fiberPubkey') ? (
              <div id={`${formId}-pubkey-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('fiberPubkey')}</span>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${formId}-apikey`} className="field-label">
              Custom API Key (Optional)
            </label>
            <span id={`${formId}-apikey-hint`} className="field-hint">
              Leave blank to auto-generate a cryptographically secure 64-character hex key.
            </span>
            <input
              id={`${formId}-apikey`}
              type="text"
              className="input mono"
              value={customApiKey}
              onChange={(e) => setCustomApiKey(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, customApiKey: true }))}
              aria-invalid={showErr('customApiKey') ? 'true' : 'false'}
              aria-describedby={
                showErr('customApiKey')
                  ? `${formId}-apikey-hint ${formId}-apikey-err`
                  : `${formId}-apikey-hint`
              }
              placeholder="Auto-generated if left blank"
              autoComplete="off"
            />
            {showErr('customApiKey') ? (
              <div id={`${formId}-apikey-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('customApiKey')}</span>
              </div>
            ) : null}
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tab 3: Photographers & Staged Offers
// ---------------------------------------------------------------------------

export interface PhotographersOffersTabProps {
  eventId: string;
  currency: FiberCurrency;
  photographers: readonly PhotographerDto[];
  photographersLoading: boolean;
  refreshNonce: number;
  onPhotographersChanged: () => void;
  onOffersLoaded?: (items: readonly OfferAdminDto[]) => void;
  onAuthExpired: () => void;
}

export function PhotographersOffersTab({
  eventId,
  currency,
  photographers,
  photographersLoading,
  refreshNonce,
  onPhotographersChanged,
  onOffersLoaded,
  onAuthExpired,
}: PhotographersOffersTabProps) {
  const toast = useToast();
  const nowMs = useNowTick(15_000);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<PhotographerDto | null>(null);
  const [revoking, setRevoking] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [statusFilter, setStatusFilter] = useState<OfferRowStatus | ''>('');
  const [photographerFilter, setPhotographerFilter] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [page, setPage] = useState(1);

  const [offersData, setOffersData] = useState<AdminPageResult<OfferAdminDto> | null>(null);
  const [offersLoading, setOffersLoading] = useState(true);
  const [offersError, setOffersError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  const photographersById = useMemo(() => {
    const map = new Map<string, PhotographerDto>();
    for (const p of photographers) {
      map.set(p.id, p);
    }
    return map;
  }, [photographers]);

  useEffect(() => {
    setPage(1);
  }, [eventId, debouncedSearch, statusFilter, photographerFilter]);

  const fetchOffers = useCallback(
    async (signal: AbortSignal) => {
      setOffersLoading(true);
      setOffersError(null);
      try {
        const res = await listOffers(
          eventId,
          {
            page,
            limit: OFFERS_PAGE_SIZE,
            search: debouncedSearch.trim() || undefined,
            status: statusFilter || undefined,
            photographerId: photographerFilter || undefined,
          },
          signal,
        );
        if (!signal.aborted) {
          setOffersData(res);
          onOffersLoaded?.(res.items);
        }
      } catch (err) {
        if (signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onAuthExpired();
          return;
        }
        setOffersError(formatApiError(err, 'Unable to load staged offers.'));
      } finally {
        if (!signal.aborted) {
          setOffersLoading(false);
        }
      }
    },
    [eventId, page, debouncedSearch, statusFilter, photographerFilter, onOffersLoaded, onAuthExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchOffers(controller.signal);
    return () => controller.abort();
  }, [fetchOffers, refreshNonce, localRefresh]);

  const handleConfirmRevokePhotographer = async () => {
    if (!revokeTarget) {
      return;
    }
    setRevoking(true);
    try {
      await revokePhotographer(revokeTarget.id);
      toast.success('Photographer revoked', `${revokeTarget.displayName}'s API key is now inactive.`);
      setRevokeTarget(null);
      onPhotographersChanged();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        setRevokeTarget(null);
        onAuthExpired();
        return;
      }
      toast.error('Revoke failed', formatApiError(err));
    } finally {
      setRevoking(false);
    }
  };

  const offerItems = offersData?.items ?? [];

  return (
    <div className="stack-lg">
      {/* Section A: Photographers */}
      <section className="stack" aria-labelledby="sponsor-photographers-heading">
        <div className="split-header">
          <div className="cluster-sm">
            <h2
              id="sponsor-photographers-heading"
              style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}
            >
              Event Photographers
            </h2>
            <span className="badge badge-neutral tnum">{photographers.length}</span>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setRegisterOpen(true)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Register Photographer</span>
          </button>
        </div>

        {!photographersLoading && photographers.length === 0 ? (
          <EmptyState
            icon={<Camera size={22} aria-hidden="true" />}
            title="No photographers registered for this event"
            description="Register a photographer's Fiber pubkey to issue a scoped Bearer API key for staging encrypted race photos."
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setRegisterOpen(true)}
              >
                <UserPlus size={16} aria-hidden="true" />
                <span>Register Photographer</span>
              </button>
            }
          />
        ) : (
          <div
            className="sponsor-table-region"
            tabIndex={0}
            role="region"
            aria-label="Registered photographers table"
          >
            <table className="sponsor-table">
              <thead>
                <tr>
                  <th scope="col">Photographer</th>
                  <th scope="col">Fiber Pubkey</th>
                  <th scope="col">API Key Prefix</th>
                  <th scope="col">Status</th>
                  <th scope="col">Registered</th>
                  <th scope="col" style={{ textAlign: 'right' }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {photographersLoading && photographers.length === 0 ? (
                  <SkeletonTableRows rows={3} columns={6} />
                ) : (
                  photographers.map((ph) => (
                    <tr key={ph.id}>
                      <th scope="row">
                        <div className="sponsor-cell-stack">
                          <span className="sponsor-cell-primary">{ph.displayName}</span>
                          <span className="sponsor-cell-sub mono">{ph.id}</span>
                        </div>
                      </th>

                      <td data-label="Fiber Pubkey">
                        <div className="cluster-sm">
                          <span className="sponsor-mono-chip" title={ph.fiberPubkey}>
                            {maskHex(ph.fiberPubkey)}
                          </span>
                          <CopyButton
                            text={ph.fiberPubkey}
                            label="Copy pubkey"
                            iconOnly
                            variant="ghost"
                          />
                        </div>
                      </td>

                      <td data-label="API Key Prefix">
                        <span className="sponsor-mono-chip">
                          <KeyRound size={12} aria-hidden="true" />
                          <span>{ph.apiKeyPrefix}••••••••</span>
                        </span>
                      </td>

                      <td data-label="Status">
                        <StatusBadge status={ph.status} />
                      </td>

                      <td data-label="Registered">
                        <time className="text-xs text-secondary">
                          {formatDateTime(ph.createdAtMs)}
                        </time>
                      </td>

                      <td data-label="Actions" style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          disabled={ph.status === 'revoked'}
                          onClick={() => setRevokeTarget(ph)}
                        >
                          <Ban size={13} aria-hidden="true" />
                          <span>{ph.status === 'revoked' ? 'Revoked' : 'Revoke'}</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <hr className="divider" style={{ margin: 0 }} />

      {/* Section B: Staged Offers */}
      <section className="stack" aria-labelledby="sponsor-offers-heading">
        <div className="split-header">
          <div className="cluster-sm">
            <h2
              id="sponsor-offers-heading"
              style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}
            >
              Staged Encrypted Offers
            </h2>
            {offersData ? (
              <span className="badge badge-neutral tnum">{offersData.total.toLocaleString()}</span>
            ) : null}
          </div>

          <div className="cluster-sm">
            <div className="sponsor-segmented" role="group" aria-label="Offers layout">
              <button
                type="button"
                className="sponsor-segmented-btn"
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
                aria-label="Table view"
              >
                <List size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sponsor-segmented-btn"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                aria-label="Card grid view"
              >
                <LayoutGrid size={14} aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setLocalRefresh((n) => n + 1)}
              disabled={offersLoading}
            >
              <RefreshCw
                size={14}
                className={offersLoading ? 'spin-icon' : undefined}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="sponsor-filters">
          <div className="sponsor-search-wrap">
            <Search size={15} className="sponsor-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search photo code, title, offer ID, or hash…"
              aria-label="Search staged offers"
            />
          </div>

          <select
            className="select sponsor-filter-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as OfferRowStatus | '')}
            aria-label="Filter offers by status"
          >
            <option value="">All offer statuses</option>
            <option value="staged">Staged</option>
            <option value="claimed">Claimed</option>
            <option value="repair_pending">Repair Pending</option>
            <option value="expired">Expired</option>
            <option value="revoked">Revoked</option>
          </select>

          <select
            className="select sponsor-filter-select"
            value={photographerFilter}
            onChange={(e) => setPhotographerFilter(e.target.value)}
            aria-label="Filter offers by photographer"
          >
            <option value="">All photographers</option>
            {photographers.map((ph) => (
              <option key={ph.id} value={ph.id}>
                {ph.displayName}
              </option>
            ))}
          </select>
        </div>

        {offersError ? (
          <div className="callout callout-danger" role="alert">
            <AlertCircle
              size={16}
              style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <span>{offersError}</span>
          </div>
        ) : null}

        {!offersLoading && offerItems.length === 0 ? (
          <EmptyState
            icon={<ImageIcon size={22} aria-hidden="true" />}
            title={
              debouncedSearch || statusFilter || photographerFilter
                ? 'No matching offers'
                : 'No encrypted offers staged yet'
            }
            description={
              debouncedSearch || statusFilter || photographerFilter
                ? 'Try clearing your search or status/photographer filters.'
                : 'Once photographers pack and stage photos via the Seller Gallery or CLI, watermarked previews and Fiber invoice metadata appear here.'
            }
          />
        ) : viewMode === 'grid' ? (
          <>
            <div className="photo-grid">
              {offerItems.map((offer, idx) => {
                const ph = photographersById.get(offer.photographerId);
                const expired = offer.invoiceExpiresAtMs <= nowMs;
                return (
                  <article
                    key={offer.id}
                    className={`card sponsor-offer-card${idx >= 6 ? ' sponsor-deferred-card' : ''}`}
                  >
                    <div className="sponsor-offer-card-media">
                      <OfferPreviewThumb
                        offerId={offer.id}
                        alt={`Watermarked preview for ${offer.photoCode}`}
                        variant="card"
                      />
                      <div className="sponsor-offer-card-badge">
                        <StatusBadge status={offer.status} />
                      </div>
                    </div>

                    <div className="card-body-compact stack-sm">
                      <div className="split-header">
                        <strong className="mono" style={{ fontSize: 'var(--text-sm)' }}>
                          {offer.photoCode}
                        </strong>
                        <span className="tnum text-sm" style={{ fontWeight: 700 }}>
                          {formatShannonsWithCurrency(offer.priceShannons, currency)}
                        </span>
                      </div>

                      {offer.title ? (
                        <span className="text-xs text-secondary">{offer.title}</span>
                      ) : null}

                      <div className="text-xs text-muted">
                        {ph ? ph.displayName : offer.photographerId} · {offer.width}×{offer.height}{' '}
                        ({formatBytes(offer.ciphertextBytes)})
                      </div>

                      <div className="split-header text-xs">
                        <span className="mono text-muted" title={offer.paymentHash}>
                          {maskHex(offer.paymentHash)}
                        </span>
                        <CopyButton
                          text={offer.paymentHash}
                          label="Copy payment hash"
                          iconOnly
                          variant="ghost"
                        />
                      </div>

                      <div className="split-header text-xs">
                        <span className="text-muted">Invoice expiry</span>
                        <span
                          className="tnum"
                          style={{
                            fontWeight: 600,
                            color: expired ? 'var(--danger)' : 'var(--text-primary)',
                          }}
                          title={formatDateTime(offer.invoiceExpiresAtMs)}
                        >
                          {formatCountdown(offer.invoiceExpiresAtMs, nowMs)}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {offersData ? (
              <Pagination
                page={offersData.page}
                totalPages={offersData.totalPages}
                total={offersData.total}
                pageSize={offersData.limit}
                onPageChange={setPage}
                disabled={offersLoading}
                itemLabel="offers"
              />
            ) : null}
          </>
        ) : (
          <>
            <div
              className="sponsor-table-region"
              tabIndex={0}
              role="region"
              aria-label="Staged offers table"
            >
              <table className="sponsor-table">
                <thead>
                  <tr>
                    <th scope="col">Photo</th>
                    <th scope="col">Photographer</th>
                    <th scope="col" data-numeric="true">
                      Price
                    </th>
                    <th scope="col">Payment Hash</th>
                    <th scope="col">Invoice Expiry</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {offersLoading && offersData === null ? (
                    <SkeletonTableRows rows={6} columns={6} />
                  ) : (
                    offerItems.map((offer) => {
                      const ph = photographersById.get(offer.photographerId);
                      const expired = offer.invoiceExpiresAtMs <= nowMs;
                      return (
                        <tr key={offer.id}>
                          <th scope="row">
                            <div className="cluster-sm" style={{ flexWrap: 'nowrap' }}>
                              <div className="sponsor-offer-thumb">
                                <OfferPreviewThumb
                                  offerId={offer.id}
                                  alt={`Preview ${offer.photoCode}`}
                                />
                              </div>
                              <div className="sponsor-cell-stack">
                                <span className="sponsor-cell-primary mono">
                                  {offer.photoCode}
                                  {offer.title ? ` · ${offer.title}` : ''}
                                </span>
                                <span className="sponsor-cell-sub mono">
                                  {offer.id} · {offer.width}×{offer.height} ·{' '}
                                  {formatBytes(offer.ciphertextBytes)}
                                </span>
                              </div>
                            </div>
                          </th>

                          <td data-label="Photographer">
                            <div className="sponsor-cell-stack">
                              <span>{ph ? ph.displayName : offer.photographerId}</span>
                            </div>
                          </td>

                          <td data-label="Price" data-numeric="true">
                            <span className="tnum" style={{ fontWeight: 600 }}>
                              {formatShannonsWithCurrency(offer.priceShannons, currency)}
                            </span>
                          </td>

                          <td data-label="Payment Hash">
                            <div className="cluster-sm">
                              <span className="sponsor-mono-chip" title={offer.paymentHash}>
                                {maskHex(offer.paymentHash)}
                              </span>
                              <CopyButton
                                text={offer.paymentHash}
                                label="Copy payment hash"
                                iconOnly
                                variant="ghost"
                              />
                            </div>
                          </td>

                          <td data-label="Invoice Expiry">
                            <div className="sponsor-cell-stack">
                              <span
                                className="text-xs tnum"
                                style={{
                                  fontWeight: 600,
                                  color: expired ? 'var(--danger)' : 'var(--text-primary)',
                                }}
                              >
                                {formatCountdown(offer.invoiceExpiresAtMs, nowMs)}
                              </span>
                              <time className="sponsor-cell-sub">
                                {formatDateTime(offer.invoiceExpiresAtMs)}
                              </time>
                            </div>
                          </td>

                          <td data-label="Status">
                            <StatusBadge status={offer.status} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {offersData ? (
              <Pagination
                page={offersData.page}
                totalPages={offersData.totalPages}
                total={offersData.total}
                pageSize={offersData.limit}
                onPageChange={setPage}
                disabled={offersLoading}
                itemLabel="offers"
              />
            ) : null}
          </>
        )}
      </section>

      <RegisterPhotographerModal
        open={registerOpen}
        eventId={eventId}
        onClose={() => setRegisterOpen(false)}
        onCreated={onPhotographersChanged}
        onAuthExpired={onAuthExpired}
      />

      <Modal
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        size="sm"
        title={
          revokeTarget ? `Revoke Photographer · ${revokeTarget.displayName}` : 'Revoke Photographer'
        }
        description="Revoking immediately invalidates their staging Bearer API key, blocks new runner claims on their staged offers, and disables seller repair API access. Already-settled photos remain downloadable by runners."
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRevokeTarget(null)}
              disabled={revoking}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmRevokePhotographer()}
              disabled={revoking}
            >
              {revoking ? 'Revoking…' : 'Revoke API Key'}
            </button>
          </>
        }
      >
        <p className="text-sm text-secondary">
          Are you sure you want to revoke <strong style={{ color: 'var(--text-primary)' }}>{revokeTarget?.displayName}</strong>{' '}
          (key prefix <code className="mono">{revokeTarget?.apiKeyPrefix}</code>)?
        </p>
      </Modal>
    </div>
  );
}
