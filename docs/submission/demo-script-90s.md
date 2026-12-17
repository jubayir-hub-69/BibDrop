# BibDrop — 90-Second Demo Video Script & Filming Checklist

> **Target Length:** `90 seconds` (tight, zero filler, single continuous narrative)  
> **CKBoost Mapping:** **Quest 3.2 (`Demo video`)** — host externally (YouTube Unlisted, Loom, or public file-sharing link) and paste the openable URL into CKBoost. **Never upload video files directly into CKBoost.**

---

## 1. Pre-Filming Checklist (10 Minutes Before Recording)

### Infrastructure & Fresh Testnet State
- [ ] **Both Fiber `v0.10.1` nodes online on CKB Pudge testnet with a `ChannelReady` channel:**
  ```powershell
  npm run fiber:start
  npm run fiber:status
  ```
  Confirm Sponsor has `>= 10 tCKB` outbound `local_balance` on the direct channel to Seller.
- [ ] **Fresh sample photos generated** (`data/sample-source/`, bibs `1001–1003`, 2 angles each, embedded dummy EXIF/GPS):
  ```powershell
  npm run photos:generate
  ```
- [ ] **Clean database & freshly created race event:**
  - Event Name: `City 10K 2026` (or `BibDrop 5K Finish Line`)
  - Sponsor Cap: **`2.002 tCKB`** (`200,200,000` shannons = 2 claims × (`1 tCKB` + `0.001 tCKB` max fee))
  - Per-Photo Price: **`1 tCKB`** (`100,000,000` shannons)
  - Max Routing Fee: **`0.001 tCKB`** (`100,000` shannons), `max_fee_rate = 5` (`0.5%`)
  - Registered Seller pubkey matches `npm run fiber:status` (`SELLER_STAGING_API_KEY` synced in `.env`).
  - **3 fresh runner passes minted** (`bib 1001`, `1002`, `1003`) — save the 3 `/claim#<token>` URLs off-screen (e.g., in a scratch notepad on a second monitor or clipboard manager) so raw pass tokens never sit in view unnecessarily.
- [ ] **Fresh 1-hour (`3600s`) real `Fibt` invoices staged right before recording:**
  ```powershell
  npm run seller:pack -- --dir data/sample-source --expiry 3600 --skip-existing
  ```
  Verify `Open / Pending = 6` and `Paid Invoices = 0` on `/seller` before pressing record so zero invoices expire mid-take.

### Screen, Theme & Security Hygiene
- [ ] **Resolution & Zoom:** Record at `1920×1080` (`100%`–`110%` browser zoom so `tCKB` figures, masked hashes, and status pills stay razor-sharp).
- [ ] **Browser Profiles:**
  - **Window A (Operator):** Signed into `/sponsor` (Tab 1) and `/seller` (Tab 2), plus `/` Overview (Tab 3).
  - **Window B (Runner — Incognito/Private):** Clean window with zero admin cookies, ready to paste Pass #1, Pass #2, and Pass #3 `/claim#<token>` URLs.
- [ ] **Terminal Window (Small bottom-right or side split):** Shows only `npm run dev:seller` (so you can visibly hit `Ctrl+C` at `0:28` and restart at `1:00`). **Never display `.env`, raw passwords, `SPONSOR_SEAL_KEY`, or `ckb/key` on screen.**
- [ ] **Light / Dark Theme Note:** Pick one crisp primary theme for the whole recording (Light mode tends to compress cleanly on YouTube; Dark mode highlights the emerald live-pulse dots). Optionally click the top-right `ThemeToggle` (`Light / System / Dark`) once during the intro (`0:06`) for 1 second to demonstrate theme parity without breaking flow.
- [ ] **Clear Downloads Bar / Folder:** Empty the demo downloads folder so the freshly downloaded `bib-1001-1001-a.jpg` stands out cleanly.

---

## 2. Shot-by-Shot 90-Second Script

| Time | On-Screen Action | Visual Proof to Highlight | Spoken Narration (Read Naturally in Your Own Voice) |
| :--- | :--- | :--- | :--- |
| **0:00 – 0:10** | Start on **`/` (Overview)** showing both green service pills (`Sponsor API: Online`, `Seller Gallery: Online · Fiber Connected`). *(Optional 1s theme toggle flash.)* | Live service probes; crisp problem framing. | *"At local road races, sponsors want to gift runners their finish-line photos, but photographers won't hand over unencrypted masters before getting paid—and runners abandon paid checkout walls. BibDrop solves this with Nervos Fiber Network: zero wallets for runners, instant pay-on-unlock for photographers."* |
| **0:10 – 0:22** | Switch to **`/sponsor` (Sponsor Console)**. Hover over the **Budget & Cap** card and **Sponsor Fiber Node** card, then click **Passes & QR** briefly. | Cap = `2.002 tCKB` (`1 tCKB` price + `0.001 tCKB` max fee); `ChannelReady 1/1` on `testnet · v0.10.1`; `reconciliationInvariantOk` badge; 3 passes (`1001–1003`). | *"Here in the Sponsor Console, our race sponsor sets a sponsor-side budget cap of `2.002 tCKB`—enough for exactly two `1 tCKB` photos plus a `0.001 tCKB` fee buffer—backed by a live local Fiber `v0.10.1` testnet channel."* |
| **0:22 – 0:34** | Switch to **`/seller` (Seller Photo Gallery)** showing `Paid Invoices: 0`, `Open / Pending: 6` (6 EXIF-stripped, AES-256-GCM encrypted offers). **Bring terminal forward and press `Ctrl+C` to stop `dev:seller` (`:4020`).** Show `/seller` switch immediately to **Photographer Gallery Offline**. | **Gallery Outage Proof:** Port `:4020` dead (both Fiber nodes stay online); banner explains *"Already-staged photos remain claimable & unlockable via Fiber."* | *"The photographer already stripped EXIF, encrypted six masters under real `sha256` Fiber invoices, and staged only ciphertext and watermarked previews—keeping every payment preimage secret. Now I'll turn the photographer's gallery server off to test a gallery outage while the Fiber nodes stay online."* |
| **0:34 – 0:54** | Switch to **Incognito Browser (Runner #1)**. Paste Pass #1's `/claim#<token>` link and press Enter. Point briefly to the clean `/claim` address bar (hash scrubbed). Select **`1001-a`** and click **Claim**. Watch live SSE stepper finish (`Slot Reserved` → `Sponsor Paying Photographer` → `Payment Secret Verified & Photo Unlocked`). Expand **Verified Fiber Settlement Receipt** and click **Download Full-Resolution Photo**. | **Wallet-Free + Live Preimage Unlock:** Address bar scrubbed to `/claim`; masked `payment_hash` & masked `payment_preimage` visible; unwatermarked full-res JPEG downloads & renders. | *"As Runner 1001, I scan my bib QR—notice the URL token is scrubbed immediately into an `HttpOnly` cookie, with zero wallet setup. I pick my finish-line shot. The Sponsor API reserves budget atomically and pays the photographer's Fiber node; the revealed HTLC preimage decrypts my full-resolution master immediately."* |
| **0:54 – 1:06** | Press **`F5` (Hard Refresh)** on `/claim` → point to **Repeat Visit Recovered** banner → click **Download Full-Resolution Photo Again** (`Download Count: 2×`). Restart `dev:seller` in terminal and click **Refresh Live Invoices** on `/seller` (or show `/sponsor` Spent = `1 tCKB`). | **Zero Double-Pay Proof:** Runner downloads `2×` for free while Seller shows **`Paid Invoices: 1`** (`1 tCKB` earned) and Sponsor spent stays `1 tCKB`. | *"If I refresh the page and re-download, it's instant and free—my download count hits two, while the photographer's live Fiber node confirms `Paid Invoices` stayed at exactly one."* |
| **1:06 – 1:18** | In Incognito, click **Switch Pass / Sign Out**, open Pass #2 (`bib 1002`), claim `1002-a` → unlocks cleanly (`2 tCKB` spent, cap now full). Sign out, open Pass #3 (`bib 1003`) → show **`Sponsor free photo budget is full`** banner (cannot claim; zero payment sent). Quickly flash `/sponsor` **Claims** tab showing separate `Payout Result` & `File Delivery` columns and `2 / 2.002 tCKB` spent. | **Hard Cap Enforcement:** Pass #2 settles (`Paid: 2`); Pass #3 blocked (`409 CAP_REACHED`, zero spend); ledger reconciliation invariant OK. | *"Runner 1002 claims the second and final sponsored slot. When Runner 1003 opens their pass, the atomic SQLite ledger enforces the sponsor cap before touching Fiber—blocking a third payout cleanly with zero overspend."* |
| **1:18 – 1:30** | Briefly show `/sponsor` **Ledger & Audit** tab (or Overview `/` card). Deliver crisp honest closing disclosure. | Transparent live testnet vs. hosted architecture disclosure. | *"Everything you just saw settled live between two self-hosted Fiber `v0.10.1` nodes on CKB Pudge testnet—there's no mocked payment mode in the app. Because there's no shared public hackathon LSP, live Fiber nodes run locally as shown alongside our hosted interface. Face recognition and mainnet are intentionally out of scope. Thanks for watching BibDrop."* |

---

## 3. Post-Recording QA (Before Pasting Link into CKBoost Quest 3.2)

- [ ] **Duration check:** `75–105 seconds` (aim right around `90s`; trim long pauses during channel/page transitions, but **never cut across the actual Fiber settlement stepper** so judges see real live latency).
- [ ] **Secrets check:** Scrub through the recording frame-by-frame to confirm zero `.env` contents, raw `SPONSOR_ADMIN_PASSWORD`, `SELLER_ADMIN_TOKEN`, `SPONSOR_SEAL_KEY`, or raw `payment_preimage` appeared on screen.
- [ ] **Honesty alignment:** Confirm spoken disclosure matches [README.md](../../README.md), [ckboost-draft-notes.md](./ckboost-draft-notes.md), and [judge-testing-guide.md](./judge-testing-guide.md) (no shared public LSP, real `v0.10.1` Pudge testnet nodes, no mocked payment mode in production code, explicit non-goals).
- [ ] **Incognito playback test:** Open the uploaded video URL (YouTube Unlisted / Loom / Drive) in a fresh incognito browser window to confirm judges can play it with zero login walls.
