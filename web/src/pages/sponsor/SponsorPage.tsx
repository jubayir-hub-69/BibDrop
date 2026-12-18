import {
  AlertCircle,
  BookOpen,
  Camera,
  FileCheck2,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  adminLogout,
  getAdminMe,
  getAdminNode,
  getEvent,
  listEvents,
  listOffers,
  listPasses,
  listPhotographers,
  triggerReconcile,
} from '../../api/admin-api';
import { isApiClientError } from '../../api/http';
import type {
  AdminAuthSessionDto,
  AdminNodeResponse,
  EventAdminDto,
  EventSummaryDto,
  OfferAdminDto,
  PassAdminDto,
  PhotographerDto,
} from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { SkeletonCard } from '../../components/Skeleton';
import { useToast } from '../../components/Toast';
import { formatDateTime } from '../../lib/format';
import { ClaimsTab, type LookupMaps, RepairQueueTab } from './ClaimsTab';
import { LedgerTab } from './LedgerTab';
import { BudgetOverviewCard, EventFormModal, FiberNodeCard } from './OverviewCards';
import {
  type IssuedPassBatch,
  IssuedPassesQrModal,
  PassesTab,
  QrPrintSheet,
} from './PassesTab';
import { PhotographersOffersTab } from './PhotographersOffersTab';
import { SponsorAuthCard } from './SponsorAuthCard';
import { formatApiError, isAuthExpiredError } from './utils';
import './sponsor.css';

type AuthState = 'checking' | 'unauthenticated' | 'authenticated';
type SponsorTabId = 'claims' | 'passes' | 'photographers' | 'repair' | 'ledger';

const WORKSPACE_TABS = [
  { id: 'claims', label: 'Claims', icon: FileCheck2 },
  { id: 'passes', label: 'Passes & QR', icon: QrCode },
  { id: 'photographers', label: 'Photographers & Offers', icon: Camera },
  { id: 'repair', label: 'Repair Queue', icon: Wrench },
  { id: 'ledger', label: 'Ledger & Audit', icon: BookOpen },
] as const;

const MAX_LOOKUP_CACHE = 5000;

export function SponsorPage() {
  const toast = useToast();
  const tabIdPrefix = useId();
  const eventSelectId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [authState, setAuthState] = useState<AuthState>('checking');
  const [session, setSession] = useState<AdminAuthSessionDto | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [events, setEvents] = useState<EventAdminDto[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [summary, setSummary] = useState<EventSummaryDto | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [node, setNode] = useState<AdminNodeResponse | null>(null);
  const [nodeLoading, setNodeLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  const [photographers, setPhotographers] = useState<PhotographerDto[]>([]);
  const [photographersLoading, setPhotographersLoading] = useState(false);

  // Bounded lookup caches for Bib # and Photo Code enrichment on Claims / Repair Queue
  const [passesCache, setPassesCache] = useState<Map<string, PassAdminDto>>(() => new Map());
  const [offersCache, setOffersCache] = useState<Map<string, OfferAdminDto>>(() => new Map());

  const [activeTab, setActiveTab] = useState<SponsorTabId>('claims');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [signingOut, setSigningOut] = useState(false);

  // Modals
  const [eventModalMode, setEventModalMode] = useState<'create' | 'edit' | null>(null);
  const [lastIssuedBatch, setLastIssuedBatch] = useState<IssuedPassBatch | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [printPage, setPrintPage] = useState(1);
  const [printBatchSize, setPrintBatchSize] = useState(24);

  const resetOperatorData = useCallback(() => {
    setSession(null);
    setEvents([]);
    setSelectedEventId('');
    setSummary(null);
    setNode(null);
    setPhotographers([]);
    setPassesCache(new Map());
    setOffersCache(new Map());
    setLastIssuedBatch(null);
    setQrModalOpen(false);
    setEventModalMode(null);
    setPageError(null);
  }, []);

  const handleAuthExpired = useCallback(() => {
    resetOperatorData();
    setAuthNotice('Your sponsor session expired. Please sign in again.');
    setAuthState('unauthenticated');
  }, [resetOperatorData]);

  // 1. Check active admin session on mount
  useEffect(() => {
    const controller = new AbortController();
    getAdminMe(controller.signal)
      .then((me) => {
        if (controller.signal.aborted) {
          return;
        }
        setSession(me);
        setAuthNotice(null);
        setAuthState('authenticated');
      })
      .catch((err) => {
        if (controller.signal.aborted) {
          return;
        }
        if (isApiClientError(err) && (err.networkError || err.status === 404)) {
          setAuthNotice(
            'Sponsor API is offline on this deployment. Connect a live Sponsor API backend (or run locally on :4000), then sign in below.',
          );
        }
        setAuthState('unauthenticated');
      });

    return () => controller.abort();
  }, []);

  // 2. Load events list + live Fiber node status in parallel once authenticated
  const loadEventsAndNode = useCallback(
    async (signal?: AbortSignal, preferredEventId?: string) => {
      setEventsLoading(true);
      setNodeLoading(true);
      setPageError(null);

      const [eventsRes, nodeRes] = await Promise.allSettled([
        listEvents(undefined, signal),
        getAdminNode(signal),
      ]);

      if (signal?.aborted) {
        return;
      }

      if (
        (eventsRes.status === 'rejected' && isAuthExpiredError(eventsRes.reason)) ||
        (nodeRes.status === 'rejected' && isAuthExpiredError(nodeRes.reason))
      ) {
        handleAuthExpired();
        return;
      }

      if (eventsRes.status === 'fulfilled') {
        const list = eventsRes.value.events;
        setEvents(list);
        setSelectedEventId((prev) => {
          const target = preferredEventId ?? prev;
          if (target && list.some((e) => e.id === target)) {
            return target;
          }
          const firstActive = list.find((e) => e.status === 'active');
          return firstActive?.id ?? list[0]?.id ?? '';
        });
      } else {
        setPageError(formatApiError(eventsRes.reason, 'Unable to load sponsor events.'));
      }

      if (nodeRes.status === 'fulfilled') {
        setNode(nodeRes.value);
      }

      setEventsLoading(false);
      setNodeLoading(false);
    },
    [handleAuthExpired],
  );

  useEffect(() => {
    if (authState !== 'authenticated') {
      return;
    }
    const controller = new AbortController();
    void loadEventsAndNode(controller.signal);
    return () => controller.abort();
  }, [authState, loadEventsAndNode, refreshNonce]);

  // 3. Load selected event summary, photographers, and warm Bib/Offer lookup maps in parallel
  useEffect(() => {
    if (authState !== 'authenticated' || !selectedEventId) {
      setSummary(null);
      setPhotographers([]);
      return;
    }

    const controller = new AbortController();
    setSummaryLoading(true);
    setPhotographersLoading(true);

    Promise.allSettled([
      getEvent(selectedEventId, controller.signal),
      listPhotographers(selectedEventId, controller.signal),
      listPasses(selectedEventId, { page: 1, limit: 200 }, controller.signal),
      listOffers(selectedEventId, { page: 1, limit: 200 }, controller.signal),
    ]).then(([eventRes, phRes, passesRes, offersRes]) => {
      if (controller.signal.aborted) {
        return;
      }

      if (
        (eventRes.status === 'rejected' && isAuthExpiredError(eventRes.reason)) ||
        (phRes.status === 'rejected' && isAuthExpiredError(phRes.reason))
      ) {
        handleAuthExpired();
        return;
      }

      if (eventRes.status === 'fulfilled') {
        setSummary(eventRes.value.summary);
        const updatedEvent = eventRes.value.event;
        setEvents((prev) =>
          prev.map((item) => (item.id === updatedEvent.id ? updatedEvent : item)),
        );
      } else {
        setPageError(formatApiError(eventRes.reason, 'Unable to load event summary.'));
      }

      if (phRes.status === 'fulfilled') {
        setPhotographers(phRes.value.photographers);
      }

      if (passesRes.status === 'fulfilled') {
        setPassesCache(() => {
          const next = new Map<string, PassAdminDto>();
          for (const p of passesRes.value.items) {
            next.set(p.id, p);
          }
          return next;
        });
      }

      if (offersRes.status === 'fulfilled') {
        setOffersCache(() => {
          const next = new Map<string, OfferAdminDto>();
          for (const o of offersRes.value.items) {
            next.set(o.id, o);
          }
          return next;
        });
      }

      setSummaryLoading(false);
      setPhotographersLoading(false);
    });

    return () => controller.abort();
  }, [authState, selectedEventId, refreshNonce, handleAuthExpired]);

  const mergePassesCache = useCallback((items: readonly PassAdminDto[]) => {
    if (items.length === 0) {
      return;
    }
    setPassesCache((prev) => {
      const next = new Map(prev);
      for (const p of items) {
        next.set(p.id, p);
      }
      if (next.size > MAX_LOOKUP_CACHE) {
        const excess = next.size - MAX_LOOKUP_CACHE;
        const keys = next.keys();
        for (let i = 0; i < excess; i += 1) {
          const k = keys.next().value;
          if (k !== undefined) {
            next.delete(k);
          }
        }
      }
      return next;
    });
  }, []);

  const mergeOffersCache = useCallback((items: readonly OfferAdminDto[]) => {
    if (items.length === 0) {
      return;
    }
    setOffersCache((prev) => {
      const next = new Map(prev);
      for (const o of items) {
        next.set(o.id, o);
      }
      if (next.size > MAX_LOOKUP_CACHE) {
        const excess = next.size - MAX_LOOKUP_CACHE;
        const keys = next.keys();
        for (let i = 0; i < excess; i += 1) {
          const k = keys.next().value;
          if (k !== undefined) {
            next.delete(k);
          }
        }
      }
      return next;
    });
  }, []);

  const lookups = useMemo<LookupMaps>(() => {
    const photographersById = new Map<string, PhotographerDto>();
    for (const p of photographers) {
      photographersById.set(p.id, p);
    }
    return {
      passesById: passesCache,
      offersById: offersCache,
      photographersById,
    };
  }, [passesCache, offersCache, photographers]);

  const selectedEvent = useMemo(
    () =>
      summary?.event ??
      events.find((e) => e.id === selectedEventId) ??
      null,
    [summary, events, selectedEventId],
  );

  const handleGlobalRefresh = () => {
    setRefreshNonce((n) => n + 1);
  };

  const handleRunReconcile = async () => {
    setReconciling(true);
    try {
      const res = await triggerReconcile();
      toast.success(
        'Reconciler pass complete',
        `Runs: ${res.stats.totalRuns} · Settled: ${res.stats.totalSettled} · Recovered: ${res.stats.totalRecovered}`,
      );
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      if (isAuthExpiredError(err)) {
        handleAuthExpired();
        return;
      }
      toast.error('Reconciler error', formatApiError(err));
    } finally {
      setReconciling(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await adminLogout();
    } catch {
      // Clear client state even if session already expired server-side
    } finally {
      setSigningOut(false);
      resetOperatorData();
      setAuthNotice(null);
      setAuthState('unauthenticated');
      toast.info('Signed out of Sponsor Console');
    }
  };

  const handleSelectTab = (tabId: SponsorTabId, index?: number) => {
    setActiveTab(tabId);
    const tabBtn = index !== undefined ? tabRefs.current[index] : null;
    tabBtn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  // Manual keyboard navigation fallback for browsers without native `focusgroup`
  // Uses selection-by-activation: arrow keys move focus without triggering server fetches until Enter/Space/Click.
  const handleTablistKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = tabRefs.current.findIndex((el) => el === document.activeElement);
    if (currentIndex === -1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % WORKSPACE_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = WORKSPACE_TABS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const target = tabRefs.current[nextIndex];
      target?.focus();
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const handleIssuedPasses = (batch: IssuedPassBatch) => {
    setLastIssuedBatch(batch);
    setPrintPage(1);
    setQrModalOpen(true);
  };

  // Initial session probe loading state
  if (authState === 'checking') {
    return (
      <div className="container stack animate-enter" aria-busy="true" aria-label="Checking sponsor session">
        <SkeletonCard lines={4} />
        <div className="sponsor-overview-grid">
          <SkeletonCard lines={5} />
          <SkeletonCard lines={5} />
        </div>
      </div>
    );
  }

  // Unauthenticated gate
  if (authState === 'unauthenticated') {
    return (
      <SponsorAuthCard
        notice={authNotice}
        onAuthenticated={(newSession) => {
          setSession(newSession);
          setAuthNotice(null);
          setAuthState('authenticated');
          toast.success('Signed in to Sponsor Console');
        }}
      />
    );
  }

  const needsRepairCount = summary?.claims.needsRepair ?? 0;
  const qrPrintActive = qrModalOpen && lastIssuedBatch !== null;
  const tablistAttrs = { focusgroup: 'tablist nomemory' } as Record<string, string>;

  return (
    <div
      className="container sponsor-page animate-enter"
      data-qr-print-active={qrPrintActive ? 'true' : 'false'}
    >
      <div className="sponsor-screen-chrome stack-lg">
        {/* 1. Authenticated Header Bar */}
        <header className="sponsor-header no-print">
          <div className="sponsor-header-title">
            <div className="page-eyebrow">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>Sponsor Console</span>
              {session ? (
                <span className="text-muted" style={{ textTransform: 'none', letterSpacing: 0 }}>
                  · Session until {formatDateTime(session.expiresAtMs)}
                </span>
              ) : null}
            </div>
            <h1 className="page-title">Race Event Administration</h1>
          </div>

          <div className="sponsor-header-controls">
            {events.length > 0 ? (
              <div className="sponsor-event-picker">
                <label htmlFor={eventSelectId} className="sr-only">
                  Select race event
                </label>
                <select
                  id={eventSelectId}
                  className="select"
                  value={selectedEventId}
                  onChange={(e) => {
                    setSelectedEventId(e.target.value);
                    setSummary(null);
                    setPassesCache(new Map());
                    setOffersCache(new Map());
                  }}
                  aria-label="Select race event"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name} ({ev.status})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setEventModalMode('create')}
            >
              <Plus size={15} aria-hidden="true" />
              <span>New Event</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleGlobalRefresh}
              disabled={eventsLoading || summaryLoading || nodeLoading}
            >
              <RefreshCw
                size={14}
                className={eventsLoading || summaryLoading || nodeLoading ? 'spin-icon' : undefined}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void handleSignOut()}
              disabled={signingOut}
            >
              <LogOut size={14} aria-hidden="true" />
              <span>{signingOut ? 'Signing out…' : 'Sign Out'}</span>
            </button>
          </div>
        </header>

        {pageError ? (
          <div className="callout callout-danger" role="alert">
            <AlertCircle
              size={17}
              style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <span>{pageError}</span>
          </div>
        ) : null}

        {/* 2. Top Overview Grid */}
        {!eventsLoading && events.length === 0 ? (
          <div className="sponsor-overview-grid">
            <EmptyState
              icon={<ShieldCheck size={22} aria-hidden="true" />}
              title="No race events created yet"
              description="Create your first sponsored race event with a hard tCKB budget cap, per-photo price, and Fiber fee policy."
              action={
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setEventModalMode('create')}
                >
                  <Plus size={16} aria-hidden="true" />
                  <span>Create First Race Event</span>
                </button>
              }
            />
            <FiberNodeCard
              node={node}
              loading={nodeLoading}
              reconciling={reconciling}
              onRunReconcile={() => void handleRunReconcile()}
            />
          </div>
        ) : (
          <div className="sponsor-overview-grid">
            <BudgetOverviewCard
              summary={summary}
              loading={summaryLoading || eventsLoading}
              onEditEvent={() => setEventModalMode('edit')}
              onOpenRepairQueue={() => setActiveTab('repair')}
            />
            <FiberNodeCard
              node={node}
              loading={nodeLoading}
              reconciling={reconciling}
              onRunReconcile={() => void handleRunReconcile()}
            />
          </div>
        )}

        {/* 3. 5-Tab Server-Paginated Workspace */}
        {selectedEvent ? (
          <section className="sponsor-workspace" aria-label="Event management workspace">
            <div
              className="sponsor-tablist no-print"
              role="tablist"
              aria-label="Sponsor console tabs"
              onKeyDown={handleTablistKeyDown}
              {...tablistAttrs}
            >
              {WORKSPACE_TABS.map((tab, idx) => {
                const Icon = tab.icon;
                const isSelected = activeTab === tab.id;
                const tabDomId = `${tabIdPrefix}-tab-${tab.id}`;
                const focusStartAttr = isSelected
                  ? ({ focusgroupstart: '' } as Record<string, string>)
                  : {};

                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    id={tabDomId}
                    type="button"
                    role="tab"
                    className="sponsor-tab"
                    aria-selected={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => handleSelectTab(tab.id, idx)}
                    {...focusStartAttr}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{tab.label}</span>
                    {tab.id === 'repair' && needsRepairCount > 0 ? (
                      <span
                        className="sponsor-tab-count sponsor-tab-count-alert"
                        aria-label={`${needsRepairCount} claims need repair`}
                      >
                        {needsRepairCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div
              className="sponsor-tabpanel"
              role="tabpanel"
              aria-labelledby={`${tabIdPrefix}-tab-${activeTab}`}
            >
              {activeTab === 'claims' ? (
                <ClaimsTab
                  eventId={selectedEvent.id}
                  currency={selectedEvent.currency}
                  lookups={lookups}
                  refreshNonce={refreshNonce}
                  onAuthExpired={handleAuthExpired}
                />
              ) : null}

              {activeTab === 'passes' ? (
                <PassesTab
                  event={selectedEvent}
                  refreshNonce={refreshNonce}
                  lastIssuedBatch={lastIssuedBatch}
                  onIssuedPasses={handleIssuedPasses}
                  onReopenQrSheet={() => setQrModalOpen(true)}
                  onPassesLoaded={mergePassesCache}
                  onDataMutated={handleGlobalRefresh}
                  onAuthExpired={handleAuthExpired}
                />
              ) : null}

              {activeTab === 'photographers' ? (
                <PhotographersOffersTab
                  eventId={selectedEvent.id}
                  currency={selectedEvent.currency}
                  photographers={photographers}
                  photographersLoading={photographersLoading}
                  refreshNonce={refreshNonce}
                  onPhotographersChanged={handleGlobalRefresh}
                  onOffersLoaded={mergeOffersCache}
                  onAuthExpired={handleAuthExpired}
                />
              ) : null}

              {activeTab === 'repair' ? (
                <RepairQueueTab
                  eventId={selectedEvent.id}
                  currency={selectedEvent.currency}
                  lookups={lookups}
                  refreshNonce={refreshNonce}
                  onAuthExpired={handleAuthExpired}
                />
              ) : null}

              {activeTab === 'ledger' ? (
                summary ? (
                  <LedgerTab
                    summary={summary}
                    refreshNonce={refreshNonce}
                    onAuthExpired={handleAuthExpired}
                  />
                ) : (
                  <SkeletonCard lines={5} />
                )
              ) : null}
            </div>
          </section>
        ) : null}
      </div>

      {/* Create / Edit Event Modal */}
      <EventFormModal
        open={eventModalMode !== null}
        mode={eventModalMode ?? 'create'}
        event={eventModalMode === 'edit' ? selectedEvent : null}
        currency={node?.currency ?? selectedEvent?.currency ?? 'Fibt'}
        onClose={() => setEventModalMode(null)}
        onSaved={(saved, mode) => {
          setEvents((prev) =>
            mode === 'create'
              ? [saved, ...prev.filter((item) => item.id !== saved.id)]
              : prev.map((item) => (item.id === saved.id ? saved : item)),
          );
          if (mode === 'create') {
            setSelectedEventId(saved.id);
          }
          setRefreshNonce((n) => n + 1);
        }}
        onAuthExpired={handleAuthExpired}
      />

      {/* One-Time Issued Passes & Printable QR Modal */}
      <IssuedPassesQrModal
        open={qrModalOpen}
        batch={lastIssuedBatch}
        printPage={printPage}
        printBatchSize={printBatchSize}
        onPrintPageChange={setPrintPage}
        onPrintBatchSizeChange={setPrintBatchSize}
        onClose={() => setQrModalOpen(false)}
      />

      {/* Dedicated Multi-Page Print Sheet rendered outside <dialog> */}
      {qrPrintActive && lastIssuedBatch ? (
        <QrPrintSheet
          batch={lastIssuedBatch}
          printPage={printPage}
          printBatchSize={printBatchSize}
        />
      ) : null}
    </div>
  );
}

export default SponsorPage;
