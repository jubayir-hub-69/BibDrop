import { Compass } from 'lucide-react';
import { Suspense, lazy } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { EmptyState } from './components/EmptyState';
import { SkeletonCard } from './components/Skeleton';
import { ToastProvider } from './components/Toast';
import { ThemeProvider } from './lib/theme';
import { HomePage } from './pages/HomePage';

const ClaimPage = lazy(() =>
  import('./pages/claim/ClaimPage').then((m) => ({ default: m.ClaimPage })),
);
const SponsorPage = lazy(() =>
  import('./pages/sponsor/SponsorPage').then((m) => ({ default: m.SponsorPage })),
);
const SellerPage = lazy(() =>
  import('./pages/seller/SellerPage').then((m) => ({ default: m.SellerPage })),
);
const DocsPage = lazy(() =>
  import('./pages/docs/DocsPage').then((m) => ({ default: m.DocsPage })),
);

function RouteLoadingFallback() {
  return (
    <div className="container stack" aria-busy="true" aria-label="Loading view">
      <SkeletonCard lines={4} />
    </div>
  );
}

function NotFoundPage() {
  return (
    <div className="container-narrow animate-enter">
      <EmptyState
        icon={<Compass size={22} aria-hidden="true" />}
        title="Page not found"
        description="The BibDrop route you requested does not exist. Choose one of the active portals below."
        action={
          <div className="cluster">
            <Link to="/" className="btn btn-primary">
              Back to Overview
            </Link>
            <Link to="/claim" className="btn btn-secondary">
              Runner Claim
            </Link>
          </div>
        }
      />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <BrowserRouter>
          <AppShell>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/claim" element={<ClaimPage />} />
                <Route path="/sponsor" element={<SponsorPage />} />
                <Route path="/seller" element={<SellerPage />} />
                <Route path="/docs" element={<DocsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </Suspense>
          </AppShell>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
