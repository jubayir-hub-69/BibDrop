import {
  ArrowRight,
  BookOpen,
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  KeyRound,
  Layers,
  Lock,
  RefreshCw,
  Shield,
  ShieldCheck,
  Terminal,
  Ticket,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getSponsorHealth } from '../../api/claim-api';
import { CopyButton } from '../../components/CopyButton';
import { CryptoPipelineSvg, ProtocolDiagramSvg } from './ProtocolDiagramSvg';
import './docs.css';

type EnvStatus = 'loading' | 'online' | 'offline';

interface OnChainProofRow {
  label: string;
  detail: string;
  hash: string;
  explorerUrl?: string;
}

const ON_CHAIN_PROOFS: readonly OnChainProofRow[] = [
  {
    label: 'Sponsor Faucet Funding TX',
    detail: '10,000 tCKB · committed · block 0x16545e6',
    hash: '0x09384272ad1fc57d80a173bf35fb4ec422192d1b7d3e0d47f155d7811ee5f299',
    explorerUrl:
      'https://pudge.explorer.nervos.org/transaction/0x09384272ad1fc57d80a173bf35fb4ec422192d1b7d3e0d47f155d7811ee5f299',
  },
  {
    label: 'Seller Faucet Funding TX',
    detail: '10,000 tCKB · committed · block 0x16545ea',
    hash: '0x3ef1b277617aee7f920b535f276753c8dfc5f1ad9cd3ce4f65a54347ad0b97a0',
    explorerUrl:
      'https://pudge.explorer.nervos.org/transaction/0x3ef1b277617aee7f920b535f276753c8dfc5f1ad9cd3ce4f65a54347ad0b97a0',
  },
  {
    label: 'Fiber Channel Funding TX',
    detail: '500 tCKB private channel · committed · block 0x1654601',
    hash: '0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e',
    explorerUrl:
      'https://pudge.explorer.nervos.org/transaction/0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e',
  },
  {
    label: 'Fiber Channel ID',
    detail: 'ChannelReady · enabled: true · 100 tCKB V2 reserve per side',
    hash: '0x051cb6d1cf9d7c444599d8fce244b607d6a58db9300c83f92716e140ad0a08c5',
  },
  {
    label: 'Channel Outpoint',
    detail: 'Sponsor 03da69...3cfa41 <-> Seller 03a972...8fa8ca',
    hash: '0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e00000000',
  },
];

const LIVE_GATES = [
  {
    tag: 'Gate 01 · Restart Persistence',
    title: 'npm run fiber:prove -- --verify-restart',
    summary:
      'Settled 1 tCKB Fibt sha256 invoice (0xafb6226e...f63f3ce1, 0 shannon fee), stopped and restarted Sponsor fnn.exe, and confirmed get_payment still hydrated payment_preimage (0x2694db...123cb8) from RocksDB and decrypted identically (400/0 -> 399/1 tCKB).',
  },
  {
    tag: 'Gate 02 · Cross-Service Smoke',
    title: 'Compiled API + Seller + Native fnn',
    summary:
      'Packed 632 B-EXIF finish-line JPEG, stopped Seller Gallery (:4020), settled in 270 ms (0x97473d...b3fa3a), downloaded EXIF-free JPEG twice (downloadCount = 2, Seller Paid = 1, 399/1 -> 398/2 tCKB).',
  },
  {
    tag: 'Gate 03 · 3-Pass / 2-Payout / Repair',
    title: 'npx tsx scripts/live-e2e-testnet.ts',
    summary:
      'Staged 6 real 1 tCKB invoices under a 2.002 tCKB cap, stopped :4020, settled Pass #1 (213 ms) and Pass #2 (214 ms), blocked Pass #3 with 409 CAP_REACHED (0 Fiber session), and repaired a corrupted blob (503 -> 200) at zero second charge (398/2 -> 396/4 tCKB).',
  },
  {
    tag: 'Gate 04 · Real Browser E2E',
    title: 'Desktop + Mobile (Light & Dark)',
    summary:
      'Redeemed /claim#<token> on 390x844 mobile (hash scrubbed immediately), settled via SSE (0x77439d...d21a70), downloaded bib-1001-1001-a.jpg (79,137 B), reloaded into Repeat Visit Recovered, and verified /seller Paid Invoices = 1 (396/4 -> 395/5 tCKB).',
  },
] as const;

const INVARIANTS = [
  {
    icon: Database,
    title: 'Atomic SQLite WAL Ledger',
    body: 'Every reserve, settlement, fee refund, release, and cap edit executes in BEGIN IMMEDIATE with synchronous = FULL, CHECK(reserved + spent <= cap), bigint safeIntegers, and continuous reconciliationInvariantOk verification.',
  },
  {
    icon: Shield,
    title: 'Strict Fiber v0.10.1 Validation',
    body: 'Compensates for parse_invoice accepting unsigned payloads by rejecting signature === null, enforcing Fibt, hash_algorithm = sha256, exact payee pubkey, exact shannon amount, bounded expiry, and single-part routing (max_parts: 0x1).',
  },
  {
    icon: RefreshCw,
    title: 'Crash & Timeout Recovery',
    body: 'payment_hash is persisted before send_payment. Ambiguous network timeouts or expired dispatch leases move claims to unknown_outcome while holding the reservation for operator review, reconciling solely via get_payment(originalHash) — never blindly resending or freeing budget early.',
  },
  {
    icon: Lock,
    title: 'Zero-Second-Charge Repair',
    body: 'Decoupled delivery_status detects tampered or missing ciphertext (503 DELIVERY_NEEDS_REPAIR) without touching payout_status = succeeded. The seller re-encrypts from its local stripped master using the original sealed preimage.',
  },
  {
    icon: KeyRound,
    title: 'Zero-Leak Web Auth & Privacy',
    body: 'Runner #token fragments are scrubbed via history.replaceState before exchanging for HttpOnly, SameSite=Lax cookies. Origin/Referer CSRF guards protect mutations, sharp strips EXIF/GPS, and CSV exports neutralize formula injection.',
  },
  {
    icon: Cpu,
    title: '1 to 2,000+ Runner Scale',
    body: 'Single-transaction batchCreatePasses(2000) completes in ~18.6 ms with O(N+M) auto-linking, composite indexes, bounded MAX_CONCURRENT_PAYMENTS (<= 64, under Fiber MAX_TLC_NUMBER_IN_FLIGHT = 125), batched QR printing, and streaming CSV.',
  },
] as const;

function truncateHash(hash: string): string {
  if (hash.length <= 26) {
    return hash;
  }
  return `${hash.slice(0, 14)}...${hash.slice(-10)}`;
}

export function DocsPage() {
  const [envStatus, setEnvStatus] = useState<EnvStatus>('loading');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void getSponsorHealth(controller.signal)
      .then((res) => {
        if (!active) return;
        setEnvStatus(res && res.ok === true ? 'online' : 'offline');
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setEnvStatus('offline');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  return (
    <div className="container docs-page animate-enter">
      {/* Hero */}
      <header className="docs-hero">
        <div className="docs-hero-top">
          <div className="page-eyebrow">
            <BookOpen size={13} aria-hidden="true" />
            <span>Architecture &amp; Protocol Specification</span>
          </div>
          <a
            href="https://github.com/jubayir-hub-69/BibDrop"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
          >
            <span>Source on GitHub</span>
            <ExternalLink size={13} aria-hidden="true" />
          </a>
        </div>

        <h1 className="docs-hero-title">
          How BibDrop binds instant Fiber settlement to photo decryption.
        </h1>

        <p className="docs-hero-lead">
          BibDrop separates custody, payment settlement, and file delivery across three parties
          under a sponsor-side budget cap (not an on-chain escrow). Fiber pays the photographer and
          releases the secret needed to unlock the selected photo. If the file needs repair after
          payment, the sponsor isn&rsquo;t charged again for that claim. Stopping the
          photographer&rsquo;s gallery (:4020) is a gallery outage, not an offline payment — the
          Sponsor API and both Fiber nodes stay online.
        </p>

        <div className="docs-disclosure-bar" role="status">
          <span className="docs-disclosure-status" data-status={envStatus}>
            <span
              className={envStatus === 'online' ? 'live-dot live-dot-pulse' : 'live-dot'}
              aria-hidden="true"
            />
            {envStatus === 'online'
              ? 'Live Sponsor API Connected (Real CKB Pudge Testnet Backend)'
              : envStatus === 'loading'
                ? 'Checking local or remote Sponsor API status…'
                : 'Static Frontend Preview — Live Fiber v0.10.1 nodes run self-hosted locally (real HTLC settlement only)'}
          </span>
          <span className="mono text-muted">Fiber v0.10.1 · Fibt · SHA-256 HTLC</span>
        </div>

        <nav className="docs-toc" aria-label="Architecture sections">
          <a href="#roles" className="docs-toc-link">
            01 · Three Roles
          </a>
          <a href="#htlc-architecture" className="docs-toc-link">
            02 · HTLC Unlock Flow
          </a>
          <a href="#crypto-and-state" className="docs-toc-link">
            03 · Crypto &amp; State Machine
          </a>
          <a href="#invariants" className="docs-toc-link">
            04 · Security &amp; Scale
          </a>
          <a href="#pudge-proof" className="docs-toc-link">
            05 · Pudge Testnet Proof
          </a>
        </nav>
      </header>

      {/* Section 1: Three Roles */}
      <section id="roles" className="docs-section docs-reveal" aria-labelledby="roles-heading">
        <div className="docs-section-header">
          <div>
            <div className="page-eyebrow">01 · Three-Party Product Model</div>
            <h2 id="roles-heading" className="docs-section-title">
              Clear custody boundaries across Runner, Sponsor, and Photographer
            </h2>
            <p className="docs-section-subtitle">
              Each actor operates only on the data it needs — no shared public LSP, no runner wallet
              onboarding, and no upfront unencrypted photo handover.
            </p>
          </div>
        </div>

        <div className="docs-roles-grid">
          <article className="card card-interactive docs-role-card">
            <div className="docs-role-head">
              <div>
                <span className="text-xs text-muted" style={{ fontWeight: 700 }}>
                  PORTAL · /claim
                </span>
                <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 700, marginTop: 2 }}>
                  Runner
                </h3>
              </div>
              <div className="docs-role-icon">
                <Ticket size={19} aria-hidden="true" />
              </div>
            </div>

            <ul className="docs-role-list">
              <li className="docs-role-row">
                <span className="docs-role-label">Workflow</span>
                <span className="docs-role-value">
                  Scans private bib QR, previews watermarked angles, claims one shot free, and
                  downloads the unwatermarked master. Repeat visits recover the same photo with zero
                  additional payment.
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Holds</span>
                <span className="docs-role-value">
                  Single-use <code className="mono">#&lt;token&gt;</code> exchanged immediately into
                  an <code className="mono">HttpOnly</code> session cookie.
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Never Touches</span>
                <span className="docs-role-value">
                  Crypto wallets, seed phrases, tCKB balances, raw invoices, or payment secrets.
                </span>
              </li>
            </ul>
          </article>

          <article className="card card-interactive docs-role-card">
            <div className="docs-role-head">
              <div>
                <span className="text-xs text-muted" style={{ fontWeight: 700 }}>
                  PORTAL · /sponsor
                </span>
                <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 700, marginTop: 2 }}>
                  Race Sponsor
                </h3>
              </div>
              <div className="docs-role-icon docs-role-icon-success">
                <ShieldCheck size={19} aria-hidden="true" />
              </div>
            </div>

            <ul className="docs-role-list">
              <li className="docs-role-row">
                <span className="docs-role-label">Workflow</span>
                <span className="docs-role-value">
                  Funds a Fiber channel, configures a sponsor-side per-event{' '}
                  <code className="mono">tCKB</code> cap (policy in SQLite WAL, not on-chain
                  escrow), registers photographers by pubkey, batch-mints 1–2,000 QR passes, and
                  audits payout vs. delivery status separately.
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Holds</span>
                <span className="docs-role-value">
                  Encrypted ciphertext blobs, watermarked previews, sealed{' '}
                  <code className="mono">derivation_secret</code>, and the Sponsor{' '}
                  <code className="mono">fnn</code> channel.
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Never Touches Pre-Settlement</span>
                <span className="docs-role-value">
                  <code className="mono">payment_preimage</code> or plaintext photo bytes — the
                  staging endpoint rejects both with <code className="mono">400 FORBIDDEN_FIELD</code>.
                </span>
              </li>
            </ul>
          </article>

          <article className="card card-interactive docs-role-card">
            <div className="docs-role-head">
              <div>
                <span className="text-xs text-muted" style={{ fontWeight: 700 }}>
                  PORTAL · /seller (:4020)
                </span>
                <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 700, marginTop: 2 }}>
                  Photographer
                </h3>
              </div>
              <div className="docs-role-icon docs-role-icon-warning">
                <Camera size={19} aria-hidden="true" />
              </div>
            </div>

            <ul className="docs-role-list">
              <li className="docs-role-row">
                <span className="docs-role-label">Workflow</span>
                <span className="docs-role-value">
                  Strips EXIF/GPS locally via <code className="mono">sharp</code>, mints signed{' '}
                  <code className="mono">sha256</code> Fiber invoices on its own node, stages
                  ciphertext, and can shut down <code className="mono">:4020</code> while still
                  earning per unlock.
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Holds</span>
                <span className="docs-role-value">
                  Stripped local masters, sealed original preimages for zero-second-charge repair,
                  and the Seller <code className="mono">fnn</code> node (<code className="mono">:8229</code>).
                </span>
              </li>
              <li className="docs-role-row">
                <span className="docs-role-label">Gallery Outage Boundary</span>
                <span className="docs-role-value">
                  A live storefront checkout server is not required at claim time — only the Seller
                  Fiber node (<code className="mono">:8229</code>) and Sponsor services stay online
                  (this is a gallery outage, not an offline payment).
                </span>
              </li>
            </ul>
          </article>
        </div>
      </section>

      {/* Section 2: Animated Inline SVG HTLC Unlock Architecture */}
      <section
        id="htlc-architecture"
        className="docs-section docs-reveal"
        aria-labelledby="htlc-heading"
      >
        <div className="docs-section-header">
          <div>
            <div className="page-eyebrow">
              <Layers size={13} aria-hidden="true" />
              <span>02 · HTLC Preimage Unlock Architecture</span>
            </div>
            <h2 id="htlc-heading" className="docs-section-title">
              Payment settlement itself releases the decryption key
            </h2>
            <p className="docs-section-subtitle">
              Inspect each protocol phase below. Motion runs strictly in CSS and inline SVG and can
              be paused at any time.
            </p>
          </div>
        </div>

        <ProtocolDiagramSvg />
      </section>

      {/* Section 3: Crypto Binding & Decoupled State Machine */}
      <section
        id="crypto-and-state"
        className="docs-section docs-reveal"
        aria-labelledby="crypto-heading"
      >
        <div className="docs-section-header">
          <div>
            <div className="page-eyebrow">
              <KeyRound size={13} aria-hidden="true" />
              <span>03 · Cryptographic Binding &amp; State Machine</span>
            </div>
            <h2 id="crypto-heading" className="docs-section-title">
              Offer-bound HKDF derivation and decoupled payout vs. delivery states
            </h2>
            <p className="docs-section-subtitle">
              Routing nodes never learn the photo key from the preimage alone because decryption
              requires both the Fiber preimage and the privately staged derivation secret bound to
              immutable offer AAD.
            </p>
          </div>
        </div>

        <div className="docs-two-col">
          <article className="card docs-panel">
            <div>
              <h3 style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}>
                HKDF-SHA256 + AES-256-GCM + Length-Prefixed AAD
              </h3>
              <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                Implemented in <code className="mono">packages/shared/src/crypto.ts</code> with
                buffer zeroing in <code className="mono">finally</code> blocks.
              </p>
            </div>

            <CryptoPipelineSvg />

            <pre className="docs-code-block">{`IKM  = payment_preimage(32B) || derivation_secret(32B)
salt = SHA-256(lenPrefixed("bibdrop:v1:hkdf-salt", eventId, offerId))
info = lenPrefixed("bibdrop:v1:offer-key", eventId, offerId)
AAD  = lenPrefixed("bibdrop:v1:aad", eventId, offerId, photographerId, priceShannons)
key  = HKDF-SHA256(IKM, salt, info, 32B) -> AES-256-GCM(12B IV, 16B tag)`}</pre>
          </article>

          <article className="card docs-panel">
            <div>
              <h3 style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}>
                Decoupled Payout &amp; File Delivery State Machine
              </h3>
              <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                Enforced in <code className="mono">db/schema.sql</code>,{' '}
                <code className="mono">api/src/claims/dispatcher.ts</code>, and{' '}
                <code className="mono">api/src/reconcile/reconciler.ts</code>.
              </p>
            </div>

            <div className="docs-state-lane">
              <div className="docs-state-lane-title">
                <span>Payout Status (Fiber Settlement)</span>
                <span className="mono">At-Most-Once</span>
              </div>
              <div className="docs-state-chain">
                <span className="docs-state-pill">pending</span>
                <span className="docs-state-arrow">-&gt;</span>
                <span className="docs-state-pill docs-state-pill-accent">dispatching</span>
                <span className="docs-state-arrow">-&gt;</span>
                <span className="docs-state-pill docs-state-pill-accent">inflight</span>
                <span className="docs-state-arrow">&lt;-&gt;</span>
                <span className="docs-state-pill docs-state-pill-warning">unknown_outcome</span>
              </div>
              <div className="docs-state-chain" style={{ marginTop: 4 }}>
                <span className="docs-state-arrow">terminal:</span>
                <span className="docs-state-pill docs-state-pill-success">succeeded</span>
                <span className="docs-state-arrow">|</span>
                <span className="docs-state-pill docs-state-pill-danger">failed (cap released)</span>
              </div>
              <p className="text-xs text-secondary" style={{ marginTop: 6, lineHeight: 1.5 }}>
                Transport timeouts and expired dispatch leases hold the budget reservation in{' '}
                <code className="mono">unknown_outcome</code> (operator review) and poll strictly by{' '}
                <code className="mono">get_payment(originalHash)</code>. Budget is released only on
                definitive Fiber failure; fees reconcile once on <code className="mono">Success</code>.
              </p>
            </div>

            <div className="docs-state-lane">
              <div className="docs-state-lane-title">
                <span>Delivery Status (Encrypted Blob)</span>
                <span className="mono">Zero Double-Pay</span>
              </div>
              <div className="docs-state-chain">
                <span className="docs-state-pill">locked</span>
                <span className="docs-state-arrow">-&gt;</span>
                <span className="docs-state-pill docs-state-pill-success">unlocked</span>
                <span className="docs-state-arrow">-&gt;</span>
                <span className="docs-state-pill docs-state-pill-success">delivered (N x free)</span>
              </div>
              <div className="docs-state-chain" style={{ marginTop: 4 }}>
                <span className="docs-state-arrow">integrity fault:</span>
                <span className="docs-state-pill docs-state-pill-warning">needs_repair</span>
                <span className="docs-state-arrow">-&gt; seller re-encrypts -&gt;</span>
                <span className="docs-state-pill docs-state-pill-success">unlocked</span>
              </div>
              <p className="text-xs text-secondary" style={{ marginTop: 6, lineHeight: 1.5 }}>
                A paid-but-unreadable blob enters <code className="mono">needs_repair</code> while{' '}
                <code className="mono">payout_status</code> remains <code className="mono">succeeded</code>.
                Seller repairs using the exact original preimage; Sponsor API test-decrypts before
                committing.
              </p>
            </div>
          </article>
        </div>
      </section>

      {/* Section 4: Security & Scale Invariants */}
      <section
        id="invariants"
        className="docs-section docs-reveal"
        aria-labelledby="invariants-heading"
      >
        <div className="docs-section-header">
          <div>
            <div className="page-eyebrow">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>04 · Security, Concurrency &amp; Scale</span>
            </div>
            <h2 id="invariants-heading" className="docs-section-title">
              Engineered for 1 to 2,000+ runners without race conditions
            </h2>
          </div>
        </div>

        <div className="docs-metric-strip">
          <div className="docs-metric-tile">
            <span className="docs-metric-value">131 / 131</span>
            <span className="docs-metric-label">Automated tests passing (10 suites)</span>
          </div>
          <div className="docs-metric-tile">
            <span className="docs-metric-value">18.6 ms</span>
            <span className="docs-metric-label">2,000-pass single-tx SQLite WAL insert</span>
          </div>
          <div className="docs-metric-tile">
            <span className="docs-metric-value">213 ms</span>
            <span className="docs-metric-label">Live CKB Pudge Fiber settlement</span>
          </div>
          <div className="docs-metric-tile">
            <span className="docs-metric-value">100%</span>
            <span className="docs-metric-label">Real Fiber v0.10.1 RPC settlement in src</span>
          </div>
        </div>

        <div className="docs-invariants-grid">
          {INVARIANTS.map((item) => {
            const Icon = item.icon;
            return (
              <article key={item.title} className="card card-interactive docs-invariant-card">
                <div className="docs-invariant-head">
                  <Icon size={17} aria-hidden="true" />
                  <h3>{item.title}</h3>
                </div>
                <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
                  {item.body}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 5: Verified CKB Pudge Testnet Proof */}
      <section
        id="pudge-proof"
        className="docs-section docs-reveal"
        aria-labelledby="proof-heading"
      >
        <div className="docs-section-header">
          <div>
            <div className="page-eyebrow">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>05 · Verified CKB Pudge Testnet Proof</span>
            </div>
            <h2 id="proof-heading" className="docs-section-title">
              Committed on-chain transactions &amp; live Fiber verification gates
            </h2>
            <p className="docs-section-subtitle">
              Every hash below was committed on Nervos CKB Pudge Testnet and verified against{' '}
              <code className="mono">https://testnet.ckbapp.dev/</code> using native{' '}
              <code className="mono">fnn v0.10.1</code> nodes.
            </p>
          </div>
        </div>

        <div className="docs-proof-table-wrap">
          <table className="docs-proof-table">
            <thead>
              <tr>
                <th>Artifact</th>
                <th>Details</th>
                <th>Verified Hash / Explorer</th>
              </tr>
            </thead>
            <tbody>
              {ON_CHAIN_PROOFS.map((row) => (
                <tr key={row.label}>
                  <td className="docs-proof-artifact" data-label="Artifact">
                    {row.label}
                  </td>
                  <td className="text-xs text-secondary docs-proof-detail" data-label="Details">
                    {row.detail}
                  </td>
                  <td className="docs-proof-hash" data-label="Verified Hash / Explorer">
                    <div className="docs-hash-cell">
                      {row.explorerUrl ? (
                        <a
                          href={row.explorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="docs-hash-link"
                          title={row.hash}
                        >
                          <span>{truncateHash(row.hash)}</span>
                          <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      ) : (
                        <code className="mono text-xs" title={row.hash}>
                          {truncateHash(row.hash)}
                        </code>
                      )}
                      <CopyButton text={row.hash} label="Copy" size="sm" variant="ghost" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="docs-gates-grid">
          {LIVE_GATES.map((gate) => (
            <article key={gate.tag} className="card docs-gate-card">
              <span className="docs-step-index">{gate.tag}</span>
              <h3 className="mono" style={{ fontSize: 'var(--text-sm)', fontWeight: 700 }}>
                {gate.title}
              </h3>
              <p className="text-xs text-secondary" style={{ lineHeight: 1.6 }}>
                {gate.summary}
              </p>
            </article>
          ))}
        </div>

        <div className="card docs-panel">
          <div className="cluster-sm">
            <Terminal size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <h3 style={{ fontSize: 'var(--text-base)', fontWeight: 700 }}>
              Reproduce Locally from a Clean Checkout (Node.js 22+)
            </h3>
          </div>

          <div className="stack-sm">
            <div className="docs-cmd-row">
              <code className="docs-cmd-text">
                npm ci; npm run typecheck; npm run build; npm test
              </code>
              <CopyButton
                text="npm ci; npm run typecheck; npm run build; npm test"
                label="Copy"
                size="sm"
                variant="secondary"
              />
            </div>
            <div className="docs-cmd-row">
              <code className="docs-cmd-text">
                npx tsx scripts/live-demo-stack.ts --seed
              </code>
              <CopyButton
                text="npx tsx scripts/live-demo-stack.ts --seed"
                label="Copy"
                size="sm"
                variant="secondary"
              />
            </div>
          </div>

          <div className="cluster" style={{ paddingTop: 'var(--space-2)' }}>
            <Link to="/claim" className="btn btn-primary btn-sm">
              <span>Open Runner Claim</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
            <Link to="/sponsor" className="btn btn-secondary btn-sm">
              <span>Sponsor Console</span>
            </Link>
            <Link to="/seller" className="btn btn-ghost btn-sm">
              <span>Seller Gallery</span>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
