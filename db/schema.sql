-- =============================================================================
-- BibDrop Sponsor API — SQLite Schema (v1)
-- =============================================================================
-- Connection PRAGMAs are applied on every open in `api/src/db/connection.ts`:
--   journal_mode = WAL
--   synchronous  = FULL
--   busy_timeout = 5000
--   foreign_keys = ON
--   temp_store   = MEMORY
--
-- All `*_shannons` columns are SQLite signed 64-bit INTEGER values and MUST be
-- read/written strictly as `bigint` with `better-sqlite3` `safeIntegers(true)`.
--
-- Note on `claims.payment_hash`:
--   Uniqueness is enforced via the partial unique index
--   `idx_claims_payment_hash_active` (`WHERE payout_status <> 'failed'`) rather
--   than a table-level `UNIQUE` constraint on all rows. This guarantees at most
--   one active or succeeded claim per `payment_hash` at the database level while
--   retaining failed claim audit rows (referenced by `ledger_entries.claim_id`)
--   so `reissuePass` or another authorized pass can reserve an offer whose prior
--   attempt failed and was released.
-- =============================================================================

CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', '1');

CREATE TABLE IF NOT EXISTS events (
  id                TEXT    PRIMARY KEY,
  slug              TEXT    UNIQUE NOT NULL,
  name              TEXT    NOT NULL,
  description       TEXT,
  sponsor_name      TEXT    NOT NULL,
  sponsor_note      TEXT,
  cap_shannons      INTEGER NOT NULL CHECK (cap_shannons >= 0),
  reserved_shannons INTEGER NOT NULL DEFAULT 0 CHECK (reserved_shannons >= 0),
  spent_shannons    INTEGER NOT NULL DEFAULT 0 CHECK (spent_shannons >= 0),
  price_shannons    INTEGER NOT NULL CHECK (price_shannons > 0),
  max_fee_shannons  INTEGER NOT NULL CHECK (max_fee_shannons >= 0),
  max_fee_rate      INTEGER NOT NULL DEFAULT 5 CHECK (max_fee_rate >= 0),
  currency          TEXT    NOT NULL DEFAULT 'Fibt' CHECK (currency IN ('Fibb', 'Fibt', 'Fibd')),
  status            TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  created_at_ms     INTEGER NOT NULL,
  updated_at_ms     INTEGER NOT NULL,
  CHECK (reserved_shannons + spent_shannons <= cap_shannons)
);

CREATE TABLE IF NOT EXISTS photographers (
  id             TEXT    PRIMARY KEY,
  event_id       TEXT    NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  display_name   TEXT    NOT NULL,
  fiber_pubkey   TEXT    NOT NULL,
  api_key_hash   TEXT    UNIQUE NOT NULL,
  api_key_prefix TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at_ms  INTEGER NOT NULL,
  updated_at_ms  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS passes (
  id            TEXT    PRIMARY KEY,
  event_id      TEXT    NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pass_hash     TEXT    UNIQUE NOT NULL,
  bib_number    TEXT    NOT NULL,
  runner_label  TEXT,
  expires_at_ms INTEGER NOT NULL,
  revoked_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (event_id, pass_hash)
);

CREATE TABLE IF NOT EXISTS pass_sessions (
  id           TEXT    PRIMARY KEY,
  pass_id      TEXT    NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  event_id     TEXT    NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  session_hash TEXT    UNIQUE NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_seen_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id              TEXT    PRIMARY KEY,
  session_hash    TEXT    UNIQUE NOT NULL,
  label           TEXT    NOT NULL DEFAULT 'sponsor-admin',
  expires_at_ms   INTEGER NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  last_seen_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS offers (
  id                       TEXT    PRIMARY KEY,
  event_id                 TEXT    NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photographer_id          TEXT    NOT NULL REFERENCES photographers(id),
  photo_code               TEXT    NOT NULL,
  title                    TEXT,
  mime_type                TEXT    NOT NULL,
  width                    INTEGER NOT NULL CHECK (width > 0),
  height                   INTEGER NOT NULL CHECK (height > 0),
  plaintext_bytes          INTEGER NOT NULL CHECK (plaintext_bytes > 0),
  ciphertext_bytes         INTEGER NOT NULL CHECK (ciphertext_bytes > 0),
  ciphertext_sha256        TEXT    NOT NULL,
  iv_hex                   TEXT    NOT NULL,
  auth_tag_hex             TEXT    NOT NULL,
  sealed_derivation_secret TEXT    NOT NULL,
  encrypted_rel_path       TEXT    NOT NULL,
  preview_rel_path         TEXT    NOT NULL,
  preview_mime_type        TEXT    NOT NULL,
  price_shannons           INTEGER NOT NULL CHECK (price_shannons > 0),
  payment_hash             TEXT    UNIQUE NOT NULL,
  invoice_raw              TEXT    NOT NULL,
  invoice_expires_at_ms    INTEGER NOT NULL,
  status                   TEXT    NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'claimed', 'expired', 'revoked', 'repair_pending')),
  created_at_ms            INTEGER NOT NULL,
  updated_at_ms            INTEGER NOT NULL,
  UNIQUE (event_id, photo_code)
);

CREATE TABLE IF NOT EXISTS pass_offers (
  pass_id       TEXT    NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  offer_id      TEXT    NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pass_id, offer_id)
);

CREATE TABLE IF NOT EXISTS claims (
  id                           TEXT    PRIMARY KEY,
  event_id                     TEXT    NOT NULL REFERENCES events(id),
  pass_id                      TEXT    NOT NULL REFERENCES passes(id),
  pass_hash                    TEXT    NOT NULL,
  offer_id                     TEXT    NOT NULL REFERENCES offers(id),
  photographer_id              TEXT    NOT NULL REFERENCES photographers(id),
  payment_hash                 TEXT    NOT NULL,
  price_shannons               INTEGER NOT NULL CHECK (price_shannons > 0),
  reserved_fee_shannons        INTEGER NOT NULL CHECK (reserved_fee_shannons >= 0),
  reserved_active_shannons     INTEGER NOT NULL CHECK (reserved_active_shannons >= 0),
  actual_fee_shannons          INTEGER CHECK (actual_fee_shannons IS NULL OR actual_fee_shannons >= 0),
  fee_reconciled               INTEGER NOT NULL DEFAULT 0 CHECK (fee_reconciled IN (0, 1)),
  payout_status                TEXT    NOT NULL CHECK (payout_status IN ('pending', 'dispatching', 'inflight', 'unknown_outcome', 'succeeded', 'failed')),
  delivery_status              TEXT    NOT NULL CHECK (delivery_status IN ('locked', 'unlocked', 'delivered', 'needs_repair')),
  sealed_preimage              TEXT,
  preimage_masked              TEXT,
  payment_hash_masked          TEXT    NOT NULL,
  fiber_failed_error           TEXT,
  repair_reason                TEXT,
  dispatch_attempts            INTEGER NOT NULL DEFAULT 0,
  dispatch_lease_owner         TEXT,
  dispatch_lease_expires_at_ms INTEGER,
  download_count               INTEGER NOT NULL DEFAULT 0,
  created_at_ms                INTEGER NOT NULL,
  updated_at_ms                INTEGER NOT NULL,
  settled_at_ms                INTEGER,
  first_delivered_at_ms        INTEGER,
  UNIQUE (event_id, pass_hash)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id                TEXT    NOT NULL REFERENCES events(id),
  claim_id                TEXT    REFERENCES claims(id),
  entry_type              TEXT    NOT NULL CHECK (entry_type IN ('cap_set', 'cap_updated', 'reserve', 'settle', 'fee_refund', 'release', 'repair_flagged', 'repair_resolved')),
  delta_cap_shannons      INTEGER NOT NULL DEFAULT 0,
  delta_reserved_shannons INTEGER NOT NULL DEFAULT 0,
  delta_spent_shannons    INTEGER NOT NULL DEFAULT 0,
  payment_hash            TEXT,
  note                    TEXT,
  created_at_ms           INTEGER NOT NULL
);

-- =============================================================================
-- Composite & Lookup Indexes (1–2,000+ runner scale)
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_passes_event_bib
  ON passes (event_id, bib_number);

CREATE INDEX IF NOT EXISTS idx_passes_event_bib_nocase
  ON passes (event_id, bib_number COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_passes_expires_at
  ON passes (expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_pass_sessions_pass_id
  ON pass_sessions (pass_id);

CREATE INDEX IF NOT EXISTS idx_pass_sessions_expires_at
  ON pass_sessions (expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
  ON admin_sessions (expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_pass_offers_offer_id
  ON pass_offers (offer_id);

CREATE INDEX IF NOT EXISTS idx_photographers_event_status
  ON photographers (event_id, status);

CREATE INDEX IF NOT EXISTS idx_offers_event_status_created
  ON offers (event_id, status, created_at_ms);

CREATE INDEX IF NOT EXISTS idx_offers_event_photographer_created
  ON offers (event_id, photographer_id, created_at_ms);

CREATE INDEX IF NOT EXISTS idx_offers_invoice_expires_at
  ON offers (invoice_expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_claims_event_payout_created
  ON claims (event_id, payout_status, created_at_ms);

CREATE INDEX IF NOT EXISTS idx_claims_event_delivery_created
  ON claims (event_id, delivery_status, created_at_ms);

CREATE INDEX IF NOT EXISTS idx_claims_payout_lease
  ON claims (payout_status, dispatch_lease_expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_claims_pass_id
  ON claims (pass_id);

CREATE INDEX IF NOT EXISTS idx_claims_offer_id
  ON claims (offer_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_payment_hash_active
  ON claims (payment_hash)
  WHERE payout_status <> 'failed';

CREATE INDEX IF NOT EXISTS idx_claims_payment_hash
  ON claims (payment_hash);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_event_id_desc
  ON ledger_entries (event_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_claim_id
  ON ledger_entries (claim_id);
