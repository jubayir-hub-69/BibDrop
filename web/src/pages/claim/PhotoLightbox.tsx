import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { getClaimPreviewUrl } from '../../api/claim-api';
import type { ClaimRunnerDto, EventPublicDto, OfferPublicDto } from '../../api/types';
import { StatusBadge } from '../../components/StatusBadge';

let cachedLightboxDisplaySupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedLightboxDisplaySupport !== undefined) {
    return cachedLightboxDisplaySupport;
  }
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void window.getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedLightboxDisplaySupport = window.getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedLightboxDisplaySupport;
}

function supportsTopLayerExit(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

function isPointerOutside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

async function closeLightboxSmoothly(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) {
    return;
  }
  if (supportsTopLayerExit()) {
    dialog.close();
    return;
  }
  if (dialog.hasAttribute('data-closing')) {
    return;
  }
  dialog.setAttribute('data-closing', '');
  const animations =
    typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
  if (animations.length > 0) {
    await Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise<void>((resolve) => window.setTimeout(resolve, 320)),
    ]);
  }
  if (!dialog.hasAttribute('data-closing')) {
    return;
  }
  dialog.removeAttribute('data-closing');
  if (dialog.open) {
    dialog.close();
  }
}

export function isOfferSelectable(offer: OfferPublicDto): boolean {
  return !offer.isExpired && offer.status === 'staged';
}

export interface PhotoLightboxProps {
  offers: OfferPublicDto[];
  activeOfferId: string | null;
  selectedOfferId: string | null;
  event: EventPublicDto;
  claim: ClaimRunnerDto | null;
  canStartNewClaim: boolean;
  submittingClaim: boolean;
  downloading: boolean;
  decryptedPreviewUrl: string | null;
  onClose: () => void;
  onNavigate: (offerId: string) => void;
  onSelectOffer: (offerId: string) => void;
  onClaimOffer: (offerId: string) => void;
  onDownloadUnlocked: () => void;
}

export function PhotoLightbox({
  offers,
  activeOfferId,
  selectedOfferId,
  event,
  claim,
  canStartNewClaim,
  submittingClaim,
  downloading,
  decryptedPreviewUrl,
  onClose,
  onNavigate,
  onSelectOffer,
  onClaimOffer,
  onDownloadUnlocked,
}: PhotoLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const open = activeOfferId !== null;

  const activeIndex = activeOfferId
    ? offers.findIndex((item) => item.id === activeOfferId)
    : -1;
  const activeOffer = activeIndex >= 0 ? offers[activeIndex] ?? null : null;

  const onCloseRef = useRef(onClose);
  const onNavigateRef = useRef(onNavigate);
  const openRef = useRef(open);
  const offersRef = useRef(offers);
  const activeIndexRef = useRef(activeIndex);

  onCloseRef.current = onClose;
  onNavigateRef.current = onNavigate;
  openRef.current = open;
  offersRef.current = offers;
  activeIndexRef.current = activeIndex;

  // Synchronize open state with native top-layer showModal() / animated close().
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      dialog.removeAttribute('data-closing');
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeLightboxSmoothly(dialog);
    }
  }, [open]);

  // Native cancel/close, Left/Right keyboard nav, and Safari closedby light-dismiss fallback.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleCancel = (ev: Event) => {
      if (!supportsTopLayerExit()) {
        ev.preventDefault();
        void closeLightboxSmoothly(dialog);
      }
    };

    const handleClose = () => {
      dialog.removeAttribute('data-closing');
      dialog.returnValue = '';
      if (openRef.current) {
        onCloseRef.current();
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (!dialog.open) {
        return;
      }
      const list = offersRef.current;
      const idx = activeIndexRef.current;
      if (list.length <= 1 || idx < 0) {
        return;
      }
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const prev = list[(idx - 1 + list.length) % list.length];
        if (prev) {
          onNavigateRef.current(prev.id);
        }
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        const next = list[(idx + 1) % list.length];
        if (next) {
          onNavigateRef.current(next.id);
        }
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('keydown', handleKeyDown);

    const needsLightDismissFallback =
      typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype);

    let pressedOutside = false;

    const handlePointerDown = (ev: PointerEvent) => {
      if (!dialog.open) {
        return;
      }
      pressedOutside = isPointerOutside(ev, dialog);
    };

    const handlePointerUp = (ev: PointerEvent) => {
      if (!dialog.open) {
        return;
      }
      if (pressedOutside && isPointerOutside(ev, dialog)) {
        pressedOutside = false;
        void closeLightboxSmoothly(dialog);
      } else {
        pressedOutside = false;
      }
    };

    if (needsLightDismissFallback) {
      dialog.addEventListener('pointerdown', handlePointerDown);
      dialog.addEventListener('pointerup', handlePointerUp);
    }

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('keydown', handleKeyDown);
      if (needsLightDismissFallback) {
        dialog.removeEventListener('pointerdown', handlePointerDown);
        dialog.removeEventListener('pointerup', handlePointerUp);
      }
    };
  }, []);

  const handleCloseClick = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      void closeLightboxSmoothly(dialog);
    } else {
      onClose();
    }
  };

  const handleStep = (delta: number) => {
    if (offers.length <= 1 || activeIndex < 0) {
      return;
    }
    const nextOffer = offers[(activeIndex + delta + offers.length) % offers.length];
    if (nextOffer) {
      onNavigate(nextOffer.id);
    }
  };

  const isClaimedThisOffer = claim !== null && activeOffer !== null && claim.offerId === activeOffer.id;
  const isUnlockedThisOffer =
    isClaimedThisOffer &&
    claim.payoutStatus === 'succeeded' &&
    (claim.deliveryStatus === 'unlocked' || claim.deliveryStatus === 'delivered');

  const selectable = activeOffer !== null && isOfferSelectable(activeOffer);
  const isSelected = activeOffer !== null && selectedOfferId === activeOffer.id;
  const canClaimDirectly = canStartNewClaim && selectable;

  const imageSrc =
    activeOffer !== null
      ? isUnlockedThisOffer && decryptedPreviewUrl
        ? decryptedPreviewUrl
        : getClaimPreviewUrl(activeOffer.id)
      : '';

  const closedByAttr = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      className="claim-lightbox"
      aria-labelledby={titleId}
      {...closedByAttr}
    >
      {activeOffer !== null ? (
        <>
          <div className="claim-lightbox-header">
            <div className="claim-lightbox-title-group">
              <h2 id={titleId} className="claim-lightbox-title">
                {activeOffer.title || `Finish-line photo ${activeOffer.photoCode}`}
              </h2>
              <div className="cluster-sm text-xs text-muted">
                <span className="mono">{activeOffer.photoCode}</span>
                {offers.length > 1 ? (
                  <span className="tnum">
                    · {activeIndex + 1} of {offers.length}
                  </span>
                ) : null}
                {activeOffer.width > 0 && activeOffer.height > 0 ? (
                  <span className="tnum">
                    · {activeOffer.width}×{activeOffer.height}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="cluster-sm">
              {isUnlockedThisOffer ? (
                <StatusBadge status="unlocked" label="Unlocked" />
              ) : activeOffer.isExpired || activeOffer.status === 'expired' ? (
                <StatusBadge status="expired" label="Expired" />
              ) : activeOffer.status === 'revoked' ? (
                <StatusBadge status="revoked" label="Unavailable" />
              ) : null}

              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={handleCloseClick}
                aria-label="Close photo preview"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="claim-lightbox-stage">
            {offers.length > 1 ? (
              <button
                type="button"
                className="claim-lightbox-nav claim-lightbox-nav--prev"
                onClick={() => handleStep(-1)}
                aria-label="Previous photo"
              >
                <ChevronLeft size={22} aria-hidden="true" />
              </button>
            ) : null}

            <img
              key={activeOffer.id}
              src={imageSrc}
              alt={activeOffer.title || `Watermarked finish-line preview ${activeOffer.photoCode}`}
              width={activeOffer.width > 0 ? activeOffer.width : undefined}
              height={activeOffer.height > 0 ? activeOffer.height : undefined}
              className="claim-lightbox-img"
            />

            {offers.length > 1 ? (
              <button
                type="button"
                className="claim-lightbox-nav claim-lightbox-nav--next"
                onClick={() => handleStep(1)}
                aria-label="Next photo"
              >
                <ChevronRight size={22} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="claim-lightbox-footer">
            <span className="text-xs text-secondary">
              {isUnlockedThisOffer
                ? 'Full-resolution master ready to download.'
                : canClaimDirectly
                  ? `Covered free by ${event.sponsorName} — no wallet needed.`
                  : activeOffer.isExpired || activeOffer.status === 'expired'
                    ? 'This photo’s claim window has expired.'
                    : 'Watermarked preview'}
            </span>

            <div className="cluster-sm">
              {isUnlockedThisOffer ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onDownloadUnlocked}
                  disabled={downloading}
                >
                  {downloading ? (
                    <span className="spin-icon" aria-hidden="true">
                      <Loader2 size={16} />
                    </span>
                  ) : (
                    <Download size={16} aria-hidden="true" />
                  )}
                  <span>{downloading ? 'Preparing file…' : 'Download Full-Res Photo'}</span>
                </button>
              ) : canClaimDirectly ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onSelectOffer(activeOffer.id)}
                    disabled={submittingClaim}
                  >
                    {isSelected ? <Check size={16} aria-hidden="true" /> : null}
                    <span>{isSelected ? 'Selected' : 'Select Photo'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      onSelectOffer(activeOffer.id);
                      handleCloseClick();
                      onClaimOffer(activeOffer.id);
                    }}
                    disabled={submittingClaim}
                  >
                    <Sparkles size={16} aria-hidden="true" />
                    <span>Claim This Photo Free</span>
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-secondary" onClick={handleCloseClick}>
                  Close
                </button>
              )}
            </div>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
