import { Menu, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { getSponsorHealth } from '../api/claim-api';
import { BrandMark } from './BrandMark';
import { ThemeToggle } from './ThemeToggle';

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: 'Overview', end: true },
  { to: '/claim', label: 'Runner Claim' },
  { to: '/sponsor', label: 'Sponsor Console' },
  { to: '/seller', label: 'Seller Gallery' },
  { to: '/docs', label: 'Docs' },
];

export interface AppShellProps {
  children: ReactNode;
}

type FooterApiStatus = 'loading' | 'online' | 'offline';

export function AppShell({ children }: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [apiStatus, setApiStatus] = useState<FooterApiStatus>('loading');
  const location = useLocation();

  // Close mobile nav whenever the route changes.
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  // Probe live Sponsor API health so the footer status stays honest on both local and static deployments.
  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void getSponsorHealth(controller.signal)
      .then((res) => {
        if (!active) return;
        setApiStatus(res && res.ok === true ? 'online' : 'offline');
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setApiStatus('offline');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [location.pathname]);

  return (
    <div className="app-shell">
      <div className="studio-bg" aria-hidden="true" />
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      <header className="app-header no-print">
        <div className="container app-header-inner">
          <Link to="/" className="brand-link" aria-label="BibDrop home">
            <BrandMark size={28} />
            <span>BibDrop</span>
            <span className="brand-tag">Fiber</span>
          </Link>

          <nav className="app-nav" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className="app-nav-link"
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="header-controls">
            <ThemeToggle />
            <button
              type="button"
              className="btn btn-ghost btn-icon mobile-menu-btn"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? (
                <X size={19} aria-hidden="true" />
              ) : (
                <Menu size={19} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <nav
          id="mobile-nav-drawer"
          className="mobile-nav-panel"
          data-open={mobileMenuOpen ? 'true' : 'false'}
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className="app-nav-link"
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </header>

      <main id="main-content" className="page">
        {children}
      </main>

      <footer className="app-footer no-print">
        <div className="container app-footer-inner">
          <span className="app-footer-brand">
            <BrandMark size={18} />
            <span>
              BibDrop — Sponsor-funded race photo delivery unlocked via Nervos Fiber HTLC preimage.
            </span>
          </span>
          <span
            className={`mono app-footer-status app-footer-status-${apiStatus}`}
            data-status={apiStatus}
          >
            <span className="app-footer-status-dot" aria-hidden="true" />
            {apiStatus === 'online'
              ? 'Pudge Testnet · Live Fiber Settlement'
              : apiStatus === 'loading'
                ? 'Pudge Testnet · Checking API…'
                : 'Pudge Testnet · API Offline (Connect Backend or Run Locally)'}
          </span>
        </div>
      </footer>
    </div>
  );
}
