export const REDACTED = '[REDACTED]';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SAFE_KEY_ALLOWLIST = new Set([
  'pubkey',
  'pubkeyhex',
  'publickey',
  'publickeyhex',
  'nodepubkey',
  'nodepubkeyhex',
  'payeepubkey',
  'payeepubkeyhex',
  'payeepublickey',
  'payeepublickeyhex',
  'biscuitpublickey',
  'idempotencykey',
  'storagekey',
  'objectkey',
  'primarykey',
  'sortkey',
  'cachekey',
  'paymenthash',
  'passhash',
  'tokenhash',
  'passtokenhash',
  'maskedpreimage',
  'maskedpaymentpreimage',
  'maskedtoken',
  'maskedkey',
]);

const EXACT_SENSITIVE_KEYS = new Set([
  'token',
  'passtoken',
  'preimage',
  'paymentpreimage',
  'paymentpreimagehex',
  'derivationsecret',
  'derivationsecrethex',
  'key',
  'secret',
  'password',
  'passwd',
  'authorization',
  'cookie',
  'setcookie',
  'sealkey',
  'privatekey',
  'seed',
  'seedhex',
  'sk',
  'fibersk',
  'nodesk',
  'mnemonic',
  'apikey',
  'xapikey',
  'sessionsecret',
]);

const SENSITIVE_SUBSTRINGS = [
  'preimage',
  'secret',
  'password',
  'passwd',
  'passphrase',
  'privatekey',
  'privkey',
  'sealkey',
  'apikey',
  'authorization',
  'cookie',
  'passtoken',
  'mnemonic',
  'seedphrase',
  'biscuit',
];

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeSetProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (UNSAFE_OBJECT_KEYS.has(key)) {
    return;
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function normalizeKeyName(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/g, '');
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKeyName(key);
  if (normalized.length === 0 || SAFE_KEY_ALLOWLIST.has(normalized)) {
    return false;
  }
  if (EXACT_SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  for (const needle of SENSITIVE_SUBSTRINGS) {
    if (normalized.includes(needle)) {
      return true;
    }
  }
  if (
    normalized.endsWith('token') ||
    normalized.endsWith('tokenhex') ||
    normalized.endsWith('key') ||
    normalized.endsWith('keyhex') ||
    normalized.endsWith('seed') ||
    normalized.endsWith('seedhex')
  ) {
    return true;
  }
  return false;
}

/**
 * Recursively clones a value while redacting sensitive object keys and converting
 * non-JSON values (`bigint`, `Error`, `Uint8Array`, circular refs, `Map`, `Set`) safely.
 */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString(10);
  }
  if (typeof value === 'symbol' || typeof value === 'function') {
    return String(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (value instanceof Uint8Array) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  try {
    if (value instanceof Error) {
      const serialized: Record<string, unknown> = {
        name: value.name,
        message: value.message,
      };
      if (typeof value.stack === 'string') {
        serialized['stack'] = value.stack;
      }
      for (const [k, v] of Object.entries(value)) {
        safeSetProperty(serialized, k, isSensitiveKey(k) ? REDACTED : redactValue(v, seen));
      }
      const cause = (value as Error & { cause?: unknown }).cause;
      if (cause !== undefined) {
        serialized['cause'] = redactValue(cause, seen);
      }
      return serialized;
    }

    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, seen));
    }

    if (value instanceof Map) {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of value.entries()) {
        const keyStr = String(k);
        safeSetProperty(obj, keyStr, isSensitiveKey(keyStr) ? REDACTED : redactValue(v, seen));
      }
      return obj;
    }

    if (value instanceof Set) {
      return Array.from(value.values(), (item) => redactValue(item, seen));
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      safeSetProperty(out, k, isSensitiveKey(k) ? REDACTED : redactValue(v, seen));
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  msg: string;
  [key: string]: unknown;
}

export type LogSink = (line: string, entry: LogEntry) => void;

export interface LoggerOptions {
  service: string;
  level?: LogLevel;
  bindings?: Record<string, unknown>;
  sink?: LogSink;
}

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

function readDefaultLogLevel(): LogLevel {
  const globalProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process;
  const raw = globalProcess?.env?.['LOG_LEVEL']?.toLowerCase();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return 'info';
}

function defaultSink(line: string, entry: LogEntry): void {
  if (entry.level === 'error') {
    console.error(line);
  } else if (entry.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function createLogger(options: LoggerOptions): Logger {
  const service = options.service;
  const minLevel = options.level ?? readDefaultLogLevel();
  const minPriority = LOG_LEVEL_PRIORITY[minLevel];
  const baseBindings = options.bindings
    ? (redactValue(options.bindings) as Record<string, unknown>)
    : {};
  const sink = options.sink ?? defaultSink;

  function emit(level: LogLevel, msg: string, meta?: Record<string, unknown>): void {
    if (LOG_LEVEL_PRIORITY[level] < minPriority) {
      return;
    }
    const redactedMeta = meta ? (redactValue(meta) as Record<string, unknown>) : {};
    const entry: LogEntry = {
      ...baseBindings,
      ...redactedMeta,
      timestamp: new Date().toISOString(),
      level,
      service,
      msg,
    };
    sink(JSON.stringify(entry), entry);
  }

  return {
    debug: (msg, meta) => emit('debug', msg, meta),
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
    child: (bindings) =>
      createLogger({
        service,
        level: minLevel,
        bindings: {
          ...baseBindings,
          ...(redactValue(bindings) as Record<string, unknown>),
        },
        sink,
      }),
  };
}
