# BibDrop — CKBoost Submission Draft Notes (Quest 2 & Quest 3)

> **STOP & READ BEFORE SUBMITTING:**
> 1. **Do NOT copy-paste unedited AI text into CKBoost.** Hackathon guidance explicitly warns that raw AI-generated answers are easy to spot and will not score well. Use these notes as structured factual reference material, rewrite each answer in your own clear voice, and complete every `[USER TO FILL]` placeholder.
> 2. **Do NOT attach images or videos directly inside CKBoost fields.** Upload screenshots/diagrams to your GitHub repository (or a public file-sharing host) and host the demo video on YouTube/Loom/Drive—paste only openable external links verified in an incognito browser.
> 3. **Never fabricate interviews, traction, or metrics.** In Subtask `2.10` and `3.4`, report only real conversations/tests you actually ran (or honestly state `0` external user interviews if none were completed before submission).
> 4. **Hard Deadline (no extensions):** `Friday, 18 December 2026, 23:59 UTC` (`Saturday, 19 December 2026, 05:59 AM BST`). Submitting on CKBoost requires CKB Pudge testnet tokens from `https://faucet.nervos.org/`.

- **CKBoost Campaign URL:** `https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450`
- **Official Checklist Reference:** [docs/hackathon/submission-checklist.md](../hackathon/submission-checklist.md)

---

## Quest 2 — `Share your project details` (15 Subtasks, `1000 pts`)

### 2.1 `Team update` (`social`)
- **Prompt:** List all team members if changed from Registration; share each person's contribution and complementary skills. *(Solo entrants: write `N/A`, noting teams are required for post-hackathon VC support.)*
- **Draft / Placeholders:**
  - `[USER TO FILL: List each team member's name, Telegram/GitHub handle, and concrete role (engineering, product, race-ops outreach, design) — or write "N/A (solo submission)" if unchanged from Quest 1.]`

### 2.2 `Team name` (`social`)
- **Prompt:** Team name (or `N/A`).
- **Draft / Placeholders:**
  - `[USER TO FILL: Your team name, or "N/A".]`

### 2.3 `Project overview` (`social`)
- **Prompt:** What are you building, who is it for, and what will users be able to do with it?
- **Verified Talking Points (rewrite in your own voice):**
  - BibDrop is a sponsor-funded race photo delivery app for local road races (5K, 10K, half-marathons) powered by Nervos Fiber Network.
  - **Three user workflows:**
    1. **Race sponsors / organizers (`/sponsor`):** Set a hard per-event `tCKB` budget cap (e.g., `2.002 tCKB` for two `1 tCKB` photos plus `0.001 tCKB` max fee each), onboard independent photographers by Fiber pubkey, batch-mint 1–2,000 printable QR runner passes, and export a double-entry audit ledger CSV.
    2. **Independent race photographers (`/seller` + CLI):** Strip EXIF/GPS locally, encrypt each full-resolution master under a real `sha256` Fiber invoice preimage, and upload only ciphertext plus a watermarked preview—then close their gallery server while still getting paid atomically on each unlock.
    3. **Runners (`/claim`):** Scan their private bib QR pass (no wallet, no crypto, no signup), pick their favorite finish-line shot, trigger instant sponsor settlement over Fiber, and download the decrypted full-resolution master—with unlimited free re-downloads.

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
- **Verified Reference Cohort & Explicitly Labeled Assumptions:**
  - **Public Benchmark Anchor (single platform cohort, intentionally conservative):** RunSignup's published race-photo statistics report **`6.78 million` photos across `8,484` photo-enabled races** (~`799` photos/race average). *Assumption note: This anchor covers only one US registration platform's photo-enabled races—not the broader global endurance market—to keep bottom-up sizing grounded rather than inflated.*
  - **Illustrative Pricing Assumption (unvalidated hypothesis):** **`$49 / event`** flat sponsor software fee (equivalent to ~7% of a `$700` sponsor photo cap or ~5% of a `$1,000` cap, while photographers retain ~100% of direct Fiber payouts minus negligible routing fees).
  - **TAM (RunSignup photo-enabled reference cohort):** `8,484 races × $49/event = $415,716` → **`~$416k / year`** *(bottom-up cohort floor; global regional races outside RunSignup represent upside not claimed here)*.
  - **SAM (10% assumed sponsor-funded independent-photographer share within cohort):** `~848 races × $49/event = $41,552` → **`~$42k / year`**.
  - **SOM (Year-1 pilot target — 10 races):** `10 races × $49/event =` **`$490 / year`** *(intentionally sized as a proving-ground pilot to validate organizer retention and unit economics before paid acquisition)*.
- `[USER TO FILL: Add any local running-club / regional race pricing or volume observations you personally verified.]`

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
- **Verified Engineering Validation Completed in Repo:**
  - Live end-to-end payment and atomic decryption verified across two self-hosted native `fnn v0.10.1` nodes on CKB Pudge testnet (`Fibt`, `sha256` invoice, `ChannelReady` channel, preimage persistence verified across Sponsor node restart).
  - End-to-end 3-pass / 2-payout (`2.002 tCKB` cap) flow verified with Seller Gallery (`:4020`) stopped, repeat downloads free (`Paid` count stays `1`), and 3rd pass blocked (`409 CAP_REACHED`).
  - Scale & concurrency tests verified (`batchCreatePasses(2000)` in `~18ms` in SQLite WAL, concurrent cap races, crash/restart reconciliation, corrupted-blob zero-second-charge repair).
- **Real-World User Validation (`[USER TO FILL]`):**
  - `[USER TO FILL: Enter exact count and genuine takeaways from any real conversations or live walkthroughs you ran with race organizers, timing companies, photographers, or runners during the hackathon. If you conducted 0 external interviews during the sprint, state honestly: "0 external user interviews were conducted during the 2-week hackathon build sprint; post-hackathon validation starts with 10 local 5K/10K pilot outreach conversations with regional timing companies and running clubs."]`

### 2.11 `User experience, onboarding and go-to-market` (`content`)
- **Prompt:** How users discover, understand, and start using the product; onboarding steps, usability, and user acquisition plans.
- **Onboarding by Role:**
  - **Runners (10 seconds, zero crypto):** Scan QR code printed on race packet/bib slip (or email link) → `#<token>` immediately scrubbed into an `HttpOnly` cookie → inspect watermarked angles → tap **Claim** → watch live 3-step SSE unlock → tap **Download Full-Resolution Photo**.
  - **Sponsors (5 minutes):** Log into `/sponsor` → create event with budget cap and per-photo price → register photographer Fiber pubkey → batch-mint 1–2,000 passes → export CSV or print batched QR sheets (12/24/48 per page).
  - **Photographers (5 minutes):** Run local Seller Gallery (`/seller`) or batch CLI (`npm run seller:pack`) against a folder/manifest of bib-tagged JPEGs; EXIF stripping, encryption, Fiber invoicing, and staging run automatically.
- **Go-to-Market Path:**
  - Partner with **regional chip-timing companies** first (one timing company runs 20–50 local races per year and already prints bib packets and emails finish-line results—embedding BibDrop QR claim links directly into results emails or bib cards avoids acquiring races one by one).
  - `[USER TO FILL: Name 2–3 local running clubs, race series, or timing operators in your region you plan to pitch first.]`

### 2.12 `Revenue model and sustainability` (`content`)
- **Prompt:** Pricing/revenue model, margins, CAC, or reliance on token incentives.
- **Model & Economics (all pricing/CAC figures labeled as hypotheses to validate):**
  - **Zero reliance on token incentives.**
  - **Revenue:** Flat **`$49 / event` sponsor SaaS fee** (optional higher tier later for white-label domains or multi-race timing company subscriptions). Photographers pay `0%` platform rake on photo unlocks (paying only Fiber routing fees, which are `0` shannons on direct channels and capped at `0.001 tCKB` / `0.5%` in default config).
  - **Cost structure / margins:** Self-contained Fastify + SQLite WAL + object storage costs only pennies per 2,000-runner race (watermarked WebP previews + temporary encrypted blobs), yielding high gross software margin once hosting is amortized across events.
  - **CAC hypothesis:** Direct sales to individual races would exceed a `$49` first-event fee, so sustainable CAC depends on **B2B2C distribution via regional timing companies** running 20+ races/year per relationship (turning one onboarding into `$980+/yr` recurring event volume).

### 2.13 `Fiber use and system design` (`technical`)
- **Prompt:** How the product uses Fiber, why Fiber is relevant, main user flow, and how system components work together. *(External link only for architecture diagrams/screenshots.)*
- **External Architecture Link (`[USER TO FILL]`):**
  - `[USER TO FILL: Paste GitHub URL to docs/architecture/system-design.md (which renders all 3 Mermaid diagrams natively on GitHub: Topology & Trust Boundaries, Dual Claim State Machine, Cryptographic Binding) and docs/architecture/fiber-v0.10.1-rpc-contract.md.]`
- **Core Technical Summary:**
  - Uses real **`nervosnetwork/fiber` `v0.10.1`** native nodes (`Sponsor fnn :8227` ↔ `Seller fnn :8229`) on CKB Pudge testnet (`Fibt`) with explicit `hash_algorithm: "sha256"`.
  - **Atomic payment-released decryption:** Seller encrypts the EXIF-stripped master with `HKDF-SHA256(payment_preimage || derivation_secret)` + `AES-256-GCM` + injective uint32 length-prefixed AAD (`bibdrop:v1:aad`, `eventId`, `offerId`, `photographerId`, `priceShannons`) and never sends `payment_preimage` to Sponsor. Sponsor only learns `payment_preimage` when Fiber settles the HTLC/TLC (`send_payment` → `get_payment`), verifies `SHA-256(preimage) === payment_hash`, seals it at rest (`claim:<id>`), and unlocks the master.
  - **Resilience:** Decouples `payout_status` (`pending → dispatching → inflight ↔ unknown_outcome → succeeded | failed`) from `delivery_status` (`locked → unlocked → delivered | needs_repair`). Recovering via `get_payment(originalPaymentHash)` survives Sponsor API and `fnn` restarts with zero double-pay; corrupted blobs trigger seller repair with the sealed original preimage at zero second charge.

### 2.14 `Technical implementation and roadmap` (`technical`)
- **Prompt:** Current tech stack, CKB/Fiber tools/scripts/SDKs used, what already works, what is mocked/incomplete, and what you plan to build next.
- **Repository Access (Rule #4 — include here AND in Quest 3.3):**
  - **GitHub Repository URL:** `[USER TO FILL: https://github.com/<owner>/<repo>]`
  - **Judge Access Note:** `[USER TO FILL: "Public repository" OR "Private repository — please share judge GitHub handles in Telegram/email to grant immediate read access."]`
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
  - BibDrop is a sponsor-funded race photo delivery platform for local 5K–half-marathon organizers, sponsors, and independent photographers, built on Nervos Fiber Network. Photographers encrypt full-resolution finish-line photos under real `sha256` Fiber invoices and can turn off their own gallery server once staged, while runners scan a bib QR pass with zero wallet setup to unlock and re-download their photo for free. The sponsor enforces an exact hard budget cap in a double-entry ledger, paying photographers atomically only when a runner actually claims a photo—eliminating upfront buyout risk, checkout abandonment, and manual post-race reconciliation.

### 3.2 `Demo video` (`content`)
- **Prompt:** Openable external video link walking through **one complete user journey**, showing where Fiber is used and what the user sees/can do; explicitly call out any mocked steps.
- **Deliverable (`[USER TO FILL]`):**
  - **Demo Video Link:** `[USER TO FILL: https://youtu.be/... or Loom / public Drive link — NEVER upload directly to CKBoost]`
  - **Walkthrough Summary (reference [demo-script-90s.md](./demo-script-90s.md)):** Shows the complete live CKB Pudge testnet journey across two native Fiber `v0.10.1` nodes—setting a `2.002 tCKB` cap in `/sponsor`, staging 6 EXIF-stripped encrypted offers, **shutting down the Seller Gallery (`:4020`)**, Runner #1 unlocking via live Fiber preimage without a wallet, refreshing and re-downloading for free while Seller `Paid Invoices` stays at `1`, Runner #2 taking the last slot, and Runner #3 blocked cleanly at the cap (`409 CAP_REACHED`). Explicitly notes no mocked payment mode exists in the app and explains why live Fiber nodes run locally (no shared public hackathon LSP).

### 3.3 `Hosted demo (or interface) and testing instructions` (`content`)
- **Prompt:** Hosted demo/interface link + clear testing instructions for judges. *(Hosted UI alone is acceptable if Fiber elements are fully described and clearly shown working in the demo video.)*
- **Deliverable (`[USER TO FILL]`):**
  - **Hosted Product Interface URL:** `[USER TO FILL: https://<your-hosted-bibdrop-url>]`
  - **GitHub Repository URL (Rule #4 Code Access):** `[USER TO FILL: https://github.com/<owner>/<repo> (note private access process if private)]`
  - **Detailed Judge Testing Guide Link:** `[USER TO FILL: GitHub link to docs/submission/judge-testing-guide.md]`
  - **Inline Summary for Judges:** Paste the short Option A / B / C summary from [judge-testing-guide.md](./judge-testing-guide.md), clearly stating whether the hosted deployment is backed by your own public server's live Fiber nodes or serves as a hosted frontend interface paired with the local `v0.10.1` testnet Quickstart & demo video.

### 3.4 `What works now and what comes next` (`content`)
- **Prompt:** What users can do today, any mocked/incomplete features or steps, what you would build/improve/validate next, and any significant changes or user-testing findings since Quest 2.
- **Draft Outline (ensure 100% alignment with README and Demo Video):**
  - **Works live today (zero mocked payment modes in production code):** Full sponsor event creation & hard `tCKB` cap enforcement, 1–2,000 pass batch minting & batched printable QR sheets, EXIF/GPS-stripped local photo packing & AES-256-GCM/HKDF-SHA256 encryption, real two-node Fiber `v0.10.1` CKB Pudge testnet invoice/payment/preimage unlock (including across `fnn` restarts), stoppable Seller Gallery (`:4020`) with graceful offline UI, wallet-free runner claim gallery with live SSE updates and free repeat downloads, zero-second-charge corrupted-blob repair, and double-entry CSV ledger export.
  - **Limitations / honest disclosures:** Requires self-hosted local (or own-server) Fiber `v0.10.1` nodes because no shared public hackathon LSP exists; automated unit/scale tests (`npm test`) use a test-only loopback HTTP Fiber stub strictly inside test suites so CI runs offline; face recognition, auto bib OCR, mainnet, Hosted LSP (`v0.11.0-rc1` devnet/testnet only), and on-chain escrow contracts are intentionally out of scope.
  - **What comes next:** Stablecoin UDT payouts on Fiber, regional timing-company CSV/email integrations, Hosted LSP evaluation once production-ready, and 10 local 5K/10K pilot races.
  - **Updates / User-Testing Findings Since Quest 2:** `[USER TO FILL: Summarize any real testing feedback or final changes made between submitting Quest 2 and Quest 3, or state "No external user-testing changes since Quest 2; completed final end-to-end testnet verification and judge documentation."]`

---

## Extra Pre-Submission Checks (Do Not Miss)

- [ ] **AI Tooling Allowance (`up to $20`):** Check your hackathon welcome email or the Build on CKB Telegram group (`https://t.me/+FpFa74ubID4xNzg0`) for the exact claim instructions if you used paid AI tooling.
- [ ] **Private Repo Access:** If keeping the GitHub repo private, verify how organizers expect judge read access to be granted before `23:59 UTC`.
- [ ] **Incognito Link Check:** Test every pasted URL (hosted app, demo video, GitHub repo, `system-design.md`, `judge-testing-guide.md`) in a private/incognito window before clicking submit.
