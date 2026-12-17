import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { useState } from 'react';
import {
  type DiagramEdgeKey,
  type DiagramNodeKey,
  WIRE_STEPS,
  type WireStep,
} from './docs-data';

export function HtlcWireInspector() {
  const [stepNum, setStepNum] = useState<number>(1);
  const [paused, setPaused] = useState<boolean>(false);

  const current: WireStep = WIRE_STEPS[stepNum - 1] ?? WIRE_STEPS[0]!;

  const nodeActive = (key: DiagramNodeKey) => current.activeNodes.includes(key);
  const edgeActive = (key: DiagramEdgeKey) => current.activeEdges.includes(key);

  const handlePrev = () => setStepNum((n) => (n > 1 ? n - 1 : WIRE_STEPS.length));
  const handleNext = () => setStepNum((n) => (n < WIRE_STEPS.length ? n + 1 : 1));

  return (
    <div className="docs-interactive-surface">
      <div className="docs-surface-toolbar">
        <div className="wire-step-heading">
          <span className="wire-step-badge mono tnum">
            {current.code} / 0{WIRE_STEPS.length}
          </span>
          <span className="wire-phase-chip">{current.phaseLabel}</span>
          <h3 className="docs-surface-title">{current.title}</h3>
        </div>

        <div className="wire-toolbar-actions">
          <div className="wire-stepper-btns">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handlePrev}
              aria-label="Previous protocol step"
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>Prev</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleNext}
              aria-label="Next protocol step"
            >
              <span>Next</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? (
              <>
                <Play size={14} aria-hidden="true" />
                <span>Play motion</span>
              </>
            ) : (
              <>
                <Pause size={14} aria-hidden="true" />
                <span>Pause motion</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Step Scrubber Rail */}
      <div className="wire-scrubber-bar">
        <label htmlFor="htlc-wire-range" className="sr-only">
          Select HTLC protocol step (1 to {WIRE_STEPS.length})
        </label>
        <input
          id="htlc-wire-range"
          type="range"
          min={1}
          max={WIRE_STEPS.length}
          step={1}
          value={stepNum}
          aria-valuetext={`${current.code}: ${current.title}`}
          onChange={(e) => setStepNum(Number(e.target.value))}
          className="wire-range-input"
        />
        <div className="wire-step-dots" aria-hidden="true">
          {WIRE_STEPS.map((s) => (
            <button
              key={s.step}
              type="button"
              tabIndex={-1}
              className={`wire-dot-btn mono tnum ${s.step === stepNum ? 'is-current' : ''}`}
              onClick={() => setStepNum(s.step)}
            >
              0{s.step}
            </button>
          ))}
        </div>
      </div>

      {/* Synchronized Inline SVG Diagram */}
      <div className="docs-diagram-stage" data-paused={paused ? 'true' : 'false'}>
        <svg
          className="docs-protocol-svg docs-protocol-svg-desktop"
          viewBox="0 0 1060 364"
          role="img"
          aria-label={`BibDrop architecture diagram focused on ${current.code}: ${current.title}`}
        >
          <defs>
            <marker
              id="bibdrop-arrow-stage"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--brand-blue)" />
            </marker>
            <marker
              id="bibdrop-arrow-htlc"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--accent)" />
            </marker>
            <marker
              id="bibdrop-arrow-unlock"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--success)" />
            </marker>
          </defs>

          {/* Seller Trust Boundary */}
          <rect x="16" y="16" width="268" height="332" rx="16" className="svg-boundary-zone" />
          <text x="32" y="39" className="svg-boundary-label">
            SELLER CUSTODY BOUNDARY
          </text>
          <text x="32" y="335" className="svg-badge-text">
            preimage never sent pre-settlement
          </text>

          {/* Node 1: Seller Gallery :4020 (Stoppable) */}
          <g className={!nodeActive('sellerGallery') ? 'svg-node-dim' : undefined}>
            <rect
              x="32"
              y="58"
              width="236"
              height="94"
              rx="12"
              className="svg-node-box svg-node-box-warning"
            />
            <text x="48" y="85" className="svg-title">
              Seller Gallery / CLI
            </text>
            <text x="48" y="104" className="svg-subtitle">
              {stepNum === 3 ? ':4020 · STOPPED (gallery outage)' : ':4020 · Stoppable after stage'}
            </text>
            <text x="48" y="126" className="svg-badge-text">
              EXIF strip · WebP · AES-256-GCM
            </text>
            <circle cx="248" cy="78" r="4.5" fill="var(--warning)" className="svg-pulse-dot" />
          </g>

          {/* Node 2: Seller Fiber fnn :8229 */}
          <g className={!nodeActive('sellerFnn') ? 'svg-node-dim' : undefined}>
            <rect
              x="32"
              y="214"
              width="236"
              height="98"
              rx="12"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="48" y="241" className="svg-title">
              Seller fnn v0.10.1
            </text>
            <text x="48" y="260" className="svg-subtitle">
              127.0.0.1:8229 · Pudge Testnet
            </text>
            <text x="48" y="281" className="svg-badge-text">
              new_invoice (Fibt, sha256)
            </text>
            <text x="48" y="297" className="svg-badge-text">
              Fulfill TLC -&gt; reveal preimage
            </text>
            <circle cx="248" cy="234" r="4.5" fill="var(--accent)" className="svg-pulse-dot" />
          </g>

          {/* Node 3: Sponsor API + SQLite WAL :4000 */}
          <g className={!nodeActive('sponsorApi') ? 'svg-node-dim' : undefined}>
            <rect
              x="416"
              y="58"
              width="252"
              height="104"
              rx="12"
              className="svg-node-box svg-node-box-success"
            />
            <text x="432" y="85" className="svg-title">
              Sponsor API + SQLite WAL
            </text>
            <text x="432" y="104" className="svg-subtitle">
              :4000 · BEGIN IMMEDIATE Ledger
            </text>
            <text x="432" y="126" className="svg-badge-text">
              Sponsor-side cap · Ciphertext blobs
            </text>
            <text x="432" y="143" className="svg-badge-text">
              Sealed preimage · SSE live bus
            </text>
            <circle cx="648" cy="78" r="4.5" fill="var(--success)" className="svg-pulse-dot" />
          </g>

          {/* Node 4: Sponsor Fiber fnn :8227 */}
          <g className={!nodeActive('sponsorFnn') ? 'svg-node-dim' : undefined}>
            <rect
              x="416"
              y="214"
              width="252"
              height="98"
              rx="12"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="432" y="241" className="svg-title">
              Sponsor fnn v0.10.1
            </text>
            <text x="432" y="260" className="svg-subtitle">
              127.0.0.1:8227 · ChannelReady
            </text>
            <text x="432" y="281" className="svg-badge-text">
              send_payment (max_parts: 0x1)
            </text>
            <text x="432" y="297" className="svg-badge-text">
              get_payment -&gt; RocksDB preimage
            </text>
            <circle cx="648" cy="234" r="4.5" fill="var(--accent)" className="svg-pulse-dot" />
          </g>

          {/* Node 5: Runner Browser /claim */}
          <g className={!nodeActive('runner') ? 'svg-node-dim' : undefined}>
            <rect
              x="792"
              y="102"
              width="252"
              height="152"
              rx="12"
              className="svg-node-box svg-node-box-success"
            />
            <text x="808" y="130" className="svg-title">
              Runner Browser
            </text>
            <text x="808" y="149" className="svg-subtitle">
              /claim · Zero Wallet Needed
            </text>
            <text x="808" y="173" className="svg-badge-text">
              1. Scrub #token -&gt; HttpOnly cookie
            </text>
            <text x="808" y="191" className="svg-badge-text">
              2. Pick shot -&gt; POST /api/claim
            </text>
            <text x="808" y="209" className="svg-badge-text">
              3. SSE unlock -&gt; Master JPEG
            </text>
            <text x="808" y="227" className="svg-badge-text">
              4. Refresh -&gt; Free re-download
            </text>
          </g>

          {/* Flow 1A: Seller Gallery -> Seller fnn */}
          <path d="M 150 152 L 150 210" className="svg-track" />
          <path
            d="M 150 152 L 150 210"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!edgeActive('galleryToFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-stage)"
          />
          <text x="162" y="185" className="svg-badge-text">
            new_invoice
          </text>

          {/* Flow 1B: Seller Gallery -> Sponsor API */}
          <path d="M 268 104 L 410 104" className="svg-track" />
          <path
            d="M 268 104 L 410 104"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!edgeActive('galleryToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-stage)"
          />
          <text x="342" y="92" textAnchor="middle" className="svg-badge-text">
            ciphertext + preview
          </text>
          <text x="342" y="122" textAnchor="middle" className="svg-badge-text">
            + signed invoice
          </text>

          {/* Flow 2A: Sponsor API <-> Sponsor fnn */}
          <path d="M 522 162 L 522 210" className="svg-track" />
          <path
            d="M 522 162 L 522 210"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!edgeActive('apiToSponsorFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <path d="M 560 210 L 560 162" className="svg-track" />
          <path
            d="M 560 210 L 560 162"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('sponsorFnnToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="510" y="190" textAnchor="end" className="svg-badge-text">
            send_payment
          </text>
          <text x="572" y="190" textAnchor="start" className="svg-badge-text">
            preimage
          </text>

          {/* Flow 2B: Sponsor fnn <-> Seller fnn */}
          <path d="M 412 248 L 274 248" className="svg-track" />
          <path
            d="M 412 248 L 274 248"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!edgeActive('sponsorToSellerFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <text x="342" y="236" textAnchor="middle" className="svg-badge-text">
            HTLC pay (1 tCKB)
          </text>

          <path d="M 274 282 L 412 282" className="svg-track" />
          <path
            d="M 274 282 L 412 282"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('sellerToSponsorFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="342" y="301" textAnchor="middle" className="svg-badge-text">
            reveal preimage
          </text>

          {/* Flow 3: Sponsor API <-> Runner Browser */}
          <path d="M 786 138 L 674 138" className="svg-track" />
          <path
            d="M 786 138 L 674 138"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!edgeActive('runnerToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <text x="730" y="126" textAnchor="middle" className="svg-badge-text">
            redeem / claim
          </text>

          <path d="M 674 182 L 786 182" className="svg-track" />
          <path
            d="M 674 182 L 786 182"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('apiToRunner') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="730" y="201" textAnchor="middle" className="svg-badge-text">
            SSE + Master
          </text>
          <text x="730" y="216" textAnchor="middle" className="svg-badge-text">
            (repeat = free)
          </text>
        </svg>

        {/* Mobile-native vertical SVG diagram (<= 679px) */}
        <svg
          className="docs-protocol-svg docs-protocol-svg-mobile"
          viewBox="0 0 344 584"
          role="img"
          aria-label={`Mobile BibDrop protocol diagram focused on ${current.code}: ${current.title}`}
        >
          <defs>
            <marker
              id="bibdrop-m-arrow-stage"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--brand-blue)" />
            </marker>
            <marker
              id="bibdrop-m-arrow-htlc"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--accent)" />
            </marker>
            <marker
              id="bibdrop-m-arrow-unlock"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--success)" />
            </marker>
          </defs>

          <rect x="8" y="8" width="328" height="202" rx="14" className="svg-boundary-zone" />
          <text x="20" y="28" className="svg-boundary-label">
            SELLER CUSTODY BOUNDARY
          </text>

          <g className={!nodeActive('sellerGallery') ? 'svg-node-dim' : undefined}>
            <rect
              x="20"
              y="38"
              width="304"
              height="68"
              rx="10"
              className="svg-node-box svg-node-box-warning"
            />
            <text x="34" y="60" className="svg-title">
              Seller Gallery / CLI (:4020)
            </text>
            <text x="34" y="77" className="svg-subtitle">
              {stepNum === 3 ? 'STOPPED (gallery outage)' : 'Stoppable · EXIF strip · AES-256-GCM'}
            </text>
            <text x="34" y="94" className="svg-badge-text">
              preimage never sent pre-settlement
            </text>
            <circle cx="308" cy="54" r="4" fill="var(--warning)" className="svg-pulse-dot" />
          </g>

          <path d="M 172 106 L 172 132" className="svg-track" />
          <path
            d="M 172 106 L 172 132"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!edgeActive('galleryToFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-stage)"
          />
          <text x="182" y="123" className="svg-badge-text">
            new_invoice (sha256)
          </text>

          <g className={!nodeActive('sellerFnn') ? 'svg-node-dim' : undefined}>
            <rect
              x="20"
              y="136"
              width="304"
              height="62"
              rx="10"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="34" y="158" className="svg-title">
              Seller fnn v0.10.1 (:8229)
            </text>
            <text x="34" y="175" className="svg-subtitle">
              Fibt · Fulfill TLC -&gt; reveal preimage
            </text>
            <circle cx="308" cy="152" r="4" fill="var(--accent)" className="svg-pulse-dot" />
          </g>

          <path d="M 88 210 L 88 262" className="svg-track" />
          <path
            d="M 88 210 L 88 262"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!edgeActive('galleryToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-stage)"
          />
          <text x="14" y="241" className="svg-badge-text">
            stage blob
          </text>

          <path d="M 172 262 L 172 210" className="svg-track" />
          <path
            d="M 172 262 L 172 210"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!edgeActive('sponsorToSellerFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-htlc)"
          />
          <text x="132" y="241" textAnchor="middle" className="svg-badge-text">
            HTLC
          </text>

          <path d="M 256 210 L 256 262" className="svg-track" />
          <path
            d="M 256 210 L 256 262"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('sellerToSponsorFnn') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-unlock)"
          />
          <text x="266" y="241" className="svg-badge-text">
            preimage
          </text>

          <g className={!nodeActive('sponsorFnn') ? 'svg-node-dim' : undefined}>
            <rect
              x="20"
              y="266"
              width="304"
              height="62"
              rx="10"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="34" y="288" className="svg-title">
              Sponsor fnn v0.10.1 (:8227)
            </text>
            <text x="34" y="305" className="svg-subtitle">
              ChannelReady · send_payment / get_payment
            </text>
            <circle cx="308" cy="282" r="4" fill="var(--accent)" className="svg-pulse-dot" />
          </g>

          <path d="M 172 328 L 172 354" className="svg-track" />
          <path
            d="M 172 328 L 172 354"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('apiToSponsorFnn') && !edgeActive('sponsorFnnToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-unlock)"
          />
          <text x="182" y="345" className="svg-badge-text">
            RPC / preimage
          </text>

          <g className={!nodeActive('sponsorApi') ? 'svg-node-dim' : undefined}>
            <rect
              x="20"
              y="358"
              width="304"
              height="74"
              rx="10"
              className="svg-node-box svg-node-box-success"
            />
            <text x="34" y="380" className="svg-title">
              Sponsor API + SQLite WAL (:4000)
            </text>
            <text x="34" y="398" className="svg-subtitle">
              BEGIN IMMEDIATE cap · Ciphertext blobs
            </text>
            <text x="34" y="415" className="svg-badge-text">
              Sealed preimage · SSE live event bus
            </text>
            <circle cx="308" cy="374" r="4" fill="var(--success)" className="svg-pulse-dot" />
          </g>

          <path d="M 122 480 L 122 436" className="svg-track" />
          <path
            d="M 122 480 L 122 436"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!edgeActive('runnerToApi') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-htlc)"
          />
          <text x="112" y="463" textAnchor="end" className="svg-badge-text">
            redeem/claim
          </text>

          <path d="M 222 436 L 222 480" className="svg-track" />
          <path
            d="M 222 436 L 222 480"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!edgeActive('apiToRunner') ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-m-arrow-unlock)"
          />
          <text x="232" y="458" className="svg-badge-text">
            SSE + Master
          </text>
          <text x="232" y="472" className="svg-badge-text">
            (repeat = free)
          </text>

          <g className={!nodeActive('runner') ? 'svg-node-dim' : undefined}>
            <rect
              x="20"
              y="484"
              width="304"
              height="90"
              rx="10"
              className="svg-node-box svg-node-box-success"
            />
            <text x="34" y="507" className="svg-title">
              Runner Browser (/claim · Zero Wallet)
            </text>
            <text x="34" y="526" className="svg-badge-text">
              1. Scrub #token -&gt; HttpOnly cookie
            </text>
            <text x="34" y="544" className="svg-badge-text">
              2. Pick shot -&gt; Live Fiber SSE unlock
            </text>
            <text x="34" y="562" className="svg-badge-text">
              3. Download master · Refresh = free
            </text>
          </g>
        </svg>
      </div>

      {/* 4-Pane Wire Readout */}
      <div className="wire-readout" aria-live="polite">
        <p className="wire-step-summary">{current.summary}</p>

        <div className="wire-panes-grid">
          <div className="wire-pane wire-pane-call">
            <span className="wire-pane-label">A · {current.callTitle}</span>
            <pre className="docs-code-block">{current.callSnippet}</pre>
          </div>

          <div className="wire-pane-stack">
            <div className="wire-pane">
              <span className="wire-pane-label">B · SQLite WAL Transition</span>
              <p className="wire-pane-text mono">{current.dbTransition}</p>
            </div>
            <div className="wire-pane">
              <span className="wire-pane-label">C · Enforced Invariant</span>
              <p className="wire-pane-text">{current.invariant}</p>
            </div>
            <div className="wire-pane wire-pane-evidence">
              <span className="wire-pane-label">D · {current.evidenceLabel}</span>
              <p className="wire-pane-text mono tnum">{current.evidenceHash}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
