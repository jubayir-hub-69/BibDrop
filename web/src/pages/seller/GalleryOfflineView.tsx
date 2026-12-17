import {
  ArrowRight,
  RefreshCw,
  ShieldCheck,
  Terminal,
  WifiOff,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { CopyButton } from '../../components/CopyButton';

export interface GalleryOfflineViewProps {
  reason: string;
  checking: boolean;
  lastCheckedAtMs: number | null;
  onRetry: () => void;
}

const DEV_CMD = 'npm run dev:seller';
const PROD_CMD = 'npm run start:seller';

export function GalleryOfflineView({
  reason,
  checking,
  lastCheckedAtMs,
  onRetry,
}: GalleryOfflineViewProps) {
  return (
    <section
      className="seller-offline-wrap animate-enter"
      aria-labelledby="seller-offline-title"
      aria-live="polite"
    >
      <div className="seller-offline-card">
        <div className="seller-offline-body">
          <div className="seller-offline-top">
            <div className="seller-offline-heading">
              <div className="seller-offline-icon" aria-hidden="true">
                <WifiOff size={24} />
              </div>
              <div>
                <span className="seller-status-pill" data-state="offline">
                  <span className="live-dot" aria-hidden="true" />
                  <span>Gallery Offline · Port :4020</span>
                </span>
                <h2
                  id="seller-offline-title"
                  className="seller-offline-title"
                  style={{ marginTop: 'var(--space-3)' }}
                >
                  Photographer Gallery Offline
                </h2>
                <p className="seller-offline-lead">
                  The local photographer service (<code className="mono">:4020</code>) is currently
                  stopped or unreachable. Start it on the photographer&rsquo;s workstation to pack
                  new photos, poll live Fiber invoices, or upload ciphertext repairs.
                </p>
              </div>
            </div>
          </div>

          <div className="seller-resilience-box" role="note">
            <ShieldCheck size={20} className="seller-resilience-icon" aria-hidden="true" />
            <div>
              <div className="seller-resilience-title">
                Already-staged photos remain claimable &amp; unlockable via Fiber
              </div>
              <p className="seller-resilience-copy">
                Runners do <strong>not</strong> need this gallery server online to redeem passes or
                decrypt photos. Encrypted ciphertext and watermarked previews live on the Sponsor
                API, and your Fiber node settles invoices directly—revealing the cryptographic
                preimage needed to unlock full-resolution downloads.
              </p>
            </div>
          </div>

          <div className="stack-sm">
            <div
              className="cluster-sm text-xs text-muted"
              style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}
            >
              <Terminal size={14} aria-hidden="true" />
              <span>Start Local Seller Gallery Service</span>
            </div>

            <div className="seller-cmd-grid">
              <div className="seller-cmd-card">
                <div className="seller-cmd-header">
                  <span>Development Mode</span>
                  <CopyButton text={DEV_CMD} label="Copy" size="sm" variant="ghost" />
                </div>
                <code className="seller-cmd-code">{DEV_CMD}</code>
              </div>

              <div className="seller-cmd-card">
                <div className="seller-cmd-header">
                  <span>Production Start</span>
                  <CopyButton text={PROD_CMD} label="Copy" size="sm" variant="ghost" />
                </div>
                <code className="seller-cmd-code">{PROD_CMD}</code>
              </div>
            </div>

            {reason ? (
              <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                Last probe: <span className="mono">{reason}</span>
                {lastCheckedAtMs !== null
                  ? ' · Auto-checking every 10s while this tab is visible.'
                  : ''}
              </p>
            ) : null}
          </div>
        </div>

        <div className="seller-offline-footer">
          <div className="cluster-sm">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onRetry}
              disabled={checking}
            >
              <RefreshCw
                size={15}
                className={checking ? 'spin-icon' : undefined}
                aria-hidden="true"
              />
              <span>{checking ? 'Checking Connection…' : 'Check Connection'}</span>
            </button>
          </div>

          <div className="cluster-sm">
            <Link to="/claim" className="btn btn-secondary btn-sm">
              <span>Test Runner Claim</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
            <Link to="/sponsor" className="btn btn-ghost btn-sm">
              <span>Sponsor Console</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
