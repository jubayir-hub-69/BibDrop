# BibDrop — Judge Testing Guide

> **CKBoost Mapping:** **Quest 3.3 (`Hosted demo (or interface) and testing instructions`)**  
> **Honest Architecture Note:** BibDrop contains **zero mocked or simulated payment modes** in production code (`api/src/`, `seller/src/`, `web/src/`). Because there is **no shared public Fiber LSP** for this hackathon, live Fiber `v0.10.1` testnet payments run on self-hosted Sponsor and Seller `fnn` nodes (either on our own server or locally via Option B below).

Choose the verification path that matches your available time:
- **Option A (~2 min):** Inspect the hosted product interface immediately.
- **Option B (~10–15 min):** Run the complete live CKB Pudge testnet flow locally from a clean checkout with two native Fiber `v0.10.1` nodes.
- **Option C (~1 min):** Run the full automated typecheck, build, crypto, scale, and invariant test suite offline (no faucet tokens required).

---

## Option A — Hosted Interface Quick Inspection (~2 Minutes)

- **Hosted URL (Public, No Auth Wall):** `https://bibdrop.vercel.app`
- **Source Repository (Public):** `https://github.com/jubayir-hub-69/BibDrop`
- **Deployment Mode (Honest Disclosure):** Static frontend interface hosted publicly on Vercel (`web/` root directory, Vite SPA with `web/vercel.json` security headers and `/api/*` passthrough exclusion). Because there is **no shared public Fiber LSP** for this hackathon, live CKB Pudge testnet Fiber settlements run via our two self-hosted native `fnn v0.10.1` nodes (shown live in the 90-second demo video and reproducible locally in Option B). Both the top service pills and the page footer dynamically probe `/api/health` and honestly report `API Offline (Connect Backend or Run Locally)` when no backend is attached.
- **Connecting a Live Self-Hosted Backend (VPS or Named Cloudflare Tunnel):** To attach a live self-hosted Sponsor API + `fnn` node while keeping `HttpOnly; SameSite=Lax` cookies first-party on `https://bibdrop.vercel.app`, add a reverse-proxy rewrite in `web/vercel.json` above the SPA fallback (`{ "source": "/api/:path*", "destination": "https://<your-sponsor-api-host>/api/:path*" }`) or set `VITE_SPONSOR_API_URL` / `VITE_SELLER_GALLERY_URL` in Vercel Project Settings.

What to inspect on the hosted interface:
1. **`/` (Overview):** Live service probes for Sponsor API (`/api/health`) and stoppable Seller Gallery (`/api/gallery/health`), 3-step protocol summary, and Light / System / Dark theme toggle in the header.
2. **`/claim` (Runner Portal):** Wallet-free pass redemption entry (accepts pasted `/claim#<token>` URLs, bare pass tokens, or camera QR scan). Opening a link with `#<token>` immediately scrubs the URL fragment via `history.replaceState` before exchanging it for an `HttpOnly` cookie.
3. **`/sponsor` (Sponsor Console):** Operator sign-in gate, hard `tCKB` budget cap meter (`Spent / Reserved / Available`), live Sponsor Fiber node & reconciler card, and 5 server-paginated tabs (`Claims` with separate `Payout Result` and `File Delivery` columns, `Passes & QR` with 1–2,000 batch minting & batched printable QR sheets, `Photographers & Offers`, `Repair Queue`, `Ledger & Audit` with CSV export).
4. **`/seller` (Seller Gallery):** Demonstrates graceful resilience when the photographer's local `:4020` service is stopped (**Photographer Gallery Offline** banner explaining that already-staged offers remain claimable via Fiber).

---

## Option B — Full Live CKB Pudge Testnet Verification (~10–15 Minutes)

Runs real Nervos Fiber `v0.10.1` nodes on **CKB Pudge testnet (`Fibt`, `sha256` invoices)** with zero Docker or WSL required (supports Windows `x64`, Linux `x64`/`arm64`, macOS `arm64`/`x64`; requires **Node.js `22+`**, tested on Node `24`).

> **PowerShell 5.1 Note:** Run commands one per line or separate with `;` (not `&&`). All Fiber binaries and databases stay inside `<repo>/.fiber-data/` and `<repo>/data/`.

### Step 1 — Clean Checkout, Build & Local Secrets

```powershell
npm ci
npm run build
npm run env:init
```

### Step 2 — Install, Setup & Start Two Native Fiber `v0.10.1` Nodes

```powershell
npm run fiber:install
npm run fiber:setup
npm run env:init
npm run fiber:start
npm run fiber:status
```

Verify `npm run fiber:status` prints:
- Both `SPONSOR` (`127.0.0.1:8227`) and `SELLER` (`127.0.0.1:8229`) online (`version=0.10.1`, `CKB testnet OK`, `decode round-trip: OK`).
- Both nodes connected as peers (`peers (1)`).

### Step 3 — Fund Both Testnet Addresses & Open Channel

1. Copy both `ckt1...` addresses from `npm run fiber:status` and claim Pudge testnet CKB at **[https://faucet.nervos.org/](https://faucet.nervos.org/)**:
   - **Sponsor address:** `>= 600 tCKB` recommended (`> 200 tCKB` strict minimum for default auto-accept: `100 tCKB` V2 reserve + `100 tCKB` net + tx fee).
   - **Seller address:** `>= 200 tCKB` recommended (`> 100 tCKB` strict minimum: Fiber `v0.10.1` V2 requires `100 tCKB` reserve + tx fee on the acceptor side too).
2. Confirm balances via `npm run fiber:status`, then open a direct channel and verify live preimage unlock (including Sponsor `fnn` restart persistence):

```powershell
npm run fiber:open-channel
npm run fiber:prove -- --verify-restart
```

Expected output: `Phase 1 Payment & Decryption Gate PASSED`, `sha256_match: true`, `invoice_status: Paid`, and `[restart] PASSED: get_payment status=Success`.

### Step 4 — Run the 1-Race / 3-Pass / 2-Payout / Gallery-Stopped Test

Generate 6 rights-cleared EXIF-tagged sample JPEGs (`bib 1001–1003`, 2 angles each):

```powershell
npm run photos:generate
```

Start the three services in separate terminals:

```powershell
# Terminal 1 — Sponsor API (:4000)
npm run dev:api

# Terminal 2 — Stoppable Seller Gallery (:4020)
npm run dev:seller

# Terminal 3 — Web UI (:5173)
npm run dev:web
```

Now verify each invariant in your browser:

1. **Create Event & Passes (`/sponsor`):**
   - Sign in using `SPONSOR_ADMIN_PASSWORD` from your generated `.env`.
   - Click **New Event**: Cap = **`2.002` `tCKB`**, Per-claim price = **`1` `tCKB`**, Max fee = **`0.001` `tCKB`**, Max fee rate = **`5`**.
   - Open **Photographers & Offers → Register Photographer**: enter the Seller `pubkey` (66 lowercase hex from `npm run fiber:status`) and paste your `.env` `SELLER_STAGING_API_KEY` into the optional API key field (or copy the generated key into `.env` and restart Terminal 2).
   - Open **Passes & QR → Generate Passes**: Range mode `startBib = 1001`, `count = 3`. Copy the 3 one-time `/claim#<token>` URLs (or export CSV).
2. **Stage Encrypted Offers (`/seller` or CLI):**
   - Run:
     ```powershell
     npm run seller:pack -- --dir data/sample-source --expiry 3600 --skip-existing
     ```
   - Open **`http://localhost:5173/seller`**, sign in with `SELLER_ADMIN_TOKEN` from `.env`, and confirm **`Open / Pending = 6`** and **`Paid Invoices = 0`**.
3. **Stop the Photographer Gallery (`:4020`):**
   - Press `Ctrl+C` in Terminal 2 (`dev:seller`).
   - Refresh `/seller` and verify the **Photographer Gallery Offline** banner appears cleanly.
4. **Runner #1 Claims & Unlocks (`bib 1001`) while Gallery is OFF:**
   - Open an incognito window and paste Pass #1's `/claim#<token>` URL.
   - Verify the browser address bar scrubs to `/claim` immediately (no token exposed).
   - Select `1001-a` and click **Claim**. Watch live SSE settle over Fiber (`Slot Reserved` → `Sponsor Paying Photographer` → `Payment Secret Verified & Photo Unlocked`).
   - Expand **Verified Fiber Settlement Receipt**: verify masked `payment_hash` and masked `payment_preimage` are shown (never raw secrets).
   - Click **Download Full-Resolution Photo**: verify the downloaded JPEG has no watermark and zero EXIF/GPS metadata.
5. **Refresh & Re-Download Free (Zero Double-Pay Proof):**
   - Hard-refresh (`F5`) `/claim` → verify **Repeat Visit Recovered** banner appears → click **Download Full-Resolution Photo Again** (`Download Count: 2×`).
   - Check `/sponsor` (or restart Terminal 2 and refresh `/seller`): confirm Sponsor `Spent = 1 tCKB`, `Reserved = 0 tCKB`, and Seller **`Paid Invoices = 1`**.
6. **Hard Cap Enforcement (Pass #2 wins, Pass #3 blocked):**
   - Click **Switch Pass / Sign Out**, redeem Pass #2 (`bib 1002`), claim `1002-a` → unlocks (`Spent = 2 tCKB`, `Paid Invoices = 2`).
   - Sign out and redeem Pass #3 (`bib 1003`) → verify **`Sponsor free photo budget is full`** banner blocks claiming (`409 CAP_REACHED`, zero payment sent).
   - In `/sponsor → Ledger & Audit`, confirm `reconciliationInvariantOk` is green and **Export Ledger CSV** downloads a valid double-entry ledger.

### Step 5 — Clean Teardown

Stop the three dev terminals (`Ctrl+C`), then stop both Fiber nodes cleanly:

```powershell
npm run fiber:stop
```

---

## Option C — Offline Automated Verification Suite (~1 Minute, No Faucet Needed)

Runs TypeScript typechecking, full production builds across all 4 workspaces (`@bibdrop/shared`, `@bibdrop/api`, `@bibdrop/seller`, `@bibdrop/web`), and the automated Vitest test suites:

```powershell
npm ci
npm run typecheck
npm run build
npm test
```

**What this proves offline (honest disclosure):**
- Exercises real SQLite WAL (`BEGIN IMMEDIATE`, `safeIntegers(true)`), real `BlobStore`, real `sharp` EXIF stripping & WebP watermarking, real HKDF-SHA256 / AES-256-GCM / length-prefixed AAD / `sealSecret`, real Fastify v5 HTTP routes, CSRF/cookie/rate-limit enforcement, `batchCreatePasses(2000)` (~18ms), concurrent cap races, crash/restart reconciliation, and zero-second-charge `needs_repair` recovery.
- Uses a deterministic loopback HTTP Fiber RPC test harness **strictly inside test files** so CI and offline reviewers do not need live testnet funds; zero mock or demo payment paths exist in production source code.

---

## Troubleshooting

- **Local HTTP proxy returning `503` on loopback RPC:** Set `$env:NO_PROXY = "127.0.0.1,localhost"` before starting services.
- **Channel open fails with insufficient balance:** Fiber `v0.10.1` V2 requires `100 tCKB` reserve on **both** Sponsor and Seller wallets plus funding tx fee; fund both `ckt1...` addresses via `https://faucet.nervos.org/`.
- **`fnn` process left running:** Always stop via `npm run fiber:stop` before restarting or deleting `.fiber-data/`.
