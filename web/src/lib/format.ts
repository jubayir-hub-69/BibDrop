import {
  type FiberCurrency,
  MAX_U64_SHANNONS,
  formatCkb,
  maskHex,
  parseCkbToShannons,
} from '@bibdrop/shared/browser';

export { maskHex };

/** Signed 64-bit SQLite integer maximum accepted by Sponsor & Seller APIs. */
export const MAX_SQLITE_INT64_SHANNONS = 9_223_372_036_854_775_807n;

const SIGNED_INT_RE = /^([+-])?(0|[1-9][0-9]*)$/;

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function currencyUnitLabel(currency: FiberCurrency | string | undefined): string {
  switch (currency) {
    case 'Fibb':
      return 'CKB';
    case 'Fibd':
      return 'dCKB';
    case 'Fibt':
    default:
      return 'tCKB';
  }
}

export interface FormatShannonsOptions {
  /** Minimum fractional decimals to show (0..8). Defaults to 0. */
  minDecimals?: number;
  /** Strip trailing fractional zeros beyond minDecimals. Defaults to true. */
  trimTrailingZeros?: boolean;
  /** Prefix positive non-zero values with `+` (useful for ledger deltas). */
  signed?: boolean;
  /** Append a unit suffix (e.g. `tCKB` or `CKB`). If `unit` is set, appends it automatically unless `includeUnit` is false. */
  unit?: string;
  /** Append unit suffix (defaults to true when `unit` is explicitly provided, else false). */
  includeUnit?: boolean;
}

/**
 * Formats a canonical base-10 shannon string (signed or unsigned) or bigint
 * as exact decimal CKB using pure BigInt arithmetic from `@bibdrop/shared/browser`.
 * Never uses floating-point arithmetic.
 */
export function formatShannonsToCkb(
  input: string | bigint | null | undefined,
  options?: FormatShannonsOptions,
): string {
  if (input === null || input === undefined) {
    return '—';
  }

  let value: bigint;
  if (typeof input === 'bigint') {
    value = input;
  } else {
    const trimmed = input.trim();
    const match = SIGNED_INT_RE.exec(trimmed);
    if (!match) {
      return '—';
    }
    const sign = match[1];
    const digits = match[2];
    if (digits === undefined) {
      return '—';
    }
    const magnitude = BigInt(digits);
    value = sign === '-' ? -magnitude : magnitude;
  }

  const isNegative = value < 0n;
  const absValue = isNegative ? -value : value;

  const formatted = formatCkb(absValue, {
    trimTrailingZeros: options?.trimTrailingZeros ?? true,
    minDecimals: options?.minDecimals ?? 0,
    includeUnit: false,
  });

  const prefix = isNegative ? '-' : options?.signed && value > 0n ? '+' : '';
  const shouldIncludeUnit =
    options?.includeUnit !== undefined ? options.includeUnit : options?.unit !== undefined;
  const unit = options?.unit ?? 'tCKB';

  return shouldIncludeUnit ? `${prefix}${formatted} ${unit}` : `${prefix}${formatted}`;
}

export function formatShannonsWithCurrency(
  input: string | bigint | null | undefined,
  currency: FiberCurrency | string = 'Fibt',
  options?: Omit<FormatShannonsOptions, 'unit' | 'includeUnit'>,
): string {
  return formatShannonsToCkb(input, {
    ...options,
    unit: currencyUnitLabel(currency),
    includeUnit: true,
  });
}

export type ParseCkbInputResult =
  | { ok: true; shannons: bigint; shannonsString: string }
  | { ok: false; error: string };

export interface SafeParseCkbOptions {
  allowZero?: boolean;
  max?: bigint;
  label?: string;
}

/**
 * Parses user-entered decimal CKB text into exact integer shannons (`bigint` + base-10 string)
 * via `@bibdrop/shared/browser`'s `parseCkbToShannons`. Never uses floating-point math.
 */
export function safeParseCkbInput(
  input: string,
  options?: SafeParseCkbOptions,
): ParseCkbInputResult {
  const max = options?.max ?? MAX_SQLITE_INT64_SHANNONS;
  const clampedMax = max > MAX_U64_SHANNONS ? MAX_U64_SHANNONS : max;
  try {
    const shannons = parseCkbToShannons(input, {
      allowZero: options?.allowZero ?? false,
      max: clampedMax,
      label: options?.label ?? 'CKB amount',
    });
    return {
      ok: true,
      shannons,
      shannonsString: shannons.toString(10),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Enter a valid CKB amount (up to 8 decimals)',
    };
  }
}

/**
 * Computes exact integer percentage (0..100, 2 decimal precision via scaled BigInt)
 * for budget progress bars without floating-point overflow on large u64 values.
 */
export function computePercentScaled(part: string | bigint, total: string | bigint): number {
  try {
    const p = typeof part === 'bigint' ? part : BigInt(part);
    const t = typeof total === 'bigint' ? total : BigInt(total);
    if (t <= 0n || p <= 0n) {
      return 0;
    }
    if (p >= t) {
      return 100;
    }
    const basisPoints = (p * 10_000n) / t;
    return Number(basisPoints) / 100;
  } catch {
    return 0;
  }
}

export function formatRelativeTime(
  ms: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return '—';
  }
  const diffMs = nowMs - ms;
  const absSeconds = Math.floor(Math.abs(diffMs) / 1000);
  const isFuture = diffMs < 0;

  if (absSeconds < 15) {
    return 'just now';
  }
  if (absSeconds < 60) {
    return isFuture ? `in ${absSeconds}s` : `${absSeconds}s ago`;
  }
  const minutes = Math.floor(absSeconds / 60);
  if (minutes < 60) {
    return isFuture ? `in ${minutes}m` : `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return isFuture ? `in ${hours}h` : `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return isFuture ? `in ${days}d` : `${days}d ago`;
  }
  return shortDateFormatter.format(new Date(ms));
}

export function formatDateTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return '—';
  }
  return dateTimeFormatter.format(new Date(ms));
}

export function formatCountdown(
  expiresAtMs: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs)) {
    return '—';
  }
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) {
    return 'Expired';
  }
  const totalSeconds = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}
