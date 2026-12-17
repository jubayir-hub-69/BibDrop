import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  apiJson,
  apiMultipart,
  buildQueryString,
  isApiClientError,
  parseApiErrorEnvelope,
} from '../src/api/http';
import { getGalleryHealth } from '../src/api/seller-api';
import {
  MAX_SQLITE_INT64_SHANNONS,
  computePercentScaled,
  formatBytes,
  formatCountdown,
  formatRelativeTime,
  formatShannonsToCkb,
  formatShannonsWithCurrency,
  safeParseCkbInput,
} from '../src/lib/format';

describe('format.ts exact BigInt CKB formatting & parsing', () => {
  it('formats shannon strings and bigints without floating-point rounding', () => {
    expect(formatShannonsToCkb('0')).toBe('0');
    expect(formatShannonsToCkb('100000000')).toBe('1');
    expect(formatShannonsToCkb('150000000')).toBe('1.5');
    expect(formatShannonsToCkb('1')).toBe('0.00000001');
    expect(formatShannonsToCkb('12345678901')).toBe('123.45678901');
    expect(formatShannonsToCkb(250_000_000n, { unit: 'tCKB' })).toBe('2.5 tCKB');
    expect(formatShannonsToCkb('100000000', { includeUnit: true })).toBe('1 tCKB');
    expect(formatShannonsWithCurrency('500000000', 'Fibb')).toBe('5 CKB');
    expect(formatShannonsWithCurrency('500000000', 'Fibt')).toBe('5 tCKB');
  });

  it('preserves full precision above Number.MAX_SAFE_INTEGER', () => {
    // 9,223,372,036,854,775,807 shannons = 92233720368.54775807 CKB (exceeds IEEE-754 double precision)
    expect(formatShannonsToCkb(MAX_SQLITE_INT64_SHANNONS.toString(10))).toBe(
      '92233720368.54775807',
    );
  });

  it('formats signed ledger deltas cleanly', () => {
    expect(formatShannonsToCkb('-100100000')).toBe('-1.001');
    expect(formatShannonsToCkb('100100000', { signed: true })).toBe('+1.001');
    expect(formatShannonsToCkb('0', { signed: true })).toBe('0');
    expect(formatShannonsToCkb('-100000000', { unit: 'tCKB' })).toBe('-1 tCKB');
  });

  it('returns an em-dash for invalid or missing shannon strings', () => {
    expect(formatShannonsToCkb(null)).toBe('—');
    expect(formatShannonsToCkb(undefined)).toBe('—');
    expect(formatShannonsToCkb('12.34')).toBe('—');
    expect(formatShannonsToCkb('0010')).toBe('—');
    expect(formatShannonsToCkb('NaN')).toBe('—');
  });

  it('parses decimal CKB user input into exact integer shannons', () => {
    expect(safeParseCkbInput('1')).toEqual({
      ok: true,
      shannons: 100_000_000n,
      shannonsString: '100000000',
    });
    expect(safeParseCkbInput('0.00000001')).toEqual({
      ok: true,
      shannons: 1n,
      shannonsString: '1',
    });
    expect(safeParseCkbInput('  42.12500000 ')).toEqual({
      ok: true,
      shannons: 4_212_500_000n,
      shannonsString: '4212500000',
    });
    expect(safeParseCkbInput('0', { allowZero: true })).toEqual({
      ok: true,
      shannons: 0n,
      shannonsString: '0',
    });
  });

  it('rejects invalid, negative, zero (by default), >8 decimals, or overflowing CKB inputs', () => {
    expect(safeParseCkbInput('').ok).toBe(false);
    expect(safeParseCkbInput('0').ok).toBe(false);
    expect(safeParseCkbInput('-1').ok).toBe(false);
    expect(safeParseCkbInput('1.000000001').ok).toBe(false);
    expect(safeParseCkbInput('1e5').ok).toBe(false);
    expect(safeParseCkbInput('92233720368.54775808').ok).toBe(false);
  });

  it('computes scaled percentages, relative times, countdowns, and bytes', () => {
    expect(computePercentScaled('250000000', '1000000000')).toBe(25);
    expect(computePercentScaled('0', '0')).toBe(0);
    expect(computePercentScaled('200', '100')).toBe(100);

    const now = 1_797_500_000_000;
    expect(formatRelativeTime(now - 5_000, now)).toBe('just now');
    expect(formatRelativeTime(now - 90_000, now)).toBe('1m ago');
    expect(formatRelativeTime(now + 120_000, now)).toBe('in 2m');

    expect(formatCountdown(now - 1, now)).toBe('Expired');
    expect(formatCountdown(now + 45_000, now)).toBe('45s');
    expect(formatCountdown(now + 125_000, now)).toBe('2m 05s');
    expect(formatCountdown(now + 3 * 3600_000 + 7 * 60_000, now)).toBe('3h 07m');

    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(2_621_440)).toBe('2.50 MB');
  });
});

describe('http.ts envelope parsing and fetch wrapper', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses flat Sponsor API (:4000) error envelopes and details', () => {
    const err = parseApiErrorEnvelope(409, {
      code: 'CAP_REACHED',
      message: 'Sponsor event budget cap reached',
      statusCode: 409,
      details: { requiredShannons: '100100000', remainingShannons: '0' },
    });

    expect(isApiClientError(err)).toBe(true);
    expect(err.status).toBe(409);
    expect(err.code).toBe('CAP_REACHED');
    expect(err.message).toBe('Sponsor event budget cap reached');
    expect(err.details).toEqual({ requiredShannons: '100100000', remainingShannons: '0' });
    expect(err.networkError).toBe(false);
  });

  it('parses wrapped Seller Gallery (:4020) error envelopes', () => {
    const err = parseApiErrorEnvelope(401, {
      error: {
        code: 'UNAUTHORIZED',
        message: 'Operator authentication required',
      },
    });

    expect(err.status).toBe(401);
    expect(err.code).toBe('UNAUTHORIZED');
    expect(err.message).toBe('Operator authentication required');
    expect(err.networkError).toBe(false);
  });

  it('extracts Retry-After from header or details on 429 responses', () => {
    const fromHeader = parseApiErrorEnvelope(
      429,
      { code: 'RATE_LIMITED', message: 'Slow down' },
      undefined,
      '45',
    );
    expect(fromHeader.retryAfterSeconds).toBe(45);

    const fromDetails = parseApiErrorEnvelope(429, {
      code: 'RATE_LIMITED',
      message: 'Slow down',
      details: { retryAfterSeconds: 30 },
    });
    expect(fromDetails.retryAfterSeconds).toBe(30);
  });

  it('builds clean query strings skipping empty/undefined values', () => {
    expect(buildQueryString({ page: 2, search: '', status: 'active', empty: undefined })).toBe(
      '?page=2&status=active',
    );
    expect(buildQueryString({})).toBe('');
  });

  it('sends credentials:include, omits Content-Type on empty POST, and handles 204', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, { status: 204 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await apiJson<void>('/api/admin/auth/logout', { method: 'POST' });
    expect(res).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.credentials).toBe('include');
    expect(init?.body).toBeUndefined();
    const headers = new Headers(init?.headers);
    expect(headers.has('Content-Type')).toBe(false);
  });

  it('throws normalized ApiClientError for both :4000 and :4020 HTTP errors and network failures', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'PASS_EXPIRED',
            message: 'Pass has expired',
            statusCode: 410,
          }),
          { status: 410, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'FIBER_UNAVAILABLE',
              message: 'Seller Fiber node is unreachable',
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiJson('/api/claim', { method: 'POST', body: { offerId: 'off_1' } })).rejects.toMatchObject({
      status: 410,
      code: 'PASS_EXPIRED',
      message: 'Pass has expired',
      networkError: false,
    });

    await expect(apiJson('/api/gallery/summary')).rejects.toMatchObject({
      status: 503,
      code: 'FIBER_UNAVAILABLE',
      message: 'Seller Fiber node is unreachable',
      networkError: false,
    });

    try {
      await apiJson('/api/health');
      expect.fail('Expected network error');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      expect((err as ApiClientError).networkError).toBe(true);
      expect((err as ApiClientError).code).toBe('NETWORK_ERROR');
    }
  });

  it('sends FormData via apiMultipart with credentials:include and no forced Content-Type', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const form = new FormData();
    form.append('bibNumber', '1001');
    const result = await apiMultipart<{ ok: boolean }>('/api/gallery/pack', form);
    expect(result).toEqual({ ok: true });

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.credentials).toBe('include');
    const headers = new Headers(init?.headers);
    expect(headers.has('Content-Type')).toBe(false);
  });

  it('probes Seller Gallery health and degrades cleanly when offline or returning non-gallery HTML', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            service: 'bibdrop-seller-gallery',
            live: true,
            nodeConnected: true,
            pubkeyMasked: '02abcd...1234',
            uptimeMs: 1200,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockRejectedValueOnce(new TypeError('ECONNREFUSED'))
      .mockResolvedValueOnce(
        new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'NOT_FOUND',
              message: 'The page could not be found.',
            },
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    vi.stubGlobal('fetch', fetchMock);

    const online = await getGalleryHealth();
    expect(online.online).toBe(true);
    if (online.online) {
      expect(online.data.nodeConnected).toBe(true);
    }

    const offline = await getGalleryHealth();
    expect(offline.online).toBe(false);
    if (!offline.online) {
      expect(offline.reason).toBe('Local seller gallery not connected on :4020');
    }

    const htmlFallback = await getGalleryHealth();
    expect(htmlFallback.online).toBe(false);

    const static404 = await getGalleryHealth();
    expect(static404.online).toBe(false);
    if (!static404.online) {
      expect(static404.reason).toBe('Local seller gallery not connected on :4020');
    }
  });
});
