import { AlertTriangle, CheckCircle2, Clock, Coins, Images } from 'lucide-react';
import type { GallerySummaryResponse } from '../../api/types';
import { Skeleton } from '../../components/Skeleton';
import { formatShannonsToCkb } from '../../lib/format';

export interface SellerKpiStripProps {
  summary: GallerySummaryResponse | null;
  loading: boolean;
}

export function SellerKpiStrip({ summary, loading }: SellerKpiStripProps) {
  if (loading && !summary) {
    return (
      <section className="stack-sm" aria-label="Earnings and Invoice Metrics" aria-busy="true">
        <div className="seller-kpi-grid">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="seller-kpi-card">
              <Skeleton width="52%" height={12} />
              <Skeleton width="66%" height={28} />
              <Skeleton width="84%" height={12} />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (!summary) {
    return null;
  }

  const openPendingCount = summary.openCount + summary.receivedCount;

  return (
    <section className="stack-sm" aria-label="Live Earnings and Invoice Summary">
      {!summary.fiberReachable ? (
        <div className="callout callout-warning" role="status">
          <AlertTriangle
            size={17}
            style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
            aria-hidden="true"
          />
          <div>
            <strong>Seller Fiber node (fnn.exe) is currently unreachable.</strong>{' '}
            <span className="text-secondary">
              Live invoice status polling is degraded ({summary.unknownCount} unknown), while local
              offer records and already-staged Sponsor offers remain intact.
            </span>
          </div>
        </div>
      ) : null}

      <div className="seller-kpi-grid animate-stagger">
        <article className="seller-kpi-card" data-highlight="emerald">
          <div className="seller-kpi-top">
            <span className="stat-label">Paid Invoices</span>
            <span className="seller-kpi-icon" aria-hidden="true">
              <CheckCircle2 size={16} />
            </span>
          </div>
          <div className="seller-kpi-value">{summary.paidCount}</div>
          <p className="seller-kpi-sub">
            Settled on your Fiber node · stays constant during repeat downloads
          </p>
        </article>

        <article className="seller-kpi-card">
          <div className="seller-kpi-top">
            <span className="stat-label">Total Earned</span>
            <span className="seller-kpi-icon" aria-hidden="true">
              <Coins size={16} />
            </span>
          </div>
          <div className="seller-kpi-value">
            {formatShannonsToCkb(summary.totalEarnedShannons, { unit: 'tCKB' })}
          </div>
          <p className="seller-kpi-sub">
            Exact settled revenue across {summary.paidCount}{' '}
            {summary.paidCount === 1 ? 'paid invoice' : 'paid invoices'}
          </p>
        </article>

        <article className="seller-kpi-card">
          <div className="seller-kpi-top">
            <span className="stat-label">Open / Pending</span>
            <span className="seller-kpi-icon" aria-hidden="true">
              <Clock size={16} />
            </span>
          </div>
          <div className="seller-kpi-value">{openPendingCount}</div>
          <p className="seller-kpi-sub">
            {summary.openCount} open · {summary.receivedCount} received (in-flight)
          </p>
        </article>

        <article className="seller-kpi-card">
          <div className="seller-kpi-top">
            <span className="stat-label">Staged / Expired</span>
            <span className="seller-kpi-icon" aria-hidden="true">
              <Images size={16} />
            </span>
          </div>
          <div className="seller-kpi-value">{summary.totalOffers}</div>
          <p className="seller-kpi-sub">
            {summary.stagedRemote} staged remote · {summary.expiredCount} expired
            {summary.cancelledCount > 0 ? ` · ${summary.cancelledCount} cancelled` : ''}
          </p>
        </article>
      </div>
    </section>
  );
}
