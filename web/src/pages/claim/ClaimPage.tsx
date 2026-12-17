import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  Clock,
  Expand,
  Gift,
  Loader2,
  LogOut,
  RefreshCw,
  Sparkles,
  Ticket,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearPassSession,
  getClaimDownloadUrl,
  getClaimMe,
  getClaimPreviewUrl,
  getClaimStatus,
  submitClaim,
  subscribeClaimEvents,
} from '../../api/claim-api';
import { isApiClientError, parseApiErrorEnvelope } from '../../api/http';
import type { ClaimMeResponse, ClaimRunnerDto, OfferPublicDto } from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { Skeleton, SkeletonCard } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { formatCountdown, formatDateTime } from '../../lib/format';
import { ClaimStatusPanel } from './ClaimStatusPanel';
import { PassEntryCard } from './PassEntryCard';
import { PhotoLightbox, isOfferSelectable } from './PhotoLightbox';
import {
  bootstrapClaimSession,
  formatClaimError,
  parseDownloadFilename,
  readAndScrubLocationHashToken,
  redeemTokenAndLoadClaim,
  resetPendingHashExchange,
} from './pass-token';
import './claim.css';

type PageAuthMode = 'loading' | 'unauthenticated' | 'authenticated';

function pickInitialOfferId(offers: OfferPublicDto[], claim: ClaimRunnerDto | null): string | null {
  if (claim && offers.some((o) => o.id === claim.offerId && isOfferSelectable(o))) {
    return claim.offerId;
  }
  const firstSelectable = offers.find(isOfferSelectable);
  return firstSelectable?.id ?? null;
}

function isClaimSettling(claim: ClaimRunnerDto | null): boolean {
  if (!claim) {
    return false;
  }
  return (
    claim.payoutStatus === 'pending' ||
    claim.payoutStatus === 'dispatching' ||
    claim.payoutStatus === 'inflight' ||
    claim.payoutStatus === 'unknown_outcome'
  );
}

function isClaimNeedsRepair(claim: ClaimRunnerDto | null): boolean {
  return claim !== null && claim.payoutStatus === 'succeeded' && claim.deliveryStatus === 'needs_repair';
}

function isClaimUnlocked(claim: ClaimRunnerDto | null): boolean {
  return (
    claim !== null &&
    claim.payoutStatus === 'succeeded' &&
    (claim.deliveryStatus === 'unlocked' || claim.deliveryStatus === 'delivered')
  );
}

function ClaimLoadingSkeleton() {
  return (
    <div className="claim-page" aria-busy="true" aria-label="Loading runner pass">
      <div className="card card-body stack">
        <Skeleton width={210} height={26} radius="999px" />
        <Skeleton width="58%" height={28} />
        <Skeleton width="36%" height={18} />
      </div>
      <div className="claim-skeleton-grid">
        <SkeletonCard lines={2} />
        <SkeletonCard lines={2} />
      </div>
    </div>
  );
}

export function ClaimPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [authMode, setAuthMode] = useState<PageAuthMode>('loading');
  const [entryError, setEntryError] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);

  const [me, setMe] = useState<ClaimMeResponse | null>(null);
  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null);
  const [lightboxOfferId, setLightboxOfferId] = useState<string | null>(null);
  const [recoveredOnLoad, setRecoveredOnLoad] = useState(false);

  const [submittingClaim, setSubmittingClaim] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [refreshingMe, setRefreshingMe] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [sseConnected, setSseConnected] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Ephemeral decrypted object URL in memory only after a runner downloads their unlocked master.
  const [decryptedPreviewUrl, setDecryptedPreviewUrl] = useState<string | null>(null);
  const decryptedUrlRef = useRef<string | null>(null);

  const gallerySectionRef = useRef<HTMLElement | null>(null);
  const prevClaimRef = useRef<ClaimRunnerDto | null>(null);

  const replaceDecryptedPreviewUrl = useCallback((nextUrl: string | null) => {
    if (decryptedUrlRef.current && decryptedUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(decryptedUrlRef.current);
    }
    decryptedUrlRef.current = nextUrl;
    setDecryptedPreviewUrl(nextUrl);
  }, []);

  useEffect(() => {
    return () => {
      if (decryptedUrlRef.current) {
        URL.revokeObjectURL(decryptedUrlRef.current);
        decryptedUrlRef.current = null;
      }
    };
  }, []);

  const applyAuthenticatedData = useCallback(
    (data: ClaimMeResponse, markRecoveredIfAlreadyUnlocked: boolean) => {
      setMe(data);
      setAuthMode('authenticated');
      setEntryError(null);
      setClaimError(null);
      setRecoveredOnLoad(
        markRecoveredIfAlreadyUnlocked &&
          data.claim !== null &&
          data.claim.payoutStatus === 'succeeded',
      );
      prevClaimRef.current = data.claim;
      setSelectedOfferId((prev) => {
        if (prev && data.offers.some((o) => o.id === prev && isOfferSelectable(o))) {
          return prev;
        }
        return pickInitialOfferId(data.offers, data.claim);
      });
    },
    [],
  );

  // Merge an incoming ClaimRunnerDto (from SSE, status poll, or submit response) and notify on transitions.
  const applyClaimUpdate = useCallback((nextClaim: ClaimRunnerDto | null) => {
    const prev = prevClaimRef.current;
    prevClaimRef.current = nextClaim;

    setMe((current) => {
      if (!current) {
        return current;
      }
      return {
        ...current,
        claim: nextClaim,
      };
    });

    if (nextClaim === null) {
      return;
    }

    const becameUnlocked = isClaimUnlocked(nextClaim) && !isClaimUnlocked(prev);

    if (becameUnlocked) {
      if (prev?.deliveryStatus === 'needs_repair') {
        toastRef.current.success(
          'Photo refreshed and unlocked',
          'Your full-resolution photo is ready to download — no extra charge.',
        );
      } else {
        toastRef.current.success(
          'Finish-line photo unlocked!',
          'Sponsor settlement verified. You can download your full-resolution master now.',
        );
      }
    } else if (
      nextClaim.payoutStatus === 'failed' &&
      prev !== null &&
      prev.payoutStatus !== 'failed'
    ) {
      toastRef.current.error(
        'Unlock did not complete',
        'Your free slot was released. You can try again right away.',
      );
    }
  }, []);

  // 1. Initial StrictMode-safe bootstrap (scrubs hash token immediately or restores cookie session).
  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const runBootstrap = async () => {
      try {
        const result = await bootstrapClaimSession(controller.signal);
        if (!active) {
          return;
        }
        if (result.kind === 'authenticated') {
          applyAuthenticatedData(result.data, true);
        } else {
          setMe(null);
          setAuthMode('unauthenticated');
          setEntryError(result.errorMessage);
        }
      } catch (err) {
        if (!active || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        setMe(null);
        setAuthMode('unauthenticated');
        setEntryError(formatClaimError(err, 'session'));
      }
    };

    void runBootstrap();

    return () => {
      active = false;
      controller.abort();
    };
  }, [applyAuthenticatedData]);

  // Handle manual token entry, pasted /claim#<token> link, or QR scan.
  const handleRedeemToken = useCallback(
    async (rawToken: string) => {
      resetPendingHashExchange();
      replaceDecryptedPreviewUrl(null);
      setRedeeming(true);
      setEntryError(null);

      try {
        const data = await redeemTokenAndLoadClaim(rawToken);
        applyAuthenticatedData(data, true);
      } catch (err) {
        setAuthMode('unauthenticated');
        setEntryError(formatClaimError(err, 'pass'));
      } finally {
        setRedeeming(false);
      }
    },
    [applyAuthenticatedData, replaceDecryptedPreviewUrl],
  );

  // Also capture hash changes while already on `/claim` (immediately scrubs hash!).
  useEffect(() => {
    const onHashChange = () => {
      const token = readAndScrubLocationHashToken();
      if (token !== null) {
        void handleRedeemToken(token);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [handleRedeemToken]);

  // Gentle 30s clock tick while authenticated so pass expiry countdown stays fresh.
  useEffect(() => {
    if (authMode !== 'authenticated') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [authMode]);

  const claimPayoutStatus = me?.claim?.payoutStatus ?? null;
  const claimDeliveryStatus = me?.claim?.deliveryStatus ?? null;
  const shouldWatchLiveClaim =
    authMode === 'authenticated' &&
    me?.claim !== null &&
    me?.claim !== undefined &&
    (claimPayoutStatus === 'pending' ||
      claimPayoutStatus === 'dispatching' ||
      claimPayoutStatus === 'inflight' ||
      claimPayoutStatus === 'unknown_outcome' ||
      (claimPayoutStatus === 'succeeded' && claimDeliveryStatus === 'needs_repair'));

  // 2. Live SSE subscription + lightweight 3s fallback poll while claim is settling or repairing.
  useEffect(() => {
    if (!shouldWatchLiveClaim) {
      setSseConnected(false);
      return;
    }

    let cancelled = false;
    let pollTimerId: number | null = null;
    let initialFallbackTimerId: number | null = null;
    let pollInFlight = false;

    const clearInitialFallbackTimer = () => {
      if (initialFallbackTimerId !== null) {
        window.clearTimeout(initialFallbackTimerId);
        initialFallbackTimerId = null;
      }
    };

    const stopFallbackPoll = () => {
      if (pollTimerId !== null) {
        window.clearInterval(pollTimerId);
        pollTimerId = null;
      }
    };

    const runStatusPoll = async () => {
      if (cancelled || pollInFlight) {
        return;
      }
      pollInFlight = true;
      try {
        const res = await getClaimStatus();
        if (cancelled) {
          return;
        }
        applyClaimUpdate(res.claim);
      } catch (err) {
        if (cancelled) {
          return;
        }
        if (isApiClientError(err) && err.status === 401) {
          setMe(null);
          setAuthMode('unauthenticated');
          setEntryError(formatClaimError(err, 'session'));
        }
      } finally {
        pollInFlight = false;
      }
    };

    const startFallbackPoll = (runImmediately = false) => {
      if (cancelled) {
        return;
      }
      if (runImmediately) {
        void runStatusPoll();
      }
      if (pollTimerId !== null) {
        return;
      }
      pollTimerId = window.setInterval(() => {
        void runStatusPoll();
      }, 3000);
    };

    // Start SSE stream; backend immediately emits an initial `event: claim` frame on connect.
    const unsubscribe = subscribeClaimEvents(
      (incomingClaim) => {
        if (cancelled) {
          return;
        }
        clearInitialFallbackTimer();
        setSseConnected(true);
        stopFallbackPoll();
        applyClaimUpdate(incomingClaim);
      },
      () => {
        if (cancelled) {
          return;
        }
        clearInitialFallbackTimer();
        setSseConnected(false);
        startFallbackPoll(true);
      },
    );

    // If SSE fails to deliver its initial snapshot within 3s, kick off fallback poll automatically.
    initialFallbackTimerId = window.setTimeout(() => {
      initialFallbackTimerId = null;
      if (!cancelled) {
        startFallbackPoll(true);
      }
    }, 3000);

    return () => {
      cancelled = true;
      clearInitialFallbackTimer();
      stopFallbackPoll();
      unsubscribe();
      setSseConnected(false);
    };
  }, [shouldWatchLiveClaim, applyClaimUpdate]);

  // Refresh full `/api/claim/me` snapshot (offers, event status, claim).
  const handleRefreshMe = useCallback(async () => {
    setRefreshingMe(true);
    try {
      const fresh = await getClaimMe();
      applyAuthenticatedData(fresh, false);
    } catch (err) {
      if (isApiClientError(err) && err.status === 401) {
        replaceDecryptedPreviewUrl(null);
        setMe(null);
        setAuthMode('unauthenticated');
        setEntryError(formatClaimError(err, 'session'));
      } else {
        toastRef.current.error('Refresh failed', formatClaimError(err, 'session'));
      }
    } finally {
      setRefreshingMe(false);
    }
  }, [applyAuthenticatedData, replaceDecryptedPreviewUrl]);

  // Manual status check for `unknown_outcome`, `needs_repair`, or active stepper.
  const handleRefreshStatus = useCallback(async () => {
    setRefreshingStatus(true);
    try {
      const res = await getClaimStatus();
      applyClaimUpdate(res.claim);
    } catch (err) {
      if (isApiClientError(err) && err.status === 401) {
        replaceDecryptedPreviewUrl(null);
        setMe(null);
        setAuthMode('unauthenticated');
        setEntryError(formatClaimError(err, 'session'));
      } else {
        toastRef.current.error('Could not check status', formatClaimError(err, 'claim'));
      }
    } finally {
      setRefreshingStatus(false);
    }
  }, [applyClaimUpdate, replaceDecryptedPreviewUrl]);

  // Submit claim (`POST /api/claim`).
  const handleSubmitClaim = useCallback(
    async (offerId: string) => {
      if (submittingClaim) {
        return;
      }
      setSubmittingClaim(true);
      setClaimError(null);

      try {
        const res = await submitClaim(offerId);
        applyClaimUpdate(res.claim);
      } catch (err) {
        if (isApiClientError(err) && err.status === 401) {
          replaceDecryptedPreviewUrl(null);
          setMe(null);
          setAuthMode('unauthenticated');
          setEntryError(formatClaimError(err, 'session'));
          return;
        }
        const message = formatClaimError(err, 'claim');
        setClaimError(message);
        toastRef.current.error('Unable to claim photo', message);

        // Sync fresh event/offer/claim state on conflicts (e.g., CAP_REACHED, PASS_ALREADY_CLAIMED_OTHER).
        if (
          isApiClientError(err) &&
          (err.code === 'CAP_REACHED' ||
            err.code === 'EVENT_NOT_ACTIVE' ||
            err.code === 'PASS_ALREADY_CLAIMED_OTHER' ||
            err.code === 'OFFER_ALREADY_CLAIMED' ||
            err.code === 'INVOICE_EXPIRED')
        ) {
          try {
            const fresh = await getClaimMe();
            applyAuthenticatedData(fresh, false);
          } catch {
            // Keep existing error visible.
          }
        }
      } finally {
        setSubmittingClaim(false);
      }
    },
    [submittingClaim, applyClaimUpdate, applyAuthenticatedData, replaceDecryptedPreviewUrl],
  );

  // Download unlocked full-resolution photo (`GET /api/claim/download`) + refresh status live.
  const handleDownloadPhoto = useCallback(async () => {
    if (downloading || !me) {
      return;
    }
    setDownloading(true);
    try {
      const response = await fetch(getClaimDownloadUrl(), {
        method: 'GET',
        credentials: 'include',
      });

      if (!response.ok) {
        let errorBody: unknown;
        try {
          errorBody = await response.json();
        } catch {
          errorBody = await response.text().catch(() => undefined);
        }
        const apiErr = parseApiErrorEnvelope(
          response.status,
          errorBody,
          response.statusText || undefined,
          response.headers.get('retry-after'),
        );

        if (apiErr.status === 401) {
          replaceDecryptedPreviewUrl(null);
          setMe(null);
          setAuthMode('unauthenticated');
          setEntryError(formatClaimError(apiErr, 'session'));
          return;
        }

        if (apiErr.code === 'DELIVERY_NEEDS_REPAIR') {
          toastRef.current.warning(
            'Refreshing encrypted photo file',
            'Your photo is paid for — no extra charge. Checking status now.',
          );
          try {
            const freshStatus = await getClaimStatus();
            applyClaimUpdate(freshStatus.claim);
          } catch {
            // Ignore secondary refresh error.
          }
          return;
        }

        toastRef.current.error('Download failed', formatClaimError(apiErr, 'download'));
        return;
      }

      const blob = await response.blob();
      const claimedOffer = me.offers.find((o) => o.id === me.claim?.offerId) ?? null;
      const fallbackName = `bib-${me.pass.bibNumber}-${claimedOffer?.photoCode ?? 'photo'}.jpg`;
      const filename = parseDownloadFilename(
        response.headers.get('content-disposition'),
        fallbackName,
      );

      // Trigger crisp browser file save via ephemeral Blob URL.
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => {
        URL.revokeObjectURL(downloadUrl);
      }, 60_000);

      // Also display the decrypted unwatermarked full-res master in the unlocked frame (in-memory only).
      if (blob.type.startsWith('image/')) {
        replaceDecryptedPreviewUrl(URL.createObjectURL(blob));
      }

      // Refresh claim status immediately so downloadCount and deliveryStatus: 'delivered' update live!
      try {
        const freshStatus = await getClaimStatus();
        applyClaimUpdate(freshStatus.claim);
      } catch {
        // Download succeeded even if status refresh failed transiently.
      }

      toastRef.current.success(
        'Full-resolution photo saved',
        `${filename} downloaded cleanly to your device.`,
      );
    } catch (err) {
      toastRef.current.error(
        'Download failed',
        err instanceof Error && err.message
          ? err.message
          : 'Unable to download your photo right now. Please try again.',
      );
    } finally {
      setDownloading(false);
    }
  }, [downloading, me, applyClaimUpdate, replaceDecryptedPreviewUrl]);

  // Sign out / switch pass (`DELETE /api/passes/session`).
  const handleSignOut = useCallback(async () => {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    resetPendingHashExchange();
    replaceDecryptedPreviewUrl(null);
    try {
      await clearPassSession();
    } catch {
      // Clear local session view regardless of transient network failure.
    } finally {
      prevClaimRef.current = null;
      setMe(null);
      setSelectedOfferId(null);
      setLightboxOfferId(null);
      setClaimError(null);
      setRecoveredOnLoad(false);
      setEntryError(null);
      setAuthMode('unauthenticated');
      setSigningOut(false);
    }
  }, [signingOut, replaceDecryptedPreviewUrl]);

  // Derived view state (pure render derivations — no redundant effect state).
  const claim = me?.claim ?? null;
  const offers = me?.offers ?? [];

  const hasActiveOrSucceededClaim =
    isClaimSettling(claim) || isClaimUnlocked(claim) || isClaimNeedsRepair(claim);

  const canStartNewClaim =
    me !== null &&
    !hasActiveOrSucceededClaim &&
    !me.event.capReached &&
    me.event.status === 'active';

  const selectedOffer = useMemo(
    () => offers.find((o) => o.id === selectedOfferId) ?? null,
    [offers, selectedOfferId],
  );

  const claimedOffer = useMemo(
    () => (claim ? offers.find((o) => o.id === claim.offerId) ?? null : null),
    [offers, claim],
  );

  const selectableOffers = useMemo(() => offers.filter(isOfferSelectable), [offers]);

  const otherOffers = useMemo(
    () => (claim ? offers.filter((o) => o.id !== claim.offerId) : []),
    [offers, claim],
  );

  const showStickyCtaBar =
    authMode === 'authenticated' &&
    me !== null &&
    !hasActiveOrSucceededClaim &&
    offers.length > 0;

  if (authMode === 'loading') {
    return <ClaimLoadingSkeleton />;
  }

  if (authMode === 'unauthenticated' || me === null) {
    return (
      <div className="claim-page">
        <PassEntryCard
          busy={redeeming}
          errorMessage={entryError}
          onRedeemToken={(token) => void handleRedeemToken(token)}
          onClearError={() => setEntryError(null)}
        />
      </div>
    );
  }

  const { pass, event } = me;
  const passCountdown = formatCountdown(pass.expiresAtMs, nowMs);
  const canRetryCurrentOffer =
    canStartNewClaim && claimedOffer !== null && isOfferSelectable(claimedOffer);

  return (
    <div
      className={`claim-page animate-enter${
        showStickyCtaBar ? ' claim-page--has-sticky-bar' : ''
      }`}
    >
      {/* 1. Minimalist Event & Bib Header */}
      <header className="card claim-header-card">
        <div className="claim-header-top">
          <span className="claim-sponsor-pill">
            <Gift size={14} aria-hidden="true" />
            <span>Free finish-line photo sponsored by {event.sponsorName}</span>
          </span>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
          >
            <LogOut size={14} aria-hidden="true" />
            <span>{signingOut ? 'Signing out…' : 'Switch Pass / Sign Out'}</span>
          </button>
        </div>

        <div className="claim-header-main">
          <div className="claim-event-info">
            <h1 className="claim-event-name">{event.name}</h1>
            {event.sponsorNote ? (
              <p className="claim-sponsor-note">{event.sponsorNote}</p>
            ) : event.description ? (
              <p className="claim-sponsor-note">{event.description}</p>
            ) : null}
          </div>
        </div>

        <div className="claim-bib-strip">
          <span className="claim-bib-chip">
            <Ticket size={14} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <span>Bib #{pass.bibNumber}</span>
          </span>

          {pass.runnerLabel ? (
            <span className="claim-runner-label">{pass.runnerLabel}</span>
          ) : null}

          <span
            className="claim-expiry-chip"
            title={`Pass expires ${formatDateTime(pass.expiresAtMs)}`}
          >
            <Clock size={13} aria-hidden="true" />
            <span>
              {passCountdown === 'Expired' ? 'Pass expired' : `Pass valid · ${passCountdown} left`}
            </span>
          </span>
        </div>
      </header>

      {/* 2. Cap Reached / Event Paused Banner (only when no active/succeeded claim already exists) */}
      {!hasActiveOrSucceededClaim && (event.capReached || event.status !== 'active') ? (
        <div className="claim-banner claim-banner--warning" role="status">
          <AlertTriangle size={20} className="claim-banner-icon" aria-hidden="true" />
          <div className="claim-banner-body">
            <div className="claim-banner-title">
              {event.status === 'paused'
                ? 'New photo claims are temporarily paused'
                : event.status === 'closed'
                  ? 'Photo claiming for this event has closed'
                  : 'Sponsor free photo budget is full'}
            </div>
            <p className="claim-banner-text">
              {event.status === 'paused'
                ? `${event.sponsorName} has temporarily paused new claims for ${event.name}. You can still view your finish-line previews below.`
                : event.status === 'closed'
                  ? `This event’s sponsored claim window is closed, so new claims cannot be started. Your previews remain viewable below.`
                  : `${event.sponsorName}’s free photo budget for ${event.name} has been reached for now. You can still browse your previews below, or check back if the budget is expanded.`}
            </p>
          </div>
        </div>
      ) : null}

      {/* Claim submission inline error banner */}
      {claimError ? (
        <div className="claim-banner claim-banner--danger" role="alert">
          <AlertCircle size={19} className="claim-banner-icon" aria-hidden="true" />
          <div className="claim-banner-body">
            <div className="claim-banner-title">Could not start claim</div>
            <p className="claim-banner-text">{claimError}</p>
          </div>
        </div>
      ) : null}

      {/* 3. Live Settlement Stepper, Unlocked Reveal, Needs Repair, or Failed Banner */}
      {claim !== null ? (
        <ClaimStatusPanel
          claim={claim}
          offer={claimedOffer}
          event={event}
          sseConnected={sseConnected}
          refreshingStatus={refreshingStatus}
          downloading={downloading}
          retrying={submittingClaim}
          recoveredOnLoad={recoveredOnLoad}
          decryptedPreviewUrl={decryptedPreviewUrl}
          canRetryCurrentOffer={canRetryCurrentOffer}
          hasOtherSelectableOffers={selectableOffers.length > (canRetryCurrentOffer ? 1 : 0)}
          onRefreshStatus={() => void handleRefreshStatus()}
          onDownload={() => void handleDownloadPhoto()}
          onRetryOffer={() => {
            if (claimedOffer) {
              void handleSubmitClaim(claimedOffer.id);
            }
          }}
          onChooseAnother={() => {
            const alt = selectableOffers.find((o) => o.id !== claim.offerId);
            if (alt) {
              setSelectedOfferId(alt.id);
            }
            gallerySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          onOpenLightbox={(id) => setLightboxOfferId(id)}
        />
      ) : null}

      {/* 4. Photo Selection Gallery (shown when runner hasn't claimed yet, or after a failed claim) */}
      {!hasActiveOrSucceededClaim ? (
        <section
          ref={gallerySectionRef}
          className="claim-gallery-section"
          aria-labelledby="claim-gallery-heading"
        >
          <div className="claim-gallery-heading-row">
            <div>
              <h2 id="claim-gallery-heading" className="claim-gallery-heading">
                {offers.length === 1
                  ? 'Your finish-line photo'
                  : offers.length > 1
                    ? 'Choose your favorite finish-line angle'
                    : 'Your finish-line photos'}
              </h2>
              {offers.length > 1 ? (
                <p className="text-sm text-secondary">
                  Your bib pass includes 1 free full-resolution photo. Tap any angle to select or
                  expand.
                </p>
              ) : offers.length === 1 ? (
                <p className="text-sm text-secondary">
                  Preview your watermarked finish-line shot, then tap below to unlock the crisp
                  full-resolution file for free.
                </p>
              ) : null}
            </div>

            {offers.length > 0 ? (
              <span className="badge badge-neutral tnum">
                <Camera size={12} aria-hidden="true" />
                <span>
                  {offers.length} {offers.length === 1 ? 'photo' : 'photos'} matched
                </span>
              </span>
            ) : null}
          </div>

          {offers.length === 0 ? (
            <EmptyState
              icon={<Camera size={22} aria-hidden="true" />}
              title="No photos linked to your bib yet"
              description="Photographers may still be uploading finish-line shots from the course. Tap below to check for newly matched photos."
              action={
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleRefreshMe()}
                  disabled={refreshingMe}
                >
                  <span className={refreshingMe ? 'spin-icon' : undefined} aria-hidden="true">
                    <RefreshCw size={15} />
                  </span>
                  <span>{refreshingMe ? 'Checking…' : 'Check for Photos'}</span>
                </button>
              }
            />
          ) : (
            <div
              className={`claim-gallery-grid${
                offers.length === 1 ? ' claim-gallery-grid--single' : ''
              }`}
            >
              {offers.map((offer, index) => {
                const selectable = isOfferSelectable(offer);
                const isSelected = selectedOfferId === offer.id && selectable;
                const isExpired = offer.isExpired || offer.status === 'expired';
                const aspectStyle =
                  offer.width > 0 && offer.height > 0
                    ? { aspectRatio: `${offer.width} / ${offer.height}` }
                    : { aspectRatio: '3 / 2' };

                // Optimize LCP image priority per modern-web-guidance `optimize-image-priority`:
                // First photo gets fetchPriority="high" (never lazy); offscreen images >= 2 use loading="lazy" alone.
                const isLcpCandidate = index === 0;
                const useLazy = index >= 2;

                return (
                  <article
                    key={offer.id}
                    className="claim-photo-card"
                    data-selected={isSelected ? 'true' : 'false'}
                    data-unavailable={!selectable ? 'true' : 'false'}
                  >
                    <div className="claim-photo-media-wrap">
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        disabled={!selectable}
                        className="claim-photo-select-btn"
                        onClick={() => {
                          if (selectable) {
                            setSelectedOfferId(offer.id);
                            setClaimError(null);
                          }
                        }}
                        aria-label={`Select ${offer.title || `finish-line photo ${offer.photoCode}`}${
                          !selectable ? ' (unavailable)' : ''
                        }`}
                      >
                        <div className="claim-photo-frame" style={aspectStyle}>
                          <img
                            src={getClaimPreviewUrl(offer.id)}
                            alt={
                              offer.title ||
                              `Watermarked finish-line preview ${offer.photoCode}`
                            }
                            width={offer.width > 0 ? offer.width : undefined}
                            height={offer.height > 0 ? offer.height : undefined}
                            fetchPriority={isLcpCandidate ? 'high' : undefined}
                            loading={useLazy ? 'lazy' : undefined}
                            className="claim-photo-img"
                          />
                        </div>

                        <div className="claim-photo-overlay-top">
                          {isSelected ? (
                            <span className="claim-selected-pill">
                              <Check size={13} aria-hidden="true" />
                              <span>Selected</span>
                            </span>
                          ) : isExpired ? (
                            <StatusBadge status="expired" label="Expired" />
                          ) : !selectable ? (
                            <StatusBadge status={offer.status} />
                          ) : (
                            <span />
                          )}
                        </div>
                      </button>

                      {/* Sibling Expand button — never nested inside the selection button */}
                      <button
                        type="button"
                        className="claim-expand-btn"
                        onClick={() => setLightboxOfferId(offer.id)}
                        aria-label={`Expand ${offer.title || `photo ${offer.photoCode}`} full screen`}
                      >
                        <Expand size={17} aria-hidden="true" />
                      </button>
                    </div>

                    <div className="claim-photo-meta">
                      <div className="claim-photo-meta-text">
                        <span className="claim-photo-title">
                          {offer.title || `Finish-line angle ${index + 1}`}
                        </span>
                        <span className="claim-photo-code">
                          {offer.photoCode}
                          {offer.width > 0 && offer.height > 0
                            ? ` · ${offer.width}×${offer.height}`
                            : ''}
                        </span>
                      </div>

                      {selectable ? (
                        <span className="claim-photo-radio-dot" aria-hidden="true">
                          {isSelected ? <Check size={13} /> : null}
                        </span>
                      ) : (
                        <StatusBadge
                          status={isExpired ? 'expired' : offer.status}
                          label={isExpired ? 'Expired' : undefined}
                        />
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* Secondary strip of other bib angles if runner already claimed 1 of multiple */}
      {hasActiveOrSucceededClaim && otherOffers.length > 0 ? (
        <section className="claim-other-angles" aria-labelledby="other-angles-heading">
          <div className="claim-gallery-heading-row">
            <h3 id="other-angles-heading" className="text-sm" style={{ fontWeight: 600 }}>
              Other finish-line previews from Bib #{pass.bibNumber}
            </h3>
            <span className="text-xs text-muted">1 free photo per bib pass</span>
          </div>

          <div className="claim-other-angles-grid">
            {otherOffers.map((offer) => (
              <button
                key={offer.id}
                type="button"
                className="claim-mini-card"
                onClick={() => setLightboxOfferId(offer.id)}
                aria-label={`Preview ${offer.title || offer.photoCode}`}
              >
                <img
                  src={getClaimPreviewUrl(offer.id)}
                  alt={offer.title || `Finish-line preview ${offer.photoCode}`}
                  width={offer.width > 0 ? offer.width : undefined}
                  height={offer.height > 0 ? offer.height : undefined}
                  loading="lazy"
                  className="claim-mini-thumb"
                />
                <div className="claim-mini-caption">
                  <span className="mono">{offer.photoCode}</span>
                  <Expand size={13} aria-hidden="true" />
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* Sticky accessible single primary CTA bar */}
      {showStickyCtaBar ? (
        <div className="claim-cta-bar" role="region" aria-label="Claim selected photo">
          <div className="claim-cta-bar-inner">
            <div className="claim-cta-summary">
              <span className="claim-cta-selected-label">
                {selectedOffer
                  ? selectedOffer.title || `Selected: Photo ${selectedOffer.photoCode}`
                  : selectableOffers.length === 0
                    ? 'No claimable photos available'
                    : 'Tap a photo above to select'}
              </span>
              <span className="claim-cta-subtext">
                {canStartNewClaim
                  ? `Covered by ${event.sponsorName} — no wallet needed`
                  : event.capReached
                    ? `Free photo cap reached for ${event.name}`
                    : 'New claims are currently paused'}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-primary btn-lg claim-cta-btn"
              disabled={
                !canStartNewClaim ||
                selectedOffer === null ||
                !isOfferSelectable(selectedOffer) ||
                submittingClaim
              }
              onClick={() => {
                if (selectedOffer) {
                  void handleSubmitClaim(selectedOffer.id);
                }
              }}
            >
              {submittingClaim ? (
                <>
                  <span className="spin-icon" aria-hidden="true">
                    <Loader2 size={18} />
                  </span>
                  <span>Unlocking your photo…</span>
                </>
              ) : (
                <>
                  <Sparkles size={18} aria-hidden="true" />
                  <span>Claim This Photo Free</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : null}

      {/* Native <dialog> Full-Screen Lightbox */}
      <PhotoLightbox
        offers={offers}
        activeOfferId={lightboxOfferId}
        selectedOfferId={selectedOfferId}
        event={event}
        claim={claim}
        canStartNewClaim={canStartNewClaim}
        submittingClaim={submittingClaim}
        downloading={downloading}
        decryptedPreviewUrl={decryptedPreviewUrl}
        onClose={() => setLightboxOfferId(null)}
        onNavigate={(nextId) => setLightboxOfferId(nextId)}
        onSelectOffer={(id) => {
          setSelectedOfferId(id);
          setClaimError(null);
        }}
        onClaimOffer={(id) => void handleSubmitClaim(id)}
        onDownloadUnlocked={() => void handleDownloadPhoto()}
      />
    </div>
  );
}

export default ClaimPage;
