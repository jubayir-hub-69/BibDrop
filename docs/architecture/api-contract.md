# BibDrop HTTP, Repository & Storage Contract

> **Scope:** Authoritative Phase 2/3 contract covering the Sponsor API (`api/`, default `http://127.0.0.1:4000`) and the standalone stoppable Seller Gallery API (`seller/`, default `http://127.0.0.1:4020`). Phase 3 frontend (`web/`) authors should build strictly against the routes, cookies, DTOs, SSE events, and error envelopes documented here.  
> **Fiber RPC wire spec:** See [fiber-v0.10.1-rpc-contract.md](./fiber-v0.10.1-rpc-contract.md).

---

## 1. Non-Negotiable Invariants & Conventions

- **No fake or mocked payments** in `api/src/` or `seller/src/`. Every unlock requires a real `payment_preimage` recovered from Fiber `send_payment` / `get_payment` verified against `SHA-256(preimage) === payment_hash`.
- **Exact integer shannons (`bigint`):**
  - SQLite `*_shannons` columns are signed 64-bit `INTEGER` (`0 <= v <= 9_223_372_036_854_775_807n`).
  - Every `better-sqlite3` query reading integers uses `.safeIntegers(true)` / `defaultSafeIntegers(true)`.
  - Over HTTP/JSON, all shannon amounts are **canonical base-10 decimal strings** (never JS `number`).
  - Over Fiber JSON-RPC, shannon amounts are **canonical lowercase `0x`-prefixed hex** (`U64Hex` / `U128Hex`).
- **Filesystem-safe IDs (Windows + POSIX):** `eventId`, `offerId`, `photographerId`, `passId`, `claimId` must match `/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/` and reject Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`). Slugs match `/^[a-z0-9][a-z0-9-]{0,127}$/`.
- **Sealed secrets at rest:** AES-256-GCM via `sealSecret(plaintext, sealKeyHex, context)` from `@bibdrop/shared`:
  - Sponsor DB `offers.sealed_derivation_secret`: context `offer:<offerId>`
  - Sponsor DB `claims.sealed_preimage`: context `claim:<claimId>`
  - Seller DB `seller_offers.sealed_preimage`: context `seller-offer:<offerId>`
  - Plaintext `derivationSecretHex`, `payment_preimage`, raw pass tokens (except one-time mint/reissue responses), session tokens, passwords, and API keys (except one-time photographer creation response) are **never** stored unhashed/unsealed, logged, or returned over HTTP.
- **Database PRAGMAs (`openDatabase`):** `journal_mode = WAL`, `synchronous = FULL`, `busy_timeout = 5000`, `foreign_keys = ON`, `temp_store = MEMORY`. Schema: `db/schema.sql` (`schema_meta.schema_version = '1'`).
- **One-payment-per-pass & partial unique `payment_hash`:**
  - `claims` enforces `UNIQUE (event_id, pass_hash)` (a failed claim row is reset/reused if the same pass retries).
  - `claims` enforces `CREATE UNIQUE INDEX idx_claims_payment_hash_active ON claims(payment_hash) WHERE payout_status <> 'failed'` so at most one active or succeeded claim exists per `payment_hash`, while retaining historical `failed` rows referenced by `ledger_entries.claim_id`.
- **Double-entry ledger:** Every mutation to `events.cap_shannons`, `reserved_shannons`, or `spent_shannons` appends matching `ledger_entries` rows (`cap_set`, `cap_updated`, `reserve`, `settle`, optional `fee_refund`, `release`). `getEventSummary()` verifies `SUM(claims)` and `SUM(ledger_entries)` against `events` columns (`reconciliationInvariantOk`).
- **No wildcard CORS:** Cookie credentials require explicit `http(s)` origins (`credentials: true`).

---

## 2. Cookies, Auth, CSRF & Error Envelopes

### 2.1 Authentication & Cookies

| Service | Actor | Cookie / Header | Attributes & Verification |
| :--- | :--- | :--- | :--- |
| Sponsor API (`:4000`) | Runner pass | Cookie `bibdrop_pass_session` | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` iff `PUBLIC_APP_URL` is `https:`. Exchanged via `POST /api/passes/session`. SHA-256 stored in `pass_sessions.session_hash`. |
| Sponsor API (`:4000`) | Sponsor admin | Cookie `bibdrop_admin_session` | Same cookie flags. Logged in via `POST /api/admin/auth/login`. SHA-256 stored in `admin_sessions.session_hash`. |
| Sponsor API (`:4000`) | Photographer / Seller | Header `Authorization: Bearer <apiKey>` | SHA-256 looked up in `photographers.api_key_hash` with `timingSafeEqual`; must have `status = 'active'`. Scoped strictly to `photographer.eventId`. |
| Seller Gallery (`:4020`) | Photographer operator | Cookie `bibdrop_seller_session` **or** `Authorization: Bearer <SELLER_ADMIN_TOKEN>` | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` iff `request.protocol === 'https'`, 12h TTL (in-memory SHA-256 session map). Logged in via `POST /api/gallery/auth/login`. |

### 2.2 CSRF & Security Headers

- **Sponsor API (`:4000`):**
  - `@fastify/helmet`: `crossOriginResourcePolicy: 'same-site'`, `referrerPolicy: 'no-referrer'`, `frameguard: 'deny'`, `contentSecurityPolicy: false`.
  - `@fastify/cors`: explicit `config.corsOrigins`, `credentials: true`, `methods: GET,POST,PUT,PATCH,DELETE,OPTIONS`, `allowedHeaders: Content-Type,Authorization`, `exposedHeaders: Content-Disposition,ETag,Retry-After`.
  - **CSRF guard (`assertSameOriginOrAllowed`):** Enforced on **every** cookie-authenticated mutation (`DELETE /api/passes/session`, `POST /api/claim`, `POST /api/admin/auth/logout`, and all `POST`/`PATCH`/`PUT` under `/api/admin/*`). Requires `Origin` (or `Referer` origin if `Origin` is absent) to match `config.corsOrigins`; rejects missing, `"null"`, duplicated, or cross-site headers with `403 FORBIDDEN_ORIGIN`.
  - Pre-cookie login/exchange (`POST /api/passes/session`, `POST /api/admin/auth/login`) enforces `assertOptionalOriginAllowed` (rejects disallowed `Origin`/`Referer` if present).
  - Runner URLs use fragment tokens (`<PUBLIC_APP_URL>/claim#<token>`) so raw pass tokens are never sent in HTTP `Referer` or server access logs.
- **Seller Gallery (`:4020`):**
  - `@fastify/helmet`: `crossOriginResourcePolicy: 'cross-origin'` (allows `<img src="http://127.0.0.1:4020/api/gallery/offers/:id/preview">` from Vite `:5173`), `referrerPolicy: 'no-referrer'`, `contentSecurityPolicy: false`.
  - Default `Cache-Control: no-store` on all responses unless overridden.
  - Cookie-authenticated mutations (`POST /api/gallery/pack`, `POST /api/gallery/offers/:offerId/repair`, and cookie-only `POST /api/gallery/auth/logout`) require `Origin` or `Referer` matching `SELLER_CORS_ORIGINS` or self-origin (`403 FORBIDDEN_ORIGIN`).

### 2.3 Error Response Envelopes (IMPORTANT DIFFERENCE FOR `web/`)

- **Sponsor API (`:4000`)** returns flat `AppError.toJSON()`:
  ```json
  {
    "code": "CAP_REACHED",
    "message": "Sponsor event budget cap reached",
    "statusCode": 409,
    "details": { "requiredShannons": "100100000", "remainingShannons": "0" }
  }
  ```
  *(Zod validation errors return `400` with `code: "VALIDATION_ERROR"` and `details: { issues: [{ path, message }] }`; `429` includes `Retry-After` header and `details: { retryAfterSeconds }`.)*
- **Seller Gallery (`:4020`)** returns wrapped `{ error: { code, message } }`:
  ```json
  {
    "error": {
      "code": "UNAUTHORIZED",
      "message": "Operator authentication required"
    }
  }
  ```
  *(Frontend API clients should parse `body.code ?? body.error?.code` and `body.message ?? body.error?.message`.)*

### 2.4 Common Sponsor API Error Codes & Statuses

| HTTP | Error Codes |
| :--- | :--- |
| `400` | `VALIDATION_ERROR`, `FORBIDDEN_FIELD`, `CIPHERTEXT_HASH_MISMATCH`, `PRICE_MISMATCH`, `INVOICE_PARSE_FAILED`, `INVOICE_EXPIRY_MISMATCH`, `INVOICE_*` (from `validateStagedInvoice`), `REPAIR_DECRYPTION_FAILED`, `INVALID_MULTIPART`, `FST_ERR_CTP_*` |
| `401` | `UNAUTHORIZED` |
| `403` | `FORBIDDEN_ORIGIN`, `FORBIDDEN`, `OFFER_NOT_ASSIGNED` |
| `404` | `NOT_FOUND`, `EVENT_NOT_FOUND`, `PHOTOGRAPHER_NOT_FOUND`, `PASS_NOT_FOUND`, `OFFER_NOT_FOUND`, `CLAIM_NOT_FOUND`, `PREVIEW_NOT_FOUND` |
| `409` | `CONFLICT`, `CAP_REACHED`, `CAP_BELOW_COMMITTED`, `EVENT_NOT_ACTIVE`, `PHOTOGRAPHER_REVOKED`, `PASS_REVOKED`, `PASS_ALREADY_REVOKED`, `PASS_HAS_ACTIVE_CLAIM`, `PASS_ALREADY_CLAIMED`, `PASS_ALREADY_CLAIMED_OTHER`, `OFFER_UNAVAILABLE`, `OFFER_ALREADY_CLAIMED`, `OFFER_NOT_REPLACEABLE`, `OFFER_HAS_ACTIVE_CLAIM`, `OFFER_OWNERSHIP_MISMATCH`, `OFFER_NOT_NEEDS_REPAIR`, `PHOTO_CODE_CONFLICT`, `PAYMENT_HASH_CONFLICT`, `PAYMENT_HASH_CLAIMED`, `REPAIR_PAYMENT_HASH_MISMATCH`, `CLAIM_NOT_UNLOCKED`, `CLAIM_NOT_DOWNLOADABLE`, `CLAIM_ALREADY_SUCCEEDED`, `ACTUAL_FEE_EXCEEDS_CAP`, `INVALID_CLAIM_TRANSITION` |
| `410` | `PASS_EXPIRED`, `INVOICE_EXPIRED` |
| `413` | `PAYLOAD_TOO_LARGE` |
| `429` | `RATE_LIMITED` (sets `Retry-After`) |
| `503` | `FIBER_UNAVAILABLE`, `DELIVERY_NEEDS_REPAIR` (asset integrity/decryption failure — payment succeeded, zero second charge) |

---

## 3. Blob Store (`api/src/storage/blob-store.ts`)

- Canonical POSIX relative path stored in SQLite:
  `events/<eventId>/<enc|pre>/<prefix2>/<offerId>[.<revision>].<ext>`
  where `prefix2` is the first 2 lowercase chars of `offerId` (padded with `_` if length 1) and optional `revision` is 1–32 lowercase alphanumeric chars.
- `enc` stores `ciphertextWithTag` (`ciphertext || 16-byte GCM authTag`), e.g. `.bin`.
- `pre` stores the EXIF-stripped watermarked preview, e.g. `.webp` / `.jpg` / `.png`.
- `BlobStore` methods: `buildRelPath`, `buildUniqueRelPath` (adds a fresh 96-bit lowercase hex `revision`), `resolveSafe`, `writeAtomic` (unique sibling `.tmp-*`, `datasync`, `rename` with Windows `EPERM`/`EBUSY` retry, unlink on error), `createReadStream`, `readBufferWithSha256`, `stat`, `removeIfExists`.
- **Safe write-before-commit protocol:** For `stageOffer` and `applyOfferRepair`, callers **must** allocate a fresh revision path via `blobStore.buildUniqueRelPath(...)`. Write new blobs **before** calling `stageOffer` / `applyOfferRepair`, unlink newly written revision paths if the DB transaction fails (leaving the previously committed live blob untouched), and delete `replacedPaths` **after** the DB transaction commits.

---

## 4. Configuration (`api/src/config.ts`)

`loadConfig({ env?, loadEnv?, envPath?, cwd? })` parses `.env` (UTF-8 BOM-safe, non-overwriting) and validates with Zod. Aliases match `.env.example`:

- `PORT` / `SPONSOR_API_PORT` (`4000`), `HOST` / `SPONSOR_API_HOST` (`127.0.0.1`)
- `DATABASE_PATH` / `SPONSOR_DB_PATH` (`data/bibdrop.db`), `STORAGE_DIR` / `SPONSOR_STORAGE_DIR` (`data/storage`) — relative paths resolve against `options.cwd` (when provided) or repository root; `:memory:` and absolute paths are preserved unchanged.
- `PUBLIC_APP_URL` (`http://127.0.0.1:5173`), `CORS_ORIGINS` / `CORS_ORIGIN` (comma-separated; defaults to `PUBLIC_APP_URL`, `http://localhost:5173`, `http://127.0.0.1:4020`; wildcard `*` rejected)
- `SPONSOR_ADMIN_PASSWORD` and/or `SPONSOR_ADMIN_PASSWORD_HASH` (`scrypt$v1$...`; at least one required; `CHANGE_ME*` rejected)
- `SPONSOR_SESSION_SECRET` (required, `>= 32` chars; `CHANGE_ME*` rejected)
- `SPONSOR_SEAL_KEY` (required, exact 64 lowercase hex; `CHANGE_ME*` rejected)
- `SPONSOR_FIBER_RPC_URL` (`http://127.0.0.1:8227`), `FIBER_RPC_TIMEOUT_MS` (`15000`), `FIBER_NETWORK` (`testnet`), `FIBER_CURRENCY` (defaults from network: `Fibt`/`Fibb`/`Fibd`; mismatch rejected), `FIBER_MAX_FEE_SHANNONS` (`100000n`), `FIBER_MAX_FEE_RATE` (`5`)
- `MAX_CONCURRENT_PAYMENTS` (`6`, `1..64`), `MIN_INVOICE_REMAINING_SECONDS` (`60`), `RECONCILE_INTERVAL_MS` (`5000`), `DISPATCH_LEASE_MS` (`30000`), `MAX_UPLOAD_BYTES` (`26214400`), `PASS_SESSION_TTL_MS` (`86400000`), `ADMIN_SESSION_TTL_MS` (`43200000`), `TRUST_PROXY` (`false`), `NODE_ENV` (`development`), `LOG_LEVEL` (`info`).

---

## 5. Repository (`api/src/db/`)

`openDatabase(dbPath, schemaPath?)` returns `DatabaseHandle` (`db`, `dbPath`, `schemaVersion`, `close()`, `transactionImmediate(fn)`, `getPragmas()`).

`BibDropRepository(handle)` methods (all mutations execute inside `BEGIN IMMEDIATE` via `transactionImmediate`):

| Group | Methods | Notes |
| :--- | :--- | :--- |
| **Events** | `createEvent`, `getEventById`, `getEventBySlug`, `listEvents`, `updateEvent` | `createEvent` writes `cap_set`. `updateEvent` rejects `cap < reserved + spent` (`CAP_BELOW_COMMITTED`) and writes `cap_updated` when changed. |
| **Photographers** | `createPhotographer`, `getPhotographerById`, `getPhotographerByApiKeyHash`, `listPhotographers`, `revokePhotographer` | Stores `apiKeyHash` + `apiKeyPrefix` only. `getPhotographerByApiKeyHash` uses indexed lookup + `timingSafeEqual`. |
| **Passes** | `batchCreatePasses(eventId, items, { autoLinkOffers?, nowMs? })`, `getPassByHash`, `getPassById`, `listPasses`, `revokePass`, `reissuePass`, `setPassOffers`, `getPassOffers`, `isOfferAllowedForPass` | `batchCreatePasses` inserts 1–2,000 passes in one `BEGIN IMMEDIATE` tx and auto-links staged offers matching exact `photo_code` or `<bibNumber>-` prefix in O(N + M). `reissuePass` allows only active passes that are unclaimed or whose claim is `failed` (rejects already-revoked passes with `PASS_ALREADY_REVOKED`), copies `pass_offers`, revokes old pass, and deletes old sessions. `setPassOffers` rejects if a non-failed claim exists. |
| **Sessions** | `createPassSession`, `getValidPassSessionByHash`, `deletePassSessionByHash`, `createAdminSession`, `getValidAdminSessionByHash`, `deleteAdminSessionByHash`, `deleteExpiredSessions` | `getValidPassSessionByHash` also verifies the underlying pass is unrevoked and unexpired. `last_seen_at_ms` updates are throttled to once per 30s. |
| **Offers** | `stageOffer`, `getOfferById`, `getOfferByPaymentHash`, `listOffers`, `applyOfferRepair` | `stageOffer` inserts or replaces `staged`/`expired` offers with no non-failed claim (returns `created`, `replacedPaths`, `autoLinkedPassCount`). Rejects `photoCode` collision when a different `offerId` is passed (preserving HKDF/AAD binding). `applyOfferRepair` requires `paymentHash` match and a claim in `(succeeded, needs_repair)`; sets `offer.status = 'claimed'`, `claim.delivery_status = 'unlocked'`, logs `repair_resolved`. |
| **Claims** | `reserveClaim`, `claimNextForDispatch`, `markClaimInflight`, `markClaimUnknownOutcome`, `settleClaimSuccess`, `failClaimAndRelease`, `markClaimNeedsRepair`, `recordClaimDownload`, `listClaimsNeedingReconcile`, `getClaimById`, `getClaimByPassId`, `getClaimByPaymentHash`, `listClaims` | `reserveClaim` returns `{ kind: 'existing', claim }` on same-offer non-failed retry, throws `PASS_ALREADY_CLAIMED_OTHER` on different offer, reuses/resets `failed` row when `reserved_active = 0` & `fee_reconciled = 1`, checks invoice remaining time & `cap_shannons`. `markClaimInflight` and `markClaimUnknownOutcome` allow `dispatching | inflight | unknown_outcome` (both idempotent on target state, allowing `unknown_outcome -> inflight` and retaining `reserved_active_shannons` while rejecting `pending`/`succeeded`/`failed`). `settleClaimSuccess` and `failClaimAndRelease` are idempotent single-shot guarded by `fee_reconciled`. `markClaimNeedsRepair` leaves `payout_status = 'succeeded'` and balances untouched. |
| **Ledger & Summary** | `listLedger`, `iterateLedgerForCsv`, `getEventSummary` | `iterateLedgerForCsv` yields chronological rows via keyset-paginated chunks (default 500) without holding a cursor across yields. `getEventSummary` runs in a single read snapshot and verifies `reconciliationInvariantOk`. |

### Claim State Machine

- `payout_status`:
  - `pending` -> `dispatching` (via `claimNextForDispatch`) or `failed` (via `failClaimAndRelease`).
  - `dispatching` -> `inflight`, `unknown_outcome`, `succeeded` (immediate `Success`), or `failed`.
  - `inflight` <-> `unknown_outcome` (both idempotent on their own state via `markClaimInflight` / `markClaimUnknownOutcome`, with `reserved_active_shannons` intact) -> `succeeded` or `failed`.
  - `failed` -> `pending` only via `reserveClaim` after `fee_reconciled = 1` and `reserved_active_shannons = 0`.
  - `succeeded` is terminal for payout (`markClaimInflight`, `markClaimUnknownOutcome`, and `failClaimAndRelease` all reject with `409`).
- `delivery_status`: `locked` -> `unlocked` (on `settleClaimSuccess`) -> `delivered` (on `recordClaimDownload`), and `unlocked | delivered` -> `needs_repair` (on `markClaimNeedsRepair`) -> `unlocked` (on `applyOfferRepair`).

---

## 6. Sponsor API HTTP Routes (`api/`, default `:4000`)

### 6.1 Health

#### `GET /api/health` (Public)
Returns `200`:
```json
{
  "ok": true,
  "service": "bibdrop-api",
  "uptimeMs": 12345,
  "schemaVersion": "1"
}
```

---

### 6.2 Runner Pass & Claim Flow (`api/src/routes/claim.ts`)

#### `POST /api/passes/session` (Public; optional-origin check; rate-limited: 6,000/min overall + 120/min failed per IP)
Exchanges a raw runner pass token (from URL fragment `/claim#<token>`) for an `HttpOnly` `bibdrop_pass_session` cookie. Never echoes the token.

- **Body:** `{ "token": "<base64url pass token>" }`
- **Response `200`** (`Cache-Control: no-store`, sets `bibdrop_pass_session`):
  ```json
  {
    "pass": {
      "id": "pass_1",
      "eventId": "evt_1",
      "bibNumber": "1001",
      "runnerLabel": "Runner 1001",
      "expiresAtMs": 1798104800000,
      "createdAtMs": 1797500000000
    },
    "event": {
      "id": "evt_1",
      "slug": "city-10k-2026",
      "name": "City 10K 2026",
      "description": null,
      "sponsorName": "Acme Running",
      "sponsorNote": null,
      "status": "active",
      "currency": "Fibt",
      "capReached": false
    }
  }
  ```
- **Errors:** `401 UNAUTHORIZED` (invalid, revoked, or expired pass), `403 FORBIDDEN_ORIGIN`, `429 RATE_LIMITED`.

#### `DELETE /api/passes/session` (CSRF required)
Deletes the current `pass_sessions` row (if cookie present) and clears `bibdrop_pass_session`.
- **Response:** `204 No Content`.

#### `GET /api/claim/me` (`bibdrop_pass_session` cookie required)
Returns the runner's pass, public event info, assigned photo offers, and current claim (if any). Sets `Cache-Control: private, no-store`.
- **Response `200`:**
  ```json
  {
    "pass": { /* PassPublicDto */ },
    "event": { /* EventPublicDto */ },
    "offers": [
      {
        "id": "off_1001_a",
        "photoCode": "1001-a",
        "title": "Finish line sprint",
        "width": 1200,
        "height": 800,
        "previewUrl": "/api/claim/offers/off_1001_a/preview",
        "status": "staged",
        "invoiceExpiresAtMs": 1797503600000,
        "isExpired": false
      }
    ],
    "claim": null
  }
  ```
  When a claim exists, `claim` is `ClaimRunnerDto`:
  ```json
  {
    "id": "clm_1",
    "eventId": "evt_1",
    "offerId": "off_1001_a",
    "payoutStatus": "succeeded",
    "deliveryStatus": "unlocked",
    "paymentHashMasked": "0x9f86d0...a1b2c3",
    "preimageMasked": "0x123456...abcdef",
    "failureReason": null,
    "repairReason": null,
    "downloadCount": 0,
    "downloadUrl": "/api/claim/download",
    "createdAtMs": 1797500000000,
    "updatedAtMs": 1797500001000,
    "settledAtMs": 1797500001000,
    "firstDeliveredAtMs": null
  }
  ```
  *(Notes: `failureReason` is populated only when `payoutStatus === 'failed'`; `repairReason` only when `deliveryStatus === 'needs_repair'`; `downloadUrl` is `"/api/claim/download"` iff `payoutStatus === 'succeeded'` and `deliveryStatus IN ('unlocked', 'delivered')`, else `null`.)*

#### `GET /api/claim/offers/:offerId/preview` (`bibdrop_pass_session` cookie required)
Streams the watermarked preview blob strictly if `isOfferAllowedForPass(passId, offerId)` is true (`403 OFFER_NOT_ASSIGNED` otherwise). Supports `ETag` / `If-None-Match` (`304 Not Modified`), `Cache-Control: private, max-age=300`, `X-Content-Type-Options: nosniff`.

#### `POST /api/claim` (CSRF + `bibdrop_pass_session` cookie required; rate-limited: 30/min per pass)
Atomically reserves the sponsor cap for the pass's selected offer and wakes the Fiber payment dispatcher.
- **Body:** `{ "offerId": "off_1001_a" }`
- **Response:**
  - `202 Accepted` `{ "claim": ClaimRunnerDto }` — newly reserved or still `pending` / `dispatching` / `inflight` / `unknown_outcome`.
  - `200 OK` `{ "claim": ClaimRunnerDto }` — idempotent repeat when already `succeeded`.
- **Errors:** `403 OFFER_NOT_ASSIGNED`, `409 CAP_REACHED` / `PASS_ALREADY_CLAIMED_OTHER` / `EVENT_NOT_ACTIVE` / `OFFER_UNAVAILABLE` / `OFFER_ALREADY_CLAIMED`, `410 PASS_EXPIRED` / `INVOICE_EXPIRED`, `429 RATE_LIMITED`.

#### `GET /api/claim/status` (`bibdrop_pass_session` cookie required)
Polling endpoint (`Cache-Control: private, no-store`).
- **Response `200`:** `{ "claim": ClaimRunnerDto | null }`.

#### `GET /api/claim/events` (`bibdrop_pass_session` cookie required)
Server-Sent Events (`text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`) stream for live claim state updates.
- Immediately emits the current claim snapshot on connect, then emits on every claim transition (`reserve`, `settle`, `fail`, `needs_repair`, `repair_resolved`, first `delivered`), plus `: ping\n\n` heartbeat comments every `15s`:
  ```text
  event: claim
  data: {"claim":{...ClaimRunnerDto or null...}}

  ```
  *(Frontend: use `new EventSource('/api/claim/events', { withCredentials: true })` and listen for `addEventListener('claim', ...)` — NOT only `onmessage`, since the event name is `claim`!)*

#### `GET /api/claim/download` (`bibdrop_pass_session` cookie required)
Verifies `payoutStatus === 'succeeded'` and `deliveryStatus IN ('unlocked', 'delivered')`, reads & SHA-256-verifies ciphertext, unseals `sealed_derivation_secret` and `sealed_preimage`, verifies `verifyPreimageMatchesHash`, AES-256-GCM decrypts with canonical AAD, increments `download_count` / sets `delivery_status = 'delivered'`, and returns the full-resolution decrypted photo.
- **Headers:** `Content-Type: <offer.mimeType>`, `Content-Length`, `Content-Disposition: attachment; filename="bib-<bib>-<photoCode>.<ext>"`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`.
- **Errors:** `404 CLAIM_NOT_FOUND`, `409 CLAIM_NOT_UNLOCKED`, `503 DELIVERY_NEEDS_REPAIR` (flags `needs_repair` on blob corruption/decrypt failure without touching `payout_status = 'succeeded'` or charging again).

---

### 6.3 Photographer / Seller Staging & Repair (`api/src/routes/seller.ts`)

All `/api/seller/*` routes require `Authorization: Bearer <photographerApiKey>` (active photographer, scoped to `photographer.eventId`).

#### `GET /api/seller/health`
Returns `200`:
```json
{
  "ok": true,
  "photographerId": "ph_1",
  "eventId": "evt_1",
  "displayName": "Finish Line Studio",
  "fiberPubkey": "02..."
}
```

#### `GET /api/seller/events/:eventId/offers`
Lists the authenticated photographer's staged offers for `:eventId` (`403 FORBIDDEN` if `:eventId !== photographer.eventId`).
- **Query:** `page` (`>= 1`), `limit` or `pageSize` (`1..200`, default `50`), `search`, `status` (`staged | claimed | expired | revoked | repair_pending`).
- **Response `200`:** `{ "items": OfferBaseDto[], "total": number, "page": number, "limit": number, "totalPages": number }`.

#### `POST /api/seller/offers/stage` (`multipart/form-data`)
Stages a new encrypted offer or replaces an existing `staged`/`expired` offer belonging to the authenticated photographer (with no active/succeeded claim).
- **Multipart limits:** `fileSize <= config.maxUploadBytes` (default 25 MB), `files <= 2`, `fields <= 4`, `parts <= 6`, `fieldSize <= 256 KB`.
- **Required parts:**
  1. `metadata` (text field, strict JSON object — **unknown keys rejected**):
     ```json
     {
       "eventId": "evt_demo",
       "offerId": "off_1001_a",
       "photoCode": "1001-a",
       "title": "Finish line sprint",
       "mimeType": "image/jpeg",
       "width": 1600,
       "height": 1067,
       "plaintextBytes": 245120,
       "ciphertextBytes": 245136,
       "ciphertextSha256": "<64 lowercase hex, SHA-256 of ciphertextWithTag>",
       "ivHex": "<24 lowercase hex>",
       "authTagHex": "<32 lowercase hex>",
       "derivationSecretHex": "<64 lowercase hex>",
       "previewMimeType": "image/webp",
       "priceShannons": "100000000",
       "paymentHash": "0x<64 lowercase hex>",
       "invoiceRaw": "fibt1...",
       "invoiceExpiresAtMs": 1797500000000,
       "bibNumber": "1001"
     }
     ```
     - **Forbidden keys / part names (`400 FORBIDDEN_FIELD`):** `paymentPreimage`, `paymentPreimageHex`, `preimage`, `preimageHex`, `sealedPreimage`, `plaintext`, `plaintextHex`, `plaintextBase64`, `plaintextB64`, `plaintextData`, `plaintextBuffer`, `rawImage`, `master` (case/separator-insensitive).
     - `title` and `bibNumber` may be `null` or omitted.
     - Server verifies: `eventId === photographer.eventId`, `ciphertextBytes === plaintextBytes + 16 === ciphertext.byteLength`, trailing 16 bytes === `authTagHex`, `SHA-256(ciphertext) === ciphertextSha256`, `priceShannons === event.priceShannons`, `fiberClient.parseInvoice` + `validateStagedInvoice` (`signature !== null`, `currency`, `payeePubkey`, `amount`, `paymentHash`, `hashAlgorithm === 'sha256'`, `rejectMpp: true`, remaining lifetime `>= minInvoiceRemainingSeconds`), and `BigInt(invoiceExpiresAtMs) === validated.expiresAtMs`.
  2. `ciphertext` (binary file): `ciphertextWithTag` (`ciphertext || 16-byte GCM authTag`).
  3. `preview` (binary file): non-empty EXIF-stripped watermarked preview matching `previewMimeType` (`image/jpeg | image/png | image/webp`).
- **Response (`201` created / `200` replaced):**
  ```json
  {
    "ok": true,
    "created": true,
    "autoLinkedPassCount": 1,
    "offer": {
      "id": "off_1001_a",
      "eventId": "evt_demo",
      "photographerId": "ph_1",
      "photoCode": "1001-a",
      "title": "Finish line sprint",
      "mimeType": "image/jpeg",
      "width": 1600,
      "height": 1067,
      "plaintextBytes": 245120,
      "ciphertextBytes": 245136,
      "ciphertextSha256": "...",
      "previewMimeType": "image/webp",
      "priceShannons": "100000000",
      "paymentHash": "0x...",
      "invoiceExpiresAtMs": 1797500000000,
      "status": "staged",
      "createdAtMs": 1797496400000,
      "updatedAtMs": 1797496400000
    }
  }
  ```

#### `POST /api/seller/offers/:offerId/repair` (`multipart/form-data`)
Re-uploads repaired ciphertext (encrypted using the **original `payment_preimage`** and a fresh IV + `derivationSecretHex`, preserving exact `paymentHash`) for an offer whose succeeded claim is in `delivery_status = 'needs_repair'`.
- **Parts:** `metadata` (strict JSON; same fields as `stage`, with `photoCode`, `priceShannons`, `invoiceRaw`, `invoiceExpiresAtMs` optional and optional `note`), `ciphertext` (required), `preview` (optional — keeps existing preview if omitted).
- Server verifies ownership, `(succeeded, needs_repair)` claim state, `paymentHash` equality, ciphertext integrity, and **test-decrypts against the stored sealed preimage BEFORE writing/committing** (`400 REPAIR_DECRYPTION_FAILED` if invalid). Publishes updated claim on SSE bus.
- **Response `200`:**
  ```json
  {
    "ok": true,
    "repaired": true,
    "offer": { /* OfferBaseDto */ },
    "claim": {
      "id": "clm_1",
      "payoutStatus": "succeeded",
      "deliveryStatus": "unlocked"
    }
  }
  ```

---

### 6.4 Sponsor Admin Console (`api/src/routes/admin.ts`)

All routes below (except `/api/admin/auth/login` and `/api/admin/auth/logout`) require the `bibdrop_admin_session` cookie. Every `POST`, `PATCH`, and `PUT` (except `/login`, which uses optional-origin check) requires a valid `Origin` or `Referer` header (`403 FORBIDDEN_ORIGIN`).

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/admin/auth/login` | `{ password }` (rate-limited 15/min/IP) | `200` `{ authenticated: true, label, expiresAtMs }` + sets `bibdrop_admin_session` (`Cache-Control: no-store`). |
| `POST` | `/api/admin/auth/logout` | Empty body (CSRF required) | `204` + clears `bibdrop_admin_session`. |
| `GET` | `/api/admin/auth/me` | — | `200` `{ authenticated: true, label, expiresAtMs }` (`Cache-Control: private, no-store`). |
| `GET` | `/api/admin/node` | — | `200` Live Sponsor Fiber node & channel summary + `reconciler` stats (see schema below; zero secrets/raw RPC). |
| `POST` | `/api/admin/reconcile` | Empty body | `200` `{ stats: ReconcilerStats }` (runs one reconciliation pass and wakes dispatcher). |
| `GET` | `/api/admin/events` | `?status=active\|paused\|closed` | `200` `{ events: EventAdminDto[] }`. |
| `POST` | `/api/admin/events` | `{ id?, slug?, name, description?, sponsorName, sponsorNote?, capShannons, priceShannons, maxFeeShannons?, maxFeeRate?, currency?, status?, note? }` | `201` `{ event: EventAdminDto }`. (`slug` auto-derived if omitted; `currency` must match `config.fiberCurrency`.) |
| `GET` | `/api/admin/events/:eventId` | — | `200` `{ event: EventAdminDto, summary: EventSummaryDto }`. |
| `PATCH` | `/api/admin/events/:eventId` | `{ name?, description?, sponsorName?, sponsorNote?, capShannons?, priceShannons?, maxFeeShannons?, maxFeeRate?, status?, note? }` | `200` `{ event: EventAdminDto }`. |
| `GET` | `/api/admin/events/:eventId/summary` | — | `200` `{ summary: EventSummaryDto }`. |
| `GET` | `/api/admin/events/:eventId/photographers` | — | `200` `{ photographers: PhotographerDto[] }` (never returns `apiKeyHash`). |
| `POST` | `/api/admin/events/:eventId/photographers` | `{ id?, displayName, fiberPubkey, apiKey? }` (`apiKey` optional 32–256 chars, else random 64-hex) | `201` `{ photographer: PhotographerDto, apiKey }` (`Cache-Control: no-store`; `apiKey` shown **once**). |
| `POST` | `/api/admin/photographers/:photographerId/revoke` | Empty body | `200` `{ photographer: PhotographerDto }`. |
| `POST` | `/api/admin/events/:eventId/passes/batch` | **Explicit mode:** `{ passes: [{ bibNumber, runnerLabel?, offerIds?, expiresInSeconds? }], defaultExpiresInSeconds?, autoLinkOffers? }` **or Range mode:** `{ startBib, count (1..2000), prefix?, padWidth?, runnerLabelPrefix?, expiresInSeconds?, autoLinkOffers? }` | `201` `{ passes: [{ id, bibNumber, runnerLabel, expiresAtMs, token, claimUrl }], linkedOfferCount }` (`Cache-Control: no-store`; `token` & `claimUrl` (`<PUBLIC_APP_URL>/claim#<token>`) shown **once**). |
| `GET` | `/api/admin/events/:eventId/passes` | `?page=&limit=\|pageSize=&search=&status=active\|claimed\|pending\|revoked\|expired` | `200` `{ items: PassAdminDto[], total, page, limit, totalPages }`. |
| `POST` | `/api/admin/passes/:passId/revoke` | Empty body | `200` `{ pass: PassAdminDto }`. |
| `POST` | `/api/admin/passes/:passId/reissue` | `{ expiresInSeconds? }` (optional) | `201` `{ pass: PassAdminDto, revokedPassId, copiedOfferCount, token, claimUrl }` (`Cache-Control: no-store`; shown **once**). |
| `PUT` | `/api/admin/passes/:passId/offers` | `{ offerIds: string[] }` (`<= 200`) | `200` `{ offers: OfferAdminDto[] }`. |
| `GET` | `/api/admin/events/:eventId/claims` | `?page=&limit=\|pageSize=&search=&payoutStatus=&deliveryStatus=` | `200` `{ items: ClaimAdminDto[], total, page, limit, totalPages }`. |
| `GET` | `/api/admin/events/:eventId/offers` | `?page=&limit=\|pageSize=&search=&status=&photographerId=` | `200` `{ items: OfferAdminDto[], total, page, limit, totalPages }` (includes `previewUrl: "/api/admin/offers/:id/preview"`). |
| `GET` | `/api/admin/offers/:offerId/preview` | — | `200` / `304` streams watermarked preview (`ETag`, `Cache-Control: private, max-age=300`). |
| `GET` | `/api/admin/events/:eventId/ledger` | `?page=&limit=\|pageSize=&type=\|entryType=&claimId=` | `200` `{ items: LedgerEntryDto[], total, page, limit, totalPages }`. |
| `GET` | `/api/admin/events/:eventId/ledger.csv` | — | `200` Streaming `text/csv; charset=utf-8` (`Content-Disposition: attachment; filename="ledger-<slug>.csv"`, `Cache-Control: private, no-store`). Columns: `id,event_id,claim_id,entry_type,delta_cap_shannons,delta_reserved_shannons,delta_spent_shannons,payment_hash,note,created_at_ms` (RFC-4180 + formula-injection neutralized; signed integer deltas unprefixed). |

#### `GET /api/admin/node` Response Shapes

When reachable:
```json
{
  "reachable": true,
  "network": "testnet",
  "currency": "Fibt",
  "version": "0.10.1",
  "pubkeyMasked": "02abcd...ef01",
  "peerCount": 1,
  "channelCount": 1,
  "readyChannelCount": 1,
  "pendingChannelCount": 0,
  "localBalanceShannons": "39900000000",
  "remoteBalanceShannons": "100000000",
  "offeredTlcBalanceShannons": "0",
  "reconciler": {
    "running": false,
    "lastRunAtMs": 1797500005000,
    "lastError": null,
    "totalRuns": 12,
    "totalRecovered": 0,
    "totalSettled": 3,
    "totalFailed": 0,
    "totalUnknown": 0
  }
}
```
When unreachable:
```json
{
  "reachable": false,
  "network": "testnet",
  "currency": "Fibt",
  "error": "Fiber node unreachable",
  "reconciler": { /* ReconcilerStats */ }
}
```

#### Key Admin DTO Shapes (`api/src/routes/helpers.ts`)

- **`EventAdminDto`:** `{ id, slug, name, description, sponsorName, sponsorNote, capShannons, reservedShannons, spentShannons, remainingShannons, priceShannons, maxFeeShannons, maxFeeRate, currency, status, createdAtMs, updatedAtMs }` (all `*_shannons` decimal strings).
- **`EventSummaryDto`:** `{ event: EventAdminDto, remainingShannons, photographers: { total, active, revoked }, passes: { total, revoked }, offers: { total, staged, claimed, expired, revoked, repairPending }, claims: { total, pending, dispatching, inflight, unknownOutcome, succeeded, failed, locked, unlocked, delivered, needsRepair }, claimsReservedSumShannons, claimsSpentSumShannons, ledgerCapSumShannons, ledgerReservedSumShannons, ledgerSpentSumShannons, reconciliationInvariantOk }`.
- **`PhotographerDto`:** `{ id, eventId, displayName, fiberPubkey, apiKeyPrefix, status, createdAtMs, updatedAtMs }`.
- **`PassAdminDto`:** `{ id, eventId, bibNumber, runnerLabel, expiresAtMs, revokedAtMs, createdAtMs, status, offerCount?, claimId?, claimPayoutStatus?, claimDeliveryStatus?, claimOfferId? }` (`offerCount`/`claim*` included on paginated `listPasses`).
- **`ClaimAdminDto`:** `{ id, eventId, passId, offerId, photographerId, paymentHash, paymentHashMasked, preimageMasked, priceShannons, reservedFeeShannons, reservedActiveShannons, actualFeeShannons, feeReconciled, payoutStatus, deliveryStatus, fiberFailedError, repairReason, dispatchAttempts, dispatchLeaseOwner, dispatchLeaseExpiresAtMs, downloadCount, createdAtMs, updatedAtMs, settledAtMs, firstDeliveredAtMs }`.
- **`LedgerEntryDto`:** `{ id, eventId, claimId, entryType, deltaCapShannons, deltaReservedShannons, deltaSpentShannons, paymentHash, note, createdAtMs }`.

---

## 7. Seller Gallery HTTP Routes (`seller/`, default `:4020`)

Implemented in `seller/src/gallery-server.ts`. Standalone stoppable service so the Seller UI can prove the photographer's server can go offline without breaking already-staged encrypted offers (only live invoice status polling degrades cleanly when the Seller node or gallery is stopped).

Error envelope: `{ "error": { "code": "...", "message": "..." } }`.

### 7.1 Public & Operator Auth

| Method | Path | Auth | Body / Notes | Response |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/gallery/health` | Public | Probes Seller Fiber `node_info` (3s timeout) | `200` `{ ok: true, service: "bibdrop-seller-gallery", live: true, nodeConnected, pubkeyMasked, uptimeMs }`. |
| `GET` | `/api/gallery/auth/me` | Public | Checks Bearer or `bibdrop_seller_session` | `200` `{ authenticated: false }` or `{ authenticated: true, authMethod: "cookie", expiresAtMs }` or `{ authenticated: true, authMethod: "bearer" }`. |
| `POST` | `/api/gallery/auth/login` | Public (optional-origin check; 20/min/IP) | `{ token: "<SELLER_ADMIN_TOKEN>" }` | `200` `{ authenticated: true, expiresAtMs }` + sets `bibdrop_seller_session` cookie. |
| `POST` | `/api/gallery/auth/logout` | Cookie (CSRF required unless valid Bearer) | Empty body | `200` `{ authenticated: false }` + clears `bibdrop_seller_session`. |

### 7.2 Protected Operator Endpoints (`bibdrop_seller_session` cookie OR `Authorization: Bearer <SELLER_ADMIN_TOKEN>`)

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/gallery/summary` | `?eventId=&refresh=0\|1\|true\|false` | `200` `{ totalOffers, stagedRemote, openCount, receivedCount, paidCount, cancelledCount, expiredCount, unknownCount, totalEarnedShannons, fiberReachable }`. Polls live Seller Fiber `get_invoice` (bounded concurrency 8, cached `INVOICE_CACHE_TTL_MS` default 2s, bypassed with `refresh=1`). |
| `GET` | `/api/gallery/offers` | `?eventId=&bibNumber=&search=&staged=true\|false&status=Open\|Received\|Paid\|Cancelled\|Expired\|Unknown&page=1&limit=24&refresh=0\|1\|true\|false` | `200` `{ items: GalleryOfferItem[], pagination: PaginationMeta, fiberReachable }`. Note: uses `@bibdrop/shared` `PaginationMeta` (`{ page, pageSize, total, totalPages, hasNextPage, hasPrevPage, nextCursor }`). |
| `GET` | `/api/gallery/offers/:offerId/preview` | — | `200` `image/webp` preview bytes (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`). `404` if missing. |
| `GET` | `/api/gallery/node` | — | `200` Live Seller Fiber node, channels, and peers (see below) or `{ connected: false, error: "Seller Fiber node is unreachable" }`. |
| `POST` | `/api/gallery/pack` | `multipart/form-data` (CSRF required for cookie auth): file field `file` (or `photo`) + text fields: `bibNumber` (required), `photoCode?`, `title?`, `offerId?`, `eventId?`, `photographerId?`, `priceShannons?` XOR `priceCkb?`, `expirySeconds?`, `stage?` (`true\|false\|1\|0`, default `true`), `overwrite?` (`true\|false\|1\|0`, default `false`). Auto-resolves `eventId`/`photographerId` via Sponsor `/api/seller/health` when `stage=true` and omitted. | `201` (created) / `200` (updated): `{ offer: SellerOfferPublic, created: boolean }`. |
| `POST` | `/api/gallery/offers/:offerId/repair` | Empty body (CSRF required for cookie auth). Re-encrypts local stripped master using unsealed original `payment_preimage` and uploads to Sponsor `/api/seller/offers/:offerId/repair`. | `200` `{ offer: SellerOfferPublic, previousCiphertextSha256 }`. |

#### Key Seller Gallery DTO Shapes

- **`SellerOfferPublic` / `GalleryOfferItem`:**
  ```json
  {
    "offerId": "off_1001_a",
    "eventId": "evt_1",
    "photographerId": "ph_1",
    "bibNumber": "1001",
    "photoCode": "1001-a",
    "title": "Finish line sprint",
    "mimeType": "image/jpeg",
    "width": 1200,
    "height": 800,
    "plaintextBytes": 81000,
    "ciphertextBytes": 81016,
    "ciphertextSha256": "...",
    "priceShannons": "100000000",
    "paymentHash": "0x...",
    "paymentHashMasked": "0x9f86d0...a1b2c3",
    "invoiceExpiresAtMs": 1797503600000,
    "previewUrl": "/api/gallery/offers/off_1001_a/preview",
    "stagedRemote": true,
    "stagedAtMs": 1797500000000,
    "createdAtMs": 1797500000000,
    "updatedAtMs": 1797500000000,
    "invoiceStatus": "Open"
  }
  ```
  *(`invoiceStatus` is present on `GalleryOfferItem` from `GET /api/gallery/offers`; `sealedPreimage`, `sourceRelPath`, and `previewRelPath` are strictly omitted.)*
- **`GET /api/gallery/node` (connected):**
  `{ connected: true, version, commitHash, pubkey, pubkeyMasked, nodeName, chainHash, addresses, channelCount, pendingChannelCount, readyChannelCount, peersCount, totalLocalBalanceShannons, totalRemoteBalanceShannons, channels: [{ channelId, peerPubkey, peerPubkeyMasked, isPublic, isAcceptor, isOneWay, enabled, stateName, isReady, localBalanceShannons, remoteBalanceShannons, offeredTlcBalanceShannons, receivedTlcBalanceShannons, pendingTlcsCount, createdAtMs }], peers: [{ pubkey, pubkeyMasked, address }] }`.
