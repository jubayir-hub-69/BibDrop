import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Cpu,
  RefreshCw,
  Settings2,
  Wrench,
} from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { createEvent, updateEvent } from '../../api/admin-api';
import type {
  AdminNodeResponse,
  EventAdminDto,
  EventRowStatus,
  EventSummaryDto,
} from '../../api/types';
import { CapMeter } from '../../components/CapMeter';
import { CopyButton } from '../../components/CopyButton';
import { Modal } from '../../components/Modal';
import { SkeletonCard } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import {
  currencyUnitLabel,
  formatDateTime,
  formatRelativeTime,
  formatShannonsToCkb,
  formatShannonsWithCurrency,
  safeParseCkbInput,
} from '../../lib/format';
import { deriveSlugPreview, formatApiError, isAuthExpiredError } from './utils';

// ---------------------------------------------------------------------------
// Budget & Cap Overview Card
// ---------------------------------------------------------------------------

export interface BudgetOverviewCardProps {
  summary: EventSummaryDto | null;
  loading: boolean;
  onEditEvent: () => void;
  onOpenRepairQueue: () => void;
}

export function BudgetOverviewCard({
  summary,
  loading,
  onEditEvent,
  onOpenRepairQueue,
}: BudgetOverviewCardProps) {
  if (loading && summary === null) {
    return <SkeletonCard lines={6} />;
  }

  if (summary === null) {
    return null;
  }

  const { event, claims, passes, offers, photographers } = summary;
  const inFlightCount =
    claims.pending + claims.dispatching + claims.inflight + claims.unknownOutcome;

  return (
    <section
      className="card sponsor-overview-card"
      aria-labelledby="sponsor-budget-card-title"
    >
      <div className="card-header">
        <div className="stack-sm" style={{ gap: 4 }}>
          <div className="cluster-sm">
            <h2
              id="sponsor-budget-card-title"
              style={{ fontSize: 'var(--text-lg)', fontWeight: 700 }}
            >
              {event.name}
            </h2>
            <StatusBadge status={event.status} />
          </div>
          <div className="sponsor-event-meta">
            <span>
              Sponsor: <strong style={{ color: 'var(--text-primary)' }}>{event.sponsorName}</strong>
            </span>
            <span className="mono">{event.slug}</span>
            <span>
              Price:{' '}
              <strong className="tnum" style={{ color: 'var(--text-primary)' }}>
                {formatShannonsWithCurrency(event.priceShannons, event.currency)}
              </strong>
            </span>
            <span>
              Max fee:{' '}
              <strong className="tnum" style={{ color: 'var(--text-primary)' }}>
                {formatShannonsWithCurrency(event.maxFeeShannons, event.currency)}
              </strong>{' '}
              <span className="tnum">
                ({(event.maxFeeRate / 10).toFixed(1)}% · {event.maxFeeRate}‰)
              </span>
            </span>
          </div>
          {event.sponsorNote ? (
            <p className="text-xs text-muted">{event.sponsorNote}</p>
          ) : null}
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm no-print"
          onClick={onEditEvent}
        >
          <Settings2 size={14} aria-hidden="true" />
          <span>Edit Cap &amp; Settings</span>
        </button>
      </div>

      <div className="card-body">
        <CapMeter
          capShannons={event.capShannons}
          spentShannons={event.spentShannons}
          reservedShannons={event.reservedShannons}
          remainingShannons={summary.remainingShannons}
          currency={event.currency}
          reconciliationInvariantOk={summary.reconciliationInvariantOk}
          label={`Sponsor Budget Cap (${currencyUnitLabel(event.currency)})`}
        />

        <div className="sponsor-metrics-strip">
          <div className="sponsor-mini-stat">
            <span className="sponsor-mini-label">Claims Settled</span>
            <span className="sponsor-mini-value">{claims.succeeded.toLocaleString()}</span>
            <span className="sponsor-mini-sub">
              {claims.delivered.toLocaleString()} downloaded
            </span>
          </div>

          <div className="sponsor-mini-stat">
            <span className="sponsor-mini-label">In-Flight</span>
            <span className="sponsor-mini-value">{inFlightCount.toLocaleString()}</span>
            <span
              className="sponsor-mini-sub"
              style={claims.unknownOutcome > 0 ? { color: 'var(--warning)', fontWeight: 600 } : undefined}
            >
              {claims.unknownOutcome > 0
                ? `${claims.unknownOutcome} needs review (held)`
                : `${claims.pending} queued`}
            </span>
          </div>

          {claims.needsRepair > 0 ? (
            <button
              type="button"
              className="sponsor-mini-stat sponsor-mini-stat-btn"
              onClick={onOpenRepairQueue}
              title="Open Repair Queue tab"
            >
              <span className="sponsor-mini-label" style={{ color: 'var(--warning)' }}>
                Needs Repair
              </span>
              <span className="sponsor-mini-value" style={{ color: 'var(--warning)' }}>
                {claims.needsRepair.toLocaleString()}
              </span>
              <span className="sponsor-mini-sub">
                <Wrench size={11} style={{ display: 'inline', verticalAlign: '-1px' }} aria-hidden="true" />{' '}
                Inspect queue →
              </span>
            </button>
          ) : (
            <div className="sponsor-mini-stat">
              <span className="sponsor-mini-label">Needs Repair</span>
              <span className="sponsor-mini-value">0</span>
              <span className="sponsor-mini-sub">All paid files intact</span>
            </div>
          )}

          <div className="sponsor-mini-stat">
            <span className="sponsor-mini-label">Failed / Released</span>
            <span className="sponsor-mini-value">{claims.failed.toLocaleString()}</span>
            <span className="sponsor-mini-sub">Budget returned to cap</span>
          </div>
        </div>

        <div className="sponsor-event-meta">
          <span className="tnum">
            Passes: <strong style={{ color: 'var(--text-primary)' }}>{passes.total.toLocaleString()}</strong>{' '}
            ({passes.revoked.toLocaleString()} revoked)
          </span>
          <span className="tnum">
            Offers: <strong style={{ color: 'var(--text-primary)' }}>{offers.total.toLocaleString()}</strong>{' '}
            ({offers.staged.toLocaleString()} staged · {offers.claimed.toLocaleString()} claimed)
          </span>
          <span className="tnum">
            Photographers:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{photographers.active}</strong> active
          </span>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Live Sponsor Fiber Node & Reconciler Card
// ---------------------------------------------------------------------------

export interface FiberNodeCardProps {
  node: AdminNodeResponse | null;
  loading: boolean;
  reconciling: boolean;
  onRunReconcile: () => void;
}

export function FiberNodeCard({
  node,
  loading,
  reconciling,
  onRunReconcile,
}: FiberNodeCardProps) {
  if (loading && node === null) {
    return <SkeletonCard lines={6} />;
  }

  return (
    <section
      className="card sponsor-overview-card"
      aria-labelledby="sponsor-fiber-node-title"
    >
      <div className="card-header">
        <div className="cluster-sm">
          <Cpu size={17} style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <h2
            id="sponsor-fiber-node-title"
            style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}
          >
            Sponsor Fiber Node
          </h2>
        </div>

        {node === null ? (
          <span className="badge badge-neutral">Checking…</span>
        ) : node.reachable ? (
          <div className="cluster-sm">
            <span className="badge badge-success">
              <span className="live-dot live-dot-pulse" aria-hidden="true" />
              <span>Reachable</span>
            </span>
            <span className="badge badge-neutral mono">
              {node.network} · v{node.version}
            </span>
          </div>
        ) : (
          <span className="badge badge-danger">
            <span className="badge-dot" aria-hidden="true" />
            <span>Unreachable</span>
          </span>
        )}
      </div>

      <div className="card-body">
        {node === null ? (
          <p className="text-sm text-secondary">Querying live Fiber RPC status…</p>
        ) : node.reachable ? (
          <>
            <div className="sponsor-node-pubkey">
              <div className="stack-sm" style={{ gap: 1, minWidth: 0 }}>
                <span className="sponsor-mini-label">Node Pubkey (masked)</span>
                <span className="mono" style={{ color: 'var(--text-primary)' }}>
                  {node.pubkeyMasked}
                </span>
              </div>
              <CopyButton text={node.pubkeyMasked} label="Copy" size="sm" variant="ghost" />
            </div>

            <div className="sponsor-node-kv-grid">
              <div className="sponsor-mini-stat">
                <span className="sponsor-mini-label">Outbound Liquidity</span>
                <span className="sponsor-mini-value">
                  {formatShannonsWithCurrency(node.localBalanceShannons, node.currency)}
                </span>
                <span className="sponsor-mini-sub">
                  {node.offeredTlcBalanceShannons !== '0'
                    ? `${formatShannonsWithCurrency(node.offeredTlcBalanceShannons, node.currency)} in HTLCs`
                    : 'Ready to pay invoices'}
                </span>
              </div>

              <div className="sponsor-mini-stat">
                <span className="sponsor-mini-label">Inbound Liquidity</span>
                <span className="sponsor-mini-value">
                  {formatShannonsWithCurrency(node.remoteBalanceShannons, node.currency)}
                </span>
                <span className="sponsor-mini-sub">Remote channel balance</span>
              </div>

              <div className="sponsor-mini-stat">
                <span className="sponsor-mini-label">ChannelReady</span>
                <span className="sponsor-mini-value">
                  {node.readyChannelCount} / {node.channelCount}
                </span>
                <span className="sponsor-mini-sub">
                  {node.pendingChannelCount > 0
                    ? `${node.pendingChannelCount} pending open`
                    : 'Active Fiber channels'}
                </span>
              </div>

              <div className="sponsor-mini-stat">
                <span className="sponsor-mini-label">Connected Peers</span>
                <span className="sponsor-mini-value">{node.peerCount}</span>
                <span className="sponsor-mini-sub">
                  {node.network ? `Fiber ${node.network}` : 'Fiber network'}
                </span>
              </div>
            </div>
          </>
        ) : (
          <div className="callout callout-danger" role="alert">
            <AlertTriangle
              size={17}
              style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <div className="stack-sm" style={{ gap: 2 }}>
              <strong style={{ fontSize: 'var(--text-sm)' }}>
                Fiber RPC unreachable ({node.network} / {node.currency})
              </strong>
              <span className="text-xs text-secondary">{node.error}</span>
            </div>
          </div>
        )}

        {node !== null ? (
          <div className="sponsor-reconciler-box">
            <div className="split-header">
              <div className="cluster-sm">
                <Activity size={14} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
                <span style={{ fontWeight: 600, fontSize: 'var(--text-xs)' }}>
                  Payment Reconciler
                </span>
                {node.reconciler.running ? (
                  <span className="badge badge-info">
                    <span className="live-dot live-dot-pulse" aria-hidden="true" />
                    <span>Running</span>
                  </span>
                ) : (
                  <span className="text-xs text-muted">
                    Last run:{' '}
                    <time title={formatDateTime(node.reconciler.lastRunAtMs)}>
                      {formatRelativeTime(node.reconciler.lastRunAtMs)}
                    </time>
                  </span>
                )}
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm no-print"
                onClick={onRunReconcile}
                disabled={reconciling}
              >
                <RefreshCw
                  size={13}
                  className={reconciling ? 'spin-icon' : undefined}
                  aria-hidden="true"
                />
                <span>{reconciling ? 'Reconciling…' : 'Run Reconciler'}</span>
              </button>
            </div>

            <div className="sponsor-reconciler-stats">
              <span>
                Runs: <strong>{node.reconciler.totalRuns.toLocaleString()}</strong>
              </span>
              <span>
                Settled: <strong>{node.reconciler.totalSettled.toLocaleString()}</strong>
              </span>
              <span>
                Recovered: <strong>{node.reconciler.totalRecovered.toLocaleString()}</strong>
              </span>
              {node.reconciler.totalFailed > 0 ? (
                <span>
                  Failed: <strong>{node.reconciler.totalFailed.toLocaleString()}</strong>
                </span>
              ) : null}
              {node.reconciler.totalUnknown > 0 ? (
                <span>
                  Unknown: <strong>{node.reconciler.totalUnknown.toLocaleString()}</strong>
                </span>
              ) : null}
            </div>

            {node.reconciler.lastError ? (
              <div className="callout callout-danger" role="alert" style={{ padding: 'var(--space-3)' }}>
                <AlertCircle
                  size={15}
                  style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span className="text-xs">{node.reconciler.lastError}</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Create / Edit Event Modal
// ---------------------------------------------------------------------------

export interface EventFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  event?: EventAdminDto | null;
  currency?: string;
  onClose: () => void;
  onSaved: (saved: EventAdminDto, mode: 'create' | 'edit') => void;
  onAuthExpired: () => void;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

interface EventFormErrors {
  name?: string;
  slug?: string;
  sponsorName?: string;
  capCkb?: string;
  priceCkb?: string;
  maxFeeCkb?: string;
  maxFeeRate?: string;
}

export function EventFormModal({
  open,
  mode,
  event,
  currency = 'Fibt',
  onClose,
  onSaved,
  onAuthExpired,
}: EventFormModalProps) {
  const toast = useToast();
  const unit = currencyUnitLabel(event?.currency ?? currency);
  const formId = useId();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);
  const [sponsorName, setSponsorName] = useState('');
  const [sponsorNote, setSponsorNote] = useState('');
  const [capCkb, setCapCkb] = useState('');
  const [priceCkb, setPriceCkb] = useState('');
  const [maxFeeCkb, setMaxFeeCkb] = useState('');
  const [maxFeeRate, setMaxFeeRate] = useState('5');
  const [status, setStatus] = useState<EventRowStatus>('active');
  const [auditNote, setAuditNote] = useState('');

  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setTouched({});
    setSubmitted(false);
    setServerError(null);
    setAuditNote('');

    if (mode === 'edit' && event) {
      setName(event.name);
      setSlug(event.slug);
      setSlugManual(true);
      setSponsorName(event.sponsorName);
      setSponsorNote(event.sponsorNote ?? '');
      setCapCkb(formatShannonsToCkb(event.capShannons));
      setPriceCkb(formatShannonsToCkb(event.priceShannons));
      setMaxFeeCkb(formatShannonsToCkb(event.maxFeeShannons));
      setMaxFeeRate(String(event.maxFeeRate));
      setStatus(event.status);
    } else {
      setName('');
      setSlug('');
      setSlugManual(false);
      setSponsorName('');
      setSponsorNote('');
      setCapCkb('500');
      setPriceCkb('1');
      setMaxFeeCkb('0.001');
      setMaxFeeRate('5');
      setStatus('active');
    }
  }, [open, mode, event]);

  const committedShannons = useMemo(() => {
    if (mode !== 'edit' || !event) {
      return 0n;
    }
    try {
      return BigInt(event.reservedShannons) + BigInt(event.spentShannons);
    } catch {
      return 0n;
    }
  }, [mode, event]);

  const effectiveSlug = mode === 'create' && !slugManual ? deriveSlugPreview(name) : slug.trim();

  const validate = (): {
    errors: EventFormErrors;
    capShannons?: string;
    priceShannons?: string;
    maxFeeShannons?: string;
    parsedMaxFeeRate?: number;
  } => {
    const errors: EventFormErrors = {};

    if (name.trim().length === 0) {
      errors.name = 'Enter an event name (e.g. City 10K 2026).';
    }
    if (sponsorName.trim().length === 0) {
      errors.sponsorName = 'Enter the race sponsor display name.';
    }
    if (mode === 'create' && effectiveSlug.length > 0 && !SLUG_RE.test(effectiveSlug)) {
      errors.slug = 'Use lowercase letters, digits, and hyphens only (no leading hyphen).';
    }

    const capParsed = safeParseCkbInput(capCkb, { allowZero: true, label: 'Budget cap' });
    let capShannons: string | undefined;
    if (!capParsed.ok) {
      errors.capCkb = capParsed.error;
    } else if (mode === 'edit' && capParsed.shannons < committedShannons) {
      errors.capCkb = `Cap cannot be lower than already committed (${formatShannonsWithCurrency(committedShannons, event?.currency ?? currency)}).`;
    } else {
      capShannons = capParsed.shannonsString;
    }

    const priceParsed = safeParseCkbInput(priceCkb, { allowZero: false, label: 'Per-claim price' });
    let priceShannons: string | undefined;
    if (!priceParsed.ok) {
      errors.priceCkb = priceParsed.error;
    } else {
      priceShannons = priceParsed.shannonsString;
    }

    let maxFeeShannons: string | undefined;
    if (maxFeeCkb.trim().length > 0) {
      const feeParsed = safeParseCkbInput(maxFeeCkb, {
        allowZero: true,
        label: 'Max routing fee',
      });
      if (!feeParsed.ok) {
        errors.maxFeeCkb = feeParsed.error;
      } else {
        maxFeeShannons = feeParsed.shannonsString;
      }
    }

    let parsedMaxFeeRate: number | undefined;
    if (maxFeeRate.trim().length > 0) {
      const n = Number(maxFeeRate.trim());
      if (!Number.isInteger(n) || n < 0 || n > 1000) {
        errors.maxFeeRate = 'Enter a whole number between 0 and 1000.';
      } else {
        parsedMaxFeeRate = n;
      }
    }

    return { errors, capShannons, priceShannons, maxFeeShannons, parsedMaxFeeRate };
  };

  const validation = validate();
  const showErr = (field: keyof EventFormErrors) =>
    (submitted || touched[field]) && validation.errors[field] ? validation.errors[field] : null;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
    setServerError(null);

    if (
      Object.keys(validation.errors).length > 0 ||
      !validation.capShannons ||
      !validation.priceShannons
    ) {
      return;
    }

    setSaving(true);
    try {
      if (mode === 'create') {
        const res = await createEvent({
          name: name.trim(),
          slug: effectiveSlug.length > 0 ? effectiveSlug : undefined,
          sponsorName: sponsorName.trim(),
          sponsorNote: sponsorNote.trim().length > 0 ? sponsorNote.trim() : null,
          capShannons: validation.capShannons,
          priceShannons: validation.priceShannons,
          maxFeeShannons: validation.maxFeeShannons,
          maxFeeRate: validation.parsedMaxFeeRate,
          status,
        });
        toast.success('Race event created', `${res.event.name} is ready for photographers and passes.`);
        onSaved(res.event, 'create');
        onClose();
      } else if (event) {
        const res = await updateEvent(event.id, {
          name: name.trim(),
          sponsorName: sponsorName.trim(),
          sponsorNote: sponsorNote.trim().length > 0 ? sponsorNote.trim() : null,
          capShannons: validation.capShannons,
          priceShannons: validation.priceShannons,
          maxFeeShannons: validation.maxFeeShannons,
          maxFeeRate: validation.parsedMaxFeeRate,
          status,
          note: auditNote.trim().length > 0 ? auditNote.trim() : undefined,
        });
        toast.success('Event settings saved', `Updated ${res.event.name}.`);
        onSaved(res.event, 'edit');
        onClose();
      }
    } catch (err) {
      if (isAuthExpiredError(err)) {
        onClose();
        onAuthExpired();
        return;
      }
      setServerError(formatApiError(err, 'Unable to save event settings.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={mode === 'create' ? 'Create Race Event' : 'Edit Cap & Event Settings'}
      description={
        mode === 'create'
          ? `Configure sponsor identity, exact ${unit} cap ceiling, and per-photo Fiber payout limits.`
          : `Adjust budget cap, fee ceilings, or active status. Cap changes append a cap_updated ledger entry.`
      }
      footer={
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            disabled={saving}
          >
            {saving
              ? 'Saving…'
              : mode === 'create'
                ? 'Create Event'
                : 'Save Changes'}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="sponsor-form stack"
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
      >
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

        <div className="sponsor-form-grid">
          <div className="field">
            <label htmlFor={`${formId}-name`} className="field-label">
              Event Name
            </label>
            <input
              id={`${formId}-name`}
              type="text"
              className="input"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, name: true }))}
              aria-invalid={showErr('name') ? 'true' : 'false'}
              aria-describedby={showErr('name') ? `${formId}-name-err` : undefined}
              placeholder="City 10K 2026"
            />
            {showErr('name') ? (
              <div id={`${formId}-name-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('name')}</span>
              </div>
            ) : null}
          </div>

          {mode === 'create' ? (
            <div className="field">
              <div className="split-header">
                <label htmlFor={`${formId}-slug`} className="field-label">
                  URL Slug
                </label>
                {slugManual ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ minHeight: 22, padding: '0 6px' }}
                    onClick={() => {
                      setSlugManual(false);
                      setSlug('');
                    }}
                  >
                    Auto-derive
                  </button>
                ) : null}
              </div>
              <span id={`${formId}-slug-hint`} className="field-hint">
                Lowercase letters, numbers, and hyphens (auto-derived if blank).
              </span>
              <input
                id={`${formId}-slug`}
                type="text"
                className="input mono"
                value={slugManual ? slug : effectiveSlug}
                onChange={(e) => {
                  setSlugManual(true);
                  setSlug(e.target.value);
                }}
                onBlur={() => setTouched((t) => ({ ...t, slug: true }))}
                aria-invalid={showErr('slug') ? 'true' : 'false'}
                aria-describedby={
                  showErr('slug') ? `${formId}-slug-hint ${formId}-slug-err` : `${formId}-slug-hint`
                }
                placeholder="city-10k-2026"
              />
              {showErr('slug') ? (
                <div id={`${formId}-slug-err`} className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{showErr('slug')}</span>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="field">
              <label htmlFor={`${formId}-status`} className="field-label">
                Event Status
              </label>
              <span className="field-hint">
                Paused or closed events stop accepting new runner claims.
              </span>
              <select
                id={`${formId}-status`}
                className="select"
                value={status}
                onChange={(e) => setStatus(e.target.value as EventRowStatus)}
              >
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="closed">Closed</option>
              </select>
            </div>
          )}

          <div className="field">
            <label htmlFor={`${formId}-sponsor`} className="field-label">
              Sponsor Name
            </label>
            <input
              id={`${formId}-sponsor`}
              type="text"
              className="input"
              required
              value={sponsorName}
              onChange={(e) => setSponsorName(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, sponsorName: true }))}
              aria-invalid={showErr('sponsorName') ? 'true' : 'false'}
              aria-describedby={showErr('sponsorName') ? `${formId}-sponsor-err` : undefined}
              placeholder="Acme Running Club"
            />
            {showErr('sponsorName') ? (
              <div id={`${formId}-sponsor-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('sponsorName')}</span>
              </div>
            ) : null}
          </div>

          {mode === 'create' ? (
            <div className="field">
              <label htmlFor={`${formId}-status-create`} className="field-label">
                Initial Status
              </label>
              <select
                id={`${formId}-status-create`}
                className="select"
                value={status}
                onChange={(e) => setStatus(e.target.value as EventRowStatus)}
              >
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </div>
          ) : null}

          <div className="field sponsor-form-span-2">
            <label htmlFor={`${formId}-note`} className="field-label">
              Sponsor Note (Optional)
            </label>
            <span className="field-hint">
              Shown to runners on their photo claim card (e.g., congratulations message).
            </span>
            <input
              id={`${formId}-note`}
              type="text"
              className="input"
              value={sponsorNote}
              onChange={(e) => setSponsorNote(e.target.value)}
              placeholder="Congrats on finishing — your race photo is on us!"
            />
          </div>

          <div className="field">
            <label htmlFor={`${formId}-cap`} className="field-label">
              Total Budget Cap ({unit})
            </label>
            <span id={`${formId}-cap-hint`} className="field-hint">
              {mode === 'edit' && event
                ? `Minimum committed floor: ${formatShannonsWithCurrency(committedShannons, event.currency)}`
                : `Exact decimal ${unit} (up to 8 decimals, BigInt shannons).`}
            </span>
            <input
              id={`${formId}-cap`}
              type="text"
              inputMode="decimal"
              className="input mono tnum"
              required
              value={capCkb}
              onChange={(e) => setCapCkb(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, capCkb: true }))}
              aria-invalid={showErr('capCkb') ? 'true' : 'false'}
              aria-describedby={
                showErr('capCkb') ? `${formId}-cap-hint ${formId}-cap-err` : `${formId}-cap-hint`
              }
              placeholder="500"
            />
            {showErr('capCkb') ? (
              <div id={`${formId}-cap-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('capCkb')}</span>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${formId}-price`} className="field-label">
              Per-Claim Photo Price ({unit})
            </label>
            <span id={`${formId}-price-hint`} className="field-hint">
              Staged photographer invoices must match this exact price.
            </span>
            <input
              id={`${formId}-price`}
              type="text"
              inputMode="decimal"
              className="input mono tnum"
              required
              value={priceCkb}
              onChange={(e) => setPriceCkb(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, priceCkb: true }))}
              aria-invalid={showErr('priceCkb') ? 'true' : 'false'}
              aria-describedby={
                showErr('priceCkb')
                  ? `${formId}-price-hint ${formId}-price-err`
                  : `${formId}-price-hint`
              }
              placeholder="1"
            />
            {showErr('priceCkb') ? (
              <div id={`${formId}-price-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('priceCkb')}</span>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${formId}-fee`} className="field-label">
              Max Routing Fee Ceiling ({unit})
            </label>
            <span id={`${formId}-fee-hint`} className="field-hint">
              Reserved alongside photo price; unused fee is refunded on settle.
            </span>
            <input
              id={`${formId}-fee`}
              type="text"
              inputMode="decimal"
              className="input mono tnum"
              value={maxFeeCkb}
              onChange={(e) => setMaxFeeCkb(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, maxFeeCkb: true }))}
              aria-invalid={showErr('maxFeeCkb') ? 'true' : 'false'}
              aria-describedby={
                showErr('maxFeeCkb') ? `${formId}-fee-hint ${formId}-fee-err` : `${formId}-fee-hint`
              }
              placeholder="0.001"
            />
            {showErr('maxFeeCkb') ? (
              <div id={`${formId}-fee-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('maxFeeCkb')}</span>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${formId}-feerate`} className="field-label">
              Max Fee Rate (‰ · parts per thousand)
            </label>
            <span id={`${formId}-feerate-hint`} className="field-hint">
              Whole integer 0–1000 passed to Fiber send_payment.max_fee_rate (e.g. 5 = 0.5%).
            </span>
            <input
              id={`${formId}-feerate`}
              type="number"
              min={0}
              max={1000}
              step={1}
              className="input mono tnum"
              value={maxFeeRate}
              onChange={(e) => setMaxFeeRate(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, maxFeeRate: true }))}
              aria-invalid={showErr('maxFeeRate') ? 'true' : 'false'}
              aria-describedby={
                showErr('maxFeeRate')
                  ? `${formId}-feerate-hint ${formId}-feerate-err`
                  : `${formId}-feerate-hint`
              }
            />
            {showErr('maxFeeRate') ? (
              <div id={`${formId}-feerate-err`} className="sponsor-field-error">
                <AlertCircle size={13} aria-hidden="true" />
                <span>{showErr('maxFeeRate')}</span>
              </div>
            ) : null}
          </div>

          {mode === 'edit' ? (
            <div className="field sponsor-form-span-2">
              <label htmlFor={`${formId}-audit`} className="field-label">
                Ledger Audit Note (Optional)
              </label>
              <span className="field-hint">
                Recorded on the cap_updated ledger entry if the budget cap changes.
              </span>
              <input
                id={`${formId}-audit`}
                type="text"
                className="input"
                value={auditNote}
                onChange={(e) => setAuditNote(e.target.value)}
                placeholder="Increased race-day cap after 500th finisher"
              />
            </div>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
