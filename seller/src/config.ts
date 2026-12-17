import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FiberCurrency,
  ValidationError,
  decimalStringToShannons,
  fiberCurrencySchema,
} from '@bibdrop/shared';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SELLER_PACKAGE_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** Maximum positive signed 64-bit integer supported by SQLite `INTEGER` columns. */
export const MAX_SQLITE_INT = (1n << 63n) - 1n;

export const DEFAULT_SELLER_HOST = '127.0.0.1';
export const DEFAULT_SELLER_GALLERY_PORT = 4020;
export const DEFAULT_SELLER_DATA_DIR = 'data/seller';
export const DEFAULT_SELLER_FIBER_RPC_URL = 'http://127.0.0.1:8229';
export const DEFAULT_FIBER_RPC_TIMEOUT_MS = 15_000;
export const DEFAULT_SPONSOR_API_URL = 'http://127.0.0.1:4000';
export const DEFAULT_SELLER_CORS_ORIGINS =
  'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4000';
export const DEFAULT_PRICE_SHANNONS = 100_000_000n;
export const DEFAULT_INVOICE_EXPIRY_SECONDS = 3_600;
export const DEFAULT_PACK_CONCURRENCY = 4;
export const DEFAULT_INVOICE_CACHE_TTL_MS = 10_000;
export const DEFAULT_MAX_UPLOAD_BYTES = 26_214_400; // 25 MiB

const CONTROL_OR_WS_RE = /[\u0000-\u001F\u007F\s]/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UINT_STR_RE = /^(?:0|[1-9][0-9]*)$/;
const LOWER_HEX_32_RE = /^[0-9a-f]{64}$/;
const PLACEHOLDER_RE = /^CHANGE_ME/i;

export interface SellerConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  fiberRpcUrl: string;
  fiberRpcBearerToken?: string;
  fiberRpcTimeoutMs: number;
  sponsorApiUrl: string;
  stagingApiKey: string;
  sealKey: string;
  adminToken: string;
  corsOrigins: readonly string[];
  currency: FiberCurrency;
  defaultPriceShannons: bigint;
  defaultInvoiceExpirySeconds: number;
  packConcurrency: number;
  invoiceCacheTtlMs: number;
  maxUploadBytes: number;
  trustProxy: boolean;
}

export interface LoadSellerConfigOptions {
  /** Explicit environment object (defaults to `process.env`). When supplied, `.env` loading defaults to `false`. */
  env?: Record<string, string | undefined>;
  /** Whether to load a `.env` file without overwriting existing keys. */
  loadEnv?: boolean;
  /** Path to the `.env` file (defaults to `<REPO_ROOT>/.env`). */
  envPath?: string;
  /** Base directory for resolving a relative `SELLER_DATA_DIR` (defaults to `<REPO_ROOT>`). */
  baseDir?: string;
}

/**
 * Parses a `.env` file, stripping a leading UTF-8 BOM (common in Windows PowerShell 5.1).
 * Returns key/value pairs without mutating `process.env`.
 */
export function parseDotEnv(envPath: string): Record<string, string> {
  if (!existsSync(envPath)) {
    return {};
  }
  const content = readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    let val = withoutExport.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Reads a `.env` file and populates only missing keys on `targetEnv` (non-overwriting).
 */
export function applyDotEnvFile(
  envPath: string,
  targetEnv: Record<string, string | undefined>,
): void {
  const parsed = parseDotEnv(envPath);
  for (const [key, value] of Object.entries(parsed)) {
    if (targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
}

function intEnvSchema(min: number, max: number, label: string) {
  return z
    .string()
    .trim()
    .regex(UINT_STR_RE, `${label} must be a non-negative integer`)
    .transform((v) => Number(v))
    .refine(
      (v) => Number.isSafeInteger(v) && v >= min && v <= max,
      `${label} must be an integer between ${min} and ${max}`,
    );
}

function httpUrlSchema(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .refine((raw) => {
      try {
        const parsed = new URL(raw);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    }, `${label} must be a valid http:// or https:// URL`)
    .transform((raw) => raw.replace(/\/+$/, ''));
}

function boolEnvSchema(label: string) {
  return z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (v) => v === 'true' || v === 'false' || v === '1' || v === '0',
      `${label} must be true/false or 1/0`,
    )
    .transform((v) => v === 'true' || v === '1');
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const rawSellerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SELLER_HOST: z
    .string()
    .trim()
    .min(1, 'SELLER_HOST must not be empty')
    .refine((v) => !CONTROL_OR_WS_RE.test(v), 'SELLER_HOST must not contain whitespace')
    .default(DEFAULT_SELLER_HOST),
  SELLER_GALLERY_PORT: intEnvSchema(0, 65_535, 'SELLER_GALLERY_PORT').default(
    DEFAULT_SELLER_GALLERY_PORT,
  ),
  SELLER_DATA_DIR: z
    .string()
    .trim()
    .min(1, 'SELLER_DATA_DIR must not be empty')
    .refine((v) => !CONTROL_CHAR_RE.test(v), 'SELLER_DATA_DIR contains invalid control characters')
    .default(DEFAULT_SELLER_DATA_DIR),
  SELLER_FIBER_RPC_URL: httpUrlSchema('SELLER_FIBER_RPC_URL').default(DEFAULT_SELLER_FIBER_RPC_URL),
  SELLER_FIBER_RPC_TOKEN: z
    .string()
    .min(1)
    .refine((v) => !CONTROL_OR_WS_RE.test(v), 'SELLER_FIBER_RPC_TOKEN must not contain whitespace')
    .refine((v) => !PLACEHOLDER_RE.test(v), 'SELLER_FIBER_RPC_TOKEN must not be a CHANGE_ME placeholder')
    .optional(),
  FIBER_RPC_TIMEOUT_MS: intEnvSchema(100, 300_000, 'FIBER_RPC_TIMEOUT_MS').default(
    DEFAULT_FIBER_RPC_TIMEOUT_MS,
  ),
  SPONSOR_API_URL: httpUrlSchema('SPONSOR_API_URL').default(DEFAULT_SPONSOR_API_URL),
  SELLER_STAGING_API_KEY: z
    .string({ error: 'SELLER_STAGING_API_KEY is required' })
    .min(1, 'SELLER_STAGING_API_KEY is required')
    .refine((v) => !CONTROL_OR_WS_RE.test(v), 'SELLER_STAGING_API_KEY must not contain whitespace')
    .refine((v) => !PLACEHOLDER_RE.test(v), 'SELLER_STAGING_API_KEY must not be a CHANGE_ME placeholder'),
  SELLER_SEAL_KEY: z
    .string({ error: 'SELLER_SEAL_KEY is required' })
    .refine((v) => !PLACEHOLDER_RE.test(v), 'SELLER_SEAL_KEY must not be a CHANGE_ME placeholder')
    .regex(LOWER_HEX_32_RE, 'SELLER_SEAL_KEY must be exactly 64 lowercase hex characters (32 bytes)'),
  SELLER_ADMIN_TOKEN: z
    .string({ error: 'SELLER_ADMIN_TOKEN is required' })
    .refine((v) => !PLACEHOLDER_RE.test(v), 'SELLER_ADMIN_TOKEN must not be a CHANGE_ME placeholder')
    .refine((v) => v.trim() === v, 'SELLER_ADMIN_TOKEN must not have leading or trailing whitespace')
    .refine((v) => !CONTROL_CHAR_RE.test(v), 'SELLER_ADMIN_TOKEN contains invalid control characters')
    .min(24, 'SELLER_ADMIN_TOKEN must be at least 24 characters'),
  SELLER_CORS_ORIGINS: z.string().default(DEFAULT_SELLER_CORS_ORIGINS),
  FIBER_CURRENCY: fiberCurrencySchema.default(FiberCurrency.Fibt),
  DEFAULT_PRICE_SHANNONS: z
    .string()
    .trim()
    .default(DEFAULT_PRICE_SHANNONS.toString(10))
    .transform((raw, ctx) => {
      try {
        return decimalStringToShannons(raw, {
          label: 'DEFAULT_PRICE_SHANNONS',
          allowZero: false,
          max: MAX_SQLITE_INT,
          strict: true,
        });
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          message: err instanceof Error ? err.message : 'Invalid DEFAULT_PRICE_SHANNONS',
        });
        return z.NEVER;
      }
    }),
  DEFAULT_INVOICE_EXPIRY_SECONDS: intEnvSchema(
    60,
    31_536_000,
    'DEFAULT_INVOICE_EXPIRY_SECONDS',
  ).default(DEFAULT_INVOICE_EXPIRY_SECONDS),
  PACK_CONCURRENCY: intEnvSchema(1, 16, 'PACK_CONCURRENCY').default(DEFAULT_PACK_CONCURRENCY),
  INVOICE_CACHE_TTL_MS: intEnvSchema(0, 60_000, 'INVOICE_CACHE_TTL_MS').default(
    DEFAULT_INVOICE_CACHE_TTL_MS,
  ),
  MAX_UPLOAD_BYTES: intEnvSchema(1_024, 104_857_600, 'MAX_UPLOAD_BYTES').default(
    DEFAULT_MAX_UPLOAD_BYTES,
  ),
  TRUST_PROXY: boolEnvSchema('TRUST_PROXY').default(false),
});

function parseCorsOrigins(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed === '*') {
      throw new ValidationError('SELLER_CORS_ORIGINS must not contain wildcard "*" when credentials are enabled');
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new ValidationError(`SELLER_CORS_ORIGINS contains invalid origin: ${trimmed}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ValidationError(`SELLER_CORS_ORIGINS origin must use http or https: ${trimmed}`);
    }
    seen.add(parsed.origin);
  }
  return Array.from(seen);
}

/**
 * Loads and validates seller pipeline & gallery server configuration.
 * Never embeds secret values in thrown error messages.
 */
export function loadSellerConfig(options: LoadSellerConfigOptions = {}): SellerConfig {
  const hasExplicitEnv = options.env !== undefined;
  const shouldLoadEnv = options.loadEnv ?? !hasExplicitEnv;
  const merged: Record<string, string | undefined> = { ...(options.env ?? process.env) };

  if (shouldLoadEnv) {
    const envPath = options.envPath ?? path.join(REPO_ROOT, '.env');
    applyDotEnvFile(envPath, merged);
  }

  // Support `.env.example` legacy aliases without overriding the canonical keys.
  const input = {
    NODE_ENV: nonEmpty(merged['NODE_ENV']),
    SELLER_HOST: nonEmpty(merged['SELLER_HOST']) ?? nonEmpty(merged['SELLER_GALLERY_HOST']),
    SELLER_GALLERY_PORT: nonEmpty(merged['SELLER_GALLERY_PORT']),
    SELLER_DATA_DIR: nonEmpty(merged['SELLER_DATA_DIR']),
    SELLER_FIBER_RPC_URL: nonEmpty(merged['SELLER_FIBER_RPC_URL']),
    SELLER_FIBER_RPC_TOKEN: nonEmpty(merged['SELLER_FIBER_RPC_TOKEN']),
    FIBER_RPC_TIMEOUT_MS: nonEmpty(merged['FIBER_RPC_TIMEOUT_MS']),
    SPONSOR_API_URL: nonEmpty(merged['SPONSOR_API_URL']) ?? nonEmpty(merged['SELLER_SPONSOR_API_URL']),
    SELLER_STAGING_API_KEY: merged['SELLER_STAGING_API_KEY'],
    SELLER_SEAL_KEY: merged['SELLER_SEAL_KEY'],
    SELLER_ADMIN_TOKEN: merged['SELLER_ADMIN_TOKEN'],
    SELLER_CORS_ORIGINS: merged['SELLER_CORS_ORIGINS'] !== undefined ? merged['SELLER_CORS_ORIGINS'] : undefined,
    FIBER_CURRENCY: nonEmpty(merged['FIBER_CURRENCY']),
    DEFAULT_PRICE_SHANNONS: nonEmpty(merged['DEFAULT_PRICE_SHANNONS']),
    DEFAULT_INVOICE_EXPIRY_SECONDS: nonEmpty(merged['DEFAULT_INVOICE_EXPIRY_SECONDS']),
    PACK_CONCURRENCY: nonEmpty(merged['PACK_CONCURRENCY']),
    INVOICE_CACHE_TTL_MS: nonEmpty(merged['INVOICE_CACHE_TTL_MS']),
    MAX_UPLOAD_BYTES: nonEmpty(merged['MAX_UPLOAD_BYTES']),
    TRUST_PROXY: nonEmpty(merged['TRUST_PROXY']),
  };

  const result = rawSellerEnvSchema.safeParse(input);
  if (!result.success) {
    const summary = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
      .join('; ');
    throw new ValidationError(`Invalid seller configuration: ${summary}`);
  }

  const parsed = result.data;
  const corsOrigins = parseCorsOrigins(parsed.SELLER_CORS_ORIGINS);
  const baseDir = options.baseDir ?? REPO_ROOT;
  const dataDir = path.isAbsolute(parsed.SELLER_DATA_DIR)
    ? path.normalize(parsed.SELLER_DATA_DIR)
    : path.resolve(baseDir, parsed.SELLER_DATA_DIR);

  const config: SellerConfig = {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.SELLER_HOST,
    port: parsed.SELLER_GALLERY_PORT,
    dataDir,
    dbPath: path.join(dataDir, 'seller.db'),
    fiberRpcUrl: parsed.SELLER_FIBER_RPC_URL,
    fiberRpcTimeoutMs: parsed.FIBER_RPC_TIMEOUT_MS,
    sponsorApiUrl: parsed.SPONSOR_API_URL,
    stagingApiKey: parsed.SELLER_STAGING_API_KEY,
    sealKey: parsed.SELLER_SEAL_KEY,
    adminToken: parsed.SELLER_ADMIN_TOKEN,
    corsOrigins,
    currency: parsed.FIBER_CURRENCY,
    defaultPriceShannons: parsed.DEFAULT_PRICE_SHANNONS,
    defaultInvoiceExpirySeconds: parsed.DEFAULT_INVOICE_EXPIRY_SECONDS,
    packConcurrency: parsed.PACK_CONCURRENCY,
    invoiceCacheTtlMs: parsed.INVOICE_CACHE_TTL_MS,
    maxUploadBytes: parsed.MAX_UPLOAD_BYTES,
    trustProxy: parsed.TRUST_PROXY,
  };

  if (parsed.SELLER_FIBER_RPC_TOKEN !== undefined) {
    config.fiberRpcBearerToken = parsed.SELLER_FIBER_RPC_TOKEN;
  }

  return config;
}
