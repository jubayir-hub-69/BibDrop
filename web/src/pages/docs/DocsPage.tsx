import { ArrowRight, ExternalLink, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getSponsorHealth } from '../../api/claim-api';
import { BrandMark } from '../../components/BrandMark';
import { CopyButton } from '../../components/CopyButton';
import {
  CHANNEL_INITIAL_SPONSOR,
  DOC_SECTIONS,
  GUARANTEES,
  INVARIANT_ROWS,
  LIVE_GATES,
  ON_CHAIN_PROOFS,
  SPEC_METADATA,
} from './docs-data';
import { CustodyMatrix, EnvelopeRuler } from './EnvelopeAndCustody';
import { HtlcWireInspector } from './ProtocolDiagramSvg';
import { StateMachineExplorer } from './StateMachineExplorer';
import { WalkthroughVideoPlayer } from './WalkthroughVideoPlayer';
import './docs.css';

type EnvStatus = 'loading' | 'online' | 'offline';

export function DocsPage() {
  const [envStatus, setEnvStatus] = useState<EnvStatus>('loading');
  const [activeSectionId, setActiveSectionId] = useState<string>(DOC_SECTIONS[0]!.id);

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

  // Track the active section for both the desktop protocol rail and mobile chip bar.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }

    const elements = DOC_SECTIONS.map((sec) => document.getElementById(sec.id)).filter(
      (el): el is HTMLElement => el !== null,
    );
    if (elements.length === 0) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0]?.target.id) {
          setActiveSectionId(visible[0].target.id);
        }
      },
      {
        rootMargin: '-96px 0px -58% 0px',
        threshold: 0,
      },
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const activeIndex = Math.max(
    0,
    DOC_SECTIONS.findIndex((s) => s.id === activeSectionId),
  );
  const progressPct = ((activeIndex + 1) / DOC_SECTIONS.length) * 100;

  return (
    <div className="container docs-page animate-enter">
      {/* Mobile / Tablet Sticky Chip Bar (< 1100px) */}
      <nav className="docs-mobile-rail" aria-label="Protocol handbook sections">
        <div className="docs-mobile-rail-scroller">
          {DOC_SECTIONS.map((sec) => {
            const isActive = sec.id === activeSectionId;
            return (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                className="docs-chip-link"
                aria-current={isActive ? 'true' : undefined}
                onClick={() => setActiveSectionId(sec.id)}
              >
                <span className="mono">{sec.numeral}</span>
                <span>{sec.shortLabel}</span>
              </a>
            );
          })}
        </div>
      </nav>

      <div className="docs-layout">
        {/* Desktop Sticky Left Protocol Rail (>= 1100px) */}
        <aside className="docs-rail" aria-label="Protocol specification navigation">
          <div className="docs-rail-inner">
            <div className="docs-rail-heading mono">BD-PROTO-1 · HANDBOOK</div>

            <div className="docs-rail-nav-wrap">
              <div className="docs-rail-track" aria-hidden="true">
                <div
                  className="docs-rail-progress"
                  style={{ height: `${progressPct}%` }}
                />
              </div>
              <nav className="docs-rail-nav" aria-label="Protocol sections">
                {DOC_SECTIONS.map((sec) => {
                  const isActive = sec.id === activeSectionId;
                  return (
                    <a
                      key={sec.id}
                      href={`#${sec.id}`}
                      className="docs-rail-link"
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => setActiveSectionId(sec.id)}
                    >
                      <span className="docs-rail-num mono">{sec.numeral}</span>
                      <span>{sec.shortLabel}</span>
                    </a>
                  );
                })}
              </nav>
            </div>

            <dl className="docs-rail-spec">
              {SPEC_METADATA.map((item) => (
                <div key={item.term} className="docs-rail-spec-row">
                  <dt>{item.term}</dt>
                  <dd className="mono tnum">{item.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </aside>

        {/* Main RFC-Style Protocol Content Column */}
        <article className="docs-content">
          {/* Masthead Hero (Official 40px BibDrop Logo; no GitHub button) */}
          <header className="docs-masthead">
            <div className="docs-masthead-brand">
              <BrandMark size={40} />
              <div className="docs-masthead-meta">
                <span className="docs-doc-id mono">
                  BD-PROTO-1 · Verified on CKB Pudge Testnet · Fiber v0.10.1
                </span>
                <span className="text-xs text-muted">
                  Sponsor-Funded Race Photo Protocol &amp; Verification Dossier
                </span>
              </div>
            </div>

            <h1 className="docs-hero-title">
              How BibDrop binds instant Fiber settlement to photo decryption.
            </h1>

            <p className="docs-hero-lead">
              Fiber pays the photographer and releases the secret needed to unlock the selected
              photo. If the file needs repair after payment, the sponsor isn&rsquo;t charged again
              for that claim. Custody, sponsor-side budget caps, and file delivery are isolated
              across Runner, Sponsor, and Photographer.
            </p>

            <div className="docs-disclosure-bar" role="status">
              <span className="docs-disclosure-status" data-status={envStatus}>
                <span
                  className={envStatus === 'online' ? 'live-dot live-dot-pulse' : 'live-dot'}
                  aria-hidden="true"
                />
                {envStatus === 'online'
                  ? 'Live Sponsor API Connected (CKB Pudge Testnet Backend)'
                  : envStatus === 'loading'
                    ? 'Checking Sponsor API connection…'
                    : 'Static Frontend Preview — Live Fiber v0.10.1 nodes run self-hosted locally (real HTLC settlement only)'}
              </span>
              <span className="mono text-muted">Fibt · SHA-256 HTLC · AES-256-GCM</span>
            </div>
          </header>

          {/* §01 Live Demo Video */}
          <section id="demo-video" className="docs-section" aria-labelledby="heading-demo-video">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §01
              </span>
              <div>
                <h2 id="heading-demo-video" className="docs-sec-title">
                  Live Testnet Demo Video
                </h2>
                <p className="docs-sec-sub">
                  Watch the full end-to-end CKB Pudge Testnet walkthrough directly in this page —
                  covering sponsor cap setup, real Fiber <code className="mono">v0.10.1</code> HTLC
                  preimage unlock, free repeat downloads, and gallery-outage resilience.
                </p>
              </div>
            </div>

            <WalkthroughVideoPlayer />
          </section>

          {/* §02 Guarantees & Boundaries */}
          <section id="guarantees" className="docs-section" aria-labelledby="heading-guarantees">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §02
              </span>
              <div>
                <h2 id="heading-guarantees" className="docs-sec-title">
                  Guarantees &amp; System Boundaries
                </h2>
                <p className="docs-sec-sub">
                  Normative guarantees enforced in code — distinguishing protocol guarantees from
                  sponsor-side policy and gallery-outage boundaries.
                </p>
              </div>
            </div>

            <dl className="docs-normative-list">
              {GUARANTEES.map((g) => (
                <div key={g.id} className="docs-normative-item">
                  <dt className="docs-normative-term">
                    <span className={`docs-rule-tag docs-rule-tag-${g.rule.toLowerCase()} mono`}>
                      {g.id} · {g.rule}
                    </span>
                    <span className="docs-normative-heading">{g.heading}</span>
                  </dt>
                  <dd className="docs-normative-body">
                    <p>{g.statement}</p>
                    <span className="docs-code-ref mono">{g.enforcedIn}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {/* §03 Three-Party Custody Matrix */}
          <section id="custody" className="docs-section" aria-labelledby="heading-custody">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §03
              </span>
              <div>
                <h2 id="heading-custody" className="docs-sec-title">
                  Three-Party Custody Matrix
                </h2>
                <p className="docs-sec-sub">
                  Verified directly against <code className="mono">api/src/claims/decrypt.ts</code>,{' '}
                  <code className="mono">api/src/routes/seller.ts</code>, and{' '}
                  <code className="mono">db/schema.sql</code>.
                </p>
              </div>
            </div>

            <CustodyMatrix />
          </section>

          {/* §04 HTLC Wire Inspector */}
          <section
            id="wire-inspector"
            className="docs-section"
            aria-labelledby="heading-wire-inspector"
          >
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §04
              </span>
              <div>
                <h2 id="heading-wire-inspector" className="docs-sec-title">
                  HTLC Wire Inspector
                </h2>
                <p className="docs-sec-sub">
                  Step through all eight HTTP, SQLite WAL, and Fiber <code className="mono">v0.10.1</code>{' '}
                  RPC transitions from EXIF-stripped staging to free repeat download.
                </p>
              </div>
            </div>

            <HtlcWireInspector />
          </section>

          {/* §05 Cryptographic Envelope */}
          <section id="envelope" className="docs-section" aria-labelledby="heading-envelope">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §05
              </span>
              <div>
                <h2 id="heading-envelope" className="docs-sec-title">
                  Cryptographic Envelope &amp; Key Binding
                </h2>
                <p className="docs-sec-sub">
                  Routing nodes cannot decrypt the photo from the HTLC preimage alone because key
                  derivation binds both the settled preimage and the privately staged{' '}
                  <code className="mono">derivation_secret</code> under offer-specific AAD.
                </p>
              </div>
            </div>

            <EnvelopeRuler />
          </section>

          {/* §06 Claim State Machine & Failure-Mode Explorer */}
          <section
            id="state-machine"
            className="docs-section"
            aria-labelledby="heading-state-machine"
          >
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §06
              </span>
              <div>
                <h2 id="heading-state-machine" className="docs-sec-title">
                  Claim State Machine &amp; Failure-Mode Explorer
                </h2>
                <p className="docs-sec-sub">
                  Payout settlement and encrypted blob delivery evolve on independent state lanes so
                  file faults never trigger a second Fiber payment.
                </p>
              </div>
            </div>

            <StateMachineExplorer />
          </section>

          {/* §07 Security & Scale Invariants */}
          <section id="invariants" className="docs-section" aria-labelledby="heading-invariants">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §07
              </span>
              <div>
                <h2 id="heading-invariants" className="docs-sec-title">
                  Security &amp; Production Scale Invariants
                </h2>
                <p className="docs-sec-sub">
                  Verified across 1 to 2,000+ runner passes under concurrent bursts without cap
                  overspend or Fiber TLC congestion.
                </p>
              </div>
            </div>

            <div className="docs-metric-strip">
              <div className="docs-metric-tile">
                <span className="docs-metric-value tnum">131 / 131</span>
                <span className="docs-metric-label">Automated tests passing (10 suites)</span>
              </div>
              <div className="docs-metric-tile">
                <span className="docs-metric-value tnum">18.6 ms</span>
                <span className="docs-metric-label">2,000-pass single-tx SQLite WAL insert</span>
              </div>
              <div className="docs-metric-tile">
                <span className="docs-metric-value tnum">213 ms</span>
                <span className="docs-metric-label">Recorded CKB Pudge Fiber settlement</span>
              </div>
              <div className="docs-metric-tile">
                <span className="docs-metric-value tnum">100%</span>
                <span className="docs-metric-label">Real Fiber v0.10.1 RPC settlement in src</span>
              </div>
            </div>

            <ol className="docs-invariant-rows">
              {INVARIANT_ROWS.map((item) => (
                <li key={item.code} className="docs-invariant-row">
                  <div className="docs-invariant-meta">
                    <span className="docs-invariant-code mono">{item.code}</span>
                    <h3 className="docs-invariant-title">{item.title}</h3>
                  </div>
                  <div className="docs-invariant-body">
                    <p>{item.summary}</p>
                    <span className="docs-code-ref mono">{item.location}</span>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {/* §08 Testnet Proof Dossier */}
          <section id="pudge-proof" className="docs-section" aria-labelledby="heading-proof">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §08
              </span>
              <div>
                <h2 id="heading-proof" className="docs-sec-title">
                  Verified CKB Pudge Testnet Proof Dossier
                </h2>
                <p className="docs-sec-sub">
                  Every artifact below was committed on Nervos CKB Pudge Testnet and verified
                  against <code className="mono">https://testnet.ckbapp.dev/</code> using native{' '}
                  <code className="mono">fnn v0.10.1</code> nodes.
                </p>
              </div>
            </div>

            <div className="docs-proof-list">
              {ON_CHAIN_PROOFS.map((row) => (
                <div key={row.code} className="docs-proof-row">
                  <div className="docs-proof-row-head">
                    <span className="docs-proof-code mono">{row.code}</span>
                    <span className="docs-proof-label">{row.label}</span>
                    <span className="docs-block-chip mono tnum">{row.blockChip}</span>
                  </div>
                  <p className="text-xs text-secondary">{row.detail}</p>
                  <div className="docs-proof-hash-row">
                    <code className="docs-full-hash mono tnum">{row.hash}</code>
                    <div className="docs-proof-actions">
                      <CopyButton text={row.hash} label="Copy" size="sm" variant="ghost" />
                      {row.explorerUrl ? (
                        <a
                          href={row.explorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm"
                        >
                          <span>Explorer</span>
                          <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="docs-rpc-verify-note">
              <p className="text-xs text-secondary" style={{ margin: 0, lineHeight: 1.55 }}>
                <strong>Direct RPC Verification:</strong> If the CKB Explorer UI transiently
                displays <code className="mono">Untracked</code> during initial fetch or indexer
                lag, verify <code className="mono">status: &quot;committed&quot;</code> directly
                against <code className="mono">https://testnet.ckb.dev/</code>:
              </p>
              <div className="docs-cmd-row">
                <code className="docs-cmd-text">
                  {`curl -s -X POST https://testnet.ckb.dev/ -H "Content-Type: application/json" -d '{"id":1,"jsonrpc":"2.0","method":"get_transaction","params":["0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e"]}'`}
                </code>
                <CopyButton
                  text={`curl -s -X POST https://testnet.ckb.dev/ -H "Content-Type: application/json" -d '{"id":1,"jsonrpc":"2.0","method":"get_transaction","params":["0x2c4fb67421372a0a92298cf9b85bfdd8d3d162a818f8ba0e6f5daa806c02fd5e"]}'`}
                  label="Copy"
                  size="sm"
                  variant="secondary"
                />
              </div>
            </div>

            {/* Channel Balance Progression & Vertical Gate Timeline */}
            <div className="docs-gates-dossier">
              <div className="docs-gates-header">
                <h3 className="docs-surface-title">Live Verification Gates &amp; Channel Progression</h3>
                <span className="mono text-xs text-muted tnum">
                  Initial spendable: 400 / 0 tCKB -&gt; Final: 395 / 5 tCKB (5 live settlements)
                </span>
              </div>

              <ol className="docs-timeline">
                {LIVE_GATES.map((gate) => {
                  const sellerPct = Math.min(
                    100,
                    Math.max(0, (gate.sellerTckb / CHANNEL_INITIAL_SPONSOR) * 100),
                  );
                  const sponsorPct = Math.max(0, 100 - sellerPct);
                  return (
                    <li key={gate.gate} className="docs-timeline-item">
                      <div className="docs-timeline-head">
                        <div className="cluster-sm">
                          <span className="docs-step-index mono">{gate.gate}</span>
                          <span className="docs-timeline-label">{gate.label}</span>
                        </div>
                        <span className="docs-balance-chip mono tnum">{gate.balanceDelta}</span>
                      </div>

                      <div className="docs-timeline-cmd mono">{gate.command}</div>

                      <div
                        className="docs-balance-bar"
                        aria-label={`Channel balance after ${gate.gate}: Sponsor ${gate.sponsorTckb} tCKB (${sponsorPct.toFixed(2)}%), Seller ${gate.sellerTckb} tCKB (${sellerPct.toFixed(2)}%)`}
                      >
                        <div
                          className="docs-balance-sponsor"
                          style={{ width: `${sponsorPct}%` }}
                        />
                        <div
                          className="docs-balance-seller"
                          style={{ width: `${sellerPct}%` }}
                        />
                      </div>

                      <p className="text-xs text-secondary" style={{ lineHeight: 1.6 }}>
                        {gate.summary}
                      </p>
                    </li>
                  );
                })}
              </ol>

              <div className="docs-rpc-verify-note">
                <p className="text-xs text-secondary" style={{ margin: 0, lineHeight: 1.6 }}>
                  <strong>Hosted 24/7 Live Testnet Stack (Gate 05):</strong> A separate self-hosted
                  Railway container paired with <code className="mono">bibdrop.vercel.app</code>{' '}
                  runs two native <code className="mono">fnn v0.10.1</code> nodes on a live{' '}
                  <code className="mono">500 tCKB</code> Pudge private channel (
                  <code className="mono">400 tCKB</code> initial outbound,{' '}
                  <code className="mono">Seller Gallery :4020</code> intentionally offline). Two
                  live runner claims settled directly on{' '}
                  <code className="mono">https://bibdrop.vercel.app/claim</code> —{' '}
                  <code className="mono">Bib #1001</code> (<code className="mono">0x660db2...194101</code>
                  , <code className="mono">80,686 B</code> JPEG) and{' '}
                  <code className="mono">Bib #1002</code> (<code className="mono">0x459c5d...b92bf4</code>
                  , <code className="mono">81,262 B</code> JPEG), each downloaded twice for one
                  payout (<code className="mono">400/0 -&gt; 398/2 tCKB</code>,{' '}
                  <code className="mono">reconciliationInvariantOk = true</code>).
                </p>
              </div>
            </div>
          </section>

          {/* §09 Reproduce Locally */}
          <section id="reproduce" className="docs-section" aria-labelledby="heading-reproduce">
            <div className="docs-sec-head">
              <span className="docs-sec-num mono" aria-hidden="true">
                §09
              </span>
              <div>
                <h2 id="heading-reproduce" className="docs-sec-title">
                  Reproduce Locally from a Clean Checkout
                </h2>
                <p className="docs-sec-sub">
                  Requires Node.js 22+. Offline suite runs with zero external dependencies; the live
                  stack connects directly to your two self-hosted Fiber{' '}
                  <code className="mono">v0.10.1</code> nodes.
                </p>
              </div>
            </div>

            <div className="docs-reproduce-box">
              <div className="cluster-sm">
                <Terminal size={16} style={{ color: 'var(--brand-blue)' }} aria-hidden="true" />
                <span className="text-sm" style={{ fontWeight: 700 }}>
                  Clean Build, Full 131-Test Gate &amp; Live Testnet Demo Stack
                </span>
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
        </article>
      </div>
    </div>
  );
}
