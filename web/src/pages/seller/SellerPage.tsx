import { Camera, LogOut, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiClientError } from '../../api/http';
import {
  getGalleryHealth,
  getGalleryNode,
  getGallerySummary,
  getSellerMe,
  listGalleryOffers,
  sellerLogout,
} from '../../api/seller-api';
import type {
  GalleryHealthResponse,
  GalleryNodeResponse,
  GalleryOfferItem,
  GallerySummaryResponse,
  PaginationMeta,
} from '../../api/types';
import { SkeletonCard } from '../../components/Skeleton';
import { useToast } from '../../components/Toast';
import { isGalleryOfflineError } from './gallery-errors';
import { GalleryOfflineView } from './GalleryOfflineView';
import { OffersGallerySection, type StatusFilterValue } from './OffersGallerySection';
import { PackPhotoPanel } from './PackPhotoPanel';
import { SellerKpiStrip } from './SellerKpiStrip';
import { SellerLoginView } from './SellerLoginView';
import { SellerNodePanel } from './SellerNodePanel';
import './seller.css';

const OFFERS_PAGE_SIZE = 12;
const OFFLINE_POLL_INTERVAL_MS = 10_000;
const SEARCH_DEBOUNCE_MS = 250;

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  pageSize: OFFERS_PAGE_SIZE,
  total: 0,
  totalPages: 0,
  hasNextPage: false,
  hasPrevPage: false,
  nextCursor: null,
};

type SellerViewState =
  | { phase: 'probing' }
  | { phase: 'offline'; reason: string; lastCheckedAtMs: number }
  | { phase: 'unauthenticated'; health: GalleryHealthResponse }
  | { phase: 'authenticated'; health: GalleryHealthResponse };

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function SellerPage() {
  const toast = useToast();

  const [view, setView] = useState<SellerViewState>({ phase: 'probing' });
  const [checkingConnection, setCheckingConnection] = useState(false);

  // Dashboard data (only populated when authenticated)
  const [summary, setSummary] = useState<GallerySummaryResponse | null>(null);
  const [node, setNode] = useState<GalleryNodeResponse | null>(null);
  const [offers, setOffers] = useState<GalleryOfferItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>(EMPTY_PAGINATION);

  const [overviewLoading, setOverviewLoading] = useState(false);
  const [offersLoading, setOffersLoading] = useState(false);
  const [refreshingLive, setRefreshingLive] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  // Offers filter & pagination state
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('All');
  const [page, setPage] = useState(1);
  const [offersReloadTick, setOffersReloadTick] = useState(0);

  const authExpiredNotifiedRef = useRef(false);
  const offersAbortRef = useRef<AbortController | null>(null);
  const nextOffersRefreshRef = useRef(false);

  const resetDashboardData = useCallback(() => {
    setSummary(null);
    setNode(null);
    setOffers([]);
    setPagination(EMPTY_PAGINATION);
  }, []);

  const probeHealthAndAuth = useCallback(
    async (options?: { signal?: AbortSignal; notifyOnReconnect?: boolean; manual?: boolean }) => {
      const signal = options?.signal;
      if (options?.manual) {
        setCheckingConnection(true);
      }

      try {
        const probe = await getGalleryHealth(signal);
        if (signal?.aborted) {
          return;
        }

        if (!probe.online) {
          setView({
            phase: 'offline',
            reason: probe.reason,
            lastCheckedAtMs: Date.now(),
          });
          if (options?.manual) {
            toast.warning('Seller Gallery still offline', probe.reason);
          }
          return;
        }

        try {
          const me = await getSellerMe(signal);
          if (signal?.aborted) {
            return;
          }
          if (options?.notifyOnReconnect) {
            toast.success('Seller Gallery reconnected', 'Local photographer service (:4020) is back online.');
          }
          authExpiredNotifiedRef.current = false;
          setView({
            phase: me.authenticated ? 'authenticated' : 'unauthenticated',
            health: probe.data,
          });
        } catch (err) {
          if (isAbortError(err) || signal?.aborted) {
            return;
          }
          if (isGalleryOfflineError(err)) {
            setView({
              phase: 'offline',
              reason: 'Seller Gallery service (:4020) is offline or unreachable',
              lastCheckedAtMs: Date.now(),
            });
            return;
          }
          setView({ phase: 'unauthenticated', health: probe.data });
        }
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          return;
        }
        setView({
          phase: 'offline',
          reason: err instanceof Error ? err.message : 'Seller Gallery service is unreachable',
          lastCheckedAtMs: Date.now(),
        });
      } finally {
        if (options?.manual && !signal?.aborted) {
          setCheckingConnection(false);
        }
      }
    },
    [toast],
  );

  const handleServerOffline = useCallback(() => {
    offersAbortRef.current?.abort();
    resetDashboardData();
    setView({
      phase: 'offline',
      reason: 'Seller Gallery service (:4020) stopped or became unreachable',
      lastCheckedAtMs: Date.now(),
    });
  }, [resetDashboardData]);

  const handleUnauthorized = useCallback(() => {
    offersAbortRef.current?.abort();
    resetDashboardData();
    setView((prev) => {
      if (prev.phase === 'authenticated') {
        return { phase: 'unauthenticated', health: prev.health };
      }
      return prev;
    });
    if (!authExpiredNotifiedRef.current) {
      authExpiredNotifiedRef.current = true;
      toast.warning('Studio session expired', 'Sign in again with your operator token.');
    }
  }, [resetDashboardData, toast]);

  // Initial mount probe
  useEffect(() => {
    const controller = new AbortController();
    void probeHealthAndAuth({ signal: controller.signal });
    return () => controller.abort();
  }, [probeHealthAndAuth]);

  // Gentle periodic 10s poll while Gallery is offline (paused when browser tab is hidden)
  const isOffline = view.phase === 'offline';
  useEffect(() => {
    if (!isOffline) {
      return;
    }
    let activeController: AbortController | null = null;
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      activeController?.abort();
      activeController = new AbortController();
      void probeHealthAndAuth({
        signal: activeController.signal,
        notifyOnReconnect: true,
      });
    }, OFFLINE_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
      activeController?.abort();
    };
  }, [isOffline, probeHealthAndAuth]);

  // Debounce search input (250ms) and reset page to 1 when search text changes
  useEffect(() => {
    const trimmed = searchInput.trim();
    const timer = window.setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== trimmed) {
          setPage(1);
        }
        return trimmed;
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const isAuthenticated = view.phase === 'authenticated';

  const fetchOverview = useCallback(
    async (options?: { refresh?: boolean; signal?: AbortSignal }) => {
      const signal = options?.signal;
      const refresh = options?.refresh ?? false;
      setOverviewLoading(true);
      try {
        const [summaryRes, nodeRes, healthRes] = await Promise.allSettled([
          getGallerySummary({ refresh }, signal),
          getGalleryNode(signal),
          getGalleryHealth(signal),
        ]);

        if (signal?.aborted) {
          return false;
        }

        // Check for network/proxy drop or session expiration first.
        for (const res of [summaryRes, nodeRes]) {
          if (res.status === 'rejected') {
            if (isGalleryOfflineError(res.reason)) {
              handleServerOffline();
              return false;
            }
            if (isApiClientError(res.reason) && res.reason.status === 401) {
              handleUnauthorized();
              return false;
            }
          }
        }

        if (healthRes.status === 'fulfilled') {
          if (!healthRes.value.online) {
            handleServerOffline();
            return false;
          }
          const latestHealth = healthRes.value.data;
          setView((prev) =>
            prev.phase === 'authenticated' ? { phase: 'authenticated', health: latestHealth } : prev,
          );
        }

        if (summaryRes.status === 'fulfilled') {
          setSummary(summaryRes.value);
        }
        if (nodeRes.status === 'fulfilled') {
          setNode(nodeRes.value);
        }
        return true;
      } finally {
        if (!signal?.aborted) {
          setOverviewLoading(false);
        }
      }
    },
    [handleServerOffline, handleUnauthorized],
  );

  const fetchOffers = useCallback(
    async (options?: {
      refresh?: boolean;
      search?: string;
      status?: StatusFilterValue;
      page?: number;
      signal?: AbortSignal;
    }) => {
      const signal = options?.signal;
      setOffersLoading(true);
      try {
        const res = await listGalleryOffers(
          {
            search: options?.search ? options.search : undefined,
            status: options?.status && options.status !== 'All' ? options.status : undefined,
            page: options?.page ?? 1,
            limit: OFFERS_PAGE_SIZE,
            refresh: options?.refresh ?? false,
          },
          signal,
        );
        if (signal?.aborted) {
          return true;
        }
        setOffers(res.items);
        setPagination(res.pagination);
        return true;
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          return false;
        }
        if (isGalleryOfflineError(err)) {
          handleServerOffline();
          return false;
        }
        if (isApiClientError(err)) {
          if (err.status === 401) {
            handleUnauthorized();
            return false;
          }
          toast.error('Failed to load staged offers', err.message);
        } else {
          toast.error(
            'Failed to load staged offers',
            err instanceof Error ? err.message : 'Unexpected error',
          );
        }
        return false;
      } finally {
        if (!signal?.aborted) {
          setOffersLoading(false);
        }
      }
    },
    [handleServerOffline, handleUnauthorized, toast],
  );

  // Load summary + node in parallel upon entering authenticated state
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const controller = new AbortController();
    void fetchOverview({ refresh: false, signal: controller.signal });
    return () => controller.abort();
  }, [isAuthenticated, fetchOverview]);

  // Load offers whenever authenticated or query filters/page change
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const refresh = nextOffersRefreshRef.current;
    nextOffersRefreshRef.current = false;

    offersAbortRef.current?.abort();
    const controller = new AbortController();
    offersAbortRef.current = controller;
    void fetchOffers({
      refresh,
      search: debouncedSearch,
      status: statusFilter,
      page,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [isAuthenticated, debouncedSearch, statusFilter, page, offersReloadTick, fetchOffers]);

  const handleRefreshLiveInvoices = useCallback(
    async (showToast = true) => {
      if (!isAuthenticated) {
        return;
      }
      offersAbortRef.current?.abort();
      const offersController = new AbortController();
      offersAbortRef.current = offersController;

      setRefreshingLive(true);
      try {
        const [overviewOk, offersOk] = await Promise.all([
          fetchOverview({ refresh: true }),
          fetchOffers({
            refresh: true,
            search: debouncedSearch,
            status: statusFilter,
            page,
            signal: offersController.signal,
          }),
        ]);
        if (showToast && overviewOk && offersOk) {
          toast.info('Live invoices refreshed', 'Polled current invoice states directly from your Fiber node.');
        }
      } finally {
        setRefreshingLive(false);
      }
    },
    [isAuthenticated, fetchOverview, fetchOffers, debouncedSearch, statusFilter, page, toast],
  );

  const handleAfterPack = useCallback(() => {
    void fetchOverview({ refresh: true });
    nextOffersRefreshRef.current = true;
    if (page !== 1) {
      setPage(1);
    } else {
      setOffersReloadTick((tick) => tick + 1);
    }
  }, [fetchOverview, page]);

  const handleAfterRepair = useCallback(() => {
    void handleRefreshLiveInvoices(false);
  }, [handleRefreshLiveInvoices]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await sellerLogout();
    } catch (err) {
      if (isGalleryOfflineError(err)) {
        handleServerOffline();
        return;
      }
      // Continue clearing local UI session state even if cookie was already expired.
    } finally {
      setSigningOut(false);
    }

    offersAbortRef.current?.abort();
    resetDashboardData();
    toast.info('Signed out', 'Operator session cookie cleared.');
    setView((prev) =>
      prev.phase === 'authenticated' ? { phase: 'unauthenticated', health: prev.health } : prev,
    );
  };

  const handleStatusFilterChange = (next: StatusFilterValue) => {
    setStatusFilter(next);
    setPage(1);
  };

  const health = view.phase === 'authenticated' || view.phase === 'unauthenticated' ? view.health : null;

  return (
    <div className="container seller-page animate-enter">
      {/* Page Header */}
      <header className="seller-header">
        <div>
          <div className="page-eyebrow">
            <Camera size={13} aria-hidden="true" />
            <span>Photographer Studio · Local Service :4020</span>
          </div>
          <h1 className="page-title">Seller Photo Gallery</h1>
          <p className="page-subtitle">
            Strip EXIF and encrypt race masters locally against your Fiber node, monitor live
            invoice settlement, and repair ciphertext without double-charging.
          </p>
        </div>

        {view.phase === 'authenticated' && health ? (
          <div className="seller-header-actions">
            <span
              className="seller-status-pill"
              data-state={health.nodeConnected ? 'online' : 'degraded'}
            >
              <span
                className={health.nodeConnected ? 'live-dot live-dot-pulse' : 'live-dot'}
                aria-hidden="true"
              />
              <span>Gallery Online</span>
              <span className="seller-status-pill-sep" aria-hidden="true">
                ·
              </span>
              <span>{health.nodeConnected ? 'Node Connected' : 'Node Disconnected'}</span>
              {health.pubkeyMasked ? (
                <>
                  <span className="seller-status-pill-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="seller-pubkey-chip">{health.pubkeyMasked}</span>
                </>
              ) : null}
            </span>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleRefreshLiveInvoices(true)}
              disabled={refreshingLive}
            >
              <RefreshCw
                size={14}
                className={refreshingLive ? 'spin-icon' : undefined}
                aria-hidden="true"
              />
              <span>{refreshingLive ? 'Refreshing…' : 'Refresh Live Invoices'}</span>
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void handleSignOut()}
              disabled={signingOut}
            >
              <LogOut size={14} aria-hidden="true" />
              <span>{signingOut ? 'Signing Out…' : 'Sign Out'}</span>
            </button>
          </div>
        ) : view.phase === 'offline' ? (
          <div className="seller-header-actions">
            <span className="seller-status-pill" data-state="offline">
              <span className="live-dot" aria-hidden="true" />
              <span>Gallery Offline</span>
            </span>
          </div>
        ) : null}
      </header>

      {/* State-Driven Body */}
      {view.phase === 'probing' ? (
        <div className="stack" aria-busy="true" aria-label="Probing Seller Gallery service">
          <SkeletonCard lines={4} />
        </div>
      ) : view.phase === 'offline' ? (
        <GalleryOfflineView
          reason={view.reason}
          checking={checkingConnection}
          lastCheckedAtMs={view.lastCheckedAtMs}
          onRetry={() => void probeHealthAndAuth({ manual: true, notifyOnReconnect: true })}
        />
      ) : view.phase === 'unauthenticated' ? (
        <SellerLoginView
          health={view.health}
          onAuthenticated={() => {
            authExpiredNotifiedRef.current = false;
            toast.success('Signed in to Photographer Studio', 'Loading live Fiber invoices and staged offers.');
            setView({ phase: 'authenticated', health: view.health });
          }}
          onServerOffline={handleServerOffline}
        />
      ) : (
        <div className="stack-lg animate-enter">
          {/* Seller Fiber Node & Liquidity Summary */}
          <SellerNodePanel node={node} loading={overviewLoading} />

          {/* Live Earnings & Invoice KPI Strip */}
          <SellerKpiStrip summary={summary} loading={overviewLoading} />

          {/* Split Workspace: Pack & Stage Photo + Staged Offers Gallery */}
          <div className="seller-workspace">
            <PackPhotoPanel
              onPacked={handleAfterPack}
              onUnauthorized={handleUnauthorized}
              onServerOffline={handleServerOffline}
            />

            <OffersGallerySection
              offers={offers}
              pagination={pagination}
              summary={summary}
              loading={offersLoading}
              refreshing={refreshingLive}
              searchInput={searchInput}
              onSearchInputChange={setSearchInput}
              statusFilter={statusFilter}
              onStatusFilterChange={handleStatusFilterChange}
              onPageChange={setPage}
              onRepaired={handleAfterRepair}
              onUnauthorized={handleUnauthorized}
              onServerOffline={handleServerOffline}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default SellerPage;
