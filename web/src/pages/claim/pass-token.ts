import { exchangePassSession, getClaimMe } from '../../api/claim-api';
import { ApiClientError, isApiClientError } from '../../api/http';
import type { ClaimMeResponse } from '../../api/types';

/**
 * Extracts a raw runner pass token from:
 * - a URL hash fragment (`#abc`, `#token=abc`)
 * - a full or relative claim link (`https://example.com/claim#abc`, `/claim#token=abc`)
 * - a bare pasted pass code (`abc`)
 *
 * Returns `null` if no non-empty token can be extracted.
 * Never logs or persists the token.
 */
export function extractPassToken(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let candidate = trimmed;

  // If the input contains `#`, take everything after the first `#`.
  const hashIndex = candidate.indexOf('#');
  if (hashIndex !== -1) {
    candidate = candidate.slice(hashIndex + 1).trim();
  } else if (/^https?:\/\//i.test(candidate) || candidate.startsWith('/claim')) {
    // URL without a hash fragment: check query param fallback (?token=...) just in case,
    // otherwise reject bare URLs so we don't submit a URL as a token.
    try {
      const parsed = new URL(
        candidate,
        typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
      );
      const queryToken = parsed.searchParams.get('token')?.trim() ?? '';
      if (queryToken.length > 0) {
        candidate = queryToken;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  // Strip optional leading `token=` prefix (case-insensitive).
  if (/^token=/i.test(candidate)) {
    candidate = candidate.slice(6).trim();
  }

  // Strip any trailing query-like fragment parameters if someone pasted `#token=abc&foo=bar`.
  const ampIndex = candidate.indexOf('&');
  if (ampIndex !== -1) {
    candidate = candidate.slice(0, ampIndex).trim();
  }

  // Safely decode percent-encoded characters if present.
  if (candidate.includes('%')) {
    try {
      candidate = decodeURIComponent(candidate).trim();
    } catch {
      // Keep original candidate if malformed percent-encoding.
    }
  }

  // Reject whitespace/control chars or oversized input.
  if (candidate.length === 0 || candidate.length > 256 || /[\u0000-\u0020\u007F]/.test(candidate)) {
    return null;
  }

  return candidate;
}

/**
 * Checks whether the raw user input looks like a full claim URL rather than a bare code.
 */
export function looksLikeClaimLink(input: string): boolean {
  const trimmed = input.trim();
  return trimmed.includes('#') || /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/claim');
}

/**
 * Reads the current `window.location.hash` token and IMMEDIATELY scrubs the hash
 * from browser history via `replaceState` so the pass secret never remains in the
 * address bar, bookmarks, or copied URLs.
 */
export function readAndScrubLocationHashToken(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const rawHash = window.location.hash;
  if (!rawHash || rawHash === '#') {
    return null;
  }

  const token = extractPassToken(rawHash);

  // Always scrub non-empty hash on `/claim` immediately so secrets never linger in history.
  const cleanUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(null, '', cleanUrl);

  return token;
}

export type PassBootstrapResult =
  | { kind: 'authenticated'; data: ClaimMeResponse; fromHash: boolean }
  | { kind: 'unauthenticated'; errorMessage: string | null };

interface PendingHashExchange {
  promise: Promise<PassBootstrapResult>;
  clearTimerId: number | null;
}

// Module-scoped in-flight handle ONLY for deduplicating React 19 StrictMode double-mount
// after `window.location.hash` has already been scrubbed on mount #1.
// Holds zero raw token strings and clears automatically shortly after settling.
let pendingHashExchange: PendingHashExchange | null = null;

function scheduleClearPendingHashExchange(entry: PendingHashExchange): void {
  if (typeof window === 'undefined') {
    if (pendingHashExchange === entry) {
      pendingHashExchange = null;
    }
    return;
  }
  entry.clearTimerId = window.setTimeout(() => {
    if (pendingHashExchange === entry) {
      pendingHashExchange = null;
    }
  }, 1500);
}

/**
 * Cancels reuse of any cached StrictMode hash-exchange promise (called on manual login or sign-out).
 */
export function resetPendingHashExchange(): void {
  if (pendingHashExchange?.clearTimerId !== null && pendingHashExchange?.clearTimerId !== undefined) {
    window.clearTimeout(pendingHashExchange.clearTimerId);
  }
  pendingHashExchange = null;
}

/**
 * Exchanges a raw pass token for an `HttpOnly` cookie and immediately loads `GET /api/claim/me`.
 */
export async function redeemTokenAndLoadClaim(
  rawToken: string,
  signal?: AbortSignal,
): Promise<ClaimMeResponse> {
  await exchangePassSession(rawToken, signal);
  return getClaimMe(signal);
}

/**
 * StrictMode-safe initial bootstrap for `/claim`:
 * 1. If a hash token is present, scrubs `window.location.hash` immediately and exchanges once.
 *    A StrictMode second mount shares the exact same in-flight promise (no lost token, no double POST).
 * 2. Otherwise checks for an existing `HttpOnly` pass session cookie via `GET /api/claim/me`.
 */
export function bootstrapClaimSession(signal?: AbortSignal): Promise<PassBootstrapResult> {
  // 1. Always check & immediately scrub `window.location.hash` FIRST so a newly navigated
  //    `/claim#<TOKEN_B>` never leaks into browser history or reuses an earlier token's cache.
  const hashToken = readAndScrubLocationHashToken();
  if (hashToken !== null) {
    resetPendingHashExchange();

    const entry: PendingHashExchange = {
      clearTimerId: null,
      promise: Promise.resolve({ kind: 'unauthenticated', errorMessage: null }),
    };

    entry.promise = (async (): Promise<PassBootstrapResult> => {
      try {
        // Do not pass StrictMode mount #1's AbortSignal so remount #2 receives the settled cookie.
        const data = await redeemTokenAndLoadClaim(hashToken);
        return { kind: 'authenticated', data, fromHash: true };
      } catch (err) {
        return {
          kind: 'unauthenticated',
          errorMessage: formatClaimError(err, 'pass'),
        };
      } finally {
        scheduleClearPendingHashExchange(entry);
      }
    })();

    pendingHashExchange = entry;
    return entry.promise;
  }

  // 2. Reuse in-flight hash exchange from React 19 StrictMode mount #1 (hash already scrubbed).
  if (pendingHashExchange !== null) {
    return pendingHashExchange.promise;
  }

  // 3. No hash token -> check existing HttpOnly pass session cookie (repeat visit / page refresh).
  return (async (): Promise<PassBootstrapResult> => {
    try {
      const data = await getClaimMe(signal);
      return { kind: 'authenticated', data, fromHash: false };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (
        isApiClientError(err) &&
        (err.status === 401 || (err.status === 404 && err.code === 'REQUEST_FAILED'))
      ) {
        return { kind: 'unauthenticated', errorMessage: null };
      }
      return {
        kind: 'unauthenticated',
        errorMessage: formatClaimError(err, 'session'),
      };
    }
  })();
}

/**
 * Formats API errors into calm, human-friendly runner messages without leaking internals.
 */
export function formatClaimError(
  err: unknown,
  context: 'pass' | 'session' | 'claim' | 'download' = 'claim',
): string {
  if (!isApiClientError(err)) {
    if (err instanceof Error && err.message) {
      return err.message;
    }
    return 'Something went wrong. Please try again.';
  }

  return mapApiClientError(err, context);
}

function mapApiClientError(
  err: ApiClientError,
  context: 'pass' | 'session' | 'claim' | 'download',
): string {
  if (err.networkError) {
    return 'Unable to reach BibDrop right now. Check your connection and try again.';
  }

  switch (err.code) {
    case 'UNAUTHORIZED':
      if (context === 'pass') {
        return 'That pass code is invalid, expired, or has been revoked. Check your race pass card or ask the event desk.';
      }
      return 'Your pass session has expired. Re-enter or scan your private pass to continue.';
    case 'PASS_EXPIRED':
      return 'This runner pass has expired. Please ask the race organizer if you need a new pass.';
    case 'PASS_REVOKED':
      return 'This runner pass has been revoked. If your pass was reissued, scan the newer QR code.';
    case 'CAP_REACHED':
      return 'The sponsor’s free photo budget for this event has been reached.';
    case 'EVENT_NOT_ACTIVE':
      return 'New photo claims are currently paused for this event.';
    case 'OFFER_NOT_ASSIGNED':
      return 'That photo is not assigned to your bib pass.';
    case 'OFFER_UNAVAILABLE':
    case 'OFFER_ALREADY_CLAIMED':
      return 'This photo is no longer available to claim. Try picking another finish-line angle.';
    case 'INVOICE_EXPIRED':
      return 'This photo’s instant payout window expired. Pick another angle or check back shortly.';
    case 'PASS_ALREADY_CLAIMED_OTHER':
      return 'Your pass has already unlocked another finish-line photo. Loading your unlocked photo now.';
    case 'DELIVERY_NEEDS_REPAIR':
      return 'Your photo is paid for! The photographer is refreshing the encrypted file — no extra charge.';
    case 'CLAIM_NOT_UNLOCKED':
      return 'Your photo is still unlocking. Give it a moment and try downloading again.';
    case 'RATE_LIMITED':
      return err.retryAfterSeconds
        ? `Too many requests right now. Please wait ${err.retryAfterSeconds}s and try again.`
        : 'Too many requests right now. Please wait a moment and try again.';
    case 'FORBIDDEN_ORIGIN':
      return 'Security check blocked this request. Open BibDrop directly from the official app URL.';
    default:
      if (err.status === 404 && err.code === 'REQUEST_FAILED') {
        return 'Sponsor API is not connected to this hosted interface. Run BibDrop locally with Fiber nodes to redeem a live pass.';
      }
      return err.message || 'Unable to complete your request. Please try again.';
  }
}

/**
 * Parses a download filename safely from a `Content-Disposition` header.
 */
export function parseDownloadFilename(
  contentDisposition: string | null,
  fallbackFilename: string,
): string {
  if (!contentDisposition) {
    return fallbackFilename;
  }

  // RFC 5987 filename*=UTF-8''...
  const starMatch = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(contentDisposition);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1]).replace(/[/\\]/g, '_').trim();
      if (decoded.length > 0) {
        return decoded;
      }
    } catch {
      // Fall through to plain filename=
    }
  }

  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(contentDisposition);
  if (plainMatch?.[1]) {
    const cleaned = plainMatch[1].replace(/[/\\]/g, '_').trim();
    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  return fallbackFilename;
}
