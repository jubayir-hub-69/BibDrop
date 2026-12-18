# BibDrop — CKBoost Submission Dossier (Quest 2 & Quest 3)

> **Submission Reference & Rules:**
> - **CKBoost Campaign URL:** `https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450`
> - **Hosted Live Product (24/7 CKB Pudge Testnet):** `https://bibdrop.vercel.app`
> - **Public Demo Video (3:29, 1080p60, signed-out playable):** `https://youtu.be/N1BLfgekecg`
> - **Public GitHub Repository:** `https://github.com/jubayir-hub-69/BibDrop`
> - **Hard Deadline (no extensions):** `Friday, 18 December 2026, 23:59 UTC` (`Saturday, 19 December 2026, 05:59 AM BST`)
> - **CKBoost Media Rule:** Paste openable external links only (GitHub / YouTube / Loom / Drive) — never attach raw images or videos directly into CKBoost fields.
> - **Honesty & Voice Note:** All claims below are strictly backed by implemented code and verified Pudge Testnet runs; rewrite answers in your own voice when submitting on CKBoost and never fabricate interviews or live metrics.

---

## Quest 2 — `Share your project details` (15 Subtasks, `1000 pts`)

### 2.1 `Team update` (`social`)
- **Prompt:** List all team members if changed from Registration; share each person's contribution and complementary skills.
- **Entry:**
  - `N/A` — Solo submission (`jubayir-hub-69`, full-stack engineering, Fiber `v0.10.1` integration, cryptography/ledger design, UI/UX, and documentation). Open to adding a dedicated race-ops / business co-founder for post-hackathon pilot races and VC follow-up.

### 2.2 `Team name` (`social`)
- **Prompt:** Team name (or `N/A`).
- **Entry:**
  - `BibDrop` (solo founder: `jubayir-hub-69`; write `N/A` if preferred on CKBoost).

### 2.3 `Project overview` (`social`)
- **Prompt:** What are you building, who is it for, and what will users be able to do with it?
- **Verified Talking Points (rewrite in your own voice):**
  - BibDrop is a sponsor-funded race photo delivery app for local road races (5K, 10K, half-marathons) powered by Nervos Fiber Network.
  - **Three user workflows:**
    1. **Race sponsors / organizers (`/sponsor`):** Set a sponsor-side per-event `tCKB` budget cap (SQLite WAL policy, not on-chain escrow; e.g., `2.002 tCKB` for two `1 tCKB` photos plus `0.001 tCKB` max fee each), onboard independent photographers by Fiber pubkey, batch-mint 1–2,000 printable QR runner passes, and export a double-entry audit ledger CSV.
    2. **Independent race photographers (`/seller` + CLI):** Strip EXIF/GPS locally, encrypt each full-resolution master under a real `sha256` Fiber invoice preimage, and upload only ciphertext plus a watermarked preview—then close their gallery server (`:4020`) while their Fiber node stays online to settle claims during a gallery outage (not an offline payment).
    3. **Runners (`/claim`):** Scan their private bib QR pass (no wallet, no crypto, no signup), pick their favorite finish-line shot, and download the decrypted full-resolution master once Fiber pays the photographer and releases the unlock secret—with unlimited free re-downloads and zero second charge if a damaged file ever requires repair.

### 2.4 `Problem or pain point` (`content`)
- **Prompt:** What real-world problem are you solving? How real, painful, frequent, or costly is it, and how do people deal with it today?
- **Verified Talking Points:**
  - **Pain point:** Local road races take hundreds to thousands of finish-line photos every weekend, but delivery is stuck between two broken extremes:
    1. **Paywall galleries (`$15–$30` per download):** Most runners abandon checkout, leaving photographers with low conversion and wasted editing hours while sponsors miss high-shareability finish-line moments.
    2. **Manual sponsor buyouts:** If a sponsor wants to cover runner photos on a per-unlock basis across multiple freelance photographers, there is no low-overhead way to enforce a strict budget cap, guarantee the photographer gets paid before releasing unwatermarked masters, and avoid post-race spreadsheet reconciliation.
  - **Current workaround:** Either flat upfront day-rate buyouts via bank transfer (no usage metering; sponsor overpays when turnout/claims are low) or legacy photo marketplaces taking `15–35%` commissions plus manual payout delays.

### 2.5 `Value proposition` (`content`)
- **Prompt:** In **1–2 sentences**, the main benefit/outcome users get (focus on what improves for them, not technical features).
- **Draft Outline (tighten to 1–2 sentences in your own voice):**
  - Runners get their unwatermarked finish-line photo in seconds with zero account or wallet friction, race sponsors only pay for photos runners actually claim up to an enforced hard cap, and independent photographers get paid automatically per unlocked photo without risking leaked masters or chasing post-race invoices.

### 2.6 `Target audience` (`content`)
- **Prompt:** Specific people or organizations, their needs, and who is **not** your intended user.
- **Intended Users:**
  - **Primary buyer:** Local/regional race sponsors (running shoe shops, local clinics, sports drink brands, municipal fitness initiatives) and race directors/timing companies running **100–2,000+ runner** 5K/10K/half-marathon events.
  - **Supply side:** Independent/freelance race photographers who shoot weekend events and want instant per-unlock payouts without marketplace lock-in.
  - **End user:** Everyday recreational runners (non-crypto native; expect QR-to-download simplicity).
- **Explicitly NOT Our Intended Users:**
  - World Major Marathons with exclusive multi-year enterprise photo contracts (e.g., MarathonFoto / Sportograf).
  - General consumer cloud photo storage (Google Photos, iCloud) or wedding/portrait galleries without third-party sponsorship.
  - Crypto-native NFT/collectible buyers—runners never touch tokens or wallets.

### 2.7 `Market research and size` (`content`)
- **Prompt:** Research with potential users or other sources; estimate **TAM, SAM, and SOM**, and explain assumptions. *(External link only for any visuals/charts.)*
- **Phase 1 Beachhead Anchor (Conservative Verified Cohort — Every Assumption Labeled):**
  - **Public Benchmark Anchor:** RunSignup reports **`6.78 million` race photos across `8,484` photo-enabled races** (~`799` photos/race average) through November 2026, and active races already sell dedicated photo sponsorships (e.g., Mill Towns Marathon). *Note: This anchor represents a single US registration platform's photo-enabled cohort, NOT global endurance TAM.*
  - **Phase 1 SaaS Fee Hypothesis (unvalidated):** **`$49 / event`** flat sponsor software fee (photographers keep ~100% of direct Fiber payouts minus negligible routing fees).
  - **Beachhead Cohort Floor (RunSignup photo-enabled races only):** `8,484 races × $49/event ≈ $416k / year` (10% sponsor-metered segment `≈ $42k / year`; Year-1 proving pilot of 2 timing operators × 5 races = 10 races = `$490 / year` to validate retention and unlock conversion before scaling CAC).
- **3-Stage Venture Expansion Ladder (Path Beyond the Local 5K Beachhead):**
  1. **Phase 1 — Beachhead (Local 5K / 10K Races):** Validate wallet-free runner unlock UX (`<30s` QR-to-download), organizer repeat usage, and hard-cap sponsor accounting via flat `$49/event` SaaS fees sold through regional chip-timing companies (20–50 races/year per partner).
  2. **Phase 2 — Regional Endurance Scale (South & Southeast Asia + Global Mass Participation):** Expand into 500–20,000 participant city marathons, cycling gran fondos, and triathlons (e.g., Indonesia, Singapore, Malaysia, Bangladesh, India, US/EU) shifting from flat `$49` fees to **tiered event plans (`$250–$1,500/event`) + sponsor per-claim brand-impression / CPC fees (`$0.10–$0.25/unlocked photo`)** denominated in Fiber UDT stablecoins. Across `2,500` regional mid-size events averaging `2,000` claimed photos at `$0.20/claim` + `$250` base fee, addressable regional annual software/impression volume reaches **`~$1.6M+/year`** on endurance sports alone.
  3. **Phase 3 — Horizontal Preimage-Gated Fiber Asset Rail:** Reuse the identical wallet-free, sponsor-capped, HTLC-preimage-unlocked asset engine across **concerts, music festivals, theme parks, sports tournaments, and university graduations** where brands sponsor instant digital keepsakes captured by independent event photographers — scaling into a multi-million-dollar event-media settlement rail powered natively by CKB Fiber UDTs.

### 2.8 `Competition and differentiation` (`content`)
- **Prompt:** Alternatives/competitors today, why now is a good time, and what makes it difficult to copy/replace.
- **Competitors & Alternatives:**
  - **RunSignup Photos:** Free hosting tied to RunSignup registration; no per-unlock atomic photographer payout or cross-platform sponsor cap enforcement.
  - **MarathonFoto / FinisherPix:** Enterprise race photography; runner-paid `$15–$30+` paywalls with high abandonment and exclusive contracts inaccessible to freelance photographers at small races.
  - **Pixieset / ShootProof:** General photography proofing/storefronts; card fees (`~2.9% + $0.30`) make `$0.50–$2.00` micro-unlocks uneconomical and still require runner checkout or manual sponsor billing.
  - **Bank transfer + Dropbox/Google Drive:** Honest boundary—**better when one sponsor hires a single photographer on a flat day rate**. Breaks down when multiple freelance photographers contribute shots under a shared metered cap and want instant pay-on-unlock settlement without trusting an intermediary.
- **Differentiation & Why Now:**
  - Fiber Network `v0.10.1` enables sub-second off-chain payments with near-zero channel fees (`0` shannons direct hop) and native `sha256` HTLC preimage release—turning payment directly into the AES-256-GCM decryption key without an on-chain escrow contract.
  - Runners see zero crypto UX; photographers keep masters encrypted until settled and can even shut down their own gallery server once staged.

### 2.9 `Product-market fit` (`content`)
- **Prompt:** Evidence/assumptions that users will adopt and keep using it; how to tell it is regular activity beyond temporary incentives.
- **Hypotheses & Non-Incentivized Retention Signals:**
  - BibDrop uses **zero token rewards, airdrops, or liquidity mining**. Usage is driven purely by sponsor marketing budget converting into branded runner downloads and photographer cashflow.
  - **Measurable PMF signals to track in pilots:**
    1. **Runner claim completion rate:** `%` of distributed bib QR passes redeemed and downloaded within 72 hours of race finish.
    2. **Organizer repeat rate:** Race director or timing company running BibDrop across `>= 2` consecutive events in a race series.
    3. **Photographer return rate:** Independent photographers staging again on a second event without manual hand-holding.
    4. **Sponsor cost-per-engaged-runner:** Comparing sponsor photo-unlock spend + `$49` event fee against traditional race-swag/banner spend.

### 2.10 `Validation and traction` (`content`)
- **Prompt:** Any real-world testing or validation conducted during the hackathon period.
- **STRICT HONESTY RULE:** Do **not** invent interviews or fake pilot numbers!
- **Verified Engineering & Live Testnet Validation Completed:**
  - Live on-chain `500 tCKB` Fiber `v0.10.1` channel opened on CKB Pudge Testnet (`TX 0x2c4fb674...6c02fd5e`, block `0x1654601`, `channel_id 0x051cb6d1...0a08c5`).
  - Live `sha256` `Fibt` payment and atomic decryption verified across Sponsor `fnn.exe` restarts (`npm run fiber:prove -- --verify-restart`, `0` shannon direct-hop fee, `sha256_match: true`, Seller `get_invoice: Paid`).
  - End-to-end 3-pass / 2-payout (`2.002 tCKB` cap) live testnet run verified with Seller Gallery (`:4020`) stopped, free repeat downloads (`Paid` stays `1`), 3rd pass blocked (`409 CAP_REACHED`), and zero-second-charge disk-corruption repair (`503 DELIVERY_NEEDS_REPAIR` → `200`).
  - Automated scale & security suite (`131/131` tests): `batchCreatePasses(2000)` in `~35–42ms` in SQLite WAL, 120-way concurrent claim burst under bounded `MAX_CONCURRENT_PAYMENTS=8` (`reconciliationInvariantOk=true`), and static zero-mock/zero-XSS/zero-leak checks.
- **Honest External Market Validation Status:**
  - **Market hypothesis is currently unvalidated:** `0` formal external interviews with race directors, timing companies, photographers, or runners were completed during the build sprint. Post-hackathon validation starts by timing first-time 5K runners (`<30s` QR-to-download without help) and testing sponsor willingness to trial capped per-claim photo bonuses with regional timing operators. *(If you gather a real runner, photographer, or organizer observation before final submission, replace this line with that exact observation rather than leaving it unvalidated.)*

### 2.11 `User experience, onboarding and go-to-market` (`content`)
- **Prompt:** How users discover, understand, and start using the product; onboarding steps, usability, and user acquisition plans.
- **Onboarding by Role:**
  - **Runners (10 seconds, zero crypto):** Scan QR code printed on race packet/bib slip (or email link) → `#<token>` immediately scrubbed into an `HttpOnly` cookie → inspect watermarked angles → tap **Claim** → watch live 3-step SSE unlock → tap **Download Full-Resolution Photo**.
  - **Sponsors (5 minutes):** Log into `/sponsor` → create event with budget cap and per-photo price → register photographer Fiber pubkey → batch-mint 1–2,000 passes → export CSV or print batched QR sheets (12/24/48 per page).
  - **Photographers (5 minutes):** Run local Seller Gallery (`/seller`) or batch CLI (`npm run seller:pack`) against a folder/manifest of bib-tagged JPEGs; EXIF stripping, encryption, Fiber invoicing, and staging run automatically.
- **Go-to-Market Path:**
  - Partner with **regional chip-timing companies** first (one timing company runs 20–50 local races per year and already prints bib packets and emails finish-line results—embedding BibDrop QR claim links directly into results emails or bib cards avoids acquiring races one by one).
  - Initial outreach targets local 5K/10K community running clubs, university charity runs, and regional Southeast/South Asian marathon timing operators who currently distribute sponsor-branded race photos via unmonetized folders.

### 2.12 `Revenue model and sustainability` (`content`)
- **Prompt:** Pricing/revenue model, margins, CAC, or reliance on token incentives.
- **Model & Economics (all pricing/CAC figures labeled as hypotheses to validate):**
  - **Zero reliance on token incentives.**
  - **Revenue:** Flat **`$49 / event` sponsor SaaS fee** (optional higher tier later for white-label domains or multi-race timing company subscriptions). Photographers pay `0%` platform rake on photo unlocks (paying only Fiber routing fees, which are `0` shannons on direct channels and capped at `0.001 tCKB` / `0.5%` in default config).
  - **Cost structure / margins:** Self-contained Fastify + SQLite WAL + object storage costs only pennies per 2,000-runner race (watermarked WebP previews + temporary encrypted blobs), yielding high gross software margin once hosting is amortized across events.
  - **CAC hypothesis:** Direct sales to individual races would exceed a `$49` first-event fee, so sustainable CAC depends on **B2B2C distribution via regional timing companies** running 20+ races/year per relationship (turning one onboarding into `$980+/yr` recurring event volume).

### 2.13 `Fiber use and system design` (`technical`)
- **Prompt:** How the product uses Fiber, why Fiber is relevant, main user flow, and how system components work together. *(External link only for architecture diagrams/screenshots.)*
- **External Architecture Links:**
  - System Design & 3 Mermaid Diagrams (Topology & Trust Boundaries, Dual Claim State Machine, Cryptographic Binding): `https://github.com/jubayir-hub-69/BibDrop/blob/main/docs/architecture/system-design.md`
  - Verified Fiber `v0.10.1` JSON-RPC Contract: `https://github.com/jubayir-hub-69/BibDrop/blob/main/docs/architecture/fiber-v0.10.1-rpc-contract.md`
  - Live Pudge Testnet Channel Funding TX (`500 tCKB`, block `0x1654601`): `https://testnet.explorer.nervos.org/transaction/0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e`
- **Core Technical Summary:**
  - Uses real **`nervosnetwork/fiber` `v0.10.1`** native nodes (`Sponsor fnn :8227` ↔ `Seller fnn :8229`) on CKB Pudge testnet (`Fibt`) with explicit `hash_algorithm: "sha256"`.
  - **Payment-released decryption (separate from file delivery):** Seller encrypts the EXIF-stripped master with `HKDF-SHA256(payment_preimage || derivation_secret)` + `AES-256-GCM` + injective uint32 length-prefixed AAD (`bibdrop:v1:aad`, `eventId`, `offerId`, `photographerId`, `priceShannons`) and never sends `payment_preimage` to Sponsor. Fiber pays the photographer and releases the secret (`payment_preimage`) needed to unlock the selected photo; Sponsor verifies `SHA-256(preimage) === payment_hash`, seals it at rest (`claim:<id>`), and unlocks the master.
  - **Resilience:** Decouples `payout_status` (`pending -> dispatching -> inflight <-> unknown_outcome -> succeeded | failed`) from `delivery_status` (`locked -> unlocked -> delivered | needs_repair`). Ambiguous timeouts or expired dispatch leases preserve the sponsor-side reservation in `unknown_outcome` (operator review) and reconcile strictly via `get_payment(originalPaymentHash)`—releasing only on confirmed Fiber failure, never sending a second payment, and repairing damaged blobs after payment with zero second charge.

### 2.14 `Technical implementation and roadmap` (`technical`)
- **Prompt:** Current tech stack, CKB/Fiber tools/scripts/SDKs used, what already works, what is mocked/incomplete, and what you plan to build next.
- **Repository Access (Rule #4 — included here AND in Quest 3.3):**
  - **GitHub Repository URL:** `https://github.com/jubayir-hub-69/BibDrop`
  - **Judge Access Note:** Public repository (`main` branch, clean-checkout verified: `npm ci`, `npm run typecheck`, `npm run build`, `npm test` all exit `0`).
- **Verified Tech Stack & Tools:**
  - Monorepo (npm workspaces, TypeScript `5.9`, Node.js `22+` / verified on `24.15.0`):
    - `@bibdrop/shared`: `node:crypto` HKDF-SHA256, AES-256-GCM, `scrypt`, `bigint` shannon arithmetic, RFC-0021 Bech32m CKB address encoder/decoder (`ckt1...`), redacting logger.
    - `@bibdrop/api`: Fastify `v5`, `better-sqlite3` (`WAL`, `synchronous=FULL`, `defaultSafeIntegers(true)`), custom typed Fiber `v0.10.1` JSON-RPC client (`api/src/fiber/`), bounded `ClaimDispatcher`, `ClaimReconciler`, SSE event bus, `BlobStore`.
    - `@bibdrop/seller`: `sharp` (EXIF/GPS/IPTC/XMP/ICC stripping + WebP watermark previews), local SQLite store, batch CLI (`seller:pack`), stoppable Fastify gallery server (`:4020`), ciphertext repair workflow.
    - `@bibdrop/web`: React `19`, Vite `8`, `qrcode`, Light/Dark/System theme, `/claim` (with camera QR scanner & hash scrubbing), `/sponsor` (5-tab server-paginated console + batched printable QR sheets), `/seller` (graceful offline detection).
  - **Fiber Setup:** Native `fnn v0.10.1` binary installed and SHA-256 verified via `npm run fiber:install` (no Docker/WSL required on Windows; no `@nervosnetwork/fiber-js` WASM node so no COOP/COEP overhead; no Hosted LSP on mainnet).
- **Honest Works-Now vs. Test-Only vs. Out-of-Scope Disclosure:**
  - **Works live on CKB Pudge testnet:** Two-node `fnn v0.10.1` channel opening, `sha256` `Fibt` invoicing, invoice validation, live payment + preimage unlock (surviving node restart), EXIF stripping, gallery-stopped claiming, free repeat downloads, hard cap enforcement (`2.002 tCKB`), double-entry CSV ledger, zero-second-charge repair, 2,000-pass batch creation (`~18ms`). **Zero mocked payment modes in production code.**
  - **Test-only stubs:** Automated unit/scale tests (`npm test`) use a loopback HTTP Fiber RPC harness strictly inside test files so CI runs offline without faucet CKB.
  - **Out of scope for MVP:** Face recognition / OCR bib tagging, CKB mainnet, Hosted LSP (`v0.11.0-rc1` devnet/testnet only), on-chain escrow smart contracts.
- **Post-Hackathon Roadmap:**
  1. **Stablecoin UDT payouts (e.g., RUSD on CKB/Fiber):** Eliminate CKB price volatility for sponsors and photographers by denominating event caps and invoices in stable UDTs using Fiber's existing `udt_type_script` fields.
  2. **Liquidity & Onboarding UX:** Evaluate production-ready Hosted LSP (once stabilized beyond `v0.11.0-rc1` testnet evaluation) or managed liquidity pools so non-technical photographers don't manage `100 CKB` V2 channel reserves manually.
  3. **Timing-Software Integrations & Pilot Races:** CSV/webhook import from RunSignup / RaceRoster / ChronoTrack results, automated bib-to-email pass delivery, and 10 local pilot races.

### 2.15 `Security, regulation and key risks` (`content`)
- **Prompt:** Security, regulatory, or other significant risks, relevant jurisdictions, safeguards, and areas needing expert advice.
- **Safeguards Already Built:**
  - Cryptographic binding (HKDF-SHA256 + AES-256-GCM + length-prefixed AAD), at-rest secret sealing (`sealSecret`), preimage prohibition on stage endpoint (`400 FORBIDDEN_FIELD`), strict signature/expiry/amount invoice validation, exact `bigint` double-entry accounting, EXIF/GPS stripping (prevents leaking race-venue/device metadata), `#<token>` hash scrubbing + `HttpOnly`/`SameSite=Lax` cookies + CSRF `Origin`/`Referer` enforcement + rate limiting + CSV formula neutralization.
- **Key Risks & Jurisdictional Notes:**
  - **Volatility risk:** Testnet demo uses native `tCKB`; real-world sponsors and photographers price in fiat/stablecoins → mitigate via UDT stablecoins on Fiber.
  - **Custody / payment-transmitter compliance:** Because the Sponsor server holds channel funds and pays photographers programmatically on behalf of a sponsor, operating a hosted multi-tenant SaaS (rather than sponsor self-hosting) may trigger money-transmitter / payment-facilitator rules depending on jurisdiction (US FinCEN/state MTL, EU PSD2/MiCA). **Area needing expert legal advice:** non-custodial sponsor-owned node architecture vs. licensed fiat-to-stablecoin payout partner.
  - **Biometric / privacy regulations (GDPR, Illinois BIPA):** Deliberately avoided by using printed bib numbers instead of facial recognition and stripping all EXIF/GPS metadata before storage.
  - **Tax & accounting:** Photographers receiving crypto payouts need clean annual payout summaries (our double-entry CSV ledger provides per-event exportable records).

---

## Quest 3 — `Project submission` (4 Subtasks, `1000 pts`)

### 3.1 `Project pitch` (`content`)
- **Prompt:** In **2–3 sentences**, tell judges what you built, who it is for, and why they would use it.
- **Draft Outline (rewrite in your own voice, keep strictly 2–3 sentences):**
  - BibDrop gives race runners a free finish-line photo without asking them to set up a wallet or hold crypto. The race sponsor sets a sponsor-side budget cap, and Fiber pays the photographer and releases the secret needed to unlock the selected photo—even if the photographer's gallery server is offline after staging (while the Sponsor API and both Fiber nodes remain online). Re-downloading the photo or repairing a damaged file after payment never charges the sponsor a second time.

### 3.2 `Demo video` (`content`)
- **Prompt:** Openable external video link walking through **one complete user journey**, showing where Fiber is used and what the user sees/can do; explicitly call out any mocked steps.
- **Deliverable:**
  - **Public Demo Video Link (Signed-Out Playable, 1080p60, 3:29):** `https://youtu.be/N1BLfgekecg` *(also playable inline at `https://bibdrop.vercel.app/docs#demo-video`; never upload video files directly into CKBoost)*.
  - **Walkthrough Summary:** Shows the complete live CKB Pudge testnet journey directly on `https://bibdrop.vercel.app` backed by two self-hosted native Fiber `v0.10.1` nodes on Railway—problem & three-party model (`0:00`), HTLC preimage-to-HKDF architecture (`0:31`), Sponsor Console & live `500 tCKB` `ChannelReady 1/1` channel (`1:02`), wallet-free Runner #1002 claim unlocking an `81,262 B` EXIF-free JPEG via real Fiber settlement (`1:31`), free repeat download (`2x` downloads = `1` payout) & verified ledger invariants (`2:19`), live `Seller Gallery :4020` offline outage resilience (`2:42`), and 2,000-runner scale/security summary (`3:06`). Explicitly discloses zero mocked payment paths in production code, self-hosted nodes (no shared public hackathon LSP), and out-of-scope non-goals.

### 3.3 `Hosted demo (or interface) and testing instructions` (`content`)
- **Prompt:** Hosted demo/interface link + clear testing instructions for judges. *(Hosted UI alone is acceptable if Fiber elements are fully described and clearly shown working in the demo video.)*
- **Deliverable:**
  - **Hosted Live Application URL (Public 24/7):** `https://bibdrop.vercel.app`
  - **Public Demo Video URL:** `https://youtu.be/N1BLfgekecg`
  - **GitHub Repository URL (Public, Rule #4 Code Access):** `https://github.com/jubayir-hub-69/BibDrop`
  - **Detailed Judge Testing Guide Link:** `https://github.com/jubayir-hub-69/BibDrop/blob/main/docs/submission/judge-testing-guide.md`
  - **Pudge Testnet Channel Funding TX Proof:** `https://testnet.explorer.nervos.org/transaction/0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e`
  - **Inline Summary for Judges:** Start with Path 1 (`https://youtu.be/N1BLfgekecg` or inline at `https://bibdrop.vercel.app/docs#demo-video`) and Path 2 (`https://bibdrop.vercel.app`, connected 24/7 to our self-hosted Railway two-node Fiber `v0.10.1` Pudge testnet stack with `Seller Gallery :4020` intentionally offline to show gallery-outage resilience). Judges can also paste any fresh `/claim#<token>` test pass on `https://bibdrop.vercel.app/claim` for an immediate live Pudge testnet unlock, reproduce locally via Path 3 in `judge-testing-guide.md`, or run all `131` automated tests offline via Path 4 (`npm ci; npm run typecheck; npm run build; npm test`).

### 3.4 `What works now and what comes next` (`content`)
- **Prompt:** What users can do today, any mocked/incomplete features or steps, what you would build/improve/validate next, and any significant changes or user-testing findings since Quest 2.
- **Draft Outline (ensure 100% alignment with README and Demo Video):**
  - **Works live today (zero mocked payment modes in production code):** Live 24/7 hosted deployment at `https://bibdrop.vercel.app` (Vercel frontend + self-hosted Railway two-node Fiber `v0.10.1` CKB Pudge testnet backend), full sponsor event creation & hard `tCKB` cap enforcement, 1–2,000 pass batch minting & batched printable QR sheets, EXIF/GPS-stripped local photo packing & AES-256-GCM/HKDF-SHA256 encryption, real two-node Fiber `v0.10.1` CKB Pudge testnet invoice/payment/preimage unlock (including across `fnn` restarts), stoppable Seller Gallery (`:4020`) with graceful offline UI, wallet-free runner claim gallery with live SSE updates and free repeat downloads, zero-second-charge corrupted-blob repair, and double-entry CSV ledger export.
  - **Limitations / honest disclosures:** Runs on our own self-hosted two-node Fiber `v0.10.1` deployment because no shared public hackathon LSP exists; `Seller Gallery (:4020)` is kept offline on the hosted URL to prove gallery-outage resilience (run locally for live photo packing/repair); automated unit/scale tests (`npm test`) use a test-only loopback HTTP Fiber stub strictly inside test suites so CI runs offline; face recognition, auto bib OCR, mainnet, Hosted LSP (`v0.11.0-rc1` devnet/testnet only), and on-chain escrow contracts are intentionally out of scope.
  - **What comes next:** Stablecoin UDT payouts on Fiber, regional timing-company CSV/email integrations, Hosted LSP evaluation once production-ready, and the 3-stage expansion from local 5K/10K races to regional endurance events and sponsor-funded event-media rails.
  - **Updates / User-Testing Findings Since Quest 2:** Completed end-to-end live CKB Pudge testnet verification (`500 tCKB` channel, `fiber:prove -- --verify-restart`, 3-pass/2-payout/gallery-stopped/repair E2E), deployed a live 24/7 Railway two-node Fiber `v0.10.1` backend wired first-party to `https://bibdrop.vercel.app` and settled two live claims directly on the hosted URL (`Bib #1001` & `Bib #1002`, `400/0 -> 398/2 tCKB`), published the 1080p60 live testnet walkthrough (`https://youtu.be/N1BLfgekecg`, also embedded inline in `/docs`), and verified clean-checkout `npm run clean → typecheck → build → test` (`131/131` passing) with zero console errors. *(Append any real runner/organizer feedback gathered before clicking submit.)*

---

## Extra Pre-Submission Checks (Do Not Miss)

- [ ] **AI Tooling Allowance (`up to $20`):** Check your hackathon welcome email or the Build on CKB Telegram group (`https://t.me/+FpFa74ubID4xNzg0`) for the exact claim instructions if you used paid AI tooling.
- [ ] **Private Repo Access:** If keeping the GitHub repo private, verify how organizers expect judge read access to be granted before `23:59 UTC`.
- [ ] **Incognito Link Check:** Test every pasted URL (hosted app, demo video, GitHub repo, `system-design.md`, `judge-testing-guide.md`) in a private/incognito window before clicking submit.
