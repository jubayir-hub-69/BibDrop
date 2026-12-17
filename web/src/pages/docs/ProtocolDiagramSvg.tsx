import { Pause, Play } from 'lucide-react';
import { useState } from 'react';

type ProtocolPhase = 'all' | 'stage' | 'unlock' | 'repeat';

const PHASE_OPTIONS: readonly { id: ProtocolPhase; label: string }[] = [
  { id: 'all', label: 'All Phases' },
  { id: 'stage', label: '01 Stage & Seal' },
  { id: 'unlock', label: '02 Fiber HTLC Unlock' },
  { id: 'repeat', label: '03 Free Re-Download' },
];

export function ProtocolDiagramSvg() {
  const [phase, setPhase] = useState<ProtocolPhase>('all');
  const [paused, setPaused] = useState(false);

  const stageActive = phase === 'all' || phase === 'stage';
  const unlockActive = phase === 'all' || phase === 'unlock';
  const repeatActive = phase === 'all' || phase === 'repeat';

  return (
    <div className="card docs-diagram-card">
      <div className="docs-diagram-toolbar">
        <div className="docs-phase-tabs" role="group" aria-label="Protocol phase inspector">
          {PHASE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="docs-phase-tab"
              aria-pressed={phase === opt.id}
              onClick={() => setPhase(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setPaused((p) => !p)}
        >
          {paused ? (
            <>
              <Play size={14} aria-hidden="true" />
              <span>Play animation</span>
            </>
          ) : (
            <>
              <Pause size={14} aria-hidden="true" />
              <span>Pause animation</span>
            </>
          )}
        </button>
      </div>

      <div className="docs-diagram-stage" data-paused={paused ? 'true' : 'false'}>
        <svg
          className="docs-protocol-svg"
          viewBox="0 0 920 356"
          role="img"
          aria-label="BibDrop three-party Fiber Network HTLC preimage unlock architecture diagram showing Seller Gallery, Seller fnn node, Sponsor API with SQLite WAL, Sponsor fnn node, and Runner browser."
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
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--info)" />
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
          <rect x="16" y="16" width="248" height="324" rx="16" className="svg-boundary-zone" />
          <text x="32" y="38" className="svg-boundary-label">
            SELLER CUSTODY BOUNDARY
          </text>
          <text x="32" y="328" className="svg-badge-text">
            preimage never sent pre-settlement
          </text>

          {/* Node 1: Seller Gallery :4020 (Stoppable) */}
          <g className={!stageActive ? 'svg-node-dim' : undefined}>
            <rect
              x="32"
              y="56"
              width="216"
              height="92"
              rx="12"
              className="svg-node-box svg-node-box-warning"
            />
            <text x="48" y="83" className="svg-title">
              Seller Gallery / CLI
            </text>
            <text x="48" y="102" className="svg-subtitle">
              :4020 · Stoppable after stage
            </text>
            <text x="48" y="123" className="svg-badge-text">
              EXIF strip · WebP preview · AES-GCM
            </text>
            <circle
              cx="228"
              cy="76"
              r="4.5"
              fill="var(--warning)"
              className="svg-pulse-dot"
            />
          </g>

          {/* Node 2: Seller Fiber fnn :8229 */}
          <g className={!stageActive && !unlockActive ? 'svg-node-dim' : undefined}>
            <rect
              x="32"
              y="210"
              width="216"
              height="96"
              rx="12"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="48" y="237" className="svg-title">
              Seller fnn v0.10.1
            </text>
            <text x="48" y="256" className="svg-subtitle">
              127.0.0.1:8229 · Pudge Testnet
            </text>
            <text x="48" y="277" className="svg-badge-text">
              new_invoice (Fibt, sha256)
            </text>
            <text x="48" y="293" className="svg-badge-text">
              Fulfill TLC -&gt; reveal preimage
            </text>
            <circle
              cx="228"
              cy="230"
              r="4.5"
              fill="var(--accent)"
              className="svg-pulse-dot"
            />
          </g>

          {/* Node 3: Sponsor API + SQLite WAL :4000 */}
          <g>
            <rect
              x="348"
              y="56"
              width="244"
              height="104"
              rx="12"
              className="svg-node-box svg-node-box-success"
            />
            <text x="364" y="83" className="svg-title">
              Sponsor API + SQLite WAL
            </text>
            <text x="364" y="102" className="svg-subtitle">
              :4000 · BEGIN IMMEDIATE Ledger
            </text>
            <text x="364" y="123" className="svg-badge-text">
              Hard tCKB cap · Encrypted blobs
            </text>
            <text x="364" y="140" className="svg-badge-text">
              Sealed preimage · SSE live bus
            </text>
            <circle
              cx="572"
              cy="76"
              r="4.5"
              fill="var(--success)"
              className="svg-pulse-dot"
            />
          </g>

          {/* Node 4: Sponsor Fiber fnn :8227 */}
          <g className={!unlockActive ? 'svg-node-dim' : undefined}>
            <rect
              x="348"
              y="210"
              width="244"
              height="96"
              rx="12"
              className="svg-node-box svg-node-box-accent"
            />
            <text x="364" y="237" className="svg-title">
              Sponsor fnn v0.10.1
            </text>
            <text x="364" y="256" className="svg-subtitle">
              127.0.0.1:8227 · ChannelReady
            </text>
            <text x="364" y="277" className="svg-badge-text">
              send_payment (max_parts: 0x1)
            </text>
            <text x="364" y="293" className="svg-badge-text">
              get_payment -&gt; RocksDB preimage
            </text>
            <circle
              cx="572"
              cy="230"
              r="4.5"
              fill="var(--accent)"
              className="svg-pulse-dot"
            />
          </g>

          {/* Node 5: Runner Browser /claim */}
          <g className={!unlockActive && !repeatActive ? 'svg-node-dim' : undefined}>
            <rect
              x="682"
              y="98"
              width="222"
              height="148"
              rx="12"
              className="svg-node-box svg-node-box-success"
            />
            <text x="698" y="126" className="svg-title">
              Runner Browser
            </text>
            <text x="698" y="145" className="svg-subtitle">
              /claim · Zero Wallet Needed
            </text>
            <text x="698" y="169" className="svg-badge-text">
              1. Scrub #token -&gt; HttpOnly cookie
            </text>
            <text x="698" y="187" className="svg-badge-text">
              2. Pick angle -&gt; POST /api/claim
            </text>
            <text x="698" y="205" className="svg-badge-text">
              3. SSE unlock -&gt; Master JPEG
            </text>
            <text x="698" y="223" className="svg-badge-text">
              4. Refresh -&gt; Free re-download
            </text>
          </g>

          {/* Flow 1A: Seller Gallery -> Seller fnn (new_invoice) */}
          <path d="M 140 148 L 140 206" className="svg-track" />
          <path
            d="M 140 148 L 140 206"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!stageActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-stage)"
          />
          <text x="150" y="181" className="svg-badge-text">
            new_invoice
          </text>

          {/* Flow 1B: Seller Gallery -> Sponsor API (multipart stage, NO preimage) */}
          <path d="M 248 94 L 344 94" className="svg-track" />
          <path
            d="M 248 94 L 344 94"
            className={`svg-flow svg-flow-stage svg-flow-forward ${!stageActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-stage)"
          />
          <text x="258" y="83" className="svg-badge-text">
            ciphertext + preview
          </text>
          <text x="266" y="111" className="svg-badge-text">
            + signed invoice
          </text>

          {/* Flow 2A: Sponsor API <-> Sponsor fnn (send_payment / get_payment) */}
          <path d="M 454 160 L 454 206" className="svg-track" />
          <path
            d="M 454 160 L 454 206"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!unlockActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <path d="M 488 206 L 488 160" className="svg-track" />
          <path
            d="M 488 206 L 488 160"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!unlockActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="358" y="188" className="svg-badge-text">
            send_payment
          </text>
          <text x="498" y="188" className="svg-badge-text">
            preimage
          </text>

          {/* Flow 2B: Sponsor fnn <-> Seller fnn (Fiber HTLC channel) */}
          <path d="M 344 246 L 252 246" className="svg-track" />
          <path
            d="M 344 246 L 252 246"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!unlockActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <text x="264" y="236" className="svg-badge-text">
            HTLC pay (1 tCKB)
          </text>

          <path d="M 252 276 L 344 276" className="svg-track" />
          <path
            d="M 252 276 L 344 276"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!unlockActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="264" y="295" className="svg-badge-text">
            reveal preimage
          </text>

          {/* Flow 3: Sponsor API <-> Runner Browser */}
          <path d="M 678 134 L 596 134" className="svg-track" />
          <path
            d="M 678 134 L 596 134"
            className={`svg-flow svg-flow-htlc svg-flow-forward ${!unlockActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-htlc)"
          />
          <text x="603" y="123" className="svg-badge-text">
            POST /claim
          </text>

          <path d="M 596 174 L 678 174" className="svg-track" />
          <path
            d="M 596 174 L 678 174"
            className={`svg-flow svg-flow-unlock svg-flow-forward ${!unlockActive && !repeatActive ? 'svg-flow-dim' : ''}`}
            markerEnd="url(#bibdrop-arrow-unlock)"
          />
          <text x="600" y="193" className="svg-badge-text">
            SSE + Master
          </text>
          <text x="600" y="208" className="svg-badge-text">
            (repeat = free)
          </text>
        </svg>
      </div>

      <div className="docs-diagram-caption">
        <div
          className="docs-step-callout"
          data-active={phase === 'stage' ? 'true' : 'false'}
          data-dim={!stageActive ? 'true' : 'false'}
        >
          <span className="docs-step-index">01 · Stage &amp; Seal</span>
          <p className="text-xs text-secondary" style={{ lineHeight: 1.55 }}>
            Photographer strips EXIF/GPS locally, mints a signed <code className="mono">sha256</code>{' '}
            Fiber invoice, encrypts the master under <code className="mono">HKDF(preimage || secret)</code>,
            and uploads ciphertext + preview. The Seller Gallery (<code className="mono">:4020</code>) can then
            shut down completely.
          </p>
        </div>

        <div
          className="docs-step-callout"
          data-active={phase === 'unlock' ? 'true' : 'false'}
          data-dim={!unlockActive ? 'true' : 'false'}
        >
          <span className="docs-step-index">02 · Fiber HTLC Unlock</span>
          <p className="text-xs text-secondary" style={{ lineHeight: 1.55 }}>
            Runner scans a private bib QR (no wallet). Sponsor API atomically reserves cap + max fee in
            SQLite WAL, pays the Seller&rsquo;s <code className="mono">fnn</code> node over Fiber, verifies{' '}
            <code className="mono">SHA-256(preimage) === payment_hash</code>, and unlocks the master via SSE.
          </p>
        </div>

        <div
          className="docs-step-callout"
          data-active={phase === 'repeat' ? 'true' : 'false'}
          data-dim={!repeatActive ? 'true' : 'false'}
        >
          <span className="docs-step-index">03 · Free Re-Download</span>
          <p className="text-xs text-secondary" style={{ lineHeight: 1.55 }}>
            Recovered preimages stay sealed at rest in SQLite (<code className="mono">claim:&lt;id&gt;</code>).
            Refreshing <code className="mono">/claim</code> or downloading again decrypts the same master with
            zero extra Fiber payment while Seller <code className="mono">Paid</code> stays at{' '}
            <code className="mono">1</code>.
          </p>
        </div>
      </div>
    </div>
  );
}

export function CryptoPipelineSvg() {
  return (
    <svg
      className="docs-crypto-svg"
      viewBox="0 0 500 212"
      role="img"
      aria-label="HKDF-SHA256 and AES-256-GCM cryptographic key binding pipeline."
    >
      {/* Inputs */}
      <rect x="6" y="10" width="206" height="44" rx="9" className="svg-node-box svg-node-box-accent" />
      <text x="18" y="29" className="svg-title" style={{ fontSize: '11.5px' }}>
        payment_preimage (32 B)
      </text>
      <text x="18" y="44" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        Released only when Fiber HTLC settles
      </text>

      <rect x="6" y="66" width="206" height="44" rx="9" className="svg-node-box" />
      <text x="18" y="85" className="svg-title" style={{ fontSize: '11.5px' }}>
        derivation_secret (32 B)
      </text>
      <text x="18" y="100" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        Staged sealed at rest (offer:&lt;id&gt;)
      </text>

      <rect x="6" y="122" width="206" height="44" rx="9" className="svg-node-box" />
      <text x="18" y="141" className="svg-title" style={{ fontSize: '11.5px' }}>
        Length-Prefixed AAD
      </text>
      <text x="18" y="156" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        eventId | offerId | seller | price
      </text>

      {/* Connectors */}
      <path d="M 212 32 L 246 32 L 246 58 L 266 58" className="svg-track" />
      <path d="M 212 88 L 246 88 L 246 66 L 266 66" className="svg-track" />
      <path d="M 212 144 L 380 144 L 380 130" className="svg-track" />

      {/* HKDF Box */}
      <rect x="266" y="32" width="226" height="58" rx="10" className="svg-node-box svg-node-box-accent" />
      <text x="278" y="53" className="svg-title" style={{ fontSize: '12px' }}>
        HKDF-SHA256 (32 B Key)
      </text>
      <text x="278" y="70" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        IKM = preimage || derivation_secret
      </text>
      <text x="278" y="82" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        domain-separated salt + offer info
      </text>

      {/* Down to AES-GCM */}
      <path d="M 380 90 L 380 112" className="svg-track" />

      {/* AES-256-GCM Box */}
      <rect x="266" y="112" width="226" height="88" rx="10" className="svg-node-box svg-node-box-success" />
      <text x="278" y="133" className="svg-title" style={{ fontSize: '12px' }}>
        AES-256-GCM Authenticated
      </text>
      <text x="278" y="150" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        12 B random IV · 16 B auth tag
      </text>
      <text x="278" y="166" className="svg-subtitle" style={{ fontSize: '9.5px' }}>
        SHA-256 blob digest verified
      </text>
      <text x="278" y="185" className="svg-badge-text" style={{ fill: 'var(--success)' }}>
        -&gt; Unwatermarked EXIF-Free Master
      </text>
    </svg>
  );
}
