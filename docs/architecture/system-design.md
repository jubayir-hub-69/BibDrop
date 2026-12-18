# BibDrop — System Design & Architecture Reference

> **Purpose:** Technical architecture reference for BibDrop (linkable from CKBoost Quest 2.13).  
> **Companion Specs:** [api-contract.md](./api-contract.md) (HTTP routes, cookies, DTOs, SSE) · [fiber-v0.10.1-rpc-contract.md](./fiber-v0.10.1-rpc-contract.md) (verified Fiber `v0.10.1` JSON-RPC wire contract).

---

## 1. Design Thesis

BibDrop delivers sponsor-funded race finish-line photos without requiring runners to install a crypto wallet or forcing photographers to release unencrypted masters before getting paid.

The core mechanism binds **Nervos Fiber Network `sha256` HTLC/TLC settlement** directly to **decryption-secret release** (while intentionally separating payment from file delivery so a damaged blob enters repair without charging the sponsor again):

1. The photographer encrypts each stripped master locally using an HKDF-SHA256 key derived from `(payment_preimage, derivation_secret)` and registers a signed `Fibt` `sha256` invoice on the Seller Fiber node.
2. Only ciphertext (`ciphertext || 16-byte GCM tag`), a diagonally watermarked WebP preview, `derivation_secret`, and the signed Fiber invoice are uploaded to the Sponsor API. **`payment_preimage` never leaves the photographer's trust boundary prior to payment.**
3. After staging, the photographer's gallery server (`:4020`) can be turned off completely (a **gallery outage**, not an offline payment—the Sponsor API and both Fiber nodes stay online to settle HTLCs).
4. When a runner claims a photo, the Sponsor API reserves budget against the **sponsor-side budget cap** (SQLite WAL `BEGIN IMMEDIATE`, not an on-chain escrow), pays the invoice over Fiber, recovers the revealed `payment_preimage` from `get_payment`, verifies `SHA-256(preimage) === payment_hash`, seals the preimage at rest, and decrypts the full-resolution master on demand—allowing unlimited free repeat downloads without paying a second time.

---

## 2. System Topology & Trust Boundaries

The diagram below shows every process boundary and **where each secret or artifact resides at every step**:

```mermaid
flowchart LR
    subgraph SellerZone["Photographer Trust Boundary (Local Workstation)"]
        SCli["Seller CLI & Stoppable Gallery (:4020)"]
        SStore["seller.db (SQLite WAL) + Sharded Masters & Previews"]
        SFnn["Seller fnn v0.10.1 (RPC :8229, P2P :8226)"]
        SCli -->|"Holds stripped master + sealed payment_preimage"| SStore
        SCli -->|"new_invoice (sha256, payment_preimage) & get_invoice"| SFnn
    end

    subgraph SponsorZone["Sponsor Trust Boundary (Sponsor Server)"]
        API["Sponsor API (Fastify v5, :4000)"]
        Worker["ClaimDispatcher (bounded concurrency) + ClaimReconciler (5s)"]
        SpDB["sponsor.db (SQLite WAL, BEGIN IMMEDIATE) + BlobStore"]
        SpFnn["Sponsor fnn v0.10.1 (RPC :8227, P2P :8228)"]
        API -->|"Atomic cap reserve, pass/session hashes, sealed derivation_secret & preimage"| SpDB
        API -->|"Wake on POST /api/claim"| Worker
        Worker -->|"Read/settle claims & ledger_entries"| SpDB
        API -->|"parse_invoice & node_info"| SpFnn
        Worker -->|"send_payment & get_payment"| SpFnn
    end

    subgraph RunnerZone["Runner & Operator Browser (Web UI :5173)"]
        WebClaim["Runner Portal (/claim) — Zero Wallet"]
        WebAdmin["Sponsor Console (/sponsor) & Seller UI (/seller)"]
    end

    SCli -->|"POST /api/seller/offers/stage: ciphertext + preview + derivation_secret + invoice (NO preimage)"| API
    SpFnn <-->|"Direct Fiber Channel (CKB Pudge Testnet, V2 FundingLock/CommitmentLock)"| SFnn
    WebClaim -->|"1. Scrub #token -> POST /api/passes/session -> HttpOnly cookie"| API
    WebClaim -->|"2. POST /api/claim -> SSE event: claim -> GET /api/claim/download"| API
    WebAdmin -->|"Admin cookie (CSRF checked) to /api/admin/*"| API
    WebAdmin -.->|"Operator cookie (optional; stops cleanly when :4020 is off)"| SCli
```

### Secret & Artifact Custody Matrix

| Artifact / Secret | Photographer Machine (`seller/`) | Sponsor Server (`api/`) | Runner Browser (`web/`) |
| :--- | :--- | :--- | :--- |
| **Raw EXIF-stripped master photo** | Stored sharded under `data/seller/masters/` (enables zero-second-charge repair) | **Never stored unencrypted**; decrypted in memory only on `GET /api/claim/download` | Downloaded on demand after settlement |
| **Encrypted blob (`ciphertext \|\| tag`)** | Produced during pack; discarded after staging (SHA-256 recorded) | Stored atomically in `BlobStore` (`events/<eventId>/enc/<p2>/<offerId>.<rev>.bin`) | Never sent to browser |
| **Watermarked WebP preview** | Stored sharded under `data/seller/previews/` | Stored in `BlobStore` (`events/<eventId>/pre/...`); served only to authorized pass or admin | Displayed in `/claim` gallery |
| **`payment_preimage` (32 B)** | Generated locally; registered in Seller `fnn`; sealed in `seller_offers.sealed_preimage` (`seller-offer:<offerId>`) | **Absent before settlement** (`stage` rejects preimage keys with `400 FORBIDDEN_FIELD`); recovered exclusively via Fiber `get_payment` and sealed in `claims.sealed_preimage` (`claim:<claimId>`) | **Never exposed** (masked `0x123456...abcdef` only in receipt) |
| **`derivation_secret` (32 B)** | Generated fresh per pack or repair; sent over stage/repair request | Sealed at rest in `offers.sealed_derivation_secret` (`offer:<offerId>`) | **Never exposed** |
| **Runner pass token (256-bit base64url)** | Never sees runner tokens | Only `SHA-256(token)` persisted in `passes.pass_hash`; raw token returned **once** at batch mint / reissue | Scrubbed from `#<token>` via `history.replaceState`; exchanged for `HttpOnly` `bibdrop_pass_session` cookie |
| **Photographer API key & Admin password** | Holds `SELLER_STAGING_API_KEY` in `.env` (`Authorization: Bearer`) | Stores `SHA-256(apiKey)` (`timingSafeEqual`) and `scrypt$v1$16384$8$1$...` password hash | Admin holds `HttpOnly` `bibdrop_admin_session` cookie; zero `localStorage` secrets |

---

## 3. Dual Claim State Machine

BibDrop strictly separates **financial settlement (`payout_status`)** from **file delivery (`delivery_status`)** inside the `claims` table (`db/schema.sql`). A disk corruption or decryption failure after a Fiber HTLC has settled **never** reverts `payout_status` and **never** triggers a second payment.

```mermaid
stateDiagram-v2
    state "Payout Lifecycle (payout_status)" as Payout {
        [*] --> pending: reserveClaim() [BEGIN IMMEDIATE, reserves price + maxFee]
        pending --> dispatching: claimNextForDispatch() [sets lease]
        pending --> failed: failClaimAndRelease() [missing offer/event]
        dispatching --> inflight: send_payment returns Created or Inflight
        dispatching --> unknown_outcome: Transport timeout, inconclusive RPC, or expired lease not found (held)
        dispatching --> succeeded: Immediate Success + verified preimage
        dispatching --> failed: Non-duplicate RPC reject + get_payment not found
        inflight --> unknown_outcome: Poll transport, RPC error, or not found (held for operator review)
        unknown_outcome --> inflight: Reconciler get_payment -> Created or Inflight
        inflight --> succeeded: get_payment Success + SHA-256(preimage) == hash
        unknown_outcome --> succeeded: Reconciler recovers preimage via original payment_hash
        inflight --> failed: Confirmed get_payment Failed -> release reservation
        unknown_outcome --> failed: Confirmed get_payment Failed -> release reservation
        failed --> pending: Same pass retries reserveClaim() [fee_reconciled=1, reserved=0]
        succeeded --> [*]: Terminal for payout (never double-paid)
    }

    state "Delivery Lifecycle (delivery_status)" as Delivery {
        [*] --> locked: Claim created (preimage unknown)
        locked --> unlocked: settleClaimSuccess() + post-settle test decrypt OK
        unlocked --> delivered: GET /api/claim/download succeeds (download_count++)
        delivered --> delivered: Repeat download free (0 Fiber calls)
        unlocked --> needs_repair: Post-settle or download SHA-256 / GCM verify fails
        delivered --> needs_repair: Storage corruption detected on re-download
        needs_repair --> unlocked: POST /api/seller/offers/:offerId/repair test-decrypts OK
    }
```

### State Machine & Ledger Invariants

- **Single-slot exclusivity per pass:** `claims` enforces `UNIQUE (event_id, pass_hash)`. A pass can hold at most one active or succeeded claim. Retrying the same offer returns `{ kind: 'existing', claim }` (`200` if `succeeded`, `202` if in-progress); requesting a different offer returns `409 PASS_ALREADY_CLAIMED_OTHER`.
- **At-most-one active claim per `payment_hash`:** Partial unique index `idx_claims_payment_hash_active ON claims(payment_hash) WHERE payout_status <> 'failed'` guarantees no two concurrent claims can pay the same Fiber invoice while preserving historical `failed` audit rows referenced by `ledger_entries.claim_id`.
- **Idempotent fee settlement (`fee_reconciled`):** Both `settleClaimSuccess` and `failClaimAndRelease` execute inside `BEGIN IMMEDIATE` and check `fee_reconciled === 0`. On settlement:
  - `reserved_shannons` decreases by `reserved_active_shannons` (`price + reserved_fee`).
  - `spent_shannons` increases by `price + actual_fee`.
  - Unused fee (`reserved_fee - actual_fee`) is returned to available cap via a `fee_refund` ledger row (e.g., on a direct 1-hop channel where `actual_fee = 0`, the entire `0.001 tCKB` fee reservation is refunded immediately).
- **Continuous ledger reconciliation:** `getEventSummary()` reads `events`, `claims`, and `ledger_entries` in one snapshot and computes `reconciliationInvariantOk`, verifying that `SUM(claims)` and `SUM(ledger_entries)` exactly equal `events.cap_shannons`, `events.reserved_shannons`, and `events.spent_shannons`.

---

## 4. Cryptographic Binding & At-Rest Sealing

Plain payment-preimage encryption (using the raw 32-byte Fiber preimage directly as an AES key) leaves an asset decryptable by anyone who observes the preimage alone and does not cryptographically bind the ciphertext to the event, offer ID, photographer, or price. BibDrop upgrades this in `packages/shared/src/crypto.ts`:

```mermaid
flowchart TD
    Pre["payment_preimage (32B random)"] -->|"SHA-256"| Hash["payment_hash (0x + 64 hex)"]
    Pre -->|"Seller fnn new_invoice (sha256, Fibt)"| Inv["Signed Fiber Invoice"]
    Pre -->|"IKM bytes 0..31"| IKM["IKM = concat(preimage, derivation_secret) (64B)"]
    Der["derivation_secret (32B random per pack/repair)"] -->|"IKM bytes 32..63"| IKM

    Ctx["eventId, offerId"] -->|"SHA-256(lenPrefixed('bibdrop:v1:hkdf-salt', eventId, offerId))"| Salt["HKDF Salt (32B)"]
    Ctx -->|"lenPrefixed('bibdrop:v1:offer-key', eventId, offerId)"| Info["HKDF Info"]

    IKM --> HKDF["HKDF-SHA256 -> 32B Offer Key"]
    Salt --> HKDF
    Info --> HKDF

    Meta["eventId, offerId, photographerId, canonical priceShannons"] -->|"lenPrefixed('bibdrop:v1:aad', ...)"| AAD["Injective uint32 Length-Prefixed AAD"]
    IV["Random IV (12B)"] --> GCM["AES-256-GCM (16B authTag)"]
    Plain["EXIF-Stripped Master Image"] --> GCM
    HKDF --> GCM
    AAD --> GCM

    GCM --> Blob["ciphertextWithTag = concat(ciphertext, authTag)"]
    Blob -->|"SHA-256"| Digest["ciphertextSha256 (verified on stage & download)"]

    SealKey["SPONSOR_SEAL_KEY / SELLER_SEAL_KEY (32B)"] --> Seal["sealSecret(): AES-256-GCM + AAD('bibdrop:v1:seal', context)"]
    Der -->|"context: offer:{offerId}"| Seal
    Pre -->|"Seller: seller-offer:{offerId}; Sponsor post-settle: claim:{claimId}"| Seal
    Seal --> Env["Envelope: v1:{ivHex24}:{tagHex32}:{ctBase64url}"]
```

### Cryptographic Design Details (`packages/shared/src/crypto.ts`)

1. **Injective length-prefixed framing (`encodeLengthPrefixedFields`):** Every tuple field is encoded as `uint32BE(byteLength) || utf8Bytes`, eliminating delimiter-injection ambiguity (`("ab","c")` vs `("a","bc")`). Control characters, leading/trailing whitespace, empty strings, and fields `> 256` UTF-8 bytes are rejected.
2. **Domain-separated HKDF-SHA256 (`deriveOfferKey`):**
   - `IKM`: `preimageBytes (32 B) || derivationSecretBytes (32 B)`
   - `salt`: `SHA-256(lenPrefixed("bibdrop:v1:hkdf-salt", eventId, offerId))`
   - `info`: `lenPrefixed("bibdrop:v1:offer-key", eventId, offerId)`
   - Ephemeral key buffers (`preimageBytes`, `derivationSecretBytes`, `ikm`, derived AES `key`) are explicitly `.fill(0)` zeroed in `finally` blocks after use.
3. **Authenticated Encryption (`AES-256-GCM`):** Fresh 12-byte random IV per encryption, 16-byte authentication tag concatenated as `ciphertextWithTag = ciphertext || authTag`, with `ciphertextSha256 = SHA-256(ciphertextWithTag)` verified at both staging (`POST /api/seller/offers/stage`) and download (`decryptOfferBlobWithPreimage`).
4. **Canonical AAD (`buildOfferAad`):** Binds `["bibdrop:v1:aad", eventId, offerId, photographerId, canonicalDecimal(priceShannons)]`. Any attempt to transplant a ciphertext across events, offers, photographers, or prices fails GCM authentication deterministically.
5. **At-rest envelope sealing (`sealSecret` / `unsealSecret`):** Uses separate 32-byte keys (`SPONSOR_SEAL_KEY` on Sponsor, `SELLER_SEAL_KEY` on Seller) with context-bound AAD (`["bibdrop:v1:seal", context]`):
   - `offer:<offerId>` for `offers.sealed_derivation_secret`
   - `claim:<claimId>` for `claims.sealed_preimage`
   - `seller-offer:<offerId>` for `seller_offers.sealed_preimage`
6. **Zero-second-charge repair preservation:** When repairing a corrupted blob (`POST /api/seller/offers/:offerId/repair`), the seller unseals the original `payment_preimage`, generates a **fresh** `derivation_secret` and **fresh** 12-byte IV, re-encrypts the local stripped master under the exact same `payment_hash` and AAD, and uploads to the Sponsor API. The Sponsor API verifies `payment_hash` equality and **test-decrypts using its stored sealed preimage BEFORE committing** (`400 REPAIR_DECRYPTION_FAILED` on mismatch), preventing a bad repair from clearing `needs_repair`.

---

## 5. Fiber Network `v0.10.1` Integration & Failure Recovery

All Fiber RPC rules are pinned against `nervosnetwork/fiber` tag `v0.10.1` (see [fiber-v0.10.1-rpc-contract.md](./fiber-v0.10.1-rpc-contract.md)):

- **Explicit `hash_algorithm: "sha256"`:** `v0.10.1` defaults omitted `hash_algorithm` to `ckb_hash` (blake2b-256). Seller `packAndStagePhoto` always passes `"hash_algorithm": "sha256"`, and Sponsor `validateStagedInvoice` rejects missing or non-`sha256` invoices.
- **Explicit signature check on `parse_invoice`:** `v0.10.1` `parse_invoice` uses `from_str_allowing_unsigned` (returning `signature: null` without error). `validateStagedInvoice` strictly rejects `signature === null` and validates the 208-hex recoverable signature format, `Fibt` currency, exact payee pubkey (66 lowercase hex, no `0x`), exact shannon amount, non-zero bounded `expiry_time`, absent `udt_script`, and `rejectMpp: true`.
- **Fee clamping awareness:** Fiber clamps effective routing fee to `min(max_fee_amount, ceil(amount * max_fee_rate / 1000))`. BibDrop passes both `max_fee_amount` (default `0.001 tCKB` = `100,000` shannons) and `max_fee_rate` (default `5` = `0.5%`), plus `max_parts: "0x1"` and `allow_self_payment: false`.
- **Channel readiness & V2 reserve math:** Ready channels are checked via `ch.state.state_name === "ChannelReady" && ch.enabled === true` (PascalCase, not `CHANNEL_READY`). Every `ChannelFeatures::V2` channel reserves `100 CKB` (`99 CKB` occupied + `1 CKB` shutdown fee) on **both** opener and acceptor sides; default auto-accept requires `>= 200 CKB` gross from Sponsor and `>= 100 CKB` gross from Seller.
- **No Hosted LSP / No Shared Public LSP:** Hackathon rules confirm there is no shared public LSP and `v0.11.0-rc1` Hosted LSP is devnet/testnet evaluation only. BibDrop uses stable `v0.10.1` nodes with a direct private channel and loopback-only RPC (`127.0.0.1:8227` and `127.0.0.1:8229`).

### Failure & Recovery Matrix

| Failure Scenario | System Action | Invariant Preserved |
| :--- | :--- | :--- |
| **Seller Gallery (`:4020`) stopped after staging (gallery outage)** | `/seller` renders `GalleryOfflineView` and auto-probes every 10s; Sponsor API + both Fiber nodes remain online to settle claims and decrypt masters uninterrupted. | Gallery outage never blocks runner claims (not an offline payment). |
| **`send_payment` HTTP timeout / network drop** | `ClaimDispatcher` marks `payout_status = 'unknown_outcome'`, keeping `reserved_active_shannons` locked for operator review. Periodic `ClaimReconciler` (5s) queries `get_payment(originalPaymentHash)`. | Zero double payment; zero premature cap release. |
| **Duplicate `payment_hash` RPC error on `send_payment`** | `isDuplicatePaymentError(err)` triggers `reconciler.reconcileClaim(claim)` via `get_payment(payment_hash)` instead of failing or retrying blindly. | Recovers `Success` preimage or resumes polling `Inflight`. |
| **Sponsor API or Sponsor `fnn` process crash / expired dispatch lease** | On restart or lease expiry, `ClaimReconciler` sweeps `inflight`, `unknown_outcome`, and expired-lease `dispatching` rows via `get_payment(originalHash)`. If Fiber reports `not found`, the claim moves to `unknown_outcome` (reservation held for operator review, never freed early). `fnn v0.10.1` hydrates `Attempt.preimage` from RocksDB on `Success`. | Preimage recovered across restarts; late settlement never overspends the sponsor-side cap. |
| **Non-duplicate `send_payment` RPC rejection** | Dispatcher confirms via one `get_payment` call; only releases reservation (`failClaimAndRelease`) if Fiber confirms `"Payment session not found"`. Otherwise holds in `unknown_outcome`. | Never releases funds while an HTLC might still be live. |
| **Encrypted blob corrupted or missing after settlement** | Post-settlement `verifySettledClaimBlob` or `GET /api/claim/download` sets `delivery_status = 'needs_repair'` (`503 DELIVERY_NEEDS_REPAIR`) while leaving `payout_status = 'succeeded'`. Seller runs repair with sealed original preimage. | Zero second charge; runner automatically unblocks via SSE. |
| **Concurrent race for final sponsor budget slot** | SQLite `BEGIN IMMEDIATE` serializes `reserveClaim()`; winner reserves `price + maxFee`; loser gets `409 CAP_REACHED` before any Fiber RPC is issued. | `reserved_shannons + spent_shannons <= cap_shannons` never violated. |

---

## 6. Scaling Architecture (1 to 2,000+ Runners)

BibDrop is designed so a 2,000-runner regional race behaves just as predictably as a 3-runner demo:

1. **SQLite WAL + `BEGIN IMMEDIATE` + Composite Indexes (`db/schema.sql`):**
   - Connection PRAGMAs: `journal_mode = WAL`, `synchronous = FULL`, `busy_timeout = 5000`, `foreign_keys = ON`, `temp_store = MEMORY`.
   - 20 targeted indexes cover every hot filter/sort path without table scans: `(event_id, bib_number)`, `(event_id, bib_number COLLATE NOCASE)`, `(event_id, status, created_at_ms)`, `(event_id, payout_status, created_at_ms)`, `(event_id, delivery_status, created_at_ms)`, `(payout_status, dispatch_lease_expires_at_ms)`, and `(event_id, id DESC)` on `ledger_entries`.
   - **`batchCreatePasses(2000)`:** Mints 2,000 passes (256-bit random tokens hashed with SHA-256) in a single `BEGIN IMMEDIATE` transaction in **~18ms**, auto-linking staged offers by exact `photo_code` or `<bibNumber>-` prefix in `O(N + M)` time.
2. **Bounded Payment Concurrency Below Fiber Channel Limits:**
   - Fiber `v0.10.1` enforces a hard channel ceiling of `MAX_TLC_NUMBER_IN_FLIGHT = 125`.
   - `ClaimDispatcher` enforces `MAX_CONCURRENT_PAYMENTS` (default `6`, hard-clamped to `1..64`), leasing pending claims with `dispatch_lease_ms` (`30s`) and polling with adaptive backoff (`[150, 300, 500, 1000]ms` up to `15s`) before handing long-running attempts to the periodic `ClaimReconciler` (batch size `100`, concurrency `min(maxConcurrentPayments, 8)`).
   - Runner browsers receive real-time claim transitions over **Server-Sent Events** (`GET /api/claim/events`, `15s` heartbeats, automatic 3s polling fallback if SSE drops), avoiding thundering-herd polling.
3. **Zero-Freeze Admin & Seller UI at 2,000+ Scale:**
   - Every Sponsor Console table (Claims, Passes, Offers, Repair Queue, Ledger) and Seller Gallery list uses **server-side pagination** and debounced `250ms` search.
   - **Batched Printable QR Sheets:** Minting 2,000 passes offers immediate 2,000-row client CSV export (RFC-4180 + formula-neutralized) while capping live DOM QR sheet rendering to configurable print batches (**12 / 24 / 48 cards per sheet**, mounted cleanly outside `<dialog>`) so the browser never freezes rendering 2,000 SVGs at once.
   - **Keyset-Chunked Ledger CSV Streaming:** `GET /api/admin/events/:eventId/ledger.csv` streams rows via `repo.iterateLedgerForCsv()` using keyset pagination (default `500` rows/chunk, never holding a SQLite cursor across stream backpressure) with formula-injection neutralization (`api/src/security/csv.ts`).
   - **Bounded Seller Invoice Polling:** `GET /api/gallery/summary` and `GET /api/gallery/offers` poll Seller `fnn` `get_invoice` with bounded concurrency (`8`), `10s` active TTL, and `10m` terminal status caching (`Paid`/`Cancelled`/`Expired`, bypassable via `refresh=1`).

---

## 7. Security Controls Summary

- **No raw secrets in URLs, logs, or `localStorage`:** Runner `#<token>` fragments are scrubbed synchronously on mount (`pass-token.ts`) before `POST /api/passes/session`; `web/` uses `localStorage` strictly for `bibdrop_theme` (`light | dark | system`); `packages/shared/src/logger.ts` redacts sensitive keys.
- **Strict cookie & CSRF defense:** All session cookies are `HttpOnly`, `SameSite=Lax`, `Path=/` (`Secure` on HTTPS). Cookie-authenticated mutations enforce `Origin`/`Referer` exact matching against explicit `CORS_ORIGINS` (`403 FORBIDDEN_ORIGIN`; wildcard `*` rejected at config load).
- **Rate limiting (`MemoryRateLimiter`, capped key map):**
  - `POST /api/passes/session`: `6,000/min` overall + `120/min` failed per IP (sized for 2,000-runner finish-line bursts behind shared venue Wi-Fi/NAT)
  - `POST /api/claim`: `30/min` per pass
  - `POST /api/admin/auth/login`: `15/min` per IP
  - `POST /api/gallery/auth/login`: `20/min` per IP
- **Filesystem & image hygiene:** Strict Windows+POSIX ID validation rejecting reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) and path traversal; atomic temp-file + `datasync` + Windows `EPERM`/`EBUSY`-retried rename; `sharp` max dimension `12,000 px`, max upload `25 MiB`, and full EXIF/GPS/IPTC/XMP/ICC stripping.
