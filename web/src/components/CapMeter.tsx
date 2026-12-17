import { CheckCircle2, AlertTriangle } from 'lucide-react';
import type { FiberCurrency } from '../api/types';
import {
  computePercentScaled,
  formatShannonsWithCurrency,
} from '../lib/format';

export interface CapMeterProps {
  capShannons: string;
  spentShannons: string;
  reservedShannons: string;
  remainingShannons: string;
  currency?: FiberCurrency;
  reconciliationInvariantOk?: boolean;
  label?: string;
}

export function CapMeter({
  capShannons,
  spentShannons,
  reservedShannons,
  remainingShannons,
  currency = 'Fibt',
  reconciliationInvariantOk,
  label = 'Sponsor Budget Cap',
}: CapMeterProps) {
  const spentPct = computePercentScaled(spentShannons, capShannons);
  const rawReservedPct = computePercentScaled(reservedShannons, capShannons);
  const reservedPct = Math.min(rawReservedPct, Math.max(0, 100 - spentPct));
  const usedPct = Math.min(100, Math.round((spentPct + reservedPct) * 10) / 10);

  return (
    <div className="cap-meter">
      <div className="cap-meter-header">
        <div className="cluster-sm">
          <span className="stat-label">{label}</span>
          <span className="text-xs text-muted tnum">({usedPct}% committed)</span>
        </div>

        <div className="cluster-sm">
          <span className="text-sm tnum" style={{ fontWeight: 600 }}>
            {formatShannonsWithCurrency(capShannons, currency)}
          </span>
          {reconciliationInvariantOk !== undefined ? (
            reconciliationInvariantOk ? (
              <span
                className="badge badge-success"
                title="Event totals match SUM(claims) and SUM(ledger_entries)"
              >
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>Invariant OK</span>
              </span>
            ) : (
              <span
                className="badge badge-danger"
                title="Ledger and event balance reconciliation mismatch"
              >
                <AlertTriangle size={12} aria-hidden="true" />
                <span>Invariant Mismatch</span>
              </span>
            )
          ) : null}
        </div>
      </div>

      <div
        className="cap-meter-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(usedPct)}
      >
        <div
          className="cap-meter-segment cap-meter-spent"
          style={{ width: `${spentPct}%` }}
          title={`Spent: ${formatShannonsWithCurrency(spentShannons, currency)}`}
        />
        <div
          className="cap-meter-segment cap-meter-reserved"
          style={{ width: `${reservedPct}%` }}
          title={`Reserved: ${formatShannonsWithCurrency(reservedShannons, currency)}`}
        />
      </div>

      <div className="cap-meter-legend">
        <div className="cap-meter-item">
          <span className="cap-meter-item-label">
            <span className="cap-meter-swatch" style={{ background: 'var(--success)' }} />
            Settled / Spent
          </span>
          <span className="cap-meter-item-value">
            {formatShannonsWithCurrency(spentShannons, currency)}
          </span>
        </div>

        <div className="cap-meter-item">
          <span className="cap-meter-item-label">
            <span className="cap-meter-swatch" style={{ background: 'var(--warning)' }} />
            Reserved In-Flight
          </span>
          <span className="cap-meter-item-value">
            {formatShannonsWithCurrency(reservedShannons, currency)}
          </span>
        </div>

        <div className="cap-meter-item">
          <span className="cap-meter-item-label">
            <span className="cap-meter-swatch" style={{ background: 'var(--bg-surface-3)' }} />
            Available Remaining
          </span>
          <span className="cap-meter-item-value">
            {formatShannonsWithCurrency(remainingShannons, currency)}
          </span>
        </div>
      </div>
    </div>
  );
}
