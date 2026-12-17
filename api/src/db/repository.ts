import { randomUUID, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  AppError,
  ConflictError,
  ExpiredError,
  FiberCurrency,
  InsufficientCapError,
  NotFoundError,
  ValidationError,
  maskHex,
} from '@bibdrop/shared';
import { MAX_SQLITE_INT64 } from '../config.js';
import type { DatabaseHandle } from './connection.js';
import type {
  AdminSessionRecord,
  ApplyOfferRepairParams,
  ApplyOfferRepairResult,
  BatchCreatePassItem,
  BatchCreatePassesOptions,
  BatchCreatePassesResult,
  ClaimDeliveryStatus,
  ClaimNextForDispatchParams,
  ClaimPayoutStatus,
  ClaimRecord,
  CreateAdminSessionParams,
  CreateEventParams,
  CreatePassSessionParams,
  CreatePhotographerParams,
  EventRecord,
  EventRowStatus,
  EventSummaryRecord,
  FailClaimAndReleaseParams,
  FailClaimAndReleaseResult,
  LedgerEntryRecord,
  LedgerEntryType,
  ListClaimsQuery,
  ListLedgerQuery,
  ListOffersQuery,
  ListPassesQuery,
  MarkClaimNeedsRepairParams,
  MarkClaimNeedsRepairResult,
  OfferRecord,
  OfferRowStatus,
  PageResult,
  PassListItem,
  PassOfferRecord,
  PassRecord,
  PassSessionRecord,
  PhotographerRecord,
  PhotographerStatus,
  ReissuePassOptions,
  ReissuePassResult,
  ReserveClaimParams,
  ReserveClaimResult,
  SessionLookupOptions,
  SettleClaimSuccessParams,
  SettleClaimSuccessResult,
  StageOfferParams,
  StageOfferResult,
  UpdateEventParams,
} from './types.js';

const MIN_SQLITE_INT64 = -(1n << 63n);
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const LOWER_SHA256_RE = /^[0-9a-f]{64}$/;
const LOWER_HASH256_RE = /^0x[0-9a-f]{64}$/;
const LOWER_PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
const LOWER_IV_RE = /^[0-9a-f]{24}$/;
const LOWER_TAG_RE = /^[0-9a-f]{32}$/;
const SESSION_TOUCH_INTERVAL_MS = 30_000;
const MAX_BATCH_PASSES = 2000;
const MAX_PAGE_LIMIT = 200;

interface RawRow {
  [key: string]: unknown;
}

function assertNonEmptyString(value: unknown, label: string, maxLen = 4096): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${label} must be a non-empty string`);
  }
  if (value.length > maxLen) {
    throw new ValidationError(`${label} exceeds maximum length of ${maxLen}`);
  }
  return value;
}

function assertSafeId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    throw new ValidationError(`${label} must match ${SAFE_ID_RE.source}`);
  }
  return value;
}

function assertSlug(value: unknown): string {
  if (typeof value !== 'string' || !SLUG_RE.test(value)) {
    throw new ValidationError('slug must be lowercase alphanumeric with hyphens (1–128 chars)');
  }
  return value;
}

function normalizeSha256Hex(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${label} must be a 64-character hex string`);
  }
  const lower = value.toLowerCase();
  if (!LOWER_SHA256_RE.test(lower)) {
    throw new ValidationError(`${label} must be exactly 64 hex characters (no 0x prefix)`);
  }
  return lower;
}

function normalizeHash256(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${label} must be a 0x-prefixed 64-character hex string`);
  }
  const lower = value.startsWith('0x') || value.startsWith('0X')
    ? `0x${value.slice(2).toLowerCase()}`
    : `0x${value.toLowerCase()}`;
  if (!LOWER_HASH256_RE.test(lower)) {
    throw new ValidationError(`${label} must be a 32-byte Hash256 (0x + 64 hex chars)`);
  }
  return lower;
}

function normalizePubkey(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${label} must be a compressed secp256k1 pubkey`);
  }
  const stripped = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
  const lower = stripped.toLowerCase();
  if (!LOWER_PUBKEY_RE.test(lower)) {
    throw new ValidationError(`${label} must be 66 lowercase hex chars (02/03 prefix, no 0x)`);
  }
  return lower;
}

function normalizeFixedLowerHex(value: unknown, re: RegExp, label: string): string {
  if (typeof value !== 'string' || !re.test(value.toLowerCase())) {
    throw new ValidationError(`${label} has invalid hex format`);
  }
  return value.toLowerCase();
}

function assertSqliteNonNegative(value: bigint, label: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_SQLITE_INT64) {
    throw new ValidationError(`${label} must be a bigint between 0 and ${MAX_SQLITE_INT64.toString(10)}`);
  }
  return value;
}

function assertSqlitePositive(value: bigint, label: string): bigint {
  assertSqliteNonNegative(value, label);
  if (value === 0n) {
    throw new ValidationError(`${label} must be greater than zero`);
  }
  return value;
}

function assertSqliteSigned(value: bigint, label: string): bigint {
  if (typeof value !== 'bigint' || value < MIN_SQLITE_INT64 || value > MAX_SQLITE_INT64) {
    throw new ValidationError(`${label} must fit within a signed 64-bit SQLite integer`);
  }
  return value;
}

function assertSafeNonNegInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function assertSafePosInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`${label} must be a positive safe integer`);
  }
  return value;
}

function toBigInt(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  throw new AppError(`Expected bigint for column ${label}, got ${typeof value}`, 'DB_TYPE_ERROR', 500);
}

function toNullableBigInt(value: unknown, label: string): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toBigInt(value, label);
}

function toSafeNumber(value: unknown, label: string): number {
  if (typeof value === 'bigint') {
    const num = Number(value);
    if (!Number.isSafeInteger(num)) {
      throw new AppError(`Integer column ${label} exceeds JS safe integer range`, 'DB_TYPE_ERROR', 500);
    }
    return num;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return value;
  }
  throw new AppError(`Expected integer for column ${label}, got ${typeof value}`, 'DB_TYPE_ERROR', 500);
}

function toNullableSafeNumber(value: unknown, label: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toSafeNumber(value, label);
}

function toStringCol(value: unknown, label: string): string {
  if (typeof value === 'string') {
    return value;
  }
  throw new AppError(`Expected string for column ${label}, got ${typeof value}`, 'DB_TYPE_ERROR', 500);
}

function toNullableStringCol(value: unknown, label: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toStringCol(value, label);
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length % 2 !== 0) {
    return false;
  }
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizePagination(pageRaw?: number, limitRaw?: number, defaultLimit = 50): {
  page: number;
  limit: number;
  offset: number;
} {
  const page = pageRaw === undefined ? 1 : Math.max(1, Math.trunc(pageRaw));
  const limit =
    limitRaw === undefined ? defaultLimit : Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.trunc(limitRaw)));
  if (!Number.isSafeInteger(page) || !Number.isSafeInteger(limit)) {
    throw new ValidationError('Invalid pagination parameters');
  }
  return { page, limit, offset: (page - 1) * limit };
}

function mapSqliteError(err: unknown, context: string): never {
  if (err instanceof AppError) {
    throw err;
  }
  const sqliteErr = err as { code?: string; message?: string };
  if (sqliteErr?.code === 'SQLITE_CONSTRAINT_UNIQUE' || sqliteErr?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
    throw new ConflictError(`${context}: conflicting unique record`, { cause: err });
  }
  if (sqliteErr?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
    throw new NotFoundError(`${context}: referenced parent record not found`, { cause: err });
  }
  if (sqliteErr?.code === 'SQLITE_CONSTRAINT_CHECK') {
    throw new ConflictError(`${context}: database constraint violation`, { cause: err });
  }
  throw err;
}

function mapEvent(row: RawRow): EventRecord {
  return {
    id: toStringCol(row['id'], 'events.id'),
    slug: toStringCol(row['slug'], 'events.slug'),
    name: toStringCol(row['name'], 'events.name'),
    description: toNullableStringCol(row['description'], 'events.description'),
    sponsorName: toStringCol(row['sponsor_name'], 'events.sponsor_name'),
    sponsorNote: toNullableStringCol(row['sponsor_note'], 'events.sponsor_note'),
    capShannons: toBigInt(row['cap_shannons'], 'events.cap_shannons'),
    reservedShannons: toBigInt(row['reserved_shannons'], 'events.reserved_shannons'),
    spentShannons: toBigInt(row['spent_shannons'], 'events.spent_shannons'),
    priceShannons: toBigInt(row['price_shannons'], 'events.price_shannons'),
    maxFeeShannons: toBigInt(row['max_fee_shannons'], 'events.max_fee_shannons'),
    maxFeeRate: toSafeNumber(row['max_fee_rate'], 'events.max_fee_rate'),
    currency: toStringCol(row['currency'], 'events.currency') as FiberCurrency,
    status: toStringCol(row['status'], 'events.status') as EventRowStatus,
    createdAtMs: toSafeNumber(row['created_at_ms'], 'events.created_at_ms'),
    updatedAtMs: toSafeNumber(row['updated_at_ms'], 'events.updated_at_ms'),
  };
}

function mapPhotographer(row: RawRow): PhotographerRecord {
  return {
    id: toStringCol(row['id'], 'photographers.id'),
    eventId: toStringCol(row['event_id'], 'photographers.event_id'),
    displayName: toStringCol(row['display_name'], 'photographers.display_name'),
    fiberPubkey: toStringCol(row['fiber_pubkey'], 'photographers.fiber_pubkey'),
    apiKeyHash: toStringCol(row['api_key_hash'], 'photographers.api_key_hash'),
    apiKeyPrefix: toStringCol(row['api_key_prefix'], 'photographers.api_key_prefix'),
    status: toStringCol(row['status'], 'photographers.status') as PhotographerStatus,
    createdAtMs: toSafeNumber(row['created_at_ms'], 'photographers.created_at_ms'),
    updatedAtMs: toSafeNumber(row['updated_at_ms'], 'photographers.updated_at_ms'),
  };
}

function mapPass(row: RawRow): PassRecord {
  return {
    id: toStringCol(row['id'], 'passes.id'),
    eventId: toStringCol(row['event_id'], 'passes.event_id'),
    passHash: toStringCol(row['pass_hash'], 'passes.pass_hash'),
    bibNumber: toStringCol(row['bib_number'], 'passes.bib_number'),
    runnerLabel: toNullableStringCol(row['runner_label'], 'passes.runner_label'),
    expiresAtMs: toSafeNumber(row['expires_at_ms'], 'passes.expires_at_ms'),
    revokedAtMs: toNullableSafeNumber(row['revoked_at_ms'], 'passes.revoked_at_ms'),
    createdAtMs: toSafeNumber(row['created_at_ms'], 'passes.created_at_ms'),
  };
}

function mapPassSession(row: RawRow): PassSessionRecord {
  return {
    id: toStringCol(row['id'], 'pass_sessions.id'),
    passId: toStringCol(row['pass_id'], 'pass_sessions.pass_id'),
    eventId: toStringCol(row['event_id'], 'pass_sessions.event_id'),
    sessionHash: toStringCol(row['session_hash'], 'pass_sessions.session_hash'),
    expiresAtMs: toSafeNumber(row['expires_at_ms'], 'pass_sessions.expires_at_ms'),
    createdAtMs: toSafeNumber(row['created_at_ms'], 'pass_sessions.created_at_ms'),
    lastSeenAtMs: toSafeNumber(row['last_seen_at_ms'], 'pass_sessions.last_seen_at_ms'),
  };
}

function mapAdminSession(row: RawRow): AdminSessionRecord {
  return {
    id: toStringCol(row['id'], 'admin_sessions.id'),
    sessionHash: toStringCol(row['session_hash'], 'admin_sessions.session_hash'),
    label: toStringCol(row['label'], 'admin_sessions.label'),
    expiresAtMs: toSafeNumber(row['expires_at_ms'], 'admin_sessions.expires_at_ms'),
    createdAtMs: toSafeNumber(row['created_at_ms'], 'admin_sessions.created_at_ms'),
    lastSeenAtMs: toSafeNumber(row['last_seen_at_ms'], 'admin_sessions.last_seen_at_ms'),
  };
}

function mapOffer(row: RawRow): OfferRecord {
  return {
    id: toStringCol(row['id'], 'offers.id'),
    eventId: toStringCol(row['event_id'], 'offers.event_id'),
    photographerId: toStringCol(row['photographer_id'], 'offers.photographer_id'),
    photoCode: toStringCol(row['photo_code'], 'offers.photo_code'),
    title: toNullableStringCol(row['title'], 'offers.title'),
    mimeType: toStringCol(row['mime_type'], 'offers.mime_type'),
    width: toSafeNumber(row['width'], 'offers.width'),
    height: toSafeNumber(row['height'], 'offers.height'),
    plaintextBytes: toSafeNumber(row['plaintext_bytes'], 'offers.plaintext_bytes'),
    ciphertextBytes: toSafeNumber(row['ciphertext_bytes'], 'offers.ciphertext_bytes'),
    ciphertextSha256: toStringCol(row['ciphertext_sha256'], 'offers.ciphertext_sha256'),
    ivHex: toStringCol(row['iv_hex'], 'offers.iv_hex'),
    authTagHex: toStringCol(row['auth_tag_hex'], 'offers.auth_tag_hex'),
    sealedDerivationSecret: toStringCol(
      row['sealed_derivation_secret'],
      'offers.sealed_derivation_secret',
    ),
    encryptedRelPath: toStringCol(row['encrypted_rel_path'], 'offers.encrypted_rel_path'),
    previewRelPath: toStringCol(row['preview_rel_path'], 'offers.preview_rel_path'),
    previewMimeType: toStringCol(row['preview_mime_type'], 'offers.preview_mime_type'),
    priceShannons: toBigInt(row['price_shannons'], 'offers.price_shannons'),
    paymentHash: toStringCol(row['payment_hash'], 'offers.payment_hash'),
    invoiceRaw: toStringCol(row['invoice_raw'], 'offers.invoice_raw'),
    invoiceExpiresAtMs: toSafeNumber(row['invoice_expires_at_ms'], 'offers.invoice_expires_at_ms'),
    status: toStringCol(row['status'], 'offers.status') as OfferRowStatus,
    createdAtMs: toSafeNumber(row['created_at_ms'], 'offers.created_at_ms'),
    updatedAtMs: toSafeNumber(row['updated_at_ms'], 'offers.updated_at_ms'),
  };
}

function mapClaim(row: RawRow): ClaimRecord {
  return {
    id: toStringCol(row['id'], 'claims.id'),
    eventId: toStringCol(row['event_id'], 'claims.event_id'),
    passId: toStringCol(row['pass_id'], 'claims.pass_id'),
    passHash: toStringCol(row['pass_hash'], 'claims.pass_hash'),
    offerId: toStringCol(row['offer_id'], 'claims.offer_id'),
    photographerId: toStringCol(row['photographer_id'], 'claims.photographer_id'),
    paymentHash: toStringCol(row['payment_hash'], 'claims.payment_hash'),
    priceShannons: toBigInt(row['price_shannons'], 'claims.price_shannons'),
    reservedFeeShannons: toBigInt(row['reserved_fee_shannons'], 'claims.reserved_fee_shannons'),
    reservedActiveShannons: toBigInt(
      row['reserved_active_shannons'],
      'claims.reserved_active_shannons',
    ),
    actualFeeShannons: toNullableBigInt(row['actual_fee_shannons'], 'claims.actual_fee_shannons'),
    feeReconciled: toSafeNumber(row['fee_reconciled'], 'claims.fee_reconciled') === 1,
    payoutStatus: toStringCol(row['payout_status'], 'claims.payout_status') as ClaimPayoutStatus,
    deliveryStatus: toStringCol(
      row['delivery_status'],
      'claims.delivery_status',
    ) as ClaimDeliveryStatus,
    sealedPreimage: toNullableStringCol(row['sealed_preimage'], 'claims.sealed_preimage'),
    preimageMasked: toNullableStringCol(row['preimage_masked'], 'claims.preimage_masked'),
    paymentHashMasked: toStringCol(row['payment_hash_masked'], 'claims.payment_hash_masked'),
    fiberFailedError: toNullableStringCol(row['fiber_failed_error'], 'claims.fiber_failed_error'),
    repairReason: toNullableStringCol(row['repair_reason'], 'claims.repair_reason'),
    dispatchAttempts: toSafeNumber(row['dispatch_attempts'], 'claims.dispatch_attempts'),
    dispatchLeaseOwner: toNullableStringCol(
      row['dispatch_lease_owner'],
      'claims.dispatch_lease_owner',
    ),
    dispatchLeaseExpiresAtMs: toNullableSafeNumber(
      row['dispatch_lease_expires_at_ms'],
      'claims.dispatch_lease_expires_at_ms',
    ),
    downloadCount: toSafeNumber(row['download_count'], 'claims.download_count'),
    createdAtMs: toSafeNumber(row['created_at_ms'], 'claims.created_at_ms'),
    updatedAtMs: toSafeNumber(row['updated_at_ms'], 'claims.updated_at_ms'),
    settledAtMs: toNullableSafeNumber(row['settled_at_ms'], 'claims.settled_at_ms'),
    firstDeliveredAtMs: toNullableSafeNumber(
      row['first_delivered_at_ms'],
      'claims.first_delivered_at_ms',
    ),
    ...(row['bib_number'] !== undefined
      ? { bibNumber: toNullableStringCol(row['bib_number'], 'passes.bib_number') }
      : {}),
    ...(row['photo_code'] !== undefined
      ? { photoCode: toNullableStringCol(row['photo_code'], 'offers.photo_code') }
      : {}),
  };
}

function mapLedgerEntry(row: RawRow): LedgerEntryRecord {
  return {
    id: toSafeNumber(row['id'], 'ledger_entries.id'),
    eventId: toStringCol(row['event_id'], 'ledger_entries.event_id'),
    claimId: toNullableStringCol(row['claim_id'], 'ledger_entries.claim_id'),
    entryType: toStringCol(row['entry_type'], 'ledger_entries.entry_type') as LedgerEntryType,
    deltaCapShannons: toBigInt(row['delta_cap_shannons'], 'ledger_entries.delta_cap_shannons'),
    deltaReservedShannons: toBigInt(
      row['delta_reserved_shannons'],
      'ledger_entries.delta_reserved_shannons',
    ),
    deltaSpentShannons: toBigInt(
      row['delta_spent_shannons'],
      'ledger_entries.delta_spent_shannons',
    ),
    paymentHash: toNullableStringCol(row['payment_hash'], 'ledger_entries.payment_hash'),
    note: toNullableStringCol(row['note'], 'ledger_entries.note'),
    createdAtMs: toSafeNumber(row['created_at_ms'], 'ledger_entries.created_at_ms'),
  };
}

/**
 * Atomic, `bigint`-safe SQLite repository enforcing BibDrop's one-payment-per-pass,
 * strict budget-cap, single-shot fee reconciliation, and audit-ledger invariants.
 */
export class BibDropRepository {
  private readonly handle: DatabaseHandle;
  private readonly db: Database.Database;
  private readonly insertLedgerStmt: Database.Statement;

  constructor(handle: DatabaseHandle) {
    this.handle = handle;
    this.db = handle.db;
    this.insertLedgerStmt = this.db.prepare(`
      INSERT INTO ledger_entries (
        event_id, claim_id, entry_type,
        delta_cap_shannons, delta_reserved_shannons, delta_spent_shannons,
        payment_hash, note, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  private safeStmt(sql: string): Database.Statement {
    return this.db.prepare(sql).safeIntegers(true);
  }

  private writeLedger(params: {
    eventId: string;
    claimId?: string | null;
    entryType: LedgerEntryType;
    deltaCapShannons?: bigint;
    deltaReservedShannons?: bigint;
    deltaSpentShannons?: bigint;
    paymentHash?: string | null;
    note?: string | null;
    createdAtMs: number;
  }): void {
    const deltaCap = assertSqliteSigned(params.deltaCapShannons ?? 0n, 'deltaCapShannons');
    const deltaReserved = assertSqliteSigned(
      params.deltaReservedShannons ?? 0n,
      'deltaReservedShannons',
    );
    const deltaSpent = assertSqliteSigned(params.deltaSpentShannons ?? 0n, 'deltaSpentShannons');
    this.insertLedgerStmt.run(
      params.eventId,
      params.claimId ?? null,
      params.entryType,
      deltaCap,
      deltaReserved,
      deltaSpent,
      params.paymentHash ?? null,
      params.note ?? null,
      params.createdAtMs,
    );
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  createEvent(input: CreateEventParams): EventRecord {
    const id = input.id !== undefined ? assertSafeId(input.id, 'event.id') : randomUUID();
    const slug = assertSlug(input.slug);
    const name = assertNonEmptyString(input.name, 'event.name', 200);
    const sponsorName = assertNonEmptyString(input.sponsorName, 'event.sponsorName', 200);
    const capShannons = assertSqliteNonNegative(input.capShannons, 'event.capShannons');
    const priceShannons = assertSqlitePositive(input.priceShannons, 'event.priceShannons');
    const maxFeeShannons = assertSqliteNonNegative(input.maxFeeShannons, 'event.maxFeeShannons');
    const maxFeeRate = assertSafeNonNegInt(input.maxFeeRate ?? 5, 'event.maxFeeRate');
    const currency = input.currency ?? FiberCurrency.Fibt;
    const status: EventRowStatus = input.status ?? 'active';
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');

    try {
      return this.handle.transactionImmediate(() => {
        this.db
          .prepare(`
            INSERT INTO events (
              id, slug, name, description, sponsor_name, sponsor_note,
              cap_shannons, reserved_shannons, spent_shannons,
              price_shannons, max_fee_shannons, max_fee_rate,
              currency, status, created_at_ms, updated_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            id,
            slug,
            name,
            input.description ?? null,
            sponsorName,
            input.sponsorNote ?? null,
            capShannons,
            priceShannons,
            maxFeeShannons,
            maxFeeRate,
            currency,
            status,
            nowMs,
            nowMs,
          );

        this.writeLedger({
          eventId: id,
          entryType: 'cap_set',
          deltaCapShannons: capShannons,
          note: input.note ?? 'Initial event budget cap',
          createdAtMs: nowMs,
        });

        const row = this.safeStmt('SELECT * FROM events WHERE id = ?').get(id) as RawRow;
        return mapEvent(row);
      });
    } catch (err) {
      mapSqliteError(err, 'createEvent');
    }
  }

  getEventById(id: string): EventRecord | null {
    const row = this.safeStmt('SELECT * FROM events WHERE id = ?').get(id) as RawRow | undefined;
    return row !== undefined ? mapEvent(row) : null;
  }

  getEventBySlug(slug: string): EventRecord | null {
    const row = this.safeStmt('SELECT * FROM events WHERE slug = ?').get(slug) as RawRow | undefined;
    return row !== undefined ? mapEvent(row) : null;
  }

  listEvents(options?: { status?: EventRowStatus }): EventRecord[] {
    const rows = options?.status !== undefined
      ? (this.safeStmt('SELECT * FROM events WHERE status = ? ORDER BY created_at_ms DESC, id ASC').all(
          options.status,
        ) as RawRow[])
      : (this.safeStmt('SELECT * FROM events ORDER BY created_at_ms DESC, id ASC').all() as RawRow[]);
    return rows.map(mapEvent);
  }

  updateEvent(id: string, patch: UpdateEventParams): EventRecord {
    const nowMs = assertSafeNonNegInt(patch.nowMs ?? Date.now(), 'nowMs');
    try {
      return this.handle.transactionImmediate(() => {
        const existing = this.getEventById(id);
        if (existing === null) {
          throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
        }

        const nextName = patch.name !== undefined ? assertNonEmptyString(patch.name, 'event.name', 200) : existing.name;
        const nextDescription = patch.description !== undefined ? patch.description : existing.description;
        const nextSponsorName =
          patch.sponsorName !== undefined
            ? assertNonEmptyString(patch.sponsorName, 'event.sponsorName', 200)
            : existing.sponsorName;
        const nextSponsorNote = patch.sponsorNote !== undefined ? patch.sponsorNote : existing.sponsorNote;
        const nextCap =
          patch.capShannons !== undefined
            ? assertSqliteNonNegative(patch.capShannons, 'event.capShannons')
            : existing.capShannons;
        const nextPrice =
          patch.priceShannons !== undefined
            ? assertSqlitePositive(patch.priceShannons, 'event.priceShannons')
            : existing.priceShannons;
        const nextMaxFee =
          patch.maxFeeShannons !== undefined
            ? assertSqliteNonNegative(patch.maxFeeShannons, 'event.maxFeeShannons')
            : existing.maxFeeShannons;
        const nextMaxFeeRate =
          patch.maxFeeRate !== undefined
            ? assertSafeNonNegInt(patch.maxFeeRate, 'event.maxFeeRate')
            : existing.maxFeeRate;
        const nextStatus: EventRowStatus = patch.status ?? existing.status;

        const committed = existing.reservedShannons + existing.spentShannons;
        if (nextCap < committed) {
          throw new ConflictError('New event cap cannot be lower than reserved plus spent shannons', {
            code: 'CAP_BELOW_COMMITTED',
            details: {
              requestedCapShannons: nextCap.toString(10),
              reservedShannons: existing.reservedShannons.toString(10),
              spentShannons: existing.spentShannons.toString(10),
            },
          });
        }

        this.db
          .prepare(`
            UPDATE events
            SET name = ?, description = ?, sponsor_name = ?, sponsor_note = ?,
                cap_shannons = ?, price_shannons = ?, max_fee_shannons = ?,
                max_fee_rate = ?, status = ?, updated_at_ms = ?
            WHERE id = ?
          `)
          .run(
            nextName,
            nextDescription,
            nextSponsorName,
            nextSponsorNote,
            nextCap,
            nextPrice,
            nextMaxFee,
            nextMaxFeeRate,
            nextStatus,
            nowMs,
            id,
          );

        if (nextCap !== existing.capShannons) {
          this.writeLedger({
            eventId: id,
            entryType: 'cap_updated',
            deltaCapShannons: nextCap - existing.capShannons,
            note: patch.note ?? 'Event budget cap updated',
            createdAtMs: nowMs,
          });
        }

        return this.getEventById(id)!;
      });
    } catch (err) {
      mapSqliteError(err, 'updateEvent');
    }
  }

  // -------------------------------------------------------------------------
  // Photographers
  // -------------------------------------------------------------------------

  createPhotographer(input: CreatePhotographerParams): PhotographerRecord {
    const id = input.id !== undefined ? assertSafeId(input.id, 'photographer.id') : randomUUID();
    const eventId = assertSafeId(input.eventId, 'photographer.eventId');
    const displayName = assertNonEmptyString(input.displayName, 'photographer.displayName', 200);
    const fiberPubkey = normalizePubkey(input.fiberPubkey, 'photographer.fiberPubkey');
    const apiKeyHash = normalizeSha256Hex(input.apiKeyHash, 'photographer.apiKeyHash');
    const apiKeyPrefix = assertNonEmptyString(input.apiKeyPrefix, 'photographer.apiKeyPrefix', 32);
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');

    try {
      return this.handle.transactionImmediate(() => {
        if (this.getEventById(eventId) === null) {
          throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
        }
        this.db
          .prepare(`
            INSERT INTO photographers (
              id, event_id, display_name, fiber_pubkey,
              api_key_hash, api_key_prefix, status,
              created_at_ms, updated_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
          `)
          .run(id, eventId, displayName, fiberPubkey, apiKeyHash, apiKeyPrefix, nowMs, nowMs);

        return this.getPhotographerById(id)!;
      });
    } catch (err) {
      mapSqliteError(err, 'createPhotographer');
    }
  }

  getPhotographerById(id: string): PhotographerRecord | null {
    const row = this.safeStmt('SELECT * FROM photographers WHERE id = ?').get(id) as
      | RawRow
      | undefined;
    return row !== undefined ? mapPhotographer(row) : null;
  }

  getPhotographerByApiKeyHash(apiKeyHash: string): PhotographerRecord | null {
    if (typeof apiKeyHash !== 'string' || !LOWER_SHA256_RE.test(apiKeyHash.toLowerCase())) {
      return null;
    }
    const normalized = apiKeyHash.toLowerCase();
    const row = this.safeStmt('SELECT * FROM photographers WHERE api_key_hash = ?').get(
      normalized,
    ) as RawRow | undefined;
    if (row === undefined) {
      return null;
    }
    const storedHash = toStringCol(row['api_key_hash'], 'photographers.api_key_hash').toLowerCase();
    if (!timingSafeHexEqual(normalized, storedHash)) {
      return null;
    }
    return mapPhotographer(row);
  }

  listPhotographers(
    eventId: string,
    options?: { status?: PhotographerStatus },
  ): PhotographerRecord[] {
    const rows = options?.status !== undefined
      ? (this.safeStmt(
          'SELECT * FROM photographers WHERE event_id = ? AND status = ? ORDER BY created_at_ms ASC, id ASC',
        ).all(eventId, options.status) as RawRow[])
      : (this.safeStmt(
          'SELECT * FROM photographers WHERE event_id = ? ORDER BY created_at_ms ASC, id ASC',
        ).all(eventId) as RawRow[]);
    return rows.map(mapPhotographer);
  }

  revokePhotographer(id: string, nowMs: number = Date.now()): PhotographerRecord {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const existing = this.getPhotographerById(id);
      if (existing === null) {
        throw new NotFoundError('Photographer not found', { code: 'PHOTOGRAPHER_NOT_FOUND' });
      }
      if (existing.status === 'revoked') {
        return existing;
      }
      this.db
        .prepare("UPDATE photographers SET status = 'revoked', updated_at_ms = ? WHERE id = ?")
        .run(ts, id);
      return this.getPhotographerById(id)!;
    });
  }

  // -------------------------------------------------------------------------
  // Passes & Pass Offers
  // -------------------------------------------------------------------------

  batchCreatePasses(
    eventId: string,
    items: readonly BatchCreatePassItem[],
    options?: BatchCreatePassesOptions,
  ): BatchCreatePassesResult {
    assertSafeId(eventId, 'eventId');
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_BATCH_PASSES) {
      throw new ValidationError(`batchCreatePasses requires between 1 and ${MAX_BATCH_PASSES} items`);
    }
    const nowMs = assertSafeNonNegInt(options?.nowMs ?? Date.now(), 'nowMs');
    const autoLink = options?.autoLinkOffers === true;

    const preparedItems = items.map((item, idx) => ({
      id: item.id !== undefined ? assertSafeId(item.id, `items[${idx}].id`) : randomUUID(),
      passHash: normalizeSha256Hex(item.passHash, `items[${idx}].passHash`),
      bibNumber: assertNonEmptyString(item.bibNumber, `items[${idx}].bibNumber`, 64),
      runnerLabel: item.runnerLabel ?? null,
      expiresAtMs: assertSafeNonNegInt(item.expiresAtMs, `items[${idx}].expiresAtMs`),
    }));

    try {
      return this.handle.transactionImmediate(() => {
        if (this.getEventById(eventId) === null) {
          throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
        }

        const exactOfferMap = new Map<string, string[]>();
        const prefixOfferMap = new Map<string, string[]>();

        if (autoLink) {
          const stagedOffers = this.db
            .prepare(
              "SELECT id, photo_code FROM offers WHERE event_id = ? AND status = 'staged' ORDER BY photo_code ASC, created_at_ms ASC, id ASC",
            )
            .all(eventId) as Array<{ id: string; photo_code: string }>;

          for (const offer of stagedOffers) {
            const lowerCode = offer.photo_code.toLowerCase();
            const exactList = exactOfferMap.get(lowerCode);
            if (exactList !== undefined) {
              exactList.push(offer.id);
            } else {
              exactOfferMap.set(lowerCode, [offer.id]);
            }

            let dashIdx = lowerCode.indexOf('-');
            while (dashIdx > 0) {
              const prefix = lowerCode.slice(0, dashIdx);
              const prefixList = prefixOfferMap.get(prefix);
              if (prefixList !== undefined) {
                prefixList.push(offer.id);
              } else {
                prefixOfferMap.set(prefix, [offer.id]);
              }
              dashIdx = lowerCode.indexOf('-', dashIdx + 1);
            }
          }
        }

        const insertPassStmt = this.db.prepare(`
          INSERT INTO passes (
            id, event_id, pass_hash, bib_number, runner_label,
            expires_at_ms, revoked_at_ms, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
        `);
        const insertLinkStmt = this.db.prepare(`
          INSERT OR IGNORE INTO pass_offers (pass_id, offer_id, display_order)
          VALUES (?, ?, ?)
        `);

        const createdPasses: PassRecord[] = [];
        let linkedOfferCount = 0;

        for (const item of preparedItems) {
          insertPassStmt.run(
            item.id,
            eventId,
            item.passHash,
            item.bibNumber,
            item.runnerLabel,
            item.expiresAtMs,
            nowMs,
          );

          createdPasses.push({
            id: item.id,
            eventId,
            passHash: item.passHash,
            bibNumber: item.bibNumber,
            runnerLabel: item.runnerLabel,
            expiresAtMs: item.expiresAtMs,
            revokedAtMs: null,
            createdAtMs: nowMs,
          });

          if (autoLink) {
            const bibLower = item.bibNumber.toLowerCase();
            const exactMatches = exactOfferMap.get(bibLower);
            const prefixMatches = prefixOfferMap.get(bibLower);
            if (exactMatches !== undefined || prefixMatches !== undefined) {
              const seen = new Set<string>();
              let order = 0;
              const linkList = (ids: readonly string[] | undefined): void => {
                if (ids === undefined) {
                  return;
                }
                for (const offerId of ids) {
                  if (seen.has(offerId)) {
                    continue;
                  }
                  seen.add(offerId);
                  const res = insertLinkStmt.run(item.id, offerId, order);
                  order += 1;
                  linkedOfferCount += res.changes;
                }
              };
              linkList(exactMatches);
              linkList(prefixMatches);
            }
          }
        }

        return { passes: createdPasses, linkedOfferCount };
      });
    } catch (err) {
      mapSqliteError(err, 'batchCreatePasses');
    }
  }

  getPassByHash(passHash: string): PassRecord | null {
    if (typeof passHash !== 'string' || !LOWER_SHA256_RE.test(passHash.toLowerCase())) {
      return null;
    }
    const normalized = passHash.toLowerCase();
    const row = this.safeStmt('SELECT * FROM passes WHERE pass_hash = ?').get(normalized) as
      | RawRow
      | undefined;
    if (row === undefined) {
      return null;
    }
    const stored = toStringCol(row['pass_hash'], 'passes.pass_hash').toLowerCase();
    if (!timingSafeHexEqual(normalized, stored)) {
      return null;
    }
    return mapPass(row);
  }

  getPassById(id: string): PassRecord | null {
    const row = this.safeStmt('SELECT * FROM passes WHERE id = ?').get(id) as RawRow | undefined;
    return row !== undefined ? mapPass(row) : null;
  }

  listPasses(eventId: string, query?: ListPassesQuery): PageResult<PassListItem> {
    const { page, limit, offset } = normalizePagination(query?.page, query?.limit, 50);
    const nowMs = assertSafeNonNegInt(query?.nowMs ?? Date.now(), 'nowMs');

    const conditions: string[] = ['p.event_id = ?'];
    const params: unknown[] = [eventId];

    if (query?.search !== undefined && query.search.trim().length > 0) {
      const pattern = `%${escapeLike(query.search.trim())}%`;
      conditions.push(
        "(p.bib_number LIKE ? ESCAPE '\\' OR COALESCE(p.runner_label, '') LIKE ? ESCAPE '\\' OR p.id LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern);
    }

    if (query?.status !== undefined) {
      switch (query.status) {
        case 'revoked':
          conditions.push('p.revoked_at_ms IS NOT NULL');
          break;
        case 'claimed':
          conditions.push("c.payout_status = 'succeeded'");
          break;
        case 'pending':
          conditions.push("c.payout_status IN ('pending', 'dispatching', 'inflight', 'unknown_outcome')");
          break;
        case 'expired':
          conditions.push(
            "p.revoked_at_ms IS NULL AND (c.id IS NULL OR c.payout_status = 'failed') AND p.expires_at_ms <= ?",
          );
          params.push(nowMs);
          break;
        case 'active':
          conditions.push(
            "p.revoked_at_ms IS NULL AND (c.id IS NULL OR c.payout_status = 'failed') AND p.expires_at_ms > ?",
          );
          params.push(nowMs);
          break;
      }
    }

    const whereSql = conditions.join(' AND ');
    const countRow = this.safeStmt(`
      SELECT COUNT(*) AS cnt
      FROM passes p
      LEFT JOIN claims c ON c.pass_id = p.id
      WHERE ${whereSql}
    `).get(...params) as RawRow;
    const total = toSafeNumber(countRow['cnt'], 'count');

    const rows = this.safeStmt(`
      SELECT
        p.*,
        c.id AS claim_id,
        c.payout_status AS claim_payout_status,
        c.delivery_status AS claim_delivery_status,
        c.offer_id AS claim_offer_id,
        (SELECT COUNT(*) FROM pass_offers po WHERE po.pass_id = p.id) AS offer_count
      FROM passes p
      LEFT JOIN claims c ON c.pass_id = p.id
      WHERE ${whereSql}
      ORDER BY p.created_at_ms DESC, p.id ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as RawRow[];

    const items: PassListItem[] = rows.map((row) => ({
      ...mapPass(row),
      offerCount: toSafeNumber(row['offer_count'], 'offer_count'),
      claimId: toNullableStringCol(row['claim_id'], 'claim_id'),
      claimPayoutStatus: toNullableStringCol(
        row['claim_payout_status'],
        'claim_payout_status',
      ) as ClaimPayoutStatus | null,
      claimDeliveryStatus: toNullableStringCol(
        row['claim_delivery_status'],
        'claim_delivery_status',
      ) as ClaimDeliveryStatus | null,
      claimOfferId: toNullableStringCol(row['claim_offer_id'], 'claim_offer_id'),
    }));

    return {
      items,
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  revokePass(passId: string, nowMs: number = Date.now()): PassRecord {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const existing = this.getPassById(passId);
      if (existing === null) {
        throw new NotFoundError('Pass not found', { code: 'PASS_NOT_FOUND' });
      }
      this.db
        .prepare('UPDATE passes SET revoked_at_ms = COALESCE(revoked_at_ms, ?) WHERE id = ?')
        .run(ts, passId);
      this.db.prepare('DELETE FROM pass_sessions WHERE pass_id = ?').run(passId);
      return this.getPassById(passId)!;
    });
  }

  reissuePass(
    passId: string,
    newPassHash: string,
    newExpiresAtMs: number,
    options?: ReissuePassOptions,
  ): ReissuePassResult {
    const normalizedHash = normalizeSha256Hex(newPassHash, 'newPassHash');
    const expiresAt = assertSafeNonNegInt(newExpiresAtMs, 'newExpiresAtMs');
    const nowMs = assertSafeNonNegInt(options?.nowMs ?? Date.now(), 'nowMs');
    const newPassId =
      options?.newPassId !== undefined ? assertSafeId(options.newPassId, 'newPassId') : randomUUID();

    try {
      return this.handle.transactionImmediate(() => {
        const oldPass = this.getPassById(passId);
        if (oldPass === null) {
          throw new NotFoundError('Pass not found', { code: 'PASS_NOT_FOUND' });
        }
        if (oldPass.revokedAtMs !== null) {
          throw new ConflictError('Cannot reissue a pass that is already revoked', {
            code: 'PASS_ALREADY_REVOKED',
          });
        }

        const existingClaim = this.getClaimByPassId(oldPass.id);
        if (existingClaim !== null && existingClaim.payoutStatus !== 'failed') {
          throw new ConflictError('Cannot reissue a pass with an active or succeeded claim', {
            code: 'PASS_HAS_ACTIVE_CLAIM',
          });
        }

        this.db
          .prepare(`
            INSERT INTO passes (
              id, event_id, pass_hash, bib_number, runner_label,
              expires_at_ms, revoked_at_ms, created_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
          `)
          .run(
            newPassId,
            oldPass.eventId,
            normalizedHash,
            oldPass.bibNumber,
            oldPass.runnerLabel,
            expiresAt,
            nowMs,
          );

        const copyRes = this.db
          .prepare(`
            INSERT INTO pass_offers (pass_id, offer_id, display_order)
            SELECT ?, offer_id, display_order
            FROM pass_offers
            WHERE pass_id = ?
            ORDER BY display_order ASC
          `)
          .run(newPassId, oldPass.id);

        this.db.prepare('UPDATE passes SET revoked_at_ms = ? WHERE id = ?').run(nowMs, oldPass.id);
        this.db.prepare('DELETE FROM pass_sessions WHERE pass_id = ?').run(oldPass.id);

        return {
          revokedPass: this.getPassById(oldPass.id)!,
          newPass: this.getPassById(newPassId)!,
          copiedOfferCount: copyRes.changes,
        };
      });
    } catch (err) {
      mapSqliteError(err, 'reissuePass');
    }
  }

  setPassOffers(passId: string, offerIds: readonly string[]): PassOfferRecord[] {
    if (!Array.isArray(offerIds)) {
      throw new ValidationError('offerIds must be an array');
    }
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const rawId of offerIds) {
      const id = assertSafeId(rawId, 'offerId');
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }

    return this.handle.transactionImmediate(() => {
      const pass = this.getPassById(passId);
      if (pass === null) {
        throw new NotFoundError('Pass not found', { code: 'PASS_NOT_FOUND' });
      }
      const existingClaim = this.getClaimByPassId(passId);
      if (existingClaim !== null && existingClaim.payoutStatus !== 'failed') {
        throw new ConflictError('Cannot modify offers for a pass with an active or succeeded claim', {
          code: 'PASS_ALREADY_CLAIMED',
        });
      }

      const checkOfferStmt = this.db.prepare('SELECT event_id FROM offers WHERE id = ?');
      for (const offerId of deduped) {
        const offerRow = checkOfferStmt.get(offerId) as { event_id: string } | undefined;
        if (offerRow === undefined || offerRow.event_id !== pass.eventId) {
          throw new NotFoundError(`Offer ${offerId} not found in event ${pass.eventId}`, {
            code: 'OFFER_NOT_FOUND',
          });
        }
      }

      this.db.prepare('DELETE FROM pass_offers WHERE pass_id = ?').run(passId);
      const insertStmt = this.db.prepare(
        'INSERT INTO pass_offers (pass_id, offer_id, display_order) VALUES (?, ?, ?)',
      );
      deduped.forEach((offerId, index) => {
        insertStmt.run(passId, offerId, index);
      });

      return this.getPassOffers(passId);
    });
  }

  getPassOffers(passId: string): PassOfferRecord[] {
    const rows = this.safeStmt(`
      SELECT o.*, po.display_order
      FROM pass_offers po
      INNER JOIN offers o ON o.id = po.offer_id
      WHERE po.pass_id = ?
      ORDER BY po.display_order ASC, o.created_at_ms ASC, o.id ASC
    `).all(passId) as RawRow[];
    return rows.map((row) => ({
      ...mapOffer(row),
      displayOrder: toSafeNumber(row['display_order'], 'pass_offers.display_order'),
    }));
  }

  isOfferAllowedForPass(passId: string, offerId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM pass_offers WHERE pass_id = ? AND offer_id = ? LIMIT 1')
      .get(passId, offerId);
    return row !== undefined;
  }

  // -------------------------------------------------------------------------
  // Pass & Admin Sessions
  // -------------------------------------------------------------------------

  createPassSession(input: CreatePassSessionParams): PassSessionRecord {
    const id = input.id !== undefined ? assertSafeId(input.id, 'session.id') : randomUUID();
    const passId = assertSafeId(input.passId, 'session.passId');
    const eventId = assertSafeId(input.eventId, 'session.eventId');
    const sessionHash = normalizeSha256Hex(input.sessionHash, 'session.sessionHash');
    const expiresAtMs = assertSafeNonNegInt(input.expiresAtMs, 'session.expiresAtMs');
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');

    try {
      const pass = this.getPassById(passId);
      if (pass === null || pass.eventId !== eventId) {
        throw new NotFoundError('Runner pass not found in event', { code: 'PASS_NOT_FOUND' });
      }
      this.db
        .prepare(`
          INSERT INTO pass_sessions (
            id, pass_id, event_id, session_hash,
            expires_at_ms, created_at_ms, last_seen_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(id, passId, eventId, sessionHash, expiresAtMs, nowMs, nowMs);
      return {
        id,
        passId,
        eventId,
        sessionHash,
        expiresAtMs,
        createdAtMs: nowMs,
        lastSeenAtMs: nowMs,
      };
    } catch (err) {
      mapSqliteError(err, 'createPassSession');
    }
  }

  getValidPassSessionByHash(
    sessionHash: string,
    nowMs: number = Date.now(),
    options?: SessionLookupOptions,
  ): PassSessionRecord | null {
    if (typeof sessionHash !== 'string' || !LOWER_SHA256_RE.test(sessionHash.toLowerCase())) {
      return null;
    }
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    const normalized = sessionHash.toLowerCase();
    const row = this.safeStmt(`
      SELECT ps.*
      FROM pass_sessions ps
      INNER JOIN passes p ON p.id = ps.pass_id
      WHERE ps.session_hash = ?
        AND ps.expires_at_ms > ?
        AND p.revoked_at_ms IS NULL
        AND p.expires_at_ms > ?
      LIMIT 1
    `).get(normalized, ts, ts) as RawRow | undefined;

    if (row === undefined) {
      return null;
    }
    const session = mapPassSession(row);
    if (!timingSafeHexEqual(normalized, session.sessionHash.toLowerCase())) {
      return null;
    }
    if (options?.touch !== false && ts - session.lastSeenAtMs >= SESSION_TOUCH_INTERVAL_MS) {
      this.db.prepare('UPDATE pass_sessions SET last_seen_at_ms = ? WHERE id = ?').run(ts, session.id);
      session.lastSeenAtMs = ts;
    }
    return session;
  }

  deletePassSessionByHash(sessionHash: string): boolean {
    if (typeof sessionHash !== 'string' || !LOWER_SHA256_RE.test(sessionHash.toLowerCase())) {
      return false;
    }
    const res = this.db
      .prepare('DELETE FROM pass_sessions WHERE session_hash = ?')
      .run(sessionHash.toLowerCase());
    return res.changes > 0;
  }

  createAdminSession(input: CreateAdminSessionParams): AdminSessionRecord {
    const id = input.id !== undefined ? assertSafeId(input.id, 'adminSession.id') : randomUUID();
    const sessionHash = normalizeSha256Hex(input.sessionHash, 'adminSession.sessionHash');
    const label = assertNonEmptyString(input.label ?? 'sponsor-admin', 'adminSession.label', 120);
    const expiresAtMs = assertSafeNonNegInt(input.expiresAtMs, 'adminSession.expiresAtMs');
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');

    try {
      this.db
        .prepare(`
          INSERT INTO admin_sessions (
            id, session_hash, label, expires_at_ms, created_at_ms, last_seen_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)
        `)
        .run(id, sessionHash, label, expiresAtMs, nowMs, nowMs);
      return {
        id,
        sessionHash,
        label,
        expiresAtMs,
        createdAtMs: nowMs,
        lastSeenAtMs: nowMs,
      };
    } catch (err) {
      mapSqliteError(err, 'createAdminSession');
    }
  }

  getValidAdminSessionByHash(
    sessionHash: string,
    nowMs: number = Date.now(),
    options?: SessionLookupOptions,
  ): AdminSessionRecord | null {
    if (typeof sessionHash !== 'string' || !LOWER_SHA256_RE.test(sessionHash.toLowerCase())) {
      return null;
    }
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    const normalized = sessionHash.toLowerCase();
    const row = this.safeStmt(`
      SELECT * FROM admin_sessions
      WHERE session_hash = ? AND expires_at_ms > ?
      LIMIT 1
    `).get(normalized, ts) as RawRow | undefined;

    if (row === undefined) {
      return null;
    }
    const session = mapAdminSession(row);
    if (!timingSafeHexEqual(normalized, session.sessionHash.toLowerCase())) {
      return null;
    }
    if (options?.touch !== false && ts - session.lastSeenAtMs >= SESSION_TOUCH_INTERVAL_MS) {
      this.db
        .prepare('UPDATE admin_sessions SET last_seen_at_ms = ? WHERE id = ?')
        .run(ts, session.id);
      session.lastSeenAtMs = ts;
    }
    return session;
  }

  deleteAdminSessionByHash(sessionHash: string): boolean {
    if (typeof sessionHash !== 'string' || !LOWER_SHA256_RE.test(sessionHash.toLowerCase())) {
      return false;
    }
    const res = this.db
      .prepare('DELETE FROM admin_sessions WHERE session_hash = ?')
      .run(sessionHash.toLowerCase());
    return res.changes > 0;
  }

  deleteExpiredSessions(nowMs: number = Date.now()): {
    passSessionsDeleted: number;
    adminSessionsDeleted: number;
  } {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const passRes = this.db.prepare('DELETE FROM pass_sessions WHERE expires_at_ms <= ?').run(ts);
      const adminRes = this.db
        .prepare('DELETE FROM admin_sessions WHERE expires_at_ms <= ?')
        .run(ts);
      return {
        passSessionsDeleted: passRes.changes,
        adminSessionsDeleted: adminRes.changes,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Offers
  // -------------------------------------------------------------------------

  stageOffer(input: StageOfferParams): StageOfferResult {
    const requestedId =
      input.offerId !== undefined ? assertSafeId(input.offerId, 'offer.offerId') : undefined;
    const eventId = assertSafeId(input.eventId, 'offer.eventId');
    const photographerId = assertSafeId(input.photographerId, 'offer.photographerId');
    const photoCode = assertNonEmptyString(input.photoCode, 'offer.photoCode', 128);
    const mimeType = assertNonEmptyString(input.mimeType, 'offer.mimeType', 64);
    const width = assertSafePosInt(input.width, 'offer.width');
    const height = assertSafePosInt(input.height, 'offer.height');
    const plaintextBytes = assertSafePosInt(input.plaintextBytes, 'offer.plaintextBytes');
    const ciphertextBytes = assertSafePosInt(input.ciphertextBytes, 'offer.ciphertextBytes');
    const ciphertextSha256 = normalizeSha256Hex(input.ciphertextSha256, 'offer.ciphertextSha256');
    const ivHex = normalizeFixedLowerHex(input.ivHex, LOWER_IV_RE, 'offer.ivHex');
    const authTagHex = normalizeFixedLowerHex(input.authTagHex, LOWER_TAG_RE, 'offer.authTagHex');
    const sealedDerivationSecret = assertNonEmptyString(
      input.sealedDerivationSecret,
      'offer.sealedDerivationSecret',
      2048,
    );
    const encryptedRelPath = assertNonEmptyString(
      input.encryptedRelPath,
      'offer.encryptedRelPath',
      512,
    );
    const previewRelPath = assertNonEmptyString(input.previewRelPath, 'offer.previewRelPath', 512);
    const previewMimeType = assertNonEmptyString(input.previewMimeType, 'offer.previewMimeType', 64);
    const priceShannons = assertSqlitePositive(input.priceShannons, 'offer.priceShannons');
    const paymentHash = normalizeHash256(input.paymentHash, 'offer.paymentHash');
    const invoiceRaw = assertNonEmptyString(input.invoiceRaw, 'offer.invoiceRaw', 32_768);
    const invoiceExpiresAtMs = assertSafeNonNegInt(
      input.invoiceExpiresAtMs,
      'offer.invoiceExpiresAtMs',
    );
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');
    const bibNumber =
      input.bibNumber !== undefined && input.bibNumber !== null && input.bibNumber.trim().length > 0
        ? input.bibNumber.trim()
        : null;

    try {
      return this.handle.transactionImmediate(() => {
        if (this.getEventById(eventId) === null) {
          throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
        }
        const photographer = this.getPhotographerById(photographerId);
        if (photographer === null || photographer.eventId !== eventId) {
          throw new NotFoundError('Photographer not found in event', {
            code: 'PHOTOGRAPHER_NOT_FOUND',
          });
        }
        if (photographer.status !== 'active') {
          throw new ConflictError('Photographer API access is revoked', {
            code: 'PHOTOGRAPHER_REVOKED',
          });
        }

        const byId = requestedId !== undefined ? this.getOfferById(requestedId) : null;
        const byCodeRow = this.safeStmt(
          'SELECT * FROM offers WHERE event_id = ? AND photo_code = ? LIMIT 1',
        ).get(eventId, photoCode) as RawRow | undefined;
        const byCode = byCodeRow !== undefined ? mapOffer(byCodeRow) : null;

        let existing: OfferRecord | null = null;
        if (byId !== null) {
          if (byId.eventId !== eventId || byId.photographerId !== photographerId) {
            throw new ConflictError('Offer belongs to a different event or photographer', {
              code: 'OFFER_OWNERSHIP_MISMATCH',
            });
          }
          if (byCode !== null && byCode.id !== byId.id) {
            throw new ConflictError('photoCode is already used by another offer in this event', {
              code: 'PHOTO_CODE_CONFLICT',
              details: { existingOfferId: byCode.id },
            });
          }
          existing = byId;
        } else if (byCode !== null) {
          if (byCode.photographerId !== photographerId) {
            throw new ConflictError('photoCode belongs to a different photographer', {
              code: 'OFFER_OWNERSHIP_MISMATCH',
            });
          }
          if (requestedId !== undefined && requestedId !== byCode.id) {
            throw new ConflictError(
              'photoCode already exists with a different offerId (reuse existing offerId when re-staging so AAD stays consistent)',
              {
                code: 'PHOTO_CODE_CONFLICT',
                details: { existingOfferId: byCode.id },
              },
            );
          }
          existing = byCode;
        }

        const byPaymentHashRow = this.db
          .prepare('SELECT id FROM offers WHERE payment_hash = ? LIMIT 1')
          .get(paymentHash) as { id: string } | undefined;
        if (byPaymentHashRow !== undefined && byPaymentHashRow.id !== existing?.id) {
          throw new ConflictError('paymentHash is already associated with a different offer', {
            code: 'PAYMENT_HASH_CONFLICT',
          });
        }

        const activeHashClaim = this.db
          .prepare("SELECT id FROM claims WHERE payment_hash = ? AND payout_status <> 'failed' LIMIT 1")
          .get(paymentHash) as { id: string } | undefined;
        if (activeHashClaim !== undefined) {
          throw new ConflictError('paymentHash already has an active or succeeded claim', {
            code: 'PAYMENT_HASH_CLAIMED',
          });
        }

        const replacedPaths: string[] = [];
        let offerId: string;
        let created: boolean;

        if (existing !== null) {
          if (existing.status !== 'staged' && existing.status !== 'expired') {
            throw new ConflictError(`Cannot replace offer in status "${existing.status}"`, {
              code: 'OFFER_NOT_REPLACEABLE',
            });
          }
          const activeOfferClaim = this.db
            .prepare("SELECT id FROM claims WHERE offer_id = ? AND payout_status <> 'failed' LIMIT 1")
            .get(existing.id) as { id: string } | undefined;
          if (activeOfferClaim !== undefined) {
            throw new ConflictError('Cannot replace offer with an active or succeeded claim', {
              code: 'OFFER_HAS_ACTIVE_CLAIM',
            });
          }

          if (existing.encryptedRelPath !== encryptedRelPath) {
            replacedPaths.push(existing.encryptedRelPath);
          }
          if (existing.previewRelPath !== previewRelPath) {
            replacedPaths.push(existing.previewRelPath);
          }

          offerId = existing.id;
          created = false;

          this.db
            .prepare(`
              UPDATE offers
              SET photo_code = ?, title = ?, mime_type = ?, width = ?, height = ?,
                  plaintext_bytes = ?, ciphertext_bytes = ?, ciphertext_sha256 = ?,
                  iv_hex = ?, auth_tag_hex = ?, sealed_derivation_secret = ?,
                  encrypted_rel_path = ?, preview_rel_path = ?, preview_mime_type = ?,
                  price_shannons = ?, payment_hash = ?, invoice_raw = ?,
                  invoice_expires_at_ms = ?, status = 'staged', updated_at_ms = ?
              WHERE id = ?
            `)
            .run(
              photoCode,
              input.title ?? null,
              mimeType,
              width,
              height,
              plaintextBytes,
              ciphertextBytes,
              ciphertextSha256,
              ivHex,
              authTagHex,
              sealedDerivationSecret,
              encryptedRelPath,
              previewRelPath,
              previewMimeType,
              priceShannons,
              paymentHash,
              invoiceRaw,
              invoiceExpiresAtMs,
              nowMs,
              offerId,
            );
        } else {
          offerId = requestedId ?? randomUUID();
          created = true;

          this.db
            .prepare(`
              INSERT INTO offers (
                id, event_id, photographer_id, photo_code, title, mime_type,
                width, height, plaintext_bytes, ciphertext_bytes, ciphertext_sha256,
                iv_hex, auth_tag_hex, sealed_derivation_secret,
                encrypted_rel_path, preview_rel_path, preview_mime_type,
                price_shannons, payment_hash, invoice_raw, invoice_expires_at_ms,
                status, created_at_ms, updated_at_ms
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', ?, ?)
            `)
            .run(
              offerId,
              eventId,
              photographerId,
              photoCode,
              input.title ?? null,
              mimeType,
              width,
              height,
              plaintextBytes,
              ciphertextBytes,
              ciphertextSha256,
              ivHex,
              authTagHex,
              sealedDerivationSecret,
              encryptedRelPath,
              previewRelPath,
              previewMimeType,
              priceShannons,
              paymentHash,
              invoiceRaw,
              invoiceExpiresAtMs,
              nowMs,
              nowMs,
            );
        }

        let autoLinkedPassCount = 0;
        if (bibNumber !== null) {
          const matchingPasses = this.db
            .prepare(`
              SELECT p.id
              FROM passes p
              WHERE p.event_id = ?
                AND p.bib_number = ? COLLATE NOCASE
                AND p.revoked_at_ms IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM claims c
                  WHERE c.pass_id = p.id AND c.payout_status <> 'failed'
                )
            `)
            .all(eventId, bibNumber) as Array<{ id: string }>;

          const linkStmt = this.db.prepare(`
            INSERT OR IGNORE INTO pass_offers (pass_id, offer_id, display_order)
            VALUES (
              ?, ?,
              COALESCE((SELECT MAX(display_order) + 1 FROM pass_offers WHERE pass_id = ?), 0)
            )
          `);
          for (const match of matchingPasses) {
            autoLinkedPassCount += linkStmt.run(match.id, offerId, match.id).changes;
          }
        }

        return {
          offer: this.getOfferById(offerId)!,
          created,
          replacedPaths,
          autoLinkedPassCount,
        };
      });
    } catch (err) {
      mapSqliteError(err, 'stageOffer');
    }
  }

  getOfferById(id: string): OfferRecord | null {
    const row = this.safeStmt('SELECT * FROM offers WHERE id = ?').get(id) as RawRow | undefined;
    return row !== undefined ? mapOffer(row) : null;
  }

  getOfferByPaymentHash(paymentHash: string): OfferRecord | null {
    const normalized = normalizeHash256(paymentHash, 'paymentHash');
    const row = this.safeStmt('SELECT * FROM offers WHERE payment_hash = ?').get(normalized) as
      | RawRow
      | undefined;
    return row !== undefined ? mapOffer(row) : null;
  }

  listOffers(eventId: string, query?: ListOffersQuery): PageResult<OfferRecord> {
    const { page, limit, offset } = normalizePagination(query?.page, query?.limit, 50);
    const conditions: string[] = ['event_id = ?'];
    const params: unknown[] = [eventId];

    if (query?.status !== undefined) {
      conditions.push('status = ?');
      params.push(query.status);
    }
    if (query?.photographerId !== undefined) {
      conditions.push('photographer_id = ?');
      params.push(query.photographerId);
    }
    if (query?.search !== undefined && query.search.trim().length > 0) {
      const pattern = `%${escapeLike(query.search.trim())}%`;
      conditions.push(
        "(photo_code LIKE ? ESCAPE '\\' OR COALESCE(title, '') LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\' OR payment_hash LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = conditions.join(' AND ');
    const countRow = this.safeStmt(`SELECT COUNT(*) AS cnt FROM offers WHERE ${whereSql}`).get(
      ...params,
    ) as RawRow;
    const total = toSafeNumber(countRow['cnt'], 'count');

    const rows = this.safeStmt(`
      SELECT * FROM offers
      WHERE ${whereSql}
      ORDER BY created_at_ms DESC, id ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as RawRow[];

    return {
      items: rows.map(mapOffer),
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  applyOfferRepair(offerId: string, params: ApplyOfferRepairParams): ApplyOfferRepairResult {
    assertSafeId(offerId, 'offerId');
    const paymentHash = normalizeHash256(params.paymentHash, 'repair.paymentHash');
    const mimeType = assertNonEmptyString(params.mimeType, 'repair.mimeType', 64);
    const width = assertSafePosInt(params.width, 'repair.width');
    const height = assertSafePosInt(params.height, 'repair.height');
    const plaintextBytes = assertSafePosInt(params.plaintextBytes, 'repair.plaintextBytes');
    const ciphertextBytes = assertSafePosInt(params.ciphertextBytes, 'repair.ciphertextBytes');
    const ciphertextSha256 = normalizeSha256Hex(params.ciphertextSha256, 'repair.ciphertextSha256');
    const ivHex = normalizeFixedLowerHex(params.ivHex, LOWER_IV_RE, 'repair.ivHex');
    const authTagHex = normalizeFixedLowerHex(params.authTagHex, LOWER_TAG_RE, 'repair.authTagHex');
    const sealedDerivationSecret = assertNonEmptyString(
      params.sealedDerivationSecret,
      'repair.sealedDerivationSecret',
      2048,
    );
    const encryptedRelPath = assertNonEmptyString(
      params.encryptedRelPath,
      'repair.encryptedRelPath',
      512,
    );
    const previewRelPath = assertNonEmptyString(params.previewRelPath, 'repair.previewRelPath', 512);
    const previewMimeType = assertNonEmptyString(
      params.previewMimeType,
      'repair.previewMimeType',
      64,
    );
    const nowMs = assertSafeNonNegInt(params.nowMs ?? Date.now(), 'nowMs');

    return this.handle.transactionImmediate(() => {
      const offer = this.getOfferById(offerId);
      if (offer === null) {
        throw new NotFoundError('Offer not found', { code: 'OFFER_NOT_FOUND' });
      }
      if (params.photographerId !== undefined && offer.photographerId !== params.photographerId) {
        throw new ConflictError('Offer belongs to a different photographer', {
          code: 'OFFER_OWNERSHIP_MISMATCH',
        });
      }
      if (offer.paymentHash !== paymentHash) {
        throw new ConflictError('Repair paymentHash does not match original offer paymentHash', {
          code: 'REPAIR_PAYMENT_HASH_MISMATCH',
        });
      }

      const claimRow = this.safeStmt(`
        SELECT * FROM claims
        WHERE offer_id = ?
          AND payment_hash = ?
          AND payout_status = 'succeeded'
          AND delivery_status = 'needs_repair'
        LIMIT 1
      `).get(offerId, paymentHash) as RawRow | undefined;

      if (claimRow === undefined) {
        throw new ConflictError('Offer does not have a succeeded claim awaiting repair', {
          code: 'OFFER_NOT_NEEDS_REPAIR',
        });
      }
      const claim = mapClaim(claimRow);

      const replacedPaths: string[] = [];
      if (offer.encryptedRelPath !== encryptedRelPath) {
        replacedPaths.push(offer.encryptedRelPath);
      }
      if (offer.previewRelPath !== previewRelPath) {
        replacedPaths.push(offer.previewRelPath);
      }

      this.db
        .prepare(`
          UPDATE offers
          SET mime_type = ?, width = ?, height = ?,
              plaintext_bytes = ?, ciphertext_bytes = ?, ciphertext_sha256 = ?,
              iv_hex = ?, auth_tag_hex = ?, sealed_derivation_secret = ?,
              encrypted_rel_path = ?, preview_rel_path = ?, preview_mime_type = ?,
              status = 'claimed', updated_at_ms = ?
          WHERE id = ?
        `)
        .run(
          mimeType,
          width,
          height,
          plaintextBytes,
          ciphertextBytes,
          ciphertextSha256,
          ivHex,
          authTagHex,
          sealedDerivationSecret,
          encryptedRelPath,
          previewRelPath,
          previewMimeType,
          nowMs,
          offerId,
        );

      this.db
        .prepare(`
          UPDATE claims
          SET delivery_status = 'unlocked', repair_reason = NULL, updated_at_ms = ?
          WHERE id = ?
        `)
        .run(nowMs, claim.id);

      this.writeLedger({
        eventId: claim.eventId,
        claimId: claim.id,
        entryType: 'repair_resolved',
        paymentHash: claim.paymentHash,
        note: params.note ?? 'Offer ciphertext repaired using original payment preimage',
        createdAtMs: nowMs,
      });

      return {
        offer: this.getOfferById(offerId)!,
        claim: this.getClaimById(claim.id)!,
        replacedPaths,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Claims (atomic one-payment-per-pass enforcement)
  // -------------------------------------------------------------------------

  reserveClaim(input: ReserveClaimParams): ReserveClaimResult {
    const eventId = assertSafeId(input.eventId, 'reserveClaim.eventId');
    const passId = assertSafeId(input.passId, 'reserveClaim.passId');
    const offerId = assertSafeId(input.offerId, 'reserveClaim.offerId');
    const nowMs = assertSafeNonNegInt(input.nowMs ?? Date.now(), 'nowMs');
    const minRemainingSec = assertSafeNonNegInt(
      input.minInvoiceRemainingSeconds,
      'minInvoiceRemainingSeconds',
    );
    const requestedClaimId =
      input.claimId !== undefined ? assertSafeId(input.claimId, 'reserveClaim.claimId') : undefined;

    try {
      return this.handle.transactionImmediate(() => {
        const event = this.getEventById(eventId);
        if (event === null) {
          throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
        }
        if (event.status !== 'active') {
          throw new ConflictError(`Event is ${event.status} and not accepting claims`, {
            code: 'EVENT_NOT_ACTIVE',
          });
        }

        const pass = this.getPassById(passId);
        if (pass === null || pass.eventId !== eventId) {
          throw new NotFoundError('Runner pass not found', { code: 'PASS_NOT_FOUND' });
        }
        if (pass.revokedAtMs !== null) {
          throw new ConflictError('Runner pass has been revoked', { code: 'PASS_REVOKED' });
        }
        if (pass.expiresAtMs <= nowMs) {
          throw new ExpiredError('Runner pass has expired', { code: 'PASS_EXPIRED' });
        }

        const offer = this.getOfferById(offerId);
        if (offer === null || offer.eventId !== eventId) {
          throw new NotFoundError('Offer not found', { code: 'OFFER_NOT_FOUND' });
        }
        if (!this.isOfferAllowedForPass(passId, offerId)) {
          throw new AppError('Offer is not assigned to this runner pass', 'OFFER_NOT_ASSIGNED', 403);
        }

        const photographer = this.getPhotographerById(offer.photographerId);
        if (photographer === null || photographer.status !== 'active') {
          throw new ConflictError('Photographer is not active', { code: 'PHOTOGRAPHER_REVOKED' });
        }

        const existingRow = this.safeStmt(
          'SELECT * FROM claims WHERE event_id = ? AND pass_hash = ? LIMIT 1',
        ).get(eventId, pass.passHash) as RawRow | undefined;
        const existing = existingRow !== undefined ? mapClaim(existingRow) : null;

        if (existing !== null && existing.payoutStatus !== 'failed') {
          if (existing.offerId === offerId) {
            return { kind: 'existing', claim: existing };
          }
          throw new ConflictError('This pass has already claimed a different offer', {
            code: 'PASS_ALREADY_CLAIMED_OTHER',
            details: { claimId: existing.id, existingOfferId: existing.offerId },
          });
        }

        if (existing !== null) {
          if (existing.reservedActiveShannons !== 0n || !existing.feeReconciled) {
            throw new ConflictError('Previous failed claim has not finished fee reconciliation', {
              code: 'PREVIOUS_CLAIM_UNRECONCILED',
            });
          }
        }

        if (offer.status !== 'staged' && offer.status !== 'expired') {
          throw new ConflictError(`Offer is unavailable (status: ${offer.status})`, {
            code: 'OFFER_UNAVAILABLE',
          });
        }

        if (offer.invoiceExpiresAtMs <= nowMs + minRemainingSec * 1000) {
          throw new ExpiredError('Offer invoice is expired or too close to expiry', {
            code: 'INVOICE_EXPIRED',
          });
        }

        const otherHashClaim = this.db
          .prepare("SELECT id FROM claims WHERE payment_hash = ? AND payout_status <> 'failed' LIMIT 1")
          .get(offer.paymentHash) as { id: string } | undefined;
        if (otherHashClaim !== undefined) {
          throw new ConflictError('Offer invoice has already been claimed by another pass', {
            code: 'OFFER_ALREADY_CLAIMED',
          });
        }

        const reserveAmount = offer.priceShannons + event.maxFeeShannons;
        if (reserveAmount > MAX_SQLITE_INT64) {
          throw new ValidationError('Claim reserve amount exceeds SQLite 64-bit integer limit');
        }
        const nextReserved = event.reservedShannons + reserveAmount;
        if (nextReserved > MAX_SQLITE_INT64 || nextReserved + event.spentShannons > MAX_SQLITE_INT64) {
          throw new InsufficientCapError('Sponsor event budget cap reached', { code: 'CAP_REACHED' });
        }
        if (nextReserved + event.spentShannons > event.capShannons) {
          throw new InsufficientCapError('Sponsor event budget cap reached', {
            code: 'CAP_REACHED',
            details: {
              requiredShannons: reserveAmount.toString(10),
              remainingShannons: (
                event.capShannons -
                event.reservedShannons -
                event.spentShannons
              ).toString(10),
            },
          });
        }

        this.db
          .prepare('UPDATE events SET reserved_shannons = ?, updated_at_ms = ? WHERE id = ?')
          .run(nextReserved, nowMs, eventId);

        const paymentHashMasked = maskHex(offer.paymentHash);
        let claimId: string;

        if (existing !== null) {
          claimId = existing.id;
          this.db
            .prepare(`
              UPDATE claims
              SET pass_id = ?, offer_id = ?, photographer_id = ?, payment_hash = ?,
                  price_shannons = ?, reserved_fee_shannons = ?, reserved_active_shannons = ?,
                  actual_fee_shannons = NULL, fee_reconciled = 0,
                  payout_status = 'pending', delivery_status = 'locked',
                  sealed_preimage = NULL, preimage_masked = NULL, payment_hash_masked = ?,
                  fiber_failed_error = NULL, repair_reason = NULL,
                  dispatch_attempts = 0, dispatch_lease_owner = NULL, dispatch_lease_expires_at_ms = NULL,
                  download_count = 0, updated_at_ms = ?, settled_at_ms = NULL, first_delivered_at_ms = NULL
              WHERE id = ?
            `)
            .run(
              passId,
              offerId,
              offer.photographerId,
              offer.paymentHash,
              offer.priceShannons,
              event.maxFeeShannons,
              reserveAmount,
              paymentHashMasked,
              nowMs,
              claimId,
            );
        } else {
          claimId = requestedClaimId ?? randomUUID();
          this.db
            .prepare(`
              INSERT INTO claims (
                id, event_id, pass_id, pass_hash, offer_id, photographer_id, payment_hash,
                price_shannons, reserved_fee_shannons, reserved_active_shannons,
                actual_fee_shannons, fee_reconciled, payout_status, delivery_status,
                sealed_preimage, preimage_masked, payment_hash_masked,
                fiber_failed_error, repair_reason,
                dispatch_attempts, dispatch_lease_owner, dispatch_lease_expires_at_ms,
                download_count, created_at_ms, updated_at_ms, settled_at_ms, first_delivered_at_ms
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'pending', 'locked', NULL, NULL, ?, NULL, NULL, 0, NULL, NULL, 0, ?, ?, NULL, NULL)
            `)
            .run(
              claimId,
              eventId,
              passId,
              pass.passHash,
              offerId,
              offer.photographerId,
              offer.paymentHash,
              offer.priceShannons,
              event.maxFeeShannons,
              reserveAmount,
              paymentHashMasked,
              nowMs,
              nowMs,
            );
        }

        this.writeLedger({
          eventId,
          claimId,
          entryType: 'reserve',
          deltaReservedShannons: reserveAmount,
          paymentHash: offer.paymentHash,
          note: existing !== null ? 'Re-reserved after prior failed attempt' : 'Reserved for claim',
          createdAtMs: nowMs,
        });

        return { kind: 'reserved', claim: this.getClaimById(claimId)! };
      });
    } catch (err) {
      mapSqliteError(err, 'reserveClaim');
    }
  }

  claimNextForDispatch(params: ClaimNextForDispatchParams): ClaimRecord[] {
    const workerId = assertNonEmptyString(params.workerId, 'workerId', 128);
    const limit = assertSafePosInt(params.limit, 'limit');
    if (limit > MAX_PAGE_LIMIT) {
      throw new ValidationError(`limit must not exceed ${MAX_PAGE_LIMIT}`);
    }
    const leaseMs = assertSafePosInt(params.leaseMs, 'leaseMs');
    const nowMs = assertSafeNonNegInt(params.nowMs ?? Date.now(), 'nowMs');
    const leaseExpiresAtMs = nowMs + leaseMs;

    return this.handle.transactionImmediate(() => {
      const candidates = this.db
        .prepare(`
          SELECT id FROM claims
          WHERE payout_status = 'pending'
          ORDER BY created_at_ms ASC, id ASC
          LIMIT ?
        `)
        .all(limit) as Array<{ id: string }>;

      if (candidates.length === 0) {
        return [];
      }

      const updateStmt = this.db.prepare(`
        UPDATE claims
        SET payout_status = 'dispatching',
            dispatch_lease_owner = ?,
            dispatch_lease_expires_at_ms = ?,
            dispatch_attempts = dispatch_attempts + 1,
            updated_at_ms = ?
        WHERE id = ? AND payout_status = 'pending'
      `);
      const selectStmt = this.safeStmt('SELECT * FROM claims WHERE id = ?');

      const leased: ClaimRecord[] = [];
      for (const candidate of candidates) {
        const res = updateStmt.run(workerId, leaseExpiresAtMs, nowMs, candidate.id);
        if (res.changes === 1) {
          leased.push(mapClaim(selectStmt.get(candidate.id) as RawRow));
        }
      }
      return leased;
    });
  }

  markClaimInflight(claimId: string, nowMs: number = Date.now()): ClaimRecord {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const existing = this.getClaimById(claimId);
      if (existing === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (
        existing.payoutStatus !== 'dispatching' &&
        existing.payoutStatus !== 'inflight' &&
        existing.payoutStatus !== 'unknown_outcome'
      ) {
        throw new ConflictError(
          `Cannot mark claim inflight from payout_status "${existing.payoutStatus}"`,
          { code: 'INVALID_CLAIM_TRANSITION' },
        );
      }
      this.db
        .prepare(`
          UPDATE claims
          SET payout_status = 'inflight',
              fiber_failed_error = NULL,
              dispatch_lease_owner = NULL,
              dispatch_lease_expires_at_ms = NULL,
              updated_at_ms = ?
          WHERE id = ? AND payout_status IN ('dispatching', 'inflight', 'unknown_outcome')
        `)
        .run(ts, claimId);
      return this.getClaimById(claimId)!;
    });
  }

  markClaimUnknownOutcome(
    claimId: string,
    reason: string,
    nowMs: number = Date.now(),
  ): ClaimRecord {
    const cleanReason = assertNonEmptyString(reason, 'reason', 2000);
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const existing = this.getClaimById(claimId);
      if (existing === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (
        existing.payoutStatus !== 'dispatching' &&
        existing.payoutStatus !== 'inflight' &&
        existing.payoutStatus !== 'unknown_outcome'
      ) {
        throw new ConflictError(
          `Cannot mark claim unknown_outcome from payout_status "${existing.payoutStatus}"`,
          { code: 'INVALID_CLAIM_TRANSITION' },
        );
      }
      this.db
        .prepare(`
          UPDATE claims
          SET payout_status = 'unknown_outcome',
              fiber_failed_error = ?,
              dispatch_lease_owner = NULL,
              dispatch_lease_expires_at_ms = NULL,
              updated_at_ms = ?
          WHERE id = ? AND payout_status IN ('dispatching', 'inflight', 'unknown_outcome')
        `)
        .run(cleanReason, ts, claimId);
      return this.getClaimById(claimId)!;
    });
  }

  settleClaimSuccess(params: SettleClaimSuccessParams): SettleClaimSuccessResult {
    const actualFee = assertSqliteNonNegative(params.actualFeeShannons, 'actualFeeShannons');
    const sealedPreimage = assertNonEmptyString(params.sealedPreimage, 'sealedPreimage', 2048);
    const preimageMasked = assertNonEmptyString(params.preimageMasked, 'preimageMasked', 128);
    const nowMs = assertSafeNonNegInt(params.nowMs ?? Date.now(), 'nowMs');

    return this.handle.transactionImmediate(() => {
      const claim = this.getClaimById(params.claimId);
      if (claim === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (claim.feeReconciled && claim.payoutStatus === 'succeeded') {
        return { claim, alreadySettled: true, refundedFeeShannons: 0n };
      }
      if (
        claim.payoutStatus !== 'dispatching' &&
        claim.payoutStatus !== 'inflight' &&
        claim.payoutStatus !== 'unknown_outcome'
      ) {
        throw new ConflictError(
          `Cannot settle claim from payout_status "${claim.payoutStatus}"`,
          { code: 'INVALID_CLAIM_TRANSITION' },
        );
      }
      if (claim.feeReconciled) {
        throw new ConflictError('Claim fee is already reconciled', {
          code: 'CLAIM_ALREADY_RECONCILED',
        });
      }

      const event = this.getEventById(claim.eventId);
      if (event === null) {
        throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
      }

      const totalSpentDelta = claim.priceShannons + actualFee;
      if (totalSpentDelta > MAX_SQLITE_INT64) {
        throw new ValidationError('Settled amount exceeds SQLite 64-bit integer limit');
      }
      const nextReserved = event.reservedShannons - claim.reservedActiveShannons;
      if (nextReserved < 0n) {
        throw new AppError('Event reserved_shannons underflow during settlement', 'LEDGER_INVARIANT_ERROR', 500);
      }
      const nextSpent = event.spentShannons + totalSpentDelta;
      if (nextSpent > MAX_SQLITE_INT64 || nextReserved + nextSpent > event.capShannons) {
        const shortfall = nextReserved + nextSpent - event.capShannons;
        throw new ConflictError(
          'Actual Fiber fee exceeds reserved fee and remaining event cap; raise cap before retrying settlement',
          {
            code: 'ACTUAL_FEE_EXCEEDS_CAP',
            details: {
              claimId: claim.id,
              actualFeeShannons: actualFee.toString(10),
              reservedFeeShannons: claim.reservedFeeShannons.toString(10),
              shortfallShannons: shortfall.toString(10),
            },
          },
        );
      }

      this.db
        .prepare(
          'UPDATE events SET reserved_shannons = ?, spent_shannons = ?, updated_at_ms = ? WHERE id = ?',
        )
        .run(nextReserved, nextSpent, nowMs, event.id);

      this.db
        .prepare(`
          UPDATE claims
          SET payout_status = 'succeeded',
              delivery_status = 'unlocked',
              actual_fee_shannons = ?,
              reserved_active_shannons = 0,
              fee_reconciled = 1,
              sealed_preimage = ?,
              preimage_masked = ?,
              fiber_failed_error = NULL,
              dispatch_lease_owner = NULL,
              dispatch_lease_expires_at_ms = NULL,
              settled_at_ms = ?,
              updated_at_ms = ?
          WHERE id = ?
        `)
        .run(actualFee, sealedPreimage, preimageMasked, nowMs, nowMs, claim.id);

      this.db
        .prepare("UPDATE offers SET status = 'claimed', updated_at_ms = ? WHERE id = ?")
        .run(nowMs, claim.offerId);

      let refund = 0n;
      if (actualFee <= claim.reservedFeeShannons) {
        refund = claim.reservedFeeShannons - actualFee;
        this.writeLedger({
          eventId: event.id,
          claimId: claim.id,
          entryType: 'settle',
          deltaReservedShannons: -totalSpentDelta,
          deltaSpentShannons: totalSpentDelta,
          paymentHash: claim.paymentHash,
          note: 'Fiber payment settled',
          createdAtMs: nowMs,
        });
        if (refund > 0n) {
          this.writeLedger({
            eventId: event.id,
            claimId: claim.id,
            entryType: 'fee_refund',
            deltaReservedShannons: -refund,
            deltaSpentShannons: 0n,
            paymentHash: claim.paymentHash,
            note: 'Unused routing fee reserve refunded to event cap',
            createdAtMs: nowMs,
          });
        }
      } else {
        const overage = actualFee - claim.reservedFeeShannons;
        this.writeLedger({
          eventId: event.id,
          claimId: claim.id,
          entryType: 'settle',
          deltaReservedShannons: -claim.reservedActiveShannons,
          deltaSpentShannons: totalSpentDelta,
          paymentHash: claim.paymentHash,
          note: `Fiber payment settled (fee_exceeded_reserve_by_shannons=${overage.toString(10)})`,
          createdAtMs: nowMs,
        });
      }

      return {
        claim: this.getClaimById(claim.id)!,
        alreadySettled: false,
        refundedFeeShannons: refund,
      };
    });
  }

  failClaimAndRelease(params: FailClaimAndReleaseParams): FailClaimAndReleaseResult {
    const failedError = assertNonEmptyString(params.failedError, 'failedError', 4000);
    const nowMs = assertSafeNonNegInt(params.nowMs ?? Date.now(), 'nowMs');

    return this.handle.transactionImmediate(() => {
      const claim = this.getClaimById(params.claimId);
      if (claim === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (claim.feeReconciled && claim.payoutStatus === 'failed') {
        return { claim, alreadyFailed: true, releasedShannons: 0n };
      }
      if (claim.payoutStatus === 'succeeded') {
        throw new ConflictError('Cannot fail and release an already-succeeded claim', {
          code: 'CLAIM_ALREADY_SUCCEEDED',
        });
      }
      if (claim.feeReconciled) {
        throw new ConflictError('Claim fee is already reconciled', {
          code: 'CLAIM_ALREADY_RECONCILED',
        });
      }

      const event = this.getEventById(claim.eventId);
      if (event === null) {
        throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
      }

      const released = claim.reservedActiveShannons;
      const nextReserved = event.reservedShannons - released;
      if (nextReserved < 0n) {
        throw new AppError('Event reserved_shannons underflow during release', 'LEDGER_INVARIANT_ERROR', 500);
      }

      this.db
        .prepare('UPDATE events SET reserved_shannons = ?, updated_at_ms = ? WHERE id = ?')
        .run(nextReserved, nowMs, event.id);

      this.db
        .prepare(`
          UPDATE claims
          SET payout_status = 'failed',
              reserved_active_shannons = 0,
              actual_fee_shannons = 0,
              fee_reconciled = 1,
              fiber_failed_error = ?,
              dispatch_lease_owner = NULL,
              dispatch_lease_expires_at_ms = NULL,
              updated_at_ms = ?
          WHERE id = ?
        `)
        .run(failedError, nowMs, claim.id);

      this.writeLedger({
        eventId: event.id,
        claimId: claim.id,
        entryType: 'release',
        deltaReservedShannons: -released,
        deltaSpentShannons: 0n,
        paymentHash: claim.paymentHash,
        note: failedError,
        createdAtMs: nowMs,
      });

      return {
        claim: this.getClaimById(claim.id)!,
        alreadyFailed: false,
        releasedShannons: released,
      };
    });
  }

  markClaimNeedsRepair(params: MarkClaimNeedsRepairParams): MarkClaimNeedsRepairResult {
    const reason = assertNonEmptyString(params.reason, 'reason', 2000);
    const nowMs = assertSafeNonNegInt(params.nowMs ?? Date.now(), 'nowMs');

    return this.handle.transactionImmediate(() => {
      const claim = this.getClaimById(params.claimId);
      if (claim === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (claim.payoutStatus !== 'succeeded') {
        throw new ConflictError('Only succeeded claims can be marked needs_repair', {
          code: 'INVALID_CLAIM_TRANSITION',
        });
      }
      if (claim.deliveryStatus === 'needs_repair') {
        return { claim, alreadyNeedsRepair: true };
      }

      this.db
        .prepare(`
          UPDATE claims
          SET delivery_status = 'needs_repair', repair_reason = ?, updated_at_ms = ?
          WHERE id = ?
        `)
        .run(reason, nowMs, claim.id);

      this.db
        .prepare("UPDATE offers SET status = 'repair_pending', updated_at_ms = ? WHERE id = ?")
        .run(nowMs, claim.offerId);

      this.writeLedger({
        eventId: claim.eventId,
        claimId: claim.id,
        entryType: 'repair_flagged',
        paymentHash: claim.paymentHash,
        note: reason,
        createdAtMs: nowMs,
      });

      return { claim: this.getClaimById(claim.id)!, alreadyNeedsRepair: false };
    });
  }

  recordClaimDownload(claimId: string, nowMs: number = Date.now()): ClaimRecord {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    return this.handle.transactionImmediate(() => {
      const claim = this.getClaimById(claimId);
      if (claim === null) {
        throw new NotFoundError('Claim not found', { code: 'CLAIM_NOT_FOUND' });
      }
      if (
        claim.payoutStatus !== 'succeeded' ||
        (claim.deliveryStatus !== 'unlocked' && claim.deliveryStatus !== 'delivered')
      ) {
        throw new ConflictError('Claim asset is not unlocked for download', {
          code: 'CLAIM_NOT_DOWNLOADABLE',
        });
      }

      this.db
        .prepare(`
          UPDATE claims
          SET delivery_status = 'delivered',
              download_count = download_count + 1,
              first_delivered_at_ms = COALESCE(first_delivered_at_ms, ?),
              updated_at_ms = ?
          WHERE id = ?
        `)
        .run(ts, ts, claimId);

      return this.getClaimById(claimId)!;
    });
  }

  listClaimsNeedingReconcile(
    nowMs: number = Date.now(),
    limit = 50,
    cursor?: { afterUpdatedAtMs: number; afterId: string },
  ): ClaimRecord[] {
    const ts = assertSafeNonNegInt(nowMs, 'nowMs');
    const safeLimit = Math.max(1, Math.min(MAX_PAGE_LIMIT, assertSafePosInt(limit, 'limit')));
    if (cursor !== undefined) {
      const afterTs = assertSafeNonNegInt(cursor.afterUpdatedAtMs, 'cursor.afterUpdatedAtMs');
      const afterId = assertSafeId(cursor.afterId, 'cursor.afterId');
      const rows = this.safeStmt(`
        SELECT * FROM claims
        WHERE (
            payout_status IN ('inflight', 'unknown_outcome')
            OR (payout_status = 'dispatching'
                AND dispatch_lease_expires_at_ms IS NOT NULL
                AND dispatch_lease_expires_at_ms <= ?)
          )
          AND (updated_at_ms > ? OR (updated_at_ms = ? AND id > ?))
        ORDER BY updated_at_ms ASC, id ASC
        LIMIT ?
      `).all(ts, afterTs, afterTs, afterId, safeLimit) as RawRow[];
      return rows.map(mapClaim);
    }
    const rows = this.safeStmt(`
      SELECT * FROM claims
      WHERE payout_status IN ('inflight', 'unknown_outcome')
         OR (payout_status = 'dispatching'
             AND dispatch_lease_expires_at_ms IS NOT NULL
             AND dispatch_lease_expires_at_ms <= ?)
      ORDER BY updated_at_ms ASC, id ASC
      LIMIT ?
    `).all(ts, safeLimit) as RawRow[];
    return rows.map(mapClaim);
  }

  getClaimById(id: string): ClaimRecord | null {
    const row = this.safeStmt('SELECT * FROM claims WHERE id = ?').get(id) as RawRow | undefined;
    return row !== undefined ? mapClaim(row) : null;
  }

  getClaimByPassId(passId: string): ClaimRecord | null {
    const row = this.safeStmt('SELECT * FROM claims WHERE pass_id = ? LIMIT 1').get(passId) as
      | RawRow
      | undefined;
    return row !== undefined ? mapClaim(row) : null;
  }

  getClaimByPaymentHash(paymentHash: string): ClaimRecord | null {
    const normalized = normalizeHash256(paymentHash, 'paymentHash');
    const row = this.safeStmt(`
      SELECT * FROM claims
      WHERE payment_hash = ?
      ORDER BY CASE WHEN payout_status <> 'failed' THEN 0 ELSE 1 END ASC, updated_at_ms DESC
      LIMIT 1
    `).get(normalized) as RawRow | undefined;
    return row !== undefined ? mapClaim(row) : null;
  }

  listClaims(eventId: string, query?: ListClaimsQuery): PageResult<ClaimRecord> {
    const { page, limit, offset } = normalizePagination(query?.page, query?.limit, 50);
    const conditions: string[] = ['c.event_id = ?'];
    const params: unknown[] = [eventId];

    if (query?.payoutStatus !== undefined) {
      conditions.push('c.payout_status = ?');
      params.push(query.payoutStatus);
    }
    if (query?.deliveryStatus !== undefined) {
      conditions.push('c.delivery_status = ?');
      params.push(query.deliveryStatus);
    }
    if (query?.search !== undefined && query.search.trim().length > 0) {
      const pattern = `%${escapeLike(query.search.trim())}%`;
      conditions.push(
        "(c.id LIKE ? ESCAPE '\\' OR c.offer_id LIKE ? ESCAPE '\\' OR c.pass_id LIKE ? ESCAPE '\\' OR c.payment_hash LIKE ? ESCAPE '\\' OR COALESCE(p.bib_number, '') LIKE ? ESCAPE '\\' OR COALESCE(o.photo_code, '') LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = conditions.join(' AND ');
    const countRow = this.safeStmt(`
      SELECT COUNT(*) AS cnt
      FROM claims c
      LEFT JOIN passes p ON p.id = c.pass_id
      LEFT JOIN offers o ON o.id = c.offer_id
      WHERE ${whereSql}
    `).get(...params) as RawRow;
    const total = toSafeNumber(countRow['cnt'], 'count');

    const rows = this.safeStmt(`
      SELECT c.*, p.bib_number, o.photo_code
      FROM claims c
      LEFT JOIN passes p ON p.id = c.pass_id
      LEFT JOIN offers o ON o.id = c.offer_id
      WHERE ${whereSql}
      ORDER BY c.created_at_ms DESC, c.id ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as RawRow[];

    return {
      items: rows.map(mapClaim),
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  // -------------------------------------------------------------------------
  // Ledger & Summary
  // -------------------------------------------------------------------------

  listLedger(eventId: string, query?: ListLedgerQuery): PageResult<LedgerEntryRecord> {
    const { page, limit, offset } = normalizePagination(query?.page, query?.limit, 50);
    const conditions: string[] = ['event_id = ?'];
    const params: unknown[] = [eventId];

    if (query?.entryType !== undefined) {
      conditions.push('entry_type = ?');
      params.push(query.entryType);
    }
    if (query?.claimId !== undefined) {
      conditions.push('claim_id = ?');
      params.push(query.claimId);
    }

    const whereSql = conditions.join(' AND ');
    const countRow = this.safeStmt(
      `SELECT COUNT(*) AS cnt FROM ledger_entries WHERE ${whereSql}`,
    ).get(...params) as RawRow;
    const total = toSafeNumber(countRow['cnt'], 'count');

    const rows = this.safeStmt(`
      SELECT * FROM ledger_entries
      WHERE ${whereSql}
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as RawRow[];

    return {
      items: rows.map(mapLedgerEntry),
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  /**
   * Streams all ledger entries for an event in ascending `id` order using keyset-paginated
   * chunks so 2,000+ rows export cleanly without unbounded memory or long-held cursors.
   */
  *iterateLedgerForCsv(
    eventId: string,
    options?: { chunkSize?: number },
  ): Generator<LedgerEntryRecord, void, void> {
    const chunkSize = Math.max(
      1,
      Math.min(2000, assertSafePosInt(options?.chunkSize ?? 500, 'chunkSize')),
    );
    const stmt = this.safeStmt(`
      SELECT * FROM ledger_entries
      WHERE event_id = ? AND id > ?
      ORDER BY id ASC
      LIMIT ?
    `);

    let lastId = 0;
    while (true) {
      const rows = stmt.all(eventId, lastId, chunkSize) as RawRow[];
      if (rows.length === 0) {
        return;
      }
      for (const row of rows) {
        const entry = mapLedgerEntry(row);
        lastId = entry.id;
        yield entry;
      }
      if (rows.length < chunkSize) {
        return;
      }
    }
  }

  private exactBigIntSum(sql: string, eventId: string): bigint {
    let total = 0n;
    const stmt = this.safeStmt(sql);
    for (const row of stmt.iterate(eventId) as IterableIterator<RawRow>) {
      const val = row['v'];
      if (val !== null && val !== undefined) {
        total += toBigInt(val, 'sum_term');
      }
    }
    return total;
  }

  getEventSummary(eventId: string): EventSummaryRecord {
    const readSnapshot = this.db.transaction(() => {
      const event = this.getEventById(eventId);
      if (event === null) {
        throw new NotFoundError('Event not found', { code: 'EVENT_NOT_FOUND' });
      }

      const photoRow = this.safeStmt(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked
        FROM photographers WHERE event_id = ?
      `).get(eventId) as RawRow;

      const passRow = this.safeStmt(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN revoked_at_ms IS NOT NULL THEN 1 ELSE 0 END) AS revoked
        FROM passes WHERE event_id = ?
      `).get(eventId) as RawRow;

      const offerRow = this.safeStmt(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'staged' THEN 1 ELSE 0 END) AS staged,
          SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed,
          SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) AS expired,
          SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked,
          SUM(CASE WHEN status = 'repair_pending' THEN 1 ELSE 0 END) AS repair_pending
        FROM offers WHERE event_id = ?
      `).get(eventId) as RawRow;

      const claimRow = this.safeStmt(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN payout_status = 'pending' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN payout_status = 'dispatching' THEN 1 ELSE 0 END) AS dispatching,
          SUM(CASE WHEN payout_status = 'inflight' THEN 1 ELSE 0 END) AS inflight,
          SUM(CASE WHEN payout_status = 'unknown_outcome' THEN 1 ELSE 0 END) AS unknown_outcome,
          SUM(CASE WHEN payout_status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN payout_status = 'failed' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN delivery_status = 'locked' THEN 1 ELSE 0 END) AS locked,
          SUM(CASE WHEN delivery_status = 'unlocked' THEN 1 ELSE 0 END) AS unlocked,
          SUM(CASE WHEN delivery_status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
          SUM(CASE WHEN delivery_status = 'needs_repair' THEN 1 ELSE 0 END) AS needs_repair,
          SUM(reserved_active_shannons) AS sum_reserved,
          SUM(CASE WHEN payout_status = 'succeeded' THEN price_shannons ELSE 0 END) AS sum_spent_price,
          SUM(CASE WHEN payout_status = 'succeeded' THEN actual_fee_shannons ELSE 0 END) AS sum_spent_fee,
          SUM(CASE WHEN payout_status = 'succeeded' AND (actual_fee_shannons IS NULL OR fee_reconciled = 0 OR reserved_active_shannons <> 0) THEN 1 ELSE 0 END) AS malformed_succeeded
        FROM claims WHERE event_id = ?
      `).get(eventId) as RawRow;

      const ledgerRow = this.safeStmt(`
        SELECT
          SUM(delta_cap_shannons) AS sum_cap,
          SUM(delta_reserved_shannons) AS sum_reserved,
          SUM(delta_spent_shannons) AS sum_spent
        FROM ledger_entries WHERE event_id = ?
      `).get(eventId) as RawRow;

      const countOrZero = (v: unknown, label: string): number =>
        v === null || v === undefined ? 0 : toSafeNumber(v, label);

      const bigSumOrFallback = (v: unknown, fallbackSql: string): bigint => {
        if (v === null || v === undefined) {
          return 0n;
        }
        if (typeof v === 'bigint') {
          return v;
        }
        // SQLite silently promotes SUM() to IEEE-754 float on 64-bit overflow; recompute in BigInt.
        return this.exactBigIntSum(fallbackSql, eventId);
      };

      const claimsReservedSum = bigSumOrFallback(
        claimRow['sum_reserved'],
        'SELECT reserved_active_shannons AS v FROM claims WHERE event_id = ?',
      );
      const claimsSpentPrice = bigSumOrFallback(
        claimRow['sum_spent_price'],
        "SELECT price_shannons AS v FROM claims WHERE event_id = ? AND payout_status = 'succeeded'",
      );
      const claimsSpentFee = bigSumOrFallback(
        claimRow['sum_spent_fee'],
        "SELECT actual_fee_shannons AS v FROM claims WHERE event_id = ? AND payout_status = 'succeeded'",
      );
      const claimsSpentSum = claimsSpentPrice + claimsSpentFee;

      const ledgerCapSum = bigSumOrFallback(
        ledgerRow['sum_cap'],
        'SELECT delta_cap_shannons AS v FROM ledger_entries WHERE event_id = ?',
      );
      const ledgerReservedSum = bigSumOrFallback(
        ledgerRow['sum_reserved'],
        'SELECT delta_reserved_shannons AS v FROM ledger_entries WHERE event_id = ?',
      );
      const ledgerSpentSum = bigSumOrFallback(
        ledgerRow['sum_spent'],
        'SELECT delta_spent_shannons AS v FROM ledger_entries WHERE event_id = ?',
      );

      const malformedSucceeded = countOrZero(
        claimRow['malformed_succeeded'],
        'claims.malformed_succeeded',
      );
      const remainingShannons = event.capShannons - event.reservedShannons - event.spentShannons;
      const reconciliationInvariantOk =
        malformedSucceeded === 0 &&
        remainingShannons >= 0n &&
        claimsReservedSum === event.reservedShannons &&
        claimsSpentSum === event.spentShannons &&
        ledgerCapSum === event.capShannons &&
        ledgerReservedSum === event.reservedShannons &&
        ledgerSpentSum === event.spentShannons;

      return {
        event,
        remainingShannons,
        photographers: {
          total: countOrZero(photoRow['total'], 'photographers.total'),
          active: countOrZero(photoRow['active'], 'photographers.active'),
          revoked: countOrZero(photoRow['revoked'], 'photographers.revoked'),
        },
        passes: {
          total: countOrZero(passRow['total'], 'passes.total'),
          revoked: countOrZero(passRow['revoked'], 'passes.revoked'),
        },
        offers: {
          total: countOrZero(offerRow['total'], 'offers.total'),
          staged: countOrZero(offerRow['staged'], 'offers.staged'),
          claimed: countOrZero(offerRow['claimed'], 'offers.claimed'),
          expired: countOrZero(offerRow['expired'], 'offers.expired'),
          revoked: countOrZero(offerRow['revoked'], 'offers.revoked'),
          repairPending: countOrZero(offerRow['repair_pending'], 'offers.repair_pending'),
        },
        claims: {
          total: countOrZero(claimRow['total'], 'claims.total'),
          pending: countOrZero(claimRow['pending'], 'claims.pending'),
          dispatching: countOrZero(claimRow['dispatching'], 'claims.dispatching'),
          inflight: countOrZero(claimRow['inflight'], 'claims.inflight'),
          unknownOutcome: countOrZero(claimRow['unknown_outcome'], 'claims.unknown_outcome'),
          succeeded: countOrZero(claimRow['succeeded'], 'claims.succeeded'),
          failed: countOrZero(claimRow['failed'], 'claims.failed'),
          locked: countOrZero(claimRow['locked'], 'claims.locked'),
          unlocked: countOrZero(claimRow['unlocked'], 'claims.unlocked'),
          delivered: countOrZero(claimRow['delivered'], 'claims.delivered'),
          needsRepair: countOrZero(claimRow['needs_repair'], 'claims.needs_repair'),
        },
        claimsReservedSumShannons: claimsReservedSum,
        claimsSpentSumShannons: claimsSpentSum,
        ledgerCapSumShannons: ledgerCapSum,
        ledgerReservedSumShannons: ledgerReservedSum,
        ledgerSpentSumShannons: ledgerSpentSum,
        reconciliationInvariantOk,
      };
    });

    return readSnapshot();
  }
}

export function createRepository(handle: DatabaseHandle): BibDropRepository {
  return new BibDropRepository(handle);
}
