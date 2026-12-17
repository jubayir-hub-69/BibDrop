import {
  ValidationError,
  bibNumberSchema,
  fiberHash256Schema,
  idSchema,
  normalizeHexFixed,
  positiveShannonsStringSchema,
} from '@bibdrop/shared';
import { z } from 'zod';
import type { SupportedImageMimeType } from './store.js';

export type SponsorStageErrorKind = 'http' | 'timeout' | 'network' | 'protocol';

/**
 * Error returned when communicating with the Sponsor API seller endpoints.
 * Never embeds API keys, payment preimages, or derivation secrets.
 */
export class SponsorStageError extends Error {
  readonly kind: SponsorStageErrorKind;
  readonly method: string;
  readonly endpoint: string;
  readonly statusCode?: number;
  readonly code?: string;

  constructor(params: {
    kind: SponsorStageErrorKind;
    message: string;
    method: string;
    endpoint: string;
    statusCode?: number;
    code?: string;
    cause?: unknown;
  }) {
    super(
      `Sponsor API ${params.method} ${params.endpoint} failed (${params.kind}): ${params.message}`,
      params.cause !== undefined ? { cause: params.cause } : undefined,
    );
    this.name = 'SponsorStageError';
    this.kind = params.kind;
    this.method = params.method;
    this.endpoint = params.endpoint;
    if (params.statusCode !== undefined) {
      this.statusCode = params.statusCode;
    }
    if (params.code !== undefined) {
      this.code = params.code;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SponsorHealthResponse {
  ok: true;
  photographerId: string;
  eventId: string;
  displayName: string;
  fiberPubkey: string;
}

export interface StageOfferMetadataPayload {
  eventId: string;
  offerId: string;
  photoCode: string;
  title: string | null;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  ivHex: string;
  authTagHex: string;
  derivationSecretHex: string;
  previewMimeType: 'image/webp';
  /** Canonical decimal integer string of shannons. */
  priceShannons: string;
  /** `0x` + 64 lowercase hex chars. */
  paymentHash: `0x${string}`;
  invoiceRaw: string;
  invoiceExpiresAtMs: number;
  bibNumber: string;
}

export interface StageOfferRequest {
  metadata: StageOfferMetadataPayload;
  /** Concatenated `ciphertext || authTag (16 bytes)`. */
  ciphertext: Uint8Array;
  /** Stripped-EXIF watermarked WebP preview bytes. */
  preview: Uint8Array;
  /** Optional preimage hex used solely for a pre-flight leak assertion (NEVER transmitted or stored). */
  assertNoPreimageHex?: string;
}

export interface StageOfferResponse {
  created: boolean;
  offer?: Record<string, unknown>;
}

export interface RepairOfferResponse {
  repaired: boolean;
  offer?: Record<string, unknown>;
}

export interface StageRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SponsorStageClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

const DEFAULT_STAGE_TIMEOUT_MS = 30_000;

const FORBIDDEN_METADATA_KEYS = new Set([
  'paymentpreimage',
  'paymentpreimagehex',
  'preimage',
  'preimagehex',
  'sealedpreimage',
  'plaintext',
  'plaintexthex',
  'plaintextbase64',
  'plaintextb64',
  'plaintextdata',
  'plaintextbuffer',
  'rawimage',
  'master',
  'sealkey',
  'sellersealkey',
  'stagingapikey',
  'apikey',
  'admintoken',
]);

const healthResponseSchema = z.object({
  ok: z.boolean(),
  photographerId: z.string().min(1),
  eventId: z.string().min(1),
  displayName: z.string(),
  fiberPubkey: z.string().min(1),
});

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
/** Matches `docs/architecture/api-contract.md` §1 filesystem-safe ID constraint. */
export const contractIdSchema = idSchema
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/,
    'Must be a filesystem-safe identifier (letters, digits, _ or -; no dots or colons)',
  )
  .refine((v) => !WINDOWS_RESERVED_NAME_RE.test(v), 'Identifier must not be a Windows reserved name');

const metadataPayloadSchema = z.object({
  eventId: contractIdSchema,
  offerId: contractIdSchema,
  photoCode: z.string().trim().min(1).max(128),
  title: z.string().max(240).nullable(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  width: z.number().int().min(1).max(12_000),
  height: z.number().int().min(1).max(12_000),
  plaintextBytes: z.number().int().min(1),
  ciphertextBytes: z.number().int().min(16),
  ciphertextSha256: z.string().regex(/^[0-9a-f]{64}$/),
  ivHex: z.string().regex(/^[0-9a-f]{24}$/),
  authTagHex: z.string().regex(/^[0-9a-f]{32}$/),
  derivationSecretHex: z.string().regex(/^[0-9a-f]{64}$/),
  previewMimeType: z.literal('image/webp'),
  priceShannons: positiveShannonsStringSchema,
  paymentHash: fiberHash256Schema,
  invoiceRaw: z.string().trim().min(16).max(8_192),
  invoiceExpiresAtMs: z.number().int().positive(),
  bibNumber: bibNumberSchema,
});

function assertNoForbiddenKeys(value: unknown, seen = new WeakSet<object>()): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoForbiddenKeys(item, seen);
    }
    return;
  }

  for (const [key, val] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[\s_-]+/g, '');
    if (FORBIDDEN_METADATA_KEYS.has(normalized)) {
      throw new ValidationError(`Refusing to transmit forbidden metadata key: ${key}`);
    }
    assertNoForbiddenKeys(val, seen);
  }
}

function serializeAndVerifyMetadata(
  rawMetadata: StageOfferMetadataPayload,
  ciphertext: Uint8Array,
  forbiddenPreimageHex?: string,
): string {
  // Check raw caller object first before narrowing to the allowlisted schema.
  assertNoForbiddenKeys(rawMetadata);

  const parsed = metadataPayloadSchema.parse(rawMetadata);

  // Explicit allowlisted construction guarantees zero stray properties ever serialize.
  const clean: StageOfferMetadataPayload = {
    eventId: parsed.eventId,
    offerId: parsed.offerId,
    photoCode: parsed.photoCode,
    title: parsed.title,
    mimeType: parsed.mimeType,
    width: parsed.width,
    height: parsed.height,
    plaintextBytes: parsed.plaintextBytes,
    ciphertextBytes: parsed.ciphertextBytes,
    ciphertextSha256: parsed.ciphertextSha256,
    ivHex: parsed.ivHex,
    authTagHex: parsed.authTagHex,
    derivationSecretHex: parsed.derivationSecretHex,
    previewMimeType: parsed.previewMimeType,
    priceShannons: parsed.priceShannons,
    paymentHash: parsed.paymentHash as `0x${string}`,
    invoiceRaw: parsed.invoiceRaw,
    invoiceExpiresAtMs: parsed.invoiceExpiresAtMs,
    bibNumber: parsed.bibNumber,
  };

  if (ciphertext.byteLength !== clean.ciphertextBytes) {
    throw new ValidationError(
      `Ciphertext length (${ciphertext.byteLength}) does not match metadata.ciphertextBytes (${clean.ciphertextBytes})`,
    );
  }

  const json = JSON.stringify(clean);

  // Re-parse check on serialized keys for belt-and-suspenders safety.
  if (/"(?:payment_?preimage|preimage|plaintext)"\s*:/i.test(json)) {
    throw new ValidationError('Refusing to transmit serialized metadata containing forbidden key');
  }

  if (forbiddenPreimageHex !== undefined) {
    const preimageNorm = normalizeHexFixed(forbiddenPreimageHex, 32, 'assertNoPreimageHex');
    const preimageBytes = Buffer.from(preimageNorm, 'hex');
    try {
      const lowerJson = json.toLowerCase();
      const b64 = preimageBytes.toString('base64');
      const b64u = preimageBytes.toString('base64url');
      if (lowerJson.includes(preimageNorm) || json.includes(b64) || json.includes(b64u)) {
        throw new ValidationError('Refusing to transmit metadata containing payment_preimage');
      }
      const ctBuf = Buffer.from(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength);
      if (ctBuf.includes(preimageBytes)) {
        throw new ValidationError('Refusing to transmit ciphertext containing raw payment_preimage');
      }
    } finally {
      preimageBytes.fill(0);
    }
  }

  return json;
}

function toBlob(data: Uint8Array, type: string): Blob {
  if (data.buffer instanceof ArrayBuffer) {
    return new Blob([new Uint8Array(data.buffer, data.byteOffset, data.byteLength)], { type });
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy], { type });
}

function safeUploadStem(offerId: string): string {
  const cleaned = offerId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'offer';
}

function isAbortOrTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

function extractErrorDetails(body: unknown): { code?: string; message?: string } {
  if (typeof body !== 'object' || body === null) {
    return {};
  }
  const rec = body as Record<string, unknown>;
  const nested = typeof rec['error'] === 'object' && rec['error'] !== null
    ? (rec['error'] as Record<string, unknown>)
    : rec;
  const out: { code?: string; message?: string } = {};
  if (typeof nested['code'] === 'string' && nested['code'].length > 0) {
    out.code = nested['code'];
  }
  if (typeof nested['message'] === 'string' && nested['message'].length > 0) {
    out.message = nested['message'];
  } else if (typeof rec['error'] === 'string' && rec['error'].length > 0) {
    out.message = rec['error'];
  }
  return out;
}

/**
 * HTTP client for the Sponsor API's authenticated seller staging & repair endpoints.
 * Uses native Node 24 `fetch`, `FormData`, and `Blob` with explicit timeouts.
 */
export class SponsorStageClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;

  constructor(options: SponsorStageClientOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.baseUrl);
    } catch (err) {
      throw new ValidationError('Sponsor API baseUrl must be a valid http(s) URL', { cause: err });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ValidationError('Sponsor API baseUrl must use http:// or https://');
    }
    if (typeof options.apiKey !== 'string' || options.apiKey.trim().length === 0) {
      throw new ValidationError('Sponsor API apiKey must be a non-empty string');
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_STAGE_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ValidationError('Sponsor API timeoutMs must be a positive finite number');
    }
    this.baseUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.defaultTimeoutMs = Math.trunc(timeoutMs) || 1;
  }

  private async requestJson(
    method: 'GET' | 'POST',
    endpointPath: string,
    body?: FormData,
    options?: StageRequestOptions,
  ): Promise<{ status: number; data: unknown }> {
    const url = `${this.baseUrl}${endpointPath}`;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

    const init: RequestInit = {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        accept: 'application/json',
      },
      signal,
    };
    if (body !== undefined) {
      init.body = body;
    }

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      if (isAbortOrTimeout(err) || timeoutSignal.aborted || options?.signal?.aborted) {
        throw new SponsorStageError({
          kind: 'timeout',
          message: `request timed out after ${timeoutMs}ms`,
          method,
          endpoint: endpointPath,
          cause: err,
        });
      }
      throw new SponsorStageError({
        kind: 'network',
        message: err instanceof Error ? err.message : 'network request failed',
        method,
        endpoint: endpointPath,
        cause: err,
      });
    }

    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      throw new SponsorStageError({
        kind: isAbortOrTimeout(err) ? 'timeout' : 'network',
        message: 'failed reading response body',
        method,
        endpoint: endpointPath,
        statusCode: response.status,
        cause: err,
      });
    }

    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        if (!response.ok) {
          throw new SponsorStageError({
            kind: 'http',
            message: `HTTP ${response.status} ${response.statusText}`,
            method,
            endpoint: endpointPath,
            statusCode: response.status,
            cause: err,
          });
        }
        throw new SponsorStageError({
          kind: 'protocol',
          message: 'response body is not valid JSON',
          method,
          endpoint: endpointPath,
          statusCode: response.status,
          cause: err,
        });
      }
    }

    if (!response.ok) {
      const details = extractErrorDetails(parsed);
      throw new SponsorStageError({
        kind: 'http',
        message: details.message ?? `HTTP ${response.status} ${response.statusText}`,
        method,
        endpoint: endpointPath,
        statusCode: response.status,
        code: details.code,
      });
    }

    return { status: response.status, data: parsed };
  }

  async checkHealth(options?: StageRequestOptions): Promise<SponsorHealthResponse> {
    const endpoint = '/api/seller/health';
    const { data } = await this.requestJson('GET', endpoint, undefined, options);
    const parsed = healthResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SponsorStageError({
        kind: 'protocol',
        message: 'health response payload is malformed',
        method: 'GET',
        endpoint,
      });
    }
    if (!parsed.data.ok) {
      throw new SponsorStageError({
        kind: 'http',
        message: 'sponsor seller health check returned ok=false',
        method: 'GET',
        endpoint,
      });
    }
    return {
      ok: true,
      photographerId: parsed.data.photographerId,
      eventId: parsed.data.eventId,
      displayName: parsed.data.displayName,
      fiberPubkey: parsed.data.fiberPubkey,
    };
  }

  private buildMultipartPayload(input: StageOfferRequest): FormData {
    if (!(input.ciphertext instanceof Uint8Array) || input.ciphertext.byteLength < 16) {
      throw new ValidationError('ciphertext must be a Uint8Array of at least 16 bytes');
    }
    if (!(input.preview instanceof Uint8Array) || input.preview.byteLength === 0) {
      throw new ValidationError('preview must be a non-empty Uint8Array');
    }
    const metadataJson = serializeAndVerifyMetadata(
      input.metadata,
      input.ciphertext,
      input.assertNoPreimageHex,
    );
    const stem = safeUploadStem(input.metadata.offerId);
    const form = new FormData();
    form.set('metadata', metadataJson);
    form.set('ciphertext', toBlob(input.ciphertext, 'application/octet-stream'), `${stem}.enc`);
    form.set('preview', toBlob(input.preview, 'image/webp'), `${stem}.webp`);
    return form;
  }

  async stageOffer(
    input: StageOfferRequest,
    options?: StageRequestOptions,
  ): Promise<StageOfferResponse> {
    const endpoint = '/api/seller/offers/stage';
    const form = this.buildMultipartPayload(input);
    const { status, data } = await this.requestJson('POST', endpoint, form, options);
    if (typeof data !== 'object' || data === null) {
      return { created: status === 201 };
    }
    const rec = data as Record<string, unknown>;
    const res: StageOfferResponse = {
      created: typeof rec['created'] === 'boolean' ? rec['created'] : status === 201,
    };
    if (typeof rec['offer'] === 'object' && rec['offer'] !== null) {
      res.offer = rec['offer'] as Record<string, unknown>;
    }
    return res;
  }

  async repairOffer(
    offerId: string,
    input: StageOfferRequest,
    options?: StageRequestOptions,
  ): Promise<RepairOfferResponse> {
    const validId = contractIdSchema.parse(offerId);
    if (input.metadata.offerId !== validId) {
      throw new ValidationError('repairOffer offerId must match metadata.offerId');
    }
    const endpoint = `/api/seller/offers/${encodeURIComponent(validId)}/repair`;
    const form = this.buildMultipartPayload(input);
    const { data } = await this.requestJson('POST', endpoint, form, options);
    if (typeof data !== 'object' || data === null) {
      return { repaired: true };
    }
    const rec = data as Record<string, unknown>;
    const res: RepairOfferResponse = {
      repaired: typeof rec['repaired'] === 'boolean' ? rec['repaired'] : true,
    };
    if (typeof rec['offer'] === 'object' && rec['offer'] !== null) {
      res.offer = rec['offer'] as Record<string, unknown>;
    }
    return res;
  }
}
