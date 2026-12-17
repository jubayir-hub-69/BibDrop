import { ValidationError } from './errors.js';

/** 1 CKB = 100,000,000 shannons (10^8). */
export const SHANNONS_PER_CKB = 100_000_000n;

/** Maximum fractional decimal places supported by CKB formatting/parsing. */
export const MAX_CKB_DECIMALS = 8;

/** Maximum unsigned 64-bit integer (CKB on-chain cell capacity bound). */
export const MAX_U64_SHANNONS = (1n << 64n) - 1n;

/** Maximum non-UDT CKB payment/funding amount in Fiber v0.10.1 (`amount < u64::MAX`, strict). */
export const MAX_FIBER_CKB_SHANNONS = MAX_U64_SHANNONS - 1n;

/** Maximum unsigned 128-bit integer (Fiber JSON-RPC amount bound). */
export const MAX_U128_SHANNONS = (1n << 128n) - 1n;

const CANONICAL_HEX_QUANTITY_RE = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/;
const CANONICAL_LOWER_HEX_QUANTITY_RE = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const LOOSE_HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const LOOSE_LOWER_HEX_QUANTITY_RE = /^0x[0-9a-f]+$/;
const DECIMAL_UINT_RE = /^[0-9]+$/;
const CANONICAL_DECIMAL_UINT_RE = /^(?:0|[1-9][0-9]*)$/;
const CKB_DECIMAL_RE = /^[0-9]+(?:\.[0-9]{1,8})?$/;

export interface ShannonBoundsOptions {
  /** Inclusive upper bound. Defaults to `MAX_U128_SHANNONS` for general helpers or `MAX_U64_SHANNONS` for CKB parsing. */
  max?: bigint;
  /** Whether `0n` is permitted. Defaults to `true`. */
  allowZero?: boolean;
  /** Human-readable label for error messages. */
  label?: string;
}

export interface HexQuantityOptions {
  /** Inclusive upper bound. Defaults to `MAX_U128_SHANNONS`. */
  max?: bigint;
  /** Reject redundant leading zeros (e.g. `0x01`, `0x00`). Defaults to `true` per CKB/Fiber JSON-RPC spec. */
  strict?: boolean;
  /** Reject uppercase `A-F` hex digits (matching Fiber `U*Hex` canonical output). Defaults to `false`. */
  requireLowercase?: boolean;
  /** Human-readable label for error messages. */
  label?: string;
}

export interface FormatCkbOptions {
  /** Strip trailing zeros after the decimal point. Defaults to `true`. */
  trimTrailingZeros?: boolean;
  /** Minimum fractional digits to keep (0..8). Defaults to `0`. */
  minDecimals?: number;
  /** Append ` CKB` suffix. Defaults to `false`. */
  includeUnit?: boolean;
}

function assertBigInt(value: unknown, label: string): asserts value is bigint {
  if (typeof value !== 'bigint') {
    throw new ValidationError(`${label} must be a bigint`);
  }
}

export function assertNonNegativeShannons(
  value: bigint,
  label = 'shannons',
  max: bigint = MAX_U128_SHANNONS,
): bigint {
  assertBigInt(value, label);
  if (value < 0n) {
    throw new ValidationError(`${label} must not be negative`);
  }
  if (value > max) {
    throw new ValidationError(`${label} exceeds maximum allowed value (${max.toString(10)})`);
  }
  return value;
}

export function assertPositiveShannons(
  value: bigint,
  label = 'shannons',
  max: bigint = MAX_U128_SHANNONS,
): bigint {
  assertNonNegativeShannons(value, label, max);
  if (value === 0n) {
    throw new ValidationError(`${label} must be greater than zero`);
  }
  return value;
}

export function addShannons(a: bigint, b: bigint, max: bigint = MAX_U128_SHANNONS): bigint {
  assertNonNegativeShannons(a, 'left operand', max);
  assertNonNegativeShannons(b, 'right operand', max);
  const sum = a + b;
  if (sum > max) {
    throw new ValidationError('Shannon addition overflow');
  }
  return sum;
}

export function subShannons(a: bigint, b: bigint): bigint {
  assertNonNegativeShannons(a, 'left operand');
  assertNonNegativeShannons(b, 'right operand');
  if (b > a) {
    throw new ValidationError('Shannon subtraction underflow');
  }
  return a - b;
}

export function mulShannons(
  amount: bigint,
  count: bigint | number,
  max: bigint = MAX_U128_SHANNONS,
): bigint {
  assertNonNegativeShannons(amount, 'amount', max);
  let factor: bigint;
  if (typeof count === 'bigint') {
    factor = count;
  } else if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
    factor = BigInt(count);
  } else {
    throw new ValidationError('count must be a non-negative safe integer or bigint');
  }
  if (factor < 0n) {
    throw new ValidationError('count must not be negative');
  }
  const product = amount * factor;
  if (product > max) {
    throw new ValidationError('Shannon multiplication overflow');
  }
  return product;
}

/**
 * Encodes a non-negative bigint as a canonical CKB/Fiber JSON-RPC hex quantity:
 * `0x0` for zero, or `0x` followed by minimal lowercase hex with no leading zeros.
 */
export function bigintToHexQuantity(value: bigint, max: bigint = MAX_U128_SHANNONS): `0x${string}` {
  assertNonNegativeShannons(value, 'quantity', max);
  return `0x${value.toString(16)}`;
}

/**
 * Parses a CKB/Fiber JSON-RPC `0x`-prefixed hex quantity into a `bigint`.
 */
export function hexQuantityToBigInt(hex: string, options?: HexQuantityOptions): bigint {
  const label = options?.label ?? 'hex quantity';
  const max = options?.max ?? MAX_U128_SHANNONS;
  const strict = options?.strict ?? true;
  const requireLowercase = options?.requireLowercase ?? false;

  if (typeof hex !== 'string') {
    throw new ValidationError(`${label} must be a string`);
  }
  const pattern = strict
    ? requireLowercase
      ? CANONICAL_LOWER_HEX_QUANTITY_RE
      : CANONICAL_HEX_QUANTITY_RE
    : requireLowercase
      ? LOOSE_LOWER_HEX_QUANTITY_RE
      : LOOSE_HEX_QUANTITY_RE;
  if (!pattern.test(hex)) {
    throw new ValidationError(
      strict
        ? requireLowercase
          ? `${label} must be a canonical lowercase 0x-prefixed hex quantity without leading zeros`
          : `${label} must be a canonical 0x-prefixed hex quantity without leading zeros`
        : requireLowercase
          ? `${label} must be a lowercase 0x-prefixed hex quantity`
          : `${label} must be a 0x-prefixed hex quantity`,
    );
  }
  const value = BigInt(hex);
  if (value > max) {
    throw new ValidationError(`${label} exceeds maximum allowed value (${max.toString(10)})`);
  }
  return value;
}

/**
 * Formats a non-negative shannon amount as a decimal CKB string without using floating point.
 */
export function formatCkb(shannons: bigint, options?: FormatCkbOptions): string {
  assertNonNegativeShannons(shannons, 'shannons');
  const trimTrailingZeros = options?.trimTrailingZeros ?? true;
  const minDecimals = options?.minDecimals ?? 0;
  if (!Number.isInteger(minDecimals) || minDecimals < 0 || minDecimals > MAX_CKB_DECIMALS) {
    throw new ValidationError(`minDecimals must be an integer between 0 and ${MAX_CKB_DECIMALS}`);
  }

  const whole = shannons / SHANNONS_PER_CKB;
  const fracRaw = (shannons % SHANNONS_PER_CKB).toString(10).padStart(MAX_CKB_DECIMALS, '0');
  let frac = fracRaw;
  if (trimTrailingZeros) {
    frac = fracRaw.replace(/0+$/, '');
    if (frac.length < minDecimals) {
      frac = frac.padEnd(minDecimals, '0');
    }
  }

  const formatted = frac.length > 0 ? `${whole.toString(10)}.${frac}` : whole.toString(10);
  return options?.includeUnit ? `${formatted} CKB` : formatted;
}

/**
 * Parses a decimal CKB string (up to 8 fractional digits) into integer shannons using pure BigInt math.
 * Rejects non-strings (including JS number floats), scientific notation, >8 decimal places,
 * negatives, signs, NaN/Infinity, commas/underscores, and values exceeding `max` (default `MAX_U64_SHANNONS`).
 */
export function parseCkbToShannons(input: string, options?: ShannonBoundsOptions): bigint {
  const label = options?.label ?? 'CKB amount';
  const max = options?.max ?? MAX_U64_SHANNONS;
  const allowZero = options?.allowZero ?? true;

  if (typeof input !== 'string') {
    throw new ValidationError(`${label} must be a decimal string (numeric floats are not accepted)`);
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${label} must not be empty`);
  }
  if (!CKB_DECIMAL_RE.test(trimmed)) {
    throw new ValidationError(
      `${label} must be a non-negative base-10 decimal with at most ${MAX_CKB_DECIMALS} fractional digits`,
    );
  }

  const dotIndex = trimmed.indexOf('.');
  const wholePart = dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? '' : trimmed.slice(dotIndex + 1);
  const paddedFrac = fracPart.padEnd(MAX_CKB_DECIMALS, '0');

  const shannons = BigInt(wholePart) * SHANNONS_PER_CKB + BigInt(paddedFrac);
  if (!allowZero && shannons === 0n) {
    throw new ValidationError(`${label} must be greater than zero`);
  }
  if (shannons > max) {
    throw new ValidationError(`${label} exceeds maximum allowed shannons (${max.toString(10)})`);
  }
  return shannons;
}

/**
 * Serializes a non-negative shannon bigint into a JSON-safe base-10 integer string.
 */
export function shannonsToDecimalString(
  value: bigint,
  max: bigint = MAX_U128_SHANNONS,
  label = 'shannons',
): string {
  assertNonNegativeShannons(value, label, max);
  return value.toString(10);
}

export interface DecimalStringOptions extends ShannonBoundsOptions {
  /** Reject redundant leading zeros (e.g. `"0010"`). Defaults to `true`. */
  strict?: boolean;
}

/**
 * Parses a JSON-safe base-10 integer string of shannons into a `bigint`.
 * Rejects decimals/floats, negatives, whitespace, NaN/Infinity, and overflow.
 */
export function decimalStringToShannons(input: string, options?: DecimalStringOptions): bigint {
  const label = options?.label ?? 'shannons';
  const max = options?.max ?? MAX_U128_SHANNONS;
  const allowZero = options?.allowZero ?? true;
  const strict = options?.strict ?? true;

  if (typeof input !== 'string') {
    throw new ValidationError(`${label} must be a decimal integer string`);
  }
  const pattern = strict ? CANONICAL_DECIMAL_UINT_RE : DECIMAL_UINT_RE;
  if (!pattern.test(input)) {
    throw new ValidationError(
      strict
        ? `${label} must be a canonical non-negative integer string without leading zeros`
        : `${label} must be a non-negative integer string`,
    );
  }
  const value = BigInt(input);
  if (!allowZero && value === 0n) {
    throw new ValidationError(`${label} must be greater than zero`);
  }
  if (value > max) {
    throw new ValidationError(`${label} exceeds maximum allowed shannons (${max.toString(10)})`);
  }
  return value;
}
