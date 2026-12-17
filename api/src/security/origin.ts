import { AppError } from '@bibdrop/shared';

export interface OriginCheckRequest {
  headers: {
    origin?: string | string[] | undefined;
    referer?: string | string[] | undefined;
  };
}

function normalizeHttpOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function rejectOrigin(message: string): never {
  throw new AppError(message, 'FORBIDDEN_ORIGIN', 403);
}

/**
 * CSRF protection guard for state-changing cookie-authenticated requests.
 * Checks `Origin` first; falls back to `Referer` origin only when `Origin` is absent.
 * Rejects missing, opaque (`null`), duplicated, malformed, or cross-site origins with HTTP 403.
 */
export function assertSameOriginOrAllowed(
  req: OriginCheckRequest,
  allowedOrigins: Iterable<string>,
): string {
  const allowedSet = new Set<string>();
  for (const candidate of allowedOrigins) {
    const normalized = normalizeHttpOrigin(candidate);
    if (normalized !== null) {
      allowedSet.add(normalized);
    }
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    if (Array.isArray(originHeader)) {
      rejectOrigin('Multiple Origin headers are not permitted');
    }
    const origin = normalizeHttpOrigin(originHeader);
    if (origin === null || !allowedSet.has(origin)) {
      rejectOrigin('Cross-site request blocked: Origin is not allowed');
    }
    return origin;
  }

  const refererHeader = req.headers.referer;
  if (refererHeader !== undefined) {
    if (Array.isArray(refererHeader)) {
      rejectOrigin('Multiple Referer headers are not permitted');
    }
    const refererOrigin = normalizeHttpOrigin(refererHeader);
    if (refererOrigin === null || !allowedSet.has(refererOrigin)) {
      rejectOrigin('Cross-site request blocked: Referer origin is not allowed');
    }
    return refererOrigin;
  }

  rejectOrigin('Missing Origin or Referer header on state-changing request');
}
