---
description: Guardrails and reference pointers for the "Show Me the Use Case" Fiber Network Product Hackathon (Dec 2026).
---

# BibDrop — Hackathon Guardrails

This project is an entry for **Show Me the Use Case: Fiber Network Product Hackathon** (Nervos Community Catalyst / CKBA / BlockDev).

Before planning, scoping, implementing Fiber integration, or preparing submission materials, consult:
- [docs/hackathon/brief.md](docs/hackathon/brief.md) — rules, timeline, prizes, technical constraints, judging criteria, organizer updates
- [docs/hackathon/submission-checklist.md](docs/hackathon/submission-checklist.md) — CKBoost Quest 1–3 subtasks, deliverables, and pre-submission QA
- [docs/hackathon/resources.md](docs/hackathon/resources.md) — verified official/community links, SDKs, tutorials, faucet, and workshops

## Non-Negotiable Constraints

1. **Deadline (no extensions):** `Friday, 18 December 2026, 23:59 UTC` (`Saturday, 19 December 2026, 05:59 AM +06:00 / BST`). Late submissions without prior permission may be ineligible for prizes.
2. **Product, not infrastructure:** Build a viable, **user-facing product** solving a real problem for a defined audience. Infrastructure-only projects are ineligible. All entries are judged together (no separate tracks).
3. **New project only & no plagiarism:** Must be a brand-new project (not pre-existing or repurposed). Plagiarism causes disqualification.
4. **Functional demo required:** Written proposals alone do not qualify. Deliver a **hosted product interface** plus a **video walkthrough** showing one complete end-to-end user journey (including Fiber-connected functionality).
5. **No shared public LSP:** There is **no shared public Fiber LSP** for this hackathon. Run Fiber locally or on our own public server. (If Fiber features run locally, clearly show them working in the demo video and explain them alongside the hosted interface.)
6. **Hosted LSP & WASM caveats:**
   - Hosted LSP (`Fiber v0.11.0-rc1`) is for **devnet and testnet evaluation only** — never target mainnet with it (`v0.10.1` stable does not include Hosted LSP).
   - If embedding the browser WASM node (`@nervosnetwork/fiber-js`), configure the required **COOP/COEP** headers and account for WASM bundle size.
7. **Honest mocking disclosure:** Never disguise mocked/simulated steps as live Fiber/on-chain behavior. Explicitly document what fully works vs. what is mocked, simulated, or incomplete (in README, Quest 2/3, and the demo video).
8. **Code access:** Open source is not strictly required, but judges **must** have private access to review the codebase. Ensure README setup commands work cleanly from a fresh checkout.
9. **Submission via CKBoost only:** All submissions go through CKBoost (requires CKB Pudge testnet tokens from `https://faucet.nervos.org/`). **Never upload images or videos directly** into CKBoost quest fields — host them on GitHub or a file-sharing platform and paste openable external links.
10. **No raw AI-slop submissions:** AI tools are allowed (up to `$20` AI tooling allowance may be claimed on successful submissions), but **do not submit unedited AI-generated text** for CKBoost quests, and verify/understand all generated code and end-to-end flows locally.

## Judging Criteria (Optimize Every Decision Against These)

No numerical weights are published; submissions are judged on all 9:
1. Functional completeness
2. User flow and experience
3. Relevance to Fiber Network and CKB
4. Technical soundness
5. User friendliness
6. Market viability
7. Documentation quality
8. Practical usefulness
9. Potential for further development
