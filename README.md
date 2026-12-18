<p align="center">
  <img src="web/public/bibdrop-logo.png" width="76" height="76" alt="BibDrop logo" />
</p>

# BibDrop

**Sponsor-funded race photo delivery on Nervos Fiber Network: Fiber pays the photographer and releases the secret needed to unlock the selected photo. If the file needs repair after payment, the sponsor isn't charged again for that claim.**

[Live App](https://bibdrop.vercel.app) · [Demo Video](https://youtu.be/N1BLfgekecg) · [Live Protocol Docs](https://bibdrop.vercel.app/docs) · [System Design](docs/architecture/system-design.md) · [API Contract](docs/architecture/api-contract.md) · [Judge Testing Guide](docs/submission/judge-testing-guide.md)

| Surface | Details |
| :--- | :--- |
| **Demo Video (Live Testnet, 3:29, 1080p60)** | **[https://youtu.be/N1BLfgekecg](https://youtu.be/N1BLfgekecg)** — signed-out playable end-to-end CKB Pudge Testnet walkthrough (also playable inline inside [bibdrop.vercel.app/docs](https://bibdrop.vercel.app/docs#demo-video)) |
| **Hosted Live Application (Public 24/7)** | [https://bibdrop.vercel.app](https://bibdrop.vercel.app) — React frontend (`/`, `/claim`, `/sponsor`, `/seller`, `/docs`) proxying `/api/*` to our self-hosted Railway CKB Pudge Testnet stack (`Sponsor API + two native Fiber v0.10.1 nodes`); `/api/gallery/*` (`:4020`) stays intentionally offline to demonstrate live gallery-outage resilience |
| **Source Repository** | [https://github.com/jubayir-hub-69/BibDrop](https://github.com/jubayir-hub-69/BibDrop) |
| **Protocol & Network** | Native `nervosnetwork/fiber` **`v0.10.1`** (`Fibt`, `sha256` invoices, CKB Pudge Testnet, zero mocked payment paths in `src/`) |
| **Verification Suite** | `npm run clean` -> `npm run typecheck` -> `npm run build` -> `npm test`: **`131/131` passing** across 10 test suites (Node.js `22+`) |
| **License** | [Apache License 2.0](LICENSE) (`Apache-2.0`) |

---

## Live Demo Walkthrough

[![Watch the BibDrop Live CKB Pudge Testnet Walkthrough (3:29, 1080p60)](https://i.ytimg.com/vi/N1BLfgekecg/maxresdefault.jpg)](https://youtu.be/N1BLfgekecg)

*Click above to watch on YouTube ([https://youtu.be/N1BLfgekecg](https://youtu.be/N1BLfgekecg)), or play inline with chapter jump controls at **[bibdrop.vercel.app/docs#demo-video](https://bibdrop.vercel.app/docs#demo-video)**.*

---

## Product Summary & Three-Party Model

BibDrop lets local race sponsors fund runners' finish-line photos under a **sponsor-side budget cap** (enforced in the Sponsor API's SQLite WAL ledger, not an on-chain escrow) without forcing runners to install a wallet, hold crypto, or create an account. Photographers encrypt each full-resolution master with a key derived from a real Nervos Fiber `sha256` invoice preimage and stage only ciphertext plus a watermarked preview on the Sponsor API. When a runner scans their private bib QR pass, **Fiber pays the photographer and releases the secret needed to unlock the selected photo. If the file needs repair after payment, the sponsor isn't charged again for that claim.**

| Role | Portal | Workflow | Custody Boundary |
| :--- | :--- | :--- | :--- |
| **Runner** | `/claim` | Scans private `#<token>` QR, picks one finish-line shot, claims free, and downloads the unwatermarked master. Repeat visits recover the photo free. | Zero wallet, zero crypto UX; `#<token>` scrubbed immediately into an `HttpOnly` cookie. |
| **Race Sponsor** | `/sponsor` | Sets a sponsor-side `tCKB` event cap, registers photographers by Fiber pubkey, batch-mints 1–2,000 printable QR passes, and audits payout vs. delivery separately. | Holds encrypted blobs, sealed `derivation_secret`, and Sponsor `fnn` channel. Never receives `payment_preimage` or plaintext before settlement (`400 FORBIDDEN_FIELD`). |
| **Photographer** | `/seller` (`:4020`) + CLI | Strips EXIF/GPS locally via `sharp`, mints signed `sha256` Fiber invoices, stages ciphertext, and can stop `:4020` after staging while continuing to get paid. | Holds stripped local masters, sealed repair preimages, and Seller `fnn` node (`:8229`). |

> [!NOTE]
> **Key Payoff (Gallery Outage, Not Offline Payment):** Even if you **turn off the photographer's gallery server (`:4020`) completely** after staging, a runner can still redeem their pass, settle over Fiber, and unlock their full-resolution photo—then refresh the browser and re-download it for free while the photographer's `Paid` invoice count stays at `1`, and a third runner is cleanly blocked once a 2-photo sponsor-side budget cap (`2.002 tCKB`) is reached. The Sponsor API and both Fiber nodes stay online—this demonstrates resilience to a **gallery outage**, not an offline payment.

---

## Architecture & Protocol Diagrams

BibDrop splits cleanly into three runtime planes: a **Sponsor API** (`api/`, port `4000`, SQLite WAL + encrypted blob store), a **stoppable Seller Gallery & CLI** (`seller/`, port `4020`, local SQLite + stripped masters), and a **React Web Interface** (`web/`, port `5173`) serving `/`, `/claim`, `/sponsor`, `/seller`, and `/docs` alongside two self-hosted **Nervos Fiber `v0.10.1`** nodes (`Sponsor fnn :8227` <-> `Seller fnn :8229`).

### End-to-End Settlement & Decryption Flow

```mermaid
sequenceDiagram
    autonumber
    participant SGal as "Seller Gallery / CLI (:4020, stoppable)"
    participant SFnn as "Seller fnn v0.10.1 (:8229)"
    participant API as "Sponsor API + SQLite WAL (:4000)"
    participant SpFnn as "Sponsor fnn v0.10.1 (:8227)"
    participant Runner as "Runner Browser (/claim)"

    Note over SGal,SFnn: Stage Phase (Photographer Workstation)
    SGal->>SGal: Strip EXIF/GPS, build watermarked WebP preview
    SGal->>SFnn: new_invoice (Fibt, sha256, 32B payment_preimage)
    SFnn-->>SGal: Signed invoice_address + payment_hash
    SGal->>SGal: Encrypt master via HKDF-SHA256 + AES-256-GCM + AAD
    SGal->>API: POST /api/seller/offers/stage (ciphertext, preview, derivation_secret, invoice)
    Note right of SGal: payment_preimage NEVER leaves Seller before settlement
    API->>SpFnn: parse_invoice (verify signature, Fibt, sha256, payee, amount, expiry)
    API-->>SGal: 201 Staged + auto-linked to bib passes

    Note over SGal: Photographer can now stop Seller Gallery (:4020)

    Note over Runner,SFnn: Claim & Atomic Unlock Phase (Zero Wallet for Runner)
    Runner->>Runner: Open /claim#token and scrub hash via replaceState
    Runner->>API: POST /api/passes/session -> HttpOnly cookie
    Runner->>API: POST /api/claim (offerId)
    API->>API: BEGIN IMMEDIATE atomic cap check + ledger reserve
    API->>SpFnn: send_payment (invoice, max_fee_amount, max_fee_rate, max_parts 0x1)
    SpFnn->>SFnn: Fiber HTLC/TLC payment (payment_hash)
    SFnn-->>SpFnn: Fulfill TLC -> reveal payment_preimage
    SpFnn-->>API: get_payment -> Success + payment_preimage + actual fee
    API->>API: Verify SHA-256(preimage) == payment_hash, seal preimage, settle ledger
    API-->>Runner: SSE event claim (unlocked + masked receipt)
    Runner->>API: GET /api/claim/download -> unseal + AES-256-GCM decrypt
    API-->>Runner: Unwatermarked full-res photo (repeat downloads free)
```

### Decoupled Payout & Delivery State Machine

```mermaid
stateDiagram-v2
    state "payout_status (Fiber Settlement)" as Payout {
        [*] --> pending : "BEGIN IMMEDIATE reserve (price + max_fee)"
        pending --> dispatching : "Worker lease claimed"
        dispatching --> inflight : "send_payment admitted"
        dispatching --> unknown_outcome : "Transport timeout, crash, or expired lease not-found (reservation held)"
        inflight --> unknown_outcome : "Poll transport error or not-found (reservation held for operator review)"
        unknown_outcome --> inflight : "get_payment -> Created / Inflight"
        dispatching --> succeeded : "Preimage verified + single-shot fee refund"
        inflight --> succeeded : "Preimage verified + single-shot fee refund"
        unknown_outcome --> succeeded : "Recovered via get_payment(originalHash)"
        dispatching --> failed : "Synchronous non-duplicate RPC reject + get_payment not-found"
        inflight --> failed : "Confirmed Fiber Failed (reservation released)"
        unknown_outcome --> failed : "Confirmed Fiber Failed (reservation released)"
    }

    state "delivery_status (Encrypted Blob)" as Delivery {
        [*] --> locked
        locked --> unlocked : "payout_status = succeeded + test-decrypt OK"
        locked --> needs_repair : "Settled blob missing or GCM auth failed (0 second charge)"
        unlocked --> delivered : "Runner download recorded (repeat downloads free)"
        unlocked --> needs_repair : "Blob corruption detected on download"
        needs_repair --> unlocked : "Seller re-encrypts with original preimage (same payment_hash)"
    }
```

For full topology, secret custody matrices, cryptographic framing, and scaling internals, see [docs/architecture/system-design.md](docs/architecture/system-design.md).

---

## Why Fiber Network & CKB (and Honest Boundaries)

Traditional race-photo workflows force a bad trade-off: either the photographer hands over unencrypted masters upfront and chases invoices after race day, or runners hit a `$15–$30` checkout wall and abandon the gallery.

- **Where Fiber shines:** A Fiber `sha256` HTLC/TLC binds **instant per-photo settlement** directly to **key release** (while intentionally separating payment from file delivery so a damaged file enters repair with zero second charge). The Sponsor API cannot decrypt a single staged master until it pays the photographer's invoice; the photographer gets paid per verified unlock even during a **gallery outage** (with their Fiber node online); and the sponsor enforces a **sponsor-side budget cap** (`2.002 tCKB` for 2 x `1 tCKB` photos + `0.001 tCKB` max fee each) with zero over-spend.
- **Honest boundary (when bank transfer is better):** If one sponsor hires a single staff photographer on a flat day-rate buyout with no per-photo metering or multi-photographer split, a standard bank transfer plus a shared folder is simpler and needs zero channel liquidity. BibDrop's Fiber model pays off when **multiple independent photographers** stage photos under a **shared metered sponsor-side cap** and want immediate pay-on-unlock settlement without a trusted billing intermediary taking a 15–35% marketplace cut.
- **Why CKB + Fiber `v0.10.1`:** Fiber channels settle off-chain in sub-second hops with near-zero fees (`0` shannons on a direct channel), backed by CKB on-chain `FundingLock` / `CommitmentLock` security and native UDT support for future stablecoin payouts. Because **no shared public LSP exists for this hackathon** and Hosted LSP (`v0.11.0-rc1`) is devnet/testnet evaluation only, BibDrop runs stable **`v0.10.1`** nodes directly with zero hidden central relay.

---

## Verified CKB Pudge Testnet Proof

All end-to-end payment, preimage recovery, restart-persistence, gallery-outage, and ciphertext-repair flows were executed live on **CKB Pudge Testnet** using two native **`fnn v0.10.1`** nodes (`Sponsor :8227` <-> `Seller :8229`):

| Proof Artifact | Verified On-Chain / Live Testnet Value |
| :--- | :--- |
| **Sponsor Faucet Funding TX** (`10,000 tCKB`, block `0x16545e6`) | [`0x09384272...1ee5f299`](https://testnet.explorer.nervos.org/transaction/0x09384272ad1fc57d80a173bf35fb4ec422192d1b7d3e0d47f155d7811ee5f299) (`committed`) |
| **Seller Faucet Funding TX** (`10,000 tCKB`, block `0x16545ea`) | [`0x3ef1b277...0b97a0`](https://testnet.explorer.nervos.org/transaction/0x3ef1b277617aee7f920b535f276753c8dfc5f1ad9cd3ce4f65a54347ad0b97a0) (`committed`) |
| **Fiber Channel Funding TX** (`500 tCKB`, block `0x1654601`, `public: false`) | [`0x2c4fb674...6c02fd5e`](https://testnet.explorer.nervos.org/transaction/0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e) (`committed`) |
| **Channel ID (`ChannelReady`, `enabled: true`)** | `0x051cb6d1cf9d7c444599d8fce244b607d6a58db9300c83f92716e140ad0a08c5` |
| **Channel Outpoint** | `0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e00000000` |
| **Sponsor / Seller Node Pubkeys (masked)** | `03da69...3cfa41` <-> `03a972...8fa8ca` (`100 tCKB` V2 reserve per side -> `400/0 tCKB` initial spendable) |
| **Gate #1 — `npm run fiber:prove -- --verify-restart`** | `1 tCKB` `Fibt` `sha256` invoice (`0xafb6226e...f63f3ce1`), fee `0` shannons, `sha256_match: true`, Seller `get_invoice: Paid`, Sponsor `fnn.exe` stopped & restarted -> `get_payment` still returned `Success` + `payment_preimage` (`0x2694db...123cb8`) -> re-decrypted cleanly (`400/0 -> 399/1 tCKB`). |
| **Gate #2 — Live Cross-Service Smoke (`api` + `seller` + `fnn`)** | Packed `632 B`-EXIF sample photo -> stopped Seller Gallery (`:4020`) -> Runner settled in `270 ms` (`0x97473d...b3fa3a`), decrypted EXIF-free JPEG twice (`downloadCount=2`, `Paid=1`, `399/1 -> 398/2 tCKB`). |
| **Gate #3 — `npx tsx scripts/live-e2e-testnet.ts` (3-Pass / 2-Payout / Repair)** | Staged 6 real `Fibt` invoices -> stopped `:4020` -> Pass #1 settled in `213 ms` (`0x827ae7...5c3d8a`, 2 free downloads, angle B `409`), Pass #2 settled in `214 ms` (`0x84b335...350cd1`), Pass #3 blocked `409 CAP_REACHED` (`0` Fiber session), disk corruption `503 DELIVERY_NEEDS_REPAIR` -> seller repair `200` (`0` second charge) -> channel `398/2 -> 396/4 tCKB` (`reconciliationInvariantOk=true`). |
| **Gate #4 — Live Browser E2E (`http://127.0.0.1:5173`, Mobile + Desktop)** | Redeemed `#<token>` on Mobile `390x844` (URL scrubbed to `/claim`), live SSE unlock (`0x77439d...d21a70` / `0x1321b9...5e00f6`), downloaded `bib-1001-1001-a.jpg` (`79,137 B`), reloaded into `Repeat Visit Recovered`, `/seller` confirmed `Paid Invoices: 1`, channel `396/4 -> 395/5 tCKB`. |
| **Gate #5 — Live 24/7 Hosted Stack (`https://bibdrop.vercel.app`)** | Separate self-hosted Railway container running two native `fnn v0.10.1` nodes (`500 tCKB` Pudge private channel, `ChannelReady 1/1`, `400 tCKB` initial outbound) + Sponsor API behind Vercel `/api/*` rewrite (`Seller Gallery :4020` intentionally offline). Verified two live runner claims directly on `https://bibdrop.vercel.app/claim`: `Bib #1001` (`0x660db2...194101` / `0xe6acff...93706b`, `80,686 B` JPEG, `2x` downloads = `1` payout) & `Bib #1002` (`0x459c5d...b92bf4` / `0x78af54...c378af`, `81,262 B` JPEG, `2x` downloads = `1` payout); live channel updated `400/0 -> 398/2 tCKB`, `reconciliationInvariantOk=true`. |

> [!NOTE]
> **Direct CKB Testnet RPC Verification:** If the CKB Explorer UI transiently displays `Untracked` during initial fetch or indexer lag, you can verify `status: "committed"` directly against the public CKB Testnet RPC (`https://testnet.ckb.dev/`):
>
> ```sh
> curl -s -X POST https://testnet.ckb.dev/ -H "Content-Type: application/json" -d '{"id":1,"jsonrpc":"2.0","method":"get_transaction","params":["0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e"]}'
> ```

---

## Security & Ledger Invariants

| Area | Implemented Guarantee |
| :--- | :--- |
| **Atomic Budget & Double-Entry Ledger** | Every reservation, settlement, fee refund, release, and cap change runs inside SQLite WAL (`synchronous = FULL`, `busy_timeout = 5000`) under `BEGIN IMMEDIATE`, appending rows to `ledger_entries` with `CHECK (reserved_shannons + spent_shannons <= cap_shannons)` and continuous `reconciliationInvariantOk` verification. |
| **Exact `bigint` Shannons** | `1 tCKB = 100,000,000` shannons. Zero floating-point money math: `better-sqlite3` `.defaultSafeIntegers(true)` for DB rows, canonical base-10 integer strings over HTTP JSON, and strict `0x`-prefixed hex quantities over Fiber JSON-RPC. |
| **Cryptographic Key Binding** | Offer key = `HKDF-SHA256(ikm = payment_preimage || derivation_secret, salt = SHA-256(lenPrefixed("bibdrop:v1:hkdf-salt", eventId, offerId)), info = lenPrefixed("bibdrop:v1:offer-key", eventId, offerId))`. Encrypted with `AES-256-GCM` (12-byte random IV, 16-byte tag) using injective uint32 length-prefixed AAD (`bibdrop:v1:aad`, `eventId`, `offerId`, `photographerId`, `priceShannons`). |
| **Preimage Confidentiality & At-Rest Sealing** | `POST /api/seller/offers/stage` strictly rejects any preimage/plaintext field (`400 FORBIDDEN_FIELD`). Recovered preimages (`claim:<id>`), derivation secrets (`offer:<id>`), and seller repair preimages (`seller-offer:<id>`) are sealed at rest with AES-256-GCM (`sealSecret`) and masked in all API responses and logs. |
| **Strict Invoice Validation** | `validateStagedInvoice` compensates for Fiber `v0.10.1` `parse_invoice` allowing unsigned invoices: rejects `signature === null`, enforces `Fibt`, `hash_algorithm === "sha256"`, exact payee pubkey, exact amount, bounded expiry (`>= MIN_INVOICE_REMAINING_SECONDS`), no unexpected UDT script, and single-part (`rejectMpp: true`). |
| **Crash & Timeout Recovery** | `payment_hash` is persisted before calling `send_payment`. Ambiguous transport timeouts, restarts, or expired dispatch leases where Fiber reports `not found` transition claims to `unknown_outcome` (holding the sponsor-side reservation for operator review) and reconcile exclusively via `get_payment(originalPaymentHash)`—which hydrates `payment_preimage` from RocksDB even across `fnn` restarts—preventing both double payment and premature budget release. Reservations release only on definitive Fiber failure. |
| **Zero-Second-Charge Repair** | `payout_status` and `delivery_status` are decoupled. If a settled blob fails SHA-256 or GCM authentication, `delivery_status` becomes `needs_repair` (`503 DELIVERY_NEEDS_REPAIR`) while `payout_status` stays `succeeded`. The photographer re-encrypts the local stripped master using the sealed original `payment_preimage` (same `payment_hash`), and the Sponsor API test-decrypts before committing—zero second payment. |
| **EXIF / GPS Privacy Stripping** | `sharp` bakes EXIF orientation (`.rotate().toColorspace('srgb')`) and strips EXIF, GPS, IPTC, XMP, and ICC metadata from both the encrypted master and the diagonal `BIBDROP PREVIEW` WebP watermark preview. |
| **Web Auth, CSRF & Rate Limits** | Runner pass links use `#<token>` URL fragments scrubbed immediately via `history.replaceState` before exchanging for `HttpOnly`, `SameSite=Lax` cookies (`bibdrop_pass_session`, `bibdrop_admin_session`, `bibdrop_seller_session`). Explicit CORS allowlists (wildcard `*` rejected), `Origin`/`Referer` CSRF checks on cookie mutations, memory-bounded rate limiters, and RFC-4180 formula-neutralized CSV exports. |
| **1–2,000+ Runner Scale** | Single-tx `batchCreatePasses(2000)` (`~18.6 ms` in SQLite WAL) with O(N+M) bib-prefix auto-linking, composite indexes, `MAX_CONCURRENT_PAYMENTS` (default `6`, bounded `<= 64`, well under Fiber's `MAX_TLC_NUMBER_IN_FLIGHT = 125`), server-paginated tables, batched QR print sheets (12/24/48 per sheet), and keyset-chunked CSV streaming. |

---

## Clean-Checkout Quickstart (Real CKB Pudge Testnet)

> [!IMPORTANT]
> **Windows PowerShell 5.1:** Run commands one per line or join with `;` (not `&&`). All Fiber binaries and node data stay strictly inside `<repo>/.fiber-data/` (gitignored), keeping `$HOME` and system drives clean.

### Prerequisites

- **Node.js `22+`** (verified on Node `24.15.0` / npm `11.12.1`)
- **Platform supported by `npm run fiber:install`:** Windows `x64` (native `fnn.exe`, no WSL/Docker needed), Linux `x64`/`arm64`, or macOS `arm64`/`x64`
- **CKB Pudge testnet funds** from the official faucet: [https://faucet.nervos.org/](https://faucet.nervos.org/)

### 1. Install Dependencies, Build & Initialize `.env`

```powershell
npm ci
npm run build
npm run env:init
```

`npm run env:init` creates `.env` (UTF-8 without BOM) from [.env.example](.env.example) and generates random secrets for `SPONSOR_SESSION_SECRET`, `SPONSOR_SEAL_KEY`, `SELLER_SEAL_KEY`, `SELLER_STAGING_API_KEY`, `SELLER_ADMIN_TOKEN`, and `SPONSOR_ADMIN_PASSWORD` without printing values to stdout.

### 2. Install, Configure & Start Local Fiber `v0.10.1` Nodes

```powershell
npm run fiber:install
npm run fiber:setup
npm run env:init
npm run fiber:start
npm run fiber:status
```

- `npm run fiber:install` downloads the pinned official `nervosnetwork/fiber` `v0.10.1` archive, verifies exact byte size and SHA-256 digest, and extracts `fnn`, `fnn-cli`, and `config/testnet/config.yml` into `.fiber-data/bin/`.
- `npm run fiber:setup` creates isolated `.fiber-data/sponsor` (`RPC 127.0.0.1:8227`, `P2P :8228`) and `.fiber-data/seller` (`RPC 127.0.0.1:8229`, `P2P :8226`) configs and fresh secp256k1 keys. Re-running `npm run env:init` syncs the generated node keystore passwords into `.env`.
- `npm run fiber:start` boots both nodes on CKB Pudge testnet and connects them as peers.
- `npm run fiber:status` prints each node's verified Bech32m `ckt1...` funding address, pubkey, on-chain balance, peers, and channels.

### 3. Fund Both Testnet Addresses & Open a Direct Channel

Fiber `v0.10.1` (`ChannelFeatures::V2`) locks `100 tCKB` of reserved capacity on **both** opener and acceptor sides, and default auto-accept requires `>= 100 tCKB` net (`>= 200 tCKB` gross) from the opener.

1. Copy both `ckt1...` addresses from `npm run fiber:status` and fund them at [https://faucet.nervos.org/](https://faucet.nervos.org/):
   - **Sponsor:** minimum `> 200 tCKB`, recommended **`600–1000 tCKB`** (for a `500 tCKB` channel + change cell headroom).
   - **Seller:** minimum `> 100 tCKB`, recommended **`200+ tCKB`** (required for V2 reserve + tx fee).
2. Confirm balances with `npm run fiber:status`, then open the channel and run the live payment + preimage decryption proof:

```powershell
npm run fiber:open-channel
npm run fiber:prove
```

Optional restart-persistence proof (restarts Sponsor `fnn` and confirms `get_payment` still returns `payment_preimage` and decrypts cleanly):

```powershell
npm run fiber:prove -- --verify-restart
```

### 4. Generate Sample Photos & Run the Full Application

Generate 6 rights-cleared procedural finish-line JPEGs (bibs `1001–1003`, 2 angles each, with dummy EXIF/GPS tags to prove stripping) into `data/sample-source/`:

```powershell
npm run photos:generate
```

Open three terminals and start the Sponsor API (`:4000`), Seller Gallery (`:4020`), and Web UI (`:5173`):

```powershell
# Terminal 1 — Sponsor API (http://127.0.0.1:4000)
npm run dev:api

# Terminal 2 — Stoppable Seller Gallery (http://127.0.0.1:4020)
npm run dev:seller

# Terminal 3 — Web Interface (http://localhost:5173)
npm run dev:web
```

*(For a single-command seeded full-stack launch booting both `fnn` nodes, Sponsor API, Seller Gallery, Vite UI, and 6 fresh 1-hour testnet invoices in one terminal, run `npx tsx scripts/live-demo-stack.ts --seed`. To run the automated 3-pass / 2-payout / gallery-stopped / repair proof against your live `ChannelReady` testnet channel, run `npx tsx scripts/live-e2e-testnet.ts`. For compiled production processes instead of watch mode, run `npm run start:api` and `npm run start:seller` after `npm run build`.)*

Quick end-to-end walkthrough in the browser:
1. Open **`http://localhost:5173/sponsor`**, sign in with `SPONSOR_ADMIN_PASSWORD` from `.env`, create an event (e.g., cap `2.002 tCKB`, price `1 tCKB`, max fee `0.001 tCKB`), register the Seller's 66-hex `pubkey` from `npm run fiber:status` using `SELLER_STAGING_API_KEY` from `.env` (or copy the generated key into `.env` and restart `dev:seller`), and mint passes for bibs `1001–1003`.
2. Stage photos either via **`http://localhost:5173/seller`** (sign in with `SELLER_ADMIN_TOKEN` from `.env`) or in batch via the CLI:
   ```powershell
   npm run seller:pack -- --dir data/sample-source --skip-existing
   ```
3. **Stop Terminal 2 (`dev:seller`)** with `Ctrl+C`, open **`/seller`** to verify the graceful offline banner, then open Pass #1's `/claim#<token>` link to watch real Fiber settlement unlock and decrypt the full-resolution photo.

### 5. Stop Nodes & Run Full Verification Suite

```powershell
npm run fiber:stop
npm run clean
npm run typecheck
npm run build
npm test
```

---

## Honest Scope & Non-Goals

Per hackathon rules on honest disclosure:

| Category | Details |
| :--- | :--- |
| **Works Live Today** | Real two-node Nervos Fiber `v0.10.1` CKB Pudge testnet channels, `sha256` `Fibt` invoice generation/validation, live `send_payment` / `get_payment` preimage recovery (surviving `fnn` restarts), HKDF-SHA256 + AES-256-GCM + length-prefixed AAD encryption/decryption, EXIF/GPS stripping, atomic SQLite WAL reservations & double-entry CSV ledger, SSE live claim updates, zero-second-charge ciphertext repair, stoppable Seller Gallery (`:4020`), printable batched QR pass sheets, Light/Dark/System UI, and `/docs` interactive protocol architecture view. **Zero mocked or fake payment paths exist in `api/src/`, `seller/src/`, or `web/src/`.** |
| **Self-Hosted Node Architecture** | Because there is **no shared public Fiber LSP** for this hackathon, live Fiber settlement runs on our own two self-hosted `fnn v0.10.1` nodes—deployed 24/7 on Railway behind `https://bibdrop.vercel.app` (`/api/*` proxy) and reproducible locally via the Quickstart above. On the hosted deployment, `Seller Gallery (:4020)` is kept intentionally offline (`404` on `/api/gallery/*`) to demonstrate live gallery-outage resilience; if the backend container is ever paused or self-hosted without a backend, the UI honestly reports `Sponsor API: Offline` in both the header and footer. |
| **Test-Only Stubs** | Automated unit/integration tests (`api/test/`, `seller/test/`, `tests/`) use deterministic loopback HTTP Fiber RPC test harnesses strictly inside test files so `npm test` runs offline in seconds without requiring faucet funds. Production code contains no mock/demo toggle. |
| **Explicitly Out of Scope** | Facial recognition / automated OCR bib tagging (manual bib codes avoid biometric privacy/GDPR scope), CKB mainnet deployment or real funds, Hosted LSP (`v0.11.0-rc1` is devnet/testnet only), browser WASM Fiber node (`@nervosnetwork/fiber-js`), and custom on-chain CKB escrow smart contracts (Fiber HTLC preimage release eliminates the need for an on-chain escrow contract). |

---

## Repository Map & Documentation

```text
BibDrop/
├── packages/shared/       # HKDF-SHA256, AES-256-GCM, AAD, sealSecret, bigint shannons, Bech32m CKB addresses
├── api/                   # Sponsor API (Fastify v5, SQLite WAL repo, Fiber v0.10.1 JSON-RPC, dispatcher, reconciler, SSE)
├── seller/                # Stoppable Seller Gallery (:4020), sharp EXIF-strip/watermark packer, CLI, repair workflow
├── web/                   # React 19 + Vite 8 UI (/claim, /sponsor, /seller, /docs, printable QR sheets, Light/Dark/System)
├── db/schema.sql          # SQLite WAL schema v1 + composite scale indexes
├── scripts/               # env:init, Fiber v0.10.1 install/setup/start/stop/status/open-channel/prove, Railway entrypoint, live E2E & stack
├── tests/                 # 2,000-runner scale, concurrency, crash-recovery & zero-mock hygiene tests
├── Dockerfile             # Single-container 24/7 Railway build (two native Fiber v0.10.1 nodes + Sponsor API + SQLite WAL)
├── railway.json           # Railway Dockerfile build & /api/health check configuration
├── LICENSE                # Apache License 2.0
├── docs/
│   ├── architecture/
│   │   ├── system-design.md               # Deep architecture, trust boundaries, state machines & scaling
│   │   ├── api-contract.md                # HTTP routes, cookies, CSRF, DTOs, SSE & error codes
│   │   └── fiber-v0.10.1-rpc-contract.md  # Verified Fiber v0.10.1 JSON-RPC wire spec & Windows runtime notes
│   └── submission/
│       ├── demo-script-90s.md             # Shot-by-shot 90s walkthrough & pre-filming checklist
│       ├── judge-testing-guide.md         # Step-by-step judge testing instructions (hosted + local testnet)
│       └── ckboost-draft-notes.md         # Structured Quest 2 & Quest 3 submission dossier
└── web/vercel.json                        # Vercel first-party /api/* Railway rewrite, SPA fallback & security headers
```

- **Architecture & System Design:** [docs/architecture/system-design.md](docs/architecture/system-design.md)
- **HTTP & Storage Contract:** [docs/architecture/api-contract.md](docs/architecture/api-contract.md)
- **Fiber `v0.10.1` RPC Contract:** [docs/architecture/fiber-v0.10.1-rpc-contract.md](docs/architecture/fiber-v0.10.1-rpc-contract.md)
- **Judge Testing Guide:** [docs/submission/judge-testing-guide.md](docs/submission/judge-testing-guide.md)
- **90-Second Demo Script:** [docs/submission/demo-script-90s.md](docs/submission/demo-script-90s.md)
- **CKBoost Submission Dossier:** [docs/submission/ckboost-draft-notes.md](docs/submission/ckboost-draft-notes.md)

---

## License

Copyright 2026 BibDrop (`jubayir-hub-69`). Licensed under the **[Apache License, Version 2.0](LICENSE)**.

---

*Built from scratch for **Show Me the Use Case: Fiber Network Product Hackathon** (submission deadline: `Friday, 18 December 2026, 23:59 UTC` / `Saturday, 19 December 2026, 05:59 AM BST`).*
