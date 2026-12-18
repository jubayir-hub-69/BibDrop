export interface DocSectionMeta {
  id: string;
  numeral: string;
  shortLabel: string;
  title: string;
}

export const DOC_SECTIONS: readonly DocSectionMeta[] = [
  { id: 'demo-video', numeral: '§01', shortLabel: 'Demo Video', title: 'Live Testnet Demo' },
  { id: 'guarantees', numeral: '§02', shortLabel: 'Guarantees', title: 'Guarantees & Boundaries' },
  { id: 'custody', numeral: '§03', shortLabel: 'Custody Matrix', title: 'Three-Party Custody Matrix' },
  { id: 'wire-inspector', numeral: '§04', shortLabel: 'Wire Inspector', title: 'HTLC Wire Inspector' },
  { id: 'envelope', numeral: '§05', shortLabel: 'Crypto Envelope', title: 'Cryptographic Envelope' },
  { id: 'state-machine', numeral: '§06', shortLabel: 'State & Failures', title: 'State Machine & Failure Explorer' },
  { id: 'invariants', numeral: '§07', shortLabel: 'Invariants & Scale', title: 'Security & Scale Invariants' },
  { id: 'pudge-proof', numeral: '§08', shortLabel: 'Testnet Dossier', title: 'Testnet Proof Dossier' },
  { id: 'reproduce', numeral: '§09', shortLabel: 'Reproduce', title: 'Reproduce Locally' },
] as const;

export interface WalkthroughChapter {
  startSeconds: number;
  timeLabel: string;
  label: string;
}

export const WALKTHROUGH_VIDEO = {
  videoId: 'N1BLfgekecg',
  title: 'Live Testnet End-to-End Walkthrough',
  iframeTitle: 'BibDrop Live CKB Pudge Testnet Walkthrough Video',
  durationLabel: '3:29',
  qualityLabel: '1080p60 · CKB Pudge',
  watchUrl: 'https://youtu.be/N1BLfgekecg',
  embedBaseUrl: 'https://www.youtube-nocookie.com/embed/N1BLfgekecg',
  posterMaxResUrl: 'https://i.ytimg.com/vi/N1BLfgekecg/maxresdefault.jpg',
  posterFallbackUrl: 'https://i.ytimg.com/vi/N1BLfgekecg/hqdefault.jpg',
} as const;

export const WALKTHROUGH_CHAPTERS: readonly WalkthroughChapter[] = [
  { startSeconds: 0, timeLabel: '0:00', label: 'Problem & 3-Party Model' },
  { startSeconds: 31, timeLabel: '0:31', label: 'Architecture & HTLC Protocol' },
  { startSeconds: 62, timeLabel: '1:02', label: 'Sponsor Console & 500 tCKB Channel' },
  { startSeconds: 91, timeLabel: '1:31', label: 'Wallet-Free Claim & Preimage Unlock' },
  { startSeconds: 139, timeLabel: '2:19', label: 'Free Repeat Visit & Ledger Audit' },
  { startSeconds: 162, timeLabel: '2:42', label: 'Gallery Outage Resilience' },
  { startSeconds: 186, timeLabel: '3:06', label: 'Scale, Security & Live Stack' },
] as const;

export const SPEC_METADATA: readonly { term: string; value: string }[] = [
  { term: 'Protocol', value: 'fnn v0.10.1' },
  { term: 'Network', value: 'CKB Pudge' },
  { term: 'Invoice', value: 'Fibt / sha256' },
  { term: 'Cipher', value: 'AES-256-GCM' },
  { term: 'KDF', value: 'HKDF-SHA256' },
  { term: 'Tests', value: '131 / 131' },
] as const;

export interface NormativeGuarantee {
  id: string;
  rule: 'MUST' | 'BOUNDARY' | 'NEVER';
  heading: string;
  statement: string;
  enforcedIn: string;
}

export const GUARANTEES: readonly NormativeGuarantee[] = [
  {
    id: 'G-01',
    rule: 'MUST',
    heading: 'Exact Payment & Decryption Guarantee',
    statement:
      'Fiber pays the photographer and releases the secret needed to unlock the selected photo. If the file needs repair after payment, the sponsor is not charged again for that claim.',
    enforcedIn: 'packages/shared/src/crypto.ts · api/src/claims/decrypt.ts',
  },
  {
    id: 'G-02',
    rule: 'BOUNDARY',
    heading: 'Sponsor-Side Budget Cap (Not On-Chain Escrow)',
    statement:
      'Per-event spending limits MUST be enforced as sponsor-side policy inside the Sponsor API SQLite WAL ledger (BEGIN IMMEDIATE with CHECK(reserved + spent <= cap)), not as an on-chain escrow contract.',
    enforcedIn: 'db/schema.sql · api/src/db/repository.ts',
  },
  {
    id: 'G-03',
    rule: 'BOUNDARY',
    heading: 'Gallery Outage Resilience (Not Offline Payment)',
    statement:
      'Stopping the photographer gallery server (:4020) after staging tests a gallery outage, not an offline payment. The Sponsor API (:4000) and both self-hosted Fiber v0.10.1 nodes (:8227 and :8229) stay online to settle HTLCs.',
    enforcedIn: 'seller/src/gallery-server.ts · api/src/claims/dispatcher.ts',
  },
  {
    id: 'G-04',
    rule: 'NEVER',
    heading: 'No Early Budget Release or Blind Payment Resend',
    statement:
      'An expired dispatch lease or a single "Payment session not found" response MUST move the claim to unknown_outcome while holding the reservation for operator review, reconciling solely via get_payment(originalHash) — NEVER releasing budget early or sending a second payment.',
    enforcedIn: 'api/src/reconcile/reconciler.ts · api/src/claims/dispatcher.ts',
  },
] as const;

export type CustodyLevel = 'holds' | 'transient' | 'never';

export interface CustodyCell {
  level: CustodyLevel;
  note: string;
}

export interface CustodyRow {
  artifact: string;
  sizeOrFormat: string;
  before: {
    runner: CustodyCell;
    sponsor: CustodyCell;
    photographer: CustodyCell;
    routing: CustodyCell;
  };
  after: {
    runner: CustodyCell;
    sponsor: CustodyCell;
    photographer: CustodyCell;
    routing: CustodyCell;
  };
}

/**
 * Verified directly against api/src/claims/decrypt.ts, api/src/routes/seller.ts,
 * and db/schema.sql.
 */
export const CUSTODY_ROWS: readonly CustodyRow[] = [
  {
    artifact: 'Runner Pass Token',
    sizeOrFormat: '#<token> -> HttpOnly cookie',
    before: {
      runner: { level: 'holds', note: 'QR fragment scrubbed via replaceState' },
      sponsor: { level: 'holds', note: 'SHA-256 hash + HttpOnly session' },
      photographer: { level: 'never', note: 'Zero visibility into pass tokens' },
      routing: { level: 'never', note: 'Off-chain HTTP only' },
    },
    after: {
      runner: { level: 'holds', note: 'Session cookie recovers paid photo' },
      sponsor: { level: 'holds', note: 'Binds 1 pass -> at most 1 claim' },
      photographer: { level: 'never', note: 'Zero visibility into pass tokens' },
      routing: { level: 'never', note: 'Off-chain HTTP only' },
    },
  },
  {
    artifact: 'Signed Fiber Invoice',
    sizeOrFormat: 'Fibt · sha256 · secp256k1 sig',
    before: {
      runner: { level: 'never', note: 'Wallet-free UI hides raw invoices' },
      sponsor: { level: 'holds', note: 'Validated via parse_invoice on stage' },
      photographer: { level: 'holds', note: 'Minted locally on Seller fnn :8229' },
      routing: { level: 'never', note: 'Not broadcast before send_payment' },
    },
    after: {
      runner: { level: 'never', note: 'Receives masked payment_hash receipt' },
      sponsor: { level: 'holds', note: 'Retained in offers.invoice_raw' },
      photographer: { level: 'holds', note: 'Marked Paid on Seller fnn :8229' },
      routing: { level: 'never', note: 'Sees payment_hash per hop only' },
    },
  },
  {
    artifact: 'payment_preimage',
    sizeOrFormat: '32 B HTLC secret',
    before: {
      runner: { level: 'never', note: 'Never exposed to runner browser' },
      sponsor: { level: 'never', note: 'Stage API rejects (400 FORBIDDEN_FIELD)' },
      photographer: { level: 'holds', note: 'Sealed locally + inside Seller fnn' },
      routing: { level: 'never', note: 'Unknown before HTLC fulfillment' },
    },
    after: {
      runner: { level: 'never', note: 'Masked receipt only (0x2694...3cb8)' },
      sponsor: { level: 'holds', note: 'Sealed in claims; internal crypto buffers zeroed' },
      photographer: { level: 'holds', note: 'Retained sealed for free blob repair' },
      routing: { level: 'transient', note: 'Revealed on hop settle; useless without secret' },
    },
  },
  {
    artifact: 'derivation_secret',
    sizeOrFormat: '32 B offer-bound secret',
    before: {
      runner: { level: 'never', note: 'Never exposed to runner browser' },
      sponsor: { level: 'holds', note: 'Sealed at rest (offer:<id>)' },
      photographer: { level: 'transient', note: 'Generated at pack; crypto key buffers zeroed' },
      routing: { level: 'never', note: 'Never enters Fiber network' },
    },
    after: {
      runner: { level: 'never', note: 'Never exposed to runner browser' },
      sponsor: { level: 'transient', note: 'Unsealed per download; derived key buffer zeroed' },
      photographer: { level: 'never', note: 'Fresh secret minted only on repair' },
      routing: { level: 'never', note: 'Never enters Fiber network' },
    },
  },
  {
    artifact: 'Ciphertext Blob',
    sizeOrFormat: 'Disk: CT[N] || Tag[16] · DB: IV[12]',
    before: {
      runner: { level: 'never', note: 'Encrypted blob stays server-side' },
      sponsor: { level: 'holds', note: 'Disk BlobStore + SHA-256 + auth_tag_hex' },
      photographer: { level: 'transient', note: 'Uploaded multipart during staging' },
      routing: { level: 'never', note: 'Off-chain storage only' },
    },
    after: {
      runner: { level: 'never', note: 'Receives authenticated JPEG plaintext' },
      sponsor: { level: 'holds', note: 'Verified via SHA-256 + GCM tag per download' },
      photographer: { level: 'never', note: 'Re-encrypted only if needs_repair' },
      routing: { level: 'never', note: 'Off-chain storage only' },
    },
  },
  {
    artifact: 'Watermarked Preview',
    sizeOrFormat: 'EXIF-free WebP',
    before: {
      runner: { level: 'holds', note: 'Authorized via pass session cookie' },
      sponsor: { level: 'holds', note: 'Served on /api/claim/offers/:id/preview' },
      photographer: { level: 'holds', note: 'Generated locally via sharp' },
      routing: { level: 'never', note: 'Off-chain HTTP only' },
    },
    after: {
      runner: { level: 'holds', note: 'Visible alongside unlocked master' },
      sponsor: { level: 'holds', note: 'Retained for event audit' },
      photographer: { level: 'holds', note: 'Retained in local gallery cache' },
      routing: { level: 'never', note: 'Off-chain HTTP only' },
    },
  },
  {
    artifact: 'Stripped Full-Res Master',
    sizeOrFormat: 'EXIF/GPS-free JPEG',
    before: {
      runner: { level: 'never', note: 'Locked until HTLC preimage settles' },
      sponsor: { level: 'never', note: 'Cannot decrypt without payment_preimage' },
      photographer: { level: 'holds', note: 'Local stripped master for audit/repair' },
      routing: { level: 'never', note: 'Off-chain only' },
    },
    after: {
      runner: { level: 'holds', note: 'Downloaded full-res (N x free repeats)' },
      sponsor: { level: 'transient', note: 'Decrypted in memory, streamed no-store' },
      photographer: { level: 'holds', note: 'Local stripped master retained' },
      routing: { level: 'never', note: 'Off-chain only' },
    },
  },
] as const;

export type DiagramNodeKey =
  | 'sellerGallery'
  | 'sellerFnn'
  | 'sponsorApi'
  | 'sponsorFnn'
  | 'runner';

export type DiagramEdgeKey =
  | 'galleryToFnn'
  | 'galleryToApi'
  | 'runnerToApi'
  | 'apiToSponsorFnn'
  | 'sponsorToSellerFnn'
  | 'sellerToSponsorFnn'
  | 'sponsorFnnToApi'
  | 'apiToRunner';

export interface WireStep {
  step: number;
  code: string;
  title: string;
  phaseLabel: string;
  summary: string;
  activeNodes: readonly DiagramNodeKey[];
  activeEdges: readonly DiagramEdgeKey[];
  callTitle: string;
  callSnippet: string;
  dbTransition: string;
  invariant: string;
  evidenceLabel: string;
  evidenceHash: string;
}

export const WIRE_STEPS: readonly WireStep[] = [
  {
    step: 1,
    code: 'STEP 01',
    title: 'Strip EXIF & Mint SHA-256 Invoice',
    phaseLabel: 'Stage & Seal',
    summary:
      'Photographer workstation strips EXIF/GPS metadata with sharp, generates a 32-byte payment_preimage, and mints a signed Fibt sha256 invoice on its own Fiber node.',
    activeNodes: ['sellerGallery', 'sellerFnn'],
    activeEdges: ['galleryToFnn'],
    callTitle: 'Seller Gallery -> Seller fnn (:8229) JSON-RPC',
    callSnippet: `new_invoice({
  amount: "0x5f5e100",       // 1 tCKB (100,000,000 shannons)
  currency: "Fibt",
  hash_algorithm: "sha256",
  payment_preimage: "0x<32B local secret>",
  expiry: "0xe10"            // 3600s
})`,
    dbTransition:
      'Seller local SQLite stores sealed payment_preimage + stripped master path; Sponsor DB untouched.',
    invariant:
      'payment_preimage stays strictly inside the Seller trust boundary and is never transmitted pre-settlement.',
    evidenceLabel: 'Recorded in Gate 01 (restart persistence)',
    evidenceHash: 'hash 0xafb6226e...f63f3ce1 · preimage 0x2694db...123cb8',
  },
  {
    step: 2,
    code: 'STEP 02',
    title: 'Encrypt Master & Stage Offer',
    phaseLabel: 'Stage & Seal',
    summary:
      'Seller derives the offer AES-256-GCM key via HKDF(payment_preimage || derivation_secret) with immutable AAD, then stages ciphertext, watermarked preview, and signed invoice.',
    activeNodes: ['sellerGallery', 'sponsorApi'],
    activeEdges: ['galleryToApi'],
    callTitle: 'POST /api/seller/offers/stage (multipart/form-data)',
    callSnippet: `parts: [metadata JSON, encrypted.bin, preview.webp]
Sponsor API -> Sponsor fnn.parse_invoice({ invoice })
Checks: signature !== null, Fibt, sha256, payee_public_key,
        amount === event.priceShannons, bounded expiry`,
    dbTransition:
      'offers INSERT (status = "staged", sealed_derivation_secret, ciphertext_sha256, auth_tag_hex) + auto-link pass_offers.',
    invariant:
      'Rejects payment_preimage or plaintext fields with 400 FORBIDDEN_FIELD; rejects unsigned invoices (signature === null).',
    evidenceLabel: 'Recorded in Gate 02 (632 B EXIF stripped)',
    evidenceHash: 'offer staged · invoice 0x97473d...b3fa3a',
  },
  {
    step: 3,
    code: 'STEP 03',
    title: 'Gallery Outage Boundary (:4020 Stopped)',
    phaseLabel: 'Gallery Outage',
    summary:
      'After staging completes, the photographer can shut down Seller Gallery (:4020) completely. Only Seller fnn (:8229), Sponsor API (:4000), and Sponsor fnn (:8227) remain online.',
    activeNodes: ['sellerFnn', 'sponsorApi', 'sponsorFnn'],
    activeEdges: [],
    callTitle: 'Seller Gallery (:4020) -> STOPPED (ECONNREFUSED)',
    callSnippet: `GET /api/gallery/health -> offline (GalleryOfflineView active)
Seller fnn :8229        -> ChannelReady (local 1 tCKB / remote 399 tCKB)
Sponsor API :4000       -> serving previews, passes & claims uninterrupted`,
    dbTransition: 'No DB change; already-staged offers remain status = "staged" and claimable.',
    invariant:
      'Gallery storefront outage never blocks runner claims or photographer payouts (not an offline payment — Fiber nodes stay online).',
    evidenceLabel: 'Recorded in Gates 02 & 03 (:4020 stopped)',
    evidenceHash: 'Gate 02 settled 270 ms · Gate 03 settled 213 ms & 214 ms',
  },
  {
    step: 4,
    code: 'STEP 04',
    title: 'Wallet-Free Bib Pass Redemption',
    phaseLabel: 'Runner Claim',
    summary:
      'Runner opens /claim#<token> from a printed QR pass. The browser immediately scrubs the fragment via history.replaceState and exchanges the token for an HttpOnly session cookie.',
    activeNodes: ['runner', 'sponsorApi'],
    activeEdges: ['runnerToApi'],
    callTitle: 'POST /api/passes/session -> Set-Cookie: bibdrop_pass_session',
    callSnippet: `window.history.replaceState(null, "", "/claim")
POST /api/passes/session { token }
<- 200 OK · HttpOnly; SameSite=Lax; Path=/
GET /api/claim/me -> authorized watermarked previews`,
    dbTransition:
      'pass_sessions INSERT (session_hash = SHA-256(cookie)); raw pass token never stored in plaintext or browser web storage.',
    invariant:
      'Zero wallet onboarding, zero token leakage in Referer/history, strict Origin/Referer CSRF check on state mutations.',
    evidenceLabel: 'Recorded in Gate 04 (390x844 Mobile E2E)',
    evidenceHash: 'URL scrubbed to /claim · bib 1001 · alertCount = 0',
  },
  {
    step: 5,
    code: 'STEP 05',
    title: 'Atomic Reserve & Dispatch Lease',
    phaseLabel: 'Fiber HTLC Unlock',
    summary:
      'Runner clicks Claim on one shot. Sponsor API atomically checks the sponsor-side cap in SQLite WAL, persists payment_hash before touching Fiber, and leases the claim for bounded dispatch.',
    activeNodes: ['runner', 'sponsorApi'],
    activeEdges: ['runnerToApi'],
    callTitle: 'POST /api/claim { offerId } -> 202 Accepted',
    callSnippet: `BEGIN IMMEDIATE;
  CHECK(reserved_shannons + spent_shannons + price + max_fee <= cap_shannons)
  INSERT claims (payment_hash, payout_status='pending', delivery_status='locked')
  INSERT ledger_entries (entry_type='reserve', delta_reserved = +price+max_fee)
COMMIT;
-> dispatcher claims lease (payout_status='dispatching')`,
    dbTransition:
      'payout_status: pending -> dispatching · delivery_status: locked · ledger: reserve (+1.001 tCKB).',
    invariant:
      'UNIQUE(event_id, pass_hash) + active payment_hash index deduplicates concurrent taps; payment_hash persisted before RPC.',
    evidenceLabel: 'Recorded in Gate 03 (2.002 tCKB cap)',
    evidenceHash: 'Pass #3 blocked with 409 CAP_REACHED (0 Fiber calls)',
  },
  {
    step: 6,
    code: 'STEP 06',
    title: 'Fiber HTLC Payment Dispatch',
    phaseLabel: 'Fiber HTLC Unlock',
    summary:
      'Bounded claim dispatcher calls send_payment on Sponsor fnn with single-part routing (max_parts: 0x1). Sponsor fnn locks a SHA-256 HTLC on the Pudge channel; Seller fnn fulfills it.',
    activeNodes: ['sponsorApi', 'sponsorFnn', 'sellerFnn'],
    activeEdges: ['apiToSponsorFnn', 'sponsorToSellerFnn'],
    callTitle: 'Sponsor API -> Sponsor fnn (:8227) -> Seller fnn (:8229)',
    callSnippet: `send_payment({
  invoice: offer.invoiceRaw,
  max_fee_amount: "0x186a0",  // 0.001 tCKB
  max_fee_rate: "0x5",        // 0.5%
  max_parts: "0x1",
  allow_self_payment: false
})`,
    dbTransition:
      'payout_status: dispatching -> inflight (or unknown_outcome on timeout/expired lease — reservation held).',
    invariant:
      'MAX_CONCURRENT_PAYMENTS <= 64 stays safely under Fiber MAX_TLC_NUMBER_IN_FLIGHT = 125; never resends on ambiguity.',
    evidenceLabel: 'Recorded on Channel 0x051cb6...0a08c5',
    evidenceHash: 'Gate 03 Pass #1: 213 ms · Pass #2: 214 ms (0 fee)',
  },
  {
    step: 7,
    code: 'STEP 07',
    title: 'Preimage Reveal, Verify & Settle',
    phaseLabel: 'Fiber HTLC Unlock',
    summary:
      'Seller fnn reveals the 32-byte payment_preimage to claim the HTLC. Sponsor API verifies SHA-256(preimage) === payment_hash, seals the preimage at rest, refunds unused fee reserve, and emits SSE.',
    activeNodes: ['sellerFnn', 'sponsorFnn', 'sponsorApi'],
    activeEdges: ['sellerToSponsorFnn', 'sponsorFnnToApi'],
    callTitle: 'get_payment({ payment_hash }) -> status: "Success"',
    callSnippet: `Result: { status: "Success", payment_preimage: "0x...", fee: "0x0" }
Verify: sha256(payment_preimage) === claim.payment_hash
BEGIN IMMEDIATE: seal preimage(claim:<id>), spent += price + actual_fee,
                 reserved -= reserved_active, fee_reconciled = 1`,
    dbTransition:
      'payout_status: succeeded · delivery_status: unlocked · ledger: settle + fee_refund (reconciliationInvariantOk = true).',
    invariant:
      'Fee reconciliation executes strictly once (fee_reconciled = 1); channel balance moves atomically on Pudge testnet.',
    evidenceLabel: 'Recorded in Gate 04 (Live Browser SSE)',
    evidenceHash: 'hash 0x77439d...d21a70 · balance 396/4 -> 395/5 tCKB',
  },
  {
    step: 8,
    code: 'STEP 08',
    title: 'HKDF Decrypt & Free Re-Download',
    phaseLabel: 'Free Re-Download',
    summary:
      'Runner downloads the full-resolution master. Sponsor API verifies blob SHA-256 and trailing GCM tag, derives the 32-byte AES key in memory (zeroing temporary key buffers in finally), and streams the JPEG with Cache-Control: no-store.',
    activeNodes: ['sponsorApi', 'runner'],
    activeEdges: ['apiToRunner'],
    callTitle: 'GET /api/claim/download -> 200 image/jpeg (Cache-Control: no-store)',
    callSnippet: `decryptOfferBlobWithPreimage(blobStore, sponsorSealKey, offer, preimage)
1. Check bytes === ciphertextBytes & sha256 === ciphertextSha256
2. Check trailing 16B === offer.authTagHex
3. HKDF-SHA256 (zeroes IKM/key buffers) -> AES-256-GCM open(AAD) -> stream JPEG`,
    dbTransition:
      'delivery_status: unlocked -> delivered · download_count++ (repeat visits & reloads pay 0 additional shannons).',
    invariant:
      'Corrupted/missing ciphertext marks delivery_status = needs_repair (503) while payout_status stays succeeded — seller repairs at zero second charge.',
    evidenceLabel: 'Recorded in Gate 04 (Repeat Download)',
    evidenceHash: 'bib-1001-1001-a.jpg (79,137 B) · downloadCount = 2 · Paid = 1',
  },
] as const;

export interface EnvelopeSegment {
  id: string;
  group: 'kdf' | 'blob';
  label: string;
  bytes: string;
  flexWeight: number;
  tone: 'brand' | 'accent' | 'neutral' | 'success';
  source: string;
  custodian: string;
  availability: string;
  bindingRule: string;
}

export const ENVELOPE_SEGMENTS: readonly EnvelopeSegment[] = [
  {
    id: 'preimage',
    group: 'kdf',
    label: 'payment_preimage',
    bytes: '32 B',
    flexWeight: 2.2,
    tone: 'brand',
    source: 'Generated locally by Seller before calling new_invoice(hash_algorithm: "sha256").',
    custodian: 'Seller fnn pre-settlement; sealed in Sponsor claims.sealed_preimage post-settlement.',
    availability: 'Revealed to Sponsor ONLY when Fiber HTLC reaches status = "Success".',
    bindingRule: 'First 32 bytes of HKDF IKM; verified against SHA-256(preimage) === offer.payment_hash.',
  },
  {
    id: 'derivation-secret',
    group: 'kdf',
    label: 'derivation_secret',
    bytes: '32 B',
    flexWeight: 2.2,
    tone: 'accent',
    source: '32 random bytes generated per offer during Seller pack; internal key buffers zeroed in finally.',
    custodian: 'Sponsor API sealed at rest in offers.sealed_derivation_secret (context "offer:<id>").',
    availability: 'Present on Sponsor API at staging time; NEVER crosses the Fiber network.',
    bindingRule: 'Second 32 bytes of HKDF IKM; ensures routing nodes cannot derive the photo key from preimage alone.',
  },
  {
    id: 'hkdf-salt-info',
    group: 'kdf',
    label: 'salt + info',
    bytes: '32 B + var',
    flexWeight: 1.5,
    tone: 'neutral',
    source: 'Deterministic length-prefixed labels: "bibdrop:v1:hkdf-salt" & "bibdrop:v1:offer-key".',
    custodian: 'Recomputed from immutable (eventId, offerId) columns on both Seller and Sponsor.',
    availability: 'Known at pack and decrypt time.',
    bindingRule: 'Domain-separates every derived 32-byte AES-256-GCM key to one exact event and offer ID.',
  },
  {
    id: 'aad',
    group: 'kdf',
    label: 'Offer AAD',
    bytes: 'length-prefixed',
    flexWeight: 1.6,
    tone: 'neutral',
    source: 'lenPrefixed("bibdrop:v1:aad", eventId, offerId, photographerId, priceShannons).',
    custodian: 'Constructed strictly from verified DB columns during AES-256-GCM open.',
    availability: 'Verified on every decryption attempt.',
    bindingRule: 'Prevents cross-offer, cross-photographer, or price-tampering substitution attacks.',
  },
  {
    id: 'iv',
    group: 'blob',
    label: 'GCM IV',
    bytes: '12 B',
    flexWeight: 1.3,
    tone: 'brand',
    source: 'Fresh CSPRNG 96-bit nonce per encryption/repair pass, stored in offers.iv_hex.',
    custodian: 'Sponsor API DB metadata.',
    availability: 'Staged with offer; regenerated on repair.',
    bindingRule: 'Never reused with the same (preimage, derivation_secret) pair.',
  },
  {
    id: 'ciphertext',
    group: 'blob',
    label: 'AES-256-GCM Ciphertext',
    bytes: 'N B',
    flexWeight: 3.4,
    tone: 'success',
    source: 'Encrypted EXIF/GPS-stripped full-resolution JPEG master stored in BlobStore.',
    custodian: 'Sponsor API local disk (offers.encrypted_rel_path); verified against ciphertext_sha256.',
    availability: 'Staged before gallery shutdown; unreadable without settled payment_preimage.',
    bindingRule: 'Exact byte-length + full SHA-256 digest checked before AES-GCM decryption begins.',
  },
  {
    id: 'auth-tag',
    group: 'blob',
    label: 'GCM Tag',
    bytes: '16 B',
    flexWeight: 1.5,
    tone: 'accent',
    source: 'Trailing 16-byte authentication tag appended to ciphertextWithTag and indexed in auth_tag_hex.',
    custodian: 'Sponsor API disk blob + DB column.',
    availability: 'Checked on every download and repair verification.',
    bindingRule: 'Any 1-bit flip in blob or AAD fails open and flags delivery_status = needs_repair (503).',
  },
] as const;

export type ScenarioId = 'happy' | 'crash' | 'outage' | 'repair' | 'cap';

export type PayoutNodeId =
  | 'pending'
  | 'dispatching'
  | 'inflight'
  | 'unknown_outcome'
  | 'succeeded'
  | 'failed';

export type DeliveryNodeId = 'locked' | 'unlocked' | 'delivered' | 'needs_repair';

export interface FailureScenario {
  id: ScenarioId;
  tabLabel: string;
  title: string;
  summary: string;
  activePayoutNodes: readonly PayoutNodeId[];
  activeDeliveryNodes: readonly DeliveryNodeId[];
  activeEdgeIds: readonly string[];
  tone: 'success' | 'warning' | 'danger' | 'brand';
  rows: {
    trigger: string;
    codePath: string;
    budgetEffect: string;
    runnerSees: string;
    evidence: string;
  };
}

export const FAILURE_SCENARIOS: readonly FailureScenario[] = [
  {
    id: 'happy',
    tabLabel: 'Happy Path',
    title: 'Instant HTLC Settlement & Free Repeat Download',
    summary:
      'Runner claims one finish-line shot; Sponsor reserves price + max_fee, pays Seller fnn once, refunds unused fee, unlocks master via SSE, and serves repeat downloads free.',
    activePayoutNodes: ['pending', 'dispatching', 'inflight', 'succeeded'],
    activeDeliveryNodes: ['locked', 'unlocked', 'delivered'],
    activeEdgeIds: [
      'p-pending-dispatching',
      'p-dispatching-inflight',
      'p-inflight-succeeded',
      'd-locked-unlocked',
      'd-unlocked-delivered',
    ],
    tone: 'success',
    rows: {
      trigger: 'Runner taps Claim on an authorized staged offer within sponsor cap.',
      codePath: 'api/src/routes/claim.ts -> api/src/claims/dispatcher.ts -> api/src/claims/decrypt.ts',
      budgetEffect: 'reserved +1.001 tCKB -> spent +1.000 tCKB, reserved 0 (0.001 tCKB fee refunded once).',
      runnerSees: '202 Accepted -> SSE unlocked -> 200 image/jpeg (Repeat refresh: 200 free, Paid stays 1).',
      evidence: 'Gate 04 Live Browser E2E (0x77439d...d21a70 · 79,137 B JPEG · balance 396/4 -> 395/5 tCKB).',
    },
  },
  {
    id: 'crash',
    tabLabel: 'Crash & Timeout',
    title: 'Ambiguous RPC Timeout or Expired Dispatch Lease',
    summary:
      'Because payment_hash is persisted before send_payment, any transport timeout, worker crash, or expired lease moves the claim to unknown_outcome while holding reserved budget for operator review.',
    activePayoutNodes: ['pending', 'dispatching', 'inflight', 'unknown_outcome', 'succeeded'],
    activeDeliveryNodes: ['locked', 'unlocked'],
    activeEdgeIds: [
      'p-pending-dispatching',
      'p-dispatching-unknown',
      'p-inflight-unknown',
      'p-unknown-succeeded',
      'd-locked-unlocked',
    ],
    tone: 'warning',
    rows: {
      trigger: 'send_payment times out, process crashes mid-dispatch, or lease expires with "Payment session not found".',
      codePath: 'api/src/reconcile/reconciler.ts (reconcileClaim) · api/src/claims/dispatcher.ts',
      budgetEffect: 'Reservation stays HELD in reserved_active_shannons (blocks cap overspend); released ONLY on definitive Fiber Failed.',
      runnerSees: 'Status stays reconciling / Needs Review; refreshing or re-posting returns existing claim (0 second send_payment).',
      evidence: 'Gate 01 Restart Persistence (0xafb6226e...f63f3ce1) + offline reconciler tests (app-e2e.test.ts #13).',
    },
  },
  {
    id: 'outage',
    tabLabel: 'Gallery Outage',
    title: 'Photographer Gallery (:4020) Stopped After Staging',
    summary:
      'Shutting down the photographer web server (:4020) after staging does not affect runner claiming or Fiber settlement because encrypted blobs live on Sponsor API and Seller fnn (:8229) remains online.',
    activePayoutNodes: ['pending', 'dispatching', 'inflight', 'succeeded'],
    activeDeliveryNodes: ['locked', 'unlocked', 'delivered'],
    activeEdgeIds: [
      'p-pending-dispatching',
      'p-dispatching-inflight',
      'p-inflight-succeeded',
      'd-locked-unlocked',
      'd-unlocked-delivered',
    ],
    tone: 'brand',
    rows: {
      trigger: 'Photographer stops seller gallery (:4020) after staging; /seller shows GalleryOfflineView.',
      codePath: 'seller/src/gallery-server.ts (offline) · api/src/claims/dispatcher.ts (unaffected)',
      budgetEffect: 'Normal settlement (reserved -> spent) on Sponsor fnn :8227 <-> Seller fnn :8229 channel.',
      runnerSees: '202 Accepted -> 200 image/jpeg with zero disruption (gallery outage, not an offline payment).',
      evidence: 'Gate 02 (270 ms, 0x97473d...b3fa3a) & Gate 03 (213 ms & 214 ms with :4020 stopped).',
    },
  },
  {
    id: 'repair',
    tabLabel: 'Corrupted Blob Repair',
    title: 'Post-Payment Integrity Fault Repaired Without Double Charge',
    summary:
      'Decoupled delivery_status detects missing or corrupted ciphertext on disk without altering payout_status = succeeded. Seller re-encrypts its local stripped master using the original sealed preimage.',
    activePayoutNodes: ['succeeded'],
    activeDeliveryNodes: ['unlocked', 'needs_repair', 'delivered'],
    activeEdgeIds: ['d-unlocked-repair', 'd-repair-unlocked', 'd-unlocked-delivered'],
    tone: 'warning',
    rows: {
      trigger: 'Blob byte-length, SHA-256 digest, or 16 B GCM auth tag fails during GET /api/claim/download.',
      codePath: 'seller/src/pack.ts -> POST /api/seller/offers/:offerId/repair -> api/src/claims/decrypt.ts',
      budgetEffect: 'ZERO budget change (payout_status stays succeeded; ledger logs repair_flagged -> repair_resolved).',
      runnerSees: '503 DELIVERY_NEEDS_REPAIR ("no additional payment will be charged") -> 200 image/jpeg after test-decrypt repair.',
      evidence: 'Gate 03 Live Testnet E2E (corrupted blob 503 -> seller repair -> 200, balance unchanged).',
    },
  },
  {
    id: 'cap',
    tabLabel: 'Cap Race',
    title: 'Sponsor-Side Cap Reached Under Concurrent Burst',
    summary:
      'When multiple passes race for the final sponsored slot, SQLite BEGIN IMMEDIATE serializes reservations and rejects excess passes before creating a claim row or touching Fiber.',
    activePayoutNodes: [],
    activeDeliveryNodes: ['locked'],
    activeEdgeIds: [],
    tone: 'danger',
    rows: {
      trigger: 'reserved_shannons + spent_shannons + price + max_fee > cap_shannons (e.g. Pass #3 on a 2.002 tCKB cap).',
      codePath: 'api/src/db/repository.ts (reserveClaim) · db/schema.sql CHECK constraint',
      budgetEffect: 'Zero shannons reserved, zero shannons spent, zero Fiber RPC session created.',
      runnerSees: '409 Conflict (CAP_REACHED: "Sponsor free photo budget is full").',
      evidence: 'Gate 03 Pass #3 (live testnet 409 CAP_REACHED) + 200-runner burst test (cap=25, maxInFlight=6).',
    },
  },
] as const;

export interface InvariantRow {
  code: string;
  title: string;
  summary: string;
  location: string;
}

export const INVARIANT_ROWS: readonly InvariantRow[] = [
  {
    code: 'INV-01',
    title: 'Atomic SQLite WAL Ledger',
    summary:
      'Every reserve, settlement, fee refund, release, and cap edit executes inside BEGIN IMMEDIATE with synchronous = FULL, CHECK(reserved + spent <= cap), bigint safeIntegers, and continuous reconciliationInvariantOk verification.',
    location: 'db/schema.sql · api/src/db/repository.ts',
  },
  {
    code: 'INV-02',
    title: 'Strict Fiber v0.10.1 Invoice Validation',
    summary:
      'Compensates for parse_invoice accepting unsigned payloads by rejecting signature === null, enforcing Fibt, hash_algorithm = sha256, exact payee pubkey, exact shannon amount, bounded expiry, and single-part routing (max_parts: 0x1).',
    location: 'api/src/fiber/invoice-validator.ts · api/src/fiber/client.ts',
  },
  {
    code: 'INV-03',
    title: 'Conservative Crash & Lease Recovery',
    summary:
      'payment_hash is persisted before send_payment. Ambiguous timeouts or expired dispatch leases hold the reservation in unknown_outcome for operator review and poll solely via get_payment(originalHash) — never releasing budget early or resending.',
    location: 'api/src/reconcile/reconciler.ts',
  },
  {
    code: 'INV-04',
    title: 'Zero-Second-Charge Ciphertext Repair',
    summary:
      'Decoupled delivery_status flags corrupted or missing blobs (503 DELIVERY_NEEDS_REPAIR) while payout_status stays succeeded. Seller re-encrypts using its sealed original preimage; Sponsor API test-decrypts before committing.',
    location: 'api/src/claims/decrypt.ts · seller/src/pack.ts',
  },
  {
    code: 'INV-05',
    title: 'Zero-Leak Web Auth & Metadata Privacy',
    summary:
      'Runner #token fragments are scrubbed via history.replaceState before exchanging for HttpOnly, SameSite=Lax cookies. Origin/Referer CSRF guards protect mutations, sharp strips EXIF/GPS, and CSV exports neutralize formula injection.',
    location: 'web/src/pages/claim/pass-token.ts · api/src/security/',
  },
  {
    code: 'INV-06',
    title: '1 to 2,000+ Runner Production Scale',
    summary:
      'Single-transaction batchCreatePasses(2000) completes in ~18.6 ms with O(N+M) auto-linking, composite indexes, bounded MAX_CONCURRENT_PAYMENTS (<= 64, under Fiber MAX_TLC_NUMBER_IN_FLIGHT = 125), paginated QR printing, and streaming CSV.',
    location: 'tests/scale-and-invariants.test.ts',
  },
] as const;

export interface OnChainProofRow {
  code: string;
  label: string;
  blockChip: string;
  detail: string;
  hash: string;
  explorerUrl?: string;
}

export const ON_CHAIN_PROOFS: readonly OnChainProofRow[] = [
  {
    code: 'P-01',
    label: 'Sponsor Faucet Funding TX',
    blockChip: 'block 0x16545e6',
    detail: '10,000 tCKB · committed on CKB Pudge',
    hash: '0x09384272ad1fc57d80a173bf35fb4ec422192d1b7d3e0d47f155d7811ee5f299',
    explorerUrl:
      'https://testnet.explorer.nervos.org/transaction/0x09384272ad1fc57d80a173bf35fb4ec422192d1b7d3e0d47f155d7811ee5f299',
  },
  {
    code: 'P-02',
    label: 'Seller Faucet Funding TX',
    blockChip: 'block 0x16545ea',
    detail: '10,000 tCKB · committed on CKB Pudge',
    hash: '0x3ef1b277617aee7f920b535f276753c8dfc5f1ad9cd3ce4f65a54347ad0b97a0',
    explorerUrl:
      'https://testnet.explorer.nervos.org/transaction/0x3ef1b277617aee7f920b535f276753c8dfc5f1ad9cd3ce4f65a54347ad0b97a0',
  },
  {
    code: 'P-03',
    label: 'Fiber Channel Funding TX',
    blockChip: 'block 0x1654601',
    detail: '500 tCKB private channel · committed on CKB Pudge',
    hash: '0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e',
    explorerUrl:
      'https://testnet.explorer.nervos.org/transaction/0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e',
  },
  {
    code: 'P-04',
    label: 'Fiber Channel ID',
    blockChip: 'ChannelReady',
    detail: 'enabled: true · 100 tCKB V2 reserve per side (400 tCKB spendable)',
    hash: '0x051cb6d1cf9d7c444599d8fce244b607d6a58db9300c83f92716e140ad0a08c5',
  },
  {
    code: 'P-05',
    label: 'Channel Outpoint',
    blockChip: 'direct peer',
    detail: 'Sponsor 03da69...3cfa41 <-> Seller 03a972...8fa8ca',
    hash: '0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e00000000',
  },
] as const;

export interface LiveGateItem {
  gate: string;
  label: string;
  command: string;
  sponsorTckb: number;
  sellerTckb: number;
  balanceDelta: string;
  summary: string;
}

export const CHANNEL_INITIAL_SPONSOR = 400;

export const LIVE_GATES: readonly LiveGateItem[] = [
  {
    gate: 'Gate 01',
    label: 'Restart Persistence',
    command: 'npm run fiber:prove -- --verify-restart',
    sponsorTckb: 399,
    sellerTckb: 1,
    balanceDelta: '400/0 -> 399/1 tCKB',
    summary:
      'Settled 1 tCKB Fibt sha256 invoice (0xafb6226e...f63f3ce1, 0 shannon fee), stopped and restarted Sponsor fnn.exe, and confirmed get_payment still hydrated payment_preimage (0x2694db...123cb8) from RocksDB and decrypted identically.',
  },
  {
    gate: 'Gate 02',
    label: 'Cross-Service Gallery Outage Smoke',
    command: 'Compiled API + Seller + Native fnn',
    sponsorTckb: 398,
    sellerTckb: 2,
    balanceDelta: '399/1 -> 398/2 tCKB',
    summary:
      'Packed 632 B-EXIF finish-line JPEG, stopped Seller Gallery (:4020), settled in 270 ms (0x97473d...b3fa3a), downloaded EXIF-free JPEG twice (downloadCount = 2, Seller Paid = 1).',
  },
  {
    gate: 'Gate 03',
    label: '3-Pass / 2-Payout / Cap Block / Repair',
    command: 'npx tsx scripts/live-e2e-testnet.ts',
    sponsorTckb: 396,
    sellerTckb: 4,
    balanceDelta: '398/2 -> 396/4 tCKB',
    summary:
      'Staged 6 real 1 tCKB invoices under a 2.002 tCKB cap, stopped :4020, settled Pass #1 (213 ms) and Pass #2 (214 ms), blocked Pass #3 with 409 CAP_REACHED (0 Fiber session), and repaired a corrupted blob (503 -> 200) at zero second charge.',
  },
  {
    gate: 'Gate 04',
    label: 'Real Browser E2E (Desktop & Mobile)',
    command: 'Live Vite + API + Seller + fnn (Light & Dark)',
    sponsorTckb: 395,
    sellerTckb: 5,
    balanceDelta: '396/4 -> 395/5 tCKB',
    summary:
      'Redeemed /claim#<token> on 390x844 mobile (hash scrubbed immediately), settled via SSE (0x77439d...d21a70), downloaded bib-1001-1001-a.jpg (79,137 B), reloaded into Repeat Visit Recovered, and verified /seller Paid Invoices = 1.',
  },
] as const;
