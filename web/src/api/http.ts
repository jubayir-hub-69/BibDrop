function trimTrailingSlash(url: string | undefined): string {
  if (!url) {
    return '';
  }
  return url.trim().replace(/\/+$/, '');
}

export const SPONSOR_API_BASE = trimTrailingSlash(import.meta.env.VITE_SPONSOR_API_URL);
export const SELLER_GALLERY_BASE = trimTrailingSlash(import.meta.env.VITE_SELLER_GALLERY_URL);

export interface ApiClientErrorInit {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  networkError?: boolean;
  retryAfterSeconds?: number;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly networkError: boolean;
  readonly retryAfterSeconds?: number;

  constructor(init: ApiClientErrorInit) {
    super(init.message);
    this.name = 'ApiClientError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.networkError = init.networkError ?? false;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

export function isApiClientError(err: unknown): err is ApiClientError {
  return err instanceof ApiClientError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRetryAfter(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const parsed = Number.parseInt(headerValue.trim(), 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

/**
 * Normalizes error responses from both Sponsor API (`:4000`, flat `{ code, message, details }`)
 * and Seller Gallery (`:4020`, wrapped `{ error: { code, message, details? } }`).
 */
export function parseApiErrorEnvelope(
  status: number,
  body: unknown,
  fallbackMessage?: string,
  retryAfterHeader?: string | null,
): ApiClientError {
  let code = status >= 500 ? 'SERVER_ERROR' : 'REQUEST_FAILED';
  let message = fallbackMessage || `Request failed with status ${status}`;
  let details: unknown;

  if (isRecord(body)) {
    const nested = isRecord(body.error) ? body.error : null;
    const rawCode = body.code ?? nested?.code;
    const rawMessage = body.message ?? nested?.message;
    const rawDetails = body.details ?? nested?.details;

    if (typeof rawCode === 'string' && rawCode.trim().length > 0) {
      code = rawCode.trim();
    }
    if (typeof rawMessage === 'string' && rawMessage.trim().length > 0) {
      message = rawMessage.trim();
    }
    if (rawDetails !== undefined) {
      details = rawDetails;
    }
  } else if (typeof body === 'string' && body.trim().length > 0) {
    message = body.trim().slice(0, 300);
  }

  let retryAfterSeconds = parseRetryAfter(retryAfterHeader);
  if (
    retryAfterSeconds === undefined &&
    isRecord(details) &&
    typeof details.retryAfterSeconds === 'number' &&
    Number.isFinite(details.retryAfterSeconds)
  ) {
    retryAfterSeconds = details.retryAfterSeconds;
  }

  return new ApiClientError({
    status,
    code,
    message,
    details,
    networkError: false,
    retryAfterSeconds,
  });
}

export function buildQueryString(
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  if (!params) {
    return '';
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function readResponsePayload(response: Response): Promise<unknown> {
  if (response.status === 204 || response.status === 205) {
    return undefined;
  }
  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }
  if (contentType.includes('application/json') || contentType.includes('+json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export interface ApiJsonOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: HeadersInit;
}

export async function apiJson<T>(url: string, options: ApiJsonOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    serializedBody = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers,
      body: serializedBody,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK_ERROR',
      message:
        err instanceof Error && err.message
          ? `Unable to reach service: ${err.message}`
          : 'Unable to reach service. Check that the backend is running.',
      networkError: true,
    });
  }

  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw parseApiErrorEnvelope(
      response.status,
      payload,
      response.statusText || undefined,
      response.headers.get('retry-after'),
    );
  }

  return payload as T;
}

export interface ApiMultipartOptions {
  method?: 'POST' | 'PUT' | 'PATCH';
  signal?: AbortSignal;
  headers?: HeadersInit;
}

export async function apiMultipart<T>(
  url: string,
  formData: FormData,
  options: ApiMultipartOptions = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  // Never force Content-Type on FormData; the browser sets multipart/form-data + boundary.
  headers.delete('Content-Type');

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'POST',
      credentials: 'include',
      headers,
      body: formData,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK_ERROR',
      message:
        err instanceof Error && err.message
          ? `Upload failed: ${err.message}`
          : 'Upload failed because the service is unreachable.',
      networkError: true,
    });
  }

  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw parseApiErrorEnvelope(
      response.status,
      payload,
      response.statusText || undefined,
      response.headers.get('retry-after'),
    );
  }

  return payload as T;
}
