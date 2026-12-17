import {
  SELLER_GALLERY_BASE,
  apiJson,
  apiMultipart,
  buildQueryString,
  isApiClientError,
} from './http';
import type {
  GalleryHealthProbeResult,
  GalleryHealthResponse,
  GalleryNodeResponse,
  GalleryOffersResponse,
  GallerySummaryResponse,
  ListGalleryOffersParams,
  PackGalleryPhotoInput,
  PackGalleryPhotoResponse,
  RepairGalleryOfferResponse,
  SellerAuthMeResponse,
  SellerLoginResponse,
  SellerLogoutResponse,
} from './types';

/**
 * Probes `GET /api/gallery/health` without throwing on unreachable/offline state,
 * so the UI degrades cleanly when the stoppable Seller Gallery service is stopped.
 */
export async function getGalleryHealth(signal?: AbortSignal): Promise<GalleryHealthProbeResult> {
  try {
    const data = await apiJson<GalleryHealthResponse>(
      `${SELLER_GALLERY_BASE}/api/gallery/health`,
      { signal },
    );
    if (
      typeof data !== 'object' ||
      data === null ||
      data.ok !== true ||
      data.service !== 'bibdrop-seller-gallery'
    ) {
      return {
        online: false,
        reason: 'Unexpected health response from Seller Gallery',
      };
    }
    return { online: true, data };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (isApiClientError(err)) {
      const isDisconnected =
        err.networkError ||
        err.status === 404 ||
        err.status === 502 ||
        err.status === 503 ||
        err.status === 504 ||
        (err.status === 500 && err.code === 'SERVER_ERROR');

      return {
        online: false,
        reason: isDisconnected
          ? 'Local seller gallery not connected on :4020'
          : err.message,
      };
    }
    return {
      online: false,
      reason: 'Local seller gallery not connected on :4020',
    };
  }
}

export function getSellerMe(signal?: AbortSignal): Promise<SellerAuthMeResponse> {
  return apiJson<SellerAuthMeResponse>(`${SELLER_GALLERY_BASE}/api/gallery/auth/me`, { signal });
}

export function sellerLogin(token: string, signal?: AbortSignal): Promise<SellerLoginResponse> {
  return apiJson<SellerLoginResponse>(`${SELLER_GALLERY_BASE}/api/gallery/auth/login`, {
    method: 'POST',
    body: { token },
    signal,
  });
}

export function sellerLogout(signal?: AbortSignal): Promise<SellerLogoutResponse> {
  return apiJson<SellerLogoutResponse>(`${SELLER_GALLERY_BASE}/api/gallery/auth/logout`, {
    method: 'POST',
    signal,
  });
}

export function getGallerySummary(
  params?: { eventId?: string; refresh?: boolean },
  signal?: AbortSignal,
): Promise<GallerySummaryResponse> {
  const qs = buildQueryString({
    eventId: params?.eventId,
    refresh: params?.refresh !== undefined ? (params.refresh ? '1' : '0') : undefined,
  });
  return apiJson<GallerySummaryResponse>(`${SELLER_GALLERY_BASE}/api/gallery/summary${qs}`, {
    signal,
  });
}

export function listGalleryOffers(
  params?: ListGalleryOffersParams,
  signal?: AbortSignal,
): Promise<GalleryOffersResponse> {
  const qs = buildQueryString({
    eventId: params?.eventId,
    bibNumber: params?.bibNumber,
    search: params?.search,
    staged: params?.staged !== undefined ? (params.staged ? 'true' : 'false') : undefined,
    status: params?.status,
    page: params?.page,
    limit: params?.limit,
    refresh: params?.refresh !== undefined ? (params.refresh ? '1' : '0') : undefined,
  });
  return apiJson<GalleryOffersResponse>(`${SELLER_GALLERY_BASE}/api/gallery/offers${qs}`, {
    signal,
  });
}

export function getGalleryOfferPreviewUrl(offerId: string): string {
  return `${SELLER_GALLERY_BASE}/api/gallery/offers/${encodeURIComponent(offerId)}/preview`;
}

export function getGalleryNode(signal?: AbortSignal): Promise<GalleryNodeResponse> {
  return apiJson<GalleryNodeResponse>(`${SELLER_GALLERY_BASE}/api/gallery/node`, { signal });
}

export function packGalleryPhoto(
  input: PackGalleryPhotoInput,
  signal?: AbortSignal,
): Promise<PackGalleryPhotoResponse> {
  const form = new FormData();
  form.append('file', input.file, input.file.name);
  form.append('bibNumber', input.bibNumber);

  if (input.photoCode) {
    form.append('photoCode', input.photoCode);
  }
  if (input.title !== undefined && input.title !== '') {
    form.append('title', input.title);
  }
  if (input.offerId) {
    form.append('offerId', input.offerId);
  }
  if (input.eventId) {
    form.append('eventId', input.eventId);
  }
  if (input.photographerId) {
    form.append('photographerId', input.photographerId);
  }
  if (input.priceShannons !== undefined && input.priceShannons !== '') {
    form.append('priceShannons', input.priceShannons);
  } else if (input.priceCkb !== undefined && input.priceCkb !== '') {
    form.append('priceCkb', input.priceCkb);
  }
  if (input.expirySeconds !== undefined) {
    form.append('expirySeconds', String(input.expirySeconds));
  }
  if (input.stage !== undefined) {
    form.append('stage', input.stage ? 'true' : 'false');
  }
  if (input.overwrite !== undefined) {
    form.append('overwrite', input.overwrite ? 'true' : 'false');
  }

  return apiMultipart<PackGalleryPhotoResponse>(`${SELLER_GALLERY_BASE}/api/gallery/pack`, form, {
    method: 'POST',
    signal,
  });
}

export function repairGalleryOffer(
  offerId: string,
  signal?: AbortSignal,
): Promise<RepairGalleryOfferResponse> {
  return apiJson<RepairGalleryOfferResponse>(
    `${SELLER_GALLERY_BASE}/api/gallery/offers/${encodeURIComponent(offerId)}/repair`,
    {
      method: 'POST',
      signal,
    },
  );
}
