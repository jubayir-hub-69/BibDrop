import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { getLedgerCsvUrl, listLedger } from '../../api/admin-api';
import type {
  AdminPageResult,
  EventSummaryDto,
  LedgerEntryDto,
  LedgerEntryType,
} from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { Pagination } from '../../components/Pagination';
import { SkeletonTableRows } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import {
  formatDateTime,
  formatShannonsWithCurrency,
  maskHex,
} from '../../lib/format';
import { formatApiError, isAuthExpiredError, shannonsSign, useDebouncedValue } from './utils';

const LEDGER_PAGE_SIZE = 30;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function deltaClass(val: string): string {
  const sign = shannonsSign(val);
  if (sign === 'pos') {
    return 'sponsor-delta-pos';
  }
  if (sign === 'neg') {
    return 'sponsor-delta-neg';
  }
  return 'sponsor-delta-zero';
}

export interface LedgerTabProps {
  summary: EventSummaryDto;
  refreshNonce: number;
  onAuthExpired: () => void;
}

export function LedgerTab({ summary, refreshNonce, onAuthExpired }: LedgerTabProps) {
  const { event } = summary;
  const currency = event.currency;

  const [entryType, setEntryType] = useState<LedgerEntryType | ''>('');
  const [claimIdInput, setClaimIdInput] = useState('');
  const debouncedClaimId = useDebouncedValue(claimIdInput.trim(), 250);
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminPageResult<LedgerEntryDto> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  const claimIdInvalid = debouncedClaimId.length > 0 && !SAFE_ID_RE.test(debouncedClaimId);

  useEffect(() => {
    setPage(1);
  }, [event.id, entryType, debouncedClaimId]);

  const fetchLedger = useCallback(
    async (signal: AbortSignal) => {
      if (claimIdInvalid) {
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await listLedger(
          event.id,
          {
            page,
            limit: LEDGER_PAGE_SIZE,
            entryType: entryType || undefined,
            claimId: debouncedClaimId || undefined,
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
        setError(formatApiError(err, 'Unable to load ledger entries.'));
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [event.id, page, entryType, debouncedClaimId, claimIdInvalid, onAuthExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchLedger(controller.signal);
    return () => controller.abort();
  }, [fetchLedger, refreshNonce, localRefresh]);

  const items = data?.items ?? [];
  const csvUrl = getLedgerCsvUrl(event.id);

  return (
    <div className="stack">
      {/* Reconciliation Invariant Summary Card */}
      <section className="card" aria-labelledby="ledger-invariant-heading">
        <div className="card-header">
          <div className="cluster-sm">
            <h2
              id="ledger-invariant-heading"
              style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}
            >
              Double-Entry Reconciliation Audit
            </h2>
            {summary.reconciliationInvariantOk ? (
              <span className="badge badge-success">
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>Invariant Verified</span>
              </span>
            ) : (
              <span className="badge badge-danger">
                <AlertTriangle size={12} aria-hidden="true" />
                <span>Invariant Mismatch</span>
              </span>
            )}
          </div>

          <a
            href={csvUrl}
            download={`ledger-${event.slug}.csv`}
            className="btn btn-secondary btn-sm no-print"
          >
            <Download size={14} aria-hidden="true" />
            <span>Export Ledger CSV</span>
          </a>
        </div>

        <div className="card-body-compact">
          <div className="sponsor-invariant-grid">
            <div className="sponsor-mini-stat">
              <span className="sponsor-mini-label">Budget Cap Cross-Check</span>
              <span className="sponsor-mini-value">
                {formatShannonsWithCurrency(event.capShannons, currency)}
              </span>
              <span className="sponsor-mini-sub">
                Ledger sum: {formatShannonsWithCurrency(summary.ledgerCapSumShannons, currency)}
              </span>
            </div>

            <div className="sponsor-mini-stat">
              <span className="sponsor-mini-label">Reserved In-Flight Cross-Check</span>
              <span className="sponsor-mini-value">
                {formatShannonsWithCurrency(event.reservedShannons, currency)}
              </span>
              <span className="sponsor-mini-sub">
                Claims: {formatShannonsWithCurrency(summary.claimsReservedSumShannons, currency)} ·
                Ledger: {formatShannonsWithCurrency(summary.ledgerReservedSumShannons, currency)}
              </span>
            </div>

            <div className="sponsor-mini-stat">
              <span className="sponsor-mini-label">Settled Spent Cross-Check</span>
              <span className="sponsor-mini-value">
                {formatShannonsWithCurrency(event.spentShannons, currency)}
              </span>
              <span className="sponsor-mini-sub">
                Claims: {formatShannonsWithCurrency(summary.claimsSpentSumShannons, currency)} ·
                Ledger: {formatShannonsWithCurrency(summary.ledgerSpentSumShannons, currency)}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Filters & Refresh */}
      <div className="sponsor-toolbar">
        <div className="sponsor-filters">
          <select
            className="select sponsor-filter-select"
            value={entryType}
            onChange={(e) => setEntryType(e.target.value as LedgerEntryType | '')}
            aria-label="Filter by ledger entry type"
          >
            <option value="">All entry types</option>
            <option value="cap_set">Cap Set</option>
            <option value="cap_updated">Cap Updated</option>
            <option value="reserve">Reserve</option>
            <option value="settle">Settle</option>
            <option value="fee_refund">Fee Refund</option>
            <option value="release">Release</option>
            <option value="repair_flagged">Repair Flagged</option>
            <option value="repair_resolved">Repair Resolved</option>
          </select>

          <div className="sponsor-search-wrap">
            <Search size={15} className="sponsor-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input mono"
              value={claimIdInput}
              onChange={(e) => setClaimIdInput(e.target.value)}
              placeholder="Filter by exact Claim ID…"
              aria-label="Filter ledger by Claim ID"
              aria-invalid={claimIdInvalid ? 'true' : 'false'}
            />
          </div>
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

      {claimIdInvalid ? (
        <div className="sponsor-field-error">
          <AlertCircle size={13} aria-hidden="true" />
          <span>Claim ID may contain only letters, digits, hyphens, and underscores.</span>
        </div>
      ) : null}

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
          icon={<BookOpen size={22} aria-hidden="true" />}
          title={entryType || debouncedClaimId ? 'No matching ledger entries' : 'No ledger entries'}
          description={
            entryType || debouncedClaimId
              ? 'Clear the entry type or claim ID filter to view the complete audit trail.'
              : 'Every cap change, reservation, settlement, fee refund, release, and repair event is recorded here.'
          }
        />
      ) : (
        <>
          <div
            className="sponsor-table-region"
            tabIndex={0}
            role="region"
            aria-label="Double-entry ledger table"
          >
            <table className="sponsor-table">
              <thead>
                <tr>
                  <th scope="col" data-numeric="true">
                    ID
                  </th>
                  <th scope="col">Entry Type</th>
                  <th scope="col" data-numeric="true">
                    Delta Cap
                  </th>
                  <th scope="col" data-numeric="true">
                    Delta Reserved
                  </th>
                  <th scope="col" data-numeric="true">
                    Delta Spent
                  </th>
                  <th scope="col">Payment Hash</th>
                  <th scope="col">Note / Claim</th>
                  <th scope="col">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {loading && data === null ? (
                  <SkeletonTableRows rows={6} columns={8} />
                ) : (
                  items.map((entry) => (
                    <tr key={entry.id}>
                      <th scope="row" data-numeric="true">
                        <span className="mono tnum">#{entry.id}</span>
                      </th>

                      <td data-label="Entry Type">
                        <StatusBadge status={entry.entryType} />
                      </td>

                      <td data-label="Delta Cap" data-numeric="true">
                        <span className={`mono tnum ${deltaClass(entry.deltaCapShannons)}`}>
                          {formatShannonsWithCurrency(entry.deltaCapShannons, currency, {
                            signed: true,
                          })}
                        </span>
                      </td>

                      <td data-label="Delta Reserved" data-numeric="true">
                        <span className={`mono tnum ${deltaClass(entry.deltaReservedShannons)}`}>
                          {formatShannonsWithCurrency(entry.deltaReservedShannons, currency, {
                            signed: true,
                          })}
                        </span>
                      </td>

                      <td data-label="Delta Spent" data-numeric="true">
                        <span className={`mono tnum ${deltaClass(entry.deltaSpentShannons)}`}>
                          {formatShannonsWithCurrency(entry.deltaSpentShannons, currency, {
                            signed: true,
                          })}
                        </span>
                      </td>

                      <td data-label="Payment Hash">
                        {entry.paymentHash ? (
                          <span className="sponsor-mono-chip" title={entry.paymentHash}>
                            {maskHex(entry.paymentHash)}
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>

                      <td data-label="Note / Claim">
                        <div className="sponsor-cell-stack">
                          <span className="text-xs">{entry.note ?? '—'}</span>
                          {entry.claimId ? (
                            <span className="sponsor-cell-sub mono">claim: {entry.claimId}</span>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Timestamp">
                        <time className="text-xs text-secondary tnum">
                          {formatDateTime(entry.createdAtMs)}
                        </time>
                      </td>
                    </tr>
                  ))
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
              itemLabel="entries"
            />
          ) : null}
        </>
      )}
    </div>
  );
}
