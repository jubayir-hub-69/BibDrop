import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Expand,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { getClaimPreviewUrl } from '../../api/claim-api';
import type { ClaimRunnerDto, EventPublicDto, OfferPublicDto } from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { StatusBadge } from '../../components/StatusBadge';
import { currencyUnitLabel, formatDateTime, formatRelativeTime } from '../../lib/format';

export interface ClaimStatusPanelProps {
  claim: ClaimRunnerDto;
  offer: OfferPublicDto | null;
  event: EventPublicDto;
  sseConnected: boolean;
  refreshingStatus: boolean;
  downloading: boolean;
  retrying: boolean;
  recoveredOnLoad: boolean;
  decryptedPreviewUrl: string | null;
  canRetryCurrentOffer: boolean;
  hasOtherSelectableOffers: boolean;
  onRefreshStatus: () => void;
  onDownload: () => void;
  onRetryOffer: () => void;
  onChooseAnother: () => void;
  onOpenLightbox: (offerId: string) => void;
}

type StepVisualState = 'done' | 'active' | 'warning' | 'upcoming';

interface StepDescriptor {
  id: string;
  num: string;
  title: string;
  subtitle: string;
  state: StepVisualState;
}

function buildSteps(claim: ClaimRunnerDto, sponsorName: string): StepDescriptor[] {
  const { payoutStatus, deliveryStatus } = claim;

  const isReserved =
    payoutStatus === 'pending' ||
    payoutStatus === 'dispatching' ||
    payoutStatus === 'inflight' ||
    payoutStatus === 'unknown_outcome' ||
    payoutStatus === 'succeeded';

  const isPaying =
    payoutStatus === 'dispatching' ||
    payoutStatus === 'inflight' ||
    payoutStatus === 'unknown_outcome';

  const isPaid = payoutStatus === 'succeeded';
  const isUnlocked =
    isPaid && (deliveryStatus === 'unlocked' || deliveryStatus === 'delivered');

  return [
    {
      id: 'reserved',
      num: '1',
      title: 'Slot Reserved',
      subtitle: `${sponsorName} reserved your free photo slot`,
      state: payoutStatus === 'pending' ? 'active' : isReserved ? 'done' : 'upcoming',
    },
    {
      id: 'paying',
      num: '2',
      title: 'Sponsor Paying Photographer',
      subtitle:
        payoutStatus === 'unknown_outcome'
          ? 'Verifying live Fiber Network settlement safely'
          : 'Instant settlement over Nervos Fiber Network',
      state: isPaid
        ? 'done'
        : payoutStatus === 'unknown_outcome'
          ? 'warning'
          : isPaying
            ? 'active'
            : 'upcoming',
    },
    {
      id: 'unlocked',
      num: '3',
      title: 'Payment Secret Verified & Photo Unlocked',
      subtitle:
        isPaid && deliveryStatus === 'needs_repair'
          ? 'Payment verified · waiting on photographer file refresh'
          : isUnlocked
            ? 'Cryptographic preimage verified · full-res photo ready'
            : 'Unlocks your full-resolution master automatically',
      state: isUnlocked
        ? 'done'
        : isPaid && deliveryStatus === 'needs_repair'
          ? 'warning'
          : 'upcoming',
    },
  ];
}

function SettlementReceipt({
  claim,
  event,
  offer,
}: {
  claim: ClaimRunnerDto;
  event: EventPublicDto;
  offer: OfferPublicDto | null;
}) {
  const unit = currencyUnitLabel(event.currency);

  return (
    <details className="claim-receipt">
      <summary className="claim-receipt-summary">
        <span className="claim-receipt-chevron" aria-hidden="true">
          <ChevronDown size={16} />
        </span>
        <ShieldCheck size={16} style={{ color: 'var(--success)', flexShrink: 0 }} aria-hidden="true" />
        <span>Verified Fiber Settlement Receipt</span>
        <span className="claim-receipt-summary-tag">HTLC · SHA-256</span>
      </summary>

      <div className="claim-receipt-body">
        <dl className="claim-receipt-dl">
          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Payout Status</dt>
            <dd className="claim-receipt-dd">
              <StatusBadge status={claim.payoutStatus} />
            </dd>
          </div>

          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Delivery Status</dt>
            <dd className="claim-receipt-dd">
              <StatusBadge status={claim.deliveryStatus} />
            </dd>
          </div>

          <div className="claim-receipt-row claim-receipt-row--wide">
            <dt className="claim-receipt-dt">Masked Payment Hash</dt>
            <dd className="claim-receipt-dd">
              <code className="claim-receipt-hash">{claim.paymentHashMasked}</code>
              <CopyButton
                text={claim.paymentHashMasked}
                label="Copy hash"
                copiedLabel="Copied"
                size="sm"
                variant="ghost"
              />
            </dd>
          </div>

          <div className="claim-receipt-row claim-receipt-row--wide">
            <dt className="claim-receipt-dt">Masked Payment Preimage (Unlock Secret)</dt>
            <dd className="claim-receipt-dd">
              {claim.preimageMasked ? (
                <>
                  <code className="claim-receipt-hash">{claim.preimageMasked}</code>
                  <CopyButton
                    text={claim.preimageMasked}
                    label="Copy secret"
                    copiedLabel="Copied"
                    size="sm"
                    variant="ghost"
                  />
                </>
              ) : (
                <span className="text-xs text-muted">Pending Fiber settlement verification</span>
              )}
            </dd>
          </div>

          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Funding &amp; Network</dt>
            <dd className="claim-receipt-dd">
              <span>
                Covered by <strong>{event.sponsorName}</strong>
              </span>
              <span className="badge badge-neutral mono">{unit}</span>
            </dd>
          </div>

          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Runner Cost</dt>
            <dd className="claim-receipt-dd">
              <span className="tnum" style={{ fontWeight: 600, color: 'var(--success)' }}>
                Free ($0 · Sponsored)
              </span>
            </dd>
          </div>

          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Settled Timestamp</dt>
            <dd className="claim-receipt-dd tnum">
              {claim.settledAtMs !== null ? (
                <span>
                  {formatDateTime(claim.settledAtMs)}{' '}
                  <span className="text-xs text-muted">
                    ({formatRelativeTime(claim.settledAtMs)})
                  </span>
                </span>
              ) : (
                <span className="text-muted">—</span>
              )}
            </dd>
          </div>

          <div className="claim-receipt-row">
            <dt className="claim-receipt-dt">Download Count</dt>
            <dd className="claim-receipt-dd tnum">
              <strong>{claim.downloadCount}×</strong>
              {claim.firstDeliveredAtMs !== null ? (
                <span className="text-xs text-muted">
                  First saved {formatRelativeTime(claim.firstDeliveredAtMs)}
                </span>
              ) : null}
            </dd>
          </div>

          <div className="claim-receipt-row claim-receipt-row--wide">
            <dt className="claim-receipt-dt">Reference</dt>
            <dd className="claim-receipt-dd text-xs text-muted mono">
              <span>Claim {claim.id}</span>
              {offer ? <span>· Photo {offer.photoCode}</span> : null}
            </dd>
          </div>
        </dl>
      </div>
    </details>
  );
}

export function ClaimStatusPanel({
  claim,
  offer,
  event,
  sseConnected,
  refreshingStatus,
  downloading,
  retrying,
  recoveredOnLoad,
  decryptedPreviewUrl,
  canRetryCurrentOffer,
  hasOtherSelectableOffers,
  onRefreshStatus,
  onDownload,
  onRetryOffer,
  onChooseAnother,
  onOpenLightbox,
}: ClaimStatusPanelProps) {
  const isInProgress =
    claim.payoutStatus === 'pending' ||
    claim.payoutStatus === 'dispatching' ||
    claim.payoutStatus === 'inflight' ||
    claim.payoutStatus === 'unknown_outcome';

  const isFailed = claim.payoutStatus === 'failed';
  const isNeedsRepair =
    claim.payoutStatus === 'succeeded' && claim.deliveryStatus === 'needs_repair';
  const isUnlocked =
    claim.payoutStatus === 'succeeded' &&
    (claim.deliveryStatus === 'unlocked' || claim.deliveryStatus === 'delivered');

  const steps = buildSteps(claim, event.sponsorName);
  const previewSrc =
    offer !== null
      ? isUnlocked && decryptedPreviewUrl
        ? decryptedPreviewUrl
        : getClaimPreviewUrl(offer.id)
      : null;

  const aspectRatioStyle =
    offer && offer.width > 0 && offer.height > 0
      ? { aspectRatio: `${offer.width} / ${offer.height}` }
      : { aspectRatio: '3 / 2' };

  // Failed state: crisp, calm rose card rendered above the selectable photo gallery.
  if (isFailed) {
    return (
      <section
        className="card claim-status-card animate-enter"
        aria-live="polite"
        aria-labelledby="claim-failed-heading"
      >
        <div className="card-body stack">
          <div className="claim-banner claim-banner--danger" role="alert">
            <AlertCircle size={20} className="claim-banner-icon" aria-hidden="true" />
            <div className="claim-banner-body">
              <h2 id="claim-failed-heading" className="claim-banner-title">
                We couldn’t unlock that photo just now
              </h2>
              <p className="claim-banner-text">
                Your pass is still active and your free photo slot was released automatically.
                {claim.failureReason ? ` Reason: ${claim.failureReason}` : ''}
              </p>
            </div>
          </div>

          <div className="cluster">
            {canRetryCurrentOffer ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onRetryOffer}
                disabled={retrying}
              >
                {retrying ? (
                  <span className="spin-icon" aria-hidden="true">
                    <Loader2 size={16} />
                  </span>
                ) : (
                  <RotateCcw size={16} aria-hidden="true" />
                )}
                <span>{retrying ? 'Retrying…' : 'Try Again'}</span>
              </button>
            ) : null}

            {hasOtherSelectableOffers ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onChooseAnother}
                disabled={retrying}
              >
                Pick Another Photo Below
              </button>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="card-elevated claim-status-card animate-enter"
      aria-live="polite"
      aria-labelledby="claim-status-heading"
    >
      <div
        className={`claim-status-grid${previewSrc ? ' claim-status-grid--with-preview' : ''}`}
      >
        {previewSrc && offer ? (
          <div className="claim-status-preview-pane">
            <div
              className={`claim-status-preview-frame${
                isUnlocked ? ' unlock-reveal claim-unlocked-frame' : ''
              }`}
              style={aspectRatioStyle}
            >
              <img
                src={previewSrc}
                alt={offer.title || `Finish-line photo ${offer.photoCode}`}
                width={offer.width > 0 ? offer.width : undefined}
                height={offer.height > 0 ? offer.height : undefined}
                fetchPriority="high"
                className="claim-status-preview-img"
              />

              {isUnlocked ? (
                <div className="claim-unlocked-badge-float">
                  <StatusBadge
                    status="unlocked"
                    label={decryptedPreviewUrl ? 'Full-Resolution Master' : 'Photo Unlocked'}
                  />
                </div>
              ) : null}

              <button
                type="button"
                className="claim-expand-btn"
                onClick={() => onOpenLightbox(offer.id)}
                aria-label={`Expand ${offer.title || offer.photoCode}`}
              >
                <Expand size={17} aria-hidden="true" />
              </button>
            </div>

            <div className="claim-status-preview-caption">
              <span>
                <strong>{offer.title || `Finish-line photo ${offer.photoCode}`}</strong>
              </span>
              <span className="mono">{offer.photoCode}</span>
            </div>
          </div>
        ) : null}

        <div className="claim-status-content">
          {/* Top Status Row */}
          <div className="claim-status-top-row">
            {isUnlocked ? (
              <StatusBadge status="unlocked" label="Unlocked & Ready" />
            ) : isNeedsRepair ? (
              <StatusBadge status="needs_repair" label="Refreshing File" />
            ) : (
              <StatusBadge status={claim.payoutStatus} />
            )}

            {isInProgress || isNeedsRepair ? (
              <span className="text-xs text-muted cluster-sm">
                <span
                  className={sseConnected ? 'live-dot live-dot-pulse' : 'live-dot'}
                  style={{ color: sseConnected ? 'var(--success)' : 'var(--info)' }}
                  aria-hidden="true"
                />
                <span>{sseConnected ? 'Live updates' : 'Auto-checking'}</span>
              </span>
            ) : null}
          </div>

          {/* Unlocked View */}
          {isUnlocked ? (
            <>
              <div className="stack-sm">
                <h2 id="claim-status-heading" className="claim-status-heading">
                  Your finish-line photo is unlocked!
                </h2>
                <p className="claim-status-lead">
                  {event.sponsorName} covered your photo seamlessly. Tap below to save the crisp,
                  unwatermarked full-resolution file to your device.
                </p>
              </div>

              {claim.downloadCount >= 1 || recoveredOnLoad ? (
                <div className="claim-banner claim-banner--success" role="status">
                  <CheckCircle2 size={18} className="claim-banner-icon" aria-hidden="true" />
                  <div className="claim-banner-body">
                    <div className="claim-banner-title">Repeat Visit Recovered</div>
                    <p className="claim-banner-text">
                      {claim.downloadCount >= 1
                        ? `Already unlocked · Downloaded ${claim.downloadCount}× · Re-download free without charging the sponsor again.`
                        : 'Already unlocked · Re-download free without charging the sponsor again.'}
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="stack-sm">
                <button
                  type="button"
                  className="btn btn-primary btn-lg claim-download-btn"
                  onClick={onDownload}
                  disabled={downloading}
                >
                  {downloading ? (
                    <>
                      <span className="spin-icon" aria-hidden="true">
                        <Loader2 size={18} />
                      </span>
                      <span>Decrypting &amp; saving full-res photo…</span>
                    </>
                  ) : (
                    <>
                      <Download size={18} aria-hidden="true" />
                      <span>
                        {claim.downloadCount >= 1
                          ? 'Download Full-Resolution Photo Again'
                          : 'Download Full-Resolution Photo'}
                      </span>
                    </>
                  )}
                </button>
                <p className="text-xs text-muted" style={{ textAlign: 'center' }}>
                  Verified by cryptographic payment preimage · Unwatermarked master file
                </p>
              </div>

              <SettlementReceipt claim={claim} event={event} offer={offer} />
            </>
          ) : null}

          {/* Needs Repair View */}
          {isNeedsRepair ? (
            <>
              <div className="stack-sm">
                <h2 id="claim-status-heading" className="claim-status-heading">
                  Photo paid for — file refresh in progress
                </h2>
                <div className="claim-banner claim-banner--warning" role="status">
                  <Wrench size={18} className="claim-banner-icon" aria-hidden="true" />
                  <div className="claim-banner-body">
                    <div className="claim-banner-title">No extra charge — your photo is secured</div>
                    <p className="claim-banner-text">
                      Your photo is paid for! The photographer is refreshing the encrypted file — no
                      extra charge. Check back shortly.
                    </p>
                  </div>
                </div>
              </div>

              <div className="stack-sm">
                <button
                  type="button"
                  className="btn btn-primary btn-lg claim-download-btn"
                  disabled
                  aria-disabled="true"
                >
                  <Download size={18} aria-hidden="true" />
                  <span>Download Full-Resolution Photo</span>
                </button>

                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={onRefreshStatus}
                  disabled={refreshingStatus}
                >
                  <span className={refreshingStatus ? 'spin-icon' : undefined} aria-hidden="true">
                    <RefreshCw size={15} />
                  </span>
                  <span>{refreshingStatus ? 'Checking status…' : 'Check Status'}</span>
                </button>
              </div>

              <SettlementReceipt claim={claim} event={event} offer={offer} />
            </>
          ) : null}

          {/* Active Live Unlock Stepper View */}
          {isInProgress ? (
            <>
              <div className="stack-sm">
                <h2 id="claim-status-heading" className="claim-status-heading">
                  Unlocking your finish-line photo…
                </h2>
                <p className="claim-status-lead">
                  Hang tight — this usually completes in just a few seconds. You don’t need to
                  approve anything.
                </p>
              </div>

              <ol className="claim-stepper" aria-label="Photo unlock progress">
                {steps.map((step) => (
                  <li key={step.id} className="claim-step" data-state={step.state}>
                    <span className="claim-step-marker" aria-hidden="true">
                      {step.state === 'done' ? (
                        <Check size={15} />
                      ) : step.state === 'active' ? (
                        <span className="spin-icon">
                          <Loader2 size={15} />
                        </span>
                      ) : step.state === 'warning' ? (
                        <AlertTriangle size={14} />
                      ) : step.id === 'unlocked' ? (
                        <KeyRound size={14} />
                      ) : (
                        step.num
                      )}
                    </span>
                    <div className="claim-step-copy">
                      <span className="claim-step-title">{step.title}</span>
                      <span className="claim-step-sub">{step.subtitle}</span>
                    </div>
                  </li>
                ))}
              </ol>

              {claim.payoutStatus === 'unknown_outcome' ? (
                <div className="claim-banner claim-banner--warning" role="status">
                  <AlertTriangle size={18} className="claim-banner-icon" aria-hidden="true" />
                  <div className="claim-banner-body">
                    <div className="claim-banner-title">Confirming settlement safely</div>
                    <p className="claim-banner-text">
                      Confirming your payout safely — your slot is held and the sponsor will never
                      be charged twice.
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="cluster">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={onRefreshStatus}
                  disabled={refreshingStatus}
                >
                  <span className={refreshingStatus ? 'spin-icon' : undefined} aria-hidden="true">
                    <RefreshCw size={14} />
                  </span>
                  <span>{refreshingStatus ? 'Refreshing…' : 'Refresh Status'}</span>
                </button>
                <span className="text-xs text-muted cluster-sm">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Sponsor-funded via Fiber Network</span>
                </span>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
