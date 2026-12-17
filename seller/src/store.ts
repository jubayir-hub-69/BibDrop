import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  NotFoundError,
  ValidationError,
  idSchema,
  maskHex,
  sha256Hex,
  shannonsToDecimalString,
} from '@bibdrop/shared';
import { MAX_SQLITE_INT } from './config.js';

export type SupportedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type BlobKind = 'masters' | 'previews';

export interface SellerOfferRecord {
  offerId: string;
  eventId: string;
  photographerId: string;
  bibNumber: string;
  photoCode: string;
  title: string | null;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  priceShannons: bigint;
  paymentHash: `0x${string}`;
  invoiceRaw: string;
  invoiceExpiresAtMs: number;
  /** AES-256-GCM sealed preimage (`seller-offer:<offerId>`). NEVER expose over HTTP or send to Sponsor! */
  sealedPreimage: string;
  sourceRelPath: string;
  previewRelPath: string;
  stagedRemote: boolean;
  stagedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

/**
 * Operator-facing JSON projection of a local seller offer.
 * Strictly omits `sealedPreimage`, `sourceRelPath`, and `previewRelPath`.
 */
export interface SellerOfferPublic {
  offerId: string;
  eventId: string;
  photographerId: string;
  bibNumber: string;
  photoCode: string;
  title: string | null;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  priceShannons: string;
  paymentHash: `0x${string}`;
  paymentHashMasked: string;
  invoiceExpiresAtMs: number;
  previewUrl: string;
  stagedRemote: boolean;
  stagedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SellerOfferSummaryRow {
  offerId: string;
  paymentHash: `0x${string}`;
  priceShannons: bigint;
  stagedRemote: boolean;
  invoiceExpiresAtMs: number;
}

export interface UpsertSellerOfferInput {
  offerId: string;
  eventId: string;
  photographerId: string;
  bibNumber: string;
  photoCode: string;
  title: string | null;
  mimeType: SupportedImageMimeType;
  width: number;
  height: number;
  plaintextBytes: number;
  ciphertextBytes: number;
  ciphertextSha256: string;
  priceShannons: bigint;
  paymentHash: `0x${string}`;
  invoiceRaw: string;
  invoiceExpiresAtMs: number;
  sealedPreimage: string;
  sourceRelPath: string;
  previewRelPath: string;
  stagedRemote: boolean;
  stagedAtMs: number | null;
  nowMs: number;
}

export interface ListSellerOffersFilter {
  eventId?: string;
  bibNumber?: string;
  search?: string;
  staged?: boolean;
  page?: number;
  limit?: number;
}

export interface ListSellerOffersResult {
  items: SellerOfferRecord[];
  total: number;
}

export interface SellerStoreOptions {
  dataDir: string;
  dbPath?: string;
}

interface RawOfferRow {
  offer_id: string;
  event_id: string;
  photographer_id: string;
  bib_number: string;
  photo_code: string;
  title: string | null;
  mime_type: string;
  width: bigint;
  height: bigint;
  plaintext_bytes: bigint;
  ciphertext_bytes: bigint;
  ciphertext_sha256: string;
  price_shannons: bigint;
  payment_hash: string;
  invoice_raw: string;
  invoice_expires_at_ms: bigint;
  sealed_preimage: string;
  source_rel_path: string;
  preview_rel_path: string;
  staged_remote: bigint;
  staged_at_ms: bigint | null;
  created_at_ms: bigint;
  updated_at_ms: bigint;
}

interface RawSummaryRow {
  offer_id: string;
  payment_hash: string;
  price_shannons: bigint;
  staged_remote: bigint;
  invoice_expires_at_ms: bigint;
}

interface RawCountRow {
  cnt: bigint;
}

const SAFE_REL_PATH_RE = /^(?:masters|previews)\/[0-9a-f]{2}\/[0-9a-f]{64}\.(?:jpg|png|webp)$/;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS seller_offers (
  offer_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  photographer_id TEXT NOT NULL,
  bib_number TEXT NOT NULL,
  photo_code TEXT NOT NULL,
  title TEXT,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  plaintext_bytes INTEGER NOT NULL CHECK (plaintext_bytes > 0),
  ciphertext_bytes INTEGER NOT NULL CHECK (ciphertext_bytes >= 16),
  ciphertext_sha256 TEXT NOT NULL,
  price_shannons INTEGER NOT NULL CHECK (price_shannons > 0),
  payment_hash TEXT UNIQUE NOT NULL,
  invoice_raw TEXT NOT NULL,
  invoice_expires_at_ms INTEGER NOT NULL,
  sealed_preimage TEXT NOT NULL,
  source_rel_path TEXT NOT NULL,
  preview_rel_path TEXT NOT NULL,
  staged_remote INTEGER NOT NULL DEFAULT 0 CHECK (staged_remote IN (0, 1)),
  staged_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seller_offers_event_created
  ON seller_offers (event_id, created_at_ms DESC, offer_id DESC);

CREATE INDEX IF NOT EXISTS idx_seller_offers_event_bib
  ON seller_offers (event_id, bib_number);

CREATE INDEX IF NOT EXISTS idx_seller_offers_event_photo_code
  ON seller_offers (event_id, photo_code, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_seller_offers_staged
  ON seller_offers (staged_remote, invoice_expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_seller_offers_created
  ON seller_offers (created_at_ms DESC, offer_id DESC);
`;

export function mimeTypeToExt(mimeType: SupportedImageMimeType): 'jpg' | 'png' | 'webp' {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
  }
}

export function extFromRelPath(relPath: string): SupportedImageMimeType {
  if (relPath.endsWith('.webp')) {
    return 'image/webp';
  }
  if (relPath.endsWith('.png')) {
    return 'image/png';
  }
  return 'image/jpeg';
}

function toSafeNumber(value: bigint, label: string): number {
  const num = Number(value);
  if (!Number.isSafeInteger(num)) {
    throw new ValidationError(`${label} exceeds safe JS integer range`);
  }
  return num;
}

function toSafeOptionalNumber(value: bigint | null, label: string): number | null {
  return value === null ? null : toSafeNumber(value, label);
}

function assertSqlitePrice(priceShannons: bigint): bigint {
  if (priceShannons <= 0n || priceShannons > MAX_SQLITE_INT) {
    throw new ValidationError('priceShannons must be between 1 and 2^63 - 1');
  }
  return priceShannons;
}

function assertSafeEpochMs(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${label} must be a non-negative safe integer epoch ms`);
  }
  return BigInt(value);
}

function assertSupportedMime(mime: string): SupportedImageMimeType {
  if (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp') {
    return mime;
  }
  throw new ValidationError(`Unsupported mime_type stored in seller_offers: ${mime}`);
}

function mapRow(row: RawOfferRow): SellerOfferRecord {
  return {
    offerId: row.offer_id,
    eventId: row.event_id,
    photographerId: row.photographer_id,
    bibNumber: row.bib_number,
    photoCode: row.photo_code,
    title: row.title,
    mimeType: assertSupportedMime(row.mime_type),
    width: toSafeNumber(row.width, 'width'),
    height: toSafeNumber(row.height, 'height'),
    plaintextBytes: toSafeNumber(row.plaintext_bytes, 'plaintext_bytes'),
    ciphertextBytes: toSafeNumber(row.ciphertext_bytes, 'ciphertext_bytes'),
    ciphertextSha256: row.ciphertext_sha256,
    priceShannons: row.price_shannons,
    paymentHash: row.payment_hash as `0x${string}`,
    invoiceRaw: row.invoice_raw,
    invoiceExpiresAtMs: toSafeNumber(row.invoice_expires_at_ms, 'invoice_expires_at_ms'),
    sealedPreimage: row.sealed_preimage,
    sourceRelPath: row.source_rel_path,
    previewRelPath: row.preview_rel_path,
    stagedRemote: row.staged_remote === 1n,
    stagedAtMs: toSafeOptionalNumber(row.staged_at_ms, 'staged_at_ms'),
    createdAtMs: toSafeNumber(row.created_at_ms, 'created_at_ms'),
    updatedAtMs: toSafeNumber(row.updated_at_ms, 'updated_at_ms'),
  };
}

export function toPublicSellerOffer(record: SellerOfferRecord): SellerOfferPublic {
  return {
    offerId: record.offerId,
    eventId: record.eventId,
    photographerId: record.photographerId,
    bibNumber: record.bibNumber,
    photoCode: record.photoCode,
    title: record.title,
    mimeType: record.mimeType,
    width: record.width,
    height: record.height,
    plaintextBytes: record.plaintextBytes,
    ciphertextBytes: record.ciphertextBytes,
    ciphertextSha256: record.ciphertextSha256,
    priceShannons: shannonsToDecimalString(record.priceShannons),
    paymentHash: record.paymentHash,
    paymentHashMasked: maskHex(record.paymentHash, 8),
    invoiceExpiresAtMs: record.invoiceExpiresAtMs,
    previewUrl: `/api/gallery/offers/${encodeURIComponent(record.offerId)}/preview`,
    stagedRemote: record.stagedRemote,
    stagedAtMs: record.stagedAtMs,
    createdAtMs: record.createdAtMs,
    updatedAtMs: record.updatedAtMs,
  };
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isErrnoWithCode(err: unknown, codes: readonly string[]): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

async function renameWithRetry(src: string, dest: string): Promise<void> {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await rename(src, dest);
      return;
    } catch (err) {
      if (attempt < maxAttempts && isErrnoWithCode(err, ['EPERM', 'EBUSY', 'EACCES'])) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 25));
        continue;
      }
      throw err;
    }
  }
}

async function writeFileAtomic(absPath: string, data: Uint8Array): Promise<void> {
  const dir = path.dirname(absPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = `${absPath}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  try {
    const handle = await open(tmpPath, 'wx');
    try {
      await handle.writeFile(data);
      await handle.datasync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmpPath, absPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Local SQLite + sharded filesystem store for the photographer/seller pipeline.
 * Designed for 1 to 2,000+ offers with WAL concurrency and crash-safe atomic writes.
 */
export class SellerStore {
  readonly dataDir: string;
  readonly dbPath: string;
  private readonly db: Database.Database;
  private closed = false;

  constructor(options: SellerStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.dbPath = options.dbPath ? path.resolve(options.dbPath) : path.join(this.dataDir, 'seller.db');

    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(path.join(this.dataDir, 'masters'), { recursive: true });
    mkdirSync(path.join(this.dataDir, 'previews'), { recursive: true });
    if (options.dbPath !== ':memory:') {
      mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new Database(options.dbPath === ':memory:' ? ':memory:' : this.dbPath);
    this.db.defaultSafeIntegers(true);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.pragma('busy_timeout = 5000');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('temp_store = MEMORY');
    this.db.exec(SCHEMA_SQL);
  }

  /**
   * Computes a collision-free, Windows-safe, sharded relative path using `SHA-256(offerId)`.
   * Avoids case-folding issues and characters like `:` disallowed in Windows filenames.
   */
  buildBlobRelPath(kind: BlobKind, offerId: string, ext: 'jpg' | 'png' | 'webp'): string {
    const parsedId = idSchema.parse(offerId);
    const digest = sha256Hex(parsedId);
    const shard = digest.slice(0, 2);
    return `${kind}/${shard}/${digest}.${ext}`;
  }

  /**
   * Resolves a relative blob path strictly inside `this.dataDir` (rejects traversal/symlinks/invalid chars).
   */
  resolveSafeRelPath(relPath: string): string {
    if (typeof relPath !== 'string' || !SAFE_REL_PATH_RE.test(relPath)) {
      throw new ValidationError('Invalid seller blob relative path');
    }
    const abs = path.resolve(this.dataDir, relPath);
    const relative = path.relative(this.dataDir, abs);
    if (
      relative.length === 0 ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new ValidationError('Seller blob path escapes data directory');
    }
    return abs;
  }

  async writeMaster(
    offerId: string,
    mimeType: SupportedImageMimeType,
    data: Uint8Array,
  ): Promise<string> {
    const relPath = this.buildBlobRelPath('masters', offerId, mimeTypeToExt(mimeType));
    const absPath = this.resolveSafeRelPath(relPath);
    await writeFileAtomic(absPath, data);
    return relPath;
  }

  async writePreview(offerId: string, data: Uint8Array): Promise<string> {
    const relPath = this.buildBlobRelPath('previews', offerId, 'webp');
    const absPath = this.resolveSafeRelPath(relPath);
    await writeFileAtomic(absPath, data);
    return relPath;
  }

  async readBlob(relPath: string): Promise<Buffer> {
    const absPath = this.resolveSafeRelPath(relPath);
    try {
      return await readFile(absPath);
    } catch (err) {
      if (isErrnoWithCode(err, ['ENOENT'])) {
        throw new NotFoundError(`Seller asset file missing: ${relPath}`);
      }
      throw err;
    }
  }

  async readMaster(offer: Pick<SellerOfferRecord, 'sourceRelPath'>): Promise<Buffer> {
    return this.readBlob(offer.sourceRelPath);
  }

  async readPreview(offer: Pick<SellerOfferRecord, 'previewRelPath'>): Promise<Buffer> {
    return this.readBlob(offer.previewRelPath);
  }

  async removeBlobIfExists(relPath: string): Promise<void> {
    const absPath = this.resolveSafeRelPath(relPath);
    try {
      await unlink(absPath);
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT'])) {
        throw err;
      }
    }
  }

  upsertOffer(input: UpsertSellerOfferInput): SellerOfferRecord {
    assertSqlitePrice(input.priceShannons);
    const expiresAtMs = assertSafeEpochMs(input.invoiceExpiresAtMs, 'invoiceExpiresAtMs');
    const nowMs = assertSafeEpochMs(input.nowMs, 'nowMs');
    const stagedAtMs =
      input.stagedAtMs !== null ? assertSafeEpochMs(input.stagedAtMs, 'stagedAtMs') : null;

    this.resolveSafeRelPath(input.sourceRelPath);
    this.resolveSafeRelPath(input.previewRelPath);

    const stmt = this.db.prepare(`
      INSERT INTO seller_offers (
        offer_id, event_id, photographer_id, bib_number, photo_code, title,
        mime_type, width, height, plaintext_bytes, ciphertext_bytes, ciphertext_sha256,
        price_shannons, payment_hash, invoice_raw, invoice_expires_at_ms,
        sealed_preimage, source_rel_path, preview_rel_path,
        staged_remote, staged_at_ms, created_at_ms, updated_at_ms
      ) VALUES (
        @offer_id, @event_id, @photographer_id, @bib_number, @photo_code, @title,
        @mime_type, @width, @height, @plaintext_bytes, @ciphertext_bytes, @ciphertext_sha256,
        @price_shannons, @payment_hash, @invoice_raw, @invoice_expires_at_ms,
        @sealed_preimage, @source_rel_path, @preview_rel_path,
        @staged_remote, @staged_at_ms, @created_at_ms, @updated_at_ms
      )
      ON CONFLICT(offer_id) DO UPDATE SET
        event_id = excluded.event_id,
        photographer_id = excluded.photographer_id,
        bib_number = excluded.bib_number,
        photo_code = excluded.photo_code,
        title = excluded.title,
        mime_type = excluded.mime_type,
        width = excluded.width,
        height = excluded.height,
        plaintext_bytes = excluded.plaintext_bytes,
        ciphertext_bytes = excluded.ciphertext_bytes,
        ciphertext_sha256 = excluded.ciphertext_sha256,
        price_shannons = excluded.price_shannons,
        payment_hash = excluded.payment_hash,
        invoice_raw = excluded.invoice_raw,
        invoice_expires_at_ms = excluded.invoice_expires_at_ms,
        sealed_preimage = excluded.sealed_preimage,
        source_rel_path = excluded.source_rel_path,
        preview_rel_path = excluded.preview_rel_path,
        staged_remote = excluded.staged_remote,
        staged_at_ms = excluded.staged_at_ms,
        updated_at_ms = excluded.updated_at_ms
    `);

    stmt.run({
      offer_id: input.offerId,
      event_id: input.eventId,
      photographer_id: input.photographerId,
      bib_number: input.bibNumber,
      photo_code: input.photoCode,
      title: input.title,
      mime_type: input.mimeType,
      width: BigInt(input.width),
      height: BigInt(input.height),
      plaintext_bytes: BigInt(input.plaintextBytes),
      ciphertext_bytes: BigInt(input.ciphertextBytes),
      ciphertext_sha256: input.ciphertextSha256,
      price_shannons: input.priceShannons,
      payment_hash: input.paymentHash,
      invoice_raw: input.invoiceRaw,
      invoice_expires_at_ms: expiresAtMs,
      sealed_preimage: input.sealedPreimage,
      source_rel_path: input.sourceRelPath,
      preview_rel_path: input.previewRelPath,
      staged_remote: input.stagedRemote ? 1n : 0n,
      staged_at_ms: stagedAtMs,
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
    });

    const saved = this.getByOfferId(input.offerId);
    if (!saved) {
      throw new Error(`Failed to reload saved seller offer ${input.offerId}`);
    }
    return saved;
  }

  markStaged(offerId: string, stagedAtMs: number): SellerOfferRecord {
    const ts = assertSafeEpochMs(stagedAtMs, 'stagedAtMs');
    const info = this.db
      .prepare(
        `UPDATE seller_offers
         SET staged_remote = 1, staged_at_ms = @ts, updated_at_ms = @ts
         WHERE offer_id = @offer_id`,
      )
      .run({ offer_id: offerId, ts });
    if (info.changes === 0) {
      throw new NotFoundError(`Seller offer not found: ${offerId}`);
    }
    const updated = this.getByOfferId(offerId);
    if (!updated) {
      throw new NotFoundError(`Seller offer not found: ${offerId}`);
    }
    return updated;
  }

  updateAfterRepair(params: {
    offerId: string;
    ciphertextBytes: number;
    ciphertextSha256: string;
    previewRelPath?: string;
    updatedAtMs: number;
  }): SellerOfferRecord {
    const ts = assertSafeEpochMs(params.updatedAtMs, 'updatedAtMs');
    if (params.previewRelPath !== undefined) {
      this.resolveSafeRelPath(params.previewRelPath);
    }
    const info = this.db
      .prepare(
        `UPDATE seller_offers
         SET ciphertext_bytes = @ciphertext_bytes,
             ciphertext_sha256 = @ciphertext_sha256,
             preview_rel_path = COALESCE(@preview_rel_path, preview_rel_path),
             staged_remote = 1,
             staged_at_ms = @ts,
             updated_at_ms = @ts
         WHERE offer_id = @offer_id`,
      )
      .run({
        offer_id: params.offerId,
        ciphertext_bytes: BigInt(params.ciphertextBytes),
        ciphertext_sha256: params.ciphertextSha256,
        preview_rel_path: params.previewRelPath ?? null,
        ts,
      });
    if (info.changes === 0) {
      throw new NotFoundError(`Seller offer not found: ${params.offerId}`);
    }
    const updated = this.getByOfferId(params.offerId);
    if (!updated) {
      throw new NotFoundError(`Seller offer not found: ${params.offerId}`);
    }
    return updated;
  }

  getByOfferId(offerId: string): SellerOfferRecord | null {
    const row = this.db
      .prepare('SELECT * FROM seller_offers WHERE offer_id = ?')
      .get(offerId) as RawOfferRow | undefined;
    return row ? mapRow(row) : null;
  }

  getByPaymentHash(paymentHash: string): SellerOfferRecord | null {
    const row = this.db
      .prepare('SELECT * FROM seller_offers WHERE payment_hash = ?')
      .get(paymentHash) as RawOfferRow | undefined;
    return row ? mapRow(row) : null;
  }

  getByEventAndPhotoCode(eventId: string, photoCode: string): SellerOfferRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM seller_offers
         WHERE event_id = ? AND photo_code = ?
         ORDER BY created_at_ms DESC, offer_id DESC
         LIMIT 1`,
      )
      .get(eventId, photoCode) as RawOfferRow | undefined;
    return row ? mapRow(row) : null;
  }

  listOffers(filter: ListSellerOffersFilter = {}): ListSellerOffersResult {
    const clauses: string[] = [];
    const params: Record<string, unknown> = {};

    if (filter.eventId !== undefined && filter.eventId.length > 0) {
      clauses.push('event_id = @event_id');
      params['event_id'] = filter.eventId;
    }
    if (filter.bibNumber !== undefined && filter.bibNumber.length > 0) {
      clauses.push('bib_number = @bib_number');
      params['bib_number'] = filter.bibNumber;
    }
    if (filter.staged !== undefined) {
      clauses.push('staged_remote = @staged_remote');
      params['staged_remote'] = filter.staged ? 1n : 0n;
    }
    if (filter.search !== undefined && filter.search.trim().length > 0) {
      const pattern = `%${escapeLikePattern(filter.search.trim())}%`;
      clauses.push(
        "(offer_id LIKE @search ESCAPE '\\' OR bib_number LIKE @search ESCAPE '\\' OR photo_code LIKE @search ESCAPE '\\' OR COALESCE(title, '') LIKE @search ESCAPE '\\')",
      );
      params['search'] = pattern;
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM seller_offers ${whereSql}`)
      .get(params) as RawCountRow;
    const total = toSafeNumber(countRow.cnt, 'total');

    const page = Math.max(1, Math.trunc(filter.page ?? 1));
    const limit =
      filter.limit === undefined ? 24 : Math.max(1, Math.min(2_000, Math.trunc(filter.limit)));
    const offset = (page - 1) * limit;

    const rows = this.db
      .prepare(
        `SELECT * FROM seller_offers ${whereSql}
         ORDER BY created_at_ms DESC, offer_id DESC
         LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: BigInt(limit), offset: BigInt(offset) }) as RawOfferRow[];

    return {
      items: rows.map(mapRow),
      total,
    };
  }

  listAllMatching(filter: Omit<ListSellerOffersFilter, 'page' | 'limit'> = {}): SellerOfferRecord[] {
    const clauses: string[] = [];
    const params: Record<string, unknown> = {};

    if (filter.eventId !== undefined && filter.eventId.length > 0) {
      clauses.push('event_id = @event_id');
      params['event_id'] = filter.eventId;
    }
    if (filter.bibNumber !== undefined && filter.bibNumber.length > 0) {
      clauses.push('bib_number = @bib_number');
      params['bib_number'] = filter.bibNumber;
    }
    if (filter.staged !== undefined) {
      clauses.push('staged_remote = @staged_remote');
      params['staged_remote'] = filter.staged ? 1n : 0n;
    }
    if (filter.search !== undefined && filter.search.trim().length > 0) {
      const pattern = `%${escapeLikePattern(filter.search.trim())}%`;
      clauses.push(
        "(offer_id LIKE @search ESCAPE '\\' OR bib_number LIKE @search ESCAPE '\\' OR photo_code LIKE @search ESCAPE '\\' OR COALESCE(title, '') LIKE @search ESCAPE '\\')",
      );
      params['search'] = pattern;
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM seller_offers ${whereSql}
         ORDER BY created_at_ms DESC, offer_id DESC`,
      )
      .all(params) as RawOfferRow[];
    return rows.map(mapRow);
  }

  listAllForSummary(eventId?: string): SellerOfferSummaryRow[] {
    const rows = (
      eventId !== undefined && eventId.length > 0
        ? this.db
            .prepare(
              `SELECT offer_id, payment_hash, price_shannons, staged_remote, invoice_expires_at_ms
               FROM seller_offers WHERE event_id = ?`,
            )
            .all(eventId)
        : this.db
            .prepare(
              `SELECT offer_id, payment_hash, price_shannons, staged_remote, invoice_expires_at_ms
               FROM seller_offers`,
            )
            .all()
    ) as RawSummaryRow[];

    return rows.map((row) => ({
      offerId: row.offer_id,
      paymentHash: row.payment_hash as `0x${string}`,
      priceShannons: row.price_shannons,
      stagedRemote: row.staged_remote === 1n,
      invoiceExpiresAtMs: toSafeNumber(row.invoice_expires_at_ms, 'invoice_expires_at_ms'),
    }));
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
