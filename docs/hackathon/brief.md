# Show Me the Use Case: Fiber Network Product Hackathon — Official Brief

> **Subtitle:** *Build products for the next stage of Fiber*
> **Captured:** 2026-12-17 (UTC+6 / BST)
> **Sources directly inspected:**
> - Nervos Talk announcement & replies (#1–#11): `https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371`
> - CKBoost campaign portal: `https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450`
> - Official Fiber Hackathon docs repo: `https://github.com/RetricSu/fiber-hackathon-docs/tree/master`

---

## 1. Overview & Organizers

- **Topic Title:** `Show Me the Use Case: Fiber Network Product Hackathon announcement!`
- **Category / Tags:** `Announcements & Meta` | `Hackathon`, `fiber`
- **Author:** `neon.bit`
- **Posted:** November 26, 2026
- **Last Edited:** November 27, 2026, 8:42 PM (4 edits)
- **Context:** Follow-up to the *Gone in 60ms: Fiber Network Infrastructure Hackathon*. While that earlier event focused on infrastructure gaps, this hackathon focuses on building **compelling, user-facing products on Fiber Network** that solve real user needs and show a **credible path to market**.
- **Organizers & Partners:**
  - **Organizer:** Nervos Community Catalyst (`CC`)
  - **Supported by:** Common Knowledge Base Association (`CKBA`), including teams from CKB DevRel, CKB, and Fiber
  - **Business Advisory Partner:** BlockDev (`https://x.com/blockdev_org`), providing VC advisors from:
    - **BRI Venture:** Markus Liman Rahardja (CEO)
    - **MDI Ventures:** Alvin Evander (Vice President)
- **Banner Summary:** `SHOW ME THE USE CASE! FIBER NETWORK PRODUCT HACKATHON` | `4TH - 18TH DECEMBER` | `PRIZE POOL $20k`
- **CKBoost Snapshot (as of 2026-12-17):** Status `active`, Difficulty `Easy`, `3` Quests, `203` completions on Registration (`20300` cumulative points shown in UI), `92%` campaign progress.

---

## 2. Timeline & Schedule

All official dates and deadlines are in **UTC**. Bangladesh time (`BST = UTC+6`) is shown in parentheses for convenience.

| Milestone | Official Date / Time (UTC) | Local Time (BST / UTC+6) | Notes |
| :--- | :--- | :--- | :--- |
| Registration Opens | 27 November 2026 | 27 November 2026 | Live on CKBoost (confirmed in Post #9) |
| Pre-hackathon Prep & Advice Sessions | 30 Nov – 4 Dec 2026 | 30 Nov – 4 Dec 2026 | 4 recorded YouTube sessions (see `resources.md`) |
| Hackathon Build Period | 4 – 18 December 2026 | 4 – 18 December 2026 | 2 weeks total |
| **Submission Deadline** | **Friday, 18 Dec 2026, 23:59 UTC** | **Saturday, 19 Dec 2026, 05:59 AM BST** | **No deadline extensions.** *(CKBoost UI shows `Ends: 12/19/2026` due to UTC+6 rollover.)* |
| Judging & Winner Announcement | Not specified | — | Not stated in the announcement or CKBoost page |
| Post-Hackathon VC Session | TBD | — | Prizewinning teams invited to a follow-up advice session with VC advisors (BlockDev / BRI Venture / MDI Ventures) |

---

## 3. Tracks, Themes & Prize Pool

### Tracks / Inspiration Areas
- **No formal categories or separate tracks.** All submissions are judged together.
- Suggested inspiration areas (examples only):
  - Regional and cross-border payments
  - Merchant checkout and commerce experiences
  - Gaming and digital goods
  - Social or community payments
  - Metered services and pay-as-you-go access

### Prize Pool Breakdown (`$20,000` Total)

| Award | Amount |
| :--- | :--- |
| 1st Place | `$6,500` |
| 2nd Place | `$4,000` |
| 3rd Place | `$3,000` |
| 4th Place | `$2,000` |
| 5th Place | `$1,000` |
| Commendation Prizes (5 projects × `$500`) | `$2,500` |
| Best Team | `$1,000` |
| **Total** | **`$20,000`** |

- **AI Tooling Allowance:** Successful submissions may claim **up to `$20`** as an AI tooling allowance.
- **CKBoost Rewards Tab Note:** Shows `0 CKB` / no UDT or token rewards configured in CKBoost vaults — prizes are distributed separately off-platform. Quest points: Registration (`100 pts`), Share your project details (`1000 pts`), Project submission (`1000 pts`).

---

## 4. Eligibility & Participation Criteria

- Open to both existing **CKB community developers** and **developers new to CKB**.
- **Individuals and teams** may enter.
  - Teams are strongly encouraged (members do not need to be developers; complementary product/business/design skills help).
  - Team size alone does **not** affect judging, **but a team is required for projects seeking post-hackathon support**, and there is a dedicated **Best Team (`$1,000`)** prize.
- **New projects only:** Pre-existing or repurposed projects are **not** eligible for prizes.
- **User-facing product focus:** Infrastructure-focused projects are **not** eligible.
- **CKBoost registration required:** Needed in order to submit and to receive important updates.
- **Testnet tokens required:** Participants need **CKB testnet tokens** from `https://faucet.nervos.org/` to complete quests on CKBoost.

---

## 5. Official Rules & Disqualifications

Verbatim rules (identical in Nervos Talk Post #1 and CKBoost Campaign Rules):

1. Individuals and teams may enter.
2. Only new projects are eligible for prizes. Pre-existing or repurposed projects are not eligible.
3. Projects must be viable user-facing products. Infrastructure-focused projects are not eligible for this hackathon.
4. Code does not have to be open source, but must be made privately available to the judges.
5. Plagiarism will result in disqualification and loss of prize eligibility.
6. All submissions must be made through CKBoost.
7. There can be no deadline extensions. Submissions added after the deadline without prior permission may be ineligible for prizes.

---

## 6. Technical & Product Requirements

- **Real User-Facing Product on Fiber:** Solve a real problem for a clearly defined audience using Fiber Network.
- **Functional Demo Required:** Written proposals alone will **not** qualify.
- **Fiber Setup & LSP Infrastructure (Critical):**
  - Fiber LSP infrastructure is available for developers to use, **but there is no shared public LSP service for this hackathon**.
  - Teams must plan to run the Fiber service their project needs **locally**, or on **their own public server**.
  - A **publicly hosted product interface + video demonstration** is sufficient. The video must show the product in action, including Fiber-connected functionality that may not be accessible through the hosted interface alone.
- **Hosted LSP Version & Network Constraint (from `fiber-hackathon-docs/resources.md`):**
  - Hosted LSP (`Fiber v0.11.0-rc1`) is for **devnet and testnet evaluation only** — do **not** use on mainnet.
  - `Fiber v0.10.1` (stable) does **not** include Hosted LSP.
- **Browser WASM Node Constraint:**
  - Browser apps running `@nervosnetwork/fiber-js` should plan for WASM runtime size and required **COOP/COEP** headers.
- **Code Access & Licensing:**
  - Does not have to be open source, **must** be privately available to judges for review.
- **Mocking & Incomplete Features:**
  - Clearly explain what fully works and explicitly identify any parts that are mocked, simulated, or incomplete.
- **AI Usage Policy & Guidance (Post #1 & Post #10 by `@chenyukang`):**
  - AI tools are permitted for research, development, and documentation (plus up to `$20` AI tooling allowance claim).
  - Unedited AI-generated content in quest submissions is easy to spot and **will not score highly**.
  - Keep scope focused, understand and review all AI-generated code, ensure demos run locally, test README setup commands from a fresh checkout, and verify end-to-end flows (do not stop at builds or screenshots).

---

## 7. High-Level Deliverables (Announcement Post)

1. Project summary
2. Target audience, market research, product-market fit, and user acquisition strategy
3. Team name and members
4. Hosted product interface
5. Video demonstration
6. Technical breakdown, including how the project uses Fiber
7. Future roadmap and go-to-market strategy
8. AI allowance claim, if applicable

*(For the exact 3 CKBoost Quests and all 21 subtasks, see [submission-checklist.md](submission-checklist.md).)*

---

## 8. Judging Criteria

No numerical weights or percentages are specified. Projects are evaluated on:

1. **Functional completeness**
2. **User flow and experience**
3. **Relevance to Fiber Network and CKB**
4. **Technical soundness**
5. **User friendliness**
6. **Market viability**
7. **Documentation quality**
8. **Practical usefulness**
9. **Potential for further development**

---

## 9. Organizer Updates & Thread Highlights (Posts #2–#11)

- **Post #7 (`JackyLHH`, Nov 27):** Topic pinned.
- **Post #9 (`neon.bit`, Nov 27 — Organizer Update):**
  - Registration opened on CKBoost.
  - Confirmed registration is required to submit and receive updates.
  - Announced warm-up presentations during registration week.
- **Post #10 (`neon.bit`, Dec 5, edited Dec 5, 9:15 PM — Organizer Update):**
  - Over **100 confirmed participants** at launch.
  - Reminded registrants to check their welcome email (which contains support channel details) and join the Build on CKB Telegram group (`https://t.me/+FpFa74ubID4xNzg0`) if they did not receive it.
  - Announced **Quest 2** (*Share your project details*) is live; noted final submission quest (**Quest 3**) opens in the final week (now open on CKBoost).
  - Published the 4 YouTube workshop recordings (listed in `resources.md`).
  - Shared **AI Do's and Don'ts** from `@chenyukang` (summarized in Section 6 above).
- **Other posts (#2–#6, #8, #11):** Community enthusiasm/comments (Post #11 by `Ahmed_Touihri`, ~Dec 16, noted submitting their project *FiberGuard Escro*).
