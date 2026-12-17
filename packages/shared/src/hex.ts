import { ValidationError } from './errors.js';

const HEX_CHARS_RE = /^[0-9a-fA-F]*$/;

export function strip0x(hex: string): string {
  if (hex.startsWith('0x') || hex.startsWith('0X')) {
    return hex.slice(2);
  }
  return hex;
}

/**
 * Validates an even-length hex string (accepting an optional `0x` prefix)
 * and returns lowercase hex without `0x`.
 */
export function normalizeHex(hex: string, label = 'hex value'): string {
  if (typeof hex !== 'string') {
    throw new ValidationError(`${label} must be a string`);
  }
  const body = strip0x(hex);
  if (body.length === 0 || body.length % 2 !== 0 || !HEX_CHARS_RE.test(body)) {
    throw new ValidationError(`${label} must be a valid non-empty even-length hex string`);
  }
  return body.toLowerCase();
}

/**
 * Validates a hex string representing exactly `byteLength` bytes (optional `0x` prefix)
 * and returns lowercase hex without `0x`.
 */
export function normalizeHexFixed(hex: string, byteLength: number, label = 'hex value'): string {
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    throw new ValidationError('byteLength must be a positive integer');
  }
  const normalized = normalizeHex(hex, label);
  const expectedChars = byteLength * 2;
  if (normalized.length !== expectedChars) {
    throw new ValidationError(
      `${label} must be exactly ${byteLength} bytes (${expectedChars} hex chars), got ${normalized.length / 2} bytes`,
    );
  }
  return normalized;
}

export function isValidHex(hex: unknown, byteLength?: number): hex is string {
  if (typeof hex !== 'string') {
    return false;
  }
  const body = strip0x(hex);
  if (body.length === 0 || body.length % 2 !== 0 || !HEX_CHARS_RE.test(body)) {
    return false;
  }
  if (byteLength !== undefined) {
    return body.length === byteLength * 2;
  }
  return true;
}

export function to0xHex(hex: string, label = 'hex value'): `0x${string}` {
  return `0x${normalizeHex(hex, label)}`;
}

/**
 * Produces a display-safe masked version of a hex string for receipts, UI, and logs.
 * Never returns the full underlying value.
 */
export function maskHex(hex: string, visible = 6): string {
  if (typeof hex !== 'string') {
    return '****';
  }
  const trimmed = hex.trim();
  const hasPrefix = trimmed.startsWith('0x') || trimmed.startsWith('0X');
  const prefix = hasPrefix ? '0x' : '';
  const body = hasPrefix ? trimmed.slice(2) : trimmed;
  if (body.length === 0) {
    return `${prefix}****`;
  }
  const keep = Number.isInteger(visible) && visible > 0 ? visible : 1;
  if (body.length <= 4) {
    return `${prefix}****`;
  }
  if (body.length <= keep * 2 + 2) {
    const edge = Math.max(1, Math.min(2, Math.floor((body.length - 1) / 2)));
    return `${prefix}${body.slice(0, edge)}...${body.slice(-edge)}`;
  }
  return `${prefix}${body.slice(0, keep)}...${body.slice(-keep)}`;
}
