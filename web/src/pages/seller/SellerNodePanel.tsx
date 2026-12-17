import { AlertTriangle, Network, Server } from 'lucide-react';
import type { GalleryNodeResponse } from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { Skeleton } from '../../components/Skeleton';
import { StatusBadge } from '../../components/StatusBadge';
import { formatShannonsToCkb } from '../../lib/format';

export interface SellerNodePanelProps {
  node: GalleryNodeResponse | null;
  loading: boolean;
}

export function SellerNodePanel({ node, loading }: SellerNodePanelProps) {
  if (loading && !node) {
    return (
      <section className="seller-node-card" aria-label="Seller Fiber Node Status">
        <div className="seller-node-bar">
          <Skeleton width={220} height={22} />
          <div className="cluster">
            <Skeleton width={90} height={30} />
            <Skeleton width={110} height={30} />
            <Skeleton width={120} height={30} />
          </div>
        </div>
      </section>
    );
  }

  if (!node) {
    return null;
  }

  if (!node.connected) {
    return (
      <section className="seller-node-card" aria-label="Seller Fiber Node Status">
        <div className="seller-node-bar">
          <div className="seller-node-identity">
            <AlertTriangle size={18} style={{ color: 'var(--warning)' }} aria-hidden="true" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 'var(--text-sm)' }}>
                Seller Fiber Node Disconnected
              </div>
              <p className="text-xs text-secondary">{node.error}</p>
            </div>
          </div>
          <StatusBadge status="Unknown" label="fnn.exe Unreachable" tone="warning" />
        </div>
      </section>
    );
  }

  return (
    <section className="seller-node-card" aria-label="Seller Fiber Node Summary">
      <div className="seller-node-bar">
        <div className="seller-node-identity">
          <span className="seller-kpi-icon" aria-hidden="true">
            <Server size={16} />
          </span>
          <div className="stack-sm" style={{ gap: 2 }}>
            <div className="cluster-sm">
              <span style={{ fontWeight: 700, fontSize: 'var(--text-sm)' }}>
                {node.nodeName ? node.nodeName : 'Seller Fiber Node'}
              </span>
              <span className="badge badge-neutral mono">v{node.version}</span>
            </div>
            <div className="cluster-sm text-xs text-muted">
              <span className="mono" title={node.pubkey}>
                {node.pubkeyMasked}
              </span>
              <CopyButton
                text={node.pubkey}
                label="Copy Pubkey"
                copiedLabel="Copied"
                size="sm"
                variant="ghost"
              />
            </div>
          </div>
        </div>

        <div className="seller-node-metrics">
          <div className="seller-node-metric">
            <span className="seller-node-metric-label">Peers</span>
            <span className="seller-node-metric-value">{node.peersCount}</span>
          </div>

          <div className="seller-node-metric">
            <span className="seller-node-metric-label">ChannelReady</span>
            <span className="seller-node-metric-value">
              {node.readyChannelCount} / {node.channelCount}
            </span>
          </div>

          <div className="seller-node-metric">
            <span className="seller-node-metric-label">Inbound Capacity</span>
            <span className="seller-node-metric-value" style={{ color: 'var(--success)' }}>
              {formatShannonsToCkb(node.totalRemoteBalanceShannons, { unit: 'tCKB' })}
            </span>
          </div>

          <div className="seller-node-metric">
            <span className="seller-node-metric-label">Outbound Balance</span>
            <span className="seller-node-metric-value">
              {formatShannonsToCkb(node.totalLocalBalanceShannons, { unit: 'tCKB' })}
            </span>
          </div>
        </div>
      </div>

      {node.channels.length > 0 || node.peers.length > 0 ? (
        <details className="seller-disclosure">
          <summary>
            <span>
              Inspect Fiber channels ({node.channels.length}) &amp; peers ({node.peers.length})
            </span>
          </summary>

          <div className="seller-disclosure-body">
            {node.channels.length > 0 ? (
              <div className="seller-channel-list">
                {node.channels.map((ch) => (
                  <div key={ch.channelId} className="seller-channel-item">
                    <div className="split-header">
                      <span className="mono" style={{ fontWeight: 600 }} title={ch.peerPubkey}>
                        Peer {ch.peerPubkeyMasked}
                      </span>
                      <StatusBadge
                        status={ch.isReady ? 'active' : 'pending'}
                        label={ch.stateName}
                        tone={ch.isReady ? 'success' : 'warning'}
                        pulse={!ch.isReady}
                      />
                    </div>
                    <div className="cluster" style={{ justifyContent: 'space-between' }}>
                      <span className="text-secondary tnum">
                        Inbound:{' '}
                        <strong>
                          {formatShannonsToCkb(ch.remoteBalanceShannons, { unit: 'tCKB' })}
                        </strong>
                      </span>
                      <span className="text-secondary tnum">
                        Outbound:{' '}
                        <strong>
                          {formatShannonsToCkb(ch.localBalanceShannons, { unit: 'tCKB' })}
                        </strong>
                      </span>
                    </div>
                    <div className="cluster-sm text-muted tnum">
                      <Network size={12} aria-hidden="true" />
                      <span>Pending TLCs: {ch.pendingTlcsCount}</span>
                      <span>·</span>
                      <span>{ch.enabled ? 'Enabled' : 'Disabled'}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted">
                No Fiber payment channels open yet. Open a channel with the Sponsor node to receive
                instant photo payouts.
              </p>
            )}
          </div>
        </details>
      ) : null}
    </section>
  );
}
