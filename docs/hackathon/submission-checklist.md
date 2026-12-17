# CKBoost Submission & QA Checklist

- **Submission Portal:** `https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450`
- **Hard Deadline:** `Friday, 18 December 2026, 23:59 UTC` (`Saturday, 19 December 2026, 05:59 AM BST`) — **no extensions**

> **CRITICAL CKBoost Upload Rule:**
> Do **NOT** attach images or videos directly in CKBoost. Upload screenshots/diagrams to GitHub or a file-sharing platform and share openable external links (same for the demo video).

> **CRITICAL Content Rule:**
> Do **NOT** submit unedited AI-generated text. Write/edit all quest responses in your own clear, concrete voice with real reasoning, numbers, and project specifics.

---

## Step 0 — Prerequisites

- [ ] Get CKB Pudge testnet tokens from `https://faucet.nervos.org/` (required to complete quests on CKBoost).
- [ ] Join the Build on CKB Telegram group: `https://t.me/+FpFa74ubID4xNzg0`.
- [ ] Check welcome email after registering for any extra support channel or AI allowance instructions.

---

## Quest 1 — `Registration` (`100 pts`)

*Goal: Register for the hackathon on CKBoost (required for submission & updates).*

- [ ] **1.1 Telegram handle** (`social`) — Your Telegram handle (+ handles of any team members).
- [ ] **1.2 Email address** (`social`) — Your email address (+ emails of any team members).
- [ ] Confirm Quest 1 transaction/completion on CKBoost.

---

## Quest 2 — `Share your project details` (`1000 pts`)

*Goal: Describe what the project does and why it matters. Fill in all 15 fields. Do not submit unedited AI-generated content. Do not upload screenshots directly (use GitHub/file-sharing links).*

- [ ] **2.1 `Team update`** (`social`) — List all team members if changed from Registration; share each person's contribution and complementary skills. *(Solo: write `N/A`, though teams are strongly encouraged and required for post-hackathon support.)*
- [ ] **2.2 `Team name`** (`social`) — Team name (or `N/A`).
- [ ] **2.3 `Project overview`** (`social`) — What are you building, who is it for, and what will users be able to do with it?
- [ ] **2.4 `Problem or pain point`** (`content`) — What real-world problem are you solving? How real, painful, frequent, or costly is it, and how do people deal with it today?
- [ ] **2.5 `Value proposition`** (`content`) — In **1–2 sentences**, the main benefit/outcome users get (focus on what improves for them, not technical features).
- [ ] **2.6 `Target audience`** (`content`) — Specific people or organizations, their needs, and who is **not** your intended user.
- [ ] **2.7 `Market research and size`** (`content`) — Research with potential users or other sources; estimate **TAM, SAM, and SOM**, and explain assumptions. *(External link only for any visuals/charts.)*
- [ ] **2.8 `Competition and differentiation`** (`content`) — Alternatives/competitors today, why now is a good time, and what makes it difficult to copy/replace.
- [ ] **2.9 `Product-market fit`** (`content`) — Evidence/assumptions that users will adopt and keep using it; how to tell it is regular activity beyond temporary incentives.
- [ ] **2.10 `Validation and traction`** (`content`) — Any real-world testing or validation conducted during the hackathon period.
- [ ] **2.11 `User experience, onboarding and go-to-market`** (`content`) — How users discover, understand, and start using the product; onboarding steps, usability, and user acquisition plans.
- [ ] **2.12 `Revenue model and sustainability`** (`content`) — Pricing/revenue model, margins, CAC, or reliance on token incentives.
- [ ] **2.13 `Fiber use and system design`** (`technical`) — How the product uses Fiber, why Fiber is relevant, main user flow, and how system components work together. *(External link only for architecture diagrams/screenshots.)*
- [ ] **2.14 `Technical implementation and roadmap`** (`technical`) — Current tech stack, CKB/Fiber tools/scripts/SDKs used, what already works, what is mocked/incomplete, and what you plan to build next.
- [ ] **2.15 `Security, regulation and key risks`** (`content`) — Security, regulatory, or other significant risks, relevant jurisdictions, safeguards, and areas needing expert advice.
- [ ] Confirm Quest 2 completion on CKBoost.

---

## Quest 3 — `Project submission` (`1000 pts`)

*Goal: Submit final project details and all relevant documentation. Do not attach images/videos directly — use external links.*

- [ ] **3.1 `Project pitch`** (`content`) — In **2–3 sentences**, tell judges what you built, who it is for, and why they would use it.
- [ ] **3.2 `Demo video`** (`content`) — Openable external video link walking through **one complete user journey**, showing where Fiber is used and what the user sees/can do; explicitly call out any mocked steps.
- [ ] **3.3 `Hosted demo (or interface) and testing instructions`** (`content`) — Hosted demo/interface link + clear testing instructions for judges. *(Hosted UI alone is acceptable if Fiber elements are fully described and clearly shown working in the demo video.)*
- [ ] **3.4 `What works now and what comes next`** (`content`) — What users can do today, any mocked/incomplete features or steps, what you would build/improve/validate next, and any significant changes or user-testing findings since Quest 2.
- [ ] Confirm Quest 3 completion on CKBoost **well before `23:59 UTC` (`05:59 AM BST`)**.

---

## Gaps / Extra Items to Double-Check

- [ ] **Repository / Judge Code Access:** Quest 3 has no dedicated "GitHub Repo" subtask, yet Rule #4 requires code to be available to judges (public or private). Include the repository URL (and private access details if private) clearly inside **Quest 2.14** and **Quest 3.3**, and confirm in Telegram/email how to grant private repo access if not open-sourced.
- [ ] **AI Tooling Allowance (`up to $20`):** Listed in the announcement deliverables (*"AI allowance claim, if applicable"*), though no dedicated subtask appears in Quest 3. Check your welcome email / Telegram group (or mention in Quest 3 if applicable) so you do not miss the claim process if using paid AI tooling.

---

## Pre-Submission Engineering, Demo & README QA

- [ ] **User-facing product:** Clearly not an infrastructure-only tool; clearly distinct from any pre-existing project.
- [ ] **End-to-end flow verified:** Tested live end-to-end (not just `build` passing or static screenshots).
- [ ] **Fiber integration clarity:** Architecture & code show real Fiber usage (local node / own public server / testnet Hosted LSP — no assumption of a shared public hackathon LSP; no Hosted LSP on mainnet).
- [ ] **WASM headers (if using `@nervosnetwork/fiber-js`):** Required `COOP`/`COEP` headers verified on both local and hosted builds.
- [ ] **Fresh checkout test:** Clone into a clean folder and verify every `README.md` install/env/run command works without undocumented steps.
- [ ] **Honest disclosure of mocks:** `README.md`, Quest 2.14, Quest 3.4, and the demo video all match and clearly flag any mocked/simulated/incomplete steps.
- [ ] **Secrets hygiene:** No private keys, `.env` secrets, or real mainnet funds committed to git.
- [ ] **External links tested in incognito:** Hosted demo URL, demo video URL, diagram/screenshot links, and GitHub repo URL all open cleanly without unexpected login walls or permission errors.
