import { SPONSOR_API_BASE, apiJson } from './http';
import type {
  ClaimMeResponse,
  ClaimRunnerDto,
  ClaimStatusResponse,
  PassSessionResponse,
  SponsorHealthResponse,
  SubmitClaimResponse,
} from './types';

export function getSponsorHealth(signal?: AbortSignal): Promise<SponsorHealthResponse> {
  return apiJson<SponsorHealthResponse>(`${SPONSOR_API_BASE}/api/health`, { signal });
}

export function exchangePassSession(
  token: string,
  signal?: AbortSignal,
): Promise<PassSessionResponse> {
  return apiJson<PassSessionResponse>(`${SPONSOR_API_BASE}/api/passes/session`, {
    method: 'POST',
    body: { token },
    signal,
  });
}

export function clearPassSession(signal?: AbortSignal): Promise<void> {
  return apiJson<void>(`${SPONSOR_API_BASE}/api/passes/session`, {
    method: 'DELETE',
    signal,
  });
}

export function getClaimMe(signal?: AbortSignal): Promise<ClaimMeResponse> {
  return apiJson<ClaimMeResponse>(`${SPONSOR_API_BASE}/api/claim/me`, { signal });
}

export function submitClaim(offerId: string, signal?: AbortSignal): Promise<SubmitClaimResponse> {
  return apiJson<SubmitClaimResponse>(`${SPONSOR_API_BASE}/api/claim`, {
    method: 'POST',
    body: { offerId },
    signal,
  });
}

export function getClaimStatus(signal?: AbortSignal): Promise<ClaimStatusResponse> {
  return apiJson<ClaimStatusResponse>(`${SPONSOR_API_BASE}/api/claim/status`, { signal });
}

/**
 * Subscribes to the live SSE claim status stream (`GET /api/claim/events`).
 * Listens explicitly for named `event: claim` payloads per api-contract.md §6.2.
 * Returns an unsubscribe cleanup function.
 */
export function subscribeClaimEvents(
  onClaim: (claim: ClaimRunnerDto | null) => void,
  onError?: (event: Event) => void,
): () => void {
  const source = new EventSource(`${SPONSOR_API_BASE}/api/claim/events`, {
    withCredentials: true,
  });

  const handleClaimEvent = (event: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(event.data) as { claim?: ClaimRunnerDto | null };
      onClaim(parsed.claim ?? null);
    } catch {
      // Ignore malformed frames rather than crashing the stream listener.
    }
  };

  const handleErrorEvent = (event: Event) => {
    onError?.(event);
  };

  source.addEventListener('claim', handleClaimEvent as EventListener);
  source.addEventListener('error', handleErrorEvent);

  return () => {
    source.removeEventListener('claim', handleClaimEvent as EventListener);
    source.removeEventListener('error', handleErrorEvent);
    source.close();
  };
}

export function getClaimPreviewUrl(offerId: string): string {
  return `${SPONSOR_API_BASE}/api/claim/offers/${encodeURIComponent(offerId)}/preview`;
}

export function getClaimDownloadUrl(): string {
  return `${SPONSOR_API_BASE}/api/claim/download`;
}
