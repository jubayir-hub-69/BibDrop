import {
  ArrowRight,
  BookOpen,
  Camera,
  ExternalLink,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getSponsorHealth } from '../api/claim-api';
import { getGalleryHealth } from '../api/seller-api';
import type { GalleryHealthProbeResult, SponsorHealthResponse } from '../api/types';

type SponsorProbeState =
  | { state: 'loading' }
  | { state: 'online'; data: SponsorHealthResponse }
  | { state: 'offline'; reason: string };

type SellerProbeState =
  | { state: 'loading' }
  | { state: 'done'; result: GalleryHealthProbeResult };

const FLOW_STEPS = [
  {
    num: '01',
    title: 'Pack & Seal with Fiber Invoice',
    description:
      'Photographers strip EXIF, mint a SHA-256 Fiber invoice, and encrypt the master with an HKDF key bound to its payment preimage. Only ciphertext and a watermarked preview leave their machine.',
  },
  {
    num: '02',
    title: 'Scan Bib QR — Zero Wallet Needed',
    description:
      'Runners scan a single-use pass QR (#fragment token exchanged for an HttpOnly cookie) to browse their matched previews and pick their favorite finish-line shot.',
  },
  {
    num: '03',
    title: 'Fiber Settlement & Photo Unlock',
    description:
      "The Sponsor API reserves budget against the sponsor-side cap. Fiber pays the photographer and releases the secret needed to unlock the selected photo. If the file needs repair after payment, the sponsor isn't charged again for that claim.",
  },
] as const;

const PORTALS = [
  {
    to: '/claim',
    icon: Ticket,
    eyebrow: 'For Runners',
    title: 'Runner Claim Gallery',
    description:
      'Redeem a race bib pass link or token, watch live Fiber settlement via SSE, and download your decrypted full-resolution photo.',
    cta: 'Open Runner Claim',
  },
  {
    to: '/sponsor',
    icon: ShieldCheck,
    eyebrow: 'For Race Sponsors',
    title: 'Sponsor Admin Console',
    description:
      'Manage events, enforce exact tCKB budget caps, onboard photographers, mint printable QR pass batches, and audit the double-entry ledger.',
    cta: 'Open Sponsor Console',
  },
  {
    to: '/seller',
    icon: Camera,
    eyebrow: 'For Photographers',
    title: 'Seller Photo Gallery',
    description:
      'Upload and pack race photos locally, monitor live Fiber invoice statuses and earnings, inspect node channels, and repair offers on demand.',
    cta: 'Open Seller Gallery',
  },
] as const;

export function HomePage() {
  const [sponsorProbe, setSponsorProbe] = useState<SponsorProbeState>({ state: 'loading' });
  const [sellerProbe, setSellerProbe] = useState<SellerProbeState>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const probeServices = useCallback(async (signal?: AbortSignal) => {
    setRefreshing(true);
    const [sponsorRes, sellerRes] = await Promise.allSettled([
      getSponsorHealth(signal),
      getGalleryHealth(signal),
    ]);

    if (signal?.aborted) {
      return;
    }

    if (
      sponsorRes.status === 'fulfilled' &&
      typeof sponsorRes.value === 'object' &&
      sponsorRes.value !== null &&
      sponsorRes.value.ok === true
    ) {
      setSponsorProbe({ state: 'online', data: sponsorRes.value });
    } else if (sponsorRes.status === 'fulfilled') {
      setSponsorProbe({ state: 'offline', reason: 'Unexpected health response from Sponsor API' });
    } else {
      const reason =
        sponsorRes.reason instanceof Error ? sponsorRes.reason.message : 'Service unreachable';
      setSponsorProbe({ state: 'offline', reason });
    }

    if (sellerRes.status === 'fulfilled') {
      setSellerProbe({ state: 'done', result: sellerRes.value });
    } else {
      setSellerProbe({
        state: 'done',
        result: { online: false, reason: 'Seller Gallery unreachable' },
      });
    }

    setRefreshing(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void probeServices(controller.signal);
    return () => controller.abort();
  }, [probeServices]);

  return (
    <div className="container animate-enter">
      <section className="hero">
        <div className="hero-status-row">
          <div
            className={`service-pill ${
              sponsorProbe.state === 'online'
                ? 'service-pill-online'
                : sponsorProbe.state === 'offline'
                  ? 'service-pill-offline'
                  : 'service-pill-loading'
            }`}
            title={
              sponsorProbe.state === 'offline'
                ? sponsorProbe.reason
                : 'Sponsor API (/api/health)'
            }
          >
            <span
              className={
                sponsorProbe.state === 'online' ? 'live-dot live-dot-pulse' : 'live-dot'
              }
              aria-hidden="true"
            />
            <span>
              Sponsor API:{' '}
              {sponsorProbe.state === 'loading'
                ? 'Checking…'
                : sponsorProbe.state === 'online'
                  ? `Online (schema v${sponsorProbe.data.schemaVersion})`
                  : 'Offline'}
            </span>
          </div>

          <div
            className={`service-pill ${
              sellerProbe.state === 'done' && sellerProbe.result.online
                ? sellerProbe.result.data.nodeConnected
                  ? 'service-pill-online'
                  : 'service-pill-offline'
                : sellerProbe.state === 'done'
                  ? 'service-pill-offline'
                  : 'service-pill-loading'
            }`}
            title={
              sellerProbe.state === 'done' && !sellerProbe.result.online
                ? sellerProbe.result.reason
                : 'Seller Gallery (/api/gallery/health)'
            }
          >
            <span
              className={
                sellerProbe.state === 'done' &&
                sellerProbe.result.online &&
                sellerProbe.result.data.nodeConnected
                  ? 'live-dot live-dot-pulse'
                  : 'live-dot'
              }
              aria-hidden="true"
            />
            <span>
              Seller Gallery:{' '}
              {sellerProbe.state === 'loading'
                ? 'Checking…'
                : sellerProbe.result.online
                  ? sellerProbe.result.data.nodeConnected
                    ? 'Online · Fiber Connected'
                    : 'Online · Fiber Unreachable'
                  : 'Offline (staged offers remain claimable)'}
            </span>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void probeServices()}
            disabled={refreshing}
            aria-label="Refresh service status"
          >
            <RefreshCw
              size={13}
              className={refreshing ? 'spin-icon' : undefined}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>

        {sponsorProbe.state === 'offline' ? (
          <div className="hosted-preview-bar" role="note">
            <p className="hosted-preview-copy">
              <strong>Hosted Frontend Interface:</strong> No public Fiber node is attached to this
              static deployment. Inspect the interactive protocol walkthrough and verified CKB Pudge
              testnet TX proofs in <strong>Docs</strong>, or reproduce live settlements locally from
              GitHub.
            </p>
            <div className="cluster-sm">
              <Link to="/docs" className="btn btn-secondary btn-sm">
                <BookOpen size={14} aria-hidden="true" />
                <span>Docs &amp; Testnet Proof</span>
              </Link>
              <a
                href="https://github.com/jubayir-hub-69/BibDrop"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-ghost btn-sm"
              >
                <span>GitHub</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </div>
        ) : null}

        <h1 className="hero-title">
          Race-day photos, unlocked at{' '}
          <span className="hero-title-accent">finish-line speed.</span>
        </h1>

        <p className="hero-lead">
          BibDrop lets race sponsors fund runners&rsquo; finish-line photos under a sponsor-side
          budget cap with zero wallets or crypto UX. Fiber pays the photographer and releases the
          secret needed to unlock the selected photo. If the file needs repair after payment, the
          sponsor isn&rsquo;t charged again for that claim.
        </p>

        <div className="cluster">
          <Link to="/claim" className="btn btn-primary btn-lg">
            <Ticket size={18} aria-hidden="true" />
            <span>Redeem Runner Pass</span>
            <ArrowRight size={17} aria-hidden="true" />
          </Link>
          <Link to="/sponsor" className="btn btn-secondary btn-lg">
            <ShieldCheck size={18} aria-hidden="true" />
            <span>Sponsor Console</span>
          </Link>
          <Link to="/seller" className="btn btn-ghost btn-lg">
            <Camera size={18} aria-hidden="true" />
            <span>Seller Gallery</span>
          </Link>
          <Link to="/docs" className="btn btn-ghost btn-lg">
            <BookOpen size={18} aria-hidden="true" />
            <span>Docs</span>
          </Link>
        </div>
      </section>

      <section className="stack-lg" aria-labelledby="how-it-works-heading">
        <div className="split-header">
          <div>
            <div className="page-eyebrow">
              <Sparkles size={13} aria-hidden="true" />
              <span>How BibDrop Works</span>
            </div>
            <h2 id="how-it-works-heading" style={{ fontSize: 'var(--text-xl)' }}>
              Cryptographic delivery bound to live Fiber settlement
            </h2>
          </div>
          <span className="badge badge-neutral">
            <KeyRound size={12} aria-hidden="true" />
            <span>SHA-256 HTLC · AES-256-GCM</span>
          </span>
        </div>

        <div className="grid-3 animate-stagger">
          {FLOW_STEPS.map((step) => (
            <article key={step.num} className="card step-card">
              <span className="step-number">{step.num}</span>
              <h3 style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}>{step.title}</h3>
              <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
                {step.description}
              </p>
            </article>
          ))}
        </div>
      </section>

      <section
        className="stack-lg"
        style={{ marginTop: 'var(--space-12)' }}
        aria-labelledby="portals-heading"
      >
        <div>
          <div className="page-eyebrow">Workspaces</div>
          <h2 id="portals-heading" style={{ fontSize: 'var(--text-xl)' }}>
            Choose your portal
          </h2>
        </div>

        <div className="grid-3 animate-stagger">
          {PORTALS.map((portal) => {
            const Icon = portal.icon;
            return (
              <Link
                key={portal.to}
                to={portal.to}
                className="card card-interactive portal-card"
              >
                <div className="stack-sm">
                  <div className="portal-icon">
                    <Icon size={20} aria-hidden="true" />
                  </div>
                  <span className="text-xs text-muted" style={{ marginTop: 6, fontWeight: 600 }}>
                    {portal.eyebrow}
                  </span>
                  <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 700 }}>{portal.title}</h3>
                  <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
                    {portal.description}
                  </p>
                </div>

                <span className="portal-link-row">
                  <span>{portal.cta}</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </span>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
