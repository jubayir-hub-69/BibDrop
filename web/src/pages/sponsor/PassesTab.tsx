import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Download,
  Link2,
  Plus,
  Printer,
  QrCode as QrCodeIcon,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Ticket,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  assignPassOffers,
  batchCreatePasses,
  getPassOffers,
  listOffers,
  listPasses,
  reissuePass,
  revokePass,
} from '../../api/admin-api';
import type {
  AdminPageResult,
  EventAdminDto,
  MintedPassDto,
  OfferAdminDto,
  PassAdminDto,
  PassFilterStatus,
} from '../../api/types';
import { BrandMark } from '../../components/BrandMark';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { Modal } from '../../components/Modal';
import { Pagination } from '../../components/Pagination';
import { QrCode } from '../../components/QrCode';
import { SkeletonTableRows } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { formatCountdown, formatDateTime } from '../../lib/format';
import {
  buildPassesCsv,
  downloadCsvFile,
  formatApiError,
  isAuthExpiredError,
  maskClaimUrl,
  parseExplicitPassesInput,
  useDebouncedValue,
} from './utils';

const PASSES_PAGE_SIZE = 25;

export interface IssuedPassBatch {
  source: 'batch' | 'reissue';
  eventName: string;
  eventSlug: string;
  sponsorName: string;
  passes: MintedPassDto[];
  linkedOfferCount: number;
  issuedAtMs: number;
}

const EXPIRY_PRESETS = [
  { label: '24 hours', seconds: 24 * 3600 },
  { label: '7 days (Recommended)', seconds: 7 * 24 * 3600 },
  { label: '14 days', seconds: 14 * 24 * 3600 },
  { label: '30 days', seconds: 30 * 24 * 3600 },
  { label: '90 days', seconds: 90 * 24 * 3600 },
] as const;

// ---------------------------------------------------------------------------
// Dedicated Multi-Page Print-Only QR Sheet (Mounted outside <dialog>)
// ---------------------------------------------------------------------------

export interface QrPrintSheetProps {
  batch: IssuedPassBatch;
  printPage: number;
  printBatchSize: number;
}

export function QrPrintSheet({ batch, printPage, printBatchSize }: QrPrintSheetProps) {
  const startIdx = (printPage - 1) * printBatchSize;
  const visiblePasses = batch.passes.slice(startIdx, startIdx + printBatchSize);
  const rangeStart = batch.passes.length === 0 ? 0 : startIdx + 1;
  const rangeEnd = Math.min(batch.passes.length, startIdx + visiblePasses.length);

  return (
    <section className="sponsor-print-only" aria-hidden="true">
      <div className="sponsor-print-header">
        <div>
          <strong style={{ fontSize: '14pt', display: 'block' }}>{batch.eventName}</strong>
          <span style={{ fontSize: '9pt' }}>
            Sponsored by {batch.sponsorName} · Runner Photo Claim Passes
          </span>
        </div>
        <div style={{ textAlign: 'right', fontSize: '9pt' }}>
          <div className="tnum">
            Cards {rangeStart}–{rangeEnd} of {batch.passes.length}
          </div>
          <div>Issued {formatDateTime(batch.issuedAtMs)}</div>
        </div>
      </div>

      <div className="qr-print-grid">
        {visiblePasses.map((pass) => (
          <article key={pass.id} className="qr-print-card">
            <div style={{ fontSize: '8.5pt', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {batch.eventName}
            </div>
            <div>
              <div className="sponsor-qr-card-bib">Bib #{pass.bibNumber}</div>
              {pass.runnerLabel ? (
                <div className="sponsor-qr-card-label">{pass.runnerLabel}</div>
              ) : null}
            </div>
            <QrCode
              value={pass.claimUrl}
              size={140}
              label={`Claim QR pass for Bib ${pass.bibNumber}`}
            />
            <div style={{ fontSize: '8pt', lineHeight: 1.35 }}>
              Scan to unlock your sponsored race photo. Single-use private pass — keep confidential.
            </div>
            <div style={{ fontSize: '7.5pt' }}>Valid until {formatDateTime(pass.expiresAtMs)}</div>
          </article>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// One-Time Issued Passes & Printable QR Sheet Modal
// ---------------------------------------------------------------------------

export interface IssuedPassesQrModalProps {
  open: boolean;
  batch: IssuedPassBatch | null;
  printPage: number;
  printBatchSize: number;
  onPrintPageChange: (nextPage: number) => void;
  onPrintBatchSizeChange: (nextSize: number) => void;
  onClose: () => void;
}

export function IssuedPassesQrModal({
  open,
  batch,
  printPage,
  printBatchSize,
  onPrintPageChange,
  onPrintBatchSizeChange,
  onClose,
}: IssuedPassesQrModalProps) {
  const toast = useToast();

  if (!batch) {
    return null;
  }

  const total = batch.passes.length;
  const totalPages = Math.max(1, Math.ceil(total / printBatchSize));
  const safePage = Math.min(printPage, totalPages);
  const startIdx = (safePage - 1) * printBatchSize;
  const visiblePasses = batch.passes.slice(startIdx, startIdx + printBatchSize);
  const rangeStart = total === 0 ? 0 : startIdx + 1;
  const rangeEnd = Math.min(total, startIdx + visiblePasses.length);

  const handleDownloadCsv = () => {
    const csv = buildPassesCsv(batch.passes);
    const filename = `passes-${batch.eventSlug}-${total}.csv`;
    downloadCsvFile(filename, csv);
    toast.success(
      'Pass links CSV downloaded',
      `Exported all ${total.toLocaleString()} pass links safely (${filename}).`,
    );
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      dismissOnBackdrop={false}
      title={
        batch.source === 'reissue'
          ? `Reissued Pass · Bib #${batch.passes[0]?.bibNumber ?? ''}`
          : `Issued ${total.toLocaleString()} Runner ${total === 1 ? 'Pass' : 'Passes'}`
      }
      description={
        batch.linkedOfferCount > 0
          ? `${batch.linkedOfferCount.toLocaleString()} staged photo ${batch.linkedOfferCount === 1 ? 'offer' : 'offers'} linked automatically.`
          : 'Export the full CSV or print QR pass sheets now.'
      }
      footer={
        <div className="split-header" style={{ width: '100%' }}>
          <span className="text-xs text-muted">
            Tokens remain in memory only until you reload or sign out.
          </span>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <div className="stack">
        <div className="callout callout-warning" role="alert">
          <AlertTriangle
            size={18}
            style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
            aria-hidden="true"
          />
          <div className="stack-sm" style={{ gap: 2 }}>
            <strong style={{ fontSize: 'var(--text-sm)' }}>
              Private pass tokens are shown ONCE and never stored in plaintext.
            </strong>
            <p className="text-xs text-secondary" style={{ lineHeight: 1.5 }}>
              The server stores only SHA-256 hashes of these pass tokens. Download the full CSV or
              print QR pass sheets now. If a pass is ever lost later, use <strong>Reissue</strong>{' '}
              to rotate it.
            </p>
          </div>
        </div>

        <div className="sponsor-toolbar">
          <div className="cluster-sm">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleDownloadCsv}>
              <Download size={14} aria-hidden="true" />
              <span>Download Pass Links CSV ({total.toLocaleString()})</span>
            </button>

            <button type="button" className="btn btn-secondary btn-sm" onClick={handlePrint}>
              <Printer size={14} aria-hidden="true" />
              <span>
                Print QR Sheet ({rangeStart}–{rangeEnd})
              </span>
            </button>
          </div>

          {total > 12 ? (
            <div className="cluster-sm">
              <label htmlFor="qr-batch-size" className="text-xs text-muted">
                QR per sheet:
              </label>
              <select
                id="qr-batch-size"
                className="select"
                style={{ width: 'auto', minHeight: 34, paddingBlock: 4 }}
                value={printBatchSize}
                onChange={(e) => {
                  onPrintBatchSizeChange(Number(e.target.value));
                  onPrintPageChange(1);
                }}
              >
                <option value={12}>12 cards</option>
                <option value={24}>24 cards</option>
                <option value={48}>48 cards</option>
              </select>
            </div>
          ) : null}
        </div>

        {total > printBatchSize ? (
          <div className="callout callout-info" style={{ padding: 'var(--space-3)' }}>
            <QrCodeIcon
              size={16}
              style={{ color: 'var(--info)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <span className="text-xs text-secondary">
              Rendering QR cards in smooth batches of {printBatchSize} (showing{' '}
              <strong className="tnum">
                {rangeStart}–{rangeEnd}
              </strong>{' '}
              of <strong className="tnum">{total.toLocaleString()}</strong>) so large batches stay
              responsive. CSV export always includes all{' '}
              <strong className="tnum">{total.toLocaleString()}</strong> links instantly.
            </span>
          </div>
        ) : null}

        <div className="qr-print-grid">
          {visiblePasses.map((pass, idx) => (
            <article
              key={pass.id}
              className={`qr-print-card${idx >= 6 ? ' sponsor-deferred-card' : ''}`}
            >
              <div>
                <div
                  className="cluster-sm"
                  style={{ justifyContent: 'center', marginBottom: 4, gap: 6 }}
                >
                  <BrandMark size={18} />
                  <span className="text-xs text-muted" style={{ fontWeight: 700 }}>
                    BibDrop
                  </span>
                </div>
                <div className="sponsor-qr-card-bib">Bib #{pass.bibNumber}</div>
                {pass.runnerLabel ? (
                  <div className="sponsor-qr-card-label">{pass.runnerLabel}</div>
                ) : null}
              </div>

              <QrCode
                value={pass.claimUrl}
                size={136}
                label={`Claim QR for Bib ${pass.bibNumber}`}
              />

              <span className="sponsor-qr-link-mask" title="Raw token hidden on screen">
                {maskClaimUrl(pass.claimUrl)}
              </span>

              <div className="cluster-sm">
                <CopyButton
                  text={pass.claimUrl}
                  label="Copy Link"
                  copiedLabel="Copied Link"
                  size="sm"
                />
              </div>

              <span className="text-xs text-muted tnum">
                Expires {formatDateTime(pass.expiresAtMs)}
              </span>
            </article>
          ))}
        </div>

        {totalPages > 1 ? (
          <Pagination
            page={safePage}
            totalPages={totalPages}
            total={total}
            pageSize={printBatchSize}
            onPageChange={onPrintPageChange}
            itemLabel="QR passes"
          />
        ) : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Batch Pass Generator Modal (Range 1–2,000 + Explicit Multi-line List)
// ---------------------------------------------------------------------------

interface BatchPassGeneratorModalProps {
  open: boolean;
  event: EventAdminDto;
  onClose: () => void;
  onMinted: (batch: IssuedPassBatch) => void;
  onAuthExpired: () => void;
}

function BatchPassGeneratorModal({
  open,
  event,
  onClose,
  onMinted,
  onAuthExpired,
}: BatchPassGeneratorModalProps) {
  const toast = useToast();
  const formId = useId();

  const [mode, setMode] = useState<'range' | 'explicit'>('range');
  const [startBib, setStartBib] = useState('1001');
  const [count, setCount] = useState('24');
  const [prefix, setPrefix] = useState('');
  const [padWidth, setPadWidth] = useState('');
  const [runnerLabelPrefix, setRunnerLabelPrefix] = useState('Runner');
  const [explicitText, setExplicitText] = useState('1001, Alice Chen\n1002, Marcus Vance');
  const [expiresInSeconds, setExpiresInSeconds] = useState<number>(7 * 24 * 3600);
  const [autoLinkOffers, setAutoLinkOffers] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (open) {
      setServerError(null);
      setSubmitted(false);
    }
  }, [open]);

  const parsedExplicit = useMemo(
    () => (mode === 'explicit' ? parseExplicitPassesInput(explicitText) : { items: [], errors: [] }),
    [mode, explicitText],
  );

  const rangeValidation = useMemo(() => {
    const startNum = Number(startBib.trim());
    const countNum = Number(count.trim());
    const padNum = padWidth.trim() === '' ? undefined : Number(padWidth.trim());
    const errors: Record<string, string> = {};

    if (!Number.isInteger(startNum) || startNum < 0 || startNum > 1_000_000_000) {
      errors.startBib = 'Enter a whole starting bib number (0 or higher).';
    }
    if (!Number.isInteger(countNum) || countNum < 1 || countNum > 2000) {
      errors.count = 'Generate between 1 and 2,000 passes per batch.';
    }
    if (prefix.length > 16 || !/^[A-Za-z0-9-]*$/.test(prefix)) {
      errors.prefix = 'Prefix may contain only letters, digits, and hyphens (max 16 chars).';
    }
    if (padNum !== undefined && (!Number.isInteger(padNum) || padNum < 1 || padNum > 16)) {
      errors.padWidth = 'Pad width must be an integer between 1 and 16.';
    }

    let preview: string | null = null;
    if (!errors.startBib && !errors.count && !errors.prefix && !errors.padWidth) {
      const fmt = (n: number) => {
        const s = String(n);
        return `${prefix}${padNum !== undefined ? s.padStart(padNum, '0') : s}`;
      };
      const first = fmt(startNum);
      const last = fmt(startNum + countNum - 1);
      preview =
        countNum === 1
          ? `1 pass: ${first}`
          : `${countNum.toLocaleString()} passes: ${first} → ${last}`;
    }

    return { startNum, countNum, padNum, errors, preview };
  }, [startBib, count, prefix, padWidth]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
    setServerError(null);

    if (mode === 'range') {
      if (Object.keys(rangeValidation.errors).length > 0) {
        return;
      }
    } else {
      if (parsedExplicit.errors.length > 0 || parsedExplicit.items.length === 0) {
        return;
      }
    }

    setSubmitting(true);
    try {
      const res =
        mode === 'range'
          ? await batchCreatePasses(event.id, {
              startBib: rangeValidation.startNum,
              count: rangeValidation.countNum,
              prefix: prefix.length > 0 ? prefix : undefined,
              padWidth: rangeValidation.padNum,
              runnerLabelPrefix:
                runnerLabelPrefix.trim().length > 0 ? runnerLabelPrefix.trim() : undefined,
              expiresInSeconds,
              autoLinkOffers,
            })
          : await batchCreatePasses(event.id, {
              passes: parsedExplicit.items,
              defaultExpiresInSeconds: expiresInSeconds,
              autoLinkOffers,
            });

      toast.success(
        `Generated ${res.passes.length.toLocaleString()} runner passes`,
        res.linkedOfferCount > 0
          ? `Auto-linked ${res.linkedOfferCount.toLocaleString()} matching offers.`
          : 'Export CSV or print QR sheets from the dialog.',
      );

      onMinted({
        source: 'batch',
        eventName: event.name,
        eventSlug: event.slug,
        sponsorName: event.sponsorName,
        passes: res.passes,
        linkedOfferCount: res.linkedOfferCount,
        issuedAtMs: Date.now(),
      });
      onClose();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        onClose();
        onAuthExpired();
        return;
      }
      setServerError(formatApiError(err, 'Failed to generate runner passes.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Generate Runner Passes (1–2,000)"
      description="Mint cryptographically random single-use pass tokens in one atomic database transaction."
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={submitting}>
            <Sparkles size={15} aria-hidden="true" />
            <span>
              {submitting
                ? 'Minting passes…'
                : mode === 'range'
                  ? `Generate ${Number.isInteger(rangeValidation.countNum) && rangeValidation.countNum > 0 ? rangeValidation.countNum.toLocaleString() : ''} Passes`
                  : `Generate ${parsedExplicit.items.length > 0 ? parsedExplicit.items.length.toLocaleString() : ''} Passes`}
            </span>
          </button>
        </>
      }
    >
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

        <div className="split-header">
          <div className="sponsor-segmented" role="group" aria-label="Generation mode">
            <button
              type="button"
              className="sponsor-segmented-btn"
              aria-pressed={mode === 'range'}
              onClick={() => setMode('range')}
            >
              Numeric Bib Range (1–2,000)
            </button>
            <button
              type="button"
              className="sponsor-segmented-btn"
              aria-pressed={mode === 'explicit'}
              onClick={() => setMode('explicit')}
            >
              Explicit Bib List
            </button>
          </div>

          {mode === 'range' && rangeValidation.preview ? (
            <span className="badge badge-info mono">{rangeValidation.preview}</span>
          ) : null}
          {mode === 'explicit' ? (
            <span className="badge badge-info tnum">
              {parsedExplicit.items.length.toLocaleString()} parsed{' '}
              {parsedExplicit.items.length === 1 ? 'row' : 'rows'}
            </span>
          ) : null}
        </div>

        {mode === 'range' ? (
          <div className="sponsor-form-grid">
            <div className="field">
              <label htmlFor={`${formId}-start`} className="field-label">
                Start Bib Number
              </label>
              <input
                id={`${formId}-start`}
                type="number"
                min={0}
                step={1}
                required
                className="input mono tnum"
                value={startBib}
                onChange={(e) => setStartBib(e.target.value)}
                aria-invalid={submitted && rangeValidation.errors.startBib ? 'true' : 'false'}
                aria-describedby={
                  submitted && rangeValidation.errors.startBib ? `${formId}-start-err` : undefined
                }
              />
              {submitted && rangeValidation.errors.startBib ? (
                <div id={`${formId}-start-err`} className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{rangeValidation.errors.startBib}</span>
                </div>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={`${formId}-count`} className="field-label">
                Count (1–2,000)
              </label>
              <input
                id={`${formId}-count`}
                type="number"
                min={1}
                max={2000}
                step={1}
                required
                className="input mono tnum"
                value={count}
                onChange={(e) => setCount(e.target.value)}
                aria-invalid={submitted && rangeValidation.errors.count ? 'true' : 'false'}
                aria-describedby={
                  submitted && rangeValidation.errors.count ? `${formId}-count-err` : undefined
                }
              />
              {submitted && rangeValidation.errors.count ? (
                <div id={`${formId}-count-err`} className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{rangeValidation.errors.count}</span>
                </div>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={`${formId}-prefix`} className="field-label">
                Bib Prefix (Optional)
              </label>
              <span className="field-hint">Letters, digits, or hyphens (e.g. &ldquo;A-&rdquo;).</span>
              <input
                id={`${formId}-prefix`}
                type="text"
                maxLength={16}
                className="input mono"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="Optional prefix"
              />
              {submitted && rangeValidation.errors.prefix ? (
                <div className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{rangeValidation.errors.prefix}</span>
                </div>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={`${formId}-pad`} className="field-label">
                Zero-Pad Width (Optional)
              </label>
              <span className="field-hint">e.g. 4 turns 42 into 0042.</span>
              <input
                id={`${formId}-pad`}
                type="number"
                min={1}
                max={16}
                step={1}
                className="input mono tnum"
                value={padWidth}
                onChange={(e) => setPadWidth(e.target.value)}
                placeholder="No padding"
              />
              {submitted && rangeValidation.errors.padWidth ? (
                <div className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{rangeValidation.errors.padWidth}</span>
                </div>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={`${formId}-label-prefix`} className="field-label">
                Runner Label Prefix (Optional)
              </label>
              <span className="field-hint">e.g. &ldquo;Runner&rdquo; → &ldquo;Runner 1001&rdquo;.</span>
              <input
                id={`${formId}-label-prefix`}
                type="text"
                maxLength={100}
                className="input"
                value={runnerLabelPrefix}
                onChange={(e) => setRunnerLabelPrefix(e.target.value)}
                placeholder="Runner"
              />
            </div>

            <div className="field">
              <label htmlFor={`${formId}-ttl-range`} className="field-label">
                Pass Validity Window
              </label>
              <span className="field-hint">Expired passes cannot open new claim sessions.</span>
              <select
                id={`${formId}-ttl-range`}
                className="select"
                value={expiresInSeconds}
                onChange={(e) => setExpiresInSeconds(Number(e.target.value))}
              >
                {EXPIRY_PRESETS.map((preset) => (
                  <option key={preset.seconds} value={preset.seconds}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : (
          <div className="stack">
            <div className="field">
              <label htmlFor={`${formId}-explicit`} className="field-label">
                Bib &amp; Runner List (one per line: <code className="mono">bib,label</code>)
              </label>
              <span className="field-hint">
                Comma- or tab-separated. Label is optional. Up to 2,000 passes per batch.
              </span>
              <textarea
                id={`${formId}-explicit`}
                className="textarea mono"
                rows={7}
                value={explicitText}
                onChange={(e) => setExplicitText(e.target.value)}
                placeholder={'1001, Alice Chen\n1002, Marcus Vance\n1003'}
                aria-invalid={
                  submitted && (parsedExplicit.errors.length > 0 || parsedExplicit.items.length === 0)
                    ? 'true'
                    : 'false'
                }
              />
              {submitted && parsedExplicit.items.length === 0 && parsedExplicit.errors.length === 0 ? (
                <div className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>Enter at least one bib number.</span>
                </div>
              ) : null}
              {parsedExplicit.errors.length > 0 ? (
                <div className="sponsor-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>
                    {parsedExplicit.errors.slice(0, 3).join(' ')}
                    {parsedExplicit.errors.length > 3
                      ? ` (+${parsedExplicit.errors.length - 3} more)`
                      : ''}
                  </span>
                </div>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={`${formId}-ttl-explicit`} className="field-label">
                Default Pass Validity Window
              </label>
              <select
                id={`${formId}-ttl-explicit`}
                className="select"
                value={expiresInSeconds}
                onChange={(e) => setExpiresInSeconds(Number(e.target.value))}
              >
                {EXPIRY_PRESETS.map((preset) => (
                  <option key={preset.seconds} value={preset.seconds}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <label className="sponsor-checkbox-row">
          <input
            type="checkbox"
            checked={autoLinkOffers}
            onChange={(e) => setAutoLinkOffers(e.target.checked)}
          />
          <div className="stack-sm" style={{ gap: 2 }}>
            <strong style={{ fontSize: 'var(--text-sm)' }}>
              Auto-link staged photo offers matching bib numbers
            </strong>
            <span className="text-xs text-secondary">
              Automatically links any staged offer whose <code className="mono">photoCode</code>{' '}
              matches <code className="mono">&lt;bib&gt;</code> or{' '}
              <code className="mono">&lt;bib&gt;-*</code> in O(N + M).
            </span>
          </div>
        </label>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Assign Offers Modal
// ---------------------------------------------------------------------------

interface AssignOffersModalProps {
  pass: PassAdminDto | null;
  eventId: string;
  onClose: () => void;
  onAssigned: () => void;
  onAuthExpired: () => void;
}

function AssignOffersModal({
  pass,
  eventId,
  onClose,
  onAssigned,
  onAuthExpired,
}: AssignOffersModalProps) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const [offers, setOffers] = useState<OfferAdminDto[]>([]);
  const [assignedOffers, setAssignedOffers] = useState<OfferAdminDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingAssigned, setLoadingAssigned] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pass) {
      return;
    }
    const controller = new AbortController();
    setSearch(pass.bibNumber);
    setSelectedIds(new Set());
    setAssignedOffers([]);
    setLoadingAssigned(true);
    setError(null);

    getPassOffers(pass.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAssignedOffers(res.offers);
          setSelectedIds(new Set(res.offers.map((o) => o.id)));
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onClose();
          onAuthExpired();
          return;
        }
        setError(formatApiError(err, 'Unable to load currently assigned offers.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingAssigned(false);
        }
      });

    return () => controller.abort();
  }, [pass, onClose, onAuthExpired]);

  useEffect(() => {
    if (!pass) {
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    listOffers(
      eventId,
      {
        status: 'staged',
        search: debouncedSearch.trim() || undefined,
        limit: 100,
      },
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          const merged = new Map<string, OfferAdminDto>();
          for (const existing of assignedOffers) {
            merged.set(existing.id, existing);
          }
          for (const fetched of res.items) {
            merged.set(fetched.id, fetched);
          }
          setOffers(Array.from(merged.values()));
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onClose();
          onAuthExpired();
          return;
        }
        setError(formatApiError(err, 'Unable to load staged offers.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [pass, eventId, debouncedSearch, assignedOffers, onClose, onAuthExpired]);

  const toggleOffer = (offerId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) {
        next.delete(offerId);
      } else if (next.size < 200) {
        next.add(offerId);
      }
      return next;
    });
  };

  const selectMatchingBib = () => {
    if (!pass) {
      return;
    }
    const prefix = `${pass.bibNumber}-`.toLowerCase();
    const exact = pass.bibNumber.toLowerCase();
    const next = new Set(selectedIds);
    for (const offer of offers) {
      const code = offer.photoCode.toLowerCase();
      if (code === exact || code.startsWith(prefix)) {
        next.add(offer.id);
      }
    }
    setSelectedIds(next);
  };

  const handleSave = async () => {
    if (!pass) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await assignPassOffers(pass.id, Array.from(selectedIds));
      toast.success(
        `Updated offers for Bib #${pass.bibNumber}`,
        `${res.offers.length} ${res.offers.length === 1 ? 'offer' : 'offers'} now assigned to this pass.`,
      );
      onAssigned();
      onClose();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        onClose();
        onAuthExpired();
        return;
      }
      setError(formatApiError(err, 'Unable to update pass offer assignments.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={pass !== null}
      onClose={onClose}
      size="md"
      title={pass ? `Assign Staged Offers · Bib #${pass.bibNumber}` : 'Assign Staged Offers'}
      description="Currently assigned offers are pre-selected below. Adjust selections and save to update which offers this runner can claim."
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving || loadingAssigned}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {saving ? 'Saving…' : `Save ${selectedIds.size} Selected`}
          </button>
        </>
      }
    >
      <div className="stack">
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

        <div className="sponsor-toolbar">
          <div className="sponsor-search-wrap" style={{ maxWidth: 'none' }}>
            <Search size={15} className="sponsor-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter staged offers by photo code or title…"
              aria-label="Filter staged offers"
            />
          </div>

          <div className="cluster-sm">
            {search.trim().length > 0 ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSearch('')}
              >
                Show all
              </button>
            ) : null}
            {pass ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={selectMatchingBib}
                disabled={loading || offers.length === 0}
              >
                Match Bib #{pass.bibNumber}
              </button>
            ) : null}
          </div>
        </div>

        <div className="split-header text-xs text-muted">
          <span className="tnum">{selectedIds.size} selected (max 200)</span>
          {selectedIds.size > 0 ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minHeight: 24 }}
              onClick={() => setSelectedIds(new Set())}
            >
              Clear selection
            </button>
          ) : null}
        </div>

        {loading ? (
          <p className="text-sm text-secondary">Loading staged offers…</p>
        ) : offers.length === 0 ? (
          <EmptyState
            title="No matching staged offers"
            description="Photographers can stage photos from the Seller Gallery, or try clearing the search box to see all staged offers."
          />
        ) : (
          <div className="sponsor-offer-pick-list" role="group" aria-label="Staged photo offers">
            {offers.map((offer) => {
              const checked = selectedIds.has(offer.id);
              return (
                <label
                  key={offer.id}
                  className="sponsor-offer-pick-item"
                  data-selected={checked ? 'true' : 'false'}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOffer(offer.id)}
                  />
                  <div className="sponsor-cell-stack" style={{ flex: 1 }}>
                    <span className="sponsor-cell-primary mono">
                      {offer.photoCode}
                      {offer.title ? ` · ${offer.title}` : ''}
                    </span>
                    <span className="sponsor-cell-sub mono">
                      {offer.id} · {offer.width}×{offer.height}
                    </span>
                  </div>
                  <StatusBadge status={offer.status} />
                </label>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tab 2: Passes & Printable QR Sheet
// ---------------------------------------------------------------------------

export interface PassesTabProps {
  event: EventAdminDto;
  refreshNonce: number;
  lastIssuedBatch: IssuedPassBatch | null;
  onIssuedPasses: (batch: IssuedPassBatch) => void;
  onReopenQrSheet: () => void;
  onPassesLoaded?: (items: readonly PassAdminDto[]) => void;
  onDataMutated: () => void;
  onAuthExpired: () => void;
}

export function PassesTab({
  event,
  refreshNonce,
  lastIssuedBatch,
  onIssuedPasses,
  onReopenQrSheet,
  onPassesLoaded,
  onDataMutated,
  onAuthExpired,
}: PassesTabProps) {
  const toast = useToast();

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [statusFilter, setStatusFilter] = useState<PassFilterStatus | ''>('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminPageResult<PassAdminDto> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [assignTarget, setAssignTarget] = useState<PassAdminDto | null>(null);
  const [reissueTarget, setReissueTarget] = useState<PassAdminDto | null>(null);
  const [reissueTtlChoice, setReissueTtlChoice] = useState<string>('keep');
  const [revokeTarget, setRevokeTarget] = useState<PassAdminDto | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [event.id, debouncedSearch, statusFilter]);

  const fetchPasses = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listPasses(
          event.id,
          {
            page,
            limit: PASSES_PAGE_SIZE,
            search: debouncedSearch.trim() || undefined,
            status: statusFilter || undefined,
          },
          signal,
        );
        if (!signal.aborted) {
          setData(res);
          onPassesLoaded?.(res.items);
        }
      } catch (err) {
        if (signal.aborted) {
          return;
        }
        if (isAuthExpiredError(err)) {
          onAuthExpired();
          return;
        }
        setError(formatApiError(err, 'Unable to load passes.'));
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [event.id, page, debouncedSearch, statusFilter, onPassesLoaded, onAuthExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchPasses(controller.signal);
    return () => controller.abort();
  }, [fetchPasses, refreshNonce, localRefresh]);

  const handleConfirmReissue = async () => {
    if (!reissueTarget) {
      return;
    }
    setActionBusy(true);
    try {
      const ttl = reissueTtlChoice === 'keep' ? undefined : Number(reissueTtlChoice);
      const res = await reissuePass(
        reissueTarget.id,
        ttl !== undefined ? { expiresInSeconds: ttl } : undefined,
      );
      toast.success(
        `Reissued pass for Bib #${res.pass.bibNumber}`,
        `Revoked previous token and copied ${res.copiedOfferCount} linked offers.`,
      );
      setReissueTarget(null);
      setReissueTtlChoice('keep');
      onIssuedPasses({
        source: 'reissue',
        eventName: event.name,
        eventSlug: event.slug,
        sponsorName: event.sponsorName,
        passes: [
          {
            id: res.pass.id,
            bibNumber: res.pass.bibNumber,
            runnerLabel: res.pass.runnerLabel,
            expiresAtMs: res.pass.expiresAtMs,
            token: res.token,
            claimUrl: res.claimUrl,
          },
        ],
        linkedOfferCount: res.copiedOfferCount,
        issuedAtMs: Date.now(),
      });
      setLocalRefresh((n) => n + 1);
      onDataMutated();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        setReissueTarget(null);
        onAuthExpired();
        return;
      }
      toast.error('Reissue failed', formatApiError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) {
      return;
    }
    setActionBusy(true);
    try {
      await revokePass(revokeTarget.id);
      toast.success(`Revoked pass for Bib #${revokeTarget.bibNumber}`);
      setRevokeTarget(null);
      setLocalRefresh((n) => n + 1);
      onDataMutated();
    } catch (err) {
      if (isAuthExpiredError(err)) {
        setRevokeTarget(null);
        onAuthExpired();
        return;
      }
      toast.error('Revoke failed', formatApiError(err));
    } finally {
      setActionBusy(false);
    }
  };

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
              placeholder="Search bib number or runner label…"
              aria-label="Search passes"
            />
          </div>

          <select
            className="select sponsor-filter-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as PassFilterStatus | '')}
            aria-label="Filter passes by status"
          >
            <option value="">All pass statuses</option>
            <option value="active">Active (Unclaimed)</option>
            <option value="pending">Pending Claim</option>
            <option value="claimed">Claimed</option>
            <option value="expired">Expired</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>

        <div className="cluster-sm">
          {lastIssuedBatch && lastIssuedBatch.eventSlug === event.slug ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onReopenQrSheet}
            >
              <QrCodeIcon size={14} aria-hidden="true" />
              <span>Reopen QR Sheet ({lastIssuedBatch.passes.length.toLocaleString()})</span>
            </button>
          ) : null}

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setGeneratorOpen(true)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Generate Passes (1–2,000)</span>
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setLocalRefresh((n) => n + 1)}
            disabled={loading}
            aria-label="Refresh passes"
          >
            <RefreshCw size={14} className={loading ? 'spin-icon' : undefined} aria-hidden="true" />
          </button>
        </div>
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
          icon={<Ticket size={22} aria-hidden="true" />}
          title={debouncedSearch || statusFilter ? 'No matching passes' : 'No runner passes generated'}
          description={
            debouncedSearch || statusFilter
              ? 'Try clearing your search or status filter.'
              : 'Generate single or batch QR passes (up to 2,000 at once) to distribute at packet pickup or race finish.'
          }
          action={
            !debouncedSearch && !statusFilter ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setGeneratorOpen(true)}
              >
                <Plus size={16} aria-hidden="true" />
                <span>Generate Runner Passes</span>
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div
            className="sponsor-table-region"
            tabIndex={0}
            role="region"
            aria-label="Runner passes table"
          >
            <table className="sponsor-table">
              <thead>
                <tr>
                  <th scope="col">Bib</th>
                  <th scope="col">Runner Label</th>
                  <th scope="col" data-numeric="true">
                    Linked Offers
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col">Expiry</th>
                  <th scope="col" style={{ textAlign: 'right' }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {loading && data === null ? (
                  <SkeletonTableRows rows={6} columns={6} />
                ) : (
                  items.map((pass) => {
                    const lockedByState =
                      pass.status === 'revoked' ||
                      pass.status === 'claimed' ||
                      pass.status === 'pending';
                    return (
                      <tr key={pass.id}>
                        <th scope="row">
                          <div className="sponsor-cell-stack">
                            <span className="sponsor-cell-primary tnum">Bib #{pass.bibNumber}</span>
                            <span className="sponsor-cell-sub mono">{pass.id}</span>
                          </div>
                        </th>

                        <td data-label="Runner Label">
                          {pass.runnerLabel ? (
                            <span>{pass.runnerLabel}</span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>

                        <td data-label="Linked Offers" data-numeric="true">
                          <span className="badge badge-neutral tnum">
                            {pass.offerCount ?? 0}
                          </span>
                        </td>

                        <td data-label="Status">
                          <div className="sponsor-cell-stack" style={{ gap: 4 }}>
                            <div>
                              <StatusBadge status={pass.status} />
                            </div>
                            {pass.claimDeliveryStatus ? (
                              <span className="sponsor-cell-sub">
                                Delivery: {pass.claimDeliveryStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Expiry">
                          <div className="sponsor-cell-stack">
                            <span className="text-xs tnum" style={{ fontWeight: 600 }}>
                              {pass.status === 'revoked'
                                ? 'Revoked'
                                : formatCountdown(pass.expiresAtMs)}
                            </span>
                            <time className="sponsor-cell-sub">
                              {formatDateTime(pass.expiresAtMs)}
                            </time>
                          </div>
                        </td>

                        <td data-label="Actions" style={{ textAlign: 'right' }}>
                          <div className="sponsor-actions-cell">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={lockedByState}
                              onClick={() => setAssignTarget(pass)}
                              title={
                                lockedByState
                                  ? 'Cannot reassign offers on a claimed, pending, or revoked pass'
                                  : 'Assign staged photo offers'
                              }
                            >
                              <Link2 size={13} aria-hidden="true" />
                              <span>Offers</span>
                            </button>

                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={lockedByState}
                              onClick={() => {
                                setReissueTtlChoice('keep');
                                setReissueTarget(pass);
                              }}
                              title={
                                lockedByState
                                  ? 'Only unclaimed active or expired passes can be reissued'
                                  : 'Revoke old token and issue a fresh QR pass'
                              }
                            >
                              <RotateCcw size={13} aria-hidden="true" />
                              <span>Reissue</span>
                            </button>

                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              disabled={lockedByState}
                              onClick={() => setRevokeTarget(pass)}
                              title={
                                lockedByState
                                  ? 'Pass cannot be revoked in its current state'
                                  : 'Revoke this pass permanently'
                              }
                            >
                              <Ban size={13} aria-hidden="true" />
                              <span>Revoke</span>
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
              itemLabel="passes"
            />
          ) : null}
        </>
      )}

      <BatchPassGeneratorModal
        open={generatorOpen}
        event={event}
        onClose={() => setGeneratorOpen(false)}
        onMinted={(batch) => {
          onIssuedPasses(batch);
          setLocalRefresh((n) => n + 1);
          onDataMutated();
        }}
        onAuthExpired={onAuthExpired}
      />

      <AssignOffersModal
        pass={assignTarget}
        eventId={event.id}
        onClose={() => setAssignTarget(null)}
        onAssigned={() => {
          setLocalRefresh((n) => n + 1);
          onDataMutated();
        }}
        onAuthExpired={onAuthExpired}
      />

      {/* Confirm Reissue Modal */}
      <Modal
        open={reissueTarget !== null}
        onClose={() => setReissueTarget(null)}
        size="sm"
        title={reissueTarget ? `Reissue Pass · Bib #${reissueTarget.bibNumber}` : 'Reissue Pass'}
        description="The existing pass token will be immediately revoked and all active runner sessions cleared. Linked photo offers will be copied to the new QR pass."
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setReissueTarget(null)}
              disabled={actionBusy}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleConfirmReissue()}
              disabled={actionBusy}
            >
              {actionBusy ? 'Reissuing…' : 'Confirm & Issue New QR'}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="reissue-ttl-select" className="field-label">
            New Pass Expiry
          </label>
          <select
            id="reissue-ttl-select"
            className="select"
            value={reissueTtlChoice}
            onChange={(e) => setReissueTtlChoice(e.target.value)}
          >
            <option value="keep">Keep existing expiry (or 7 days if expired)</option>
            {EXPIRY_PRESETS.map((preset) => (
              <option key={preset.seconds} value={String(preset.seconds)}>
                Reset to {preset.label} from now
              </option>
            ))}
          </select>
        </div>
      </Modal>

      {/* Confirm Revoke Modal */}
      <Modal
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        size="sm"
        title={revokeTarget ? `Revoke Pass · Bib #${revokeTarget.bibNumber}` : 'Revoke Pass'}
        description="Revoking permanently invalidates this runner pass link and signs out any open session. This cannot be undone."
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRevokeTarget(null)}
              disabled={actionBusy}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleConfirmRevoke()}
              disabled={actionBusy}
            >
              {actionBusy ? 'Revoking…' : 'Revoke Pass'}
            </button>
          </>
        }
      >
        <p className="text-sm text-secondary">
          Are you sure you want to revoke pass <code className="mono">{revokeTarget?.id}</code> for{' '}
          <strong>Bib #{revokeTarget?.bibNumber}</strong>
          {revokeTarget?.runnerLabel ? ` (${revokeTarget.runnerLabel})` : ''}?
        </p>
      </Modal>
    </div>
  );
}
