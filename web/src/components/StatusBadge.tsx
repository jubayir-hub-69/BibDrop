export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'accent' | 'neutral';

export interface StatusSpec {
  label: string;
  tone: StatusTone;
  pulse?: boolean;
}

const STATUS_MAP: Record<string, StatusSpec> = {
  // Payout statuses
  pending: { label: 'Pending', tone: 'warning', pulse: true },
  dispatching: { label: 'Dispatching', tone: 'info', pulse: true },
  inflight: { label: 'In Flight', tone: 'info', pulse: true },
  unknown_outcome: { label: 'Needs Review', tone: 'warning', pulse: true },
  succeeded: { label: 'Paid', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },

  // Delivery statuses
  locked: { label: 'Locked', tone: 'neutral' },
  unlocked: { label: 'Unlocked', tone: 'success' },
  delivered: { label: 'Delivered', tone: 'success' },
  needs_repair: { label: 'Needs Repair', tone: 'warning', pulse: true },

  // Offer statuses
  staged: { label: 'Staged', tone: 'info' },
  claimed: { label: 'Claimed', tone: 'success' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Revoked', tone: 'danger' },
  repair_pending: { label: 'Repair Pending', tone: 'warning', pulse: true },

  // Event & Pass & Photographer statuses
  active: { label: 'Active', tone: 'success' },
  paused: { label: 'Paused', tone: 'warning' },
  closed: { label: 'Closed', tone: 'neutral' },

  // Fiber invoice statuses (PascalCase)
  Open: { label: 'Open', tone: 'info' },
  Received: { label: 'Received', tone: 'warning', pulse: true },
  Paid: { label: 'Paid', tone: 'success' },
  Cancelled: { label: 'Cancelled', tone: 'danger' },
  Expired: { label: 'Expired', tone: 'neutral' },
  Unknown: { label: 'Unknown', tone: 'warning' },

  // Ledger entry types
  cap_set: { label: 'Cap Set', tone: 'info' },
  cap_updated: { label: 'Cap Updated', tone: 'info' },
  reserve: { label: 'Reserve', tone: 'warning' },
  settle: { label: 'Settle', tone: 'success' },
  fee_refund: { label: 'Fee Refund', tone: 'success' },
  release: { label: 'Release', tone: 'neutral' },
  repair_flagged: { label: 'Repair Flagged', tone: 'warning' },
  repair_resolved: { label: 'Repair Resolved', tone: 'success' },
};

export interface StatusBadgeProps {
  status: string;
  label?: string;
  tone?: StatusTone;
  pulse?: boolean;
  className?: string;
}

export function StatusBadge({
  status,
  label,
  tone,
  pulse,
  className,
}: StatusBadgeProps) {
  const mapped = STATUS_MAP[status];
  const resolvedTone: StatusTone = tone ?? mapped?.tone ?? 'neutral';
  const resolvedLabel =
    label ?? mapped?.label ?? status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const shouldPulse = pulse ?? mapped?.pulse ?? false;

  return (
    <span className={`badge badge-${resolvedTone}${className ? ` ${className}` : ''}`}>
      <span
        className={shouldPulse ? 'live-dot live-dot-pulse' : 'badge-dot'}
        aria-hidden="true"
      />
      <span>{resolvedLabel}</span>
    </span>
  );
}
