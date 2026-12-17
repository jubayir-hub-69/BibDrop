import { SPONSOR_API_BASE, apiJson, buildQueryString } from './http';
import type {
  AdminAuthSessionDto,
  AdminNodeResponse,
  AdminPageResult,
  BatchCreatePassesRequest,
  BatchCreatePassesResponse,
  ClaimAdminDto,
  CreateEventRequest,
  CreatePhotographerRequest,
  CreatePhotographerResponse,
  EventAdminDto,
  EventRowStatus,
  EventSummaryDto,
  LedgerEntryDto,
  ListClaimsParams,
  ListLedgerParams,
  ListOffersParams,
  ListPassesParams,
  OfferAdminDto,
  PassAdminDto,
  PhotographerDto,
  ReconcileResponse,
  ReissuePassResponse,
  UpdateEventRequest,
} from './types';

export function adminLogin(
  password: string,
  signal?: AbortSignal,
): Promise<AdminAuthSessionDto> {
  return apiJson<AdminAuthSessionDto>(`${SPONSOR_API_BASE}/api/admin/auth/login`, {
    method: 'POST',
    body: { password },
    signal,
  });
}

export function adminLogout(signal?: AbortSignal): Promise<void> {
  return apiJson<void>(`${SPONSOR_API_BASE}/api/admin/auth/logout`, {
    method: 'POST',
    signal,
  });
}

export function getAdminMe(signal?: AbortSignal): Promise<AdminAuthSessionDto> {
  return apiJson<AdminAuthSessionDto>(`${SPONSOR_API_BASE}/api/admin/auth/me`, { signal });
}

export function getAdminNode(signal?: AbortSignal): Promise<AdminNodeResponse> {
  return apiJson<AdminNodeResponse>(`${SPONSOR_API_BASE}/api/admin/node`, { signal });
}

export function triggerReconcile(signal?: AbortSignal): Promise<ReconcileResponse> {
  return apiJson<ReconcileResponse>(`${SPONSOR_API_BASE}/api/admin/reconcile`, {
    method: 'POST',
    signal,
  });
}

export function listEvents(
  params?: { status?: EventRowStatus },
  signal?: AbortSignal,
): Promise<{ events: EventAdminDto[] }> {
  const qs = buildQueryString({ status: params?.status });
  return apiJson<{ events: EventAdminDto[] }>(`${SPONSOR_API_BASE}/api/admin/events${qs}`, {
    signal,
  });
}

export function createEvent(
  input: CreateEventRequest,
  signal?: AbortSignal,
): Promise<{ event: EventAdminDto }> {
  return apiJson<{ event: EventAdminDto }>(`${SPONSOR_API_BASE}/api/admin/events`, {
    method: 'POST',
    body: input,
    signal,
  });
}

export function getEvent(
  eventId: string,
  signal?: AbortSignal,
): Promise<{ event: EventAdminDto; summary: EventSummaryDto }> {
  return apiJson<{ event: EventAdminDto; summary: EventSummaryDto }>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}`,
    { signal },
  );
}

export function updateEvent(
  eventId: string,
  input: UpdateEventRequest,
  signal?: AbortSignal,
): Promise<{ event: EventAdminDto }> {
  return apiJson<{ event: EventAdminDto }>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}`,
    {
      method: 'PATCH',
      body: input,
      signal,
    },
  );
}

export function getEventSummary(
  eventId: string,
  signal?: AbortSignal,
): Promise<{ summary: EventSummaryDto }> {
  return apiJson<{ summary: EventSummaryDto }>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/summary`,
    { signal },
  );
}

export function listPhotographers(
  eventId: string,
  signal?: AbortSignal,
): Promise<{ photographers: PhotographerDto[] }> {
  return apiJson<{ photographers: PhotographerDto[] }>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/photographers`,
    { signal },
  );
}

export function createPhotographer(
  eventId: string,
  input: CreatePhotographerRequest,
  signal?: AbortSignal,
): Promise<CreatePhotographerResponse> {
  return apiJson<CreatePhotographerResponse>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/photographers`,
    {
      method: 'POST',
      body: input,
      signal,
    },
  );
}

export function revokePhotographer(
  photographerId: string,
  signal?: AbortSignal,
): Promise<{ photographer: PhotographerDto }> {
  return apiJson<{ photographer: PhotographerDto }>(
    `${SPONSOR_API_BASE}/api/admin/photographers/${encodeURIComponent(photographerId)}/revoke`,
    {
      method: 'POST',
      signal,
    },
  );
}

export function batchCreatePasses(
  eventId: string,
  input: BatchCreatePassesRequest,
  signal?: AbortSignal,
): Promise<BatchCreatePassesResponse> {
  return apiJson<BatchCreatePassesResponse>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/passes/batch`,
    {
      method: 'POST',
      body: input,
      signal,
    },
  );
}

export function listPasses(
  eventId: string,
  params?: ListPassesParams,
  signal?: AbortSignal,
): Promise<AdminPageResult<PassAdminDto>> {
  const qs = buildQueryString({
    page: params?.page,
    limit: params?.limit,
    search: params?.search,
    status: params?.status,
  });
  return apiJson<AdminPageResult<PassAdminDto>>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/passes${qs}`,
    { signal },
  );
}

export function revokePass(
  passId: string,
  signal?: AbortSignal,
): Promise<{ pass: PassAdminDto }> {
  return apiJson<{ pass: PassAdminDto }>(
    `${SPONSOR_API_BASE}/api/admin/passes/${encodeURIComponent(passId)}/revoke`,
    {
      method: 'POST',
      signal,
    },
  );
}

export function reissuePass(
  passId: string,
  input?: { expiresInSeconds?: number },
  signal?: AbortSignal,
): Promise<ReissuePassResponse> {
  return apiJson<ReissuePassResponse>(
    `${SPONSOR_API_BASE}/api/admin/passes/${encodeURIComponent(passId)}/reissue`,
    {
      method: 'POST',
      body: input?.expiresInSeconds !== undefined ? { expiresInSeconds: input.expiresInSeconds } : undefined,
      signal,
    },
  );
}

export function getPassOffers(
  passId: string,
  signal?: AbortSignal,
): Promise<{ offers: OfferAdminDto[] }> {
  return apiJson<{ offers: OfferAdminDto[] }>(
    `${SPONSOR_API_BASE}/api/admin/passes/${encodeURIComponent(passId)}/offers`,
    { signal },
  );
}

export function assignPassOffers(
  passId: string,
  offerIds: string[],
  signal?: AbortSignal,
): Promise<{ offers: OfferAdminDto[] }> {
  return apiJson<{ offers: OfferAdminDto[] }>(
    `${SPONSOR_API_BASE}/api/admin/passes/${encodeURIComponent(passId)}/offers`,
    {
      method: 'PUT',
      body: { offerIds },
      signal,
    },
  );
}

export function listClaims(
  eventId: string,
  params?: ListClaimsParams,
  signal?: AbortSignal,
): Promise<AdminPageResult<ClaimAdminDto>> {
  const qs = buildQueryString({
    page: params?.page,
    limit: params?.limit,
    search: params?.search,
    payoutStatus: params?.payoutStatus,
    deliveryStatus: params?.deliveryStatus,
  });
  return apiJson<AdminPageResult<ClaimAdminDto>>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/claims${qs}`,
    { signal },
  );
}

export function listOffers(
  eventId: string,
  params?: ListOffersParams,
  signal?: AbortSignal,
): Promise<AdminPageResult<OfferAdminDto>> {
  const qs = buildQueryString({
    page: params?.page,
    limit: params?.limit,
    search: params?.search,
    status: params?.status,
    photographerId: params?.photographerId,
  });
  return apiJson<AdminPageResult<OfferAdminDto>>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/offers${qs}`,
    { signal },
  );
}

export function getAdminOfferPreviewUrl(offerId: string): string {
  return `${SPONSOR_API_BASE}/api/admin/offers/${encodeURIComponent(offerId)}/preview`;
}

export function listLedger(
  eventId: string,
  params?: ListLedgerParams,
  signal?: AbortSignal,
): Promise<AdminPageResult<LedgerEntryDto>> {
  const qs = buildQueryString({
    page: params?.page,
    limit: params?.limit,
    entryType: params?.entryType,
    claimId: params?.claimId,
  });
  return apiJson<AdminPageResult<LedgerEntryDto>>(
    `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/ledger${qs}`,
    { signal },
  );
}

export function getLedgerCsvUrl(eventId: string): string {
  return `${SPONSOR_API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/ledger.csv`;
}
