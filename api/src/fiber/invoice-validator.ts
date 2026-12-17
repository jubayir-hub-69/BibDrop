import {
  FiberCurrency,
  MAX_FIBER_CKB_SHANNONS,
  MAX_U128_SHANNONS,
  MAX_U64_SHANNONS,
  ValidationError,
} from '@bibdrop/shared';
import {
  normalizeFiberPubkey,
  normalizeHash256,
  normalizeSliceHex,
  parseStrictHexQuantity,
} from './client.js';
import type { CkbInvoice, FiberHashAlgorithm, FiberPubkey, Hash256 } from './types.js';

/** Fiber v0.10.1 `CkbInvoice.signature` is 104 base32 u5 bytes serialized as 208 lowercase hex chars (no `0x`). */
const INVOICE_SIGNATURE_RE = /^[0-9a-f]{208}$/;
const MAX_RAW_INVOICE_CHARS = 32_768;
const VALID_CURRENCIES = new Set<string>(Object.values(FiberCurrency));

export type InvoiceValidationReason =
  | 'MALFORMED_INVOICE'
  | 'INVALID_RAW_INVOICE'
  | 'UNSIGNED_INVOICE'
  | 'INVALID_SIGNATURE'
  | 'CURRENCY_MISMATCH'
  | 'MISSING_AMOUNT'
  | 'INVALID_AMOUNT'
  | 'AMOUNT_MISMATCH'
  | 'INVALID_PAYMENT_HASH'
  | 'PAYMENT_HASH_MISMATCH'
  | 'DUPLICATE_ATTRIBUTE'
  | 'MISSING_PAYEE_PUBKEY'
  | 'INVALID_PAYEE_PUBKEY'
  | 'PAYEE_PUBKEY_MISMATCH'
  | 'MISSING_HASH_ALGORITHM'
  | 'UNSUPPORTED_HASH_ALGORITHM'
  | 'UNEXPECTED_UDT_SCRIPT'
  | 'UNEXPECTED_MPP'
  | 'INVALID_TIMESTAMP'
  | 'MISSING_EXPIRY'
  | 'INVALID_EXPIRY'
  | 'INVOICE_EXPIRED'
  | 'EXPIRY_TOO_SOON';

export class InvoiceValidationError extends ValidationError {
  readonly reason: InvoiceValidationReason;

  constructor(reason: InvoiceValidationReason, message: string, details?: Record<string, unknown>) {
    super(message, {
      code: `INVOICE_${reason}`,
      statusCode: 400,
      details: details !== undefined ? { reason, ...details } : { reason },
    });
    this.name = 'InvoiceValidationError';
    this.reason = reason;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ValidateStagedInvoiceInput {
  /** Parsed `CkbInvoice` returned by `FiberRpcClient.parseInvoice(...).invoice`. */
  parsed: CkbInvoice;
  /** Optional raw Bech32m invoice string for prefix/encoding sanity checks. */
  rawInvoice?: string;
  /** Expected currency (e.g. `"Fibt"` on CKB testnet). */
  expectedCurrency: FiberCurrency;
  /** Expected seller/payee compressed 33-byte secp256k1 pubkey (optional `0x`). */
  expectedPayeePubkey: string;
  /** Expected exact amount in integer shannons. */
  expectedAmountShannons: bigint;
  /** Expected 32-byte SHA-256 payment hash (optional `0x`). */
  expectedPaymentHash: string;
  /** Minimum remaining lifetime required in **seconds** (must be >= 0). */
  minRemainingSeconds: number;
  /** Reference wall-clock timestamp in **milliseconds** since UNIX epoch (defaults to `Date.now()`). */
  nowMs?: number;
  /** Expected molecule-serialized UDT script hex, or `null`/omitted to require a CKB-only invoice. */
  expectedUdtScriptHex?: string | null;
  /** When `true`, reject invoices advertising MPP (`basic_mpp_*` feature or `payment_secret`). */
  rejectMpp?: boolean;
}

export interface ValidatedStagedInvoice {
  currency: FiberCurrency;
  amountShannons: bigint;
  payeePubkey: FiberPubkey;
  paymentHash: Hash256;
  hashAlgorithm: 'sha256';
  /** Invoice creation timestamp in **milliseconds** since UNIX epoch. */
  timestampMs: bigint;
  /** Invoice relative expiry in **seconds**. */
  expirySeconds: bigint;
  /** Absolute expiry timestamp in **milliseconds** since UNIX epoch (`timestampMs + expirySeconds * 1000`). */
  expiresAtMs: bigint;
  /** Remaining lifetime in whole seconds (floored, always `>= minRemainingSeconds`). */
  remainingSeconds: number;
  signature: string;
  description: string | null;
  finalHtlcMinimumExpiryDeltaMs: bigint | null;
  allowMpp: boolean;
}

function fail(
  reason: InvoiceValidationReason,
  message: string,
  details?: Record<string, unknown>,
): never {
  throw new InvoiceValidationError(reason, message, details);
}

/**
 * Strictly validates a parsed Fiber `v0.10.1` invoice before staging or paying it.
 *
 * NOTE: Fiber's `parse_invoice` calls `from_str_allowing_unsigned`, so unsigned invoices
 * succeed at the RPC layer with `signature: null`. This validator rejects `signature === null`,
 * omitted `hash_algorithm` (which defaults to `ckb_hash`), omitted `expiry_time` (which never
 * expires), unexpected UDT scripts, duplicate single-valued attributes, and unit-correct expiry
 * (`data.timestamp` is in **milliseconds**; `expiry_time` is in **seconds**).
 *
 * Do NOT call this to gate decrypting an already-paid historical payment after invoice expiry.
 */
export function validateStagedInvoice(input: ValidateStagedInvoiceInput): ValidatedStagedInvoice {
  if (typeof input !== 'object' || input === null) {
    fail('MALFORMED_INVOICE', 'validateStagedInvoice input must be an object');
  }

  const {
    parsed,
    rawInvoice,
    expectedCurrency,
    expectedPayeePubkey,
    expectedAmountShannons,
    expectedPaymentHash,
    minRemainingSeconds,
    expectedUdtScriptHex,
    rejectMpp = false,
  } = input;

  if (!VALID_CURRENCIES.has(expectedCurrency)) {
    throw new ValidationError('expectedCurrency must be Fibb, Fibt, or Fibd');
  }
  const normExpectedUdt =
    expectedUdtScriptHex !== undefined && expectedUdtScriptHex !== null
      ? normalizeSliceHex(expectedUdtScriptHex, 'expectedUdtScriptHex')
      : null;
  const maxAmount = normExpectedUdt === null ? MAX_FIBER_CKB_SHANNONS : MAX_U128_SHANNONS;
  if (typeof expectedAmountShannons !== 'bigint' || expectedAmountShannons <= 0n || expectedAmountShannons > maxAmount) {
    throw new ValidationError(
      normExpectedUdt === null
        ? 'expectedAmountShannons for CKB must be a positive bigint strictly less than u64::MAX'
        : 'expectedAmountShannons must be a positive uint128 bigint',
    );
  }
  if (typeof minRemainingSeconds !== 'number' || !Number.isFinite(minRemainingSeconds) || minRemainingSeconds < 0) {
    throw new ValidationError('minRemainingSeconds must be a non-negative finite number');
  }
  const nowMs = input.nowMs ?? Date.now();
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs < 0) {
    throw new ValidationError('nowMs must be a non-negative finite number');
  }

  const normExpectedPubkey = normalizeFiberPubkey(expectedPayeePubkey, 'expectedPayeePubkey');
  const normExpectedHash = normalizeHash256(expectedPaymentHash, 'expectedPaymentHash');

  if (rawInvoice !== undefined) {
    if (
      typeof rawInvoice !== 'string' ||
      rawInvoice.length === 0 ||
      rawInvoice.length > MAX_RAW_INVOICE_CHARS ||
      rawInvoice.trim() !== rawInvoice ||
      /\s/.test(rawInvoice)
    ) {
      fail('INVALID_RAW_INVOICE', 'rawInvoice must be a non-empty string without whitespace');
    }
    const isLower = rawInvoice === rawInvoice.toLowerCase();
    const isUpper = rawInvoice === rawInvoice.toUpperCase();
    if (!isLower && !isUpper) {
      fail('INVALID_RAW_INVOICE', 'rawInvoice must not mix uppercase and lowercase Bech32m characters');
    }
    const expectedPrefix = expectedCurrency.toLowerCase();
    if (!rawInvoice.toLowerCase().startsWith(expectedPrefix)) {
      fail(
        'INVALID_RAW_INVOICE',
        `rawInvoice prefix does not match expected currency ${expectedCurrency}`,
      );
    }
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof parsed.data !== 'object' ||
    parsed.data === null ||
    !Array.isArray(parsed.data.attrs)
  ) {
    fail('MALFORMED_INVOICE', 'parsed invoice is missing required structure');
  }

  // 1. Signature MUST be present and well-formed (208 lowercase hex chars, no 0x).
  if (parsed.signature === null || parsed.signature === undefined) {
    fail('UNSIGNED_INVOICE', 'invoice is unsigned (signature is null)');
  }
  if (typeof parsed.signature !== 'string' || !INVOICE_SIGNATURE_RE.test(parsed.signature)) {
    fail(
      'INVALID_SIGNATURE',
      'invoice signature must be 208 lowercase hex characters without 0x prefix',
    );
  }

  // 2. Currency MUST match expected network currency (e.g. Fibt).
  if (parsed.currency !== expectedCurrency) {
    fail(
      'CURRENCY_MISMATCH',
      `invoice currency ${String(parsed.currency)} does not match expected ${expectedCurrency}`,
      { actual: parsed.currency, expected: expectedCurrency },
    );
  }

  // 3. Amount MUST be present and match expected exact shannons.
  if (parsed.amount === null || parsed.amount === undefined) {
    fail('MISSING_AMOUNT', 'invoice is missing an explicit amount');
  }
  let amountShannons: bigint;
  try {
    amountShannons = parseStrictHexQuantity(parsed.amount, MAX_U128_SHANNONS, 'invoice.amount').value;
  } catch (err) {
    fail(
      'INVALID_AMOUNT',
      err instanceof Error ? err.message : 'invoice amount is not a valid hex quantity',
    );
  }
  if (normExpectedUdt === null && amountShannons > MAX_FIBER_CKB_SHANNONS) {
    fail(
      'INVALID_AMOUNT',
      `CKB invoice amount ${amountShannons.toString(10)} must be strictly less than u64::MAX`,
    );
  }
  if (amountShannons !== expectedAmountShannons) {
    fail(
      'AMOUNT_MISMATCH',
      `invoice amount ${amountShannons.toString(10)} does not match expected ${expectedAmountShannons.toString(10)}`,
      {
        actualShannons: amountShannons.toString(10),
        expectedShannons: expectedAmountShannons.toString(10),
      },
    );
  }

  // 4. Payment hash MUST match expected hash.
  let paymentHash: Hash256;
  try {
    paymentHash = normalizeHash256(parsed.data.payment_hash, 'invoice.data.payment_hash');
  } catch (err) {
    fail(
      'INVALID_PAYMENT_HASH',
      err instanceof Error ? err.message : 'invoice payment_hash is invalid',
    );
  }
  if (paymentHash !== normExpectedHash) {
    fail('PAYMENT_HASH_MISMATCH', 'invoice payment_hash does not match expected payment hash');
  }

  // 5. Extract and deduplicate attributes.
  let payeePubkeyRaw: string | undefined;
  let hashAlgorithmRaw: FiberHashAlgorithm | undefined;
  let expiryTimeRaw: string | undefined;
  let udtScriptRaw: string | undefined;
  let description: string | null = null;
  let finalDeltaRaw: string | undefined;
  let hasPaymentSecret = false;
  let hasMppFeature = false;

  const seenSingleton = new Set<string>();
  const recordSingleton = (key: string): void => {
    if (seenSingleton.has(key)) {
      fail('DUPLICATE_ATTRIBUTE', `invoice contains duplicate "${key}" attribute`, { attribute: key });
    }
    seenSingleton.add(key);
  };

  for (const attr of parsed.data.attrs) {
    if (typeof attr !== 'object' || attr === null || Array.isArray(attr)) {
      fail('MALFORMED_INVOICE', 'invoice attribute must be an object');
    }
    const keys = Object.keys(attr);
    if (keys.length !== 1) {
      fail('MALFORMED_INVOICE', 'invoice attribute must be a single-key tagged object');
    }
    const record = attr as Record<string, unknown>;
    if ('payee_public_key' in record) {
      recordSingleton('payee_public_key');
      if (typeof record['payee_public_key'] !== 'string') {
        fail('INVALID_PAYEE_PUBKEY', 'invoice payee_public_key must be a string');
      }
      payeePubkeyRaw = record['payee_public_key'];
    } else if ('hash_algorithm' in record) {
      recordSingleton('hash_algorithm');
      if (record['hash_algorithm'] !== 'sha256' && record['hash_algorithm'] !== 'ckb_hash') {
        fail(
          'UNSUPPORTED_HASH_ALGORITHM',
          `unsupported invoice hash_algorithm: ${String(record['hash_algorithm'])}`,
        );
      }
      hashAlgorithmRaw = record['hash_algorithm'];
    } else if ('expiry_time' in record) {
      recordSingleton('expiry_time');
      if (typeof record['expiry_time'] !== 'string') {
        fail('INVALID_EXPIRY', 'invoice expiry_time must be a hex string');
      }
      expiryTimeRaw = record['expiry_time'];
    } else if ('udt_script' in record) {
      recordSingleton('udt_script');
      if (typeof record['udt_script'] !== 'string') {
        fail('UNEXPECTED_UDT_SCRIPT', 'invoice udt_script must be a hex string');
      }
      udtScriptRaw = record['udt_script'];
    } else if ('description' in record) {
      recordSingleton('description');
      if (typeof record['description'] === 'string') {
        description = record['description'];
      }
    } else if ('final_htlc_minimum_expiry_delta' in record) {
      recordSingleton('final_htlc_minimum_expiry_delta');
      if (typeof record['final_htlc_minimum_expiry_delta'] === 'string') {
        finalDeltaRaw = record['final_htlc_minimum_expiry_delta'];
      }
    } else if ('payment_secret' in record) {
      recordSingleton('payment_secret');
      hasPaymentSecret = true;
    } else if ('feature' in record) {
      if (Array.isArray(record['feature'])) {
        for (const feat of record['feature']) {
          if (typeof feat === 'string' && feat.toLowerCase().includes('mpp')) {
            hasMppFeature = true;
          }
        }
      }
    }
  }

  // 6. Payee pubkey MUST be present and match expected seller pubkey.
  if (payeePubkeyRaw === undefined) {
    fail('MISSING_PAYEE_PUBKEY', 'invoice is missing payee_public_key attribute');
  }
  let payeePubkey: FiberPubkey;
  try {
    payeePubkey = normalizeFiberPubkey(payeePubkeyRaw, 'invoice.payee_public_key');
  } catch (err) {
    fail(
      'INVALID_PAYEE_PUBKEY',
      err instanceof Error ? err.message : 'invoice payee_public_key is invalid',
    );
  }
  if (payeePubkey !== normExpectedPubkey) {
    fail('PAYEE_PUBKEY_MISMATCH', 'invoice payee_public_key does not match expected seller pubkey');
  }

  // 7. Hash algorithm MUST be explicitly present and equal "sha256" (omitted defaults to ckb_hash).
  if (hashAlgorithmRaw === undefined) {
    fail(
      'MISSING_HASH_ALGORITHM',
      'invoice is missing hash_algorithm attribute (Fiber defaults omitted hash_algorithm to ckb_hash)',
    );
  }
  if (hashAlgorithmRaw !== 'sha256') {
    fail(
      'UNSUPPORTED_HASH_ALGORITHM',
      `invoice hash_algorithm must be sha256, got ${hashAlgorithmRaw}`,
      { actual: hashAlgorithmRaw, expected: 'sha256' },
    );
  }

  // 8. UDT script must be absent for CKB-only invoices (or match expected UDT script).
  if (udtScriptRaw !== undefined) {
    let normActualUdt: string;
    try {
      normActualUdt = normalizeSliceHex(udtScriptRaw, 'invoice.udt_script');
    } catch {
      fail('UNEXPECTED_UDT_SCRIPT', 'invoice contains malformed udt_script attribute');
    }
    if (normExpectedUdt === null || normActualUdt !== normExpectedUdt) {
      fail('UNEXPECTED_UDT_SCRIPT', 'invoice contains an unexpected udt_script attribute');
    }
  } else if (normExpectedUdt !== null) {
    fail('UNEXPECTED_UDT_SCRIPT', 'invoice is missing expected udt_script attribute');
  }

  const allowMpp = hasPaymentSecret || hasMppFeature;
  if (rejectMpp && allowMpp) {
    fail('UNEXPECTED_MPP', 'invoice enables MPP, which is disallowed by policy');
  }

  // 9. Timestamp (milliseconds) and expiry_time (seconds) MUST be present and not expired/too soon.
  let timestampMs: bigint;
  try {
    timestampMs = parseStrictHexQuantity(
      parsed.data.timestamp,
      MAX_U128_SHANNONS,
      'invoice.data.timestamp',
    ).value;
  } catch (err) {
    fail(
      'INVALID_TIMESTAMP',
      err instanceof Error ? err.message : 'invoice timestamp is invalid',
    );
  }

  if (expiryTimeRaw === undefined) {
    fail(
      'MISSING_EXPIRY',
      'invoice is missing expiry_time attribute (unbounded invoices are rejected)',
    );
  }
  let expirySeconds: bigint;
  try {
    expirySeconds = parseStrictHexQuantity(
      expiryTimeRaw,
      MAX_U64_SHANNONS,
      'invoice.expiry_time',
    ).value;
  } catch (err) {
    fail('INVALID_EXPIRY', err instanceof Error ? err.message : 'invoice expiry_time is invalid');
  }
  if (expirySeconds === 0n) {
    fail('INVALID_EXPIRY', 'invoice expiry_time must be greater than zero seconds');
  }

  // timestamp is in MILLISECONDS; expiry_time is in SECONDS.
  const expiresAtMs = timestampMs + expirySeconds * 1000n;
  const nowMsBig = BigInt(Math.trunc(nowMs));
  const minRemainingMsBig = BigInt(Math.ceil(minRemainingSeconds * 1000));

  if (expiresAtMs <= nowMsBig) {
    fail('INVOICE_EXPIRED', 'invoice is already expired', {
      expiresAtMs: expiresAtMs.toString(10),
      nowMs: nowMsBig.toString(10),
    });
  }

  const remainingMs = expiresAtMs - nowMsBig;
  if (remainingMs < minRemainingMsBig) {
    fail(
      'EXPIRY_TOO_SOON',
      `invoice expires in ${remainingMs.toString(10)}ms, below minimum required ${minRemainingMsBig.toString(10)}ms`,
      {
        remainingMs: remainingMs.toString(10),
        minRemainingMs: minRemainingMsBig.toString(10),
      },
    );
  }

  let finalHtlcMinimumExpiryDeltaMs: bigint | null = null;
  if (finalDeltaRaw !== undefined) {
    try {
      finalHtlcMinimumExpiryDeltaMs = parseStrictHexQuantity(
        finalDeltaRaw,
        MAX_U64_SHANNONS,
        'invoice.final_htlc_minimum_expiry_delta',
      ).value;
    } catch {
      fail('MALFORMED_INVOICE', 'invoice final_htlc_minimum_expiry_delta is not a valid hex quantity');
    }
  }

  const remainingSecBig = remainingMs / 1000n;
  const remainingSeconds =
    remainingSecBig > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.MAX_SAFE_INTEGER
      : Number(remainingSecBig);

  return {
    currency: parsed.currency,
    amountShannons,
    payeePubkey,
    paymentHash,
    hashAlgorithm: 'sha256',
    timestampMs,
    expirySeconds,
    expiresAtMs,
    remainingSeconds,
    signature: parsed.signature,
    description,
    finalHtlcMinimumExpiryDeltaMs,
    allowMpp,
  };
}
