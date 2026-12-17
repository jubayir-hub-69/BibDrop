import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  FiberCurrency,
  ValidationError,
  decimalStringToShannons,
  fiberCurrencySchema,
} from '@bibdrop/shared';

/** Maximum signed 64-bit integer representable in SQLite `INTEGER` columns. */
export const MAX_SQLITE_INT64 = (1n << 63n) - 1n;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const LOWER_HEX_32_RE = /^[0-9a-f]{64}$/;
const PLACEHOLDER_RE = /^change_me/i;
const SCRYPT_HASH_PREFIX = 'scrypt$v1$';
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type FiberNetwork = 'testnet' | 'mainnet' | 'devnet';
export type NodeEnv = 'development' | 'production' | 'test';
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface ApiConfig {
  readonly port: number;
  readonly host: string;
  readonly databasePath: string;
  readonly storageDir: string;
  readonly publicAppUrl: string;
  readonly corsOrigins: readonly string[];
  readonly sponsorAdminPassword: string | undefined;
  readonly sponsorAdminPasswordHash: string | undefined;
  readonly sponsorSessionSecret: string;
  readonly sponsorSealKey: string;
  readonly sponsorFiberRpcUrl: string;
  readonly fiberRpcTimeoutMs: number;
  readonly fiberNetwork: FiberNetwork;
  readonly fiberCurrency: FiberCurrency;
  readonly fiberMaxFeeShannons: bigint;
  readonly fiberMaxFeeRate: number;
  readonly maxConcurrentPayments: number;
  readonly minInvoiceRemainingSeconds: number;
  readonly reconcileIntervalMs: number;
  readonly dispatchLeaseMs: number;
  readonly maxUploadBytes: number;
  readonly passSessionTtlMs: number;
  readonly adminSessionTtlMs: number;
  readonly trustProxy: boolean;
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
}

export interface LoadConfigOptions {
  /** Explicit environment map (skips reading `process.env` and skips `.env` loading unless `loadEnv: true`). */
  env?: Record<string, string | undefined>;
  /** Whether to load `.env` without overwriting existing `process.env` entries. Defaults to `true` when `env` is omitted, `false` when `env` is supplied. */
  loadEnv?: boolean;
  /** Optional explicit `.env` file path. */
  envPath?: string;
  /** Working directory searched for `.env` before falling back to the repository root. */
  cwd?: string;
}

function findClosingQuote(raw: string, quote: '"'): number {
  let escaped = false;
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === quote) {
      return i;
    }
  }
  return -1;
}

function unescapeDoubleQuoted(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function stripInlineComment(raw: string): string {
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw;
}

/**
 * Parses a `.env` file with UTF-8 BOM stripping (safe for Windows PowerShell 5.1 files).
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const cleaned = content.replace(/^\uFEFF/, '');
  const parsed: Record<string, string> = {};

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trimStart()
      : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!ENV_KEY_RE.test(key)) {
      continue;
    }

    const rawValue = withoutExport.slice(eqIndex + 1).trim();
    let value: string;
    if (rawValue.startsWith('"')) {
      const closing = findClosingQuote(rawValue, '"');
      value =
        closing !== -1
          ? unescapeDoubleQuoted(rawValue.slice(1, closing))
          : stripInlineComment(rawValue).trim();
    } else if (rawValue.startsWith("'")) {
      const closing = rawValue.indexOf("'", 1);
      value =
        closing !== -1 ? rawValue.slice(1, closing) : stripInlineComment(rawValue).trim();
    } else {
      value = stripInlineComment(rawValue).trim();
    }

    parsed[key] = value;
  }

  return parsed;
}

/**
 * Reads `.env` (if present) and returns parsed key-value pairs without mutating `process.env`.
 */
export function readDotEnvFile(envPath: string): Record<string, string> {
  if (!existsSync(envPath)) {
    return {};
  }
  return parseDotEnvContent(readFileSync(envPath, 'utf8'));
}

function resolveDefaultEnvPath(cwd: string): string | undefined {
  const candidates = [path.resolve(cwd, '.env'), path.resolve(REPO_ROOT, '.env')];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Loads `.env` into `process.env` without overwriting already-defined entries.
 */
export function loadDotEnv(options?: { envPath?: string; cwd?: string }): string[] {
  const cwd = options?.cwd ?? process.cwd();
  const targetPath = options?.envPath ?? resolveDefaultEnvPath(cwd);
  if (targetPath === undefined) {
    return [];
  }
  const entries = readDotEnvFile(targetPath);
  const loadedKeys: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
      loadedKeys.push(key);
    }
  }
  return loadedKeys;
}

function readOptionalEnv(
  source: Record<string, string | undefined>,
  ...keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const raw = source[key];
    if (raw !== undefined) {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function parseHttpOrigin(raw: string, label: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError(`${label} must be a valid http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ValidationError(`${label} must use http or https protocol`);
  }
  return url.origin;
}

function parseIntEnv(
  label: string,
  min: number,
  max: number,
  defaultValue: number,
): z.ZodType<number> {
  return z.string().optional().transform((raw, ctx) => {
    if (raw === undefined) {
      return defaultValue;
    }
    if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) {
      ctx.addIssue({ code: 'custom', message: `${label} must be a base-10 integer` });
      return z.NEVER;
    }
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      ctx.addIssue({
        code: 'custom',
        message: `${label} must be an integer between ${min} and ${max}`,
      });
      return z.NEVER;
    }
    return num;
  });
}

function parseBoolEnv(label: string, defaultValue: boolean): z.ZodType<boolean> {
  return z.string().optional().transform((raw, ctx) => {
    if (raw === undefined) {
      return defaultValue;
    }
    const normalized = raw.toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
    ctx.addIssue({
      code: 'custom',
      message: `${label} must be one of true, false, 1, 0`,
    });
    return z.NEVER;
  });
}

function defaultCurrencyForNetwork(network: FiberNetwork): FiberCurrency {
  if (network === 'mainnet') {
    return FiberCurrency.Fibb;
  }
  if (network === 'devnet') {
    return FiberCurrency.Fibd;
  }
  return FiberCurrency.Fibt;
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_RE.test(value.trim());
}

const rawConfigSchema = z
  .object({
    port: parseIntEnv('PORT', 1, 65535, 4000),
    host: z.string().min(1).default('127.0.0.1'),
    databasePath: z.string().min(1).default('data/bibdrop.db'),
    storageDir: z.string().min(1).default('data/storage'),
    publicAppUrl: z
      .string()
      .default('http://127.0.0.1:5173')
      .transform((raw, ctx) => {
        try {
          return parseHttpOrigin(raw, 'PUBLIC_APP_URL');
        } catch (err) {
          ctx.addIssue({
            code: 'custom',
            message: err instanceof Error ? err.message : 'PUBLIC_APP_URL is invalid',
          });
          return z.NEVER;
        }
      }),
    corsOriginsRaw: z.string().optional(),
    sponsorAdminPassword: z.string().optional(),
    sponsorAdminPasswordHash: z.string().optional(),
    sponsorSessionSecret: z.string().optional(),
    sponsorSealKey: z.string().optional(),
    sponsorFiberRpcUrl: z
      .string()
      .default('http://127.0.0.1:8227')
      .transform((raw, ctx) => {
        try {
          const parsed = new URL(raw);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('SPONSOR_FIBER_RPC_URL must use http or https protocol');
          }
          return parsed.toString().replace(/\/$/, '');
        } catch (err) {
          ctx.addIssue({
            code: 'custom',
            message: err instanceof Error ? err.message : 'SPONSOR_FIBER_RPC_URL is invalid',
          });
          return z.NEVER;
        }
      }),
    fiberRpcTimeoutMs: parseIntEnv('FIBER_RPC_TIMEOUT_MS', 500, 300_000, 15_000),
    fiberNetwork: z.enum(['testnet', 'mainnet', 'devnet']).default('testnet'),
    fiberCurrencyRaw: fiberCurrencySchema.optional(),
    fiberMaxFeeShannons: z
      .string()
      .default('100000')
      .transform((raw, ctx) => {
        try {
          return decimalStringToShannons(raw, {
            label: 'FIBER_MAX_FEE_SHANNONS',
            allowZero: true,
            max: MAX_SQLITE_INT64,
            strict: true,
          });
        } catch (err) {
          ctx.addIssue({
            code: 'custom',
            message: err instanceof Error ? err.message : 'FIBER_MAX_FEE_SHANNONS is invalid',
          });
          return z.NEVER;
        }
      }),
    fiberMaxFeeRate: parseIntEnv('FIBER_MAX_FEE_RATE', 0, 1000, 5),
    maxConcurrentPayments: parseIntEnv('MAX_CONCURRENT_PAYMENTS', 1, 64, 6),
    minInvoiceRemainingSeconds: parseIntEnv('MIN_INVOICE_REMAINING_SECONDS', 0, 86_400, 60),
    reconcileIntervalMs: parseIntEnv('RECONCILE_INTERVAL_MS', 250, 3_600_000, 5000),
    dispatchLeaseMs: parseIntEnv('DISPATCH_LEASE_MS', 1000, 3_600_000, 30_000),
    maxUploadBytes: parseIntEnv('MAX_UPLOAD_BYTES', 1024, 104_857_600, 26_214_400),
    passSessionTtlMs: parseIntEnv('PASS_SESSION_TTL_MS', 1000, 30 * 86_400_000, 86_400_000),
    adminSessionTtlMs: parseIntEnv('ADMIN_SESSION_TTL_MS', 1000, 30 * 86_400_000, 43_200_000),
    trustProxy: parseBoolEnv('TRUST_PROXY', false),
    nodeEnv: z.enum(['development', 'production', 'test']).default('development'),
    logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((data, ctx) => {
    if (data.sponsorAdminPassword !== undefined && isPlaceholder(data.sponsorAdminPassword)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_ADMIN_PASSWORD'],
        message: 'SPONSOR_ADMIN_PASSWORD must not use a CHANGE_ME placeholder',
      });
    }
    if (
      data.sponsorAdminPasswordHash !== undefined &&
      isPlaceholder(data.sponsorAdminPasswordHash)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_ADMIN_PASSWORD_HASH'],
        message: 'SPONSOR_ADMIN_PASSWORD_HASH must not use a CHANGE_ME placeholder',
      });
    }
    if (
      data.sponsorAdminPasswordHash !== undefined &&
      !data.sponsorAdminPasswordHash.startsWith(SCRYPT_HASH_PREFIX)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_ADMIN_PASSWORD_HASH'],
        message: 'SPONSOR_ADMIN_PASSWORD_HASH must be a valid scrypt$v1 hash',
      });
    }
    if (data.sponsorAdminPassword === undefined && data.sponsorAdminPasswordHash === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_ADMIN_PASSWORD'],
        message: 'Either SPONSOR_ADMIN_PASSWORD or SPONSOR_ADMIN_PASSWORD_HASH is required',
      });
    }

    if (data.sponsorSessionSecret === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SESSION_SECRET'],
        message: 'SPONSOR_SESSION_SECRET is required',
      });
    } else if (isPlaceholder(data.sponsorSessionSecret)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SESSION_SECRET'],
        message: 'SPONSOR_SESSION_SECRET must not use a CHANGE_ME placeholder',
      });
    } else if (data.sponsorSessionSecret.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SESSION_SECRET'],
        message: 'SPONSOR_SESSION_SECRET must be at least 32 characters',
      });
    }

    if (data.sponsorSealKey === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SEAL_KEY'],
        message: 'SPONSOR_SEAL_KEY is required',
      });
    } else if (isPlaceholder(data.sponsorSealKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SEAL_KEY'],
        message: 'SPONSOR_SEAL_KEY must not use a CHANGE_ME placeholder',
      });
    } else if (!LOWER_HEX_32_RE.test(data.sponsorSealKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SPONSOR_SEAL_KEY'],
        message: 'SPONSOR_SEAL_KEY must be exactly 64 lowercase hexadecimal characters (32 bytes)',
      });
    }

    const expectedCurrency = defaultCurrencyForNetwork(data.fiberNetwork);
    if (data.fiberCurrencyRaw !== undefined && data.fiberCurrencyRaw !== expectedCurrency) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIBER_CURRENCY'],
        message: `FIBER_CURRENCY must be ${expectedCurrency} when FIBER_NETWORK=${data.fiberNetwork}`,
      });
    }
  });

/**
 * Loads and validates Sponsor API configuration from environment variables (and optionally `.env`).
 * Supports both canonical variable names (`PORT`, `HOST`, `DATABASE_PATH`, `STORAGE_DIR`, `CORS_ORIGINS`)
 * and `.env.example` prefixed aliases (`SPONSOR_API_PORT`, `SPONSOR_API_HOST`, `SPONSOR_DB_PATH`,
 * `SPONSOR_STORAGE_DIR`, `CORS_ORIGIN`). Never includes raw secret values in error messages.
 */
export function loadConfig(options?: LoadConfigOptions): ApiConfig {
  const useExplicitEnv = options?.env !== undefined;
  const shouldLoadEnv = options?.loadEnv ?? !useExplicitEnv;

  let source: Record<string, string | undefined>;
  if (useExplicitEnv) {
    if (shouldLoadEnv) {
      const cwd = options?.cwd ?? process.cwd();
      const targetPath = options?.envPath ?? resolveDefaultEnvPath(cwd);
      const fromFile = targetPath !== undefined ? readDotEnvFile(targetPath) : {};
      source = { ...fromFile, ...options.env };
    } else {
      source = options.env!;
    }
  } else {
    if (shouldLoadEnv) {
      loadDotEnv({ envPath: options?.envPath, cwd: options?.cwd });
    }
    source = process.env;
  }

  const parsed = rawConfigSchema.safeParse({
    port: readOptionalEnv(source, 'PORT', 'SPONSOR_API_PORT'),
    host: readOptionalEnv(source, 'HOST', 'SPONSOR_API_HOST'),
    databasePath: readOptionalEnv(source, 'DATABASE_PATH', 'SPONSOR_DB_PATH'),
    storageDir: readOptionalEnv(source, 'STORAGE_DIR', 'SPONSOR_STORAGE_DIR'),
    publicAppUrl: readOptionalEnv(source, 'PUBLIC_APP_URL'),
    corsOriginsRaw: readOptionalEnv(source, 'CORS_ORIGINS', 'CORS_ORIGIN'),
    sponsorAdminPassword: readOptionalEnv(source, 'SPONSOR_ADMIN_PASSWORD'),
    sponsorAdminPasswordHash: readOptionalEnv(source, 'SPONSOR_ADMIN_PASSWORD_HASH'),
    sponsorSessionSecret: readOptionalEnv(source, 'SPONSOR_SESSION_SECRET'),
    sponsorSealKey: readOptionalEnv(source, 'SPONSOR_SEAL_KEY'),
    sponsorFiberRpcUrl: readOptionalEnv(source, 'SPONSOR_FIBER_RPC_URL'),
    fiberRpcTimeoutMs: readOptionalEnv(source, 'FIBER_RPC_TIMEOUT_MS'),
    fiberNetwork: readOptionalEnv(source, 'FIBER_NETWORK'),
    fiberCurrencyRaw: readOptionalEnv(source, 'FIBER_CURRENCY'),
    fiberMaxFeeShannons: readOptionalEnv(source, 'FIBER_MAX_FEE_SHANNONS'),
    fiberMaxFeeRate: readOptionalEnv(source, 'FIBER_MAX_FEE_RATE'),
    maxConcurrentPayments: readOptionalEnv(source, 'MAX_CONCURRENT_PAYMENTS'),
    minInvoiceRemainingSeconds: readOptionalEnv(source, 'MIN_INVOICE_REMAINING_SECONDS'),
    reconcileIntervalMs: readOptionalEnv(source, 'RECONCILE_INTERVAL_MS'),
    dispatchLeaseMs: readOptionalEnv(source, 'DISPATCH_LEASE_MS'),
    maxUploadBytes: readOptionalEnv(source, 'MAX_UPLOAD_BYTES'),
    passSessionTtlMs: readOptionalEnv(source, 'PASS_SESSION_TTL_MS'),
    adminSessionTtlMs: readOptionalEnv(source, 'ADMIN_SESSION_TTL_MS'),
    trustProxy: readOptionalEnv(source, 'TRUST_PROXY'),
    nodeEnv: readOptionalEnv(source, 'NODE_ENV'),
    logLevel: readOptionalEnv(source, 'LOG_LEVEL'),
  });

  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join('.') : 'config';
        return `${key}: ${issue.message}`;
      })
      .join('; ');
    throw new ValidationError(`Invalid API configuration: ${summary}`, {
      code: 'INVALID_CONFIG',
    });
  }

  const data = parsed.data;
  const corsOriginsSet = new Set<string>();
  if (data.corsOriginsRaw !== undefined) {
    for (const part of data.corsOriginsRaw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (trimmed === '*') {
        throw new ValidationError(
          'CORS_ORIGINS must not contain wildcard "*" when cookie credentials are enabled',
          { code: 'INVALID_CONFIG' },
        );
      }
      corsOriginsSet.add(parseHttpOrigin(trimmed, 'CORS_ORIGINS'));
    }
  }
  if (corsOriginsSet.size === 0) {
    corsOriginsSet.add(data.publicAppUrl);
    corsOriginsSet.add('http://localhost:5173');
    corsOriginsSet.add('http://127.0.0.1:4020');
  }

  const baseDir = options?.cwd !== undefined ? path.resolve(options.cwd) : REPO_ROOT;
  const resolveDataPath = (raw: string, allowMemory: boolean): string => {
    if (allowMemory && raw === ':memory:') {
      return ':memory:';
    }
    return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(baseDir, raw);
  };

  return Object.freeze({
    port: data.port,
    host: data.host,
    databasePath: resolveDataPath(data.databasePath, true),
    storageDir: resolveDataPath(data.storageDir, false),
    publicAppUrl: data.publicAppUrl,
    corsOrigins: Object.freeze([...corsOriginsSet]),
    sponsorAdminPassword: data.sponsorAdminPassword,
    sponsorAdminPasswordHash: data.sponsorAdminPasswordHash,
    sponsorSessionSecret: data.sponsorSessionSecret!,
    sponsorSealKey: data.sponsorSealKey!,
    sponsorFiberRpcUrl: data.sponsorFiberRpcUrl,
    fiberRpcTimeoutMs: data.fiberRpcTimeoutMs,
    fiberNetwork: data.fiberNetwork,
    fiberCurrency: data.fiberCurrencyRaw ?? defaultCurrencyForNetwork(data.fiberNetwork),
    fiberMaxFeeShannons: data.fiberMaxFeeShannons,
    fiberMaxFeeRate: data.fiberMaxFeeRate,
    maxConcurrentPayments: data.maxConcurrentPayments,
    minInvoiceRemainingSeconds: data.minInvoiceRemainingSeconds,
    reconcileIntervalMs: data.reconcileIntervalMs,
    dispatchLeaseMs: data.dispatchLeaseMs,
    maxUploadBytes: data.maxUploadBytes,
    passSessionTtlMs: data.passSessionTtlMs,
    adminSessionTtlMs: data.adminSessionTtlMs,
    trustProxy: data.trustProxy,
    nodeEnv: data.nodeEnv,
    logLevel: data.logLevel,
  });
}
