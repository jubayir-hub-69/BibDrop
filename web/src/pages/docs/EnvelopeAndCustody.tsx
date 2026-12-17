import { useState } from 'react';
import {
  CUSTODY_ROWS,
  type CustodyCell,
  ENVELOPE_SEGMENTS,
  type EnvelopeSegment,
} from './docs-data';

type SettlementPhase = 'before' | 'after';

function CustodyBadge({ cell }: { cell: CustodyCell }) {
  const label =
    cell.level === 'holds' ? 'Holds' : cell.level === 'transient' ? 'Transient' : 'Never';
  return (
    <div className="custody-cell">
      <span className={`custody-pill custody-pill-${cell.level}`}>{label}</span>
      <span className="custody-note">{cell.note}</span>
    </div>
  );
}

export function CustodyMatrix() {
  const [phase, setPhase] = useState<SettlementPhase>('before');

  return (
    <div className="docs-interactive-surface">
      <div className="docs-surface-toolbar">
        <div>
          <h3 className="docs-surface-title">Artifact Custody by Actor</h3>
          <p className="text-xs text-muted">
            Toggle settlement state to inspect which party holds, transiently zero-wipes, or never
            sees each protocol artifact.
          </p>
        </div>

        <div className="docs-segmented" role="group" aria-label="Settlement custody state">
          <button
            type="button"
            className="docs-segmented-btn"
            aria-pressed={phase === 'before'}
            onClick={() => setPhase('before')}
          >
            Before settlement
          </button>
          <button
            type="button"
            className="docs-segmented-btn"
            aria-pressed={phase === 'after'}
            onClick={() => setPhase('after')}
          >
            After settlement
          </button>
        </div>
      </div>

      <div className="custody-table-wrap">
        <table className="custody-table">
          <thead>
            <tr>
              <th scope="col">Artifact</th>
              <th scope="col">Runner (/claim)</th>
              <th scope="col">Sponsor API (:4000)</th>
              <th scope="col">Photographer (:4020 / :8229)</th>
              <th scope="col">Routing Nodes</th>
            </tr>
          </thead>
          <tbody>
            {CUSTODY_ROWS.map((row) => {
              const cells = phase === 'before' ? row.before : row.after;
              return (
                <tr key={row.artifact}>
                  <th scope="row" className="custody-artifact-cell">
                    <span className="custody-artifact-name">{row.artifact}</span>
                    <span className="custody-artifact-meta mono">{row.sizeOrFormat}</span>
                  </th>
                  <td data-label="Runner (/claim)">
                    <CustodyBadge cell={cells.runner} />
                  </td>
                  <td data-label="Sponsor API (:4000)">
                    <CustodyBadge cell={cells.sponsor} />
                  </td>
                  <td data-label="Photographer">
                    <CustodyBadge cell={cells.photographer} />
                  </td>
                  <td data-label="Routing Nodes">
                    <CustodyBadge cell={cells.routing} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function EnvelopeRuler() {
  const [selectedId, setSelectedId] = useState<string>(ENVELOPE_SEGMENTS[0]!.id);
  const selected: EnvelopeSegment =
    ENVELOPE_SEGMENTS.find((s) => s.id === selectedId) ?? ENVELOPE_SEGMENTS[0]!;

  const kdfSegments = ENVELOPE_SEGMENTS.filter((s) => s.group === 'kdf');
  const blobSegments = ENVELOPE_SEGMENTS.filter((s) => s.group === 'blob');

  return (
    <div className="docs-interactive-surface">
      <div className="docs-surface-toolbar">
        <div>
          <h3 className="docs-surface-title">Interactive Byte Anatomy</h3>
          <p className="text-xs text-muted">
            Select or focus any segment below to inspect its source, custodian, availability window,
            and binding invariant.
          </p>
        </div>
        <span className="mono text-xs text-muted">packages/shared/src/crypto.ts</span>
      </div>

      <div className="envelope-body">
        <div className="envelope-ruler-group">
          <div className="envelope-ruler-header">
            <span className="envelope-ruler-label">A · Key Derivation Material (HKDF-SHA256)</span>
            <span className="mono text-xs text-muted tnum">IKM = 64 B -&gt; 32 B AES Key</span>
          </div>
          <div className="envelope-ruler-bar" role="group" aria-label="HKDF key derivation segments">
            {kdfSegments.map((seg) => (
              <button
                key={seg.id}
                type="button"
                className={`envelope-seg envelope-seg-${seg.tone}`}
                style={{ flexGrow: seg.flexWeight }}
                aria-pressed={selected.id === seg.id}
                onClick={() => setSelectedId(seg.id)}
                onFocus={() => setSelectedId(seg.id)}
              >
                <span className="envelope-seg-name mono">{seg.label}</span>
                <span className="envelope-seg-bytes mono tnum">{seg.bytes}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="envelope-ruler-group">
          <div className="envelope-ruler-header">
            <span className="envelope-ruler-label">B · Stored Encrypted Blob &amp; Metadata (AES-256-GCM)</span>
            <span className="mono text-xs text-muted tnum">
              offers.iv_hex[12] · Disk: Ciphertext[N] || Tag[16]
            </span>
          </div>
          <div className="envelope-ruler-bar" role="group" aria-label="Encrypted blob segments">
            {blobSegments.map((seg) => (
              <button
                key={seg.id}
                type="button"
                className={`envelope-seg envelope-seg-${seg.tone}`}
                style={{ flexGrow: seg.flexWeight }}
                aria-pressed={selected.id === seg.id}
                onClick={() => setSelectedId(seg.id)}
                onFocus={() => setSelectedId(seg.id)}
              >
                <span className="envelope-seg-name mono">{seg.label}</span>
                <span className="envelope-seg-bytes mono tnum">{seg.bytes}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="envelope-inspector" aria-live="polite">
          <div className="envelope-inspector-head">
            <span className={`envelope-chip envelope-chip-${selected.tone} mono`}>
              {selected.label}
            </span>
            <span className="mono text-xs text-muted tnum">Size: {selected.bytes}</span>
          </div>
          <dl className="envelope-kv-grid">
            <div className="envelope-kv">
              <dt>Source</dt>
              <dd>{selected.source}</dd>
            </div>
            <div className="envelope-kv">
              <dt>Custodian</dt>
              <dd>{selected.custodian}</dd>
            </div>
            <div className="envelope-kv">
              <dt>Availability</dt>
              <dd>{selected.availability}</dd>
            </div>
            <div className="envelope-kv">
              <dt>Cryptographic Binding</dt>
              <dd>{selected.bindingRule}</dd>
            </div>
          </dl>
        </div>

        <pre className="docs-code-block">{`IKM  = payment_preimage(32B) || derivation_secret(32B)
salt = SHA-256(lenPrefixed("bibdrop:v1:hkdf-salt", eventId, offerId))
info = lenPrefixed("bibdrop:v1:offer-key", eventId, offerId)
AAD  = lenPrefixed("bibdrop:v1:aad", eventId, offerId, photographerId, priceShannons)
key  = HKDF-SHA256(IKM, salt, info, 32B) -> AES-256-GCM(12B IV, 16B tag)`}</pre>
      </div>
    </div>
  );
}
